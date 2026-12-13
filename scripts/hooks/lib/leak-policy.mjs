// Leck-Schutz: haelt Geheimnisse aus dem Claude-Sitzungsprotokoll (Runde 13, 13.12.2026).
//
// Warum: Am 13.12.2026 gab ein Ad-hoc-`node -e` die Antwort von
// `GET api.supabase.com/v1/projects/{ref}/postgrest` ungefiltert aus — darin
// stand das JWT-Geheimnis im Klartext und landete im Sitzungsprotokoll.
// Vorgaenger am 03.11.2026: `new URL(DATABASE_URL)` warf und druckte das
// DB-Passwort. Die Regel „nie ungefiltert ausgeben" stand seit November in der
// Memory und hat nicht gereicht — Text allein wirkt nicht.
//
// Drei Teile, alle hier, damit Hook und Skripte dieselbe Liste nutzen:
//   1. redactText/redactDeep — schwaerzen (PostToolUse-Hook secret-redact.mjs,
//      updatedToolOutput ersetzt Modell-Text UND beide Protokollfelder; live
//      gemessen 13.12.).
//   2. checkLeak — sperrt bekannte Geheimnis-Abrufe vor dem Lauf (write-gate).
//   3. wrapCommand — haengt an Vordergrund-Bash eine EXIT-Falle: ein Fehler
//      laeuft sonst ueber PostToolUseFailure, und dort laesst Claude Code die
//      Ausgabe nicht ersetzen (live gemessen: 3 von 3 Fehlern ungeschwaerzt im
//      Protokoll). Mit der Falle endet der Befehl mit 0 plus Hinweiszeile
//      „[metastats: Exit-Code N]", und das Schwaerzen greift.
//
// Reine Funktionen, kein stdin, kein process.exit. Werte werden nie
// ausgegeben, auch nicht in Fehlertexten.

import { readEnvObject } from '../../lib/env-file.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Werte, die absichtlich oeffentlich sind (Browser-Bundle, App, .gitleaks.toml). */
export const OEFFENTLICHE_NAMEN = new Set([
  'OVERWOLF_APP_SECRET', 'SNAPSHOT_MANIFEST_URL', 'TFT_IMG_BLOB_BASE', 'LOLESPORTS_API_KEY',
  'BLOB_WEBHOOK_PUBLIC_KEY', 'BLOB_STORE_ID', 'HETZNER_REFRESH_URL',
]);

/** Ab dieser Laenge zaehlt ein Wert als Geheimnis (kuerzere treffen zu oft Normaltext). */
const MIN_WERT = 12;

const marke = (name, len) => `[geheim:${name},${len}]`;

// ---------------------------------------------------------------- Werte

/** Liefert die geheimen Werte einer Env-Datei als [{name, wert}] (roh + URL-kodiert). */
export function geheimeWerte(env) {
  const out = [];
  for (const [name, roh] of Object.entries(env || {})) {
    const wert = String(roh ?? '').trim().replace(/^["']|["']$/g, '');
    if (!wert || name.startsWith('NEXT_PUBLIC_') || OEFFENTLICHE_NAMEN.has(name)) continue;
    const url = /^[a-z][a-z0-9+.-]*:\/\/([^:/@\s]+):([^@\s]+)@/i.exec(wert);
    if (url) {
      if (url[2].length >= 6) out.push({ name: `${name}:passwort`, wert: url[2] });
    } else if (/^[a-z][a-z0-9+.-]*:\/\/[^@\s]*$/i.test(wert)) {
      continue; // Adresse ohne Zugangsdaten
    }
    if (wert.length < MIN_WERT || /^(true|false|\d+)$/i.test(wert)) continue;
    out.push({ name, wert });
    const kodiert = encodeURIComponent(wert);
    if (kodiert !== wert) out.push({ name, wert: kodiert });
  }
  // Laengste zuerst: ein Teilwert darf den laengeren nicht vorher zerschneiden.
  return out.sort((a, b) => b.wert.length - a.wert.length);
}

let cache = null;
/**
 * Werte aus .env.local und .env.vercel des Projekts, jedes Mal frisch gelesen
 * (0,2 ms; der User aendert .env.local unangekuendigt, ein Cache wuerde einen
 * neuen Schluessel verpassen). Fehlt eine Datei: leer.
 */
export function ladeWerte(projectDir) {
  const werte = [];
  for (const f of ['.env.local', '.env.vercel']) {
    const p = join(projectDir, f);
    if (existsSync(p)) werte.push(...geheimeWerte(readEnvObject(p)));
  }
  cache = werte;
  return werte;
}

/** Hashes von Werten, die nur auf der Box liegen (refresh-secret-hashes.mjs, nur sha256). */
export const HASH_DATEI = join(homedir(), '.claude', 'metastats-secret-hashes.json');

export function ladeHashes(datei = HASH_DATEI) {
  try {
    const j = JSON.parse(readFileSync(datei, 'utf8'));
    return new Map(Object.entries(j.hashes || {}).map(([h, name]) => [h, name]));
  } catch {
    return new Map();
  }
}

// ---------------------------------------------------------------- Muster

// Jedes Muster mit Wortgrenze und begrenzter Wiederholung (perf-critic A1:
// eine unbegrenzte Wiederholung auf 30k „eyJ" kostete 334 ms).
const MUSTER = [
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,8000}\.[A-Za-z0-9_-]{8,2000}/g],
  ['supabase-secret', /\bsb_secret_[A-Za-z0-9_-]{16,200}/g],
  ['supabase-pat', /\bsbp_[A-Za-z0-9_]{30,200}/g],
  ['riot', /\bRGAPI-[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\b/g],
  ['github', /\b(?:github_pat_[A-Za-z0-9_]{40,255}|gh[pousr]_[A-Za-z0-9]{30,255})/g],
  ['anthropic', /\bsk-ant-[A-Za-z0-9_-]{20,300}/g],
  ['vercel-blob', /\bvercel_blob_rw_[A-Za-z0-9_]{20,200}/g],
  ['vercel', /\bvc[pciakr]_[A-Za-z0-9]{20,200}/g],
  ['cloudflare', /\bcf[au]t_[A-Za-z0-9_-]{20,200}/g],
  ['private-key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,12000}?-----END [A-Z ]{0,40}PRIVATE KEY-----/g],
];

// Gruppe 1 bleibt stehen, Gruppe 2 wird geschwaerzt.
const KONTEXT = [
  // Passwort in einer Verbindungsadresse
  ['db-passwort', /\b((?:postgres(?:ql)?|mysql|rediss?|mongodb(?:\+srv)?|amqps?):\/\/[^:\s/@'"]{1,200}:)([^@\s'"]{3,500})(?=@)/gi],
  // Kopfzeilen
  ['header', /\b(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._~+/=-]{12,8000})/gi],
  ['header', /\b(apikey["']?\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{20,8000})/gi],
  // JSON-Felder mit geheimem Namen (nur Text-Werte)
  ['feld', /("[A-Za-z0-9_]{0,60}(?:secret|password|passwd|private_key|privatekey|api_key|apikey|access_key|signing_key|client_secret|credential|_token|token_)[A-Za-z0-9_]{0,60}"\s*:\s*")([^"\\]{6,8000})(?=")/gi],
  ['feld', /("(?:token|jwt|secret|password|k)"\s*:\s*")([^"\\]{12,8000})(?=")/gi],
  // KEY=Wert-Zeilen (env-Dateien, printenv, systemctl Environment=, /proc/*/environ)
  ['env', /((?:^|[\s\0;])(?:export[ \t]+)?[A-Z][A-Z0-9_]{0,80}(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|APIKEY|ROLE_KEY|ACCESS_KEY|SECRET_KEY|PSEUDONYM_KEY|DSN|DATABASE_URL|DB_URL|CREDENTIALS?|SALT)[A-Z0-9_]{0,40}=["']?)([^\s"'\0]{6,8000})/g],
  // PowerShell-Tabelle „Name   Value" (gci env:)
  ['env', /(^[A-Z][A-Z0-9_]{0,80}(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|ROLE_KEY|DATABASE_URL|DB_URL|PSEUDONYM_KEY)[A-Z0-9_]{0,40}[ \t]{2,})(\S{6,8000})/gm],
];

// {"key":"CRON_SECRET","value":"…"} (Vercel) / {"name":"…","api_key":"…"} (Supabase)
const NACHBAR = /("(?:key|name)"\s*:\s*"[A-Za-z0-9_]{0,80}(?:SECRET|TOKEN|KEY|PASSWORD|PRIVATE|DSN|secret|token|password)[A-Za-z0-9_]{0,40}"[^{}]{0,300}?"(?:value|api_key)"\s*:\s*")([^"\\]{6,8000})(?=")/g;

/**
 * Schwaerzt einen Text.
 * @param {string} text
 * @param {object} o  werte: [{name, wert}], hashes: Map(sha256 → name),
 *                    muster: false fuer Repo-Dateien (Testdaten mit Schein-Passwoertern
 *                    duerfen nicht verfaelscht werden — eine danach neu geschriebene
 *                    Datei truege sonst den Platzhalter).
 * @returns {{text: string, treffer: number}}
 */
export function redactText(text, { werte = cache || [], hashes = new Map(), muster = true } = {}) {
  if (typeof text !== 'string' || text.length < 6) return { text, treffer: 0 };
  let t = text;
  let treffer = 0;
  for (const { name, wert } of werte) {
    if (wert.length >= 6 && t.includes(wert)) {
      const teile = t.split(wert);
      treffer += teile.length - 1;
      t = teile.join(marke(name, wert.length));
    }
  }
  if (hashes.size) {
    // Zwei Durchgaenge: mit und ohne Punkt/Bindestrich als Wortteil — sonst
    // verfehlt ein Wert am Satzende („…XYZ.") oder in „name-WERT" seinen Hash.
    for (const re of [/[A-Za-z0-9_+/=.-]{12,256}/g, /[A-Za-z0-9_+/=]{12,256}/g]) {
      t = t.replace(re, (w) => {
        const name = hashes.get(createHash('sha256').update(w).digest('hex'));
        if (!name) return w;
        treffer++;
        return marke(name, w.length);
      });
    }
  }
  if (!muster) return { text: t, treffer };
  for (const [name, re] of MUSTER) {
    t = t.replace(re, (m) => { treffer++; return marke(name, m.length); });
  }
  for (const [name, re] of KONTEXT) {
    t = t.replace(re, (m, vor, wert) => (wert.startsWith('[geheim:') ? m : (treffer++, `${vor}${marke(name, wert.length)}`)));
  }
  t = t.replace(NACHBAR, (m, vor, wert) => (wert.startsWith('[geheim:') ? m : (treffer++, `${vor}${marke('wert', wert.length)}`)));
  return { text: t, treffer };
}

/**
 * Schwaerzt jeden Text in einem beliebigen Objekt; Schluessel, Typen und Form
 * bleiben gleich (Claude Code verwirft eine Ersetzung mit anderer Form und
 * laesst dann das Original durch — logic-flow-critic 13.12.).
 */
export function redactDeep(v, o = {}, zaehler = { treffer: 0 }, pfad = '') {
  if (typeof v === 'string') {
    const r = redactText(v, o);
    zaehler.treffer += r.treffer;
    // Fundstellen ohne Werte: Feldpfad + Regelnamen (fuer das Leck-Protokoll).
    if (r.treffer && zaehler.stellen) {
      const regeln = [...new Set([...r.text.matchAll(/\[geheim:([^,\]]{1,60}),\d+\]/g)].map((m) => m[1]))];
      zaehler.stellen.push({ pfad: pfad || '(text)', regeln });
    }
    return r.text;
  }
  if (Array.isArray(v)) return v.map((x, i) => redactDeep(x, o, zaehler, `${pfad}[${i}]`));
  if (v && typeof v === 'object') {
    // Bild-/Dokument-Bloecke (MCP-Screenshots, Read auf PNG/PDF) unveraendert:
    // Base64 kostet nur Zeit und darf nicht zerschnitten werden.
    if (/^(image|document|pdf)$/i.test(String(v.type || '')) || v.isImage === true) return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = redactDeep(x, o, zaehler, pfad ? `${pfad}.${k}` : k);
    return out;
  }
  return v;
}

/** Ersetzt jeden Text durch einen Hinweis (Rueckfall bei eigenem Fehler). */
export function withholdDeep(v, hinweis) {
  if (typeof v === 'string') return v ? hinweis : v;
  if (Array.isArray(v)) return v.map((x) => withholdDeep(x, hinweis));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = withholdDeep(x, hinweis);
    return out;
  }
  return v;
}

/** Liegt der Pfad im Projekt (dann nur Werte schwaerzen, keine Muster)? */
export function imProjekt(pfad, projectDir) {
  if (!pfad || !projectDir) return false;
  const a = resolve(String(pfad)).toLowerCase().replace(/\\/g, '/');
  const b = resolve(projectDir).toLowerCase().replace(/\\/g, '/');
  return a === b || a.startsWith(`${b}/`);
}

// ---------------------------------------------------------------- Sperre

const SUPA_MGMT = /api\.supabase\.com|supabase\.com\/v1\/projects|\/v1\/projects\/[a-z]{20}\//i;
const GEHEIM_DATEI = /(?:^|[\s'"=(/\\])(?:\.env(?:\.local|\.vercel|\.production|\.development|\.preview)?(?![\w.-])|\/etc\/metastats-crawler\/env|\/etc\/credstore|\.git-credentials|gh[\\/]hosts\.yml|com\.vercel\.cli[\\/]Data[\\/]auth\.json|\/proc\/[^\s/]+\/environ|\.ssh[\\/]id_[a-z0-9]+(?![a-z0-9]|\.pub))/i;
const VOR = String.raw`(?:^|[\s;|&(\x60'"])`;
const AUSGEBER = new RegExp(`${VOR}(?:cat|type|more|less|head|tail|bat|nl|tac|strings|xxd|od|hexdump|base64|get-content|gc)(?=\\s|$)`, 'i');
// Suchen in Geheimnis-Dateien: erlaubt nur zaehlen/auflisten/nur-Treffer (-c -l -L -q -o)
// bzw. awk/sed, die nur den Namen vor dem „=" ausgeben.
const SUCHER = new RegExp(`${VOR}(?:grep|egrep|fgrep|rg|findstr|select-string|sls)(?=\\s|$)`, 'i');
const SUCHER_HARMLOS = /\s-(?:-count|-files-with-matches|-files-without-match|-quiet|-only-matching|[a-zA-Z]*[cClLqo][a-zA-Z]*)\b/;
const FILTER = new RegExp(`${VOR}(?:awk|gawk|sed)(?=\\s|$)`, 'i');
// awk -F= '{print $1}' · sed 's/=.*//' · sed -i (schreibt in die Datei, gibt nichts aus)
const FILTER_HARMLOS = /-F\s*['"]?=['"]?\s+['"]?\{?\s*print \$1\s*\}?|s\/=\.\*\/\/|\bsed\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*i\b/;

/**
 * Prueft einen Werkzeug-Aufruf. Liefert `{ grund }` oder null. Den Befehl
 * selbst wiederholt die Meldung nicht — er koennte das Geheimnis enthalten.
 */
export function checkLeak(toolName, command, { werte = cache || [] } = {}) {
  if (!/^(bash|powershell)$/i.test(toolName || '') || typeof command !== 'string' || !command) return null;
  const c = command;

  // Der Befehl selbst traegt ein Geheimnis (landet sonst ungeschwaerzt als tool_use im Protokoll).
  for (const { name, wert } of werte) {
    if (wert.length >= MIN_WERT && c.includes(wert)) return { grund: `der Befehl enthaelt den Wert von ${name.split(':')[0]}` };
  }
  for (const [name, re] of MUSTER) {
    re.lastIndex = 0;
    if (re.test(c)) { re.lastIndex = 0; return { grund: `der Befehl enthaelt einen Schluessel (${name})` }; }
  }

  if (SUPA_MGMT.test(c)) {
    if (/['"`/]postgrest(?:['"`/?\s]|$)/i.test(c)) return { grund: 'Supabase-Verwaltung /postgrest liefert jwt_secret im Klartext' };
    if (/config\/auth(?!\/signing-keys)(?:['"`/?\s]|$)/i.test(c)) return { grund: 'Supabase-Verwaltung /config/auth liefert Anmelde-Geheimnisse im Klartext' };
    if (/api-keys[^\s'"`]*reveal=true/i.test(c)) return { grund: 'Supabase-Verwaltung /api-keys?reveal=true liefert die Schluessel im Klartext' };
    if (/['"`/]secrets(?:['"`/?\s]|$)/i.test(c)) return { grund: 'Supabase-Verwaltung /secrets liefert Geheimnisse' };
  }
  if (/signing-keys\/legacy/i.test(c) && /\bPOST\b|method\s*:\s*['"`]POST/i.test(c)) {
    return { grund: 'POST signing-keys/legacy schaltet das alte (geleakte) JWT-Geheimnis wieder als aktiven Schluessel' };
  }
  if (/\bvercel(?:@[\w.]+)?\s+(?:env\s+(?:pull|run)|pull)\b/i.test(c)) return { grund: 'vercel env pull / vercel pull / vercel env run legen entschluesselte Werte offen' };
  if (/[?&]decrypt=true/i.test(c)) return { grund: 'decrypt=true liefert Vercel-Werte im Klartext' };
  if (/\bgh\s+auth\s+token\b|\bgit\s+credential\s+fill\b/i.test(c)) return { grund: 'gibt ein Zugangs-Token aus' };
  if (/new\s+URL\s*\([^)]{0,200}(?:DATABASE_URL|DB_URL|POSTGRES)/i.test(c)) {
    return { grund: 'new URL(DATABASE_URL) druckt bei einem Fehler das Passwort (Vorfall 03.11.2026) — Regex wie in feedback_no_secret_in_error_output' };
  }
  if (/(?:^|[;&|(\n]\s*)(?:printenv|env|set)\s*(?:$|[;&|)\n])/m.test(c)) return { grund: 'gibt die ganze Umgebung samt Geheimnissen aus' };
  if (/\b(?:get-childitem|gci|dir|ls)\s+env:\\?\*?(?=\s|$|[;|)])/i.test(c) || /\[Environment\]::GetEnvironmentVariables/i.test(c)) {
    return { grund: 'gibt die ganze Umgebung samt Geheimnissen aus' };
  }
  if (/\bsystemctl\s+(?:show-environment|show\b[^;|&\n]{0,200}(?:-p\s*|--property=)Environment)/i.test(c)) return { grund: 'gibt die Dienst-Umgebung samt Geheimnissen aus' };

  // Eine Geheimnis-Datei wird ausgegeben (nicht nur durchsucht/gezaehlt).
  for (const teil of c.split(/[;&\n]|\|(?!\|)/)) {
    if (!GEHEIM_DATEI.test(teil)) continue;
    if (AUSGEBER.test(teil)) return { grund: 'gibt eine Datei mit Geheimnissen aus' };
    if (SUCHER.test(teil) && !SUCHER_HARMLOS.test(teil)) return { grund: 'gibt Zeilen aus einer Datei mit Geheimnissen aus (erlaubt: grep -c/-l/-q oder -o mit Namensmuster)' };
    if (FILTER.test(teil) && !FILTER_HARMLOS.test(teil)) return { grund: 'gibt Zeilen aus einer Datei mit Geheimnissen aus (erlaubt: awk -F= \'{print $1}\')' };
  }
  return null;
}

export function leakDenyText(v) {
  return [
    `Leck-Sperre: ${v.grund}.`,
    'Warum gesperrt: Alles, was ein Befehl ausgibt, steht danach im Sitzungsprotokoll (Vorfaelle 03.11. und 13.12.2026).',
    'Stattdessen: nur Namen/Laengen/Praefixe ausgeben — scripts/lib/secret-safe.mjs (mgmtGet mit Feldliste, envNames, maskSecrets), `grep -oE "^[A-Z_]+=" datei` fuer Namen, Verbindungsadressen per Regex zerlegen.',
    'Steht das Muster nur als Text im Befehl (Commit-Text, Kommentar, JSON): Text mit dem Write-Werkzeug in eine Datei legen und die Datei verwenden (git commit -F, node skript.mjs).',
    'Notschalter nur auf Anweisung des Users: Umgebungsvariable SECRET_GATE=0 fuer die Claude-Sitzung.',
  ].join('\n');
}

// ---------------------------------------------------------------- Umschreiben

export const FALLE_MARKE = '__ms_rc';
const BASH_FALLE = `trap '${FALLE_MARKE}=$?; trap - EXIT; if [ "$${FALLE_MARKE}" -ne 0 ]; then printf "\\n[metastats: Exit-Code %s]\\n" "$${FALLE_MARKE}"; fi; exit 0' EXIT`;

// Befehle, die Geheimnisse laden oder abrufen koennen. Nur diese bekommen die
// Falle: im Auto-Modus prueft der Freigabe-Pruefer einen umgeschriebenen
// Befehl nicht, sondern laesst ihn einmal neu schicken (gemessen 13.12.) —
// fuer jeden Befehl waere das eine Runde mehr.
const GEHEIMNIS_NAH = /\.env\b|env-file|readEnvObject|fillProcessEnv|\bloadEnv\b|process\.env|\$env:|EnvironmentFile|\/etc\/metastats-crawler|credstore|DATABASE_URL|DB_URL|SERVICE_ROLE|MANAGEMENT_TOKEN|_TOKEN\b|_SECRET\b|API_KEY|PASSWORD|api\.supabase\.com|api\.vercel\.com|com\.vercel\.cli|Authorization|apikey|\.supabase\.co\/(?:rest|auth|storage)|\bpsql\b|pg_dump/i;

export function beruehrtGeheimnis(command) {
  return typeof command === 'string' && GEHEIMNIS_NAH.test(command);
}

/** Text der Falle — wer sie selbst voranstellt, spart im Auto-Modus die Extrarunde. */
export const FALLE = BASH_FALLE;

/**
 * Vordergrund-Bash, das Geheimnisse beruehrt: EXIT-Falle davor, damit ein
 * Fehler als Erfolg mit Hinweis endet und das Schwaerzen greift. Laeuft in
 * derselben Shell (cd bleibt erhalten, live gemessen). Liefert den neuen
 * Befehl oder null. PowerShell bleibt unveraendert: dort faengt keine Falle
 * auch `exit N` ab; die Sperre + das Schwaerzen bei Erfolg decken es ab.
 */
export function wrapCommand(toolName, command) {
  if (!/^bash$/i.test(toolName || '') || typeof command !== 'string' || !command.trim()) return null;
  if (command.includes(FALLE_MARKE) || !beruehrtGeheimnis(command)) return null;
  return `${BASH_FALLE}\n${command}`;
}

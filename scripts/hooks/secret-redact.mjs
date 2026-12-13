#!/usr/bin/env node
// PostToolUse: schwaerzt Geheimnisse in Werkzeug-Ausgaben, bevor sie das Modell
// und das Sitzungsprotokoll erreichen (Runde 13, 13.12.2026).
//
// `hookSpecificOutput.updatedToolOutput` ersetzt die Ausgabe fuer das Modell
// UND beide Kopien im Protokoll (message.content + toolUseResult) — live
// gemessen am 13.12. in einem leeren Testordner: Pruefwert 0× im Protokoll.
// Fehlgeschlagene Befehle laufen ueber PostToolUseFailure und lassen sich dort
// nicht ersetzen; dafuer haengt write-gate.mjs an Vordergrund-Bash eine
// EXIT-Falle (lib/leak-policy.mjs, wrapCommand).
//
// Eigenschaften, ohne die der Hook nutzlos oder gefaehrlich waere:
//   1. Form bleibt gleich (nur Text-Werte ersetzen) — sonst verwirft Claude
//      Code die Ersetzung und laesst das Original durch.
//   2. Bei eigenem Fehler oder Zeitueberschreitung: alles zurueckhalten statt
//      durchlassen, und laut melden (systemMessage).
//   3. Nichts auf stderr, nie Exit 2: Hook-Ausgaben stehen selbst im Protokoll.
//   4. Grosse Ausgaben legt Claude Code vorher als Datei ab (persistedOutputPath,
//      live gemessen: Datei mit Pruefwert) — die wird hier mitgeschwaerzt.
//   5. Notschalter SECRET_REDACT=0 (nur aus der Claude-Umgebung wirksam).
import { readFileSync, writeFileSync, statSync, appendFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const BUDGET_MS = 4000;          // Hook-Frist in hooks.json: 10 s
const MAX_EINGABE = 8 * 1024 * 1024;
const HINWEIS = '[metastats: Ausgabe zurueckgehalten — der Schwaerzer konnte sie nicht pruefen]';
const t0 = Date.now();

function antwort(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

let roh = '';
try { roh = readFileSync(0, 'utf8'); } catch { /* leer */ }
if (process.env.SECRET_REDACT === '0') process.exit(0);

let input = null;
try { input = JSON.parse(roh); } catch {
  // Ohne lesbare Eingabe ist die Form unbekannt — ersetzen unmoeglich. Laut melden.
  antwort({ systemMessage: '[metastats] Schwaerzer: Eingabe nicht lesbar — diese Ausgabe ging UNGEPRUEFT ins Protokoll.' });
}

const tool = String(input?.tool_name || '');
const resp = input?.tool_response;
const evName = input?.hook_event_name || 'PostToolUse';

// Fehlschlag: Claude Code laesst die Ausgabe hier nicht ersetzen (live
// gemessen 13.12.). Wenigstens laut melden, damit der Schluessel getauscht
// wird — den Wert selbst nie wiederholen.
if (evName === 'PostToolUseFailure') {
  try {
    const lp = await import('./lib/leak-policy.mjs');
    const werte = lp.ladeWerte(PROJECT_DIR);
    const z = { treffer: 0 };
    lp.redactDeep({ error: input?.error, tool_input: input?.tool_input }, { werte, hashes: lp.ladeHashes() }, z);
    if (z.treffer) {
      const msg = `[metastats] LECK: Die Fehlermeldung von ${tool} enthielt ${z.treffer} Geheimnis-Stelle(n) und steht ungeschwaerzt im Sitzungsprotokoll. Dem User sofort sagen, Wert nicht wiederholen, Schluessel tauschen.`;
      antwort({ systemMessage: msg, hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: msg } });
    }
  } catch { /* still: nichts auf stderr */ }
  process.exit(0);
}

if (resp === undefined || resp === null) process.exit(0);

// Bilder und Binaerdaten unveraendert lassen (Base64 wuerde zerschnitten).
if (resp?.isImage === true || /^(image|pdf|notebook)$/i.test(String(resp?.type || ''))) process.exit(0);

function zurueckhalten(grund) {
  let ersatz = null;
  try { ersatz = lp ? lp.withholdDeep(resp, HINWEIS) : einfachZurueck(resp); } catch { ersatz = null; }
  if (ersatz === null) antwort({ systemMessage: `[metastats] Schwaerzer defekt (${grund}) — Ausgabe ging UNGEPRUEFT ins Protokoll.` });
  antwort({
    systemMessage: `[metastats] Schwaerzer: ${grund} — Ausgabe zurueckgehalten.`,
    hookSpecificOutput: { hookEventName: evName, updatedToolOutput: ersatz },
  });
}

function einfachZurueck(v) {
  if (typeof v === 'string') return v ? HINWEIS : v;
  if (Array.isArray(v)) return v.map(einfachZurueck);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, einfachZurueck(x)]));
  return v;
}

let lp = null;
try { lp = await import('./lib/leak-policy.mjs'); } catch (err) { zurueckhalten(`lib/leak-policy.mjs nicht ladbar: ${String(err?.code || 'Fehler')}`); }

if (roh.length > MAX_EINGABE) zurueckhalten(`Ausgabe groesser als ${MAX_EINGABE / 1024 / 1024} MB`);

try {
  const werte = lp.ladeWerte(PROJECT_DIR);
  const hashes = lp.ladeHashes();
  // Repo-Dateien (Read/Grep im Projekt) nur nach echten Werten schwaerzen:
  // Testdaten mit Schein-Passwoertern duerfen nicht verfaelscht werden.
  const pfad = input?.tool_input?.file_path || input?.tool_input?.path || '';
  const nurWerte = /^(Read|Grep|Glob|Edit|Write|MultiEdit|NotebookEdit)$/i.test(tool) && (!pfad || lp.imProjekt(pfad, PROJECT_DIR));
  const opt = { werte, hashes, muster: !nurWerte };

  const zaehler = { treffer: 0, stellen: [] };
  const neu = lp.redactDeep(resp, opt, zaehler);
  if (Date.now() - t0 > BUDGET_MS) zurueckhalten('Zeitbudget ueberschritten');

  // Abgelegte Grossausgabe mitschwaerzen (nur unter ~/.claude oder dem Temp-Ordner).
  const datei = resp?.persistedOutputPath;
  if (typeof datei === 'string' && datei) {
    const abs = resolve(datei).toLowerCase().replace(/\\/g, '/');
    const erlaubt = [resolve(homedir(), '.claude'), resolve(tmpdir())].map((p) => p.toLowerCase().replace(/\\/g, '/'));
    let groesse = -1;
    try { groesse = statSync(datei).size; } catch { /* Datei weg: nichts zu tun */ }
    if (groesse >= 0 && groesse <= 64 * 1024 * 1024 && erlaubt.some((p) => abs.startsWith(`${p}/`))) {
      const alt = readFileSync(datei, 'utf8');
      const r = lp.redactText(alt, { werte, hashes, muster: true });
      if (r.treffer) { writeFileSync(datei, r.text); zaehler.treffer += r.treffer; zaehler.stellen.push({ pfad: '(abgelegte Datei)', regeln: [] }); }
    }
  }

  if (!zaehler.treffer) process.exit(0);
  // Leck-Protokoll ohne Werte (Werkzeug, Feldpfad, Regel) — zum Aufspueren von Fehlalarmen.
  try {
    appendFileSync(process.env.LEAK_LOG_FILE || resolve(homedir(), '.claude', 'metastats-leak-log.jsonl'), `${JSON.stringify({ t: new Date().toISOString(), tool, ev: evName, treffer: zaehler.treffer, stellen: zaehler.stellen.slice(0, 20) })}\n`);
  } catch { /* Protokoll ist Beiwerk */ }
  antwort({
    hookSpecificOutput: {
      hookEventName: evName,
      updatedToolOutput: neu,
      additionalContext: `Der Leck-Schutz hat ${zaehler.treffer} Geheimnis-Stelle(n) in dieser Ausgabe geschwaerzt ([geheim:NAME,LAENGE]). Werte nie ausgeben — nur Namen, Laengen, Praefixe.`,
    },
  });
} catch (err) {
  zurueckhalten(`Fehler beim Schwaerzen (${String(err?.name || 'Error')})`);
}

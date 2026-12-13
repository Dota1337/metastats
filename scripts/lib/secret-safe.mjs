// Sichere Helfer fuer Skripte, die Geheimnisse benutzen, aber nie zeigen duerfen
// (Leck-Schutz Runde 13, 13.12.2026).
//
// Warum: Am 13.12.2026 gab ein Ad-hoc-Aufruf der Supabase-Verwaltung
// (`GET /v1/projects/{ref}/postgrest`) die ganze Antwort aus — darin stand das
// JWT-Geheimnis. Am 03.11. druckte `new URL(DATABASE_URL)` das DB-Passwort.
// Diese Helfer machen den sicheren Weg zum bequemen:
//   mgmtGet   — Supabase-Verwaltung, gibt NUR die angefragten Felder zurueck
//   maskSecrets — schwaerzt einen Text mit denselben Regeln wie der Claude-Hook
//   envNames  — Namen (und Laengen/Praefixe) einer Env-Datei, nie Werte
//   parsePgUrl — Verbindungsadresse per Regex zerlegen, Passwort nur als Laenge
// Die Schwaerz-Regeln liegen in scripts/hooks/lib/leak-policy.mjs (eine Quelle).

import { readEnvObject } from './env-file.mjs';
import { geheimeWerte, redactText } from '../hooks/lib/leak-policy.mjs';

const MGMT = 'https://api.supabase.com';

/** Pfade der Supabase-Verwaltung, die Geheimnisse im Klartext liefern. */
export const MGMT_SPERRE = [/\/postgrest(?:$|[/?])/, /\/config\/auth(?:$|\?)/, /[?&]reveal=true/, /\/secrets(?:$|[/?])/];

/** Projekt-Kennung aus der Umgebung (SUPABASE_PROJECT_REF oder https://<ref>.supabase.co). */
export function supabaseRef(env = process.env) {
  if (env.SUPABASE_PROJECT_REF) return env.SUPABASE_PROJECT_REF;
  const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co/.exec(env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || '');
  return m ? m[1] : null;
}

/** Schwaerzt einen Text: bekannte Werte aus `env` + alle Schluessel-Muster. */
export function maskSecrets(text, env = process.env) {
  return redactText(String(text ?? ''), { werte: geheimeWerte(env), muster: true }).text;
}

const pick = (obj, fields) => {
  if (Array.isArray(obj)) return obj.map((x) => pick(x, fields));
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const f of fields) if (f in obj) out[f] = obj[f];
  return out;
};

/**
 * GET gegen die Supabase-Verwaltung. `fields` ist Pflicht: zurueck kommen nur
 * diese Felder (bei Listen je Eintrag). Pfade aus MGMT_SPERRE werfen sofort.
 * Fehlertexte nennen nur den HTTP-Status, nie den Antwort-Text.
 */
export async function mgmtGet(path, { fields, list, env = process.env, timeoutMs = 20_000 } = {}) {
  if (!Array.isArray(fields) || !fields.length) throw new Error('mgmtGet: fields (Feldliste) ist Pflicht');
  if (MGMT_SPERRE.some((re) => re.test(path))) throw new Error(`mgmtGet: ${path.split('?')[0]} liefert Geheimnisse und ist gesperrt`);
  const token = env.SUPABASE_MANAGEMENT_TOKEN;
  if (!token) throw new Error('SUPABASE_MANAGEMENT_TOKEN fehlt');
  const ref = supabaseRef(env);
  const p = path.replace('{ref}', ref || '');
  let res;
  try {
    res = await fetch(`${MGMT}${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Supabase-Verwaltung nicht erreichbar (${e?.name || 'Fehler'})`);
  }
  if (!res.ok) {
    await res.body?.cancel?.();
    const err = new Error(`Supabase-Verwaltung HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const body = await res.json();
  // list: die Antwort ist ein Objekt mit einer Liste darin ({keys:[...]}) —
  // dann die Felder je Listeneintrag waehlen, sonst ginge die Liste verloren.
  if (list) return Array.isArray(body?.[list]) ? pick(body[list], fields) : null;
  return pick(body, fields);
}

/** Namen einer Env-Datei mit Laenge und ungefaehrlichem Praefix (fuer Diagnosen). */
export function envNames(path) {
  const env = readEnvObject(path);
  return Object.entries(env).map(([name, v]) => {
    const s = String(v ?? '');
    const praefix = (/^(sb_secret_|sb_publishable_|sbp_|RGAPI-|github_pat_|gh[pousr]_|sk-ant-|vercel_blob_rw_|vc[pciakr]_|cf[au]t_|postgres(?:ql)?:\/\/|https?:\/\/|eyJ)/.exec(s) || [''])[0];
    return { name, laenge: s.length, praefix };
  });
}

/**
 * Verbindungsadresse zerlegen ohne `new URL()` (wirft mit dem Wert in der
 * Meldung). Das Passwort kommt nur als Laenge zurueck.
 */
export function parsePgUrl(url) {
  const m = /^postgres(?:ql)?:\/\/([^:/@]+):(.*)@([^:@/]+):(\d+)\/([^?]+)/.exec(String(url ?? ''));
  if (!m) return null;
  return { user: m[1], passwortLaenge: m[2].length, host: m[3], port: Number(m[4]), db: m[5] };
}

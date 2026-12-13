// Teil der Vertragspruefung (scripts/lib/contracts.mjs).
// Pruefart vercel-env (sicherheit/vercel-env), seit 13.12.2026.
// Importiert nie contracts.mjs (kein Ring).
//
// Warum: Am 11.12.2026 legte die Supabase-Verknuepfung aus dem Vercel-Marktplatz
// still 14 Eintraege im Live-Projekt an, darunter das alte JWT-Geheimnis, das
// Datenbank-Passwort und die Verwaltungsadresse. Der Code las keinen davon,
// niemand merkte es — bis zum 13.12. Dieser Vertrag faellt auf, wenn wieder
// ein Eintrag auftaucht, den niemand bewusst angelegt hat.
//
// Regeln:
//   rot   ein Eintrag mit configurationId (von einer Verknuepfung angelegt)
//   rot   ein Name ausserhalb allowedNames (contracts.json; der Test
//         scripts/lib/security-contracts.test.mjs prueft, dass jeder erlaubte Name vom Code
//         gelesen wird — die Liste kann also nicht still wachsen)
//   rot   ein Pflichtname (requiredNames) fehlt: Gegenprobe, dass die Abfrage
//         das richtige Projekt sieht und eine leere Liste nicht gruen wird
//   gelb  der Zugangsschluessel laeuft in weniger als 30 Tagen ab (tokenExpires)
//   error Schluessel fehlt, HTTP-Fehler, Zeitlimit — nie gruen
// Gelesen werden nur key, target, type, configurationId — nie Werte, nie
// decrypt. Der Schluessel ist projekt-gebunden und liegt nur fuer
// metastats-contracts.service in /etc/credstore (ImportCredential), nicht in der
// gemeinsamen Box-Umgebung, die 43 Dienste laden.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOnBox } from './core.mjs';

const DAY = 86_400_000;
export const VERCEL_CREDENTIAL = 'metastats-vercel-api.token';

export function evaluateVercelEnv({ envs, allowedNames, requiredNames = [], tokenExpires = null, now = Date.now() }) {
  if (!Array.isArray(envs)) return { status: 'error', detail: 'Antwort ohne Eintragsliste' };
  if (!Array.isArray(allowedNames) || !allowedNames.length) return { status: 'error', detail: 'Vertrag ohne allowedNames' };
  const erlaubt = new Set(allowedNames);
  const namen = new Set(envs.map((e) => e.key));
  const rot = [];
  const verkn = [...new Set(envs.filter((e) => e.configurationId).map((e) => e.key))].sort();
  if (verkn.length) rot.push(`${verkn.length} Eintrag/Eintraege von einer Verknuepfung angelegt: ${verkn.join(', ')}`);
  const fremd = [...namen].filter((n) => !erlaubt.has(n)).sort();
  if (fremd.length) rot.push(`nicht erlaubte Namen: ${fremd.join(', ')}`);
  const fehlt = requiredNames.filter((n) => !namen.has(n));
  if (fehlt.length) rot.push(`Pflichtnamen fehlen (falsches Projekt oder Liste leer?): ${fehlt.join(', ')}`);
  if (rot.length) return { status: 'broken', detail: rot.join('; ') };
  if (tokenExpires) {
    const tage = Math.floor((Date.parse(tokenExpires) - now) / DAY);
    if (!Number.isFinite(tage)) return { status: 'error', detail: 'tokenExpires ist kein Datum' };
    if (tage < 30) return { status: 'warn', detail: `Vercel-Pruefschluessel laeuft in ${Math.max(tage, 0)} Tagen ab — neuen anlegen (Ablauf in contracts.json nachziehen)` };
  }
  return { status: 'ok', detail: `${envs.length} Eintraege, ${namen.size} Namen, alle erlaubt, keine Verknuepfung` };
}

/** Schluessel aus systemd ImportCredential; nie aus der gemeinsamen Umgebung. */
export function readVercelToken(env = process.env) {
  const dir = env.CREDENTIALS_DIRECTORY;
  if (!dir) return null;
  try { return readFileSync(join(dir, VERCEL_CREDENTIAL), 'utf8').trim() || null; } catch { return null; }
}

export async function checkVercelEnv(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  if (!c.project) return r('error', 'Vertrag ohne project');
  const token = readVercelToken();
  if (!token) return r('error', `Vercel-Pruefschluessel fehlt (ImportCredential ${VERCEL_CREDENTIAL})`);
  let res;
  try {
    res = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(c.project)}/env`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return r('error', `Vercel nicht erreichbar (${e?.name || 'Fehler'})`);
  }
  if (!res.ok) {
    await res.body?.cancel?.();
    return r('error', `Vercel HTTP ${res.status}`);
  }
  let envs;
  try {
    const body = await res.json();
    // Sofort auf die vier Felder kuerzen: „plain"-Eintraege tragen ihren Wert im Klartext.
    envs = Array.isArray(body?.envs)
      ? body.envs.map((e) => ({ key: e.key, target: e.target, type: e.type, configurationId: e.configurationId ?? null }))
      : null;
  } catch {
    return r('error', 'Vercel-Antwort kein JSON');
  }
  const v = evaluateVercelEnv({ envs, allowedNames: c.allowedNames, requiredNames: c.requiredNames, tokenExpires: c.tokenExpires });
  return r(v.status, v.detail);
}

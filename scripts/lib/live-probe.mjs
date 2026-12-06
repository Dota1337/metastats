// Live-Nachweis nach einem Deploy mit Wiederholung: ein einzelner Abruf gegen
// die Live-Seite, der bei voruebergehenden Stoerungen bis zu dreimal laeuft.
//
// Herausgeloest aus refresh-riot-key.mjs am 06.12.2026. Dort wiederholte der
// Abruf nur HTTP 429; ein Zeitlimit oder ein abgerissener Socket brach den Lauf
// sofort ab, und die Schritte danach (Marktwert-Pass auf der Box,
// Wochen-Sammlung) fielen weg (Vorfall 03.12.2026). Das Skript startet beim
// Import seinen Ablauf, deshalb steht die Schleife hier — Abruf, Pause und Uhr
// werden uebergeben, der Test faehrt sie ohne Netz und ohne echte Zeit.
//
// Regeln:
//   - 200                            → fertig
//   - 503                            → sofort `stale-key` (die Route meldet einen
//                                      ungueltigen Key als 503 + riot_auth,
//                                      app/api/summoner/route.ts)
//   - 429/500/502/504, Netzfehler,
//     Zeitlimit (Fehlercode ETIMEDOUT) → Pause, nochmal
//   - jede andere Antwort            → sofort `unknown` (wie bisher)
//   - jeder andere Fehler (TypeError …) → unveraendert weiterwerfen
// Wiederholt wird nur der Abruf, nie der Deploy.

import { DeployError } from './vercel-deploy.mjs';

export const RETRY_STATUS = Object.freeze([429, 500, 502, 504]);
export const RETRY_NET_CODES = Object.freeze([
  'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH',
]);
export const PROBE_ATTEMPTS = 3;
export const PROBE_BUDGET_MS = 180_000;

async function bodyHead(r) {
  try { return String(await r.text()).slice(0, 200); } catch { return ''; }
}

/**
 * Fuehrt `request()` aus, bis die Live-Seite 200 liefert.
 *   request   async () => { status, text() } — ein einzelner Abruf
 *   sleep     async (ms) => void
 *   pauseMs   Pause zwischen zwei Versuchen
 *   label     Pfad fuer Meldungen (ohne Geheimnisse)
 *   attempts  hoechstens so viele Abrufe (Standard 3)
 *   budgetMs  Gesamtdeckel; eine Pause, die ihn reissen wuerde, findet nicht statt
 * Fehler: DeployError `stale-key` | `unknown`, oder der Fehler des Abrufs selbst.
 */
export async function probeLive({
  request, sleep, pauseMs, label,
  attempts = PROBE_ATTEMPTS, budgetMs = PROBE_BUDGET_MS,
  now = Date.now, log = (m) => console.log(m),
}) {
  const deadline = now() + budgetMs;
  let reason = '';
  let tries = 0;
  while (tries < attempts) {
    tries++;
    try {
      const r = await request();
      if (r.status === 200) return;
      if (r.status === 503) {
        throw new DeployError(`Live-Abruf ${label} antwortet HTTP 503: ${await bodyHead(r)}`, 'stale-key');
      }
      if (!RETRY_STATUS.includes(r.status)) {
        throw new DeployError(`Live-Abruf ${label} antwortet HTTP ${r.status}: ${await bodyHead(r)}`, 'unknown');
      }
      reason = `HTTP ${r.status}`;
    } catch (err) {
      if (err instanceof DeployError) throw err;
      const code = err?.code;
      if (!RETRY_NET_CODES.includes(code)) throw err;
      reason = code === 'ETIMEDOUT' ? 'Zeitlimit (ETIMEDOUT)' : `Netzfehler ${code}`;
    }
    if (tries >= attempts || now() + pauseMs >= deadline) break;
    log(`      Live-Abruf: ${reason} — Versuch ${tries + 1}/${attempts} in ${Math.round(pauseMs / 1000)} s.`);
    await sleep(pauseMs);
  }
  throw new DeployError(
    `Live-Abruf ${label} ohne Antwort nach ${tries} ${tries === 1 ? 'Versuch' : 'Versuchen'}: ${reason}`,
    'unknown',
  );
}

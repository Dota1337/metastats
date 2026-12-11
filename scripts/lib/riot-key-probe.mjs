// Gilt der LoL-Riot-Schluessel noch? Reine Logik fuer scripts/lol-key-check.mjs
// (Box-Waechter, alle 15 min). Anlass: 08.12. 01 MEZ – 09.12. 21 MEZ lieferten
// LoL-Rangliste und LoL-Spielersuche nur 503, weil der 24-h-Entwicklerschluessel
// abgelaufen war — gemeldet hat das niemand.
//
// Regel (Pruefer 10.12.2026):
//   200      → gueltig
//   401/403  → abgelehnt, aber nur, wenn die Gegenprobe mit dem TFT-Schluessel
//              200 liefert (lehnt Riot beide ab: Stoerung oder Sperre der Box,
//              kein Schluesselfehler)
//   sonst    → neutral (429, 5xx, Netzfehler, Zeitlimit): weder zaehlen noch
//              zuruecksetzen
// Gemeldet wird nach REJECT_AFTER Ablehnungen in Folge; die Meldung bleibt bei
// neutralen Laeufen stehen, nur ein „gueltig" hebt sie auf.

export const LOL_STATUS_URL = 'https://euw1.api.riotgames.com/lol/status/v4/platform-data';
export const TFT_STATUS_URL = 'https://euw1.api.riotgames.com/tft/status/v1/platform-data';
export const REJECT_AFTER = 2;
export const ALERT_KIND = 'lol-key-rejected';

/** HTTP-Status (oder null bei Netzfehler/Zeitlimit) → 'ok' | 'rejected' | 'neutral'. */
export function classifyRiotStatus(status) {
  if (status === 200) return 'ok';
  if (status === 401 || status === 403) return 'rejected';
  return 'neutral';
}

/** LoL-Ergebnis mit TFT-Gegenprobe → 'ok' | 'rejected' | 'neutral'. */
export function lolKeyVerdict({ lol, tft }) {
  const l = classifyRiotStatus(lol);
  if (l === 'ok') return 'ok';
  if (l === 'rejected' && classifyRiotStatus(tft) === 'ok') return 'rejected';
  return 'neutral';
}

/**
 * Naechster Zustand { streak, bad }. bad wird ab REJECT_AFTER Ablehnungen in
 * Folge wahr und bleibt es bis zum naechsten „ok".
 */
export function nextKeyState(prev, verdict) {
  const streak = Number.isInteger(prev?.streak) && prev.streak > 0 ? prev.streak : 0;
  const bad = prev?.bad === true;
  if (verdict === 'ok') return { streak: 0, bad: false };
  if (verdict === 'rejected') {
    const s = streak + 1;
    return { streak: s, bad: bad || s >= REJECT_AFTER };
  }
  return { streak, bad };
}

// --------------------------------------------------- Rotation (12.12.2026)
// scripts/refresh-riot-key.mjs prueft den neuen Schluessel vor dem Verteilen.
// Bis 12.12. ein einziger Abruf: jedes 401 brach sofort ab, auch beim frischen
// Schluessel, den Riot erst nach rund einer Minute annimmt (gemessen 12.11.:
// gespeichert 00:05:34, 401 um 00:06:13, 200 um 00:06:49), und jedes 429/5xx.
// Jetzt mit derselben Regel wie der Box-Waechter (TFT-Gegenprobe) und
// Wiederholung: 4 Versuche, 30 s nach „abgelehnt" (deckt ≥ 75 s), 10 s nach
// „neutral". Rein: schreibt keinen Waechter-Zustand (lol-key-check.mjs schreibt
// ohne Sperre, ein zweiter Schreiber verloere Eintraege).
export const VALIDATE_MAX_ATTEMPTS = 4;
export const VALIDATE_WAIT_REJECTED_MS = 30_000;
export const VALIDATE_WAIT_NEUTRAL_MS = 10_000;

/**
 * Gilt der LoL-Schluessel? probe(url, key) liefert Statuscode oder null und
 * wirft nie (probeStatus oder ein Adapter darauf). Ergebnis:
 *   verdict 'ok' | 'rejected' | 'neutral', lol/tft = Statuscodes des letzten
 *   Versuchs, attempts, tftMissing (ohne TFT-Schluessel keine Gegenprobe:
 *   dann gilt der LoL-Status allein, 401/403 = abgelehnt).
 * LoL 200 ist immer gueltig, unabhaengig von TFT.
 */
export async function validateLolKey({
  lolKey, tftKey, probe, sleep,
  maxAttempts = VALIDATE_MAX_ATTEMPTS,
  waitRejectedMs = VALIDATE_WAIT_REJECTED_MS,
  waitNeutralMs = VALIDATE_WAIT_NEUTRAL_MS,
}) {
  const tftMissing = !tftKey;
  for (let attempt = 1; ; attempt++) {
    const lol = await probe(LOL_STATUS_URL, lolKey);
    const lolClass = classifyRiotStatus(lol);
    const tft = lolClass === 'ok' || tftMissing ? null : await probe(TFT_STATUS_URL, tftKey);
    const verdict = lolClass === 'ok' ? 'ok' : tftMissing ? lolClass : lolKeyVerdict({ lol, tft });
    if (verdict === 'ok' || attempt >= maxAttempts) return { verdict, lol, tft, attempts: attempt, tftMissing };
    await sleep(verdict === 'rejected' ? waitRejectedMs : waitNeutralMs);
  }
}

/** Ein Abruf, der nie wirft: Statuscode oder null. Antworttext wird verworfen. */
export async function probeStatus(url, key, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  if (!key) return null;
  try {
    const res = await fetchImpl(url, {
      headers: { 'X-Riot-Token': key },
      signal: AbortSignal.timeout(timeoutMs),
    });
    try { await res.body?.cancel?.(); } catch { /* egal */ }
    return Number.isInteger(res.status) ? res.status : null;
  } catch {
    return null;
  }
}

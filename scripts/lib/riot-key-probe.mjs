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

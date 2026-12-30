// Neue Versuche fuer den Hoechstwerte-Lauf (freeze-marketvalue-peaks.mjs --auto).
// Der Lauf ist beliebig wiederholbar (Werte nur nach oben, Wartelisten erst nach
// Erfolg geloescht); eine kurze Stoerung soll ihn nicht 6 h ausfallen lassen.

export const PEAKS_RETRY_WAITS_MS = [60_000, 300_000];
// Danach kein neuer Versuch mehr: die Unit bricht nach 2 h ab (TimeoutStartSec).
export const PEAKS_RETRY_MAX_ELAPSED_MS = 3_600_000;

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** fn ausfuehren; bei Fehler cleanup, warten, neu. Der letzte Fehler wird geworfen. */
export async function runWithRetries(fn, {
  waitsMs = [], maxElapsedMs = PEAKS_RETRY_MAX_ELAPSED_MS, cleanup = async () => {}, onRetry = () => {},
  wait = sleep, now = Date.now,
} = {}) {
  const start = now();
  for (let n = 0; ; n++) {
    try {
      return await fn();
    } catch (err) {
      if (n >= waitsMs.length || now() - start >= maxElapsedMs) throw err;
      onRetry(err, n + 1, waitsMs[n]);
      await cleanup();
      await wait(waitsMs[n]);
    }
  }
}

// Parallele Abrufe mit fester Reihenfolge (Teil 3, 3-Stunden-Stuecke).
//
// Der Tagessammler wartete jede Riot-Anfrage einzeln ab — bei weit entfernten
// Regionen (kr, vn2) war die Laufzeit damit an die Antwortzeit gebunden, nicht
// an Riots Grenze. Hier laufen bis zu `concurrency` Anfragen gleichzeitig; das
// Tempo begrenzt weiter der Riot-Client (gemeinsames Fenster, 429 haelt alle an).
//
// Wichtig fuer gleiche Tageszahlen: die Ergebnisse werden in GENAU der
// Reihenfolge verarbeitet, in der sie ohne Parallelitaet verarbeitet wuerden.
// Mit concurrency=1 ist der Ablauf identisch zum alten Code.

/**
 * Arbeitet `items` mit bis zu `concurrency` gleichzeitigen `work`-Aufrufen ab.
 * Stoppt `shouldStop()` den Lauf, werden keine neuen Eintraege mehr begonnen;
 * laufende laufen zu Ende. `done[i]` sagt, welcher Eintrag fertig wurde.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, i: number) => Promise<R>} work
 * @param {{ shouldStop?: () => boolean }} [opts]
 * @returns {Promise<{ results: R[], done: boolean[] }>}
 */
export async function mapPool(items, concurrency, work, { shouldStop = () => false } = {}) {
  const results = new Array(items.length);
  const done = new Array(items.length).fill(false);
  const n = Math.max(1, Math.floor(Number(concurrency)) || 1);
  let next = 0;
  let firstError = null;
  async function worker() {
    for (;;) {
      if (firstError || shouldStop()) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await work(items[i], i);
        done[i] = true;
      } catch (err) {
        firstError ??= err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  if (firstError) throw firstError;
  return { results, done };
}

/**
 * Wie mapPool, aber `consume(result, item, i)` laeuft streng in Index-Reihenfolge,
 * und hoechstens `maxAhead` Ergebnisse warten gleichzeitig (Speicher: ein
 * Spiel sind ~18 KB Text). `consume` muss synchron sein.
 * Nach einem Stopp ist genau ein lueckenloser Anfang verarbeitet — wie das
 * `break` der alten Schleife.
 * @returns {Promise<{ consumed: number, stopped: boolean }>}
 */
export async function orderedPool(items, { concurrency = 1, maxAhead, shouldStop = () => false } = {}, work, consume) {
  const n = Math.max(1, Math.floor(Number(concurrency)) || 1);
  const ahead = Math.max(n, Number.isFinite(maxAhead) ? maxAhead : n * 4);
  const buf = new Map();
  let next = 0;
  let consumed = 0;
  let stopped = false;
  let firstError = null;
  let waiters = [];
  const wakeAll = () => { const w = waiters; waiters = []; for (const r of w) r(); };
  const drain = () => {
    while (buf.has(consumed)) {
      const v = buf.get(consumed);
      buf.delete(consumed);
      try {
        consume(v, items[consumed], consumed);
      } catch (err) {
        firstError ??= err;
      }
      consumed++;
    }
    wakeAll();
  };
  async function worker() {
    try {
      for (;;) {
        if (firstError) return;
        if (shouldStop()) { stopped = true; return; }
        if (next >= items.length) return;
        if (next >= consumed + ahead) {
          await new Promise((r) => waiters.push(r));
          continue;
        }
        const i = next++;
        let v;
        try {
          v = await work(items[i], i);
        } catch (err) {
          firstError ??= err;
          v = undefined;
        }
        buf.set(i, v);
        drain();
      }
    } finally {
      wakeAll();
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  if (firstError) throw firstError;
  return { consumed, stopped };
}

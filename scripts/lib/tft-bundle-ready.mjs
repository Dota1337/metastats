// Liegt das Asset-Bundle des Sets auf diesem Rechner? Gebraucht vom Tagestreiber
// (crawl-allranks-all-regions.mjs), bevor er Kinder startet.
//
// Warum (Set-19-Vorbereitung, 30.11.2026): Nach einem Set-Wechsel steht
// tft-set.json auf der Box schon auf dem neuen Set, das Bundle kommt erst mit dem
// naechsten Deploy. Ohne Bundle klassifiziert classifyComp ohne Kosten-Map und
// Fragment-Traits (scripts/lib/tft-classify-comp.mjs, nur ein Log-Eintrag) — die
// falschen Comp-Familien landen dauerhaft in den Tagestabellen, und weil das Kind
// mit Exit 0 endet, gilt der Tag als erledigt.
//
// Geprueft im Treiber, nicht im Kind: ein Kind-Abbruch zaehlt als Fehlversuch der
// Region, nach DEFAULT_MAX_ATTEMPTS gaebe der Treiber den Tag auf. Der Treiber
// wartet stattdessen und endet ohne Fehlversuch; der Cursor bleibt gesaet, die
// Nachhol-Laeufe des Waechters greifen den Tag spaeter auf.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Untergrenze Units im Bundle (Set 18: 91 Eintraege, ein Wechseltag kann darunter liegen). */
export const MIN_BUNDLE_CHAMPIONS = 40;
export const BUNDLE_WAIT_MS = 3 * 3600_000;
export const BUNDLE_POLL_MS = 60_000;

/** { ok: true, champions } oder { ok: false, why }. */
export function bundleReady(root, set) {
  const file = `public/tft-assets-${set}.json`;
  const path = resolve(root, file);
  if (!existsSync(path)) return { ok: false, why: `${file} fehlt` };
  let bundle;
  try { bundle = JSON.parse(readFileSync(path, 'utf8')); } catch (err) {
    return { ok: false, why: `${file} unlesbar (${err?.message ?? err})` };
  }
  if (bundle?.set !== set) return { ok: false, why: `${file} traegt Set ${bundle?.set}` };
  const champions = Object.keys(bundle?.champions ?? {}).length;
  if (champions < MIN_BUNDLE_CHAMPIONS) return { ok: false, why: `${file} hat nur ${champions} Units (min ${MIN_BUNDLE_CHAMPIONS})` };
  return { ok: true, champions };
}

/**
 * Schutz fuer Schreiber, die einzelne Spiele einordnen und speichern
 * (refreshPlayerMatchCache, 06.12.2026): kein Spiel wird ohne die Set-Datei
 * seines Sets eingeordnet. `ready(set)` → { ok, why } (classifierBundleReady).
 *
 * gate(set, 'skip'): nicht bereit → 'skip' (der Aufrufer speichert das Spiel
 *   nicht; es fehlt im Cache und wird beim naechsten Abruf neu geholt).
 * gate(set, 'wait'): nicht bereit → warten, alle Aufrufer desselben Sets teilen
 *   sich EIN Warten. Kommt die Datei nicht binnen timeoutMs, wirft es (code
 *   BUNDLE_MISSING) — der Spieler faellt in diesem Lauf aus, statt mit falschen
 *   Comps gespeichert zu werden. Danach wird fuer dieses Set nicht noch einmal
 *   gewartet, nur geprueft: sonst wartete jeder weitere Spieler erneut Stunden.
 * Ergebnis 'ok' | 'skip'. Zeit und Schlaf sind fuer Tests einspeisbar.
 */
export function createBundleGate({
  ready, timeoutMs = BUNDLE_WAIT_MS, pollMs = BUNDLE_POLL_MS, log = () => {},
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const waits = new Map();
  const gaveUp = new Set();
  return async function gate(set, mode = 'wait') {
    let res = ready(set);
    if (res.ok) return 'ok';
    if (mode === 'skip') return 'skip';
    if (!gaveUp.has(set)) {
      if (!waits.has(set)) {
        log(`${res.why} — warte bis zu ${Math.round(timeoutMs / 60_000)} min auf die Set-Datei`);
        const p = (async () => {
          const start = now();
          let r = ready(set);
          while (!r.ok && now() - start < timeoutMs) {
            await sleep(pollMs);
            r = ready(set);
          }
          if (r.ok) log(`Set-Datei fuer Set ${set} da nach ${Math.round((now() - start) / 60_000)} min`);
          else gaveUp.add(set);
          return r;
        })();
        waits.set(set, p);
        p.finally(() => { if (waits.get(set) === p) waits.delete(set); });
      }
      res = await waits.get(set);
      if (res.ok) return 'ok';
    }
    throw Object.assign(new Error(`bundle_missing: ${res.why}`), { code: 'BUNDLE_MISSING' });
  };
}

/**
 * Wartet, bis bundleReady ok ist, hoechstens timeoutMs. Gibt das letzte Ergebnis
 * zurueck (ok oder der letzte Grund). Zeit und Schlaf sind fuer Tests einspeisbar.
 */
export async function waitForBundle(root, set, {
  timeoutMs = BUNDLE_WAIT_MS, pollMs = BUNDLE_POLL_MS, log = () => {},
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const start = now();
  let res = bundleReady(root, set);
  while (!res.ok && now() - start < timeoutMs) {
    log(res.why, Math.round((now() - start) / 60_000));
    await sleep(pollMs);
    res = bundleReady(root, set);
  }
  return res;
}

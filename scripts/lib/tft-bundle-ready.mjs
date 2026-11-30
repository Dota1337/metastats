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

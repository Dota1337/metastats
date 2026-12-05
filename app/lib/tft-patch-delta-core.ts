// Δ-Formel der Statistik-Listen ohne Importe: Website (tft-patch-delta.ts
// re-exportiert alles von hier) und Overwolf-App (Comp-Δ aus den Familien-
// Summen der Companion-Huelle) rechnen mit derselben Datei. Waechter:
// app/lib/companion-app-imports.test.mjs.

// Ab so vielen Spielen je Patch-Seite zeigt eine Zeile ein Δ, darunter „—"
// (User 18.10.2026: „reduziere die Mindestmenge auf 150 Spiele").
export const PATCH_DELTA_MIN_GAMES = 150;

/** Δ einer Zeile. deltaAvgPlace = jetzt − vorher (negativ = besser), null
 *  unter PATCH_DELTA_MIN_GAMES auf einer der beiden Seiten. */
export interface PatchDelta {
  deltaAvgPlace: number | null;
  avgPlaceNow: number | null;
  avgPlacePrev: number | null;
  gamesNow: number;
  gamesPrev: number;
  isNew: boolean;
}

/** Summe einer Seite: Spiele und Σ Platz (a × g). */
export interface PatchDeltaSum { g: number; s: number }

/** Δ aus den Summen beider Seiten. `allowNew`: „NEU", wenn die Zeile im
 *  Vorpatch fehlt (nicht bei Comps — Cluster entstehen und vergehen mit der
 *  Klassifikation, ein neuer Schluessel ist keine neue Comp). */
export function deltaFromSums(now: PatchDeltaSum | undefined, prev: PatchDeltaSum | undefined, allowNew: boolean): PatchDelta | null {
  const gNow = now?.g ?? 0;
  const gPrev = prev?.g ?? 0;
  if (gNow <= 0 && gPrev <= 0) return null;
  const avgNow = gNow > 0 ? now!.s / gNow : null;
  const avgPrev = gPrev > 0 ? prev!.s / gPrev : null;
  const enough = gNow >= PATCH_DELTA_MIN_GAMES && gPrev >= PATCH_DELTA_MIN_GAMES;
  return {
    deltaAvgPlace: enough && avgNow != null && avgPrev != null ? avgNow - avgPrev : null,
    avgPlaceNow: avgNow,
    avgPlacePrev: avgPrev,
    gamesNow: gNow,
    gamesPrev: gPrev,
    isNew: allowNew && gPrev <= 0 && gNow >= PATCH_DELTA_MIN_GAMES,
  };
}

/**
 * Comp-Seiten vorab je Familien-Schluessel (compTraitFamilyKey des Clusters)
 * summiert: [Spiele jetzt, Σ Platz jetzt, Spiele vorher, Σ Platz vorher].
 * Liefert die Companion-Huelle; die App summiert damit ueber die Δ-Schluessel
 * einer Comp (compDeltaKeysOf) — dieselbe Summe wie attachPatchDeltas, weil
 * jeder Cluster genau einem Familien-Schluessel gehoert.
 */
export type PatchDeltaFamilySums = Record<string, [number, number, number, number]>;

export function familyDeltaFromSums(sums: PatchDeltaFamilySums, keys: Iterable<string>): PatchDelta | null {
  const now: PatchDeltaSum = { g: 0, s: 0 };
  const prev: PatchDeltaSum = { g: 0, s: 0 };
  for (const k of new Set(keys)) {
    const x = sums[k];
    if (!x) continue;
    now.g += x[0]; now.s += x[1]; prev.g += x[2]; prev.s += x[3];
  }
  return deltaFromSums(now, prev, false);
}

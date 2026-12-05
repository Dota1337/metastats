// Reihen der Comp-Uebersicht (Kacheln, /tft/comps/atlas): nach Kosten 5 → 1
// oder nach Tier S+ … C, darunter „—" (unter der Mindest-Spielzahl). Reihen nur,
// wenn belegt. Ohne Importe ausser der Tier-Reihenfolge, damit die Overwolf-App
// dieselbe Regel nutzt wie die Website.

import { TIER_LETTERS, type TierLetter } from './tft-tier-order';

export type AtlasGroup = 'cost' | 'tier';

/** Kosten-Reihen von oben nach unten (Fast 9, Fast 8, Reroll). */
export const ATLAS_COSTS: readonly number[] = [5, 4, 3, 2, 1];

export type AtlasCoreRow<T> =
  | { kind: 'cost'; cost: number; items: T[] }
  | { kind: 'tier'; tier: TierLetter | null; items: T[] };

/**
 * `items` in der gezeigten Reihenfolge, schon ohne Doppel und ohne Comps ohne
 * Kosten (die zeigt keine der beiden Ansichten). Kosten ausserhalb 1–5 fehlen
 * in der Kosten-Ansicht, stehen aber in der Tier-Ansicht — wie bisher auf der Seite.
 */
export function atlasRows<T>(
  items: readonly T[],
  group: AtlasGroup,
  costOf: (x: T) => number,
  tierOf: (x: T) => TierLetter | null,
): AtlasCoreRow<T>[] {
  if (group === 'tier') {
    const byTier = new Map<TierLetter | null, T[]>();
    for (const x of items) {
      const tier = tierOf(x);
      const list = byTier.get(tier);
      if (list) list.push(x); else byTier.set(tier, [x]);
    }
    return [...TIER_LETTERS, null]
      .filter(tier => (byTier.get(tier)?.length ?? 0) > 0)
      .map(tier => ({ kind: 'tier' as const, tier, items: byTier.get(tier)! }));
  }
  const byCost = new Map<number, T[]>();
  for (const x of items) {
    const cost = costOf(x);
    const list = byCost.get(cost);
    if (list) list.push(x); else byCost.set(cost, [x]);
  }
  return ATLAS_COSTS
    .filter(c => (byCost.get(c)?.length ?? 0) > 0)
    .map(c => ({ kind: 'cost' as const, cost: c, items: byCost.get(c)! }));
}

// Tier-Buchstaben und ihre Reihenfolge, ohne Importe: die Overwolf-App bindet
// diese Datei per Vite ein (tft-tier-letter.ts zieht ueber i18n React mit und
// ginge dort nicht). Die Grenzen selbst stehen in tft-tier-letter.ts.

export type TierLetter = 'S+' | 'S' | 'A' | 'B' | 'C';

/** Beste zuerst. */
export const TIER_LETTERS: readonly TierLetter[] = ['S+', 'S', 'A', 'B', 'C'];

export type EntityKind = 'units' | 'items' | 'comps';

/** Darunter kein Buchstabe („—"), Zufallswerte sollen nicht in S+ landen. */
export const TIER_MIN_GAMES: Record<EntityKind, number> = { units: 200, items: 150, comps: 50 };

export function isTierLetter(v: unknown): v is TierLetter {
  return typeof v === 'string' && (TIER_LETTERS as readonly string[]).includes(v);
}

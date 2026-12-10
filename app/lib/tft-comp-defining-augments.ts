// box-geladen: die Box laedt diese Datei ueber scripts/lib/tft-comp-defining-augments.mjs
// (Weiterleitung, seit 10.12.2026). Nur Node-taugliches TS: Importe mit Endung,
// kein enum, kein process.env, kein next/react — prueft scripts/check-box-imports.mjs.
// Einzige Quelle; die fruehere MJS-Kopie ist jetzt die Weiterleitung.
//
// Kuratierte Liste von Augments, die die Spielweise einer Comp so stark
// prägen, dass sie als eigenständige Sub-Cluster geführt werden sollten.
// Hero-Augments sind NICHT hier — sie wirken bereits via carryFromAugments
// in classifyComp als Carry-Picker.
//
// Auswahlkriterium: das Augment ändert den Win-Plan (Reroll-Incentive,
// 2-Cost-Stacking, spezifischer Cap-Out-Pfad) oder erzwingt eine
// signifikant andere Item-/Level-Strategie. Reine Stat-Buff-Augments
// (z.B. Component Crafting, Wandering Trainer) sind KEIN comp-definer.
//
// Mapping: Augment-ApiName → Kurzform-Slug, der als Cluster-Key-Suffix
// `~<slug>` an den base-Key gehängt wird. Slug wird auch im UI als
// Comp-Variant-Label verwendet (lookup via assets.items[apiName].name
// für den lesbaren Namen).
//
// Bei neuen Sets: Liste anhand `desc`-Inspektion erweitern, NICHT raten
// — Fehlinterpretation von TwoTanky (2-Copy-Reroll-Augment statt
// Tank-Item-Build) 2026-06-15 war Folge genau dieser Faulheit.
export const COMP_DEFINING_AUGMENTS = new Map<string, string>([
  // Two Tanky — fielding 2 copies of a champ grants +500 HP each; 3-star
  // gibt extra 2-star copy. Klassisches Reroll-Incentive-Augment.
  ['TFT_Augment_TwoTanky', 'TwoTanky'],
]);

/**
 * Sucht in einer Augments-Liste das erste comp-definierende Augment und
 * returnt seinen Slug — oder null wenn keines getroffen wurde. Reihenfolge
 * entspricht der ursprünglichen Riot-Reihenfolge (Augment 1-1 zuerst).
 */
export function compDefiningAugmentSlug(augments: readonly string[] | null | undefined): string | null {
  if (!Array.isArray(augments)) return null;
  for (const a of augments) {
    if (!a) continue;
    const slug = COMP_DEFINING_AUGMENTS.get(a);
    if (slug) return slug;
  }
  return null;
}

/**
 * Anzeige-Filter: ~TwoTanky wurde bis 2026-09-13 aus doppelten Einheiten
 * geraten (Riot liefert keine Augments mehr). Alte Cluster-Keys tragen den
 * Suffix noch, das Etikett ist aber falsch — daher nie anzeigen.
 */
export function shownAugmentSlug(slug: string | null | undefined): string | null {
  return slug && slug !== 'TwoTanky' ? slug : null;
}

/**
 * Reverse-lookup: aus dem Sub-Cluster-Slug die ursprüngliche Augment-ApiName,
 * die das Frontend benötigt, um den lesbaren Namen aus dem CDragon-Bundle
 * zu lesen (assets.items[apiName].name).
 */
export function compDefiningAugmentApiNameFromSlug(slug: string): string | null {
  for (const [apiName, s] of COMP_DEFINING_AUGMENTS) {
    if (s === slug) return apiName;
  }
  return null;
}

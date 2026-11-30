// Schutz fuer die Skripte, die tactics.tools-Listen per Augment-NAME gegen das
// eingecheckte Bundle (public/tft-assets.json) legen und nach `bundle.set`
// benennen: refresh-augment-tiers.mjs, refresh-augment-stages.mjs und
// refresh-patch-notes.mjs (nur die erste Pruefung).
//
// Warum (Set-19-Vorbereitung, 30.11.2026): tft-data-refresh.yml laesst diese
// Skripte VOR dem Bundle laufen. Im ersten Lauf nach einem Set-Wechsel ist das
// eingecheckte Bundle noch das alte Set — ohne Schutz landeten Set-19-Daten in
// den -18-Dateien. Und solange tactics.tools noch das alte Set zeigt, traefen
// rund zwei Drittel der Namen trotzdem (Augments tragen ueber Sets hinweg
// denselben Namen) und bekaemen die Werte des alten Sets.
//
// Beide Faelle enden als Uebergehen mit Exit 0: der naechste volle Lauf (die Box
// stoesst tft-data-refresh alle 3 h an) holt es nach.

/** Hoechster Anteil tactics.tools-Namen, die nicht im Bundle stehen duerfen (Set 18 am 30.11.: ~2 %). */
export const MAX_UNKNOWN_SHARE = 0.1;

/** Grund zum Uebergehen, wenn das Bundle nicht das gegatete Set ist, sonst null. */
export function bundleSetMismatch(bundleSet, gatedSet) {
  if (typeof gatedSet !== 'number') return null; // ohne tft-set.json wie bisher
  if (bundleSet === gatedSet) return null;
  return `Bundle ist Set ${bundleSet}, tft-set.json sagt Set ${gatedSet} — erst das Bundle, der naechste Lauf holt es nach`;
}

/** Grund zum Uebergehen, wenn zu viele tactics.tools-Namen nicht im Bundle stehen, sonst null. */
export function sourceSetMismatch(unknown, total, max = MAX_UNKNOWN_SHARE) {
  if (!(total > 0)) return null;
  const share = unknown / total;
  if (share <= max) return null;
  return `${unknown} von ${total} tactics.tools-Namen (${(share * 100).toFixed(1)} %) nicht im Bundle `
    + `(max ${max * 100} %) — tactics.tools zeigt vermutlich noch ein anderes Set`;
}

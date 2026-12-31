// Offene Verweise in Riots Texten: `{Augment.Variant.MagicRoll.Reward}` steht nur im
// Spiel fuer einen Wert, ausserhalb kennt ihn keine Quelle. Seit dem Datenlauf vom
// 30.12.2026 liefert CommunityDragon sie in Set-19-Texten.
//
// Nur auf Beschreibungstexte anwenden, nie auf das ganze Bundle: `tags` enthaelt
// gueltige Werte wie `{ce1fd21c}`. Doppelte Klammern (`{{TFT_Keyword_X}}`) bleiben,
// daraus macht die Anzeige ein Wort (app/lib/tft-desc-format.ts).

const OPEN = /(?<!\{)\{[A-Za-z][\w.]*\}(?!\})/g;

/** Ersetzt offene Verweise durch ein Leerzeichen. Vor jeder Regel aufrufen, die Leerzeichen nach Punkten setzt. */
export function dropOpenPlaceholders(text) {
  return typeof text === 'string' ? text.replace(OPEN, ' ') : text;
}

// HTML-Lesen fuer Liquipedia-Spielerseiten (scripts/enrich-tft-pro-history.mjs).
// Eigene Datei seit 10.12.2026 (Test ohne Treiber-Import). Bewusst NICHT mit
// stripTags aus lib/tft-tournament-parse.mjs zusammengelegt: die dekodiert mehr
// Entities und fasst Leerraum zusammen — das aenderte Platz-Erkennung und
// Turniernamen im Anreicherer.

export const stripTags = (s) =>
  String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#8211;/g, '–')
    .replace(/&#039;/g, "'")
    .trim();

// Gesamtpreisgeld aus der Infobox-Zeile "Approx. Total Winnings:".
//
// Warum das jetzt gebraucht wird: die Summe kam frueher aus den Eintraegen der
// /Results-Unterseite. Die holen wir nur noch in langsamer Rotation (Liquipedia
// erlaubt 1 parse-Request / 30 s), und die Hauptseite listet nur die besten
// Platzierungen — bei Setsuko 11 statt 55. Wuerden wir weiter summieren, faellt
// das Preisgeld beim flachen Lauf auf einen Bruchteil.
//
// Liquipedias eigener Aggregatwert ist ohnehin die bessere Quelle: er ist
// vollstaendig und genau der Wert, gegen den crawl-tft-pro-portal-stats
// gegenprueft.
//
// Rueckgabe null heisst "nicht gefunden" und darf NICHT als 0 geschrieben
// werden — sonst loeschen wir bei einer Markup-Aenderung stillschweigend alle
// Preisgelder.
export function extractTotalWinnings(html) {
  const m = html.match(/infobox-description">\s*Approx\.?\s*Total\s+Winnings:\s*<\/div>\s*<div[^>]*>([\s\S]{0,200}?)<\/div>/i);
  if (!m) return null;
  const txt = stripTags(m[1]).trim();
  // Format ist "$102,158" — Tausendertrenner raus, alles andere verwerfen.
  const digits = txt.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

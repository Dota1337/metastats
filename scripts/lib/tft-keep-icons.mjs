// Bildpfade von CommunityDragon, die unser Bild-Weiterleiter nicht ausliefert,
// durch das Bild des letzten Bundles ersetzen (User 30.12.2026: „die bisherigen
// Bilder bleiben").
//
// Anlass: Ende 12/2026 zogen 341 von 371 aktiven Augments und 161 von 164 aktiven
// Items nach `tft/plugins/gamefeatures/set_19/…` um. Der Weiterleiter antwortet
// dort mit 404, und die neuen Augment-Bilder sind teils pink-blaue Rohfassungen.
// Die alten Dateien unter `assets/` liegen weiter bei CommunityDragon.
//
// Bewusst VOR allem anderen (direkt nach dem Abruf): Augment-Stufe und die
// Erkennung von Augments in items{} haengen am alten Bildordner.
import { isAllowedPath } from './tft-image-paths.mjs';

/** Kann die Seite dieses Bild zeigen? Eigene Datei oder vom Weiterleiter erlaubt. */
export function isServableIcon(icon) {
  return typeof icon === 'string' && (icon.startsWith('/tft-extra/') || isAllowedPath(icon));
}

/**
 * Aendert `items[].icon` an Ort und Stelle. Ohne brauchbares altes Bild wird es
 * leer — dann greifen eigene Datei und MetaTFT-Abruf (tft-metatft-source.mjs).
 * @returns {{ kept: number, emptied: string[] }}
 */
export function keepServableIcons(items, lastBundle, normalize) {
  let kept = 0;
  const emptied = [];
  for (const it of items || []) {
    if (!it?.apiName) continue;
    const path = normalize(it.icon);
    if (!path || path === 'none' || isServableIcon(path)) continue;
    const prev = [lastBundle?.items?.[it.apiName]?.icon, lastBundle?.augments?.[it.apiName]?.icon].find(isServableIcon);
    it.icon = prev ?? '';
    if (prev) kept++; else emptied.push(it.apiName);
  }
  return { kept, emptied };
}

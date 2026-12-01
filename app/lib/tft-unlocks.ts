import marker from './tft-unlocks.generated.json';

// Seite /tft/unlocks (Set 19: Units, die erst nach einer Aufgabe im eigenen Laden
// stehen). Ob es sie gibt, entscheidet EIN Merker, den scripts/build-known-ids.mjs
// beim Bauen aus public/tft-assets-<Set>.json schreibt: Unlock-Units des laufenden
// Sets mit Freischalt-Bedingung (`unlockInfo`, fetch-tft-assets.mjs). Menue (Nav),
// 404 (middleware), Sitemap und Seite fragen alle hier — ohne Unlock-Units
// verschwindet die Seite ueberall zugleich, mit dem naechsten Deploy.
export const UNLOCKS_PATH = '/tft/unlocks';

const m = marker as { set: number | null; count: number };
export const TFT_UNLOCKS_ACTIVE: boolean = Number(m.count) > 0;

export function isUnlocksPath(path: string): boolean {
  return path === UNLOCKS_PATH || path.startsWith(`${UNLOCKS_PATH}/`);
}

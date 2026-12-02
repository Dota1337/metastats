import marker from './tft-tables.generated.json';

// Seite /tft/tools/tables (Loot-Tabellen). Ob es sie gibt, entscheidet EIN Merker, den
// scripts/build-known-ids.mjs beim Bauen aus public/tft-loot-tables-<Set>.json schreibt:
// Zahl der Tabellen des laufenden Sets. Menue (Nav) und 404 (middleware) fragen hier —
// ohne Tabellen-Datei verschwindet die Seite ueberall zugleich, mit dem naechsten Deploy.
// Anlass: Set 19 startete ohne Tabellen-Datei, die Seite zeigte drei leere Reiter.
export const TABLES_PATH = '/tft/tools/tables';

const m = marker as { set: number | null; count: number };
export const TFT_TABLES_ACTIVE: boolean = Number(m.count) > 0;

export function isTablesPath(path: string): boolean {
  return path === TABLES_PATH || path.startsWith(`${TABLES_PATH}/`);
}

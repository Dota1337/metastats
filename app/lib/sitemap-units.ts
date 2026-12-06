// Unit-Detailseiten der Sitemap (app/sitemap.ts).
//
// Quelle ist die Units-Liste der Standardansicht (alle Regionen, 3 Tage,
// Standard-Rang, aktueller Patch). Fehlt deren Snapshot — am 04.12.2026 nach
// einem 502 im Publisher einen Tag lang —, stand die Sitemap ohne Units da.
// Dann ersatzweise dieselbe Liste ueber 7, dann 1 Tag (beide im Publisher-
// Vorrat, app/lib/snapshot-matrix.ts PRIMARY_DAYS), mit derselben Grenze.
// Ein Ersatz gilt nur fuer diesen Abruf (keep: false), damit die Sitemap beim
// naechsten Abruf wieder die Standardansicht versucht.
// Kein Ersatz aus dem Asset-Bundle: dort stehen auch Units ohne Kosten und
// ohne Traits, deren Seiten fast leer sind (Architekten-Verdict 06.12.2026).

// Units mit weniger Spielen sind Randerscheinungen (Beschwoerungen, kaum
// gespielte Fuenfer) — deren Detailseiten haben zu wenig Inhalt.
export const MIN_UNIT_GAMES = 100;
// Standardansicht zuerst, dann die Ersatz-Fenster.
export const UNIT_SITEMAP_DAYS = [3, 7, 1] as const;

export interface UnitRow { characterId?: string; games?: number }

/** Unit-IDs mit Detailseite: im Bundle bekannt und mindestens minGames Spiele. */
export function unitSitemapIds(
  units: readonly UnitRow[],
  champions: Record<string, unknown>,
  minGames: number = MIN_UNIT_GAMES,
): string[] {
  return units
    .filter(u => typeof u.characterId === 'string' && Boolean(champions[u.characterId]) && (u.games ?? 0) >= minGames)
    .map(u => u.characterId!);
}

/**
 * Erste Units-Liste in der Reihenfolge UNIT_SITEMAP_DAYS. `load(days)` liefert
 * den Payload des Snapshots oder null; ein Fehler zaehlt wie ein fehlender
 * Snapshot. keep = Standardansicht (darf gemerkt werden).
 */
export async function loadUnitRows(
  load: (days: number) => Promise<unknown>,
): Promise<{ units: UnitRow[]; days: number; keep: boolean } | null> {
  for (const days of UNIT_SITEMAP_DAYS) {
    const payload = await load(days).catch(() => null);
    const units = (payload as { units?: unknown } | null | undefined)?.units;
    if (Array.isArray(units) && units.length > 0) {
      return { units: units as UnitRow[], days, keep: days === UNIT_SITEMAP_DAYS[0] };
    }
  }
  return null;
}

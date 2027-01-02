// Item-Suche im Build- und Item-Bereich der Unit-Seite, ohne React (Plan 02.01.2027).
import type { ExplorerQuery, ExplorerResponse } from './tft-explorer-query';
import { normText } from './tft-norm-text';
import { buildsWithCount, scoreBuildsLike, type Scored } from './tft-unit-build-score';
import type { UnitBuildRow } from './tft-unit-basic-builds';
import { isAugmentGranted, maxItemGamesOf, type UnitBuildsSource } from './tft-unit-builds-view';

/** Zeilen-Deckel des Dienstes (ROW_LIMIT in scripts/lib/explorer-query.mjs, Test haelt beide gleich). */
export const EXPLORER_ROW_LIMIT = 500;
/** Ein Build hat hoechstens 3 Items. */
export const MAX_ITEM_PICKS = 3;

export interface ItemOption { id: string; label: string; norms: string[] }

/** Auswaehlbare Items der Unit, meistgespielte zuerst; Name uebersetzt + englisch suchbar. */
export function itemOptions(
  items: readonly Scored<UnitBuildRow>[], builds: readonly Scored<UnitBuildRow>[],
  labelOf: (id: string) => string | null | undefined, nameOf: (id: string) => string | null | undefined,
): ItemOption[] {
  const ids = new Set([...items].sort((a, b) => b.row.games - a.row.games).map(s => s.row.key));
  for (const s of builds) for (const id of s.row.key.split('|')) ids.add(id);
  const out: ItemOption[] = [];
  for (const id of ids) {
    const label = labelOf(id) || nameOf(id);
    if (label) out.push({ id, label, norms: [...new Set([label, nameOf(id) || ''].map(normText).filter(Boolean))] });
  }
  return out;
}

/** Treffer zum Suchtext, Wortanfang zuerst; leerer Text = null (kein Filter). */
export function matchItems(options: readonly ItemOption[], text: string): ItemOption[] | null {
  const q = normText(text);
  if (!q) return text.trim() ? [] : null;
  const starts = options.filter(o => o.norms.some(n => n.startsWith(q)));
  const rest = options.filter(o => !starts.includes(o) && o.norms.some(n => n.includes(q)));
  return [...starts, ...rest];
}

export const buildHasAll = (key: string, picks: readonly string[]) => {
  const ids = key.split('|');
  return picks.every(p => ids.includes(p));
};

/**
 * Grundabfrage plus „eine Kopie der Unit traegt diese Items" als eigener Kasten.
 * NICHT als Item am Unit-Filter: dort muss dieselbe Kopie auch Sterne und
 * Itemzahl erfuellen, und bei zwei Kopien auf dem Brett kaemen zu kleine Zahlen
 * heraus (gemessen 02.01.2027, Qiyana 2★: 42 von 216 Zeilen falsch).
 * Sortiert, damit A+B und B+A dieselbe Adresse haben.
 */
export function unitItemSearchQuery(base: ExplorerQuery, unitId: string, picks: readonly string[]): ExplorerQuery {
  const it = [...new Set(picks)].sort();
  return { ...base, groups: [...base.groups, { m: 'any', units: [{ id: unitId, it }], items: [], traits: [] }] };
}

export interface LoadedItemSearch { base: string; picks: string[]; resp: ExplorerResponse }

/**
 * Passende schon geladene Antwort: genau diese Items, oder eine Teilmenge davon.
 * complete = mehr gibt der Dienst nicht her (gleiche Auswahl oder Teilmenge unter dem Deckel).
 */
export function pickSearchResponse(loaded: readonly LoadedItemSearch[], base: string, picks: readonly string[]): { best: ExplorerResponse | null; complete: boolean } {
  const hits = loaded.filter(l => l.base === base && l.picks.every(p => picks.includes(p)))
    .sort((a, b) => b.picks.length - a.picks.length);
  const full = hits.find(l => l.picks.length === picks.length)
    ?? hits.find(l => (l.resp.rows?.length ?? 0) < EXPLORER_ROW_LIMIT);
  return { best: (full ?? hits[0])?.resp ?? null, complete: !!full };
}

/** Gleicher Vorrat und gleicher Patch — nur dann duerfen zwei Antworten gemischt werden. */
export const sameDataState = (a: ExplorerResponse, b: ExplorerResponse) =>
  a.meta.builtAt === b.meta.builtAt && a.query.patches.join() === b.query.patches.join();

/**
 * Neue Zeilen der nachgeladenen Antwort, bewertet wie in der Grundliste: Bezug,
 * meistgespieltes Item und Stufen-Streckung stammen aus der Grundantwort.
 * Schon geladene Builds und Zeilen ohne die Items (andere Kopie auf dem Brett,
 * Diebeshandschuhe) fallen weg.
 */
export function unitExtraBuilds(
  src: Pick<UnitBuildsSource, 'items' | 'builds' | 'itemCount'>, base: readonly Scored<UnitBuildRow>[],
  extra: ExplorerResponse | null, picks: readonly string[],
): Scored<UnitBuildRow>[] {
  const { builds } = src;
  if (!extra?.rows || !builds?.summary.avg || !picks.length || !sameDataState(builds, extra)) return [];
  const known = new Set((builds.rows ?? []).map(r => r.key));
  const rows = buildsWithCount(extra.rows, src.itemCount)
    .filter(r => !known.has(r.key) && buildHasAll(r.key, picks) && !r.key.split('|').some(isAugmentGranted));
  return scoreBuildsLike(rows, base, { games: builds.summary.games, avg: builds.summary.avg }, maxItemGamesOf(src.items));
}

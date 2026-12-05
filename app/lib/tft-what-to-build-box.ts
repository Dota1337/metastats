// Ableitungen einer Box der Seite „What to build", ohne React: Abfrage-Plan
// (WhatToBuildView), Zeilen, Synergie-Auswahl, Zeilen-Anzeige und Urteil
// (BuildBoxCard). Die Companion-Huelle build rechnet mit denselben Funktionen,
// damit App und Seite nie verschiedene Zeilen oder Urteile zeigen.
import { browseTraits } from '../components/tft/explorer/explorer-search';
import { itemFitsUnit, type ExplorerOptions, type TraitOption } from '../components/tft/explorer/explorer-options';
import { isWeakRow, type ExplorerQuery, type ExplorerResponse } from './tft-explorer-query';
import type { ItemBucket } from './tft-item-bucket';
import {
  EXPLORER_ROW_CAP, MIN_GAMES_FOR_RANGE, boxRows, canFix, effectiveStar, itemsQuery, rowsAreDisjoint, splitQueries, starsQuery,
  targetStarOf, traitFilterFor, verdictOf,
  type BoxRow, type BuildBox, type BuildScope, type ItemListRules, type Verdict, type VerdictSide,
} from './tft-what-to-build';

/** Ergebnis einer Abfrage, soweit die Ableitungen es brauchen (QueryResult der Seite). */
export interface BoxQueryResult { data?: ExplorerResponse; error?: unknown }

export interface BoxPlan {
  starsQ: ExplorerQuery | null;
  /** Stern, mit dem gerechnet wird; null = alle. */
  star: number | null;
  /** Stern steht fest (Stern-Abfrage fertig oder nicht noetig) und die Auswahllisten sind da. */
  known: boolean;
  items: ExplorerQuery | null;
  split: [ExplorerQuery, ExplorerQuery] | null;
}

/**
 * Abfragen einer Box in Anzeige-Reihenfolge: erst Sterne (fuer den Standard-Stern),
 * dann Items, dann die getrennten Seiten eines Vergleichs.
 * resultOf: Ergebnis einer Abfrage, undefined/null = noch offen.
 */
export function boxPlan(
  b: BuildBox, scope: BuildScope, options: ExplorerOptions, ready: boolean,
  resultOf: (q: ExplorerQuery) => BoxQueryResult | null | undefined,
): BoxPlan {
  const trait = b.trait ? traitFilterFor(b.trait, options.traitById.get(b.trait)?.mins ?? []) : null;
  const stars = b.star === 'auto' ? starsQuery(b.unit, scope) : null;
  // Standard-Stern aus der Stern-Abfrage; bei Fehler alle Sterne. Vor den Assets
  // keine Items-Abfrage: ohne Trait-Stufen waere es die falsche.
  const starsDone = stars ? resultOf(stars) : null;
  const known = ready && (!stars || !!starsDone);
  const star = known ? effectiveStar(b, starsDone?.data ? targetStarOf(starsDone.data.rows, b.unit) : null) : null;
  const items = known ? itemsQuery(b, scope, star, trait) : null;
  const split = known && b.compare.length === 2 && !rowsAreDisjoint(b)
    ? splitQueries(b, scope, star, trait, b.compare[0], b.compare[1]) : null;
  return { starsQ: stars, star, known, items, split };
}

/** Alle Zeilen einer Box (alle Reiter), aus der Items-Antwort. */
export function boxRowsOf(
  shown: ExplorerResponse | null | undefined, box: BuildBox, options: ExplorerOptions,
  kindOf: (id: string) => ItemBucket, rules: ItemListRules | null,
): BoxRow[] {
  return boxRows(shown?.rows, box, {
    boxGames: shown?.summary.games ?? 0,
    kindOf,
    known: id => options.itemById.has(id),
    fits: (id, carried) => itemFitsUnit(options, box.unit, id, carried),
    allItems: options.items,
    lang: options.lang,
    rules,
  });
}

/** Volle Antwort: eine fehlende Zeile sagt nichts ueber die Spielzahl. */
export const boxCapped = (shown: ExplorerResponse | null | undefined) => (shown?.rows?.length ?? 0) >= EXPLORER_ROW_CAP;

/** Synergien der Auswahl einer Box: eigene der Unit zuerst. */
export function boxTraitChoices(options: ExplorerOptions, unitTraits: readonly string[] | undefined): TraitOption[] {
  const own = new Set(unitTraits ?? []);
  // Stufe 2 muss mehr als eine Unit bedeuten (Rival: 1/1/2), sonst filtert sie nichts Sinnvolles.
  const list = (browseTraits(options.traits, options.lang)[0] ?? []).filter(x => x.mins.length < 2 || x.mins[1] > 1);
  return [...list.filter(x => own.has(x.name)), ...list.filter(x => !own.has(x.name))];
}

/** Anzeige einer Zeile: blass, „2×", Spanne, festsetzbar, vergleichbar. */
export interface BoxRowView { faint: boolean; copies: number; showRange: boolean; fixable: boolean; comparable: boolean }

export function boxRowView(box: BuildBox, r: BoxRow): BoxRowView {
  return {
    faint: r.thin || (r.half != null && isWeakRow({ matches: r.matches, half: r.half })),
    copies: r.rest.length === 1 ? box.fixed.filter(id => id === r.rest[0]).length + 1 : 1,
    showRange: r.half != null && r.games >= MIN_GAMES_FOR_RANGE,
    fixable: canFix(box.fixed.length, r.rest),
    comparable: r.rest.length === 1 || box.combo === 3,
  };
}

/** Verglichene Zeilen verschiedener Sorte: nie ein Urteil (ein Emblem misst die Comp, nicht das Item). */
export function compareKindsDiffer(box: BuildBox, allRows: readonly BoxRow[]): boolean {
  if (box.compare.length !== 2) return false;
  const ra = allRows.find(r => r.restKey === box.compare[0]);
  const rb = allRows.find(r => r.restKey === box.compare[1]);
  return !!(ra && rb && ra.kind !== rb.kind);
}

const sideOf = (r: BoxRow | undefined): VerdictSide | null =>
  (r && r.avg != null ? { games: r.games, avg: r.avg, half: r.half ?? 0 } : null);

/**
 * Urteil des Vergleichs einer Box (box.compare, genau 2); null = keins zu zeigen.
 * winner bezieht sich auf box.compare[0] / [1].
 */
export function boxVerdict(
  box: BuildBox, allRows: readonly BoxRow[], shown: ExplorerResponse | null | undefined,
  split: readonly [BoxQueryResult | null, BoxQueryResult | null] | null,
): Verdict | null {
  if (box.compare.length !== 2) return null;
  const [ka, kb] = box.compare;
  const ra = allRows.find(r => r.restKey === ka);
  const rb = allRows.find(r => r.restKey === kb);
  // Nie ueber Sorten hinweg: ein Emblem misst die Comp, nicht das Item.
  if (compareKindsDiffer(box, allRows)) return null;
  let a: VerdictSide | null = null;
  let b: VerdictSide | null = null;
  if (rowsAreDisjoint(box)) {
    a = sideOf(ra); b = sideOf(rb);
    if (shown && (!a || !b)) return { state: 'few' };
  } else {
    const sa = split?.[0]?.data?.summary;
    const sb = split?.[1]?.data?.summary;
    if (sa?.avg != null && sb?.avg != null) {
      a = { games: sa.games, avg: sa.avg, half: sa.half ?? 0 };
      b = { games: sb.games, avg: sb.avg, half: sb.half ?? 0 };
    } else if (sa && sb) return { state: 'few' };
  }
  if (!a || !b) return null;
  return verdictOf(a, b);
}

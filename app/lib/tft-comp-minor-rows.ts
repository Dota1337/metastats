// Kleine Zeilen in der Comp-Summe der Liste. Die Liste filterte jede Tageszeile
// (Trait@Stufe_Carry) gegen die Listen-Schwelle, bevor sie ihrer Comp
// zugeordnet wurde: Juggernaut·Ashe zeigte 213 statt 586 Spiele und einen
// geschoenten Ø (euw1/Diamond+/3 Tage, User 20.10.2026). Seit 02.12.2026 zaehlt
// JEDES Spiel ab dem ersten („Die Spiele sollen doch nicht wegfallen … erst ab
// 100 Spielen listen"): eine Mindestzahl entscheidet nur, ob die Comp gelistet
// wird, nie welche Spiele in ihre Summe eingehen.
//
// Die vollen Zeilen (mit Units und Items) bleiben, wie sie sind — Brett,
// Varianten, Rollen und die Seiten, die einzelne Zeilen zeigen (Trait, Item),
// aendern sich nicht. Alle uebrigen Zeilen der Comp kommen schlank als
// `minorRows` an ihrer meistgespielten Zeile mit (je klassischer Familie eine
// Sammelzeile) und zaehlen nur in deren Summen (buildCompFamilies).

// Untergrenze je Zeile MIT Brett. MUSS gleich DETAIL_MIN_GAMES (ab so vielen
// Spielen zeigt die Detailseite eine Comp) und COMP_PRECOMPUTE_MIN_GAMES
// (vorgerechnete Liste) sein (tft-comp-minor-rows.test.mjs prueft das). Keine
// Grenze fuer die Summe.
export const COMP_ROW_FLOOR = 30;

/** Schlanke Zeile: nur, was in die Summe der Comp eingeht. */
export interface MinorCompRow {
  clusterKey: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  pickRate: number | null;
}

/** Zeile mit Spielen und Platzierungen (get_tft_comp_totals oder volle Zeile). */
export interface CompTotalsRow {
  cluster_key: string;
  games: number | string;
  sum_placement: number | string;
  top4: number | string;
  top1: number | string;
}

/** Summen aller Zeilen eines Fensters (get_tft_comp_totals, 0130). */
export interface CompTotals {
  participants: number;
  rows: CompTotalsRow[];
}

/** jsonb von get_tft_comp_totals bzw. tft_comp_list_precomputed.totals; null =
 *  fehlt oder unbrauchbar. Zeile = [cluster_key, games, sum_placement, top4, top1]. */
export function parseCompTotals(raw: unknown): CompTotals | null {
  const t = raw as { participants?: unknown; rows?: unknown } | null | undefined;
  if (!t || typeof t !== 'object' || !Array.isArray(t.rows) || !(Number(t.participants) >= 0)) return null;
  const rows: CompTotalsRow[] = [];
  for (const r of t.rows) {
    if (!Array.isArray(r) || r.length < 5 || typeof r[0] !== 'string') return null;
    rows.push({ cluster_key: r[0], games: Number(r[1]), sum_placement: Number(r[2]), top4: Number(r[3]), top1: Number(r[4]) });
  }
  return { participants: Number(t.participants), rows };
}

export interface CompTotalsPlan {
  /** Zeilen unter `rowMin`, die als volle Zeile kommen muessen: das Brett einer
   *  Comp, deren Zeilen alle darunter liegen, deren Summe aber gelistet wird. */
  fillKeys: string[];
  /** Kleine Zeilen je Anker (cluster_key der meistgespielten Zeile der Comp),
   *  je klassischer Familie zu einer Sammelzeile summiert. */
  minorByAnchor: Map<string, CompTotalsRow[]>;
  /** Comps (Werte von groupOf) mit mindestens `listMin` Spielen. */
  listed: Set<string>;
}

/**
 * Teilt ALLE Zeilen eines Fensters je Comp auf — keine Zeile faellt wegen ihrer
 * eigenen Spielzahl heraus. `groupOf` liefert die Comp einer Zeile (Katalog-
 * Comp bzw. klassische Familie), null = gehoert zu keiner. `listMin` Spiele der
 * Comp entscheiden, ob sie gelistet wird; Zeilen ab `rowMin` bringen ihr Brett
 * mit, die uebrigen zaehlen nur in die Summe. `familyOf` buendelt sie: die
 * Sammelzeile traegt die Kennung ihrer meistgespielten Zeile, deren Familie
 * steht damit weiter in memberKeys (Vorpatch-Vergleich).
 */
export function planCompTotals(
  rows: CompTotalsRow[],
  groupOf: (clusterKey: string) => string | null,
  opts: { rowMin: number; listMin: number; familyOf: (clusterKey: string) => string },
): CompTotalsPlan {
  const groups = new Map<string, CompTotalsRow[]>();
  for (const r of rows) {
    if (!(Number(r.games) > 0)) continue;
    const g = groupOf(r.cluster_key);
    if (g == null) continue;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(r);
  }
  const fillKeys: string[] = [];
  const minorByAnchor = new Map<string, CompTotalsRow[]>();
  const listed = new Set<string>();
  for (const [group, list] of groups) {
    const total = list.reduce((s, r) => s + Number(r.games), 0);
    if (total < opts.listMin) continue;
    listed.add(group);
    const sorted = [...list].sort((a, b) => Number(b.games) - Number(a.games) || (a.cluster_key < b.cluster_key ? -1 : 1));
    const anchor = sorted[0];
    if (Number(anchor.games) < opts.rowMin) fillKeys.push(anchor.cluster_key);
    const bundles = new Map<string, CompTotalsRow>();
    for (const r of sorted) {
      if (r === anchor || Number(r.games) >= opts.rowMin) continue;
      const fam = opts.familyOf(r.cluster_key);
      const b = bundles.get(fam);
      if (!b) {
        bundles.set(fam, { cluster_key: r.cluster_key, games: Number(r.games), sum_placement: Number(r.sum_placement), top4: Number(r.top4), top1: Number(r.top1) });
        continue;
      }
      b.games = Number(b.games) + Number(r.games);
      b.sum_placement = Number(b.sum_placement) + Number(r.sum_placement);
      b.top4 = Number(b.top4) + Number(r.top4);
      b.top1 = Number(b.top1) + Number(r.top1);
    }
    if (bundles.size > 0) minorByAnchor.set(anchor.cluster_key, [...bundles.values()]);
  }
  return { fillKeys: fillKeys.sort(), minorByAnchor, listed };
}

export function minorCompRow(r: CompTotalsRow, participants: number): MinorCompRow {
  const games = Number(r.games) || 0;
  return {
    clusterKey: r.cluster_key,
    games,
    avgPlacement: games > 0 ? Number(r.sum_placement) / games : null,
    top4Rate: games > 0 ? Number(r.top4) / games : null,
    top1Rate: games > 0 ? Number(r.top1) / games : null,
    pickRate: participants > 0 ? games / participants : null,
  };
}

/** Summen der kleinen Zeilen, je Kennung einmal (`skip` = schon als volle Zeile da). */
export function sumMinorRows(rows: Iterable<MinorCompRow>, skip: Set<string> = new Set()) {
  const seen = new Set<string>();
  let games = 0, place = 0, top4 = 0, top1 = 0, pick = 0;
  const keys: string[] = [];
  for (const m of rows) {
    if (!m?.clusterKey || seen.has(m.clusterKey) || skip.has(m.clusterKey) || !(m.games > 0)) continue;
    seen.add(m.clusterKey);
    keys.push(m.clusterKey);
    games += m.games;
    place += (m.avgPlacement ?? 0) * m.games;
    top4 += (m.top4Rate ?? 0) * m.games;
    top1 += (m.top1Rate ?? 0) * m.games;
    pick += m.pickRate ?? 0;
  }
  return { games, place, top4, top1, pick, keys };
}

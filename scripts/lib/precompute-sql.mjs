/**
 * SQL der Comp-Vorabrechnung (scripts/precompute-comp-windows.mjs) — EINE Quelle
 * fuer beide Wege: INSERT … SELECT auf Supabase (alter Weg) und SELECT auf der
 * Box-Kopie (Plan 11.12.2026, .claude/plan-current.md). Die Platzhalter werden
 * hineingegeben, weil der INSERT andere Nummern nutzt als das SELECT der Box.
 *
 * Auf der Box loesen dieselben Namen (get_tft_comp_stats_list_v2,
 * get_tft_comp_totals, tft_daily_comp_stats) ueber search_path = supa_copy auf
 * die Zwillinge aus Migration 0133 auf.
 */

import { trimmedCompRowSql } from './comp-list-trim.mjs';

// Feste Reihenfolge (User 11.12.2026): meiste Spiele zuerst, Gleichstand nach
// cluster_key in Byte-Ordnung. Ohne ORDER BY haengt die Reihenfolge am Plan —
// route.ts sortiert stabil nach Ø und nimmt bei Gleichstand das erste Element,
// und Box und Supabase liessen sich nicht vergleichen.
export const COMP_ROWS_ORDER = 'order by v.games desc, v.cluster_key collate "C"';

/** Ausdruck fuer comp_rows (jsonb-Array). p: { regions, buckets, days, patch, set, minGames, endDay }. */
export function compRowsSql(p) {
  return `coalesce((select jsonb_agg(${trimmedCompRowSql({ row: 'to_jsonb(v)', units: 'v.typical_units_merged' })} ${COMP_ROWS_ORDER})
                          from get_tft_comp_stats_list_v2(
                                 p_regions => ${p.regions}::text[], p_buckets => ${p.buckets}::text[], p_days => ${p.days}::int,
                                 p_patch => ${p.patch}::text, p_set => ${p.set}::int, p_min_games => ${p.minGames}::int,
                                 p_end_day => ${p.endDay}::date) v), '[]'::jsonb)`;
}

/** Ausdruck fuer totals (jsonb). p: { regions, buckets, days, patch, set, endDay }. */
export function compTotalsSql(p) {
  return `get_tft_comp_totals(p_regions => ${p.regions}::text[], p_buckets => ${p.buckets}::text[], p_days => ${p.days}::int,
                                    p_patch => ${p.patch}::text, p_set => ${p.set}::int, p_end_day => ${p.endDay}::date)`;
}

/**
 * Box-Weg: Liste und Summen als Text (Node reicht sie unveraendert an Supabase
 * weiter). Parameter: $1 Regionen, $2 Raenge, $3 Tage, $4 Patch, $5 Set,
 * $6 Endtag, $7 Schwelle (nur Liste).
 */
const BOX = { regions: '$1', buckets: '$2', days: '$3', patch: '$4', set: '$5', endDay: '$6', minGames: '$7' };
export const BOX_ROWS_SQL = `select (${compRowsSql(BOX)})::text as rows`;
export const BOX_TOTALS_SQL = `select (${compTotalsSql(BOX)})::text as totals`;

/** Werte in der Reihenfolge von BOX_ROWS_SQL / BOX_TOTALS_SQL (Summen ohne $7). */
export function boxValues({ regions, tiers, days, patch, set, endDay, minGames }, { withMinGames = true } = {}) {
  const v = [regions, tiers, days, patch, set, endDay];
  return withMinGames ? [...v, minGames] : v;
}

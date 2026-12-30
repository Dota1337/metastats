// SQL der Marktwert-Hoechststaende (scripts/freeze-marketvalue-peaks.mjs),
// reine Bausteine ohne Datenbank, damit Spaltenliste und Sortierung testbar sind.
//
// Warum eine Gruppierung je Spieler statt cand/cov/peak/rpeak plus Join
// (umgebaut 10.12.2026): Zu Beginn eines Sets ist set_number = N selten (Set 19
// am 09.12.: 2.990 von ~6 Mio Zeilen). Der Planer schaetzte deshalb 1 Kandidaten
// statt 1.401 und rechnete die Abdeckung (cov) in einem Nested Loop fuer JEDE
// peak-Zeile neu — quadratisch. Ab 08.12. 16:55 MEZ brach jeder Lauf nach 40 min
// ab. Ohne Join zwischen Teilergebnissen gibt es keinen quadratischen Fall mehr,
// egal wie falsch die Schaetzung ist. Ergebnis gleich dem alten (Abnahme auf der
// Box, Set 17/18/19, Fenster, Sperre, Warteliste).
//
// 30.12.2026: Auch die Vorauswahl `puuid in (select …)` ist weg. Sie war derselbe
// quadratische Fall (Semi Join, Schaetzung 1 Zeile) und liess die Abendlaeufe ab
// 18 Tsd. wartenden Spielern nach 15 min abbrechen. HAVING waehlt genau dieselben
// Spieler. Gemessen auf der Box: Liste mit 20.007 Spielern 1,8 s, Fenster 2,7 s
// statt 9,3 s, Pruefsummen gleich. Hier nie wieder Join oder Unterabfrage (Test).
//
// Alle Spalten einer Spitze kommen aus EINEM Aggregat (jsonb-Objekt), mit
// eindeutiger Sortierung (… snapshot_date, region): getrennte array_agg je
// Spalte koennten bei Gleichstand Werte aus verschiedenen Zeilen mischen. Kein
// `row(...) is not null` — das ist nur wahr, wenn KEIN Feld leer ist.

export const PEAKS_TABLE = 'tft_player_marketvalue_peaks';

// Ab so vielen Spielen zaehlt eine Marktwert-Zeile fuer den Hoechstwert
// (Herkunft: Kopf von freeze-marketvalue-peaks.mjs, --min-sample). Eine Quelle
// fuer die Rechnung, den Set-Abschluss (peakGaps) und den Vertrag
// marketvalue/rekorde: wichen sie ab, meldeten die Pruefungen falsche Luecken.
export const PEAK_MIN_SAMPLE = 40;

// Eine Liste fuer Insert-Spalten UND jsonb-Deklaration. Typen wie in Supabase
// (information_schema, 10.12.2026).
export const PEAK_COLS = [
  ['puuid', 'text'], ['set_number', 'integer'], ['region', 'text'], ['game_name', 'text'], ['tag_line', 'text'],
  ['snapshot_date', 'date'], ['tier', 'text'], ['rank', 'text'], ['lp', 'integer'], ['ladder_rank', 'integer'],
  ['base_value', 'integer'], ['multiplier', 'numeric'], ['final_value', 'integer'], ['sample_size', 'integer'],
  ['damping', 'numeric'], ['low_confidence', 'boolean'], ['snapshot_count', 'integer'],
  ['first_snapshot_date', 'date'], ['last_snapshot_date', 'date'],
  ['peak_rank_tier', 'text'], ['peak_rank_division', 'text'], ['peak_rank_lp', 'integer'], ['peak_rank_date', 'date'],
];
const COL_NAMES = PEAK_COLS.map(([c]) => c);
const COL_DECL = PEAK_COLS.map(([c, t]) => `${c} ${t}`).join(', ');

// Hoechster Rang des Sets (Migration 0125): Stufe, dann Division, dann LP; bei
// Gleichstand der frueheste Tag.
export const TIER_IDX = (col) => `case ${col} when 'CHALLENGER' then 9 when 'GRANDMASTER' then 8 when 'MASTER' then 7 when 'DIAMOND' then 6 when 'EMERALD' then 5 when 'PLATINUM' then 4 when 'GOLD' then 3 when 'SILVER' then 2 when 'BRONZE' then 1 when 'IRON' then 0 else -1 end`;
export const DIV_IDX = (col) => `case ${col} when 'I' then 4 when 'II' then 3 when 'III' then 2 when 'IV' then 1 else 0 end`;

const REGION_RE = /^[a-z0-9]{2,5}$/;

/** Abgeschlossene Regionen (Migration 0128) als Zusatzbedingung; nur geprueft Kennungen. */
export function notClosed(col, closed) {
  const list = (closed || []).filter((r) => REGION_RE.test(r));
  return list.length ? ` and ${col} <> all(array[${list.map((r) => `'${r}'`).join(', ')}]::text[])` : '';
}

/**
 * Eine Zeile je Spieler: (puuid, doc jsonb) mit allen Schluesseln aus PEAK_COLS.
 * Parameter: $1 Set, $2 Mindest-Spiele, $3 Fenster-Beginn (date|null), $4 Liste (nur withList).
 *   cov   = alle bewerteten Zeilen des Sets (ohne Fenster, ohne Sperre)
 *   peak  = bester Wert im Fenster, ab $2 Spielen, Region nicht gesperrt
 *   rpeak = hoechster Rang im Fenster, Region nicht gesperrt (ohne Mindest-Spiele)
 *   Kandidat = mindestens eine peak-Zeile (HAVING)
 */
export function peaksCalcSql({ withList = false, closed = [] } = {}) {
  const list = withList ? ' and s.puuid = any($4::text[])' : '';
  const since = '($3::date is null or s.snapshot_date >= $3::date)';
  const peakIf = `s.sample_size >= $2 and ${since}${notClosed('s.region', closed)}`;
  const rankIf = `${since}${notClosed('s.region', closed)}`;
  return `
select s.puuid,
       jsonb_build_object('puuid', s.puuid, 'set_number', $1::int, 'snapshot_count', count(*),
                          'first_snapshot_date', min(s.snapshot_date), 'last_snapshot_date', max(s.snapshot_date))
       || (array_agg(jsonb_build_object(
             'region', s.region, 'game_name', s.game_name, 'tag_line', s.tag_line, 'snapshot_date', s.snapshot_date,
             'tier', s.tier, 'rank', s.rank, 'lp', s.lp, 'ladder_rank', s.ladder_rank,
             'base_value', s.base_value, 'multiplier', s.multiplier, 'final_value', s.final_value,
             'sample_size', s.sample_size, 'damping', s.damping, 'low_confidence', s.damping < 1)
           order by s.final_value desc, s.snapshot_date asc, s.region asc) filter (where ${peakIf}))[1]
       || coalesce((array_agg(jsonb_build_object(
             'peak_rank_tier', s.tier, 'peak_rank_division', s.rank, 'peak_rank_lp', s.lp, 'peak_rank_date', s.snapshot_date)
           order by ${TIER_IDX('s.tier')} desc, ${DIV_IDX('s.rank')} desc, coalesce(s.lp, 0) desc,
                    s.snapshot_date asc, s.region asc) filter (where ${rankIf}))[1], '{}'::jsonb) as doc
  from tft_player_marketvalue_snapshots s
 where s.set_number = $1 and s.rated${list}
 group by s.puuid
having count(*) filter (where ${peakIf}) > 0`;
}

const T = PEAKS_TABLE;
const keepIfLower = (col) =>
  `${col} = case when excluded.final_value > ${T}.final_value then excluded.${col} else ${T}.${col} end`;
const rankKey = (tier, div, lp) => `(${TIER_IDX(tier)}, ${DIV_IDX(div)}, coalesce(${lp}, 0))`;
const RANK_HIGHER = `${rankKey('excluded.peak_rank_tier', 'excluded.peak_rank_division', 'excluded.peak_rank_lp')} > ${rankKey(`${T}.peak_rank_tier`, `${T}.peak_rank_division`, `${T}.peak_rank_lp`)}`;
const newRank = (col) => `case when ${RANK_HIGHER} then excluded.${col} else ${T}.${col} end`;
const RANK_COLS = ['peak_rank_tier', 'peak_rank_division', 'peak_rank_lp', 'peak_rank_date'];

/**
 * Insert mit dem unveraenderten Zusammenfuehren: Wert und Rang nur nach oben,
 * Abdeckung neu, frozen_at nur bei hoeherem Wert, geschrieben nur bei echter
 * Aenderung, gesperrte Regionen bleiben unberuehrt.
 * source: ein FROM-Ausdruck, der die Spalten aus PEAK_COLS als x.<spalte> liefert.
 */
export function peaksUpsertSql(source, closed = []) {
  return `
insert into ${T} (${COL_NAMES.join(', ')})
select ${COL_NAMES.map((c) => `x.${c}`).join(', ')}
  from ${source}
on conflict (puuid, set_number) do update set
  ${RANK_COLS.map((c) => `${c} = ${newRank(c)}`).join(',\n  ')},
  ${[
    'region', 'game_name', 'tag_line', 'snapshot_date', 'tier', 'rank', 'lp',
    'ladder_rank', 'base_value', 'multiplier', 'sample_size', 'damping', 'low_confidence',
  ].map(keepIfLower).join(',\n  ')},
  frozen_at = case when excluded.final_value > ${T}.final_value then now() else ${T}.frozen_at end,
  final_value = greatest(excluded.final_value, ${T}.final_value),
  snapshot_count      = excluded.snapshot_count,
  first_snapshot_date = least(excluded.first_snapshot_date, ${T}.first_snapshot_date),
  last_snapshot_date  = greatest(excluded.last_snapshot_date, ${T}.last_snapshot_date)
where (greatest(excluded.final_value, ${T}.final_value), excluded.snapshot_count,
       least(excluded.first_snapshot_date, ${T}.first_snapshot_date),
       greatest(excluded.last_snapshot_date, ${T}.last_snapshot_date),
       ${RANK_COLS.map(newRank).join(',\n       ')})
      is distinct from
      (${T}.final_value, ${T}.snapshot_count, ${T}.first_snapshot_date, ${T}.last_snapshot_date,
       ${RANK_COLS.map((c) => `${T}.${c}`).join(', ')})${notClosed(`${T}.region`, closed)}`;
}

/** Quelle: ein Paket fertiger Zeilen als jsonb-Array ($1), gerechnet auf der Box. */
export const fromJsonPackage = () => `jsonb_to_recordset($1::jsonb) as x(${COL_DECL})`;

/** Quelle: direkt gerechnet in derselben Datenbank (Rueckweg PEAKS_ON_BOX=0, Workstation). */
export const fromCalc = (calcSql) => `(${calcSql}) c cross join lateral jsonb_to_record(c.doc) as x(${COL_DECL})`;

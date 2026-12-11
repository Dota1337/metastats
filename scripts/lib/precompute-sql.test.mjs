import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compRowsSql, compTotalsSql, BOX_ROWS_SQL, BOX_TOTALS_SQL, boxValues, COMP_ROWS_ORDER } from './precompute-sql.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const placeholders = sql => [...new Set(sql.match(/\$\d+/g))].map(p => Number(p.slice(1))).sort((a, b) => a - b);

test('Comp-Liste fest sortiert: meiste Spiele zuerst, Gleichstand nach cluster_key in Byte-Ordnung', () => {
  assert.equal(COMP_ROWS_ORDER, 'order by v.games desc, v.cluster_key collate "C"');
  const sql = compRowsSql({ regions: '$1', buckets: '$2', days: '$3', patch: '$4', set: '$5', minGames: '$6', endDay: '$7' });
  // Die Sortierung steht IN jsonb_agg (nicht dahinter).
  assert.match(sql, /jsonb_agg\(case[\s\S]*end order by v\.games desc, v\.cluster_key collate "C"\)/);
  assert.match(sql, /p_end_day => \$7::date\) v\), '\[\]'::jsonb\)/);
});

test('Box-Abfragen: Liste $1–$7, Summen $1–$6, Werte in derselben Reihenfolge', () => {
  assert.deepEqual(placeholders(BOX_ROWS_SQL), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(placeholders(BOX_TOTALS_SQL), [1, 2, 3, 4, 5, 6]);
  assert.match(BOX_ROWS_SQL, /p_regions => \$1::text\[\], p_buckets => \$2::text\[\], p_days => \$3::int/);
  assert.match(BOX_ROWS_SQL, /p_patch => \$4::text, p_set => \$5::int, p_min_games => \$7::int/);
  assert.match(BOX_TOTALS_SQL, /p_end_day => \$6::date\)/);
  const p = { regions: ['euw1'], tiers: ['master'], days: 3, patch: null, set: 19, endDay: '2026-12-10', minGames: 30 };
  assert.deepEqual(boxValues(p), [['euw1'], ['master'], 3, null, 19, '2026-12-10', 30]);
  assert.deepEqual(boxValues(p, { withMinGames: false }), [['euw1'], ['master'], 3, null, 19, '2026-12-10']);
});

test('Supabase-Weg nutzt dieselbe Quelle mit den alten Platzhaltern des INSERT', () => {
  const src = readFileSync(resolve(ROOT, 'scripts/precompute-comp-windows.mjs'), 'utf8');
  assert.match(src, /rowsSql: compRowsSql\(\{ regions: '\$9', buckets: '\$10', days: '\$11', patch: '\$12', set: '\$2', minGames: '\$8', endDay: '\$15' \}\)/);
  assert.match(src, /totalsSql: compTotalsSql\(\{ regions: '\$7', buckets: '\$8', days: '\$9', patch: '\$10', set: '\$2', endDay: '\$11' \}\)/);
  const totals = compTotalsSql({ regions: '$7', buckets: '$8', days: '$9', patch: '$10', set: '$2', endDay: '$11' });
  assert.match(totals, /^get_tft_comp_totals\(p_regions => \$7::text\[\]/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PEAK_COLS, PEAKS_TABLE, fromCalc, fromJsonPackage, notClosed, peaksCalcSql, peaksUpsertSql,
} from './mv-peaks-sql.mjs';

const names = PEAK_COLS.map(([c]) => c);

test('Spaltenliste: eindeutig, vollstaendig, mit Typ', () => {
  assert.equal(new Set(names).size, names.length);
  for (const c of ['puuid', 'set_number', 'final_value', 'snapshot_count', 'first_snapshot_date',
    'last_snapshot_date', 'low_confidence', 'peak_rank_tier', 'peak_rank_division', 'peak_rank_lp', 'peak_rank_date']) {
    assert.ok(names.includes(c), c);
  }
  for (const [c, t] of PEAK_COLS) assert.match(t, /^(text|integer|numeric|date|boolean)$/, c);
});

test('Rechnung liefert jeden Schluessel der Spaltenliste genau einmal', () => {
  const sql = peaksCalcSql();
  for (const c of names) {
    const hits = sql.match(new RegExp(`'${c}'`, 'g')) || [];
    assert.equal(hits.length, 1, `${c}: ${hits.length}x`);
  }
});

test('eindeutige Sortierung, kein row(...) is not null, Spitze aus einem Aggregat', () => {
  const sql = peaksCalcSql({ closed: ['euw1'] });
  assert.doesNotMatch(sql, /row\s*\(/i);
  assert.match(sql, /order by s\.final_value desc, s\.snapshot_date asc, s\.region asc\)/);
  assert.match(sql, /s\.snapshot_date asc, s\.region asc\) filter \(where \(\$3/);
  // cov ohne Filter, peak mit Mindest-Spielen, rpeak ohne
  assert.match(sql, /'snapshot_count', count\(\*\)/);
  assert.match(sql, /filter \(where s\.sample_size >= \$2 and \(\$3/);
  assert.match(sql, /having count\(\*\) filter \(where s\.sample_size >= \$2/);
});

test('Warteliste: $4 nur mit withList, genau einmal', () => {
  assert.doesNotMatch(peaksCalcSql(), /\$4/);
  const sql = peaksCalcSql({ withList: true });
  assert.equal((sql.match(/= any\(\$4::text\[\]\)/g) || []).length, 1);
});

test('ein Durchgang ohne Join und ohne Unterabfrage (sonst quadratisch am Set-Start)', () => {
  for (const o of [{}, { withList: true }, { closed: ['euw1'] }, { withList: true, closed: ['euw1'] }]) {
    const sql = peaksCalcSql(o);
    assert.equal((sql.match(/\bselect\b/gi) || []).length, 1);
    assert.equal((sql.match(/tft_player_marketvalue_snapshots/g) || []).length, 1);
    assert.doesNotMatch(sql, /\bjoin\b/i);
    assert.match(sql, /where s\.set_number = \$1 and s\.rated/); // nur bewertete Zeilen
  }
});

test('Sperre: nur gueltige Kennungen, in Rechnung und Zusammenfuehren', () => {
  assert.equal(notClosed('r', []), '');
  assert.equal(notClosed('r', ["euw1'; drop table x; --", 'NA1', 'kr']), " and r <> all(array['kr']::text[])");
  const calc = peaksCalcSql({ closed: ['euw1', 'na1'] });
  assert.equal((calc.match(/region <> all\(array\['euw1', 'na1'\]/g) || []).length, 3); // peak, having, rpeak
  const up = peaksUpsertSql(fromJsonPackage(), ['euw1']);
  assert.match(up, new RegExp(`${PEAKS_TABLE}\\.region <> all\\(array\\['euw1'\\]::text\\[\\]\\)\\s*$`));
});

test('Zusammenfuehren: Insert-Spalten = Deklaration = Spaltenliste', () => {
  const up = peaksUpsertSql(fromJsonPackage());
  const ins = up.match(/insert into \S+ \(([^)]*)\)/)[1].split(',').map((s) => s.trim());
  assert.deepEqual(ins, names);
  const decl = fromJsonPackage().match(/as x\((.*)\)$/)[1].split(',').map((s) => s.trim().split(' ')[0]);
  assert.deepEqual(decl, names);
  assert.match(up, /final_value = greatest\(excluded\.final_value/);
  assert.match(up, /is distinct from/);
  assert.match(fromCalc('select 1'), /cross join lateral jsonb_to_record\(c\.doc\)/);
});

test('jede Spalte steht in den Migrationen der Tabelle (0061 + 0125)', () => {
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  const src = ['0061_tft_player_marketvalue_peaks.sql', '0125_tft_mv_peak_rank.sql']
    .map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
  for (const c of names) assert.match(src, new RegExp(`\\b${c}\\b\\s+(text|int|integer|numeric|date|boolean|smallint)`, 'i'), c);
});

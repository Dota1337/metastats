// Schlanke Comp-Listen: der Schnitt darf an Brett und Rest-Units der Liste
// nichts aendern (scripts/lib/comp-list-trim.mjs, 10.12.2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMP_LIST_UNIT_SLOTS, trimmedCompRowSql, trimUnitDays } from './comp-list-trim.mjs';
import { COMP_LIST_UNIT_SLOTS as TS_SLOTS, listBoard } from '../../app/lib/tft-comp-list-units.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = 'DA_KDA19__DA_Qiyana19';

// Eine Comp mit vielen Units: Gleichstand genau an Platz 18/19, eine
// ausgeschlossene Unit unter den ersten 9, ein Eintrag nur mit `games`, eine
// leere Kennung, Items je Unit.
function unit(id, count, extra = {}) {
  return {
    characterId: id, count, games: count, gamesWithUnit: count, sumPlacement: count * 4,
    top1: Math.floor(count / 8), top4: Math.floor(count / 2), star3Games: Math.floor(count / 10),
    topItems: [{ apiName: 'TFT_Item_InfinityEdge', count: Math.floor(count / 3) }, { apiName: 'TFT_Item_ThiefsGloves', count: 2 }],
    ...extra,
  };
}
function fixture() {
  const arr = [];
  // 15 + ausgeschlossene + nur-games = 17 Plaetze, der Gleichstand faellt genau auf 18/19.
  const counts = [900, 880, 860, 700, 650, 600, 520, 480, 400, 380, 300, 260, 220, 200, 180];
  counts.forEach((c, i) => arr.push(unit(`DA_U${String(i).padStart(2, '0')}19`, c)));
  arr.splice(3, 0, unit('TFT19_PVE_Dragon', 750));             // ausgeschlossen, unter den ersten 9
  arr.push(unit('DA_Tie_B19', 90), unit('DA_Tie_A19', 90));     // Gleichstand Platz 18/19, Name entscheidet
  arr.push({ characterId: 'DA_GamesOnly19', games: 410, gamesWithUnit: 410 }); // nur games, unter den ersten 18
  arr.push(unit('', 5000));                                      // leere Kennung: zaehlt nicht
  for (let i = 0; i < 40; i++) arr.push(unit(`DA_Tail${String(i).padStart(2, '0')}19`, 60 - i));
  // Reihenfolge wie aus SQL: count desc, Kennung
  arr.sort((a, b) => (b.count ?? b.games ?? 0) - (a.count ?? a.games ?? 0) || (a.characterId < b.characterId ? -1 : a.characterId > b.characterId ? 1 : 0));
  // Umgekehrt uebergeben: der Schnitt muss selbst sortieren (auch beim Gleichstand).
  return [arr.reverse()];
}

test('gleiche Zahl in der Liste (TS) und im Schnitt (MJS)', () => {
  assert.equal(COMP_LIST_UNIT_SLOTS, TS_SLOTS);
});

test('Schnitt aendert Brett und Rest-Units der Liste nicht', () => {
  const full = fixture();
  const cut = trimUnitDays(full);
  assert.equal(cut[0].length, COMP_LIST_UNIT_SLOTS);
  assert.equal(full[0].length, 60);
  for (const games of [1000, 3000, 200]) {
    assert.deepEqual(listBoard(cut, games, KEY), listBoard(full, games, KEY), `games ${games}`);
  }
  // Gleichstand an Platz 18/19: der Name entscheidet wie im Code.
  const ids = cut[0].map(e => e.characterId);
  assert.ok(ids.includes('DA_Tie_A19') && !ids.includes('DA_Tie_B19'));
  assert.ok(!ids.includes(''), 'leere Kennung belegt keinen Platz');
  assert.ok(ids.includes('TFT19_PVE_Dragon'), 'Ausschluss erst nach dem Schnitt, wie in listBoard');
});

test('Negativfall: ein Platz weniger veraendert die Rest-Units', () => {
  const full = fixture();
  const short = trimUnitDays(full, COMP_LIST_UNIT_SLOTS - 1);
  assert.notDeepEqual(listBoard(short, 1000, KEY), listBoard(full, 1000, KEY));
});

test('Randfaelle bleiben unveraendert', () => {
  const empty = [];
  assert.equal(trimUnitDays(empty), empty);
  const inner = [[]];
  assert.equal(trimUnitDays(inner), inner);
  const shortList = [[unit('DA_A19', 3), unit('DA_B19', 2)]];
  assert.equal(trimUnitDays(shortList), shortList);
  const twoDays = [fixture()[0], fixture()[0]];
  assert.equal(trimUnitDays(twoDays), twoDays, 'mehrere innere Arrays nie anfassen');
  assert.equal(trimUnitDays(null), null);
  assert.throws(() => trimUnitDays(fixture(), 0));
  assert.throws(() => trimUnitDays(fixture(), 1.5));
});

test('SQL spiegelt den JS-Schnitt: Form, Sortierung, leere Kennung, Platzzahl', () => {
  const sql = trimmedCompRowSql({ row: 'to_jsonb(v)', units: 'v.typical_units_merged' });
  assert.match(sql, /jsonb_array_length\(v\.typical_units_merged\) = 1/);
  assert.match(sql, /jsonb_array_length\(v\.typical_units_merged -> 0\) > 18/);
  assert.match(sql, /limit 18\b/);
  assert.match(sql, /coalesce\(\(e ->> 'count'\)::numeric, \(e ->> 'games'\)::numeric, 0\) desc, \(e ->> 'characterId'\) collate "C"/);
  assert.match(sql, /where coalesce\(e ->> 'characterId', ''\) <> ''/);
  assert.match(sql, /else to_jsonb\(v\)\s+end$/);
  assert.match(trimmedCompRowSql({ row: 'r', units: 'u' }, 5), /limit 5\b/);
  assert.throws(() => trimmedCompRowSql({ row: 'r', units: 'u' }, 0));
  assert.throws(() => trimmedCompRowSql({ row: 'r', units: 'u' }, '18; drop'));
});

test('Vorab-Rechnung nutzt den Schnitt fuer Comps, nicht fuer Items', () => {
  const src = readFileSync(resolve(ROOT, 'scripts/precompute-comp-windows.mjs'), 'utf8');
  const comps = src.slice(src.indexOf('  comps: {'), src.indexOf('  items: {'));
  const items = src.slice(src.indexOf('  items: {'), src.indexOf('\n};', src.indexOf('  items: {')));
  // Seit 11.12.2026 kommt die Comp-Abfrage fuer Supabase- und Box-Weg aus
  // lib/precompute-sql.mjs (fest sortiert); dort steht der Schnitt.
  assert.match(comps, /rowsSql: compRowsSql\(/);
  const shared = readFileSync(resolve(ROOT, 'scripts/lib/precompute-sql.mjs'), 'utf8');
  assert.match(shared, /jsonb_agg\(\$\{trimmedCompRowSql\(\{ row: 'to_jsonb\(v\)', units: 'v\.typical_units_merged' \}\)\} \$\{COMP_ROWS_ORDER\}\)/);
  assert.doesNotMatch(items, /trimmedCompRowSql|compRowsSql/);
});

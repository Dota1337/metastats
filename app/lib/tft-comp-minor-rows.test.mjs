import test from 'node:test';
import assert from 'node:assert/strict';
import { COMP_ROW_FLOOR, minorCompRow, parseCompTotals, planCompTotals, sumMinorRows } from './tft-comp-minor-rows.ts';
import { COMP_LIST_MIN_GAMES, COMP_PRECOMPUTE_MIN_GAMES, DETAIL_MIN_GAMES, compDiffMinGames, PATCH_DIFF_MIN_GAMES } from './snapshot-matrix.ts';
import { buildCompFamilies } from './tft-comp-families.ts';
import { buildLevelOutcome } from './tft-comp-level-outcome.ts';
import { mergeFamilyRows } from './tft-comp-family-merge.ts';
import { compTraitFamilyKey } from './tft-cluster.ts';

const row = (cluster_key, games, avg = 4) => ({ cluster_key, games, sum_placement: avg * games, top4: games / 2, top1: games / 8 });
// Gruppe = Text vor dem '#', 'x' gehoert zu keiner Comp.
const groupOf = k => (k.startsWith('x') ? null : k.split('#')[0]);

// Ohne Buendelung: jede Zeile ist ihre eigene Familie.
const opts = (rowMin, listMin = rowMin, familyOf = k => k) => ({ rowMin, listMin, familyOf });

test('Untergrenze je Zeile mit Brett = Detailseite = vorgerechnete Liste, gelistet ab 100', () => {
  assert.equal(COMP_ROW_FLOOR, DETAIL_MIN_GAMES);
  assert.equal(COMP_ROW_FLOOR, COMP_PRECOMPUTE_MIN_GAMES);
  assert.equal(COMP_LIST_MIN_GAMES, 100);
});

test('planCompTotals: Ashe-Fall — alle kleinen Zeilen haengen an der groessten, auch die mit 16 Spielen', () => {
  const rows = [row('ashe#J3', 213, 3.67), row('ashe#J2', 160, 4.77), row('ashe#H2', 93), row('ashe#I4', 16)];
  const plan = planCompTotals(rows, groupOf, opts(161, 100));
  assert.deepEqual(plan.fillKeys, []);
  assert.deepEqual([...plan.minorByAnchor.keys()], ['ashe#J3']);
  assert.deepEqual(plan.minorByAnchor.get('ashe#J3').map(r => r.cluster_key), ['ashe#J2', 'ashe#H2', 'ashe#I4']);
});

test('planCompTotals: Summe ueber, jede Zeile unter der Schwelle → meistgespielte als volle Zeile', () => {
  const plan = planCompTotals([row('b#1', 90), row('b#2', 100), row('b#3', 40)], groupOf, opts(161, 100));
  assert.deepEqual(plan.fillKeys, ['b#2']);
  assert.deepEqual(plan.minorByAnchor.get('b#2').map(r => r.cluster_key), ['b#1', 'b#3']);
});

test('planCompTotals: Comp unter 100 Spielen und Zeilen ohne Comp werden nicht gelistet', () => {
  const plan = planCompTotals([row('c#1', 60), row('c#2', 39), row('d#1', 60), row('d#2', 40), row('x#1', 500)], groupOf, opts(161, 100));
  assert.deepEqual([...plan.listed], ['d']);
  assert.deepEqual(plan.fillKeys, ['d#1']);
});

test('planCompTotals: mehrere grosse Zeilen — nur die kleinen sind Zusatz', () => {
  const plan = planCompTotals([row('d#1', 400), row('d#2', 200), row('d#3', 60)], groupOf, opts(161, 100));
  assert.deepEqual(plan.minorByAnchor.get('d#1').map(r => r.cluster_key), ['d#3']);
});

test('planCompTotals: kleine Zeilen je klassischer Familie eine Sammelzeile, Summe unveraendert', () => {
  const rows = [row('T@4_A', 300), row('T@2_A', 20, 5), row('T@1_A', 3, 8), row('U@2_B', 2, 7), row('U@3_B', 1, 1)];
  const plan = planCompTotals(rows, () => 'T__A', opts(100, 100, compTraitFamilyKey));
  const minor = plan.minorByAnchor.get('T@4_A');
  assert.deepEqual(minor.map(r => [r.cluster_key, r.games, r.sum_placement]), [['T@2_A', 23, 124], ['U@2_B', 3, 15]]);
});

test('parseCompTotals: jsonb-Zeilen, kaputte Antwort ist keine Summe', () => {
  assert.deepEqual(parseCompTotals({ participants: 7, rows: [['a@1_b', 7, 30, 3, 1]] }),
    { participants: 7, rows: [{ cluster_key: 'a@1_b', games: 7, sum_placement: 30, top4: 3, top1: 1 }] });
  for (const bad of [null, undefined, {}, { participants: 1 }, { participants: 1, rows: [['a', 1]] }, { participants: 'x', rows: [] }, []]) {
    assert.equal(parseCompTotals(bad), null);
  }
});

test('jedes Spiel zaehlt: Comp nur aus 1-Spiel-Zeilen — Liste = Detail = Summe der Bretter', () => {
  // 120 Bretter einer Comp, je Schluessel genau eins (Platz 1..8 reihum).
  const single = Array.from({ length: 120 }, (_, i) => ({
    cluster_key: `DA_T@${i + 1}_DA_C`, games: 1, sum_placement: (i % 8) + 1, top4: (i % 8) < 4 ? 1 : 0, top1: i % 8 === 0 ? 1 : 0,
    participants: 120, sum_level: 8, sum_last_round: 30, sum_players_eliminated: 0, sum_gold_left: 0,
    typical_units_merged: [[{ characterId: 'DA_C', count: 1 }]], typical_augments_merged: [], carry_items_merged: [],
  }));
  const plan = planCompTotals(single, compTraitFamilyKey, opts(210, COMP_LIST_MIN_GAMES, compTraitFamilyKey));
  assert.deepEqual([...plan.listed], ['DA_T__DA_C']);
  assert.equal(plan.fillKeys.length, 1);
  const anchor = single.find(r => r.cluster_key === plan.fillKeys[0]);
  const [fam] = buildCompFamilies([{
    slug: anchor.cluster_key, clusterKey: anchor.cluster_key, compKey: 'DA_T__DA_C', listFill: true,
    games: 1, avgPlacement: anchor.sum_placement, top4Rate: anchor.top4, top1Rate: anchor.top1, pickRate: 1 / 120, typicalUnits: [],
    minorRows: plan.minorByAnchor.get(anchor.cluster_key).map(m => minorCompRow(m, 120)),
  }], 'avg', null);
  const detail = mergeFamilyRows(single);
  const place = single.reduce((s, r) => s + r.sum_placement, 0);
  assert.equal(fam.totalGames, 120);
  assert.equal(Number(detail.games), 120);
  assert.ok(Math.abs(fam.weightedAvgPlacement - place / 120) < 1e-9);
  assert.ok(Math.abs(Number(detail.sum_placement) / Number(detail.games) - place / 120) < 1e-9);
  assert.ok(Math.abs(fam.familyPickRate - 1) < 1e-9);
  // Keine Stufe hat 30 Spiele: keine Karte, aber auch nichts verloren.
  assert.deepEqual(buildLevelOutcome(single), []);
});

test('Vorpatch-Vergleich: Katalog-Cluster ab dem ersten Spiel, klassisch mit Grenze', () => {
  assert.equal(compDiffMinGames('catalog'), 1);
  assert.equal(compDiffMinGames('classic'), PATCH_DIFF_MIN_GAMES);
  assert.equal(compDiffMinGames(undefined), PATCH_DIFF_MIN_GAMES);
});

test('minorCompRow + sumMinorRows: Raten je Zeile, jede Kennung einmal, volle Zeilen ausgelassen', () => {
  const a = minorCompRow(row('f#1', 100, 4.5), 1000);
  assert.equal(a.avgPlacement, 4.5);
  assert.equal(a.top4Rate, 0.5);
  assert.equal(a.pickRate, 0.1);
  const b = minorCompRow(row('f#2', 50, 3), 1000);
  const s = sumMinorRows([a, b, a, minorCompRow(row('f#3', 70), 1000)], new Set(['f#3']));
  assert.equal(s.games, 150);
  assert.equal(s.place, 450 + 150);
  assert.deepEqual(s.keys, ['f#1', 'f#2']);
});

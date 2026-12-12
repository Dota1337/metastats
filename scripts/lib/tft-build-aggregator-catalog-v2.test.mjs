/**
 * Sammler mit Katalog der Fassung 2 (Schwerpunkte, User 12.12.2026): Zeile je
 * Brett = naechster typischer Brett-Schwerpunkt, Summen = Einzelzuordnung,
 * „unfertig“ nach der Core-Regel, Helden ohne Umlegen, Schattenzaehlung bleibt.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateMatch, emptyAggregate, finalize } from './tft-build-aggregator.mjs';
import { compClusterKey } from '../../app/lib/tft-comp-catalog.mjs';
import {
  CLUSTER_RULES, addBoardToStats, assignBoard, assignCatalogBoard, boardFeatures, buildClusterModel,
  catalogFromModel, isRestBoard, newCompStats,
} from '../../app/lib/tft-comp-cluster.mjs';

const SMALL = { ...CLUSTER_RULES, minShare: 0.05 };
const unit = (id, tier = 2, items = []) => ({ character_id: id, tier, itemNames: items });
const IE = ['DA_Item_InfinityEdge', 'DA_Item_Guinsoo', 'DA_Item_Bloodthirster'];
const spell = tier => ({ name: 'DA_18_Spell', num_units: 4, style: tier > 2 ? 3 : 1, tier_current: tier, tier_total: 4 });
const adaptor = { name: 'DA_18_Adaptor', num_units: 4, style: 1, tier_current: 1, tier_total: 3 };
const SPELL = [unit('DA_18_Veigar', 3, IE), unit('DA_18_LeBlanc', 3), unit('DA_18_Ornn', 2), unit('DA_18_RekSai', 2)];
const ADAPT = [unit('DA_18_Aphelios', 2, IE), unit('DA_18_Nidalee'), unit('DA_18_Taric'), unit('DA_18_Ivern')];

// Katalog aus 200 typischen Brettern beider Spielweisen.
function catalogV2() {
  const boards = [];
  for (let i = 0; i < 100; i++) {
    boards.push({ key: `s${i}`, level: 8, placement: 3, fam: 'DA_18_Spell__DA_18_Veigar', units: SPELL, traits: [spell(2)] });
    boards.push({ key: `a${i}`, level: 9, placement: 5, fam: 'DA_18_Adaptor__DA_18_Aphelios', units: ADAPT, traits: [adaptor] });
  }
  for (const b of boards) b.features = boardFeatures(b);
  const model = buildClusterModel(boards, { rules: SMALL, k: 4, seeds: [1] });
  const stats = model.comps.map(() => newCompStats());
  for (const b of boards) addBoardToStats(stats[assignBoard(b.features, model, { rules: SMALL })], b, { rules: SMALL });
  return JSON.parse(JSON.stringify(catalogFromModel(model, stats, { rules: SMALL })));
}

function lobby() {
  const mk = (i, traits, units, level = 8) => ({ puuid: `p${i}`, placement: i + 1, level, last_round: 30 + i, augments: [], traits, units });
  return [
    mk(0, [spell(4)], SPELL, 9),
    mk(1, [adaptor], ADAPT, 9),
    mk(2, [spell(2)], [unit('DA_18_Veigar', 2, IE), unit('DA_18_LeBlanc', 2)], 6), // fruehes Brett: unfertig
    mk(3, [adaptor], [...ADAPT.slice(0, 3), unit('DA_18_Kennen')], 8),
    mk(4, [spell(2)], SPELL, 8),
    mk(5, [adaptor], ADAPT, 7),
    mk(6, [], [], 3), // ohne Unit → keine Comp
    mk(7, [spell(2)], [unit('DA_18_Ornn', 2)], 5),
  ];
}
const match = parts => ({ metadata: { match_id: 'EUW1_9' }, info: { queue_id: 1100, tft_set_number: 18, participants: parts } });

test('Fassung 2: Zeilen = Einzelzuordnung per Schwerpunkt, unfertig nach Core-Regel, ohne Unit keine Zeile', () => {
  const catalog = catalogV2();
  assert.equal(catalog.version, 2);
  assert.deepEqual(catalog.comps.map(c => c.key).sort(), ['DA_18_Adaptor__DA_18_Aphelios', 'DA_18_Spell__DA_18_Veigar']);
  const agg = emptyAggregate();
  aggregateMatch(match(lobby()), agg, { tierBucket: 'diamond', currentSet: 18, catalog, heroes: true });
  const out = finalize(agg, { minCompGames: 1, minUnitGames: 1 });
  const want = new Map();
  let rest = 0;
  let none = 0;
  for (const p of lobby()) {
    const c = assignCatalogBoard(boardFeatures(p), catalog);
    if (!c) { none++; continue; }
    if (isRestBoard(new Set(p.units.map(u => u.character_id)), c)) rest++;
    const k = compClusterKey(c, p.traits);
    want.set(k, (want.get(k) || 0) + 1);
  }
  const got = new Map(Object.entries(out.byComp).map(([k, v]) => [k, v.diamond.games]));
  assert.deepEqual([...got.entries()].sort(), [...want.entries()].sort());
  assert.equal([...got.values()].reduce((s, n) => s + n, 0), 7, 'sieben Bretter mit Unit, alle in einer Zeile');
  assert.equal(none, 1);
  assert.equal(rest, 2, 'fruehes Veigar-Brett und das Ornn-Brett');
  assert.equal(agg.restBoards.get('diamond'), 2);
  assert.equal(agg.noCompBoards.get('diamond'), 1);
});

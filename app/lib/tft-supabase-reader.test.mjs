/**
 * Regressionstests fuer `multiplicity` in mergeJsonbCountArrays.
 *
 * Warum ausgerechnet dieses Feld: es ist das einzige in der Unit-Payload, das
 * ein VERHAELTNIS ist (1 + dupGames/gamesWithUnit) und keine Summe. Es wurde
 * beim Merge bis 2026-08-18 still verworfen, weil das Ausgabe-Objekt explizit
 * gebaut wird — Folge war ein totes ×2-Abzeichen und, schwerer, ein zu
 * niedriger Trait-Stack in tft-active-traits.ts. Ein stiller Rueckfall waere
 * genauso unsichtbar wie beim ersten Mal, deshalb Tests statt Vertrauen.
 *
 * Die Formel muss identisch zur SQL-Seite bleiben (Migration 0059,
 * get_tft_comp_stats_list_v2) — beide mergen dieselben Tages-Rows.
 * Die Detail-Funktion get_tft_comp_stats_v2 (0135) fasst je cluster_key
 * vor, die Route danach die Familie: der letzte Test haelt fest, dass das
 * zweistufige Zusammenfassen dasselbe ergibt wie eins ueber die Rohzeilen.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeJsonbCountArrays } from './tft-supabase-reader.ts';

const unit = (over = {}) => ({ characterId: 'TFT17_Ornn', count: 10, games: 10, gamesWithUnit: 10, ...over });

test('multiplicity wird ueber die Tage nach gamesWithUnit gewichtet gemittelt', () => {
  // Tag A: 100 Spiele, jedes doppelt (dup 100). Tag B: 10 Spiele, keins.
  // Ungewichtet waere das 1,5 — richtig sind 1 + 100/110.
  const [u] = mergeJsonbCountArrays(
    [[unit({ gamesWithUnit: 100, multiplicity: 2 })], [unit({ gamesWithUnit: 10, multiplicity: 1 })]],
    'characterId', 9,
  );
  assert.equal(u.gamesWithUnit, 110);
  assert.ok(Math.abs(u.multiplicity - (1 + 100 / 110)) < 1e-12, `war ${u.multiplicity}`);
});

test('erneuter Merge ueber eine bereits gemergte Liste aendert nichts (Idempotenz)', () => {
  // Genau dieser Fall tritt live auf: _v2 merged in SQL, die Route merged das
  // Ergebnis in JS ein zweites Mal.
  const once = mergeJsonbCountArrays(
    [[unit({ gamesWithUnit: 100, multiplicity: 2 })], [unit({ gamesWithUnit: 10, multiplicity: 1 })]],
    'characterId', 9,
  );
  const twice = mergeJsonbCountArrays([once], 'characterId', 9);
  assert.equal(twice[0].multiplicity, once[0].multiplicity);
  assert.equal(twice[0].gamesWithUnit, once[0].gamesWithUnit);
});

test('unter der Mindestprobe von 5 gemergten Spielen bleibt das Feld weg', () => {
  const [u] = mergeJsonbCountArrays([[unit({ gamesWithUnit: 4, multiplicity: 2 })]], 'characterId', 9);
  assert.equal(u.multiplicity, undefined);
});

test('ohne Doppel-Units wird das Feld gar nicht erst gesetzt', () => {
  // Sonst traegt jeder Augment- und Item-Eintrag ein konstantes 1 mit.
  const [u] = mergeJsonbCountArrays([[unit({ multiplicity: 1 })], [unit()]], 'characterId', 9);
  assert.equal(u.multiplicity, undefined);
});

test('die Badge-Schwelle 1.5 wird aus echten Tages-Rows heraus erreicht', () => {
  // Werte aus der Live-DB (euw1, diamond+, 7d, TFT17_SpaceGroove@2~TwoTanky):
  // ein Cluster, in dem fast jedes Spiel zwei Ornn enthaelt.
  const [u] = mergeJsonbCountArrays(
    [[unit({ gamesWithUnit: 59, multiplicity: 1.9152542372881356 })]],
    'characterId', 9,
  );
  assert.ok(u.multiplicity >= 1.5);
});

// Nachbau der Vorstufe in get_tft_comp_stats_v2 (0135, units_json): Summe je
// Unit ueber die Tageszeilen EINES cluster_key, topItems ungekuerzt,
// multiplicity OHNE Mindestprobe, Rollen-Felder nur wenn jede Zeile sie traegt.
function preMergeLikeV2(dayArrays) {
  const m = new Map();
  for (const arr of dayArrays) for (const e of arr) {
    const c = m.get(e.characterId) || { count: 0, sumPlacement: 0, games: 0, carryItemGames: 0, gamesWithUnit: 0,
      gamesWithOutcome: 0, top1: 0, top4: 0, star3Games: 0, dup: 0, rows: 0, carryAll: 0, carryRows: 0, tank: 0, tankRows: 0, items: new Map() };
    c.rows++;
    c.count += e.count ?? e.games ?? 0; c.sumPlacement += e.sumPlacement ?? 0; c.games += e.games ?? 0;
    c.carryItemGames += e.carryItemGames ?? 0; c.gamesWithUnit += e.gamesWithUnit ?? 0;
    c.gamesWithOutcome += e.gamesWithOutcome ?? 0; c.top1 += e.top1 ?? 0; c.top4 += e.top4 ?? 0;
    c.star3Games += e.star3Games ?? 0;
    c.dup += Math.max((e.multiplicity ?? 1) - 1, 0) * (e.gamesWithUnit ?? 0);
    if (e.carryItemGamesAll != null) { c.carryAll += e.carryItemGamesAll; c.carryRows++; }
    if (e.tankItemGames != null) { c.tank += e.tankItemGames; c.tankRows++; }
    for (const it of e.topItems || []) c.items.set(it.apiName, (c.items.get(it.apiName) || 0) + (it.count ?? 0));
    m.set(e.characterId, c);
  }
  return [...m.entries()].map(([characterId, c]) => {
    const out = { characterId, count: c.count, sumPlacement: c.sumPlacement, games: c.games, carryItemGames: c.carryItemGames,
      gamesWithUnit: c.gamesWithUnit, gamesWithOutcome: c.gamesWithOutcome, top1: c.top1, top4: c.top4, star3Games: c.star3Games };
    if (c.items.size) out.topItems = [...c.items.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([apiName, count]) => ({ apiName, count }));
    if (c.dup > 0 && c.gamesWithUnit > 0) out.multiplicity = 1 + c.dup / c.gamesWithUnit;
    if (c.carryRows > 0 && c.carryRows === c.rows) out.carryItemGamesAll = c.carryAll;
    if (c.tankRows > 0 && c.tankRows === c.rows) out.tankItemGames = c.tank;
    return out;
  });
}

test('0135: vorab je cluster_key zusammengefasst ergibt dieselbe Familie wie die Rohzeilen', () => {
  // Je Zeile acht eigene Items (6 bis 9,75, ohne Gleichstand); Item_X steht in
  // beiden Zeilen auf Platz 9 (5), in der Summe aber vorn (10). Eine auf 8
  // gekuerzte Vorstufe wuerde es verlieren.
  const items8 = (tag, start) => [...Array.from({ length: 8 }, (_, i) => ({ apiName: `Item_${tag}${i}`, count: start - i * 0.5 })),
    { apiName: 'Item_X', count: 5 }];
  const base = { carryItemGames: 1, gamesWithOutcome: 2, top1: 1, top4: 2, star3Games: 1, tankItemGames: 1 };
  // Cluster A: zwei Tage. Ornn je Tag unter 5 Spielen mit Doppel-Unit; am
  // zweiten Tag fehlt carryItemGamesAll. Cluster B: ein Tag.
  const aDay1 = [unit({ ...base, gamesWithUnit: 3, multiplicity: 2, sumPlacement: 12, carryItemGamesAll: 1, topItems: items8('P', 9.5) }),
    unit({ ...base, characterId: 'TFT17_Jinx', count: 7, gamesWithUnit: 7, carryItemGamesAll: 3, topItems: [{ apiName: 'Item_1', count: 4 }] })];
  const aDay2 = [unit({ ...base, gamesWithUnit: 2, multiplicity: 1.5, sumPlacement: 9, topItems: [{ apiName: 'Item_Y', count: 1 }] }),
    unit({ ...base, characterId: 'TFT17_Jinx', count: 5, gamesWithUnit: 5, carryItemGamesAll: 2 })];
  const bDay1 = [unit({ ...base, gamesWithUnit: 2, multiplicity: 2, sumPlacement: 7, carryItemGamesAll: 2, topItems: items8('Q', 9.75) })];
  const nested = [{ field: 'topItems', innerKey: 'apiName', topN: 8 }];

  const direct = mergeJsonbCountArrays([aDay1, aDay2, bDay1], 'characterId', 18, nested);
  const twoStep = mergeJsonbCountArrays([preMergeLikeV2([aDay1, aDay2]), preMergeLikeV2([bDay1])], 'characterId', 18, nested);

  const strip = (rows) => rows.map(({ multiplicity, ...rest }) => rest);
  assert.deepEqual(strip(twoStep), strip(direct));
  const ornnD = direct.find((u) => u.characterId === 'TFT17_Ornn');
  const ornnT = twoStep.find((u) => u.characterId === 'TFT17_Ornn');
  // je Zeile unter 5 Spielen, in der Summe 7: das Doppel-Abzeichen bleibt
  assert.ok(Math.abs(ornnT.multiplicity - ornnD.multiplicity) < 1e-9);
  assert.ok(Math.abs(ornnD.multiplicity - (1 + 6 / 7)) < 1e-9);
  assert.ok(ornnT.topItems.some((it) => it.apiName === 'Item_X' && it.count === 10));
  // Gegenprobe: mit Kuerzung auf 8 in der Vorstufe (wie die Liste) waere Item_X weg
  const cut = (rows) => rows.map((u) => (u.topItems ? { ...u, topItems: u.topItems.slice(0, 8) } : u));
  const truncated = mergeJsonbCountArrays([cut(preMergeLikeV2([aDay1, aDay2])), cut(preMergeLikeV2([bDay1]))], 'characterId', 18, nested);
  assert.ok(!truncated.find((u) => u.characterId === 'TFT17_Ornn').topItems.some((it) => it.apiName === 'Item_X'));
  // carryItemGamesAll fehlt an einem Tag → fehlt in beiden Wegen
  assert.equal(ornnT.carryItemGamesAll, undefined);
  assert.equal(ornnT.tankItemGames, 3);
});

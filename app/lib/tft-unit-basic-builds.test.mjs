/**
 * Ersatz-Tabellen der Unit-Seite ohne Explorer (tft-unit-basic-builds.ts).
 * Form der Eingabe: echte Antwort /api/tft/units?id=DA_Sona19&bucket=gold vom
 * 02.12.2026, gekuerzt.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isBelowExplorerRanks, unitBasicBuilds } from './tft-unit-basic-builds.ts';
import { TIER_BUCKETS } from './tft-tier-bucket.ts';
import { EXPLORER_RANK_STAGES, legacyBucketToRanks } from './tft-explorer-query.ts';

const SONA = {
  games: 807, avgPlacement: 1.982651796778191, top4Rate: 0.9008674101610905, top1Rate: 0.6009913258983891,
  topItems: [
    { item: 'DA_AdaptiveHelm', games: 222, avgPlacement: 1.8603603603603605, top4Rate: 0.9144144144144144 },
    { item: 'DA_BlueBuff', games: 246, avgPlacement: 1.6666666666666667, top4Rate: 0.9471544715447154 },
  ],
  topItemSets: [{ items: ['DA_AdaptiveHelm', 'DA_BlueBuff', 'DA_BlueBuff'], games: 12, avgPlacement: 2, top4Rate: 0.9 }],
  starGames: { 2: 498, 1: 309 },
};

test('Zeilen: gleiche Zahlen wie die Antwort, nach Spielen, ohne Stufe und Place Change', () => {
  const b = unitBasicBuilds(SONA);
  assert.deepEqual(b.summary, { games: 807, avg: SONA.avgPlacement, top4: SONA.top4Rate, top1: SONA.top1Rate });
  assert.deepEqual(b.items.map(s => s.row.key), ['DA_BlueBuff', 'DA_AdaptiveHelm']);
  assert.deepEqual(b.items[0], {
    row: { key: 'DA_BlueBuff', games: 246, avg: 1.6666666666666667, half: 0, top4: 0.9471544715447154, top1: null },
    pc: null, share: 246 / 807, score: 246, tier: null,
  });
  assert.equal(b.builds[0].row.key, 'DA_AdaptiveHelm|DA_BlueBuff|DA_BlueBuff');
  assert.deepEqual(b.stars, [{ star: 1, games: 309 }, { star: 2, games: 498 }]);
});

test('ohne Spiele oder ohne Item-Bloecke: keine erfundenen Zeilen', () => {
  assert.equal(unitBasicBuilds({ ...SONA, games: 0 }), null);
  const b = unitBasicBuilds({ games: 5, avgPlacement: 4, top4Rate: 0.5, top1Rate: 0, topItems: null });
  assert.deepEqual([b.items, b.builds, b.stars], [[], [], []]);
});

test('Raenge ohne Explorer-Stufe: genau die, fuer die er sonst alle Raenge zeigte', () => {
  for (const b of TIER_BUCKETS) {
    const unknown = b !== 'all' && legacyBucketToRanks(b).length === 0;
    assert.equal(isBelowExplorerRanks(b), unknown, b);
    if (unknown) assert.equal(EXPLORER_RANK_STAGES.includes(b), false, b);
  }
});

/**
 * Bau der Katalog-Fassung 2 aus Explorer-Tagesdateien (comp-cluster-build.mjs)
 * gegen einen echten Zufluss-Ordner im Temp-Verzeichnis.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildCatalogFromFeed } from './comp-cluster-build.mjs';
import { FEED_VERSION } from './explorer-feed.mjs';
import { CLUSTER_RULES, assignCatalogBoard, boardFeatures } from '../../app/lib/tft-comp-cluster.mjs';
import { catalogHash } from '../../app/lib/tft-comp-catalog.mjs';

const SMALL = { ...CLUSTER_RULES, minShare: 0.05, k: 6, seeds: [1, 2] };
const unit = (id, tier, items = []) => ({ characterId: id, tier, items });

function rows(day, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const kind = i % 3;
    const units = kind === 0 ? [unit('TFT19_A1', 3, ['a', 'b', 'c']), unit('TFT19_A2', 2), unit('TFT19_A3', 2), unit('TFT19_A4', 2)]
      : kind === 1 ? [unit('TFT19_B1', 2, ['a', 'b', 'c']), unit('TFT19_B2', 2), unit('TFT19_B3', 2), unit('TFT19_B4', 2)]
        : [unit('TFT19_C1', 2, ['a', 'b', 'c']), unit('TFT19_C2', 2), unit('TFT19_C3', 2), unit('TFT19_C4', 2)];
    const trait = ['TFT19_TA', 'TFT19_TB', 'TFT19_TC'][kind];
    out.push({
      match_id: `EUW1_${day}_${Math.floor(i / 8)}`, puuid: `p${i}`, placement: (i % 8) + 1, level: i % 5 === 0 ? 6 : 8,
      comp_cluster_key: `${trait}@2_${units[0].characterId}`,
      units: JSON.stringify(units), traits: JSON.stringify([{ name: trait, num_units: 4, tier_current: 2 }]),
    });
  }
  return out;
}

function writeFeed(root, set, day, region, list) {
  const dir = path.join(root, String(set), day);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${region}.run1.ndjson.gz`;
  fs.writeFileSync(path.join(dir, file), zlib.gzipSync(list.map(r => JSON.stringify(r)).join('\n') + '\n'));
  fs.writeFileSync(path.join(dir, `${region}.json`), JSON.stringify({ v: FEED_VERSION, set, day, region, file, runId: 'run1', rows: list.length, at: new Date().toISOString() }));
}

test('Bau aus dem Zufluss: drei Comps, Namen = klassische Familien, bestimmt; fehlende Tage, zu wenig Bretter', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-'));
  try {
    writeFeed(root, 19, '2026-12-05', 'euw1', rows('05', 300));
    writeFeed(root, 19, '2026-12-06', 'euw1', rows('06', 300));
    writeFeed(root, 19, '2026-12-06', 'kr', rows('06k', 300));
    const o = { set: 19, days: ['2026-12-04', '2026-12-05', '2026-12-06'], root, rules: SMALL, minBoards: 100, isUnit: () => true };
    const r = await buildCatalogFromFeed(o);
    assert.equal(r.reason, 'built');
    assert.deepEqual(r.feedDays, ['2026-12-05', '2026-12-06'], '04.12. ohne Datei faellt still weg');
    assert.equal(r.boards, 900);
    assert.deepEqual(r.catalog.comps.map(c => c.key).sort(), ['TFT19_TA__TFT19_A1', 'TFT19_TB__TFT19_B1', 'TFT19_TC__TFT19_C1']);
    assert.equal(r.catalog.comps.reduce((s, c) => s + c.games, 0), 900, 'jedes Brett in genau einer Comp');
    const a = r.catalog.comps.find(c => c.key === 'TFT19_TA__TFT19_A1');
    assert.deepEqual([a.core, a.reroll, a.carries], [['TFT19_A1', 'TFT19_A2', 'TFT19_A3', 'TFT19_A4'], ['TFT19_A1'], ['TFT19_A1']]);
    const b = rows('x', 3)[0];
    assert.equal(assignCatalogBoard(boardFeatures({ units: JSON.parse(b.units), traits: JSON.parse(b.traits) }), r.catalog)?.key, 'TFT19_TA__TFT19_A1');
    const again = await buildCatalogFromFeed(o);
    assert.equal(catalogHash(again.catalog), catalogHash(r.catalog), 'gleiche Dateien → gleiche Pruefsumme');
    assert.equal((await buildCatalogFromFeed({ ...o, minBoards: 10_000 })).reason, 'feed-thin (900 Bretter)');
    assert.equal((await buildCatalogFromFeed({ ...o, days: ['2026-12-01'] })).reason, 'no-feed');
    assert.equal((await buildCatalogFromFeed({ ...o, days: [] })).reason, 'no-days');
    const broken = path.join(root, '19', '2026-12-07');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, 'br1.ndjson.gz'), 'kein gzip');
    fs.writeFileSync(path.join(broken, 'br1.json'), JSON.stringify({ v: FEED_VERSION, set: 19, day: '2026-12-07', region: 'br1', file: 'br1.ndjson.gz', runId: 'r', rows: 1, at: 'x' }));
    assert.match((await buildCatalogFromFeed({ ...o, days: ['2026-12-07'] })).reason, /^error: /, 'kaputte Datei wirft nicht');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWithMeta } from './recount-day.mjs';

const agg = { matchesAnalyzed: 10, participantsByBucket: new Map([['gold', 48], ['silver', 32], ['pro_pool', 8]]) };
const meta = [
  { bucket: 'gold', matches_analyzed: '10', participants: 48 },
  { bucket: 'silver', matches_analyzed: 10, participants: '32' },
  { bucket: 'pro_pool', matches_analyzed: 1, participants: 999 },
];
const check = (o = {}) => compareWithMeta({ agg, meta, missing: 3, orderSkipped: 3, ...o });

test('Nachzaehlen nur, wenn alles exakt passt', () => {
  assert.deepEqual(check(), []);
});

test('jede Abweichung wird gemeldet', () => {
  assert.match(check({ missing: 4 })[0], /4 Spiele fehlen.*3 uebersprungen/);
  assert.match(check({ meta: [{ ...meta[0], matches_analyzed: 11 }, meta[1]] })[0], /gold: crawl_meta 11 Spiele, gezaehlt 10/);
  assert.match(check({ meta: [{ ...meta[0], participants: 56 }, meta[1]] })[0], /gold: crawl_meta 56 Bretter, gezaehlt 48/);
  assert.match(check({ meta: [meta[0]] })[0], /silver: 32 Bretter ohne crawl_meta-Zeile/);
  assert.deepEqual(check({ meta: [] })[0], 'keine crawl_meta-Zeilen');
  assert.match(check({ meta: [...meta, { bucket: 'bronze', matches_analyzed: 10, participants: 8 }] })[0], /bronze: crawl_meta 8 Bretter, gezaehlt 0/);
});

test('Eisen hat keine crawl_meta-Zeile', () => {
  const a = { ...agg, participantsByBucket: new Map([...agg.participantsByBucket, ['iron', 16]]) };
  assert.deepEqual(check({ agg: a }), []);
});

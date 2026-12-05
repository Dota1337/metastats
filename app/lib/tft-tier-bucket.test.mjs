/**
 * Standard-Rang und Rang-Auswahl (tft-tier-bucket.ts).
 *
 * Anlass (02.12.2026): die Liste bot Gold/Silber/Bronze an, die Detailseite
 * kannte sie nicht und fragte Master+ — zum Set-Start stand auf jeder Comp
 * „Noch keine Daten". Und jede Seite hatte ihren eigenen Rueckfall.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { TFT_DEFAULT_BUCKET, TIER_BUCKETS, tierBucketFromParam } from './tft-tier-bucket.ts';
import { detailFiltersFrom, listQuery, traitFiltersFrom } from './tft-detail-filters.ts';
import { filtersFromSearchParams } from './tft-filters.ts';
import { BUCKET_GROUPS, DEFAULT_BUCKET, REGION_GROUPS, expandBuckets } from './tft-supabase-reader.ts';
import {
  COMP_PRECOMPUTE_BUCKETS, DETAIL_BUCKETS, META_PULSE_DIFF_BUCKETS, PATCH_DIFF_BUCKETS, PRIMARY_BUCKETS, SNAPSHOT_MATRIX,
} from './snapshot-matrix.ts';
import { REGION_BUCKETS } from './route-mirror.mjs';
import { TREND_BUCKET_GROUPS } from './comp-trend-files.mjs';
import { PATCH_WINNERS_START } from './page-start-queries.ts';
import { DEFAULT_SCOPE } from './tft-what-to-build.ts';
import { legacyBucketToRanks } from './tft-explorer-query.ts';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Standard: Alle Raenge, eine Stelle fuer Listen, Detailseiten und Server', () => {
  assert.equal(TFT_DEFAULT_BUCKET, 'all');
  assert.equal(DEFAULT_BUCKET, TFT_DEFAULT_BUCKET);
  const none = new URLSearchParams('');
  assert.equal(tierBucketFromParam(null), TFT_DEFAULT_BUCKET);
  assert.equal(filtersFromSearchParams(none).bucket, TFT_DEFAULT_BUCKET);
  assert.equal(detailFiltersFrom(none).bucket, TFT_DEFAULT_BUCKET);
  assert.equal(traitFiltersFrom(none).bucket, TFT_DEFAULT_BUCKET);
  assert.equal(PATCH_WINNERS_START.bucket, TFT_DEFAULT_BUCKET);
  assert.deepEqual(DEFAULT_SCOPE.ranks, legacyBucketToRanks(TFT_DEFAULT_BUCKET));
  assert.equal(expandBuckets('quatsch'), BUCKET_GROUPS[TFT_DEFAULT_BUCKET]);
});

test('jeder Rang und jede Region der Liste kommt auf den Detailseiten unveraendert an', async () => {
  const src = read('../components/tft/StatsFilterBar.tsx');
  assert.match(src, /const BUCKET_OPTIONS: Option\[\] = TIER_BUCKETS\.map/);
  for (const bucket of TIER_BUCKETS) {
    const sp = new URLSearchParams({ bucket, region: 'all' });
    assert.equal(filtersFromSearchParams(sp).bucket, bucket);
    assert.equal(detailFiltersFrom(sp).bucket, bucket);
    assert.equal(traitFiltersFrom(sp).bucket, bucket);
    assert.ok(BUCKET_GROUPS[bucket] || expandBuckets(bucket).join() === bucket, `API kennt ${bucket} nicht`);
  }
  // Regionen der Filterleiste liegen seit App 0.9 in tft-region-options.ts.
  assert.match(src, /from '\.\.\/\.\.\/lib\/tft-region-options'/);
  const { REGION_OPTIONS } = await import('./tft-region-options.ts');
  const regions = REGION_OPTIONS.map(o => o.value);
  assert.equal(regions.length, REGION_GROUPS.all.length + 1);
  for (const region of regions) assert.equal(detailFiltersFrom(new URLSearchParams({ region })).region, region);
});

test('Rueckweg zur Liste: nur ein gewaehlter Rang steht in der Adresse', () => {
  assert.equal(listQuery({ region: 'euw1', bucket: TFT_DEFAULT_BUCKET, days: 7 }), '');
  for (const bucket of TIER_BUCKETS.filter(b => b !== TFT_DEFAULT_BUCKET)) {
    const f = filtersFromSearchParams(new URLSearchParams(listQuery({ region: 'kr', bucket, days: 7 })));
    assert.deepEqual([f.bucket, f.region, f.days], [bucket, 'kr', 7]);
  }
});

test('der Standard-Rang ist ueberall vorberechnet', () => {
  assert.equal(DETAIL_BUCKETS[0], TFT_DEFAULT_BUCKET);
  for (const [name, list] of Object.entries({ PRIMARY_BUCKETS, REGION_BUCKETS, TREND_BUCKET_GROUPS })) {
    assert.ok(list.includes(TFT_DEFAULT_BUCKET), name);
  }
  for (const [name, map] of Object.entries({ COMP_PRECOMPUTE_BUCKETS, PATCH_DIFF_BUCKETS, META_PULSE_DIFF_BUCKETS })) {
    const has = Array.isArray(map) ? map.includes(TFT_DEFAULT_BUCKET) : Object.hasOwn(map, TFT_DEFAULT_BUCKET);
    assert.ok(has, name);
  }
  assert.equal(SNAPSHOT_MATRIX['detail-builds'].permutations[0].bucket, TFT_DEFAULT_BUCKET);
});

test('kein eigener Rueckfall-Rang in Seiten und Routen', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-nE', String.raw`(\|\||\?\?|: |useState(<[^>]*>)?\()\s*'(master_plus|diamond_plus)'`, '--', 'app/*.ts', 'app/*.tsx', ':!*.test.*'],
      { cwd: root, encoding: 'utf8' });
  } catch (e) {
    if (e.status !== 1) throw e;   // 1 = kein Treffer
  }
  // Fest auf Master+ und so beschriftet: Feed (Text nennt Master+).
  const hits = out.split('\n').filter(l => l && !l.startsWith('app/api/feed/tft-patches/') && !/PatchWinnersClient|StatsFilterBar|ExplorerScope|WhatToBuildView|labelKey|key:/.test(l));
  assert.deepEqual(hits, []);
});

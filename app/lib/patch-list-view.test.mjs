// Patch-Liste je Set (02.12.2026): Listen zeigen nur das laufende Set, das
// Patch-Notes-Archiv zusaetzlich fruehere Sets — der erste Patch des laufenden
// Sets steht in beiden sofort drin, auch mit wenigen Spielen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchListView } from './tft-supabase-reader.ts';
import { CURRENT_SET } from './current-set.ts';

const cur = CURRENT_SET;
const row = (patch, set, total) => ({ patch, set_number: set, first_day: '2026-12-01', last_day: '2026-12-01', total_matches: total });
const RAW = [
  row(`${cur}.1`, cur, 60_696),
  row(`${cur - 1}.7`, cur - 1, 2_760_696),
  row(`${cur - 1}.6`, cur - 1, 4_110_640),
  row(`${cur - 1}.5c`, cur - 1, 9_000),
];

test('Listen: nur das laufende Set, erster Patch sofort', () => {
  assert.deepEqual(patchListView(RAW).map(p => p.patch), [`${cur}.1`]);
});

test('Archiv: laufendes Set zuerst, fruehere Sets nach der alten Schwelle', () => {
  assert.deepEqual(patchListView(RAW, true).map(p => p.patch), [`${cur}.1`, `${cur - 1}.7`, `${cur - 1}.6`]);
});

test('Set-Wechsel vor dem ersten Sammeltag: alte Liste in beiden Ansichten', () => {
  const old = RAW.slice(1);
  assert.deepEqual(patchListView(old).map(p => p.patch), [`${cur - 1}.7`, `${cur - 1}.6`]);
  assert.deepEqual(patchListView(old, true).map(p => p.patch), [`${cur - 1}.7`, `${cur - 1}.6`]);
});

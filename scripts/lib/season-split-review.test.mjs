// Split-Pruefung der LoL-Saison (Issue #47, 04.12.2026): falscher Alarm, weil
// Split 3 von 2026 bis zum Saisonende laeuft. Der Vermerk runsToSeasonEnd am
// neuesten Split stellt die Pruefung fuer diese Saison still.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitReviewReason, minorOf, SPLIT_REVIEW_AFTER_MINORS } from './season-split-review.mjs';

const split = (n, startPatch, extra = {}) => ({ id: `s2026-split${n}`, label: `Split ${n}`, startPatch, ...extra });
const season = (splits) => ({ id: 's2026', major: 16, startPatch: '16.1.1', splits });

test('minorOf: Minor aus dem Patch', () => {
  assert.equal(minorOf('16.15.1'), 15);
  assert.equal(minorOf('x'), null);
});

test('ohne Vermerk meldet die Pruefung wie bisher, Text unveraendert', () => {
  const s = season([split(1, '16.1.1'), split(2, '16.9.1'), split(3, '16.15.1')]);
  assert.equal(
    splitReviewReason(s, '16.22.1'),
    'aktueller Patch 16.22.1 liegt 7 Minor-Patches hinter s2026-split3 (ab 16.15.1) — neuer Split?',
  );
  assert.equal(SPLIT_REVIEW_AFTER_MINORS, 6);
  assert.equal(splitReviewReason(s, '16.20.1'), null, 'unter der Schwelle still');
});

test('Vermerk am neuesten Split: still, auch nach Saisonende-Patch', () => {
  const s = season([split(1, '16.1.1'), split(2, '16.9.1'), split(3, '16.15.1', { runsToSeasonEnd: true })]);
  for (const p of ['16.22.1', '16.23.1', '16.24.1', '16.25.1']) assert.equal(splitReviewReason(s, p), null, p);
});

test('Vermerk an einem aelteren Split zaehlt nicht', () => {
  const s = season([split(1, '16.1.1'), split(2, '16.9.1', { runsToSeasonEnd: true }), split(3, '16.15.1')]);
  assert.match(splitReviewReason(s, '16.23.1'), /8 Minor-Patches hinter s2026-split3/);
});

test('nur true zaehlt, kein anderer Wert', () => {
  const s = season([split(1, '16.1.1'), split(3, '16.15.1', { runsToSeasonEnd: 'true' })]);
  assert.match(splitReviewReason(s, '16.23.1'), /neuer Split\?/);
});

test('leere oder fehlende Split-Liste meldet weiter', () => {
  assert.match(splitReviewReason(season([]), '16.23.1'), /keine splits-Liste/);
  assert.match(splitReviewReason({ id: 's2026' }, '16.23.1'), /keine splits-Liste/);
  assert.equal(splitReviewReason(null, '16.23.1'), null);
});

test('neue Saison nach dem Wechsel startet ohne Vermerk und meldet ab 6 Patches', () => {
  const s27 = { id: 's2027', major: 17, splits: [{ id: 's2027-split1', startPatch: '17.1.1', source: 'auto-detected' }] };
  assert.equal(splitReviewReason(s27, '17.6.1'), null);
  assert.match(splitReviewReason(s27, '17.7.1'), /6 Minor-Patches hinter s2027-split1/);
});

// Echte Datei: s2026 per id suchen, nicht ueber currentSeason — nach dem
// Saisonwechsel im Januar steht s2026 in history, der Vermerk wandert mit.
test('public/seasons.json: Saison 2026 traegt den Vermerk und bleibt still', () => {
  const file = JSON.parse(readFileSync(new URL('../../public/seasons.json', import.meta.url), 'utf8'));
  const s2026 = [file.currentSeason, ...(file.history || [])].find(s => s?.id === 's2026');
  assert.ok(s2026, 's2026 fehlt in public/seasons.json');
  assert.equal(splitReviewReason(s2026, '16.23.1'), null);
  assert.equal(splitReviewReason(s2026, '16.24.1'), null);
});

test('detect-season nutzt die Pruefung aus lib/ und hat keine eigene mehr', () => {
  const src = readFileSync(new URL('../detect-season.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{ splitReviewReason \} from '\.\/lib\/season-split-review\.mjs';/);
  assert.doesNotMatch(src, /function splitReviewReason/);
  assert.doesNotMatch(src, /function minorOf/);
});

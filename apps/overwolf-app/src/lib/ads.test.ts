import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adMode, AD_MIN_WIDTH, AD_NARROW_QUERY, type AdGateInput } from './ads.ts';

const on: AdGateInput = { overlay: false, tab: 'comps', adFree: false, inTft: false, mainOffGame: false, wide: true, enabled: true };

test('Werbung im Desktop-Hauptfenster: an, auf dem Einstellungs-Reiter nur ausgeblendet', () => {
  assert.equal(adMode(on), 'on');
  assert.equal(adMode({ ...on, tab: 'units' }), 'on');
  assert.equal(adMode({ ...on, tab: 'settings' }), 'hidden');
});

test('Aus: Overlay, Abo, Server-Schalter, zu schmal', () => {
  assert.equal(adMode({ ...on, overlay: true }), 'off');
  assert.equal(adMode({ ...on, overlay: true, tab: 'settings' }), 'off');
  assert.equal(adMode({ ...on, adFree: true }), 'off');
  assert.equal(adMode({ ...on, adFree: true, tab: 'settings' }), 'off');
  assert.equal(adMode({ ...on, enabled: false }), 'off');
  assert.equal(adMode({ ...on, wide: false }), 'off');
});

test('Waehrend TFT nur, wenn das Hauptfenster nachweislich neben dem Spiel liegt', () => {
  assert.equal(adMode({ ...on, inTft: true }), 'off');
  assert.equal(adMode({ ...on, inTft: true, tab: 'ingame' }), 'off');
  assert.equal(adMode({ ...on, inTft: true, mainOffGame: true, tab: 'ingame' }), 'on');
  assert.equal(adMode({ ...on, inTft: true, mainOffGame: true, tab: 'settings' }), 'hidden');
  // Ausserhalb der Partie zaehlt mainOffGame nicht.
  assert.equal(adMode({ ...on, mainOffGame: true }), 'on');
});

test('Breiten-Schwelle = Schwelle der Live-Spalte in app.css', () => {
  const css = readFileSync(new URL('../styles/app.css', import.meta.url), 'utf8');
  const m = /@media \(max-width: (\d+)px\) \{ \.live-col \{ display: none; \} \}/.exec(css);
  assert.ok(m, 'Regel der Live-Spalte in app.css nicht gefunden');
  assert.equal(Number(m![1]) + 1, AD_MIN_WIDTH);
  assert.equal(AD_NARROW_QUERY, `(max-width: ${Number(m![1])}px)`);
});

test('Werbekasten nur in main.html, nie im Overlay', () => {
  const html = (n: string) => readFileSync(new URL(`../windows/${n}.html`, import.meta.url), 'utf8');
  assert.match(html('main'), /id="ad-slot"/);
  assert.doesNotMatch(html('main_overlay'), /ad-slot|ad-dock/);
  // Im Kasten steht nichts ausser der Werbung (Overwolf-Regel).
  assert.match(html('main'), /<div id="ad-slot"><\/div>/);
});

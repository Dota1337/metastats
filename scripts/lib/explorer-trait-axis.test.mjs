// Abgleich Bundle-Stufen gegen Riot (explorer-trait-axis.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RIOT_TO_BUNDLE_STYLE, evaluateTraitAxis } from './explorer-trait-axis.mjs';

const traits = {
  HS: { tiers: [[1, 1], [3, 3], [5, 3], [7, 5], [7, 6]].map(([minUnits, style]) => ({ minUnits, style })) },
  ONE: { tiers: [] },
};
const row = (trait, lvl, style, boards, min_n) => ({ trait, lvl, style, boards: BigInt(boards), min_n, patch: '19.1' });

test('Paare Riot → Bundle wie der Vertrag tft/trait-style-axis', () => {
  const c = JSON.parse(fs.readFileSync(new URL('../../infra/contracts.json', import.meta.url), 'utf8'));
  const axis = c.contracts.find((x) => x.id === 'tft/trait-style-axis');
  assert.deepEqual(Object.fromEntries(Object.entries(RIOT_TO_BUNDLE_STYLE).map(([k, v]) => [k, v])), axis.expected);
  assert.ok(c.contracts.some((x) => x.id === 'explorer/trait-stufen' && x.mustBeEmpty?.includes('traitAxis.alarms')));
});

test('passend: keine Meldung', () => {
  const r = evaluateTraitAxis([row('HS', 4, 4, 10765, 7), row('HS', 5, 5, 2, 7), row('HS', 2, 2, 50, 3)], traits);
  assert.deepEqual(r, { patch: '19.1', checked: 10817, unknownTraits: 0, alarms: [] });
});

test('fehlende Stufe, Zahl unter Schwelle, falsche Farbe', () => {
  const r = evaluateTraitAxis([
    row('HS', 6, 5, 3, 9),
    row('HS', 4, 4, 100, 6),
    row('HS', 4, 5, 2, 7),
  ], traits);
  assert.equal(r.alarms.length, 3);
  assert.match(r.alarms[0], /HS Stufe 4: Riot ab 6 Units, Bundle ab 7 \(100 Bretter\)/);
  assert.ok(r.alarms.some((a) => /HS Stufe 6: fehlt im Bundle \(5 Stufen\) \(3 Bretter\)/.test(a)));
  assert.ok(r.alarms.some((a) => /HS Stufe 4: Riot Prismatisch, Bundle Gold \(2 Bretter\)/.test(a)));
});

test('unbekannte Synergie nur gezaehlt, Synergie ohne Stufen uebersprungen, Liste gekappt', () => {
  const r = evaluateTraitAxis([row('NEU', 1, 1, 5, 1), row('ONE', 1, 3, 9, 1)], traits);
  assert.deepEqual(r, { patch: '19.1', checked: 0, unknownTraits: 5, alarms: [] });
  const many = Array.from({ length: 14 }, (_, i) => row('HS', 10 + i, 1, 1, 1));
  const m = evaluateTraitAxis(many, traits);
  assert.equal(m.alarms.length, 11);
  assert.equal(m.alarms[10], '… und 4 weitere');
  assert.deepEqual(evaluateTraitAxis([], traits).alarms, []);
});

// Die Grundwert-Kurve steht seit 10.12.2026 nur noch hier (base-value.ts); die
// Box-Skripte holen sie ueber scripts/lib/tft-marketvalue.mjs (Weiterleitung).
// Dieser Test haelt die Stuetzwerte fest, die der User vorgegeben hat
// (2026-10-04), und friert die komplette Kurve als Pruefsumme ein: vorher
// verglich er TS gegen MJS — seit es nur eine Fassung gibt, waere das ein
// Vergleich mit sich selbst.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { computeBaseValue as tsBase } from './base-value.ts';
import { computeBaseValue as mjsBase } from '../../../scripts/lib/tft-marketvalue.mjs';

const chall = (lp = 1000) => ({ tier: 'CHALLENGER', rank: 'I', leaguePoints: lp });

test('Stuetzwerte der Challenger-Kurve', () => {
  assert.equal(tsBase(chall(), 1).baseValue, 130000);
  assert.equal(tsBase(chall(), 100).baseValue, 60000);
  assert.equal(tsBase(chall(), 200).baseValue, 45000);
  assert.equal(tsBase(chall(), 300).baseValue, 30000);
  assert.equal(tsBase(chall(), 301).baseValue, 30000);
  assert.equal(tsBase(chall(), 7302).baseValue, 30000);
  assert.equal(tsBase(chall(), undefined).baseValue, 30000);
  assert.equal(tsBase(chall(0), undefined).baseValue, 30000);
});

test('Kurve faellt mit jedem Platz', () => {
  for (let r = 2; r <= 300; r++) {
    assert.ok(tsBase(chall(), r).baseValue < tsBase(chall(), r - 1).baseValue, `Platz ${r}`);
  }
});

// Pruefsumme ueber 620 Faelle, berechnet am 10.12.2026 aus der damaligen
// MJS-Fassung (scripts/lib/tft-marketvalue.mjs, Commit 36ec1cd3) — die Werte,
// mit denen die Box bis dahin gerechnet hat. Aendert sich die Kurve, schlaegt
// das hier an: Stuetzwerte nur mit Freigabe des Users aendern
// (feedback_tft_challenger_base_curve), dann die Summe neu einsetzen.
const FROZEN_SHA256 = '91fe502dace7afdabffd627c00ed26d322c5d14cd5008d52f73a78dea83e492d';

test('Grundwerte unveraendert gegenueber der Box-Fassung vom 10.12.2026, Box-Weg = Seiten-Weg', () => {
  const cases = [];
  for (let r = 1; r <= 600; r++) cases.push([chall(), r]);
  cases.push([chall(), undefined], [chall(), 0]);
  for (const lp of [0, 50, 100]) {
    cases.push([{ tier: 'DIAMOND', rank: 'II', leaguePoints: lp }], [{ tier: 'DIAMOND', rank: 'I', leaguePoints: lp }]);
  }
  for (const lp of [0, 100, 200, 400, 900]) {
    cases.push([{ tier: 'MASTER', rank: 'I', leaguePoints: lp }], [{ tier: 'GRANDMASTER', rank: 'I', leaguePoints: lp }]);
  }
  cases.push([{ tier: 'DIAMOND', rank: 'III', leaguePoints: 50 }], [null]);
  assert.equal(cases.length, 620);
  const sum = createHash('sha256').update(JSON.stringify(cases.map(([ranked, rank]) => tsBase(ranked, rank)))).digest('hex');
  assert.equal(sum, FROZEN_SHA256);
  // Die Box holt die Funktion ueber die Weiterleitung — es muss dieselbe sein.
  assert.equal(mjsBase, tsBase);
});

test('Grandmaster bleibt unveraendert (Obergrenze 12.000)', () => {
  assert.equal(tsBase({ tier: 'GRANDMASTER', rank: 'I', leaguePoints: 400 }).baseValue, 12000);
  assert.equal(tsBase({ tier: 'GRANDMASTER', rank: 'I', leaguePoints: 0 }).baseValue, 4000);
});

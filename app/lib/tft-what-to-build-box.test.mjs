// Ableitungen einer What-to-build-Box (tft-what-to-build-box.ts): Plan der
// Abfragen, Zeilen-Anzeige, Synergie-Auswahl und Urteil — dieselben Funktionen
// nutzen die Seite (WhatToBuildView, BuildBoxCard) und die Companion-Huelle build.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  boxCapped, boxPlan, boxRowView, boxRowsOf, boxTraitChoices, boxVerdict, compareKindsDiffer,
} from './tft-what-to-build-box.ts';
import { DEFAULT_SCOPE, EXPLORER_ROW_CAP, emptyBox, itemListRules, normalizeBox } from './tft-what-to-build.ts';
import { buildExplorerOptions } from '../components/tft/explorer/explorer-options.ts';
import { itemBucketOf } from './tft-item-bucket.ts';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const assets = read('../../public/tft-assets-18.json');
const rules = itemListRules(read('../../public/tft-item-texts-18.json'));
const options = buildExplorerOptions(assets);
const kindOf = (id) => itemBucketOf(id, assets);

const G = 'DA_GuinsoosRageblade', K = 'DA_KrakensFury', IE = 'DA_InfinityEdge', DB = 'DA_Deathblade', D = 'DA_Draven18';
const row = (key, games, avg, half = 0.1) => ({ key, sub: null, sub2: null, games, matches: games, avg, top4: 0.5, top1: 0.1, half, dOut: null, dOutHalf: null, dBase: null, dBaseHalf: null });
const summary = (games, avg, half = 0.05) => ({ games, matches: games, avg, top4: 0.5, top1: 0.1, half, hist: [] });
const response = (rows, games) => ({ meta: null, query: { patches: ['18.7'] }, summary: summary(games, 4), base: summary(games, 4), headDelta: null, rows, refGames: null });

// ─── Plan ─────────────────────────────────────────────────────────────────

test('Plan: Standard-Stern wartet auf die Stern-Abfrage, dann Items mit dem Stern', () => {
  const b = emptyBox(D);
  const open = boxPlan(b, DEFAULT_SCOPE, options, true, () => undefined);
  assert.equal(open.known, false);
  assert.equal(open.items, null);
  assert.ok(open.starsQ);
  const stars = response([{ ...row(D, 900, 4), sub: 1 }, { ...row(D, 300, 4), sub: 2 }], 1200);
  const done = boxPlan(b, DEFAULT_SCOPE, options, true, () => ({ data: stars }));
  assert.equal(done.known, true);
  assert.equal(done.star, 2);
  assert.deepEqual(done.items.units[0], { id: D, s: 2, sx: 2, n: 3, nx: 3 });
  assert.equal(done.split, null);
});

test('Plan: Fehler der Stern-Abfrage = alle Sterne; ohne Auswahllisten keine Items', () => {
  const b = emptyBox(D);
  const err = boxPlan(b, DEFAULT_SCOPE, options, true, () => ({ error: 'busy' }));
  assert.equal(err.known, true);
  assert.equal(err.star, null);
  assert.deepEqual(err.items.units[0], { id: D, n: 3, nx: 3 });
  assert.equal(boxPlan(b, DEFAULT_SCOPE, options, false, () => ({ error: 'busy' })).items, null);
});

test('Plan: fester Stern ohne Stern-Abfrage, Vergleich einzelner Items mit zwei Seiten', () => {
  const b = normalizeBox({ ...emptyBox(D), star: 3, fixed: [G], combo: 2, compare: [IE, DB] });
  const p = boxPlan(b, DEFAULT_SCOPE, options, true, () => undefined);
  assert.equal(p.starsQ, null);
  assert.equal(p.star, 3);
  assert.ok(p.split);
  assert.deepEqual(p.split[0].units[0].nit, [DB]);
  const trio = normalizeBox({ ...emptyBox(D), star: 'all', combo: 3, compare: [`${DB}|${G}|${K}`, `${G}|${IE}|${K}`] });
  assert.equal(boxPlan(trio, DEFAULT_SCOPE, options, true, () => undefined).split, null);
});

test('Plan: Synergie mit Stufen filtert auf Stufe 2', () => {
  const trait = options.traits.find(t => t.mins.length >= 2);
  const p = boxPlan({ ...emptyBox(D), star: 'all', trait: trait.id }, DEFAULT_SCOPE, options, true, () => undefined);
  assert.deepEqual(p.items.traits, [{ id: trait.id, l: 2 }]);
});

// ─── Zeilen und Anzeige ───────────────────────────────────────────────────

test('Zeilen-Anzeige: blass, 2×, Spanne ab 30 Spielen, festsetzen, vergleichen', () => {
  const b = normalizeBox({ ...emptyBox(D), fixed: [K], combo: 2 });
  const rows = boxRowsOf(response([row(`${K}|${K}`, 400, 3.2, 0.12), row(`${IE}|${K}`, 20, 3.0)], 5000), b, options, kindOf, rules);
  const kk = rows.find(r => r.restKey === K);
  const ie = rows.find(r => r.restKey === IE);
  assert.deepEqual(boxRowView(b, kk), { faint: false, copies: 2, showRange: true, fixable: true, comparable: true });
  assert.equal(boxRowView(b, ie).faint, true);
  assert.equal(boxRowView(b, ie).showRange, false);
  const duo = normalizeBox({ ...emptyBox(D), combo: 2 });
  const r2 = boxRowsOf(response([row(`${DB}|${IE}`, 400, 3.2)], 5000), duo, options, kindOf, rules)[0];
  assert.equal(boxRowView(duo, r2).comparable, false);
  assert.equal(boxRowView(duo, r2).fixable, true);
});

test('Volle Antwort = capped', () => {
  assert.equal(boxCapped(response(Array.from({ length: EXPLORER_ROW_CAP }, () => row(IE, 1, 4)), 1)), true);
  assert.equal(boxCapped(response([row(IE, 1, 4)], 1)), false);
  assert.equal(boxCapped(null), false);
});

test('Synergie-Auswahl: eigene Synergien zuerst, Stufe 2 mit nur einer Unit fehlt', () => {
  // Draven hat nur seine Einzel-Synergie (eine Stufe) — die steht nie in der Auswahl.
  assert.equal(boxTraitChoices(options, options.unitById.get(D).traits).some(x => options.unitById.get(D).traits.includes(x.name)), false);
  const unit = options.units.find(u => u.traits.length >= 2 && u.cost <= 3);
  const list = boxTraitChoices(options, unit.traits);
  const own = list.filter(x => unit.traits.includes(x.name));
  assert.ok(own.length > 0, unit.id);
  assert.deepEqual(list.slice(0, own.length), own);
  assert.ok(list.every(x => x.mins.length < 2 || x.mins[1] > 1));
});

// ─── Urteil ───────────────────────────────────────────────────────────────

test('Urteil: Trios aus den Zeilen, fehlende Zeile = zu wenig, verschiedene Sorten = keins', () => {
  const b = normalizeBox({ ...emptyBox(D), combo: 3, compare: [`${DB}|${G}|${K}`, `${G}|${IE}|${K}`] });
  const items = response([row(`${DB}|${G}|${K}`, 6200, 3.67, 0.03), row(`${G}|${IE}|${K}`, 5000, 3.9, 0.03)], 25000);
  const rows = boxRowsOf(items, b, options, kindOf, rules);
  assert.deepEqual(boxVerdict(b, rows, items, null), { state: 'better', winner: 0, diff: 0.23 });
  const missing = response([row(`${DB}|${G}|${K}`, 6200, 3.67)], 25000);
  assert.deepEqual(boxVerdict(b, boxRowsOf(missing, b, options, kindOf, rules), missing, null), { state: 'few' });
  const artifact = options.items.find(i => i.bucket === 'artifact').id;
  const mixed = normalizeBox({ ...emptyBox(D), fixed: [G], combo: 2, compare: [IE, artifact] });
  const mixedItems = response([row(`${G}|${IE}`, 900, 3.5), row(`${artifact}|${G}`, 900, 3.0)], 25000);
  const mixedRows = boxRowsOf(mixedItems, mixed, options, kindOf, rules);
  assert.equal(compareKindsDiffer(mixed, mixedRows), true);
  assert.equal(boxVerdict(mixed, mixedRows, mixedItems, [{ data: response([], 900) }, { data: response([], 900) }]), null);
});

test('Urteil: einzelne Items aus den zwei Seiten-Abfragen', () => {
  const b = normalizeBox({ ...emptyBox(D), fixed: [G], combo: 2, compare: [IE, DB] });
  const items = response([row(`${G}|${IE}`, 900, 3.5), row(`${DB}|${G}`, 900, 3.0)], 25000);
  const rows = boxRowsOf(items, b, options, kindOf, rules);
  const side = (avg, games = 800) => ({ data: { ...response([], games), summary: summary(games, avg) } });
  assert.deepEqual(boxVerdict(b, rows, items, [side(3.8), side(3.4)]), { state: 'better', winner: 1, diff: 0.4 });
  assert.deepEqual(boxVerdict(b, rows, items, [side(3.4), { data: { ...response([], 0), summary: summary(0, null) } }]), { state: 'few' });
  assert.equal(boxVerdict(b, rows, items, [side(3.4), null]), null);
  assert.equal(boxVerdict({ ...b, compare: [IE] }, rows, items, null), null);
});

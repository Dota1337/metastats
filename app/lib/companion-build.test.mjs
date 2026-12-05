// Huelle build fuer die Overwolf-App (companion-build.ts): Box aus der Adresse,
// Antwort einer Box, Auswahl und Suchsatz — gegen das echte Set-18-Bundle und
// gegen dieselben Funktionen, mit denen die Seite rechnet.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COMPANION_QUESTION_MAX, companionBuildBox, companionBuildChoices, companionBuildContext, companionBuildOptions, companionBuildQuery,
  companionBuildQuestion, companionBuildScope,
} from './companion-build.ts';
import { boxPlan, boxRowView, boxRowsOf, boxTraitChoices } from './tft-what-to-build-box.ts';
import {
  MAX_BOXES, MAX_FIXED, boxFromQuestion, buildQuestionDict, emptyBox, itemListRules, normalizeBox, parseBuildQuestion,
} from './tft-what-to-build.ts';
import { browseUnits } from '../components/tft/explorer/explorer-search.ts';
import { itemBucketOf } from './tft-item-bucket.ts';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const assets = read('../../public/tft-assets-18.json');
const rules = itemListRules(read('../../public/tft-item-texts-18.json'));
const { options, kindOf } = companionBuildContext(assets, 'de');

const G = 'DA_GuinsoosRageblade', K = 'DA_KrakensFury', IE = 'DA_InfinityEdge', DB = 'DA_Deathblade', D = 'DA_Draven18';
const row = (key, games, avg, half = 0.1, top4 = 0.5, top1 = 0.1) => ({ key, sub: null, sub2: null, games, matches: games, avg, top4, top1, half, dOut: null, dOutHalf: null, dBase: null, dBaseHalf: null });
const summary = (games, avg, half = 0.05) => ({ games, matches: games, avg, top4: 0.5, top1: 0.1, half, hist: [] });
const response = (rows, games) => ({ meta: null, query: { patches: ['18.7'] }, summary: summary(games, 4), base: summary(games, 4), headDelta: null, rows, refGames: null });
const sp = (o) => new URLSearchParams(o);

// ─── Adresse ──────────────────────────────────────────────────────────────

test('Box aus der Adresse: Regeln wie die Seite (sortiert, ohne Handschuhe, compare passend)', () => {
  const q = companionBuildQuery(sp({
    unit: D, combo: '1', fixed: `${K},DA_ThiefsGloves,${G}`, compare: `${IE},${DB},bad id`, star: '2', trait: 'DA_Bounty18', kind: 'emblem',
    region: 'euw1', bucket: 'master_plus', lang: 'ko',
  }));
  assert.deepEqual(q.box, normalizeBox({ unit: D, combo: 1, fixed: [K, 'DA_ThiefsGloves', G], compare: [IE, DB], star: 2, trait: 'DA_Bounty18', kind: 'emblem' }));
  assert.deepEqual(q.box.fixed, [G, K]);
  assert.equal(q.box.combo, 3);
  assert.deepEqual(q.box.compare, [IE, DB]); // combo 3 mit 2 festen: ein freier Platz, Einzel-Items passen
  // Trio-Schluessel passen nicht zu einem freien Platz und fallen weg.
  assert.deepEqual(companionBuildQuery(sp({ unit: D, compare: `${DB}|${G}|${K}` })).box.compare, []);
  assert.equal(q.region, 'euw1');
  assert.equal(q.bucket, 'master_plus');
  assert.equal(q.lang, 'ko');
});

test('Box aus der Adresse: Standardwerte, Trio-Vergleich, ungueltige Unit', () => {
  const q = companionBuildQuery(sp({ unit: D, combo: '3', compare: `${DB}|${G}|${K},${G}|${IE}|${K}`, star: 'x', kind: 'nope', trait: 'a b' }));
  assert.equal(q.box.star, 'auto');
  assert.equal(q.box.kind, 'standard');
  assert.equal(q.box.trait, null);
  assert.deepEqual(q.box.compare, [`${DB}|${G}|${K}`, `${G}|${IE}|${K}`]);
  assert.equal(q.region, 'all');
  assert.equal(q.bucket, 'all');
  assert.equal(q.lang, 'en');
  assert.equal(companionBuildQuery(sp({ unit: 'x y' })).box, null);
  assert.equal(companionBuildQuery(sp({})).box, null);
  // Region, die der Explorer nicht annimmt: alle Regionen statt eines Fehlers.
  assert.equal(companionBuildQuery(sp({ unit: D, region: 'europe_west' })).region, 'all');
  assert.equal(companionBuildQuery(sp({ unit: D, star: 'all' })).box.star, 'all');
});

test('Filter: Rang wie die Unit-Huelle, immer neuester Patch', () => {
  assert.deepEqual(companionBuildScope({ region: 'all', bucket: 'all' }), { region: 'all', ranks: [], patches: ['latest'] });
  assert.deepEqual(companionBuildScope({ region: 'kr', bucket: 'master_plus' }).ranks, ['CHALLENGER', 'GRANDMASTER', 'MASTER']);
  assert.deepEqual(companionBuildScope({ region: 'kr', bucket: 'platinum_plus' }).ranks.length, 5);
});

// ─── Antwort einer Box ────────────────────────────────────────────────────

test('Antwort: Zeilen in der Reihenfolge der Seite, gerundet wie angezeigt, Merkmale je Zeile', () => {
  const box = normalizeBox({ ...emptyBox(D), fixed: [G], combo: 2, star: 2 });
  const q = { box, region: 'all', bucket: 'all', lang: 'de' };
  const items = response([
    row(`${G}|${IE}`, 900, 3.4567, 0.1234, 0.6249, 0.125),
    row(`${DB}|${G}`, 1200, 3.4512, 0.0912, 0.6251, 0.1349),
    row(`${G}|${G}`, 40, 2.9, 0.4),
    row(`${G}|${K}`, 12, 3.1, 0.6),
  ], 25000);
  const plan = boxPlan(box, companionBuildScope(q), options, true, () => undefined);
  const rows = boxRowsOf(items, box, options, kindOf, rules);
  const out = companionBuildBox({ box, q, options, plan, items, rows, split: null });
  assert.equal(out.v, 1);
  assert.deepEqual(out.box, { unit: D, combo: 2, fixed: [G], compare: [], star: 2, trait: null, kind: 'standard' });
  assert.equal(out.star, 2);
  assert.equal(out.starAuto, false);
  assert.equal(out.minCombo, 2);
  assert.equal(out.games, 25000);
  assert.equal(out.patch, '18.7');
  assert.equal(out.capped, false);
  assert.deepEqual(out.rows.map(r => r.key), rows.map(r => r.restKey));
  // Ungerundet sortiert: 3,4512 vor 3,4567, beide zeigen 3,46 bzw. 3,45.
  assert.deepEqual(out.rows.slice(0, 2).map(r => [r.key, r.avg, r.half, r.top4, r.top1]), [
    [DB, 3.45, 0.09, 0.63, 0.13],
    [IE, 3.46, 0.12, 0.62, 0.13],
  ]);
  const gg = out.rows.find(r => r.key === G);
  assert.equal(gg.copies, 2);
  assert.equal(gg.faint, true); // 40 < 1 % von 25000
  const thin = out.rows.find(r => r.key === K);
  assert.equal(thin.half, null); // unter 30 Spielen keine Spanne
  for (const r of out.rows) {
    const src = rows.find(x => x.restKey === r.key);
    const view = boxRowView(box, src);
    assert.equal(!!r.canFix, view.fixable);
    assert.equal(!!r.canCompare, view.comparable);
    assert.equal(!!r.noData, src.noData);
  }
  assert.ok(out.rows.some(r => r.noData && r.games === 0 && r.avg === null), 'Items ohne Zeile bleiben waehlbar');
  assert.deepEqual(out.traits.map(x => x.id), boxTraitChoices(options, options.unitById.get(D).traits).map(x => x.id));
  assert.ok(out.traits.every(x => x.count == null || x.count > 1));
  assert.equal(out.verdict, null);
});

test('Antwort: Urteil als Daten (win/tie/few), Gewinner = Index in box.compare', () => {
  const box = normalizeBox({ ...emptyBox(D), fixed: [G], combo: 2, star: 'all', compare: [IE, DB] });
  const q = { box, region: 'all', bucket: 'all', lang: 'de' };
  const items = response([row(`${G}|${IE}`, 900, 3.5), row(`${DB}|${G}`, 900, 3.0)], 25000);
  const plan = boxPlan(box, companionBuildScope(q), options, true, () => undefined);
  const rows = boxRowsOf(items, box, options, kindOf, rules);
  const side = (avg, games = 800) => ({ data: { ...response([], games), summary: summary(games, avg) } });
  const win = companionBuildBox({ box, q, options, plan, items, rows, split: [side(3.8), side(3.4)] });
  assert.deepEqual(win.verdict, { state: 'win', winner: 1, diff: 0.4 });
  const tie = companionBuildBox({ box, q, options, plan, items, rows, split: [side(3.5), side(3.45)] });
  assert.deepEqual(tie.verdict, { state: 'tie' });
  const few = companionBuildBox({ box, q, options, plan, items, rows, split: [side(3.5, 50), side(3.0)] });
  assert.deepEqual(few.verdict, { state: 'few' });
  assert.equal(win.starAuto, false);
  assert.equal(win.star, null);
});

// ─── Auswahl ──────────────────────────────────────────────────────────────

test('Auswahl: Plus-Feld wie die Seite (browseUnits), Items und Synergien des Explorers', () => {
  const o = companionBuildOptions(options, 18);
  assert.equal(o.maxBoxes, MAX_BOXES);
  assert.equal(o.maxFixed, MAX_FIXED);
  assert.deepEqual(o.unitRows, browseUnits(options.units, 'de').map(r => ({ cost: r[0].cost, units: r.map(u => u.id) })));
  assert.equal(o.units.length, options.units.length);
  assert.equal(o.items.length, options.items.length);
  assert.equal(o.traits.length, options.traits.length);
  assert.ok(o.units.every(u => u.img == null || /^https?:\/\//.test(u.img)), 'Bilder absolut');
  assert.ok(o.items.every(i => i.img == null || /^https?:\/\//.test(i.img)));
  assert.equal(o.items.find(i => i.id === IE).label, options.itemById.get(IE).label);
});

// ─── Suchsatz ─────────────────────────────────────────────────────────────

const dict = buildQuestionDict(options, { itemNames: id => assets.items[id]?.names, unitNames: id => assets.champions[id]?.names });

test('Suchsatz: Ergebnis wie die Seite, erste Box mit den Items', () => {
  const text = 'Draven: Guinsoo und Kraken, Infinity Edge oder Deathblade?';
  const out = companionBuildQuestion(text, 'de', {}, options, assets);
  const parsed = parseBuildQuestion(text, dict, 'de', {});
  assert.deepEqual({ units: out.units, fixed: out.fixed, compare: out.compare, ambiguous: out.ambiguous }, parsed);
  assert.equal(out.found, true);
  assert.equal(out.boxes.length, 1);
  assert.deepEqual(out.boxes[0], { ...boxFromQuestion(D, parsed, kindOf) });
  assert.equal(out.pending, null);
});

test('Suchsatz: ohne Unit eine Vorlage, mehrdeutig ohne Boxen, Wahl per choice', () => {
  const noUnit = companionBuildQuestion('Guinsoo und Kraken', 'de', {}, options, assets);
  assert.deepEqual(noUnit.boxes, []);
  const { unit: _u, ...tpl } = boxFromQuestion('', parseBuildQuestion('Guinsoo und Kraken', dict, 'de'), kindOf);
  assert.deepEqual(noUnit.pending, tpl);
  const amb = companionBuildQuestion('Draven gs', 'en', {}, options, assets);
  assert.equal(amb.ambiguous.length, 1);
  assert.deepEqual(amb.boxes, []);
  assert.equal(amb.pending, null);
  const pick = amb.ambiguous[0].ids[0];
  const chosen = companionBuildQuestion('Draven gs', 'en', companionBuildChoices(sp([['choice', `${amb.ambiguous[0].term}:${pick}`]])), options, assets);
  assert.deepEqual(chosen.fixed, [pick]);
  assert.equal(chosen.boxes.length, 1);
  const none = companionBuildQuestion('xyzzy', 'de', {}, options, assets);
  assert.equal(none.found, false);
  assert.equal(companionBuildQuestion('   ', 'de', {}, options, assets).found, false);
  assert.ok(COMPANION_QUESTION_MAX >= 100);
});

test('Wahl aus der Adresse: Begriff bis zum letzten Doppelpunkt, nur gueltige Kennungen', () => {
  const c = companionBuildChoices(sp([['choice', 'gs:DA_GiantSlayer'], ['choice', 'a:b:DA_X'], ['choice', 'nope'], ['choice', 'x:bad id']]));
  assert.deepEqual(c, { gs: 'DA_GiantSlayer', 'a:b': 'DA_X' });
});

test('Auswahl und Suchsatz brauchen keinen Explorer: kindOf wie die Seite', () => {
  assert.equal(kindOf(IE), itemBucketOf(IE, assets));
});

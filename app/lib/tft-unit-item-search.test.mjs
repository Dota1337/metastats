/**
 * Item-Suche der Unit-Seite (tft-unit-item-search.ts).
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXPLORER_ROW_LIMIT, buildHasAll, itemOptions, matchItems, pickSearchResponse, unitExtraBuilds, unitItemSearchQuery,
} from './tft-unit-item-search.ts';
import { unitBuildsDerive } from './tft-unit-builds-view.ts';
import { scoreBuilds, scoreBuildsLike } from './tft-unit-build-score.ts';
import { unitExplorerQueries } from './tft-unit-explorer-query.ts';
import { serializeExplorerQuery } from './tft-explorer-query.ts';
import { ROW_LIMIT } from '../../scripts/lib/explorer-query.mjs';

const row = (key, games, avg, half = 0.05) => ({ key, sub: null, sub2: null, games, matches: games, avg, top4: 0.5, top1: 0.12, half });
const resp = (rows, games = 10000, avg = 4.4, builtAt = 'x', patches = ['19.2']) => ({
  rows, meta: { builtAt }, query: { patches }, summary: { games, matches: games, avg, top4: 0.5, top1: 0.12, half: 0.01, hist: [] },
});
const q = (f = { star: 2, itemCount: 3 }) => unitExplorerQueries('DA_U', 'all', 'all', null, f).builds;

test('Deckel gleich dem Dienst', () => assert.equal(EXPLORER_ROW_LIMIT, ROW_LIMIT));

test('Suche: uebersetzt und englisch, ohne Akzente und Apostroph, Wortanfang zuerst', () => {
  const names = { D: ['Klinge des Todes', 'Deathblade'], G: ["Guinsoos Wutklinge", "Guinsoo's Rageblade"], E: ['Épée', 'Sword'] };
  const s = id => ({ row: row(id, id === 'G' ? 900 : 100, 4) });
  const o = itemOptions([s('D'), s('G'), s('E')], [s('D|X')], id => names[id]?.[0], id => names[id]?.[1]);
  assert.deepEqual(o.map(x => x.id), ['G', 'D', 'E']); // meistgespielt zuerst, ohne Namen raus
  const ids = t => matchItems(o, t)?.map(x => x.id) ?? null;
  assert.deepEqual(ids('deathblade'), ['D']);
  assert.deepEqual(ids('guinsoos rage'), ['G']);
  assert.deepEqual(ids('epee'), ['E']);
  assert.deepEqual(ids('klinge'), ['D', 'G']);
  assert.deepEqual(ids('qqq'), []);
  assert.deepEqual(ids("'"), []);
  assert.equal(ids('  '), null);
});

test('Abfrage: Items als eigener Kasten, Unit-Filter unveraendert, Reihenfolge egal', () => {
  const a = unitItemSearchQuery(q(), 'DA_U', ['B', 'A']);
  assert.deepEqual(a.units, q().units);
  assert.deepEqual(a.groups, [{ m: 'any', units: [{ id: 'DA_U', it: ['A', 'B'] }], items: [], traits: [] }]);
  assert.equal(serializeExplorerQuery(a, { forApi: true }), serializeExplorerQuery(unitItemSearchQuery(q(), 'DA_U', ['A', 'B']), { forApi: true }));
  assert.notEqual(serializeExplorerQuery(a, { forApi: true }), serializeExplorerQuery(q(), { forApi: true }));
});

test('Antwort wiederverwenden: gleiche Auswahl, Teilmenge nur unter dem Deckel', () => {
  const small = { base: 'k', picks: ['A'], resp: resp([row('A|B|C', 5, 4)]) };
  const full = { base: 'k', picks: ['A'], resp: resp(Array.from({ length: EXPLORER_ROW_LIMIT }, (_, i) => row(`A|${i}`, 9, 4))) };
  assert.deepEqual(pickSearchResponse([small], 'k', ['A', 'B']), { best: small.resp, complete: true });
  assert.deepEqual(pickSearchResponse([full], 'k', ['A', 'B']), { best: full.resp, complete: false });
  assert.equal(pickSearchResponse([full], 'k', ['A']).complete, true);
  assert.deepEqual(pickSearchResponse([small], 'andere', ['A']), { best: null, complete: false });
  assert.deepEqual(pickSearchResponse([small], 'k', ['B']), { best: null, complete: false });
});

test('Zusatzzeilen: nur neue, nur mit allen Items, Massstab der Grundliste, Grundliste unveraendert', () => {
  const builds = resp([row('A|B|C', 3000, 3.4), row('A|B|D', 2000, 3.5), row('B|C|D', 1500, 3.6), row('C|D|E', 900, 4.3)]);
  const src = { basic: null, items: resp([row('A', 6000, 4)]), builds, itemCount: 3 };
  const base = unitBuildsDerive(src, { items: {} }).scoredBuilds;
  const before = JSON.stringify(base);
  const extra = resp([
    row('A|B|C', 2990, 3.5), row('A|X|Y', 40, 4.2), row('A|X|Z', 35, 4.5), row('X|Y|Z', 99, 3), row('ThiefsGloves', 80, 3),
    row('A|X', 60, 3), row('A|X|DA_EmblemAugment', 70, 3),
  ], 500, 3.1);
  const got = unitExtraBuilds(src, base, extra, ['A', 'X']);
  assert.deepEqual(got.map(s => s.row.key).sort(), ['A|X|Y', 'A|X|Z']);
  assert.equal(JSON.stringify(base), before);
  // Anteil gegen die Grundmenge, nicht gegen die 500 Bretter der Nachlade-Antwort.
  assert.equal(got.find(s => s.row.key === 'A|X|Y').share, 40 / 10000);
  // Allein bewertet wuerde eine kurze Liste gestreckt und bekaeme S.
  const two = [row('A|X|Y', 400, 4.6), row('A|X|Z', 400, 4.65), row('A|X|Q', 400, 4.7)];
  const ref = { games: 10000, avg: 4.4 };
  assert.ok(scoreBuilds(two, ref, 6000).some(s => s.tier === 'S'));
  assert.ok(!scoreBuildsLike(two, base, ref, 6000).some(s => s.tier === 'S'));
  // Dieselben Zeilen im eigenen Massstab = genau die Grundbewertung.
  assert.deepEqual(scoreBuildsLike(builds.rows, base, ref, 6000), base);
});

test('Zusatzzeilen: anderer Datenstand, anderer Patch oder keine Auswahl = nichts', () => {
  const src = { items: resp([row('A', 9, 4)]), builds: resp([row('A|B|C', 900, 4)]), itemCount: 3 };
  const rows = [row('A|X|Y', 40, 4)];
  assert.deepEqual(unitExtraBuilds(src, [], resp(rows, 1, 4, 'neu'), ['A']), []);
  assert.deepEqual(unitExtraBuilds(src, [], resp(rows, 1, 4, 'x', ['19.3']), ['A']), []);
  assert.deepEqual(unitExtraBuilds(src, [], resp(rows), []), []);
  assert.deepEqual(unitExtraBuilds(src, [], null, ['A']), []);
  assert.equal(unitExtraBuilds(src, [], resp(rows), ['A']).length, 1);
});

test('buildHasAll', () => {
  assert.ok(buildHasAll('A|B|C', ['C', 'A']));
  assert.ok(buildHasAll('A|B|C', []));
  assert.ok(!buildHasAll('A|B|C', ['A', 'X']));
});

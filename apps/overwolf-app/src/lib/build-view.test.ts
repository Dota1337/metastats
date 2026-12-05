import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CompanionBuildBox, CompanionBuildBoxState, CompanionBuildRow } from '../../../../app/lib/companion-types.ts';
import {
  BUILD_BUCKETS, applyQuestionBoxes, boxCombo, buildBucketOf, boxCompare, boxEntryFits, boxFixRow, boxFromPick, boxKind, boxStar, boxTrait, boxUnfix, buildAskSig,
  buildBoxPath, buildOptionsPath, buildQuestionPath, emptyBuildBox, minComboOf, normalizeBoxes, pctRound, questionHasAny, rowGamesText,
  verdictText,
} from './build-view.ts';

const S = { bucket: 'emerald_plus', region: 'euw1', lang: 'de' };
const box = (unit: string, p: Partial<CompanionBuildBoxState> = {}): CompanionBuildBoxState => ({ ...emptyBuildBox(unit), ...p });

test('Adressen: Box mit lang, Vergleich mit | kodiert, Suchsatz mit Wahl', () => {
  assert.equal(buildBoxPath(box('DA_Jinx19'), S),
    '/api/companion/v1/build?unit=DA_Jinx19&combo=1&fixed=&compare=&star=auto&trait=&kind=standard&region=euw1&bucket=emerald_plus&lang=de');
  const p = buildBoxPath(box('U', { combo: 3, fixed: ['A'], compare: ['B|C', 'D|E'], star: 2, trait: 'T', kind: 'artifact' }), S);
  assert.match(p, /combo=3&fixed=A&compare=B%7CC%2CD%7CE&star=2&trait=T&kind=artifact/);
  assert.equal(buildOptionsPath('ko'), '/api/companion/v1/build?part=options&lang=ko');
  assert.equal(buildQuestionPath({ text: ' jinx  bt ', choices: { z: '1', a: '2' } }, 'de'),
    '/api/companion/v1/build?part=question&text=jinx%20%20bt&lang=de&choice=a%3A2&choice=z%3A1');
  assert.equal(buildAskSig({ text: 'x ', choices: { b: '1', a: '2' } }, 'en'), buildAskSig({ text: 'x', choices: { a: '2', b: '1' } }, 'en'));
});

test('Bedienregeln: festsetzen, loesen, Itemzahl, Reiter leeren den Vergleich; Stern und Synergie nicht', () => {
  const b = box('U', { fixed: ['A'], combo: 2, compare: ['X', 'Y'] });
  assert.deepEqual(boxFixRow(b, { items: ['B'] }), { ...b, fixed: ['A', 'B'], combo: 1, compare: [] });
  assert.deepEqual(boxUnfix(box('U', { fixed: ['A', 'B'], combo: 3, compare: ['X'] }), 'A'), box('U', { fixed: ['B'], combo: 2, compare: [] }));
  assert.deepEqual(boxCombo(b, 3).compare, []);
  assert.deepEqual(boxKind(b, 'emblem').compare, []);
  assert.deepEqual(boxStar(b, 2).compare, ['X', 'Y']);
  assert.deepEqual(boxTrait(b, 'T').compare, ['X', 'Y']);
  assert.equal(minComboOf(0), 1);
  assert.equal(minComboOf(5), 3);
});

test('Vergleich: anhaengen, die letzten zwei bleiben, zweiter Klick entfernt', () => {
  let b = box('U');
  b = boxCompare(b, 'A'); b = boxCompare(b, 'B'); b = boxCompare(b, 'C');
  assert.deepEqual(b.compare, ['B', 'C']);
  assert.deepEqual(boxCompare(b, 'B').compare, ['C']);
});

test('Suchleiste einsetzen wie die Seite: gleiche Unit ersetzt (nur erste), sonst anhaengen, voll = letzte ersetzt', () => {
  const cur = [box('A'), box('B', { fixed: ['X'] })];
  const q1 = box('B', { fixed: ['Y'] });
  assert.deepEqual(applyQuestionBoxes(cur, [q1], 6).map(b => b.fixed), [[], ['Y']]);
  // Zweite Unit ersetzt eine vorhandene nicht.
  assert.deepEqual(applyQuestionBoxes(cur, [box('C'), box('B')], 6).map(b => b.unit), ['A', 'B', 'C']);
  assert.deepEqual(applyQuestionBoxes(cur, [box('C'), box('B')], 6)[1].fixed, ['X']);
  // Voll: die erste ersetzt die letzte, weitere fallen weg.
  assert.deepEqual(applyQuestionBoxes(cur, [box('C'), box('D')], 2).map(b => b.unit), ['A', 'C']);
});

test('Plus-Feld mit Vorlage, Speicher-Unsinn faellt weg', () => {
  assert.deepEqual(boxFromPick('U', { combo: 2, fixed: ['A'], compare: [], star: 'auto', trait: null, kind: 'standard' }), box('U', { combo: 2, fixed: ['A'] }));
  assert.deepEqual(boxFromPick('U', null), emptyBuildBox('U'));
  const n = normalizeBoxes([{ unit: 'UA', combo: 9, star: 7, kind: 'x', fixed: ['IB', 3, 'IC', 'ID'] }, { unit: 'UA' }, { unit: '../x' }, { unit: 'U' }, null, { unit: 'UB', compare: ['I1', 'I2', 'I3'] }]);
  assert.deepEqual(n, [box('UA', { fixed: ['IB', 'IC'] }), box('UB', { compare: ['I2', 'I3'] })]);
  assert.deepEqual(normalizeBoxes('x'), []);
  assert.equal(normalizeBoxes(Array.from({ length: 9 }, (_, i) => ({ unit: `U${i}` })), 6).length, 6);
  assert.equal(questionHasAny(null), false);
  assert.equal(questionHasAny({ v: 1, units: [], fixed: [], compare: [], ambiguous: [{ term: 'x', ids: ['a', 'b'] }], found: true, boxes: [], pending: null }), true);
});

test('Antwort passt zur gefragten oder zur bereinigten Box', () => {
  const e = { sig: 'clean', asked: 'raw', fetchedAt: 0, data: {} as CompanionBuildBox };
  assert.equal(boxEntryFits(e, 'raw'), true);
  assert.equal(boxEntryFits(e, 'clean'), true);
  assert.equal(boxEntryFits(e, 'other'), false);
  assert.equal(boxEntryFits(null, 'raw'), false);
});

test('Urteil: Stern davor, Sieger aus box.compare, Namen mit +', () => {
  const label = (id: string) => ({ G: 'Guinsoo', I: 'IE', B: 'BT' }[id] ?? id);
  const words = { few: 'few', tie: 'tie', better: (a: string, b: string, d: string) => `${a} > ${b} · ${d}` };
  const d = (verdict: CompanionBuildBox['verdict'], star: number | null = 2) => ({ verdict, star, box: box('U', { combo: 2, compare: ['G', 'I|B'] }) });
  assert.equal(verdictText(d({ state: 'win', winner: 1, diff: 0.234 }), label, words), '★★ · IE + BT > Guinsoo · 0.23');
  assert.equal(verdictText(d({ state: 'few' }, null), label, words), 'few');
  assert.equal(verdictText(d({ state: 'tie' }), label, words), '★★ · tie');
  assert.equal(verdictText(d(null), label, words), null);
});

test('Zeilen: Spiele <5 bzw. — bei voller Antwort, ganze Prozent', () => {
  const r = { key: 'A', items: ['A'], kind: 'standard', games: 1234, avg: 4.1, half: null, top4: 0.5, top1: 0.126 } as CompanionBuildRow;
  const num = (n: number) => n.toLocaleString('de-DE');
  assert.equal(rowGamesText(r, false, num), '1.234');
  assert.equal(rowGamesText({ ...r, noData: true }, false, num), '<5');
  assert.equal(rowGamesText({ ...r, noData: true }, true, num), '—');
  assert.equal(pctRound(0.126), '13%');
  assert.equal(pctRound(null), '—');
});

test('What to build: Raenge wie die Website, tieferer gemeinsamer Rang → Alle Raenge', () => {
  assert.deepEqual([...BUILD_BUCKETS], ['all', 'challenger', 'grandmaster_plus', 'master_plus', 'diamond_plus', 'emerald_plus']);
  assert.equal(buildBucketOf('master_plus'), 'master_plus');
  assert.equal(buildBucketOf('gold'), 'all');
  assert.equal(buildBucketOf('platinum_plus'), 'all');
});

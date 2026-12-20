import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLowEntries, lowPhase, lowRunIsEnd, nextSetStart } from './tft-low-ranks.mjs';

const patchStarts = [
  { set: 19, patch: '19.1', from_day: '2026-12-01' }, { set: 19, patch: '19.2', from_day: '2026-12-15' },
  { set: 20, patch: '20.1', from_day: '2027-03-24' },
];
const phase = (today, lowRun = null, set = 19, ps = patchStarts) => lowPhase({ set, lowRun, patchStarts: ps, today }).phase;

test('Termin des naechsten Sets', () => {
  assert.equal(nextSetStart(patchStarts, 18), '2026-12-01');
  assert.equal(nextSetStart(patchStarts, 19), '2027-03-24');
  assert.equal(nextSetStart(patchStarts, 20), null);
  assert.equal(nextSetStart(undefined, 19), null);
});

test('A zwei Tage vorher, B am Starttag, beides nur einmal', () => {
  assert.equal(phase('2027-03-10'), null);
  assert.equal(phase('2027-03-21'), null);
  assert.equal(phase('2027-03-22'), 'A');
  assert.equal(phase('2027-03-23'), 'A', 'am Vortag nachholen');
  const a = { phase: 'A', start: '2027-03-24', complete: true };
  assert.equal(phase('2027-03-23', a), null);
  assert.equal(phase('2027-03-23', { ...a, complete: false }), 'A');
  assert.equal(phase('2027-03-24', a), 'B');
  const b = { phase: 'B', start: '2027-03-24', complete: true };
  assert.equal(phase('2027-03-25', b), null);
  assert.equal(phase('2027-03-25', { ...b, complete: false }), 'B', 'unvollstaendig → nachholen');
  assert.equal(phase('2027-03-27'), 'B');
  assert.equal(phase('2027-03-28'), null);
});

test('Termin verschoben: ein alter Lauf zaehlt nicht; ohne offenes Set oder Termin nichts', () => {
  const b = { phase: 'B', start: '2027-03-24', complete: true };
  const moved = patchStarts.map(p => (p.patch === '20.1' ? { ...p, from_day: '2027-03-31' } : p));
  assert.equal(phase('2027-03-31', b, 19, moved), 'B');
  assert.equal(phase('2027-03-24', null, null), null);
  assert.equal(phase('2027-03-24', null, 20), null);
  assert.equal(phase('2026-12-02', null, 18), null, 'Wechsel vor der Einfuehrung zaehlt nicht');
});

test('Endstand nur aus einem vollstaendigen B-Lauf kurz vor dem Reset', () => {
  const b = { phase: 'B', complete: true, at: '2027-03-24T06:10:00Z', done_at: '2027-03-24T07:30:00Z' };
  assert.equal(lowRunIsEnd(b, '2027-03-25T09:20:00Z'), true);
  assert.equal(lowRunIsEnd(b, '2027-03-29T09:20:00Z'), false);
  assert.equal(lowRunIsEnd(b, '2027-03-24T05:00:00Z'), false, 'Lauf nach dem Reset');
  assert.equal(lowRunIsEnd(b, '2027-03-24T07:00:00Z'), false, 'Reset mitten im Lauf');
  assert.equal(lowRunIsEnd(b, '2027-03-24T07:45:00Z'), false, 'Reset kurz nach dem Lauf: Sammler merkt ihn bis zu 15 Minuten spaeter');
  assert.equal(lowRunIsEnd({ ...b, phase: 'A' }, '2027-03-25T09:20:00Z'), false);
  assert.equal(lowRunIsEnd({ ...b, complete: false }, '2027-03-25T09:20:00Z'), false);
  assert.equal(lowRunIsEnd(null, '2027-03-25T09:20:00Z'), false);
});

const entry = (i) => ({ puuid: `p${i}`, rank: 'II', leaguePoints: 10, wins: 3, losses: 4 });
test('Abruf: blaettert bis leer, wiederholt Fehler, meldet Luecken, haelt auf Zuruf', async () => {
  const pages = new Map([['PLATINUM/I', [[entry(1), entry(2)], [entry(3)]]], ['GOLD/II', [[entry(4)]]]]);
  let fails = 0;
  const get = async (url) => {
    const [, tier, div, page] = /entries\/(\w+)\/(\w+)\?page=(\d+)/.exec(url);
    if (tier === 'GOLD' && fails++ < 1) throw new Error('504');
    if (tier === 'IRON' && div === 'IV') throw new Error('500');
    return pages.get(`${tier}/${div}`)?.[page - 1] ?? [];
  };
  const got = [];
  const r = await fetchLowEntries('me1', get, async (b) => { got.push(...b); }, { batch: 2, sleep: async () => {} });
  assert.deepEqual(got.map(e => e.puuid), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual([r.players, r.incomplete, r.stopped], [4, ['IRON_IV'], false]);
  assert.deepEqual([got[0].tier, got[0].games, got[3].tier], ['PLATINUM', 7, 'GOLD']);
  const s = await fetchLowEntries('me1', get, async () => false, { batch: 2, sleep: async () => {} });
  assert.deepEqual([s.stopped, s.players], [true, 2]);
  // Andere Stufen (Zaehlung Diamant–Smaragd): nur diese, ohne Luecken.
  const seen = new Set();
  const high = await fetchLowEntries('me1', async (url) => { seen.add(/entries\/(\w+)/.exec(url)[1]); return []; }, async () => {}, { tiers: ['DIAMOND', 'EMERALD'] });
  assert.deepEqual([[...seen], high.incomplete, high.calls], [['DIAMOND', 'EMERALD'], [], 8]);
});

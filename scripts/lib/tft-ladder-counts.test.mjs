/** Zaehlwerte der Rangliste: Schreiber, Zustandsprobe und Seiten-Ueberlappung. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countEntries, ladderCountsRow, saveLadderCounts } from './tft-ladder-counts.mjs';
import { fetchLowEntries } from './tft-low-ranks.mjs';
import { rankingLive } from './tft-set-state.mjs';

const ENV = { NEXT_PUBLIC_SUPABASE_URL: 'http://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' };
const at = new Date('2026-12-20T00:12:00Z');
const row = () => ladderCountsRow({
  region: 'euw1', set: 19, part: 'high', at,
  counter: countEntries('high', [
    { tier: 'DIAMOND', rank: 'II', lp: 40 }, { tier: 'EMERALD', rank: 'I', lp: 5 }, { tier: 'MASTER', lp: 90 },
  ]),
});

test('Zeile: nur Stufen des eigenen Teils, Zeitpunkt des Abrufs', () => {
  const r = row();
  assert.deepEqual([r.set_number, r.region, r.part, r.players, r.capped, r.counted_at], [19, 'euw1', 'high', 2, false, at.toISOString()]);
  assert.deepEqual(r.counts.EMERALD_I, { a: 1, n: 1, lp: [[5, 0]] });
  assert.equal(r.counts.MASTER, undefined);
});

test('Schreiben: wiederholt Fehler, wirft nach dem letzten Versuch, Schalter aus = nichts', async () => {
  let calls = 0;
  const flaky = async () => { calls++; return calls < 3 ? new Response('x', { status: 503 }) : new Response(null, { status: 201 }); };
  assert.equal(await saveLadderCounts([row()], { env: ENV, fetchImpl: flaky, sleep: async () => {} }), 1);
  assert.equal(calls, 3);
  await assert.rejects(saveLadderCounts([row()], { env: ENV, fetchImpl: async () => new Response('weg', { status: 500 }), sleep: async () => {} }), /HTTP 500/);
  const never = async () => { throw new Error('darf nicht laufen'); };
  assert.equal(await saveLadderCounts([row()], { env: { ...ENV, LADDER_COUNTS: '0' }, fetchImpl: never }), 0);
  assert.equal(await saveLadderCounts([], { env: ENV, fetchImpl: never }), 0);
  await assert.rejects(saveLadderCounts([row()], { env: {}, fetchImpl: never }), /Zugang/);
});

test('Rangliste laeuft: Zustand, dann Challenger-Liste', async () => {
  const db = (rows) => ({ query: async () => ({ rows }) });
  const open = { set_number: 19, region: 'kr', state: 'open', apex_count: 500 };
  const list = (n) => async () => ({ entries: Array.from({ length: n }, () => ({})) });
  const live = (rows, fetchJson) => rankingLive(db(rows), { region: 'kr', set: 19, fetchJson });
  assert.equal(await live([open], list(300)), true);
  assert.equal(await live([open], list(0)), false, 'Reset, den der 15-Minuten-Lauf noch nicht kennt');
  assert.equal(await live([{ ...open, state: 'reset_pending' }], list(300)), false);
  assert.equal(await live([{ ...open, apex_count: 3 }], list(0)), true, 'Set-Start: leer ist normal');
  assert.equal(await live([{ ...open, region: 'euw1' }], list(300)), false, 'kein Zustand fuer die Region');
});

test('Seiten ueberlappen: jeder Spieler zaehlt einmal, auch mit vier Divisionen gleichzeitig', async () => {
  // Wie Riot: Seiten zu 5 Spielern, die letzten 2 stehen auf der naechsten noch einmal.
  const people = Array.from({ length: 23 }, (_, i) => ({ puuid: `p${i}`, leaguePoints: i, wins: 1, losses: 0 }));
  const get = async (url) => {
    const [, tier, div, page] = /entries\/(\w+)\/(\w+)\?page=(\d+)/.exec(url);
    await new Promise(r => setTimeout(r, Math.random() * 3));
    return people.slice((page - 1) * 3, (page - 1) * 3 + 5).map(e => ({ ...e, puuid: `${tier}${div}${e.puuid}`, rank: div }));
  };
  for (const parallel of [1, 4]) {
    const seen = [];
    const r = await fetchLowEntries('me1', get, async (b) => { seen.push(...b); }, { batch: 7, parallel });
    assert.equal(seen.length, 20 * people.length);
    assert.equal(new Set(seen.map(e => e.puuid)).size, seen.length);
    assert.deepEqual([r.players, r.incomplete, r.stopped], [seen.length, [], false]);
  }
});

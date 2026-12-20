import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { lolMatchReader } from './lol-match-cache.ts';

const ME = 'P-ICH';
const game = (id, participants = [ME, 'P-2']) => ({ metadata: { matchId: id, participants }, info: { gameDuration: 1800 } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** Speicher wie unstable_cache: gespeichert wird nur, was die Funktion zurueckgibt. */
function fakeStore() {
  const map = new Map();
  const store = (make, key) => async () => {
    const k = key.join('|');
    if (!map.has(k)) map.set(k, await make());
    return map.get(k);
  };
  return { store, map };
}

test('zweiter Besuch kommt ohne Riot aus, auch fuer einen anderen Spieler desselben Spiels', async () => {
  const { store } = fakeStore();
  let calls = 0;
  const load = async () => { calls++; return json(game('EUW1_1')); };
  const first = await lolMatchReader(ME, store).get('EUW1_1', load);
  const again = await lolMatchReader(ME, store).get('EUW1_1', load);
  const mate = await lolMatchReader('P-2', store).get('EUW1_1', load);
  assert.deepEqual([first, again, mate], [game('EUW1_1'), game('EUW1_1'), game('EUW1_1')]);
  assert.equal(calls, 1);
});

test('Fehler werden nie gespeichert: 404 endgueltig, alles andere voruebergehend', async () => {
  const { store, map } = fakeStore();
  const get = (load) => lolMatchReader(ME, store).get('EUW1_1', load);
  assert.equal(await get(async () => json({}, 404)), undefined);
  for (const status of [401, 403, 429, 500, 503]) assert.equal(await get(async () => json({}, status)), null, String(status));
  await assert.rejects(get(async () => { throw new TypeError('fetch failed'); }), /fetch failed/);
  assert.equal(map.size, 0);
  assert.deepEqual(await get(async () => json(game('EUW1_1'))), game('EUW1_1'));
});

test('Ablage kennt den Spieler nicht (neue Kennungen): live laden', async () => {
  const { store, map } = fakeStore();
  map.set('lol-match-v1|EUW1_1', gzipSync(JSON.stringify(game('EUW1_1', ['ALT']))).toString('base64'));
  let calls = 0;
  const raw = await lolMatchReader(ME, store).get('EUW1_1', async () => { calls++; return json(game('EUW1_1')); });
  assert.deepEqual([raw, calls], [game('EUW1_1'), 1]);
});

test('Speicher klemmt: live laden, aber nie doppelt', async () => {
  let calls = 0;
  const load = async () => { calls++; return json(game('EUW1_1')); };
  const before = () => async () => { throw new Error('Speicher weg'); };
  assert.deepEqual(await lolMatchReader(ME, before).get('EUW1_1', load), game('EUW1_1'));
  assert.equal(calls, 1);
  const after = (make) => async () => { await make(); throw new Error('Schreiben gescheitert'); };
  assert.deepEqual(await lolMatchReader(ME, after).get('EUW1_1', load), game('EUW1_1'));
  assert.equal(calls, 2);
  const broken = () => async () => 'kein gzip';
  assert.deepEqual(await lolMatchReader(ME, broken).get('EUW1_1', load), game('EUW1_1'));
});

test('Notschalter LOL_MATCH_CACHE=0', async () => {
  const { store, map } = fakeStore();
  process.env.LOL_MATCH_CACHE = '0';
  try {
    assert.deepEqual(await lolMatchReader(ME, store).get('EUW1_1', async () => json(game('EUW1_1'))), game('EUW1_1'));
    assert.equal(map.size, 0);
  } finally { delete process.env.LOL_MATCH_CACHE; }
});

test('echter Speicher ausserhalb einer Next-Anfrage: unstable_cache wirft, das Spiel kommt trotzdem', async () => {
  assert.deepEqual(await lolMatchReader(ME).get('EUW1_1', async () => json(game('EUW1_1'))), game('EUW1_1'));
});

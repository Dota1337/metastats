import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLinkRefresh } from './riot-link-refresh.ts';

// Antworten je Weg; alles Ungenannte ist ein Netzfehler (status 0).
function riot(answers) {
  const calls = [];
  return {
    calls,
    get: async (url, key) => {
      const path = url.split('/riot/account/v1')[1];
      calls.push(`${key} ${path}`);
      return answers[path.split('/').slice(1, 3).join('/')] ?? { status: 0, body: null };
    },
  };
}
const NAME = { gameName: 'Neuer Name', tagLine: 'EUW' };

test('Name ueber die Kennung, LoL-Kennung ueber den frischen Namen mit dem LoL-Schluessel', async () => {
  const d = riot({
    'accounts/by-puuid': { status: 200, body: { ...NAME, puuid: 'T' } },
    'region/by-game': { status: 200, body: { region: 'EUW1' } },
    'accounts/by-riot-id': { status: 200, body: { ...NAME, puuid: 'L' } },
  });
  assert.deepEqual(await fetchLinkRefresh('T', d), { game_name: 'Neuer Name', tag_line: 'EUW', lol_region: 'euw1', lol_puuid: 'L' });
  assert.deepEqual(d.calls, ['tft /accounts/by-puuid/T', 'tft /region/by-game/lol/by-puuid/T', 'lol /accounts/by-riot-id/Neuer%20Name/EUW']);
});

test('Riot weg, Konto unbekannt oder Antwort ohne Namen: nichts schreiben', async () => {
  for (const a of [{ status: 0, body: null }, { status: 404, body: null }, { status: 429, body: null }, { status: 200, body: {} }]) {
    const d = riot({ 'accounts/by-puuid': a });
    assert.equal(await fetchLinkRefresh('T', d), null);
    assert.equal(d.calls.length, 1);
  }
});

test('Name gehoert inzwischen jemand anderem: LoL-Kennung nicht uebernehmen', async () => {
  const r = await fetchLinkRefresh('T', riot({
    'accounts/by-puuid': { status: 200, body: NAME },
    'accounts/by-riot-id': { status: 200, body: { gameName: 'Anderer', tagLine: 'EUW', puuid: 'X' } },
  }));
  assert.deepEqual(r, { game_name: 'Neuer Name', tag_line: 'EUW' });
});

test('kein LoL-Konto → Server leeren; Riot-Fehler dort → Server unveraendert lassen', async () => {
  const base = { 'accounts/by-puuid': { status: 200, body: NAME } };
  assert.equal((await fetchLinkRefresh('T', riot({ ...base, 'region/by-game': { status: 404, body: null } }))).lol_region, null);
  assert.ok(!('lol_region' in await fetchLinkRefresh('T', riot({ ...base, 'region/by-game': { status: 500, body: null } }))));
  assert.ok(!('lol_region' in await fetchLinkRefresh('T', riot({ ...base, 'region/by-game': { status: 200, body: { region: 'mars9' } } }))));
});

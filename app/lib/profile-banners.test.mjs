import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PROFILE_BANNERS, bannerIdFor, bannersFor, parseBannerUpdate } from './profile-banners.ts';

const ROOT = new URL('../../', import.meta.url);
const ids = PROFILE_BANNERS.map(b => b.id);

test('je Spiel 8 Banner, Kennungen eindeutig und im Format der Datenbank (0136)', () => {
  assert.equal(bannersFor('tft').length, 8);
  assert.equal(bannersFor('lol').length, 8);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^(tft|lol)-[a-z0-9-]{1,40}$/);
});

test('Liste, Zuschnitte und Bilder passen zusammen', () => {
  const cuts = JSON.parse(readFileSync(new URL('assets/banners/banners.json', ROOT), 'utf8'));
  assert.deepEqual([...ids].sort(), Object.keys(cuts).sort());
  for (const id of ids) for (const k of ['w', 'm', 't']) {
    assert.ok(existsSync(new URL(`app/assets/banners/${id}-${k}.webp`, ROOT)), `${id}-${k}`);
  }
});

test('unbekannte Kennung oder Banner des anderen Spiels = keins', () => {
  assert.equal(bannerIdFor('tft', 'tft-nunu'), 'tft-nunu');
  assert.equal(bannerIdFor('lol', 'tft-nunu'), null);
  for (const v of ['tft-gibt-es-nicht', '', null, undefined, 5, {}]) assert.equal(bannerIdFor('tft', v), null);
});

test('Speichern: nur ein Spiel, nur bekannte Kennungen, null entfernt', () => {
  assert.deepEqual(parseBannerUpdate({ game: 'lol', banner: 'lol-ashe' }), { game: 'lol', banner: 'lol-ashe' });
  assert.deepEqual(parseBannerUpdate({ game: 'tft', banner: null }), { game: 'tft', banner: null });
  for (const bad of [
    null, 'x', [], {}, { game: 'tft' }, { game: 'tft', banner: 'lol-ashe' }, { game: 'val', banner: null },
    { game: 'tft', banner: 'https://boese.example/x.png' }, { game: 'tft', banner: ['tft-nunu'] }, { banner: 'tft-nunu' },
  ]) assert.equal(parseBannerUpdate(bad), null, JSON.stringify(bad));
});

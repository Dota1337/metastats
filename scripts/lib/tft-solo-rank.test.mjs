/**
 * Rang eines Spielers fuer den Marktwert: ein Aussetzer bei Riot darf nie als „kein Rang"
 * gelten, sonst verschwindet der Marktwert (Durchsicht 20.12.2026).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soloRankOf } from './tft-league-entries.mjs';

test('Solo-Rang, kein Rang, nur andere Spielarten', () => {
  const solo = { queueType: 'RANKED_TFT', tier: 'DIAMOND' };
  assert.equal(soloRankOf([{ queueType: 'RANKED_TFT_DOUBLE_UP' }, solo]), solo);
  assert.equal(soloRankOf([]), null);
  assert.equal(soloRankOf([{ queueType: 'RANKED_TFT_DOUBLE_UP' }]), null);
});

test('Aussetzer wirft riot_unavailable statt „kein Rang“', () => {
  for (const raw of [null, undefined, { _status: 403 }, { _status: 404 }, { _status: 503 }, { status: { message: 'x' } }]) {
    assert.throws(() => soloRankOf(raw), (e) => e.message === 'riot_unavailable' && e.status === 503);
  }
});

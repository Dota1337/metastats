// Tests fuer den LoL-Schluessel-Waechter (scripts/lol-key-check.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_KIND, REJECT_AFTER, classifyRiotStatus, lolKeyVerdict, nextKeyState, probeStatus,
} from './riot-key-probe.mjs';

test('classifyRiotStatus: 200 gueltig, 401/403 abgelehnt, alles andere neutral', () => {
  assert.equal(classifyRiotStatus(200), 'ok');
  assert.equal(classifyRiotStatus(401), 'rejected');
  assert.equal(classifyRiotStatus(403), 'rejected');
  for (const s of [null, undefined, 204, 404, 429, 500, 502, 503, 504]) {
    assert.equal(classifyRiotStatus(s), 'neutral', String(s));
  }
});

test('lolKeyVerdict: abgelehnt nur, wenn der TFT-Schluessel durchkommt', () => {
  assert.equal(lolKeyVerdict({ lol: 200, tft: 200 }), 'ok');
  assert.equal(lolKeyVerdict({ lol: 200, tft: null }), 'ok');
  assert.equal(lolKeyVerdict({ lol: 403, tft: 200 }), 'rejected');
  assert.equal(lolKeyVerdict({ lol: 401, tft: 200 }), 'rejected');
  assert.equal(lolKeyVerdict({ lol: 403, tft: 403 }), 'neutral', 'beide abgelehnt: Riot-Stoerung oder Sperre');
  assert.equal(lolKeyVerdict({ lol: 403, tft: 503 }), 'neutral', 'Gegenprobe ohne Ergebnis');
  assert.equal(lolKeyVerdict({ lol: 403, tft: null }), 'neutral', 'kein TFT-Schluessel/Netzfehler');
  assert.equal(lolKeyVerdict({ lol: 429, tft: 200 }), 'neutral');
  assert.equal(lolKeyVerdict({ lol: 503, tft: 200 }), 'neutral');
  assert.equal(lolKeyVerdict({ lol: null, tft: 200 }), 'neutral');
});

test(`nextKeyState: Meldung erst nach ${REJECT_AFTER} Ablehnungen in Folge, neutral haelt, nur ok hebt auf`, () => {
  let s = nextKeyState(undefined, 'rejected');
  assert.deepEqual(s, { streak: 1, bad: false }, 'eine Ablehnung meldet nicht');
  s = nextKeyState(s, 'neutral');
  assert.deepEqual(s, { streak: 1, bad: false }, 'neutral zaehlt nicht und setzt nicht zurueck');
  s = nextKeyState(s, 'rejected');
  assert.deepEqual(s, { streak: 2, bad: true });
  s = nextKeyState(s, 'neutral');
  assert.equal(s.bad, true, 'Meldung bleibt bei Stoerung');
  s = nextKeyState(s, 'rejected');
  assert.equal(s.bad, true);
  s = nextKeyState(s, 'ok');
  assert.deepEqual(s, { streak: 0, bad: false });
  assert.deepEqual(nextKeyState({ streak: 1, bad: false }, 'ok'), { streak: 0, bad: false });
  assert.deepEqual(nextKeyState({ streak: 'x', bad: 'ja' }, 'neutral'), { streak: 0, bad: false }, 'kaputter Zustand');
  assert.equal(ALERT_KIND, 'lol-key-rejected');
});

test('probeStatus: wirft nie, ohne Schluessel kein Abruf, Schluessel nur im Kopf', async () => {
  let calls = 0;
  let seen = null;
  const ok = async (url, init) => { calls++; seen = { url, init }; return { status: 403, body: { cancel: async () => {} } }; };
  assert.equal(await probeStatus('https://x.invalid/a', 'KEY', { fetchImpl: ok }), 403);
  assert.equal(seen.init.headers['X-Riot-Token'], 'KEY');
  assert.doesNotMatch(seen.url, /KEY/);
  assert.equal(await probeStatus('https://x.invalid/a', '', { fetchImpl: ok }), null);
  assert.equal(calls, 1, 'ohne Schluessel kein Abruf');
  const boom = async () => { throw new Error('ECONNRESET'); };
  assert.equal(await probeStatus('https://x.invalid/a', 'KEY', { fetchImpl: boom }), null);
  const weird = async () => ({ status: undefined });
  assert.equal(await probeStatus('https://x.invalid/a', 'KEY', { fetchImpl: weird }), null);
});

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

// ------------------------------------------- Rotation (refresh-riot-key, 12.12.2026)
import {
  validateLolKey, LOL_STATUS_URL, TFT_STATUS_URL,
  VALIDATE_MAX_ATTEMPTS, VALIDATE_WAIT_REJECTED_MS, VALIDATE_WAIT_NEUTRAL_MS,
} from './riot-key-probe.mjs';

/** Abrufe nach Drehbuch: je URL eine Liste von Statuscodes, Schlaf nur gezaehlt. */
function drehbuch({ lol = [], tft = [] }) {
  const calls = [];
  const slept = [];
  const probe = async (url, key) => {
    calls.push({ url, key });
    const list = url === LOL_STATUS_URL ? lol : url === TFT_STATUS_URL ? tft : [];
    return list.length ? list.shift() : null;
  };
  const sleep = async (ms) => { slept.push(ms); };
  return { probe, sleep, calls, slept };
}

test('validateLolKey: gueltig im ersten Versuch, ohne Gegenprobe und ohne Warten', async () => {
  const d = drehbuch({ lol: [200] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: d.probe, sleep: d.sleep });
  assert.deepEqual(r, { verdict: 'ok', lol: 200, tft: null, attempts: 1, tftMissing: false });
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.slept, []);
  assert.equal(d.calls[0].key, 'L');
});

test('validateLolKey: neutral, neutral, ok — wartet zweimal 10 s', async () => {
  const d = drehbuch({ lol: [429, 503, 200], tft: [200, 200] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: d.probe, sleep: d.sleep });
  assert.equal(r.verdict, 'ok');
  assert.equal(r.attempts, 3);
  assert.deepEqual(d.slept, [VALIDATE_WAIT_NEUTRAL_MS, VALIDATE_WAIT_NEUTRAL_MS]);
});

test('validateLolKey: frischer Schluessel — 401, 401, 200 wird gueltig (nicht sofort abbrechen)', async () => {
  const d = drehbuch({ lol: [401, 401, 200], tft: [200, 200] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: d.probe, sleep: d.sleep });
  assert.equal(r.verdict, 'ok');
  assert.deepEqual(d.slept, [VALIDATE_WAIT_REJECTED_MS, VALIDATE_WAIT_REJECTED_MS]);
  // Abgelehnt bleibt es bis zum letzten Versuch: deckt mindestens 75 s (gemessen 12.11.).
  assert.ok((VALIDATE_MAX_ATTEMPTS - 1) * VALIDATE_WAIT_REJECTED_MS >= 75_000);
});

test('validateLolKey: dauerhaft abgelehnt → rejected nach allen Versuchen, Statuscodes des letzten', async () => {
  const d = drehbuch({ lol: [401, 401, 403, 401], tft: [200, 200, 200, 200] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: d.probe, sleep: d.sleep });
  assert.deepEqual(r, { verdict: 'rejected', lol: 401, tft: 200, attempts: VALIDATE_MAX_ATTEMPTS, tftMissing: false });
  assert.equal(d.slept.length, VALIDATE_MAX_ATTEMPTS - 1, 'kein Warten nach dem letzten Versuch');
});

test('validateLolKey: dauerhaft neutral → neutral; beide abgelehnt (Riot-Stoerung) bleibt neutral', async () => {
  const n = drehbuch({ lol: [null, 429, 500, 503], tft: [200, 200, 200, 200] });
  assert.equal((await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: n.probe, sleep: n.sleep })).verdict, 'neutral');
  assert.deepEqual(n.slept, [10_000, 10_000, 10_000]);
  const beide = drehbuch({ lol: [401, 401, 401, 401], tft: [401, 401, 401, 401] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: beide.probe, sleep: beide.sleep });
  assert.equal(r.verdict, 'neutral');
  assert.deepEqual(beide.slept, [10_000, 10_000, 10_000]);
});

test('validateLolKey: neutral dann abgelehnt — Wartezeit folgt dem jeweiligen Urteil', async () => {
  const d = drehbuch({ lol: [503, 401, 401, 401], tft: [200, 200, 200, 200] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: 'T', probe: d.probe, sleep: d.sleep });
  assert.equal(r.verdict, 'rejected');
  assert.deepEqual(d.slept, [10_000, 30_000, 30_000]);
});

test('validateLolKey: ohne TFT-Schluessel keine Gegenprobe, 401 gilt als abgelehnt, 429 als neutral', async () => {
  const d = drehbuch({ lol: [401, 401, 401, 401] });
  const r = await validateLolKey({ lolKey: 'L', tftKey: '', probe: d.probe, sleep: d.sleep });
  assert.deepEqual(r, { verdict: 'rejected', lol: 401, tft: null, attempts: 4, tftMissing: true });
  assert.equal(d.calls.filter((c) => c.url === TFT_STATUS_URL).length, 0);
  const n = drehbuch({ lol: [429, 429, 429, 429] });
  assert.equal((await validateLolKey({ lolKey: 'L', tftKey: undefined, probe: n.probe, sleep: n.sleep })).verdict, 'neutral');
});

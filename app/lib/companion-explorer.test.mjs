// Explorer-Abfragen der Companion-Huellen (companion-explorer.ts): IP-Weitergabe,
// Frist, Fehlerart wie fetchExplorer der Seite, Fehler-Antwort. Der Handler ist
// hier ein Ersatz; die Huellen geben den echten GET der Explorer-Route hinein.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server.js';
import {
  COMPANION_EXPLORER_IP_HEADERS, companionExplorerCall, companionExplorerFailure, innerCdn,
} from './companion-explorer.ts';
import { COMPANION_EXPLORER_FAIL_CACHE, COMPANION_SHORT_CACHE } from './companion-unit-detail.ts';
import { EMPTY_QUERY, serializeExplorerQuery } from './tft-explorer-query.ts';

const q = { ...EMPTY_QUERY, units: [{ id: 'DA_Jinx19' }], tab: 'units', stars: [1, 2, 3] };
const appRequest = new NextRequest('https://www.metastats.gg/api/companion/v1/build?unit=DA_Jinx19', {
  headers: { 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7', cookie: 'a=b' },
});
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const soon = () => Date.now() + 5_000;

test('Abfrage: feste Adresse der Seite, IP des Nutzers durchgereicht, sonst keine Koepfe', async () => {
  let seen;
  const r = await companionExplorerCall(async (req) => {
    seen = req;
    return json({ summary: { games: 1 } }, 200, { 'Vercel-CDN-Cache-Control': 'public, s-maxage=3600' });
  }, appRequest, q, soon());
  assert.equal(r.ok, true);
  assert.equal(r.cdn, 'public, s-maxage=3600');
  assert.equal(seen.nextUrl.search, `?${serializeExplorerQuery(q, { forApi: true })}`);
  assert.equal(seen.nextUrl.pathname, '/api/tft/explorer');
  assert.equal(seen.headers.get('x-forwarded-for'), '203.0.113.7');
  assert.equal(seen.headers.get('x-real-ip'), '203.0.113.7');
  assert.equal(seen.headers.get('cookie'), null);
  assert.deepEqual(COMPANION_EXPLORER_IP_HEADERS, ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for']);
});

test('Abfrage: Fehlerarten wie die Seite, Retry-After bleibt', async () => {
  const call = (res) => companionExplorerCall(async () => res, appRequest, q, soon());
  assert.deepEqual(await call(json({ error: 'busy' }, 503, { 'Retry-After': '7' })), { ok: false, status: 503, code: 'busy', retryAfter: '7' });
  assert.equal((await call(json({ error: 'rate_limited' }, 429))).code, 'rateLimited');
  assert.equal((await call(json({ error: 'not_ready' }, 503))).code, 'notReady');
  assert.equal((await call(json({ error: 'timeout' }, 504))).code, 'timeout');
  assert.equal((await call(new Response('kaputt', { status: 200 }))).code, 'failed');
  // Ohne Cache-Kopf (degradiert): kurz.
  assert.equal(innerCdn(json({})), COMPANION_SHORT_CACHE);
});

test('Abfrage: Frist der Huelle abgelaufen oder ueberschritten = timeout', async () => {
  let called = false;
  const past = await companionExplorerCall(async () => { called = true; return json({}); }, appRequest, q, Date.now() - 1);
  assert.deepEqual(past, { ok: false, status: 504, code: 'timeout', retryAfter: null });
  assert.equal(called, false);
  const slow = await companionExplorerCall(() => new Promise(r => setTimeout(() => r(json({})), 200)), appRequest, q, Date.now() + 20);
  assert.equal(slow.code, 'timeout');
});

test('Fehler-Antwort: Sperre je IP nie im Edge-Cache, sonst 503 kurz, Retry-After lesbar', async () => {
  const limited = companionExplorerFailure({ ok: false, status: 429, code: 'rateLimited', retryAfter: '30' });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Vercel-CDN-Cache-Control'), 'no-store');
  assert.equal(limited.headers.get('Retry-After'), '30');
  const busy = companionExplorerFailure({ ok: false, status: 503, code: 'busy', retryAfter: null });
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get('Vercel-CDN-Cache-Control'), COMPANION_EXPLORER_FAIL_CACHE);
  assert.equal(busy.headers.get('Cache-Control'), 'no-store');
  assert.equal(busy.headers.get('Retry-After'), null);
  assert.equal(busy.headers.get('Access-Control-Expose-Headers'), 'Retry-After');
  assert.equal(busy.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await busy.json(), { v: 1, error: 'busy' });
});

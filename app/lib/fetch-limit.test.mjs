// Verhalten bei einer Datenbank, die nicht antwortet (22.12.2026): echte
// Supabase-Bibliotheken gegen einen lokalen Server, der haengt bzw. 500 liefert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { authFetch, limitedFetch, settleWithin } from './fetch-limit.ts';

async function withServer(handler, fn) {
  const hits = [];
  const srv = createServer((req, res) => { hits.push(req.url); handler(req, res); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${srv.address().port}`, hits);
  } finally {
    srv.closeAllConnections();
    await new Promise(r => srv.close(r));
  }
}

test('haengende Datenbank: Lesen endet am Limit und wird nicht wiederholt', async () => {
  await withServer(() => {}, async (url, hits) => {
    const db = createClient(url, 'k', { global: { fetch: limitedFetch(150) }, auth: { persistSession: false } });
    const t = Date.now();
    const { data, error } = await db.from('x').select('*');
    assert.equal(data, null);
    assert.ok(error);
    assert.ok(Date.now() - t < 900, `dauerte ${Date.now() - t} ms`);
    assert.equal(hits.length, 1);
  });
});

test('das Limit gilt auch, wenn nur der Rumpf haengt', async () => {
  await withServer((_q, res) => { res.writeHead(200); res.write('['); }, async (url) => {
    const res = await limitedFetch(150)(url);
    await assert.rejects(res.text());
  });
});

test('schnelle Antwort und eigenes Signal bleiben unberuehrt', async () => {
  await withServer((_q, res) => res.end('ok'), async (url) => {
    assert.equal(await (await limitedFetch(2000)(url)).text(), 'ok');
    await assert.rejects(limitedFetch(2000)(url, { signal: AbortSignal.abort() }));
  });
});

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Client mit abgelaufener Sitzung im Cookie, wie die Middleware ihn baut. */
function expiredClient(url, fetchImpl) {
  const past = Math.floor(Date.now() / 1000) - 3600;
  const session = {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u', exp: past })}.c2ln`,
    refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: past, user: { id: 'u' },
  };
  const removed = [];
  const client = createServerClient(url, 'k', {
    ...(fetchImpl ? { global: { fetch: fetchImpl } } : {}),
    cookieOptions: { name: 'sb-test' },
    cookies: {
      getAll: () => [{ name: 'sb-test', value: `base64-${b64(session)}` }],
      setAll: items => { for (const i of items) if (!i.value) removed.push(i.name); },
    },
  });
  return { client, removed };
}

// 540 statt 500: seit auth-js 2.121 zaehlt 500 dort selbst als Netzfehler, 540/544/599 nicht (gemessen 31.12.2026).
// Eine Schleife ueber beide haelt fest, dass der Schutz fuer alle 5xx gilt.
for (const status of [500, 540]) test(`Anmeldedienst mit ${status}: die Sitzung bleibt, gewartet wird begrenzt`, async () => {
  const fail = (_q, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end('{"msg":"x"}'); };
  await withServer(fail, async (url, hits) => {
    // Gegenprobe: ohne authFetch loescht auth-js das Cookie.
    const plain = expiredClient(url);
    await settleWithin(plain.client.auth.getUser(), 1500);
    assert.deepEqual(plain.removed, status === 540 ? ['sb-test'] : []);

    const before = hits.length;
    const kept = expiredClient(url, authFetch(300));
    const t = Date.now();
    await settleWithin(kept.client.auth.getUser(), 500);
    assert.ok(hits.length > before, 'Auffrischen wurde versucht');
    assert.ok(Date.now() - t < 1200);
    assert.deepEqual(kept.removed, []);
  });
});

test('Fehler ausserhalb des Auffrischens gehen unveraendert durch', async () => {
  await withServer((_q, res) => { res.writeHead(500); res.end(); }, async (url) => {
    assert.equal((await authFetch(1000)(`${url}/auth/v1/user`)).status, 500);
  });
});

test('settleWithin: Fehler und Ablauf enden still', async () => {
  await settleWithin(Promise.reject(new Error('x')), 50);
  const t = Date.now();
  await settleWithin(new Promise(() => {}), 50);
  assert.ok(Date.now() - t < 600);
});

test('Supabase-Clients auf dem Server tragen das Limit', () => {
  const src = f => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.equal((src('./supabase.ts').match(/createClient\([^)]*, options\)/g) || []).length, 2);
  assert.match(src('./supabase-server.ts'), /fetch: authFetch\(\)/);
  assert.match(src('../../middleware.ts'), /settleWithin\(supabase\.auth\.getUser\(\), MIDDLEWARE_AUTH_LIMIT_MS\)/);
  assert.doesNotMatch(src('./tft-player-cache.ts'), /await fetch\(\s*`\$\{SUPA_URL/);
});

/**
 * Tests fuer die Wahl der Supabase-Verbindung.
 *
 * Warum: Auf der Box zeigt DATABASE_URL auf die Hetzner-PG, nur SUPABASE_DB_URL
 * auf Supabase. Ein Skript, das die Tagesstatistik umschreibt und dabei die
 * falsche Datenbank erwischt, scheitert im besten Fall laut — im schlechtesten
 * schreibt es in Tabellen gleichen Namens, die niemand liest.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  applyStatementTimeout, encodePasswordInPgUrl, pgStatementTimeout, pgUrlHost, supabasePgUrl,
  supabaseClientOptions, guardPgClient, connectSupabaseClient, applySessionLimits, PG_KEEPALIVE_DELAY_MS, PG_IDLE_TX_MS,
} from './pg-url.mjs';

const POOLER = 'postgresql://postgres.abc:geheim@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
const DIRECT = 'postgresql://postgres:geheim@db.abcdefgh.supabase.co:5432/postgres';
const HETZNER = 'postgresql://crawler:geheim@127.0.0.1:5432/metastats';

test('SUPABASE_DB_URL gewinnt, auch wenn DATABASE_URL auf die Hetzner-PG zeigt (Box)', () => {
  assert.equal(supabasePgUrl({ SUPABASE_DB_URL: POOLER, DATABASE_URL: HETZNER }), POOLER);
});

test('nur DATABASE_URL: Supabase-Pooler und Direkt-Host werden genommen (lokal)', () => {
  assert.equal(supabasePgUrl({ DATABASE_URL: POOLER }), POOLER);
  assert.equal(supabasePgUrl({ DATABASE_URL: DIRECT }), DIRECT);
  assert.equal(supabasePgUrl({ DATABASE_URL: POOLER.replace('pooler.supabase.com', 'POOLER.SUPABASE.COM') }),
    POOLER.replace('pooler.supabase.com', 'POOLER.SUPABASE.COM'));
});

test('nur DATABASE_URL auf die Hetzner-PG: Fehler mit Host, ohne Passwort', () => {
  assert.throws(() => supabasePgUrl({ DATABASE_URL: HETZNER }), (err) => {
    assert.match(err.message, /127\.0\.0\.1/);
    assert.match(err.message, /SUPABASE_DB_URL setzen/);
    assert.doesNotMatch(err.message, /geheim/);
    return true;
  });
});

test('Hosts, die nur so aussehen wie Supabase, werden abgelehnt', () => {
  for (const host of ['supabase.com.evil.example', 'notsupabase.com', 'supabase.company', 'pooler.supabase.com.']) {
    assert.throws(() => supabasePgUrl({ DATABASE_URL: `postgresql://u:geheim@${host}:5432/postgres` }),
      /zeigt nicht auf Supabase/, host);
  }
});

test('nichts gesetzt oder nur Leerzeichen: Fehler', () => {
  assert.throws(() => supabasePgUrl({}), /weder SUPABASE_DB_URL noch DATABASE_URL/);
  assert.throws(() => supabasePgUrl({ SUPABASE_DB_URL: '   ', DATABASE_URL: '' }), /weder SUPABASE_DB_URL noch DATABASE_URL/);
  // Leerzeichen-SUPABASE_DB_URL faellt auf die Pruefung von DATABASE_URL zurueck.
  assert.throws(() => supabasePgUrl({ SUPABASE_DB_URL: ' ', DATABASE_URL: HETZNER }), /zeigt nicht auf Supabase/);
});

test('SUPABASE_DB_URL ohne Host wird nicht still benutzt', () => {
  assert.throws(() => supabasePgUrl({ SUPABASE_DB_URL: 'kaputt' }), /keine Postgres-URL/);
  assert.throws(() => supabasePgUrl({ SUPABASE_DB_URL: 'postgresql://u:p@:5432/x' }), /keine Postgres-URL/);
});

test('Passwort mit @ / # wird kodiert, der Host trotzdem richtig erkannt', () => {
  const raw = 'postgresql://postgres.abc:p@ss/w#rd@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
  assert.equal(pgUrlHost(raw), 'aws-1-eu-west-1.pooler.supabase.com');
  assert.equal(supabasePgUrl({ DATABASE_URL: raw }),
    'postgresql://postgres.abc:p%40ss%2Fw%23rd@aws-1-eu-west-1.pooler.supabase.com:5432/postgres');
  // Bereits kodiert bleibt gleich (kein doppeltes Kodieren).
  assert.equal(encodePasswordInPgUrl(supabasePgUrl({ DATABASE_URL: raw })), supabasePgUrl({ DATABASE_URL: raw }));
});

test('pgUrlHost: Port, Pfad, Abfrage und IPv6', () => {
  assert.equal(pgUrlHost('postgres://u:p@Host.Example:6543/db?sslmode=require'), 'host.example');
  assert.equal(pgUrlHost('postgres://host.example'), 'host.example');
  assert.equal(pgUrlHost('postgres://u:p@[::1]:5432/db'), '[::1]');
  assert.equal(pgUrlHost('kein-schema'), null);
  assert.equal(pgUrlHost(undefined), null);
});

// --- Zeitgrenze per SET (der Supabase-Pooler verwirft die pg-Option) ---------

// Falscher pg-Client fuer pg-pool: zeichnet jede Abfrage auf, beantwortet sie
// per Callback oder Promise (pg-pool nutzt Callbacks, der Haken await).
function fakeClientClass(log, { failSetConfig = false } = {}) {
  return class FakeClient extends EventEmitter {
    // pg-pool gibt nur Clients mit _queryable && !_ending zur Wiederverwendung frei.
    _queryable = true;
    _ending = false;
    connect(cb) { setImmediate(() => cb(null)); }
    query(text, values, cb) {
      if (typeof values === 'function') { cb = values; values = undefined; }
      const sql = typeof text === 'string' ? text : text.text;
      log.push(/set_config\('statement_timeout'/.test(sql) ? `SET ${values?.[0]}` : sql);
      const err = failSetConfig && /set_config/.test(sql) ? new Error('SET kaputt') : null;
      const res = { rows: [], rowCount: 0 };
      if (cb) { setImmediate(() => cb(err, err ? undefined : res)); return undefined; }
      return err ? Promise.reject(err) : Promise.resolve(res);
    }
    end(cb) { if (cb) setImmediate(cb); return Promise.resolve(); }
  };
}

test('pgStatementTimeout: SET laeuft je neuer Verbindung VOR der ersten Abfrage', async () => {
  const log = [];
  const pool = new pg.Pool({ Client: fakeClientClass(log), max: 1, ...pgStatementTimeout(600_000) });
  await pool.query('select 1');
  await pool.query('select 2'); // gleiche Verbindung: kein zweites SET
  assert.deepEqual(log, ['SET 600000', 'select 1', 'select 2']);
  await pool.end();
});

test('pgStatementTimeout: scheitert das SET, scheitert die Abfrage laut (nicht still 2 min)', async () => {
  const log = [];
  const pool = new pg.Pool({ Client: fakeClientClass(log, { failSetConfig: true }), max: 1, ...pgStatementTimeout(300_000) });
  await assert.rejects(pool.query('select 1'), /SET kaputt/);
  assert.ok(!log.includes('select 1'), 'die eigentliche Abfrage darf ohne Grenze nicht laufen');
  await pool.end();
});

test('applyStatementTimeout: Einzel-Client bekommt den Wert als Parameter', async () => {
  const calls = [];
  await applyStatementTimeout({ query: async (sql, params) => { calls.push([sql, params]); } }, 240_000);
  assert.deepEqual(calls, [["select set_config('statement_timeout', $1, false)", ['240000']]]);
});

test('ungueltige Grenzen werfen sofort', async () => {
  for (const bad of [0, -1, 1.5, '600000', NaN, undefined]) {
    assert.throws(() => pgStatementTimeout(bad), /positive ganze Zahl/, String(bad));
    await assert.rejects(applyStatementTimeout({ query: async () => {} }, bad), /positive ganze Zahl/);
  }
});

// Waechter: in Skripten, die Supabase ansprechen, wirkt eine pg-Option ueber
// 2 min nicht (Pooler verwirft sie) — sie wuerde nur so tun als ob. Unter 2 min
// ist sie heute still wirkungslos, aber kein Ausfall (bewusst nicht verboten,
// Plan 12.11.2026 Punkt 4A).
test('Waechter: keine pg-Option statement_timeout > 120 s (oder 0) in Supabase-Skripten', () => {
  const scriptsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(d, e.name))) : [join(d, e.name)]);
  const bad = [];
  let seen = 0;
  for (const f of walk(scriptsDir).filter((f) => /\.(mjs|js|cjs)$/.test(f) && !f.endsWith('pg-url.test.mjs'))) {
    const src = readFileSync(f, 'utf8');
    if (!/supabasePgUrl|SUPABASE_DB_URL/.test(src)) continue;
    for (const m of src.matchAll(/statement_timeout\s*:\s*([0-9_]+)/g)) {
      seen++;
      const v = Number(m[1].replace(/_/g, ''));
      if (v === 0 || v > 120_000) bad.push(`${f}: ${m[1]}`);
    }
  }
  assert.ok(seen > 0, 'Waechter findet gar keine Option mehr — Muster pruefen');
  assert.deepEqual(bad, [], 'statt der Option pgStatementTimeout/applyStatementTimeout aus pg-url.mjs nutzen');
});

// ── Grenzen auf unserer Seite (Vorfall 07.–09.12.2026) ─────────────────────
// Ein Schein-Server spricht gerade genug Postgres, damit pg verbindet: er
// beantwortet die ersten `answer` Abfragen (leer) und schweigt danach — genau
// das Bild einer halboffenen Verbindung, auf der die Vorab-Rechnung 7 h hing.
async function silentPg({ answer = 0 } = {}) {
  const msg = (type, body = Buffer.alloc(0)) => {
    const head = Buffer.alloc(5);
    head.write(type, 0, 'latin1');
    head.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([head, body]);
  };
  const int32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
  const ready = msg('Z', Buffer.from('I'));
  const done = msg('C', Buffer.from('SELECT 0\0'));
  const state = { closed: 0, queries: 0, sockets: new Set() };
  const server = net.createServer((sock) => {
    state.sockets.add(sock);
    let buf = Buffer.alloc(0);
    let started = false;
    let answered = 0;
    sock.on('close', () => { state.closed++; state.sockets.delete(sock); });
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!started) {
          if (buf.length < 4 || buf.length < buf.readInt32BE(0)) return;
          buf = buf.subarray(buf.readInt32BE(0));
          started = true;
          sock.write(Buffer.concat([msg('R', int32(0)), ready]));
          continue;
        }
        if (buf.length < 5 || buf.length < 1 + buf.readInt32BE(1)) return;
        const type = String.fromCharCode(buf[0]);
        buf = buf.subarray(1 + buf.readInt32BE(1));
        if (type === 'X') { sock.end(); return; }
        if (type !== 'Q' && type !== 'S') continue;
        state.queries++;
        if (answered >= answer) continue; // schweigen
        answered++;
        sock.write(type === 'Q'
          ? Buffer.concat([done, ready])
          : Buffer.concat([msg('1'), msg('2'), msg('n'), done, ready]));
      }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `postgresql://u:p@127.0.0.1:${server.address().port}/db`;
  const close = () => { for (const s of state.sockets) s.destroy(); return new Promise((ok) => server.close(ok)); };
  return { url, state, close };
}

test('supabaseClientOptions: keepAlive 30 s, query_timeout ueber statement_timeout, Aufrufer-Werte bleiben', () => {
  const o = supabaseClientOptions({ connectionString: POOLER, statementMs: 120_000, queryMs: 150_000, application_name: 'x' });
  assert.equal(o.query_timeout, 150_000);
  assert.equal(o.keepAlive, true);
  assert.equal(o.keepAliveInitialDelayMillis, PG_KEEPALIVE_DELAY_MS);
  assert.equal(o.application_name, 'x');
  assert.deepEqual(o.ssl, { rejectUnauthorized: false });
  assert.equal(o.statement_timeout, undefined, 'die Option verwirft der Pooler — nur per SET');
  for (const queryMs of [120_000, 100_000, undefined, 150_000.5]) {
    assert.throws(() => supabaseClientOptions({ statementMs: 120_000, queryMs }), /groesser/, String(queryMs));
  }
  assert.throws(() => supabaseClientOptions({ statementMs: 0, queryMs: 10 }), /positive ganze Zahl/);
});

test('Notschalter PG_CLIENT_TIMEOUTS=0: keine query_timeout/keepAlive, Client unveraendert', () => {
  const before = process.env.PG_CLIENT_TIMEOUTS;
  process.env.PG_CLIENT_TIMEOUTS = '0';
  try {
    const o = supabaseClientOptions({ statementMs: 120_000, queryMs: 150_000 });
    assert.equal(o.query_timeout, undefined);
    assert.equal(o.keepAlive, undefined);
    const fake = new EventEmitter();
    const q = async () => {};
    fake.query = q;
    guardPgClient(fake, { log: () => {} });
    assert.equal(fake.query, q, 'query nicht umwickelt');
    assert.equal(fake.listenerCount('error'), 1, 'error-Listener bleibt auch mit Schalter');
  } finally {
    if (before === undefined) delete process.env.PG_CLIENT_TIMEOUTS; else process.env.PG_CLIENT_TIMEOUTS = before;
  }
});

test('guardPgClient onLost: meldet Lese-Abbruch, Socket-Fehler und Verbindungsende; ohne onLost kein end-Listener', async () => {
  const before = process.env.PG_CLIENT_TIMEOUTS;
  delete process.env.PG_CLIENT_TIMEOUTS;
  try {
    const lost = [];
    const fake = new EventEmitter();
    let ended = 0;
    fake.end = async () => { ended++; };
    fake.query = async (sql) => {
      if (sql === 'stumm') throw new Error('Query read timeout');
      if (sql === 'zeit') throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      return { rows: [] };
    };
    guardPgClient(fake, { log: () => {}, onLost: (e) => lost.push(e ? e.message : 'end') });
    await assert.rejects(fake.query('zeit'), /statement timeout/);
    assert.deepEqual(lost, [], 'Zeitgrenze der Anweisung ist kein Verbindungsverlust');
    await assert.rejects(fake.query('stumm'), /Query read timeout/);
    assert.deepEqual(lost, ['Query read timeout']);
    assert.equal(ended, 1, 'Client beendet');
    fake.emit('error', new Error('Connection terminated unexpectedly'));
    fake.emit('end');
    assert.deepEqual(lost, ['Query read timeout', 'Connection terminated unexpectedly', 'end']);
    const plain = new EventEmitter();
    plain.query = async () => {};
    guardPgClient(plain, { log: () => {} });
    assert.equal(plain.listenerCount('end'), 0);
    assert.equal(plain.listenerCount('error'), 1);
  } finally {
    if (before === undefined) delete process.env.PG_CLIENT_TIMEOUTS; else process.env.PG_CLIENT_TIMEOUTS = before;
  }
});

test('stumme Datenbank: Abbruch nach query_timeout, Folgeabfrage scheitert sofort, Verbindung zu', async () => {
  const srv = await silentPg({ answer: 1 });
  const logs = [];
  try {
    const client = await connectSupabaseClient({
      Client: pg.Client, connectionString: srv.url, ssl: false,
      statementMs: 200, queryMs: 300, idleTxMs: 1_000, label: 't', log: (m) => logs.push(m),
    });
    assert.equal(srv.state.queries, 1, 'SET der Grenzen beantwortet');
    const t0 = Date.now();
    await assert.rejects(client.query('select 1'), /Query read timeout/);
    const waited = Date.now() - t0;
    assert.ok(waited >= 280 && waited < 2_000, `wartete ${waited} ms`);
    const t1 = Date.now();
    await assert.rejects(client.query('select 2'));
    assert.ok(Date.now() - t1 < 200, `Folgeabfrage wartete ${Date.now() - t1} ms statt sofort zu scheitern`);
    for (let i = 0; i < 50 && srv.state.closed === 0; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(srv.state.closed, 1, 'Verbindung geschlossen');
    assert.ok(logs.some((m) => /keine Antwort der Datenbank/.test(m)), logs.join(' | '));
  } finally {
    await srv.close();
  }
});

test('connectSupabaseClient: haengt schon das SET, wird der Client beendet und der Fehler geworfen', async () => {
  const srv = await silentPg({ answer: 0 });
  try {
    await assert.rejects(connectSupabaseClient({
      Client: pg.Client, connectionString: srv.url, ssl: false,
      statementMs: 100, queryMs: 200, label: 't', log: () => {},
    }), /Query read timeout/);
    for (let i = 0; i < 50 && srv.state.closed === 0; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(srv.state.closed, 1, 'Verbindung geschlossen');
  } finally {
    await srv.close();
  }
});

test('applySessionLimits: statement_timeout und idle_in_transaction per set_config', async () => {
  const calls = [];
  await applySessionLimits({ query: async (sql, params) => { calls.push([sql, params]); } }, { statementMs: 180_000 });
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /set_config\('statement_timeout', \$1, false\).*set_config\('idle_in_transaction_session_timeout', \$2, false\)/);
  assert.deepEqual(calls[0][1], ['180000', String(PG_IDLE_TX_MS)]);
  // Mit queryMs: dasselbe SET als Abfrage-Objekt mit eigener Client-Frist.
  const objs = [];
  await applySessionLimits({ query: async (q) => { objs.push(q); } }, { statementMs: 180_000, queryMs: 20_000 });
  assert.equal(objs.length, 1);
  assert.match(objs[0].text, /set_config\('statement_timeout', \$1, false\)/);
  assert.deepEqual(objs[0].values, ['180000', String(PG_IDLE_TX_MS)]);
  assert.equal(objs[0].query_timeout, 20_000);
});

// Waechter: jeder pg-Client in einem Skript, das Supabase anspricht, laeuft
// ueber die Grenzen aus pg-url.mjs — oder traegt direkt darueber einen
// Kommentar `// pg-timeout: <Grund>`, warum nicht.
test('Waechter: Supabase-Clients mit Grenzen oder begruendeter Ausnahme', () => {
  const scriptsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(d, e.name))) : [join(d, e.name)]);
  const bad = [];
  let guarded = 0;
  for (const f of walk(scriptsDir).filter((f) => /\.(mjs|js|cjs)$/.test(f) && !/\.test\.mjs$/.test(f))) {
    const src = readFileSync(f, 'utf8');
    if (!/supabasePgUrl|SUPABASE_DB_URL/.test(src)) continue;
    const lines = src.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!/new pg\.(Client|Pool)\(/.test(line)) return;
      // Optionsblock bis zur schliessenden Klammer (hoechstens 25 Zeilen).
      let end = i;
      while (end < Math.min(lines.length - 1, i + 25) && !/\}\)/.test(lines[end])) end++;
      const block = lines.slice(i, end + 1).join('\n');
      const above = lines.slice(Math.max(0, i - 4), i).join('\n');
      if (/supabaseClientOptions\(/.test(block)) { guarded++; return; }
      // Eigene Frist auf unserer Seite (collect-lol-matches, relabel, ...) zaehlt auch.
      if (/query_timeout\s*:/.test(block)) { guarded++; return; }
      if (/\/\/ pg-timeout: \S.{5,}/.test(above)) return;
      bad.push(`${f.slice(scriptsDir.length + 1)}:${i + 1}`);
    });
  }
  assert.ok(guarded >= 7, `nur ${guarded} Clients mit Grenzen gefunden — Muster pruefen`);
  assert.deepEqual(bad, [], 'connectSupabaseClient/supabaseClientOptions aus pg-url.mjs nutzen oder `// pg-timeout: <Grund>` darueber');
});

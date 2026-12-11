// Ablauf der Vorab-Rechnung ohne Datenbank (lib/precompute-plan.mjs):
// Reihenfolge, Ueberspringen, Bremsen, Wiederherstellung nach Verbindungsverlust.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  orderWork, isHeavyJob, containsFailed, jobTag, tagged, isConnectionLost, isStatementTimeout,
  recoverConnection, runWork, MAX_TIMEOUTS_IN_ROW, RECOVER_PAUSE_MS, RECOVER_WAIT_MS, RECOVER_QUERY_MS,
  looksLikeRestart,
} from './precompute-plan.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ALL = ['iron', 'bronze', 'silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'challenger'];
const TIERS = {
  all: ALL,
  platinum_plus: ALL.slice(4),
  emerald_plus: ALL.slice(5),
  diamond_plus: ALL.slice(6),
  master_plus: ALL.slice(7),
};
const END = '2026-12-09';
const startOf = days => new Date(Date.parse(`${END}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);

function w(kind, region, bucket, days, patchKey = '') {
  const job = { patchKey, bucketLabel: bucket, tiers: TIERS[bucket], days, dataStart: startOf(days), windowEnd: END };
  const regionsKey = region === 'all' ? 'br1,euw1,kr,na1' : region === 'west' ? 'br1,euw1,na1' : 'kr';
  const label = `${kind}/${region} ${patchKey || 'aktuell'} ${bucket} ${days}d`;
  return { kind, region, regionsKey, job, label };
}

// Plan wie im Skript: Comps alle, Items alle, Gruppen.
function plan() {
  const out = [];
  for (const kind of ['comps', 'items']) {
    for (const bucket of Object.keys(TIERS)) for (let d = 1; d <= 7; d++) out.push(w(kind, 'all', bucket, d));
  }
  for (const kind of ['comps', 'items']) {
    for (const region of ['west', 'asia']) {
      for (const bucket of ['all', 'platinum_plus', 'emerald_plus']) for (let d = 1; d <= 7; d++) out.push(w(kind, region, bucket, d));
    }
  }
  return out;
}

// Nachgebaute Uhr: sleep rueckt die Zeit vor, ohne zu warten.
function clock(start = 0) {
  let t = start;
  return { now: () => t, sleep: async ms => { t += ms; }, advance: ms => { t += ms; } };
}

// Nachgebaute Verbindung: Antworten je Muster, alle Aufrufe werden mitgeschrieben.
function fakeConn({ pid = 100, serverStart = 'S1', answers = [] } = {}) {
  const calls = [];
  const client = {
    ended: false,
    async query(q, values) {
      const text = typeof q === 'string' ? q : q.text;
      const params = typeof q === 'string' ? values : q.values;
      calls.push({ text, params, queryTimeout: typeof q === 'string' ? undefined : q.query_timeout });
      for (const a of answers) if (a.match.test(text)) return a.reply(params, calls);
      return { rows: [], rowCount: 0 };
    },
    async end() { this.ended = true; },
  };
  return { client, lost: false, pid, serverStart, calls };
}

const logs = () => { const l = []; return { log: m => l.push(m), lines: l }; };

test('Reihenfolge: Items zuerst, leichte Comps wie geplant, schwere zuletzt nach Tagen, Gruppen vor „alle"', () => {
  const p = plan();
  const o = orderWork(p);
  assert.equal(o.length, p.length, 'nichts verloren, nichts doppelt');
  assert.equal(new Set(o).size, p.length);
  const firstComp = o.findIndex(x => x.kind === 'comps');
  assert.ok(o.slice(0, firstComp).every(x => x.kind === 'items'), 'erst alle Items');
  assert.ok(o.slice(firstComp).every(x => x.kind === 'comps'), 'dann nur Comps (Tabelle am Stueck)');
  const comps = o.slice(firstComp);
  const firstHeavy = comps.findIndex(isHeavyJob);
  assert.ok(firstHeavy > 0);
  assert.ok(comps.slice(firstHeavy).every(isHeavyJob), 'nach dem ersten schweren nur noch schwere');
  // Leichte Comps in geplanter Reihenfolge: die Standardansicht (alle, 3 Tage) frueh.
  assert.deepEqual(comps.slice(0, 3).map(x => x.label), ['comps/all aktuell all 1d', 'comps/all aktuell all 2d', 'comps/all aktuell all 3d']);
  const heavy = comps.slice(firstHeavy);
  for (let i = 1; i < heavy.length; i++) assert.ok(heavy[i - 1].job.days <= heavy[i].job.days, 'schwere nach Tagen aufsteigend');
  assert.equal(heavy.at(-1).region, 'all', 'das teuerste Fenster ganz am Ende');
  assert.equal(heavy.at(-1).job.days, 7);
  const sevens = heavy.filter(x => x.job.days === 7);
  assert.ok(sevens.findIndex(x => x.region === 'all') > sevens.findLastIndex(x => x.region !== 'all'), 'je Stufe Gruppen vor „alle"');
});

test('Schwere Klasse: nur Comps, breite Raenge, ab 4 Tagen', () => {
  assert.equal(isHeavyJob(w('comps', 'all', 'all', 4)), true);
  assert.equal(isHeavyJob(w('comps', 'west', 'emerald_plus', 7)), true);
  assert.equal(isHeavyJob(w('comps', 'all', 'all', 3)), false);
  assert.equal(isHeavyJob(w('comps', 'all', 'diamond_plus', 7)), false);
  assert.equal(isHeavyJob(w('items', 'all', 'all', 7)), false);
});

test('Enthaltensein: gleiche Sorte und Regionen, Raenge und Fenster umfassen das ausgefallene', () => {
  const f = w('comps', 'all', 'emerald_plus', 5);
  assert.equal(containsFailed(f, w('comps', 'all', 'emerald_plus', 6)), true);
  assert.equal(containsFailed(f, w('comps', 'all', 'all', 5)), true);
  assert.equal(containsFailed(f, w('comps', 'all', 'platinum_plus', 7)), true);
  assert.equal(containsFailed(f, w('comps', 'all', 'emerald_plus', 4)), false, 'kuerzer');
  assert.equal(containsFailed(f, w('comps', 'all', 'diamond_plus', 7)), false, 'schmalere Raenge');
  assert.equal(containsFailed(f, w('comps', 'west', 'all', 7)), false, 'andere Regionen');
  assert.equal(containsFailed(f, w('items', 'all', 'all', 7)), false, 'andere Sorte');
  // Patchfall uebergreifend: ein Patch-Fenster, das dasselbe Fenster abdeckt, ist genauso teuer.
  assert.equal(containsFailed(f, w('comps', 'all', 'all', 5, '19.1c')), true);
  const laterEnd = { ...w('comps', 'all', 'all', 5), job: { ...w('comps', 'all', 'all', 5).job, windowEnd: '2026-12-08' } };
  assert.equal(containsFailed(f, laterEnd), false, 'endet frueher');
});

test('Kennung: Praefix je Job eindeutig, auch fuer 1 gegen 10', () => {
  const t1 = jobTag('ab12', 1);
  const t10 = jobTag('ab12', 10);
  assert.ok(!t10.startsWith(t1) && !t1.startsWith(t10));
  const sql = tagged(t1, 'rows', 'insert into x select 1');
  assert.ok(sql.startsWith(t1), 'Kennung steht ganz vorn (pg_stat_activity kuerzt nach 1 kB)');
  assert.match(sql, /^\/\* precompute:ab12:1:rows \*\/ insert/);
});

test('Fehlerklassen: Verbindung weg vs. Zeitgrenze der Anweisung', () => {
  for (const m of ['Query read timeout', 'Connection terminated unexpectedly', 'Client was closed and is not queryable',
    'terminating connection due to administrator command', 'read ECONNRESET']) {
    assert.equal(isConnectionLost(new Error(m)), true, m);
  }
  assert.equal(isConnectionLost(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })), false);
  for (const code of ['57P01', '57P02', '57P03', '08006', '08003']) {
    assert.equal(isConnectionLost(Object.assign(new Error('x'), { code })), true, code);
  }
  assert.equal(isConnectionLost(Object.assign(new Error('x'), { code: '57P04' })), false);
  assert.equal(isStatementTimeout(Object.assign(new Error('x'), { code: '57014' })), true);
  assert.equal(isStatementTimeout(new Error('duplicate key')), false);
});

function runner(work, outcomes, { conn = fakeConn(), connect, reconnectOn = true, budgetMs = 75 * 60_000, c = clock() } = {}) {
  const seen = [];
  const l = logs();
  const runJob = async (cn, x, tag) => {
    seen.push({ label: x.label, tag, conn: cn });
    const o = outcomes[x.label];
    if (typeof o === 'function') return o(cn);
    if (o instanceof Error) throw o;
    c.advance(1_000);
    return o ?? 'computed';
  };
  return runWork({
    work, conn, runJob, connect: connect ?? (async () => { throw new Error('kein connect erwartet'); }),
    log: l.log, sleep: c.sleep, now: c.now, runId: 'r1', budgetMs, startedAt: 0, reconnectOn,
  }).then(res => ({ ...res, seen, logs: l.lines }));
}

const stmtTimeout = () => Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });

test('Zeitgrenze bei einem Fenster: nur die Fenster, die es enthalten, fallen weg', async () => {
  const work = orderWork(plan());
  const res = await runner(work, { 'comps/all aktuell all 5d': stmtTimeout() });
  const ran = new Set(res.seen.map(s => s.label));
  assert.ok(!ran.has('comps/all aktuell all 6d') && !ran.has('comps/all aktuell all 7d'), 'enthaltende Fenster uebersprungen');
  assert.ok(ran.has('comps/all aktuell emerald_plus 7d'), 'schmalere Raenge laufen weiter');
  assert.ok(ran.has('comps/west aktuell all 7d'), 'andere Regionen laufen weiter');
  assert.equal(res.stats.comps.failed, 1);
  assert.equal(res.stats.comps.skipped, 2);
  assert.equal(res.stopReason, null);
  assert.equal(res.stats.items.computed, 35 + 42, 'alle Items gerechnet');
});

test(`${MAX_TIMEOUTS_IN_ROW} Zeitgrenzen in Folge halten an; eine blosse Bestaetigung setzt nicht zurueck`, async () => {
  // Eigene Regionen je Job: keiner enthaelt einen anderen, nur die Bremse wirkt.
  const work = [1, 2, 3, 4, 5].map(i => ({ ...w('comps', 'all', 'master_plus', i), regionsKey: `r${i}`, label: `job${i}` }));
  const res = await runner(work, {
    [work[0].label]: stmtTimeout(), [work[1].label]: 'confirmed', [work[2].label]: stmtTimeout(), [work[3].label]: stmtTimeout(),
  });
  assert.match(res.stopReason, /3 Zeitueberschreitungen in Folge/);
  assert.equal(res.stats.comps.skipped, 1);
  // Gegenprobe: eine echte Rechnung dazwischen setzt zurueck.
  const res2 = await runner(work, {
    [work[0].label]: stmtTimeout(), [work[1].label]: 'computed', [work[2].label]: stmtTimeout(), [work[3].label]: stmtTimeout(),
  });
  assert.equal(res2.stopReason, null);
});

test('Gesamtfrist: danach wird nur noch uebersprungen', async () => {
  const c = clock();
  const work = [w('items', 'all', 'all', 1), w('items', 'all', 'all', 2), w('items', 'all', 'all', 3)];
  const res = await runner(work, { [work[0].label]: () => { c.advance(80 * 60_000); return 'computed'; } }, { c });
  assert.match(res.stopReason, /Gesamtfrist 75 min/);
  assert.equal(res.stats.items.computed, 1);
  assert.equal(res.stats.items.skipped, 2);
});

// Verbindung geht bei Job „5d" verloren; die alte Abfrage laeuft noch und endet nach dem Abbruch.
function lostScenario({ newStart = 'S1', stillRunningPolls = 1, connectFails = false } = {}) {
  const old = fakeConn({ pid: 4904, serverStart: 'S1' });
  let polls = 0;
  const fresh = fakeConn({
    pid: 5000, serverStart: newStart, answers: [
      { match: /pg_cancel_backend|pg_terminate_backend/, reply: () => ({ rows: [{ ok: true }] }) },
      { match: /from pg_stat_activity/, reply: () => (polls++ < stillRunningPolls
        ? { rows: [{ pid: 4904, state: 'active', running_s: 215, wait_event_type: 'IO', wait_event: 'DataFileRead' }] }
        : { rows: [] }) },
    ],
  });
  let connects = 0;
  // Jede Neuverbindung sieht die alte Abfrage zunaechst noch laufen.
  const connect = async () => { connects++; polls = 0; if (connectFails) throw new Error('connect ETIMEDOUT'); return fresh; };
  return { old, fresh, connect, connects: () => connects };
}

const lostErr = (cn) => { cn.lost = true; throw new Error('Client was closed and is not queryable'); };

test('Verbindung weg (verdeckt als „Client was closed"): neu verbinden, alte Abfrage gezielt abbrechen, weiter', async () => {
  const s = lostScenario({ stillRunningPolls: 2 });
  const work = orderWork(plan());
  const res = await runner(work, { 'comps/all aktuell all 5d': lostErr }, { conn: s.old, connect: s.connect });
  assert.equal(s.connects(), 1);
  assert.equal(s.old.client.ended, true, 'alte Verbindung beendet');
  assert.equal(res.conn, s.fresh, 'weiter auf der neuen Verbindung');
  const after = res.seen.filter(x => x.conn === s.fresh);
  assert.ok(after.length > 0 && after.every(x => x.conn === s.fresh));
  assert.equal(res.reconnects, 1);
  assert.equal(res.stopReason, null);
  assert.equal(res.connBroken, false);
  const ran = new Set(res.seen.map(x => x.label));
  assert.ok(!ran.has('comps/all aktuell all 7d'), 'enthaltendes Fenster uebersprungen');
  assert.ok(ran.has('comps/west aktuell all 7d'));
  // Abbruch nur ueber pid + Kennung als Parameter, nie als Text im SQL.
  const lostTag = res.seen.find(x => x.label === 'comps/all aktuell all 5d').tag;
  const signals = s.fresh.calls.filter(q => /pg_(cancel|terminate)_backend/.test(q.text));
  assert.equal(signals.length, 1, 'ein Abbruch reicht');
  assert.match(signals[0].text, /pg_cancel_backend/);
  assert.match(signals[0].text, /pid = \$1 and state = 'active' and usename = current_user and left\(query, length\(\$2\)\) = \$2/);
  assert.deepEqual(signals[0].params, [4904, lostTag]);
  assert.ok(!signals[0].text.includes('precompute:'), 'Kennung nicht im SQL-Text (die Suche faende sich selbst)');
  assert.ok(s.fresh.calls.every(q => q.queryTimeout === RECOVER_QUERY_MS), 'eigene kurze Frist je Pruef-Abfrage');
  const finds = s.fresh.calls.filter(q => /from pg_stat_activity/.test(q.text) && !/_backend\(/.test(q.text));
  assert.ok(finds.length >= 2);
  for (const q of finds) {
    assert.match(q.text, /pid = \$1 and usename = current_user and left\(query, length\(\$2\)\) = \$2/, 'Suche nur ueber pid + Kennung');
    assert.deepEqual(q.params, [4904, lostTag]);
  }
  assert.ok(res.logs.some(m => /alte Abfrage \(pid 4904\): active, 215 s, wartet auf IO\/DataFileRead/.test(m)), 'Diagnosezeile');
  assert.ok(res.logs.some(m => /neu verbunden \(pid 5000\)/.test(m)));
});

test('Verlust nur an der Meldung erkennbar (Merker nicht gesetzt): trotzdem neu verbinden', async () => {
  const s = lostScenario();
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 5d': new Error('Client was closed and is not queryable') },
    { conn: s.old, connect: s.connect });
  assert.equal(s.connects(), 1);
  assert.equal(res.conn, s.fresh);
  assert.equal(res.stopReason, null);
});

test('Datenbank neu gestartet: anhalten, nichts mehr anfassen', async () => {
  const s = lostScenario({ newStart: 'S2' });
  const work = orderWork(plan());
  const res = await runner(work, { 'comps/all aktuell all 1d': lostErr }, { conn: s.old, connect: s.connect });
  assert.match(res.stopReason, /Datenbank neu gestartet \(seit S2\)/);
  assert.equal(res.connBroken, true, 'kein Aufraeumen nach Neustart');
  assert.equal(s.fresh.calls.filter(q => /pg_(cancel|terminate)/.test(q.text)).length, 0, 'auf neuer DB nichts abbrechen');
  assert.equal(res.stats.items.computed, 77, 'Items vorher fertig');
  assert.ok(res.stats.comps.skipped > 0);
});

test('Zweiter Verbindungsverlust: alte Abfrage noch abbrechen, dann anhalten', async () => {
  const s = lostScenario({ stillRunningPolls: 2 });
  const work = orderWork(plan());
  const res = await runner(work, { 'comps/all aktuell all 1d': lostErr, 'comps/all aktuell diamond_plus 1d': lostErr },
    { conn: s.old, connect: s.connect });
  assert.equal(s.connects(), 2, 'zweite Verbindung nur zum Abbrechen');
  assert.match(res.stopReason, /Verbindung erneut verloren/);
  assert.equal(res.connBroken, true, 'danach nichts mehr, auch kein Aufraeumen');
  const secondTag = res.seen.find(x => x.label === 'comps/all aktuell diamond_plus 1d').tag;
  assert.ok(s.fresh.calls.some(q => /pg_cancel_backend/.test(q.text) && q.params[1] === secondTag), 'zweite Abfrage abgebrochen');
  const after = res.seen.findIndex(x => x.label === 'comps/all aktuell diamond_plus 1d');
  assert.equal(after, res.seen.length - 1, 'kein Job nach dem zweiten Verlust');
});

test('Marker nach Neustart: schwere Comp-Fenster werden ausgelassen, der Rest laeuft', async () => {
  const c = clock();
  const l = logs();
  const work = orderWork(plan());
  const seen = [];
  const res = await runWork({
    work, conn: fakeConn(), runJob: async (cn, x) => { seen.push(x); return 'computed'; },
    connect: async () => { throw new Error('nein'); }, log: l.log, sleep: c.sleep, now: c.now,
    runId: 'r', budgetMs: 75 * 60_000, startedAt: 0, skipHeavy: true,
  });
  const heavy = work.filter(isHeavyJob).length;
  assert.ok(heavy > 0);
  assert.equal(res.heavySkipped, heavy);
  assert.ok(seen.every(x => !isHeavyJob(x)));
  assert.equal(seen.length, work.length - heavy);
  assert.equal(res.stats.comps.skipped, heavy);
  assert.ok(l.lines.some(m => /schwere Comp-Fenster ausgelassen/.test(m)));
  assert.equal(res.restarted, false);
  assert.equal(res.budgetHit, false);
});

test('Rueckgabe: Neustart gemeldet (restarted), Gesamtfrist gemeldet (budgetHit)', async () => {
  const s = lostScenario({ newStart: 'S2' });
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': lostErr }, { conn: s.old, connect: s.connect });
  assert.equal(res.restarted, true);
  const c = clock();
  const work = [w('items', 'all', 'all', 1)];
  // Letzter Job endet erst nach der Frist: auch dann kein Aufraeumen.
  const res2 = await runner(work, { [work[0].label]: () => { c.advance(76 * 60_000); return 'computed'; } }, { c });
  assert.equal(res2.stopReason, null);
  assert.equal(res2.budgetHit, true);
});

test('Alte Abfrage laeuft trotz Abbruch und Beenden weiter: anhalten', async () => {
  const s = lostScenario({ stillRunningPolls: 10_000 });
  const c = clock();
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 6d': lostErr }, { conn: s.old, connect: s.connect, c });
  assert.match(res.stopReason, /laeuft trotz Abbruch weiter/);
  const signals = s.fresh.calls.filter(q => /pg_(cancel|terminate)_backend/.test(q.text)).map(q => q.text.match(/pg_\w+_backend/)[0]);
  assert.deepEqual(signals, ['pg_cancel_backend', 'pg_terminate_backend'], 'erst abbrechen, dann beenden');
  assert.ok(c.now() >= RECOVER_PAUSE_MS + 2 * RECOVER_WAIT_MS, 'je 30 s nachgesehen');
});

test('Neu verbinden scheitert: sauber anhalten, kein Absturz', async () => {
  const s = lostScenario({ connectFails: true });
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': lostErr }, { conn: s.old, connect: s.connect });
  assert.match(res.stopReason, /neu verbinden gescheitert: connect ETIMEDOUT/);
  assert.equal(res.connBroken, true);
  assert.equal(res.conn, s.old);
});

test('Notschalter (PRECOMPUTE_RECONNECT=0 / PG_CLIENT_TIMEOUTS=0): anhalten wie vor dem 10.12.', async () => {
  const s = lostScenario();
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': new Error('Query read timeout') },
    { conn: s.old, connect: s.connect, reconnectOn: false });
  assert.equal(s.connects(), 0);
  assert.equal(res.stopReason, 'keine Antwort der Datenbank, Verbindung geschlossen');
  assert.equal(res.connBroken, true);
});

test('Wiederherstellung: alte Abfrage schon weg → nur neu verbinden', async () => {
  const old = fakeConn({ pid: 7 });
  const fresh = fakeConn({ pid: 8 });
  const c = clock();
  const l = logs();
  const r = await recoverConnection({ old, tag: jobTag('r', 3), connect: async () => fresh, log: l.log, sleep: c.sleep, now: c.now });
  assert.equal(r.conn, fresh);
  assert.equal(r.stop, undefined);
  assert.ok(l.lines.some(m => /nicht mehr auf dem Server/.test(m)));
  assert.equal(fresh.calls.filter(q => /pg_cancel/.test(q.text)).length, 0);
});

test('Waechter: Gesamtfrist + schwerster Job + Wiederherstellung bleiben unter der 90-min-Grenze der Unit', () => {
  const unit = readFileSync(resolve(ROOT, 'infra/hetzner/metastats-snapshot-publisher.service'), 'utf8');
  const line = unit.split(/\r?\n/).find(l => /precompute-comp-windows\.mjs/.test(l) && /ExecStartPre/.test(l));
  assert.ok(line, 'Vorab-Rechnung als ExecStartPre');
  const m = line.match(/timeout\s+(?:--\S+\s+)*(\d+)m\b/);
  assert.ok(m, `Frist in: ${line}`);
  const outerMs = Number(m[1]) * 60_000;
  const src = readFileSync(resolve(ROOT, 'scripts/precompute-comp-windows.mjs'), 'utf8');
  const num = re => Number(src.match(re)[1].replace(/_/g, ''));
  const budgetMin = num(/PRECOMPUTE_BUDGET_MIN\) \|\| (\d+)\)/);
  const statementMs = num(/const STATEMENT_MS = ([\d_]+);/);
  const queryMs = num(/const QUERY_MS = ([\d_]+);/);
  const connectQueryMs = num(/const CONNECT_QUERY_MS = ([\d_]+);/);
  const connectMs = num(/connectionTimeoutMillis: ([\d_]+),/);
  // Schwerster Job, kurz vor der Frist begonnen: Liste und Summen knapp unter
  // der Server-Grenze, dann eine stumme Anweisung bis zur Client-Frist.
  const jobMs = 2 * statementMs + queryMs;
  // Wiederherstellung: alte Verbindung beenden (<= 5 s), Pause, Verbinden
  // (Verbindungsaufbau + SET + Kennung), erste Suche, je Abbruch-Stufe
  // Suche + Signal + Wartezeit + letzte Suche + Takt.
  const reconnectMs = connectMs + 2 * connectQueryMs;
  const recoverMs = 5_000 + RECOVER_PAUSE_MS + reconnectMs + RECOVER_QUERY_MS
    + 2 * (3 * RECOVER_QUERY_MS + RECOVER_WAIT_MS + 2_000);
  const worst = budgetMin * 60_000 + jobMs + recoverMs;
  // Aufraeumen faellt nach der Frist weg (budgetHit), zaehlt hier also nicht.
  assert.ok(outerMs - worst >= 3 * 60_000, `nur ${((outerMs - worst) / 60_000).toFixed(1)} min Abstand zur Unit-Grenze`);
});

test('Neuverbinden scheitert, weil die DB hochfaehrt: als Neustart melden (11.12.2026 10:00 UTC blieb unvermerkt)', async () => {
  const s = lostScenario();
  const connect = async () => { throw new Error('the database system is not accepting connections'); };
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': lostErr }, { conn: s.old, connect });
  assert.equal(res.restarted, true, 'Marker muss geschrieben werden');
  assert.equal(res.connBroken, true);
  assert.match(res.stopReason, /neu verbinden gescheitert: the database system is not accepting connections/);
});

test('Neuverbinden scheitert aus anderem Grund (Zeitlimit): kein Neustart gemeldet', async () => {
  const s = lostScenario({ connectFails: true });
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': lostErr }, { conn: s.old, connect: s.connect });
  assert.equal(res.restarted, false);
  assert.match(res.stopReason, /neu verbinden gescheitert: connect ETIMEDOUT/);
});

test('Neustart-Meldungen beim Verbinden erkannt, normale Fehler nicht', () => {
  for (const m of ['the database system is not accepting connections', 'the database system is starting up',
    'the database system is in recovery mode', 'the database system is shutting down']) {
    assert.equal(looksLikeRestart(m), true, m);
  }
  for (const m of ['connect ETIMEDOUT', 'password authentication failed', 'too many connections', undefined]) {
    assert.equal(looksLikeRestart(m), false, String(m));
  }
});

test('Fehler der Box-Datenbank (e.box): kein Neuverbinden zu Supabase, Lauf geht weiter', async () => {
  const boxLost = () => { throw Object.assign(new Error('Connection terminated unexpectedly'), { box: true }); };
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 1d': boxLost });
  assert.equal(res.reconnects, 0);
  assert.equal(res.stopReason, null);
  assert.equal(res.connBroken, false, 'Supabase-Verbindung ist heil, Aufraeumen bleibt erlaubt');
  assert.equal(res.stats.comps.failed, 1);
});

test('Zeitgrenze auf der Box (e.box + 57014): Fenster, die es enthalten, fallen weg', async () => {
  const boxTimeout = () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014', box: true }); };
  const res = await runner(orderWork(plan()), { 'comps/all aktuell all 5d': boxTimeout });
  assert.ok(res.seen.every(x => x.label !== 'comps/all aktuell all 6d'), '6d enthaelt 5d');
  assert.equal(res.reconnects, 0);
});

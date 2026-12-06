// Live-Abruf mit Wiederholung (live-probe.mjs) gegen nachgebaute Antworten:
// kein Netz, keine echte Zeit. Geprueft wird vor allem, dass Zeitlimit und
// Netzfehler wiederholt werden (Vorfall 03.12.2026), 503 aber sofort als
// Key-Fehler endet und fremde Fehler nicht verschluckt werden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeLive, PROBE_BUDGET_MS } from './live-probe.mjs';
import { DeployError } from './vercel-deploy.mjs';

const LABEL = '/api/summoner?name=Caps%231337&region=euw1';
const PAUSE = 10_000;

const netErr = (code, msg = `connect ${code}`) => Object.assign(new Error(msg), { code });
const timeout = () => netErr('ETIMEDOUT', 'Request timeout');

// Jeder Eintrag ist entweder eine HTTP-Zahl oder ein Fehler, den der Abruf wirft.
function run(script, opts = {}) {
  const clock = { t: 0 };
  const calls = { requests: 0, sleeps: [], logs: [] };
  const promise = probeLive({
    request: async () => {
      const step = script[Math.min(calls.requests, script.length - 1)];
      calls.requests++;
      if (step instanceof Error) throw step;
      return { status: step, text: async () => `body ${step}` };
    },
    sleep: async (ms) => { calls.sleeps.push(ms); clock.t += ms; },
    now: () => clock.t,
    log: (m) => calls.logs.push(m),
    pauseMs: PAUSE,
    label: LABEL,
    ...opts,
  });
  return { promise, calls };
}

test('Zeitlimit, dann 200 → fertig nach 2 Abrufen und 1 Pause', async () => {
  const { promise, calls } = run([timeout(), 200]);
  await promise;
  assert.equal(calls.requests, 2);
  assert.deepEqual(calls.sleeps, [PAUSE]);
  assert.equal(calls.logs.length, 1);
  assert.match(calls.logs[0], /Zeitlimit/);
  assert.match(calls.logs[0], /Versuch 2\/3/);
});

test('ECONNRESET, Zeitlimit, dann 200 → fertig nach 3 Abrufen', async () => {
  const { promise, calls } = run([netErr('ECONNRESET'), timeout(), 200]);
  await promise;
  assert.equal(calls.requests, 3);
  assert.equal(calls.sleeps.length, 2);
  assert.equal(calls.logs.length, 2);
  assert.match(calls.logs[0], /Netzfehler ECONNRESET/);
});

test('dreimal Zeitlimit → DeployError unknown nach 3 Abrufen und 2 Pausen', async () => {
  const { promise, calls } = run([timeout(), timeout(), timeout()]);
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof DeployError);
    assert.equal(err.deployPhase, 'unknown');
    assert.match(err.message, /ohne Antwort nach 3 Versuchen: Zeitlimit/);
    assert.ok(err.message.includes(LABEL));
    return true;
  });
  assert.equal(calls.requests, 3);
  assert.equal(calls.sleeps.length, 2);
});

test('503 → sofort stale-key nach 1 Abruf, keine Pause', async () => {
  const { promise, calls } = run([503, 200]);
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof DeployError);
    assert.equal(err.deployPhase, 'stale-key');
    assert.match(err.message, /HTTP 503: body 503/);
    return true;
  });
  assert.equal(calls.requests, 1);
  assert.equal(calls.sleeps.length, 0);
});

test('dreimal 429 → DeployError unknown nach 3 Abrufen', async () => {
  const { promise, calls } = run([429, 429, 429]);
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof DeployError);
    assert.equal(err.deployPhase, 'unknown');
    assert.match(err.message, /nach 3 Versuchen: HTTP 429/);
    return true;
  });
  assert.equal(calls.requests, 3);
  assert.equal(calls.sleeps.length, 2);
});

test('TypeError → sofort weitergeworfen, kein zweiter Abruf', async () => {
  const boom = new TypeError('x is not a function');
  const { promise, calls } = run([boom, 200]);
  await assert.rejects(promise, (err) => err === boom);
  assert.equal(calls.requests, 1);
  assert.equal(calls.sleeps.length, 0);
});

test('500, 502, 504 werden wiederholt; danach 200', async () => {
  for (const s of [500, 502, 504]) {
    const { promise, calls } = run([s, 200]);
    await promise;
    assert.equal(calls.requests, 2, `HTTP ${s}`);
  }
});

test('alle Netzfehler-Codes werden wiederholt, ein unbekannter Code nicht', async () => {
  for (const code of ['ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH']) {
    const { promise, calls } = run([netErr(code), 200]);
    await promise;
    assert.equal(calls.requests, 2, code);
  }
  const odd = netErr('ERR_SOMETHING_ELSE');
  const { promise, calls } = run([odd, 200]);
  await assert.rejects(promise, (err) => err === odd);
  assert.equal(calls.requests, 1);
});

test('andere HTTP-Antwort (404) → sofort unknown wie bisher', async () => {
  const { promise, calls } = run([404, 200]);
  await assert.rejects(promise, (err) => err instanceof DeployError && err.deployPhase === 'unknown' && /HTTP 404/.test(err.message));
  assert.equal(calls.requests, 1);
});

test('Gesamtdeckel: eine Pause, die ihn reissen wuerde, findet nicht statt', async () => {
  const { promise, calls } = run([timeout(), 200], { pauseMs: PROBE_BUDGET_MS });
  await assert.rejects(promise, (err) => /nach 1 Versuch: Zeitlimit/.test(err.message));
  assert.equal(calls.requests, 1);
  assert.equal(calls.sleeps.length, 0);
});

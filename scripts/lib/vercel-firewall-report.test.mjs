import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  asnOf, ruleAsns, ruleUserAgent, blockingRules, judgeRule, judgeOwn, overall, visitsLine,
} from './vercel-firewall-report.mjs';

const CONF = JSON.parse(readFileSync(new URL('../../infra/vercel/firewall.json', import.meta.url), 'utf8'));
const DC = CONF.rules.find((r) => r.name === 'Rechenzentren Pruefseite');
const GTT = CONF.rules.find((r) => r.name === 'GTT-Abrufer');

test('asnOf: Nummer aus dem Label, sonst null', () => {
  assert.equal(asnOf({ label: 'GTT Communications Inc. (3257)' }), '3257');
  assert.equal(asnOf({ value: 'Tencent Building, Kejizhongyi Avenue (132203)' }), '132203');
  assert.equal(asnOf({ label: 'ohne Nummer' }), null);
  assert.equal(asnOf(undefined), null);
});

test('ruleAsns/ruleUserAgent aus firewall.json', () => {
  assert.deepEqual([...ruleAsns(DC)].sort(), ['132203', '136907', '45090', '45102', '55990']);
  assert.equal(ruleUserAgent(DC), null);
  assert.deepEqual([...ruleAsns(GTT)].sort(), ['2914', '3257']);
  assert.match(ruleUserAgent(GTT), /Chrome\/145\.0\.0\.0/);
});

test('blockingRules: nur aktive challenge/deny', () => {
  const live = { rules: [
    { name: 'a', active: true, action: { mitigate: { action: 'challenge' } } },
    { name: 'b', active: false, action: { mitigate: { action: 'deny' } } },
    { name: 'c', active: true, action: { mitigate: { action: 'bypass' } } },
    { name: 'd', active: true, action: { mitigate: { action: 'deny' } } },
  ] };
  assert.deepEqual(blockingRules(live).map((r) => r.name), ['a', 'd']);
  assert.deepEqual(blockingRules({}), []);
});

test('judgeRule: ROT bei fremdem Netz, GELB wenn Programme durchkommen, sonst GRUEN', () => {
  const expectedAsns = new Set(['132203']);
  const inside = [{ label: 'Tencent (132203)', total: 500 }];
  // gruen: nur Zielnetz, kaum durchgelassen
  let r = judgeRule({ name: 'x', expectedAsns, hitAsnRows: inside, effectStats: { challenge: 500, allow: 10 } });
  assert.equal(r.level, 'gruen');
  // rot: Telekom in den Treffern
  r = judgeRule({ name: 'x', expectedAsns, hitAsnRows: [...inside, { label: 'Deutsche Telekom AG (3320)', total: 3 }], effectStats: { challenge: 500 } });
  assert.equal(r.level, 'rot');
  assert.match(r.lines[0], /3320/);
  // gelb: 40 % durchgelassen
  r = judgeRule({ name: 'x', expectedAsns, hitAsnRows: inside, effectStats: { challenge: 300, allow: 200 } });
  assert.equal(r.level, 'gelb');
  // zu wenig Daten: kein gelb
  r = judgeRule({ name: 'x', expectedAsns, hitAsnRows: [], effectStats: { challenge: 5, allow: 5 } });
  assert.equal(r.level, 'gruen');
  // rot schlaegt gelb
  r = judgeRule({ name: 'x', expectedAsns, hitAsnRows: [{ label: 'Fremd (1)', total: 1 }], effectStats: { challenge: 100, allow: 100 } });
  assert.equal(r.level, 'rot');
});

test('judgeOwn: System-Regeln zaehlen nicht, eigene Regel bei eigenem Abruf = ROT', () => {
  assert.equal(judgeOwn([{ label: 'eigene', ruleRows: [{ value: 'DDoS Mitigation', total: 87 }] }]).level, 'gruen');
  assert.equal(judgeOwn([{ label: 'eigene', ruleRows: [] }]).level, 'gruen');
  const r = judgeOwn([{ label: 'eigene (challenge)', ruleRows: [{ value: 'Rechenzentren Pruefseite', total: 2 }] }]);
  assert.equal(r.level, 'rot');
  assert.match(r.lines[0], /Rechenzentren Pruefseite=2/);
});

test('overall: schlimmste Stufe', () => {
  assert.equal(overall([]), 'gruen');
  assert.equal(overall([{ level: 'gruen' }, { level: 'gelb' }]), 'gelb');
  assert.equal(overall([{ level: 'gelb' }, { level: 'rot' }, { level: 'gruen' }]), 'rot');
});

test('visitsLine: Tiefstwert der Tage vor dem Start, Pfeil darunter', () => {
  const rows = [
    { timestamp: '2026-12-14T00:00:00.000Z', visitors: 425 },
    { timestamp: '2026-12-15T00:00:00.000Z', visitors: 354 },
    { timestamp: '2026-12-16T00:00:00.000Z', visitors: 310 },
    { timestamp: '2026-12-17T00:00:00.000Z', visitors: 400 },
  ];
  const line = visitsLine(rows, '2026-12-16T18:00:00Z', '2026-12-18T09:00:00Z');
  assert.match(line, /Tiefstwert davor 354/);
  assert.match(line, /12-16 310↓/);
  assert.match(line, /12-17 400(?!↓)/);
  // laufender Tag: kein Pfeil, auch wenn (noch) niedrig
  assert.match(visitsLine(rows, '2026-12-16T18:00:00Z', '2026-12-16T20:00:00Z'), /12-16 310 \(laeuft\)/);
  assert.match(visitsLine([], '2026-12-16T18:00:00Z'), /Tiefstwert davor —/);
});

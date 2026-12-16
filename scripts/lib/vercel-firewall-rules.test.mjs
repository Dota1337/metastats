import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  resolveRules, BOX_IP_PLACEHOLDER, managedRulesWanted, managedRulesDrift, isEscalation, orderMatches, firewallReminders,
  ruleAction, isRuleEscalation, panicPatches,
} from './vercel-firewall-rules.mjs';
import { boxHost } from './box-host.mjs';

const CONF = JSON.parse(readFileSync(new URL('../../infra/vercel/firewall.json', import.meta.url), 'utf8'));
const IP = '203.0.113.9';

/** Alle Bedingungen aller Regeln, unabhaengig von der Schluesselreihenfolge im JSON. */
function conditions(rules) {
  return rules.flatMap((r) => (r.conditionGroup ?? []).flatMap((g) => g.conditions ?? []));
}

test('firewall.json: IP-Bedingungen nur als Platzhalter, keine feste Adresse', () => {
  const ip = conditions(CONF.rules).filter((c) => c.type === 'ip_address');
  assert.ok(ip.length >= 13, `nur ${ip.length} Box-Ausnahmen`);
  for (const c of ip) assert.equal(c.value, BOX_IP_PLACEHOLDER, JSON.stringify(c));
  // Auch ausserhalb von conditions (z. B. _comment) keine IPv4. Browser-Kennungen
  // („Chrome/145.0.0.0") sehen aus wie eine Adresse und werden vorher entfernt —
  // ohne ihr Anhaengsel waeren sie aber keine Kennung, also kein Versteck.
  const scrubbed = JSON.parse(JSON.stringify(CONF));
  for (const c of conditions(scrubbed.rules).filter((x) => x.type === 'user_agent')) {
    assert.match(c.value, /^[A-Za-z]/, `Kennung beginnt mit Ziffer: ${c.value}`);
    c.value = 'UA';
  }
  assert.ok(!/\b\d{1,3}(\.\d{1,3}){3}\b/.test(JSON.stringify(scrubbed)), 'feste IPv4 in firewall.json');
});

test('firewall.json: Reihenfolge — Durchlass nach allen Beobachtungs-/429-Regeln, vor allen Pruefseiten', () => {
  const kinds = CONF.rules.map((r) => ({ name: r.name, a: ruleAction(r) }));
  const pos = (pred) => kinds.flatMap((k, i) => (pred(k.a) ? [i] : []));
  const bypass = pos((a) => a === 'bypass');
  const before = pos((a) => a === 'log' || a === 'rate_limit');
  const blocking = pos((a) => a === 'challenge' || a === 'deny');
  assert.equal(bypass.length, 1, 'genau ein Durchlass');
  assert.ok(blocking.length >= 1, 'keine Pruefseiten-Regel');
  for (const i of before) assert.ok(i < bypass[0], `${kinds[i].name} steht nach dem Durchlass`);
  for (const i of blocking) assert.ok(i > bypass[0], `${kinds[i].name} steht vor dem Durchlass`);
});

test('firewall.json: Beschreibungen hoechstens 256 Zeichen (Vercel lehnt laengere ab, gemessen 16.12.2026)', () => {
  for (const r of CONF.rules) assert.ok((r.description ?? '').length <= 256, `${r.name}: ${r.description.length} Zeichen — Details ins lokale Feld grund`);
});

test('firewall.json: Pruefseiten-Regeln haben pruefen_ab, GTT exakt auf die Windows-Kennung', () => {
  for (const r of CONF.rules.filter((x) => ['challenge', 'deny'].includes(ruleAction(x)))) {
    assert.match(r.pruefen_ab ?? '', /^\d{4}-\d{2}-\d{2}$/, r.name);
  }
  const gtt = CONF.rules.find((r) => r.name === 'GTT-Abrufer');
  const ua = conditions([gtt]).find((c) => c.type === 'user_agent');
  assert.equal(ua.op, 'eq');
  assert.match(ua.value, /Windows NT 10\.0.*Chrome\/145\.0\.0\.0 Safari\/537\.36$/);
  // Eigene Netze nie in einer Pruefseiten-Regel: Hetzner (Box), Microsoft (GitHub),
  // Amazon (Vercel-Selbstabrufe), Telekom (Arbeits-PC), Google (Suche + Discord).
  const own = ['24940', '8075', '16509', '14618', '3320', '15169', '396982'];
  for (const r of CONF.rules.filter((x) => ['challenge', 'deny'].includes(ruleAction(x)))) {
    for (const c of conditions([r]).filter((x) => x.type === 'geo_as_number')) {
      for (const n of own) assert.ok(!c.value.includes(n), `${r.name} trifft eigenes Netz ${n}`);
    }
  }
});

test('firewall.json: Durchlass laesst Box, Companion und Crons durch', () => {
  const pass = CONF.rules.find((r) => ruleAction(r) === 'bypass');
  const conds = conditions([pass]);
  assert.ok(conds.some((c) => c.type === 'ip_address' && c.value === BOX_IP_PLACEHOLDER));
  for (const p of ['/api/companion/', '/api/cron/', '/api/tft/positions/submit']) {
    assert.ok(conds.some((c) => c.type === 'path' && c.value === p), p);
  }
  assert.ok(conds.some((c) => c.type === 'user_agent' && c.op === 'sub' && c.value === 'metastats-companion'));
});

test('firewall.json: Netz-Nummern nur Ziffern als Text, hoechstens 75 je Bedingung', () => {
  const asn = conditions(CONF.rules).filter((c) => c.type === 'geo_as_number');
  assert.ok(asn.length >= 1);
  for (const c of asn) {
    assert.equal(c.op, 'inc');
    assert.ok(Array.isArray(c.value) && c.value.length <= 75);
    for (const v of c.value) assert.match(v, /^\d+$/);
  }
});

test('managedRulesWanted: aus = nur active:false, an = active + action; pruefen_ab geht nie mit', () => {
  const w = managedRulesWanted({ managedRules: {
    bot_protection: { active: true, action: 'log', pruefen_ab: '2026-12-19', grund: 'x' },
    ai_bots: { active: false, action: 'deny' },
  } });
  assert.deepEqual(w, { bot_protection: { active: true, action: 'log' }, ai_bots: { active: false } });
  assert.deepEqual(managedRulesWanted({}), {});
});

test('managedRulesDrift: fehlt live = aus, action nur bei active, nur-live nur wenn an', () => {
  const want = { bot_protection: { active: true, action: 'log' }, ai_bots: { active: false } };
  // live ganz ohne managedRules (Stand 12.12.2026)
  let r = managedRulesDrift(want, undefined);
  assert.deepEqual(r.drift.map((d) => d.id), ['bot_protection']);
  assert.deepEqual(r.drift[0].have, { active: false });
  assert.deepEqual(r.liveOnly, []);
  // gleich: ai_bots live aus mit anderer action zaehlt nicht
  r = managedRulesDrift(want, {
    bot_protection: { active: true, action: 'log', updatedAt: 'x' },
    ai_bots: { active: false, action: 'deny' },
    owasp: { active: false, action: 'log' },
  });
  assert.deepEqual(r.drift, []);
  assert.deepEqual(r.liveOnly, []);
  // andere action, und ein live aktives Regelset, das die Datei nicht kennt
  r = managedRulesDrift(want, { bot_protection: { active: true, action: 'challenge' }, owasp: { active: true, action: 'log' } });
  assert.deepEqual(r.drift.map((d) => d.id), ['bot_protection']);
  assert.deepEqual(r.liveOnly, ['owasp']);
});

test('isEscalation: nur schaerfer als live', () => {
  assert.equal(isEscalation({ active: true, action: 'log' }, { active: false }), false);
  assert.equal(isEscalation({ active: true, action: 'challenge' }, { active: true, action: 'log' }), true);
  assert.equal(isEscalation({ active: true, action: 'challenge' }, { active: false }), true);
  assert.equal(isEscalation({ active: true, action: 'log' }, { active: true, action: 'challenge' }), false);
  assert.equal(isEscalation({ active: false }, { active: true, action: 'challenge' }), false);
});

const R = (action, active = true) => ({ name: action, active, action: { mitigate: { action, rateLimit: null } } });

test('ruleAction + isRuleEscalation: nur Schritte hin zu challenge/deny', () => {
  assert.equal(ruleAction(undefined), 'aus');
  assert.equal(ruleAction(R('challenge', false)), 'aus');
  assert.equal(ruleAction(R('bypass')), 'bypass');
  assert.equal(isRuleEscalation(R('challenge'), undefined), true);
  assert.equal(isRuleEscalation(R('challenge'), R('log')), true);
  assert.equal(isRuleEscalation(R('challenge'), R('challenge', false)), true);
  assert.equal(isRuleEscalation(R('deny'), R('challenge')), true);
  assert.equal(isRuleEscalation(R('challenge'), R('challenge')), false);
  assert.equal(isRuleEscalation(R('log'), R('challenge')), false);
  assert.equal(isRuleEscalation(R('bypass'), undefined), false);
  assert.equal(isRuleEscalation(R('challenge', false), undefined), false);
});

test('panicPatches: jede scharfe Regel und jedes scharfe Regelset auf log, mit Live-Inhalt', () => {
  const live = {
    rules: [
      { id: 'r1', name: 'Rechenzentren Pruefseite', description: 'd', active: true, conditionGroup: [{ conditions: [{ type: 'geo_as_number', op: 'inc', value: ['1'] }] }], action: { mitigate: { action: 'challenge', rateLimit: null, actionDuration: null, redirect: null } } },
      { id: 'r2', name: 'Durchlass', active: true, action: { mitigate: { action: 'bypass' } } },
      { id: 'r3', name: 'Riot 429', active: true, action: { mitigate: { action: 'rate_limit', rateLimit: { action: 'rate_limit' } } } },
      { id: 'r4', name: 'aus', active: false, action: { mitigate: { action: 'deny' } } },
      { id: 'r5', name: 'Sperre', active: true, action: { mitigate: { action: 'deny' } } },
    ],
    managedRules: { bot_protection: { active: true, action: 'challenge' }, owasp: { active: true, action: 'log' }, ai_bots: { active: false, action: 'deny' } },
  };
  const p = panicPatches(live);
  assert.deepEqual(p.map((x) => x.label), ['Rechenzentren Pruefseite', 'Sperre', 'Bot Protection']);
  const r1 = p[0].body;
  assert.equal(r1.action, 'rules.update');
  assert.equal(r1.id, 'r1');
  assert.equal(r1.value.action.mitigate.action, 'log');
  assert.deepEqual(r1.value.conditionGroup, live.rules[0].conditionGroup);
  assert.equal(live.rules[0].action.mitigate.action, 'challenge', 'Live-Objekt unveraendert');
  assert.deepEqual(p[2].body, { action: 'managedRules.update', id: 'bot_protection', value: { active: true, action: 'log' } });
  assert.deepEqual(panicPatches({}), []);
});

test('vercel-firewall.mjs --notaus: steht vor dem Einlesen der Box-Adresse', () => {
  const src = readFileSync(new URL('../vercel-firewall.mjs', import.meta.url), 'utf8');
  const notaus = src.indexOf("if (mode === 'notaus')");
  assert.ok(notaus > 0);
  assert.ok(notaus < src.indexOf('boxHost(localEnv())'), '--notaus haengt an der Box-Adresse');
  assert.ok(notaus < src.indexOf('resolveRules(CONF'), '--notaus haengt an den Platzhaltern');
});

test('orderMatches: nur gemeinsame Namen, Abfolge zaehlt', () => {
  assert.equal(orderMatches(['a', 'b', 'c'], ['a', 'b', 'c']), true);
  assert.equal(orderMatches(['a', 'b', 'c'], ['a', 'x', 'b']), true); // c fehlt live, x nur live
  assert.equal(orderMatches(['a', 'b', 'c'], ['c', 'a', 'b']), false);
});

test('firewallReminders: faellig ab pruefen_ab, Regelsets mit Klarnamen', () => {
  const conf = {
    managedRules: { bot_protection: { active: true, action: 'log', pruefen_ab: '2026-12-19' } },
    rules: [{ name: 'Rechenzentren Beobachtung', pruefen_ab: '2026-12-19' }, { name: 'ohne Datum' }],
  };
  assert.deepEqual(firewallReminders(conf, '2026-12-18'), []);
  assert.deepEqual(firewallReminders(conf, '2026-12-19'), [
    { name: 'Bot Protection', faellig_seit: '2026-12-19' },
    { name: 'Rechenzentren Beobachtung', faellig_seit: '2026-12-19' },
  ]);
});

test('vercel-firewall.mjs --remind: ohne Box-Adresse, ohne Vercel, Exit 0', () => {
  const script = fileURLToPath(new URL('../vercel-firewall.mjs', import.meta.url));
  const env = { ...process.env };
  delete env.HETZNER_HOST;
  delete env.HETZNER_REFRESH_URL;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [script, '--remind'], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - t0 < 10_000, 'dauerte zu lange — ruft --remind die Vercel-API?');
  assert.ok(!/Firewall wie|weichen ab|Box-Adresse/.test(r.stdout + r.stderr), r.stdout + r.stderr);
});

test('resolveRules setzt die Adresse in jede Ausnahme ein und laesst sonst alles gleich', () => {
  const rules = resolveRules(CONF, IP);
  const out = JSON.stringify(rules);
  assert.ok(!out.includes(BOX_IP_PLACEHOLDER));
  assert.equal(out.split(`"value":"${IP}"`).length - 1, (JSON.stringify(CONF.rules).split(BOX_IP_PLACEHOLDER).length - 1));
  assert.equal(rules.length, CONF.rules.length);
  assert.deepEqual(rules.map((r) => r.name), CONF.rules.map((r) => r.name));
});

test('resolveRules bricht ohne gueltige IP ab und nennt den Wert nicht', () => {
  for (const bad of [undefined, null, '', 'box.example', '999.1.1.1']) {
    assert.throws(() => resolveRules(CONF, bad), (err) => {
      assert.match(err.message, /Box-Adresse fehlt/);
      if (bad) assert.ok(!err.message.includes(bad));
      return true;
    });
  }
});

test('resolveRules bricht bei unbekanntem Platzhalter ab', () => {
  const conf = { rules: [{ name: 'x', value: '${ANDERES}' }] };
  assert.throws(() => resolveRules(conf, IP), /unbekannten Platzhalter/);
});

test('boxHost: HETZNER_HOST vor URL, kaputte URL ohne Wurf, kein Rueckfall', () => {
  assert.equal(boxHost({ HETZNER_HOST: IP, HETZNER_REFRESH_URL: 'https://198.51.100.1:8443' }), IP);
  assert.equal(boxHost({ HETZNER_REFRESH_URL: `https://${IP}:8443/` }), IP);
  assert.equal(boxHost({ HETZNER_REFRESH_URL: 'kein url' }), null);
  assert.equal(boxHost({}), null);
});

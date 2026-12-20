import test from 'node:test';
import assert from 'node:assert/strict';
import { createLadderCounter, ladderStep, LADDER_PARTS, PART_ORDER, placeOf, LADDER_FILLING_MS, topPercent } from './tft-ladder-place.mjs';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const RUNNING = NOW - LADDER_FILLING_MS - 1;
const STEPS = PART_ORDER.flatMap(p => LADDER_PARTS[p]);
const partOf = (step) => PART_ORDER.find(p => LADDER_PARTS[p].includes(step));

function build(players, over = {}) {
  return PART_ORDER.map(part => {
    const c = createLadderCounter(part);
    for (const p of players) if (partOf(ladderStep(p.tier, p.rank)) === part) c.add(p);
    const { players: n, counts } = c.result();
    return { part, set_number: 42, players: n, counts, counted_at: new Date(NOW - 3_600_000).toISOString(), ...(over[part] ?? {}) };
  });
}
// So kommen die Zeilen aus der Datenbank: nur die eigene Stufe, in den anderen Teilen null.
const rows = (parts, step) => parts.map(({ counts, ...p }) => ({ ...p, step: counts[step] ?? null }));
const ask = (parts, p, setStartMs = RUNNING) => placeOf({ parts: rows(parts, ladderStep(p.tier, p.rank)), ...p, setNumber: 42, setStartMs, now: NOW });

let seed = 7;
const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const PLAYERS = Array.from({ length: 4000 }, () => {
  const step = STEPS[rnd(STEPS.length)];
  const [tier, rank = 'I'] = step.split('_');
  return { tier, rank, lp: rnd(partOf(step) === 'apex' ? 1500 : 100) };
});

test('Platz gleicht der vollstaendig sortierten Liste, Gleichstand teilt den Platz', () => {
  const parts = build(PLAYERS);
  const key = (p) => STEPS.indexOf(ladderStep(p.tier, p.rank));
  for (const p of PLAYERS.slice(0, 600)) {
    const better = PLAYERS.filter(q => key(q) < key(p) || (key(q) === key(p) && q.lp > p.lp)).length;
    assert.deepEqual(ask(parts, p), { place: better + 1, total: PLAYERS.length }, JSON.stringify(p));
  }
});

test('LP zwischen, ueber und unter den gezaehlten Werten', () => {
  const parts = build([{ tier: 'GOLD', rank: 'II', lp: 80 }, { tier: 'GOLD', rank: 'II', lp: 40 }, { tier: 'MASTER', lp: 10 }]);
  const at = (lp) => ask(parts, { tier: 'GOLD', rank: 'II', lp }).place;
  assert.deepEqual([at(90), at(80), at(60), at(40), at(5)], [2, 2, 3, 3, 4]);
  // Stufe ohne einen einzigen gezaehlten Spieler.
  assert.deepEqual(ask(parts, { tier: 'IRON', rank: 'IV', lp: 0 }), { place: 4, total: 4 });
});

test('fehlende, alte oder fremde Teile: kein falscher Platz', () => {
  const gold = { tier: 'GOLD', rank: 'I', lp: 10 };
  const master = { tier: 'MASTER', rank: 'I', lp: 10 };
  const old = (h) => ({ counted_at: new Date(NOW - h * 3_600_000).toISOString() });
  const ok = build(PLAYERS);
  assert.equal(ask(ok.filter(p => p.part !== 'high'), gold), null);
  assert.equal(ask(build(PLAYERS, { high: old(21) }), gold), null);
  assert.equal(ask(build(PLAYERS, { apex: old(7) }), master), null);
  assert.equal(ask(build(PLAYERS, { high: { set_number: 41 } }), gold), null);
  // Nur die Summe fehlt: Platz ja, Anteil nein.
  const noLow = ask(build(PLAYERS, { low: old(21) }), master);
  assert.equal(noLow.total, null);
  assert.equal(noLow.place, ask(ok, master).place);
  assert.equal(ask(ok, { tier: null, rank: null, lp: null }), null);
  assert.equal(ask(ok, { tier: 'GOLD', rank: 'V', lp: 3 }), null);
});

test('Anfang eines Sets: unter Master kein Platz, Master ohne Gesamtzahl', () => {
  // Nachgestellt 20.12.2026: kurz nach dem Start waere Diamant IV „Platz 1 von 5.003“.
  const parts = build(PLAYERS);
  const diamond = { tier: 'DIAMOND', rank: 'IV', lp: 20 };
  const master = { tier: 'MASTER', rank: 'I', lp: 10 };
  const place = ask(parts, master).place;
  for (const start of [null, NOW - 3_600_000, NOW - LADDER_FILLING_MS + 1]) {
    assert.equal(ask(parts, diamond, start), null);
    assert.deepEqual(ask(parts, master, start), { place, total: null });
  }
  assert.ok(ask(parts, diamond, NOW - LADDER_FILLING_MS).place > place);
  assert.deepEqual(ask(build([]), { tier: 'IRON', rank: 'II', lp: 20 }), { place: 1, total: 1 });
});

test('Zaehler nimmt nur Stufen seines Teils', () => {
  const c = createLadderCounter('high');
  assert.equal(c.add({ tier: 'PLATINUM', rank: 'I', lp: 5 }), false);
  assert.equal(c.add({ tier: 'DIAMOND', rank: 'I' }), false);
  assert.equal(c.add({ tier: 'DIAMOND', rank: 'I', lp: 0 }), true);
  assert.equal(c.result().players, 1);
});

test('Anteil nie 0, hoechstens 100', () => {
  assert.deepEqual(
    [[3204, 429254], [1, 429254], [300, 429254], [50, 2000], [1234, 10000], [10, 10], [1, 100]].map(([p, n]) => topPercent(p, n)),
    [0.7, 0.01, 0.07, 2.5, 12, 100, 1],
  );
});

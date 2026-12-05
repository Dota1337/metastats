// Tests fuer den Rueckfall der Aufsteiger-Seite am Set-Start (05.12.2026):
// wann eine Region auf „die besten 500" umschaltet, wie „alle Regionen"
// global entscheidet und wie der Sammler ganze Divisionen nachholt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  queryRisingCandidates, risingRegionMode, RISING_FALLBACK_MIN_APEX, RISING_FALLBACK_TOP, RISING_LIMIT,
} from './tft-rising.mjs';
import { fetchLowerDivisions, LOWER_TIERS } from './tft-league-entries.mjs';

// Gefälschte DB: beantwortet die Modus-Abfrage mit `apex`, die Kandidaten-
// Abfrage je nach Modus (erkennbar an rank() … rk <= $5) mit n Zeilen.
function fakePool({ apex = 0, endDay = '2026-12-05', apexRows = 0, topRows = 0 } = {}) {
  const calls = [];
  const row = (i) => ({
    puuid: `p${i}`, region: 'euw1', start_day: '2026-12-04', end_day: endDay,
    start_tier: 'PLATINUM', start_rank: 'II', start_lp: 10, end_tier: 'EMERALD', end_rank: 'IV', end_lp: 20,
    lp_change: 410, games: 12, start_at: '2026-12-04T04:30:00Z', end_at: '2026-12-05T04:30:00Z',
  });
  return {
    calls,
    async query(sql, params) {
      if (/SELECT e\.end_day/.test(sql)) {
        calls.push({ kind: 'mode', params });
        return { rows: [{ end_day: endDay, apex }] };
      }
      const top = /rk <= \$5/.test(sql);
      calls.push({ kind: top ? 'top' : 'apex', params });
      const n = Math.min(top ? topRows : apexRows, params[3]);
      return { rows: Array.from({ length: n }, (_, i) => row(i)) };
    },
  };
}

test('Grenzen wie freigegeben: < 20 Master+, beste 500', () => {
  assert.equal(RISING_FALLBACK_MIN_APEX, 20);
  assert.equal(RISING_FALLBACK_MIN_APEX, RISING_LIMIT);
  assert.equal(RISING_FALLBACK_TOP, 500);
});

test('Region: 19 Master+ → beste 500, 20 Master+ → Master+, ohne Endtag → Master+', async () => {
  assert.equal(await risingRegionMode(fakePool({ apex: 0 }), { setNumber: 19, region: 'euw1' }), 'top');
  assert.equal(await risingRegionMode(fakePool({ apex: 19 }), { setNumber: 19, region: 'euw1' }), 'top');
  assert.equal(await risingRegionMode(fakePool({ apex: 20 }), { setNumber: 19, region: 'euw1' }), 'apex');
  assert.equal(await risingRegionMode(fakePool({ endDay: null }), { setNumber: 19, region: 'euw1' }), 'apex');
});

test('Einzelregion im Rueckfall fragt mit den besten 500 ab', async () => {
  const pool = fakePool({ apex: 3, topRows: 7 });
  const rows = await queryRisingCandidates(pool, { setNumber: 19, days: 1, region: 'euw1', limit: 20 });
  assert.equal(rows.length, 7);
  assert.deepEqual(pool.calls.map(c => c.kind), ['mode', 'top']);
  assert.deepEqual(pool.calls[1].params, [19, 'euw1', 1, 20, 500]);
  assert.equal(rows[0].before.tier, 'PLATINUM');
  assert.equal(rows[0].before.rank, 'II');
});

test('Einzelregion mit genug Master+ bleibt beim alten Weg (4 Parameter)', async () => {
  const pool = fakePool({ apex: 400, apexRows: 20 });
  await queryRisingCandidates(pool, { setNumber: 18, days: 3, region: 'kr', limit: 20 });
  assert.deepEqual(pool.calls.map(c => c.kind), ['mode', 'apex']);
  assert.deepEqual(pool.calls[1].params, [18, 'kr', 3, 20]);
});

test('Alle Regionen: genug Master+-Aufsteiger → kein Rueckfall', async () => {
  const pool = fakePool({ apexRows: 20, topRows: 20 });
  const rows = await queryRisingCandidates(pool, { setNumber: 18, days: 1, region: null, limit: 20 });
  assert.equal(rows.length, 20);
  assert.deepEqual(pool.calls.map(c => c.kind), ['apex']);
});

test('Alle Regionen: weniger als 20 Master+-Aufsteiger → beste 500 ueberall', async () => {
  const pool = fakePool({ apexRows: 19, topRows: 20 });
  const rows = await queryRisingCandidates(pool, { setNumber: 19, days: 5, region: null, limit: 20 });
  assert.equal(rows.length, 20);
  assert.deepEqual(pool.calls.map(c => c.kind), ['apex', 'top']);
  assert.deepEqual(pool.calls[1].params, [19, null, 5, 20, 500]);
});

// Gefälschtes Riot: Divisionsgroessen je `TIER_DIV`, 3 Eintraege je Seite.
function fakeRiot(sizes, { failAt = null, pageSize = 3 } = {}) {
  const urls = [];
  const rl = async (url) => {
    urls.push(url);
    const m = /entries\/([A-Z]+)\/(I{1,3}|IV)\?page=(\d+)/.exec(url);
    const key = `${m[1]}_${m[2]}`;
    if (failAt === `${key}#${m[3]}`) throw new Error('HTTP 503');
    const n = sizes[key] ?? 0;
    const from = (Number(m[3]) - 1) * pageSize;
    return Array.from({ length: Math.max(0, Math.min(pageSize, n - from)) }, (_, i) => ({
      puuid: `${key}-${from + i}`, tier: m[1], rank: m[2], leaguePoints: (from + i) % 100, wins: 5, losses: 5,
    }));
  };
  return { rl, urls };
}

test('Divisionen: ganze Divisionen, Stopp erst nach der Division, die die Grenze reisst', async () => {
  const into = new Map([['top', { puuid: 'top', tier: 'EMERALD' }]]);
  const { rl, urls } = fakeRiot({ PLATINUM_I: 4, PLATINUM_II: 7, PLATINUM_III: 50 });
  const r = await fetchLowerDivisions('euw1', rl, { into, minPlayers: 10 });
  assert.equal(r.stop, 'genug');
  assert.equal(r.lastDivision, 'PLATINUM_II');
  assert.equal(into.size, 1 + 4 + 7);        // PLATINUM II ganz, obwohl 10 schon mittendrin erreicht
  assert.equal(r.added, 11);
  assert.ok(urls.every(u => !u.includes('PLATINUM/III')), 'nach Erreichen der Grenze keine weitere Division');
  const e = into.get('PLATINUM_II-6');
  assert.equal(e.tier, 'PLATINUM');
  assert.equal(e.rank, 'II');
  assert.ok(e.at instanceof Date);
});

test('Divisionen: schon genug Spieler → kein einziger Aufruf', async () => {
  const into = new Map(Array.from({ length: 10 }, (_, i) => [`x${i}`, {}]));
  const { rl, urls } = fakeRiot({ PLATINUM_I: 4 });
  const r = await fetchLowerDivisions('euw1', rl, { into, minPlayers: 10 });
  assert.equal(r.calls, 0);
  assert.equal(urls.length, 0);
  assert.equal(r.stop, 'genug');
});

test('Divisionen: Seitenfehler verwirft die angebrochene Division und steigt nicht weiter ab', async () => {
  const into = new Map();
  const { rl, urls } = fakeRiot({ PLATINUM_I: 4, PLATINUM_II: 9, PLATINUM_III: 9 }, { failAt: 'PLATINUM_II#2' });
  const r = await fetchLowerDivisions('euw1', rl, { into, minPlayers: 100 });
  assert.equal(r.stop, 'fehler');
  assert.equal(r.lastDivision, 'PLATINUM_I');
  assert.equal(into.size, 4);                // nur die vollstaendige Platin I
  assert.ok(![...into.keys()].some(k => k.startsWith('PLATINUM_II')));
  assert.ok(urls.every(u => !u.includes('PLATINUM/III')));
});

test('Divisionen: Aufruf-Deckel wirkt wie ein Fehler', async () => {
  const into = new Map();
  const { rl } = fakeRiot({ PLATINUM_I: 4, PLATINUM_II: 30 });
  const r = await fetchLowerDivisions('euw1', rl, { into, minPlayers: 100, maxCalls: 5 });
  assert.equal(r.stop, 'deckel');
  assert.equal(r.calls, 5);
  assert.equal(into.size, 4);
});

test('Divisionen: kleine Region bis Eisen IV, dann Ende', async () => {
  const into = new Map();
  const sizes = Object.fromEntries(LOWER_TIERS.flatMap(t => ['I', 'II', 'III', 'IV'].map(d => [`${t}_${d}`, 1])));
  const { rl } = fakeRiot(sizes);
  const r = await fetchLowerDivisions('me1', rl, { into, minPlayers: 2500 });
  assert.equal(r.stop, 'ende');
  assert.equal(r.lastDivision, 'IRON_IV');
  assert.equal(into.size, 20);
});

test('Divisionen: Spieler, die schon drin sind, werden nicht doppelt gezaehlt', async () => {
  const into = new Map([['PLATINUM_I-0', { tier: 'EMERALD' }]]);
  const { rl } = fakeRiot({ PLATINUM_I: 2 });
  const r = await fetchLowerDivisions('euw1', rl, { into, minPlayers: 100 });
  assert.equal(into.get('PLATINUM_I-0').tier, 'EMERALD');
  assert.equal(r.added, 1);
});

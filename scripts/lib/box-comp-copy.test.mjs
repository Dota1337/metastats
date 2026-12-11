// Kopie Supabase → Box (lib/box-comp-copy.mjs) mit nachgebauten Datenbanken:
// keine echte Verbindung, beide Seiten halten ihre Zeilen im Speicher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFnBody, compareFunctions, compareColumns, planSync, pickHeal, readiness, rowsSums,
  insertSql, copyRegionDay, syncBoxCopy, checkBoxGuard, COPY_COLUMNS, GUARD_FUNCTIONS, regionDayKey,
} from './box-comp-copy.mjs';

const row = (region, day, cluster, games, extra = {}) => ({
  region, bucket: 'master', patch: '19.1c', set_number: 19, day, cluster_key: cluster,
  games, sum_placement: games * 4, top4: 1, top1: 0, sum_level: 8, sum_last_round: 30,
  typical_units: '[{"characterId":"A","count":1}]', carry_items: '[]', run_id: 'r1', ...extra,
});

// Nachgebautes Supabase: Fingerabdruecke und Zeilen je Region×Tag.
function fakeSupa({ rows = [], fps = {}, onRows = null } = {}) {
  const calls = [];
  return {
    calls, rows, fps,
    async query(text, values = []) {
      calls.push({ text, values });
      if (/from tft_daily_crawl_meta/.test(text)) {
        const [from, to, region] = values;
        return { rows: Object.entries(fps)
          .map(([k, fp]) => { const [r, d] = k.split('|'); return { region: r, day: d, fp }; })
          .filter(x => x.day >= from && x.day <= to && (region == null || x.region === region)) };
      }
      if (/count\(\*\)::text as n/.test(text) && /from tft_daily_comp_stats/.test(text)) {
        return { rows: [rowsSums(rows.filter(r => r.region === values[0] && r.day === values[1]))] };
      }
      if (/from tft_daily_comp_stats where region = \$1/.test(text)) {
        const out = rows.filter(r => r.region === values[0] && r.day === values[1]).map(r => ({ ...r }));
        if (onRows) onRows();
        return { rows: out };
      }
      throw new Error(`unerwartet (Supabase): ${text.slice(0, 80)}`);
    },
  };
}

// Nachgebaute Box mit Transaktionen (Schnappschuss bei begin, zurueck bei rollback).
function fakeBox({ dropOneOnInsert = false } = {}) {
  let data = [];
  let state = new Map();
  let snap = null;
  const calls = [];
  const box = {
    calls,
    get data() { return data; },
    get state() { return state; },
    async query(text, values = []) {
      calls.push({ text, values });
      const t = text.trim();
      if (t === 'begin') { snap = { data: data.map(r => ({ ...r })), state: new Map(state) }; return { rows: [] }; }
      if (t === 'commit') { snap = null; return { rows: [] }; }
      if (t === 'rollback') { if (snap) { data = snap.data; state = snap.state; snap = null; } return { rows: [] }; }
      if (/^delete from supa_copy\.(tft_daily_comp_stats|copy_state) where region = \$1/.test(t)) {
        const tbl = t.includes('copy_state') ? 'state' : 'data';
        if (tbl === 'data') data = data.filter(r => !(r.region === values[0] && r.day === values[1]));
        else state.delete(regionDayKey(values[0], values[1]));
        return { rows: [] };
      }
      if (/^delete from supa_copy\.\w+ where \(region, day\) in/.test(t)) {
        const keys = new Set(values[0].map((r, i) => regionDayKey(r, values[1][i])));
        if (t.includes('copy_state')) for (const k of keys) state.delete(k);
        else data = data.filter(r => !keys.has(regionDayKey(r.region, r.day)));
        return { rows: [] };
      }
      if (/^delete from supa_copy\.\w+ where day < \$1/.test(t)) {
        if (t.includes('copy_state')) for (const k of [...state.keys()]) { if (k.split('|')[1] < values[0]) state.delete(k); }
        else data = data.filter(r => r.day >= values[0]);
        return { rows: [] };
      }
      if (/^insert into supa_copy\.tft_daily_comp_stats/.test(t)) {
        const n = COPY_COLUMNS.length;
        const batch = [];
        for (let i = 0; i < values.length; i += n) {
          batch.push(Object.fromEntries(COPY_COLUMNS.map((c, j) => [c, values[i + j]])));
        }
        if (dropOneOnInsert) batch.pop();
        data.push(...batch);
        return { rows: [] };
      }
      if (/count\(\*\)::text as n/.test(t) && /from supa_copy\.tft_daily_comp_stats/.test(t)) {
        return { rows: [rowsSums(data.filter(r => r.region === values[0] && r.day === values[1]))] };
      }
      if (/^insert into supa_copy\.copy_state/.test(t)) {
        const [region, day, fp, n, games, sp, runs] = values;
        state.set(regionDayKey(region, day), { fp, n, games, sp, runs, verified_ms: 1 });
        return { rows: [] };
      }
      if (/^update supa_copy\.copy_state set verified_at/.test(t)) return { rows: [] };
      if (/from supa_copy\.copy_state/.test(t)) {
        return { rows: [...state.entries()].map(([k, s]) => {
          const [region, day] = k.split('|');
          return { region, day, fp: s.fp, n: s.n, games: s.games, sp: s.sp, runs: s.runs, verified_ms: s.verified_ms };
        }) };
      }
      throw new Error(`unerwartet (Box): ${t.slice(0, 80)}`);
    },
  };
  return box;
}

const lockFree = { acquire: () => true, release: () => {} };
const lockBusy = { acquire: () => false, release: () => {} };

test('Rumpf-Vergleich: Kommentarzeilen, \\r und Leerzeilen zaehlen nicht, alles andere schon', () => {
  const file = '\r\n  -- Kommentar\r\n  select 1\r\n\r\n    -- noch einer\r\n  from x  \r\n';
  const live = '\n  select 1\n  from x\n';
  assert.equal(normalizeFnBody(file), normalizeFnBody(live));
  assert.notEqual(normalizeFnBody('select 1 from x'), normalizeFnBody('select 2 from x'));
  // Ein Kommentar am Zeilenende ist Teil des Rumpfs (Supabase behaelt ihn).
  assert.notEqual(normalizeFnBody('select 1 -- a'), normalizeFnBody('select 1'));
});

test('Waechter: gleiche Funktionen ohne Befund, Abweichung je Merkmal benannt', () => {
  const f = (proname, prosrc, extra = {}) => ({ proname, prosrc, args: 'a int', res: 'jsonb', provolatile: 's', lanname: 'sql', ...extra });
  const supa = [f('get_tft_comp_stats_list_v2', 'select 1'), f('get_tft_comp_totals', 'select 2')];
  assert.deepEqual(compareFunctions(supa, [f('get_tft_comp_stats_list_v2', '-- x\nselect 1'), f('get_tft_comp_totals', 'select 2')]), []);
  assert.deepEqual(compareFunctions(supa, [f('get_tft_comp_stats_list_v2', 'select 9'), f('get_tft_comp_totals', 'select 2')]),
    ['get_tft_comp_stats_list_v2: Rumpf ungleich']);
  assert.deepEqual(compareFunctions(supa, [f('get_tft_comp_stats_list_v2', 'select 1', { provolatile: 'v' }), f('get_tft_comp_totals', 'select 2')]),
    ['get_tft_comp_stats_list_v2: provolatile ungleich']);
  assert.deepEqual(compareFunctions(supa, [f('get_tft_comp_totals', 'select 2')]), ['get_tft_comp_stats_list_v2: fehlt auf der Box']);
  assert.deepEqual(compareFunctions([...supa, f('get_tft_comp_totals', 'select 2', { args: 'b int' })], supa.slice()),
    ['get_tft_comp_totals: mehrdeutig (Supabase)', 'get_tft_comp_totals: args ungleich']);
  assert.deepEqual(GUARD_FUNCTIONS, ['get_tft_comp_stats_list_v2', 'get_tft_comp_totals']);
});

test('Waechter: Spaltentypen der kopierten Spalten muessen gleich sein', () => {
  const cols = COPY_COLUMNS.map(attname => ({ attname, typ: attname === 'typical_units' ? 'jsonb' : 'text' }));
  assert.deepEqual(compareColumns(cols, cols), []);
  const box = cols.map(c => (c.attname === 'games' ? { ...c, typ: 'bigint' } : c));
  assert.deepEqual(compareColumns(cols, box), ['Spalte games: text ≠ bigint']);
  assert.deepEqual(compareColumns(cols, box.filter(c => c.attname !== 'run_id')).at(-1), 'Spalte run_id: fehlt auf der Box');
});

test('Waechter ohne Schema: nicht eingerichtet, keine weiteren Abfragen', async () => {
  const box = { calls: 0, async query() { this.calls++; return { rows: [{ ok: false }] }; } };
  const supa = { async query() { throw new Error('darf nicht gefragt werden'); } };
  const g = await checkBoxGuard({ supa, box });
  assert.equal(g.installed, false);
  assert.equal(box.calls, 1);
});

test('Plan: neu und geaendert kopieren (neueste Tage zuerst), Weggefallenes nur im Fenster loeschen', () => {
  const supaFps = new Map([['euw1|2026-12-10', 'a2'], ['kr|2026-12-10', 'k1'], ['euw1|2026-12-09', 'a1']]);
  const state = new Map([
    ['euw1|2026-12-10', { fp: 'a1' }], ['kr|2026-12-10', { fp: 'k1' }], ['na1|2026-12-09', { fp: 'x' }],
    ['na1|2026-12-12', { fp: 'neuer Tag ausserhalb' }],
  ]);
  const p = planSync({ supaFps, state, from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(p.copy, ['euw1|2026-12-10', 'euw1|2026-12-09']);
  assert.deepEqual(p.drop, ['na1|2026-12-09'], 'Tag nach dem Fenster bleibt');
  assert.deepEqual(planSync({ supaFps, state, from: '2026-12-01', to: '2026-12-10', force: true }).copy.length, 3);
});

test('Bereitschaft: fehlend vs. alt, weil ein Sammler gerade schreibt', () => {
  const supaFps = new Map([['a|1', 'x'], ['b|1', 'y'], ['c|1', 'z']]);
  const state = new Map([['a|1', { fp: 'x' }], ['b|1', { fp: 'alt' }]]);
  assert.deepEqual(readiness({ supaFps, state, busy: new Set(['b|1']) }), { missing: ['c|1'], staleOld: ['b|1'] });
  assert.deepEqual(readiness({ supaFps, state, busy: new Set(['c|1']) }), { missing: ['b|1', 'c|1'], staleOld: [] },
    'nie kopiert bleibt fehlend, auch wenn belegt');
});

test('Nachpruefen: aelteste Pruefung zuerst, nur aktuelle, nicht die gerade kopierten', () => {
  const supaFps = new Map([['a|1', 'x'], ['b|1', 'y'], ['c|1', 'z']]);
  const state = new Map([['a|1', { fp: 'x', verifiedMs: 5 }], ['b|1', { fp: 'y', verifiedMs: 1 }], ['c|1', { fp: 'alt', verifiedMs: 0 }]]);
  assert.deepEqual(pickHeal(state, supaFps, { limit: 2 }), ['b|1', 'a|1']);
  assert.deepEqual(pickHeal(state, supaFps, { exclude: new Set(['b|1']) }), ['a|1']);
});

test('Einfuegen: Platzhalter je Zeile, jsonb und Datum gecastet, fehlende Werte als null', () => {
  const { text, values } = insertSql([row('euw1', '2026-12-10', 'A', 5), { ...row('euw1', '2026-12-10', 'B', 3), run_id: undefined }]);
  assert.equal(values.length, 2 * COPY_COLUMNS.length);
  assert.equal(values.at(-1), null);
  assert.match(text, /\$13::jsonb, \$14::jsonb, \$15\), \(\$16, /);
  assert.match(text, /\$5::date/);
});

test('Kopie eines Region×Tags: Zeilen, Zaehlprobe und Zustand in einer Transaktion', async () => {
  const rows = [row('euw1', '2026-12-10', 'A', 5), row('euw1', '2026-12-10', 'B', 3), row('kr', '2026-12-10', 'C', 9)];
  const supa = fakeSupa({ rows, fps: { 'euw1|2026-12-10': 'f1', 'kr|2026-12-10': 'k1' } });
  const box = fakeBox();
  const r = await copyRegionDay({ supa, box, region: 'euw1', day: '2026-12-10', ...lockFree });
  assert.equal(r.status, 'copied');
  assert.deepEqual(r.sums, { n: '2', games: '8', sp: '32', runs: 'r1' });
  assert.equal(box.data.length, 2);
  assert.equal(box.state.get('euw1|2026-12-10').fp, 'f1');
  // Zweimal kopieren erzeugt keine Doppelzeilen.
  await copyRegionDay({ supa, box, region: 'euw1', day: '2026-12-10', ...lockFree });
  assert.equal(box.data.length, 2);
});

test('Schreib-Sperre belegt: nichts gelesen, nichts geschrieben', async () => {
  const supa = fakeSupa({ rows: [row('euw1', '2026-12-10', 'A', 5)], fps: { 'euw1|2026-12-10': 'f1' } });
  const box = fakeBox();
  const r = await copyRegionDay({ supa, box, region: 'euw1', day: '2026-12-10', ...lockBusy });
  assert.equal(r.status, 'busy');
  assert.equal(supa.calls.length, 0);
  assert.equal(box.calls.length, 0);
});

test('Fingerabdruck aendert sich waehrend des Lesens: nicht als aktuell markieren', async () => {
  const fps = { 'euw1|2026-12-10': 'f1' };
  const supa = fakeSupa({ rows: [row('euw1', '2026-12-10', 'A', 5)], fps, onRows: () => { fps['euw1|2026-12-10'] = 'f2'; } });
  const box = fakeBox();
  const r = await copyRegionDay({ supa, box, region: 'euw1', day: '2026-12-10', ...lockFree });
  assert.equal(r.status, 'changed');
  assert.equal(box.data.length, 0);
  assert.equal(box.state.size, 0);
});

test('Zaehlprobe stimmt nicht: Transaktion zurueck, alter Stand bleibt, Fehler laut', async () => {
  const supa = fakeSupa({ rows: [row('euw1', '2026-12-10', 'A', 5), row('euw1', '2026-12-10', 'B', 3)], fps: { 'euw1|2026-12-10': 'f1' } });
  const box = fakeBox({ dropOneOnInsert: true });
  await assert.rejects(copyRegionDay({ supa, box, region: 'euw1', day: '2026-12-10', ...lockFree }), /Zaehlprobe euw1 2026-12-10/);
  assert.equal(box.data.length, 0);
  assert.equal(box.state.size, 0);
});

test('Abgleich: erst alles, dann nur Geaendertes; Abweichung beim Nachpruefen kopiert neu', async () => {
  const rows = [row('euw1', '2026-12-09', 'A', 5), row('euw1', '2026-12-10', 'B', 3), row('kr', '2026-12-10', 'C', 9)];
  const fps = { 'euw1|2026-12-09': 'e9', 'euw1|2026-12-10': 'e10', 'kr|2026-12-10': 'k10' };
  const supa = fakeSupa({ rows, fps });
  const box = fakeBox();
  const base = { supa, box, from: '2026-12-09', to: '2026-12-10', log: () => {}, ...lockFree };
  const s1 = await syncBoxCopy(base);
  assert.equal(s1.ready, true);
  assert.equal(s1.copied, 3);
  const s2 = await syncBoxCopy(base);
  assert.equal(s2.copied, 0, 'nichts geaendert');
  assert.equal(s2.healChecked, 3);
  // Nachzaehlen auf Supabase ohne neuen Fingerabdruck (recount-comp-day mit gleichem Katalog).
  rows[2].games = 10;
  const s3 = await syncBoxCopy(base);
  assert.equal(s3.healMismatch, 1);
  assert.equal(s3.copied, 1);
  assert.equal(box.data.find(r => r.cluster_key === 'C').games, 10);
  // Region×Tag faellt auf Supabase weg → auf der Box geloescht.
  delete fps['kr|2026-12-10'];
  const s4 = await syncBoxCopy(base);
  assert.equal(s4.dropped, 1);
  assert.equal(box.data.some(r => r.region === 'kr'), false);
  assert.equal(box.state.has('kr|2026-12-10'), false);
});

test('Abgleich: Sammler schreibt → alter Stand nutzbar, aber gemeldet; nie kopiert → nicht bereit', async () => {
  const rows = [row('euw1', '2026-12-10', 'A', 5)];
  const fps = { 'euw1|2026-12-10': 'e1' };
  const supa = fakeSupa({ rows, fps });
  const box = fakeBox();
  const base = { supa, box, from: '2026-12-10', to: '2026-12-10', log: () => {} };
  const s0 = await syncBoxCopy({ ...base, ...lockBusy });
  assert.equal(s0.ready, false, 'nie kopiert');
  await syncBoxCopy({ ...base, ...lockFree });
  fps['euw1|2026-12-10'] = 'e2';
  const s1 = await syncBoxCopy({ ...base, ...lockBusy });
  assert.equal(s1.ready, true);
  assert.deepEqual(s1.staleOld, ['euw1|2026-12-10']);
});

test('Abgleich: Zeitbudget erschoepft → Rest offen, nicht bereit', async () => {
  const rows = [row('euw1', '2026-12-10', 'A', 5), row('kr', '2026-12-10', 'B', 5)];
  const supa = fakeSupa({ rows, fps: { 'euw1|2026-12-10': 'e', 'kr|2026-12-10': 'k' } });
  const box = fakeBox();
  let t = 0;
  const s = await syncBoxCopy({
    supa, box, from: '2026-12-10', to: '2026-12-10', budgetMs: 10, now: () => (t += 6), log: () => {}, ...lockFree,
  });
  assert.equal(s.copied, 1);
  assert.equal(s.budgetSkipped, 1);
  assert.equal(s.ready, false);
});

test('Teil-Lauf (prune false): Tage vor dem Fenster bleiben auf der Box', async () => {
  const rows = [row('euw1', '2026-12-05', 'A', 5), row('euw1', '2026-12-10', 'B', 5)];
  const supa = fakeSupa({ rows, fps: { 'euw1|2026-12-05': 'a', 'euw1|2026-12-10': 'b' } });
  const box = fakeBox();
  await syncBoxCopy({ supa, box, from: '2026-12-05', to: '2026-12-10', log: () => {}, ...lockFree });
  await syncBoxCopy({ supa, box, from: '2026-12-10', to: '2026-12-10', prune: false, log: () => {}, ...lockFree });
  assert.equal(box.data.length, 2);
  await syncBoxCopy({ supa, box, from: '2026-12-10', to: '2026-12-10', log: () => {}, ...lockFree });
  assert.equal(box.data.length, 1, 'voller Lauf raeumt Tage vor dem Fenster');
});

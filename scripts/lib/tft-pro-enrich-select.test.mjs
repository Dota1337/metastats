// Auswahlregel des Pro-Anreicherers (frueher Handtest
// scripts/test-enrich-selection.mjs, seit 10.12.2026 in npm test).
//
// Der Filter entscheidet, wer bei einem Lauf angefasst wird. Faellt er zu
// scharf aus, veralten Turnier-Historien unbemerkt; faellt er zu lasch aus,
// sind wir wieder bei 45-90 Minuten Laufzeit. Beide Richtungen sind hier
// abgedeckt, inklusive Starvation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectProsToEnrich, markDeepTargets } from './tft-pro-enrich-select.mjs';
import { parseImports } from './import-graph.mjs';

const NOW = Date.parse('2026-08-02T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const pick = (rows, opts = {}) => selectProsToEnrich(rows, { now: NOW, ...opts });
const names = (r) => r.selected.map((p) => p.pro_name);
// Wie im alten Handtest: Bedingung + Name, optional ein Detail.
const check = (name, cond, detail = '') => assert.ok(cond, detail ? `${name} — ${detail}` : name);

test('selectProsToEnrich: alle Faelle des alten Handtests', () => {

  // ── Grundregeln ────────────────────────────────────────────────────────────
  check('nie angereichert wird gezogen',
    names(pick([{ pro_name: 'A', source_page: 'A', last_enriched_at: null }])).includes('A'));

  check('ohne source_page wird nie gezogen',
    pick([{ pro_name: 'A', source_page: null, last_enriched_at: null }]).selected.length === 0);

  check('ohne source_page zaehlt nicht als total',
    pick([{ pro_name: 'A', source_page: null, last_enriched_at: null }]).totalWithPage === 0);

  // ── Aktiv: 7-Tage-Fenster ──────────────────────────────────────────────────
  const activeFresh = { pro_name: 'A', source_page: 'A', last_enriched_at: ago(3), tpc_verified: true };
  const activeStale = { pro_name: 'B', source_page: 'B', last_enriched_at: ago(9), tpc_verified: true };
  check('tpc_verified nach 3 Tagen ist frisch', pick([activeFresh]).selected.length === 0);
  check('tpc_verified nach 9 Tagen ist stale', pick([activeStale]).selected.length === 1);
  check('tpc_verified exakt 7 Tage ist stale (>=)',
    pick([{ pro_name: 'C', source_page: 'C', last_enriched_at: ago(7), tpc_verified: true }]).selected.length === 1);

  // Turnier innerhalb 365d zaehlt ebenfalls als aktiv
  check('Turnier vor 100 Tagen → aktiv → nach 9 Tagen stale',
    pick([{ pro_name: 'D', source_page: 'D', last_enriched_at: ago(9), last_tournament_at: ago(100) }]).selected.length === 1);
  check('Turnier vor 100 Tagen → aktiv → nach 3 Tagen frisch',
    pick([{ pro_name: 'D', source_page: 'D', last_enriched_at: ago(3), last_tournament_at: ago(100) }]).selected.length === 0);

  // ── Ruhend: 30-Tage-Fenster ────────────────────────────────────────────────
  const dormant = (days, t = 800) => ({ pro_name: 'E', source_page: 'E', last_enriched_at: ago(days), last_tournament_at: ago(t) });
  check('ruhend nach 9 Tagen ist frisch (kein 7-Tage-Fenster)', pick([dormant(9)]).selected.length === 0);
  check('ruhend nach 31 Tagen ist stale', pick([dormant(31)]).selected.length === 1);
  check('ruhend ohne Turnier-Datum nach 9 Tagen frisch',
    pick([{ pro_name: 'F', source_page: 'F', last_enriched_at: ago(9), last_tournament_at: null }]).selected.length === 0);

  // tpc_verified schlaegt altes Turnier-Datum
  check('tpc_verified trotz Turnier vor 800 Tagen ist aktiv',
    pick([{ pro_name: 'G', source_page: 'G', last_enriched_at: ago(9), last_tournament_at: ago(800), tpc_verified: true }]).selected.length === 1);

  // ── Robustheit ─────────────────────────────────────────────────────────────
  check('unparsebarer Zeitstempel wird neu geholt',
    pick([{ pro_name: 'H', source_page: 'H', last_enriched_at: 'nicht-ein-datum' }]).selected.length === 1);
  check('unparsebares Turnier-Datum kippt nicht auf aktiv',
    pick([{ pro_name: 'I', source_page: 'I', last_enriched_at: ago(9), last_tournament_at: 'kaputt' }]).selected.length === 0);

  // ── Reihenfolge + Deckel ───────────────────────────────────────────────────
  const many = [
    { pro_name: 'alt', source_page: 'alt', last_enriched_at: ago(60), last_tournament_at: ago(800) },
    { pro_name: 'nie', source_page: 'nie', last_enriched_at: null },
    { pro_name: 'aelter', source_page: 'aelter', last_enriched_at: ago(90), last_tournament_at: ago(800) },
  ];
  check('NULL steht vor allen Zeitstempeln', names(pick(many))[0] === 'nie');
  check('danach aeltester zuerst', names(pick(many))[1] === 'aelter', names(pick(many)).join(','));
  check('Deckel kappt auf maxCount', pick(many, { maxCount: 2 }).selected.length === 2);
  check('deferred zaehlt den Rest', pick(many, { maxCount: 2 }).deferred === 1);
  check('deferred ist 0 ohne Deckel', pick(many).deferred === 0);
  check('staleCount ignoriert den Deckel', pick(many, { maxCount: 1 }).staleCount === 3);

  // Stabiler Tie-Break bei identischen Zeitstempeln
  const tie = [
    { pro_name: 'zeta', source_page: 'z', last_enriched_at: ago(60), last_tournament_at: ago(800) },
    { pro_name: 'alpha', source_page: 'a', last_enriched_at: ago(60), last_tournament_at: ago(800) },
  ];
  check('gleicher Zeitstempel → alphabetisch stabil', names(pick(tie))[0] === 'alpha');

  // ── force ──────────────────────────────────────────────────────────────────
  check('--force zieht auch Frische', pick([activeFresh], { force: true }).selected.length === 1);
  check('--force respektiert source_page trotzdem',
    pick([{ pro_name: 'X', source_page: null, last_enriched_at: null }], { force: true }).selected.length === 0);
  check('--force respektiert den Deckel', pick(many, { force: true, maxCount: 1 }).selected.length === 1);

  // ── Kein Verhungern ueber Runden ───────────────────────────────────────────
  // 10 ruhende Pros, Deckel 3: nach 4 Runden muss jeder einmal drangewesen sein.
  {
    const pool = Array.from({ length: 10 }, (_, i) => ({
      pro_name: `p${i}`, source_page: `p${i}`,
      last_enriched_at: ago(40 + i), last_tournament_at: ago(800),
    }));
    const seen = new Set();
    let clock = NOW;
    for (let round = 0; round < 4; round++) {
      const r = selectProsToEnrich(pool, { now: clock, maxCount: 3 });
      for (const p of r.selected) {
        seen.add(p.pro_name);
        p.last_enriched_at = new Date(clock).toISOString();
      }
      clock += 7 * DAY;
    }
    check('kein Pro verhungert ueber 4 Runden', seen.size === 10, `nur ${seen.size}/10 gesehen`);
  }

});

test('markDeepTargets: alle Faelle des alten Handtests', () => {
  // ── markDeepTargets: wer bekommt die teure /Results-Unterseite? ────────────
  // Nur diese Unterseite traegt die volle Historie, kostet aber 30s extra
  // (action=parse-Limit). Die Rotation muss deshalb zuverlaessig die aeltesten
  // zuerst nehmen, sonst bekommen immer dieselben Spieler frische Daten.
  {
    const pros = [
      { pro_name: 'nie', source_page: 'nie', last_history_enriched_at: null },
      { pro_name: 'alt', source_page: 'alt', last_history_enriched_at: ago(90) },
      { pro_name: 'frisch', source_page: 'frisch', last_history_enriched_at: ago(2) },
    ];
    const d = markDeepTargets(pros, { maxDeep: 2, now: NOW });
    check('nie geholt kommt zuerst', d.has('nie'));
    check('danach die aelteste Historie', d.has('alt'));
    check('die frische bleibt aussen vor', !d.has('frisch'));
    check('Deckel wird eingehalten', d.size === 2);
  }
  {
    const pros = [{ pro_name: 'a', source_page: 'a', last_history_enriched_at: ago(2) }];
    check('maxDeep 0 waehlt niemanden', markDeepTargets(pros, { maxDeep: 0, now: NOW }).size === 0);
    check('--force nimmt alle', markDeepTargets(pros, { maxDeep: 0, force: true, now: NOW }).size === 1);
    check('ohne source_page nie tief',
      markDeepTargets([{ pro_name: 'x', source_page: null }], { maxDeep: 5, now: NOW }).size === 0);
  }
  {
    // Rotation ueber Runden: 6 Spieler, 2 tiefe Plaetze pro Lauf -> nach 3
    // Runden muss jeder einmal seine volle Historie bekommen haben.
    const pool = Array.from({ length: 6 }, (_, i) => ({
      pro_name: `q${i}`, source_page: `q${i}`,
      last_history_enriched_at: new Date(NOW - (100 - i) * DAY).toISOString(),
    }));
    const seen = new Set();
    let clock = NOW;
    for (let r = 0; r < 3; r++) {
      for (const page of markDeepTargets(pool, { maxDeep: 2, now: clock })) {
        seen.add(page);
        pool.find((p) => p.source_page === page).last_history_enriched_at = new Date(clock).toISOString();
      }
      clock += 7 * DAY;
    }
    check('tiefe Rotation erfasst jeden', seen.size === 6, `nur ${seen.size}/6`);
  }

});

test('Grenze 365 Tage: am Stichtag noch aktiv, einen Tag spaeter ruhend', () => {
  const row = (t) => ({ pro_name: 'R', source_page: 'R', last_enriched_at: ago(9), last_tournament_at: ago(t) });
  check('Turnier vor genau 365 Tagen → aktiv → nach 9 Tagen dran', pick([row(365)]).selected.length === 1);
  check('Turnier vor 366 Tagen → ruhend → nach 9 Tagen nicht dran', pick([row(366)]).selected.length === 0);
});

test('Ist-Zustand: tpc_verified zaehlt nur als echtes true, nicht als Text', () => {
  // Supabase liefert die Spalte als JSON-Boolean; ein Text 'true' kaeme nur aus
  // einer falschen Quelle und gilt bewusst nicht als aktiv.
  const r = pick([{ pro_name: 'S', source_page: 'S', last_enriched_at: ago(9), last_tournament_at: ago(800), tpc_verified: 'true' }]);
  check('Text "true" → ruhend → nach 9 Tagen nicht dran', r.selected.length === 0);
});

test('Eingabe wird nicht umsortiert', () => {
  const rows = [
    { pro_name: 'b', source_page: 'b', last_enriched_at: null },
    { pro_name: 'a', source_page: 'a', last_enriched_at: ago(90), last_tournament_at: ago(800) },
  ];
  const before = rows.map((p) => p.pro_name).join(',');
  pick(rows);
  markDeepTargets(rows, { maxDeep: 5, now: NOW });
  assert.equal(rows.map((p) => p.pro_name).join(','), before);
});

test('markDeepTargets: gleicher Zeitstempel → alphabetisch', () => {
  const pros = [
    { pro_name: 'zeta', source_page: 'z', last_history_enriched_at: ago(50) },
    { pro_name: 'alpha', source_page: 'a', last_history_enriched_at: ago(50) },
  ];
  assert.deepEqual([...markDeepTargets(pros, { maxDeep: 1, now: NOW })], ['a']);
});

test('ohne now-Angabe gilt die aktuelle Uhrzeit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const rows = [
    { pro_name: 'A', source_page: 'A', last_enriched_at: ago(3), tpc_verified: true },
    { pro_name: 'B', source_page: 'B', last_enriched_at: ago(9), tpc_verified: true },
  ];
  assert.deepEqual(names(selectProsToEnrich(rows)), ['B']);
});

test('enrich-tft-pro-history.mjs holt die Regel aus dieser Datei (ohne den Treiber zu laden)', async () => {
  const src = readFileSync(new URL('../enrich-tft-pro-history.mjs', import.meta.url), 'utf8');
  const imp = parseImports(src).find((i) => i.spec === './lib/tft-pro-enrich-select.mjs');
  assert.ok(imp, 'Import fehlt');
  const exported = Object.keys(await import('./tft-pro-enrich-select.mjs'));
  for (const name of imp.names) assert.ok(exported.includes(name), `${name} wird nicht exportiert`);
  assert.deepEqual([...imp.names].sort(), ['markDeepTargets', 'selectProsToEnrich']);
  assert.doesNotMatch(src, /function (selectProsToEnrich|markDeepTargets)\b/, 'keine zweite Fassung im Treiber');
  assert.doesNotMatch(src, /FRESH_WINDOW_|ACTIVE_TOURNAMENT_WINDOW_MS/, 'Zeitfenster nur an einer Stelle');
});

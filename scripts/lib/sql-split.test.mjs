// Statement-Splitter fuer scripts/db-exec.mjs (frueher Handtest
// scripts/test-db-exec-split.mjs, seit 10.12.2026 in npm test).
//
// Anlass: Migration 0051 hatte ein Semikolon in einem `--`-Kommentar. Der
// Splitter trennte dort, das halbe Statement ging als eigenes Statement an
// den Server -> "syntax error at or near ...". Auf der Box faellt das nicht
// auf, weil dort `psql -f` laeuft — der Bug traf nur den Supabase-Pfad.
//
// Ein Semikolon trennt NUR, wenn es nicht in einem Zeilenkommentar, einem
// Blockkommentar, einem String-Literal oder einem $$-Block steht.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitStatements } from './sql-split.mjs';
import { parseImports } from './import-graph.mjs';

const n = (sql) => splitStatements(sql).length;

test('Grundfaelle', () => {
  assert.equal(n('select 1;\nselect 2;\n'), 2, 'zwei einfache Statements');
  assert.equal(n('select 1'), 1, 'ohne abschliessendes Semikolon');
  assert.equal(n('select 1; select 2;'), 2, 'Leerzeichen nach dem Semikolon');
  // Ist-Zustand festgehalten: getrennt wird nur, wenn nach dem Semikolon
  // Leerraum oder das Ende folgt (sql-split.mjs, Bedingung an der Trennstelle).
  assert.equal(n('select 1;select 2'), 1, 'Semikolon ohne folgenden Leerraum trennt nicht');
  assert.equal(n('-- nur; ein Kommentar\n/* und; noch einer */\n'), 0, 'nur Kommentare');
  assert.equal(n('select 1;\n-- dazwischen; mit Semikolon\nselect 2;\n'), 2, 'Kommentar zwischen zwei Statements');
});

test('Semikolon in Kommentar, String und $$-Block trennt nicht', () => {
  assert.equal(n('-- Hinweis: a; b\nselect 1;\n'), 1, 'Zeilenkommentar');
  assert.equal(n('/* a; b */\nselect 1;\n'), 1, 'Blockkommentar');
  assert.equal(n('/* aussen /* innen; */ noch aussen; */\nselect 1;\n'), 1, 'verschachtelter Blockkommentar');
  assert.equal(n("select 'a;b' as x;\n"), 1, 'String-Literal');
  assert.equal(n("select 'it''s a; test' as x;\n"), 1, 'escapetes Apostroph');
  assert.equal(n('create function f() returns int language sql as $$ select 1; $$;\n'), 1, '$$-Block');
  assert.equal(n('create function g() returns int language sql as $body$ select 1; select 2; $body$;\n'), 1, 'benannter $tag$-Block');
  assert.equal(n('-- Spalte X; siehe Ticket\nalter table t add column c int;\n'), 1, 'Semikolon im Kommentar einer Migration');
});

test('Regression Migration 0051: genau 2 Statements (Datei muss existieren)', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/0051_tft_mv_games_played.sql', import.meta.url), 'utf8');
  assert.equal(n(sql), 2);
});

test('der abgeschickte Text bleibt unveraendert', () => {
  const sql = "select 'a;b' as x;\nselect 2;\n";
  const parts = splitStatements(sql);
  assert.match(parts[0], /'a;b'/);
});

test('db-exec.mjs holt splitStatements aus dieser Datei (ohne den Treiber zu laden)', async () => {
  const src = readFileSync(new URL('../db-exec.mjs', import.meta.url), 'utf8');
  const imp = parseImports(src).find((i) => i.spec === './lib/sql-split.mjs');
  assert.ok(imp, 'Import fehlt');
  const exported = Object.keys(await import('./sql-split.mjs'));
  for (const name of imp.names) assert.ok(exported.includes(name), `${name} wird nicht exportiert`);
  assert.deepEqual(imp.names, ['splitStatements']);
  assert.doesNotMatch(src, /export function splitStatements/, 'keine zweite Fassung im Treiber');
});

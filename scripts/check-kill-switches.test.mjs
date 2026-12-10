import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, checkRegistry, dueDate, scanFiles, wordSet } from './lib/kill-switches.mjs';
import { runCheck } from './check-kill-switches.mjs';

// Schalter-Namen zusammengesetzt, damit diese Datei keinen echten Schalter vortaeuscht
// (sie wird ohnehin nicht gescannt, *.test.mjs ist ausgenommen).
const X = ['FOO', 'SWITCH'].join('_');

const names = (files) => [...scanFiles(files).keys()].sort();
const one = (file, text) => names([{ file, text }]);

test('Repo: jeder Schalter im Code steht im Verzeichnis, jeder Eintrag hat eine Fundstelle', () => {
  const r = runCheck();
  assert.deepEqual(r.errors, []);
});

test('Erkennung: alle Leseformen von process.env', () => {
  assert.deepEqual(one('a.ts', `if (process.env.${X} === '0') return;`), [X]);
  assert.deepEqual(one('a.ts', `const on = process.env.${X} !== '0';`), [X]);
  assert.deepEqual(one('a.mjs', `const on = env.${X} != 'off';`), [X]);
  assert.deepEqual(one('a.mjs', `if (process.env['${X}'] === '1') x();`), [X]);
  assert.deepEqual(one('a.mjs', `if ('1' === process.env.${X}) x();`), [X]);
  assert.deepEqual(one('a.mjs', `const v = (process.env.${X} ?? '').trim().toLowerCase() === 'true';`), [X]);
  // Form von daily-marketvalue-snapshot.mjs (frueher nur per Handliste gefunden)
  assert.deepEqual(one('a.mjs', `const U = (process.env.${X} || 'false').toLowerCase() === 'true';`), [X]);
});

test('Erkennung: Wert als Parameter oder Variable weitergereicht', () => {
  // companionListV2 / itemRedirectEnabled
  assert.deepEqual(one('a.ts', `export function f(sp: URLSearchParams, env: string | undefined = process.env.${X}): boolean {\n  return sp.get('a') === '2' && env !== '0';\n}`), [X]);
  // sliceSwitch: String(env.X ?? '') in eine Variable, Vergleich eine Zeile spaeter
  assert.deepEqual(one('a.mjs', `  const raw = String(env.${X} ?? '').trim().toLowerCase();\n  if (raw === '' || raw === 'off') return 0;`), [X]);
  // gleicher Variablenname in der NAECHSTEN Funktion zaehlt nicht (TFT_CRAWL_CONCURRENCY)
  assert.deepEqual(one('a.mjs', `export function c(env = process.env) {\n  const raw = env.${X};\n  return Number(raw);\n}\n\nexport function s(env = process.env) {\n  const raw = String(env.OTHER_X ?? '');\n  if (raw === 'off') return 0;\n}`), ['OTHER_X']);
  // Vergleich mit einer Zahl ist kein Schalter (ITEM_REDIRECT_STATUS)
  assert.deepEqual(one('a.ts', `export function s(raw = process.env.${X}) {\n  return raw === '307' ? 307 : 308;\n}`), []);
});

test('Erkennung: Schalter, deren Wert in eine Hilfsfunktion geht, ueber die Doku-Zeile', () => {
  const files = [
    { file: 'a.mjs', text: `export async function step({ masksEnv = process.env.${X} }) { if (!enabled(masksEnv)) drop(); }` },
    { file: 'b.mjs', text: `// ${X}=0 entfernt die Tabellen` },
  ];
  assert.deepEqual(names(files), [X]);
  // ohne Lesestelle ist eine Doku-Zeile kein Schalter (z. B. Workflow-Eingabe)
  assert.deepEqual(one('b.mjs', `// ${X}=1 im Workflow setzen`), []);
});

test('Erkennung: Shell, Schalter-Datei, Konstante', () => {
  assert.deepEqual(one('infra/git-hooks/pre-commit', `if [ "\${${X}:-1}" = "0" ]; then exit 0; fi`), [X]);
  // gewoehnliche Shell-Variable ohne :- ist kein Schalter
  assert.deepEqual(one('infra/hetzner/x.sh', `if [ "$DEPS_ONLY" = "1" ]; then :; fi`), []);
  assert.deepEqual(one('a.mjs', `const STOP = '/var/lib/metastats/foo-bar.off';`), ['foo-bar.off']);
  assert.deepEqual(one('a.mjs', `export const ${X} = true;`), [X]);
  // Next-Einstellung in Kleinbuchstaben ist keine Konstante im Sinne des Verzeichnisses
  assert.deepEqual(one('app/og/x/route.tsx', 'export const dynamicParams = false;'), []);
});

test('Erkennung: Konfiguration ohne An/Aus-Vergleich bleibt draussen; CRLF stoert nicht', () => {
  assert.deepEqual(one('a.ts', `const key = process.env.API_KEY_X ?? '';\nconst url = process.env.BASE_URL_X;`), []);
  assert.deepEqual(one('a.ts', `const a = 1;\r\nif (process.env.${X} === '0') {\r\n  return;\r\n}\r\n`), [X]);
  const f = scanFiles([{ file: 'a.ts', text: `x\r\nif (process.env.${X} === '0') {}\r\n` }]);
  assert.deepEqual(f.get(X).sites, ['a.ts:2']);
});

const entry = (o = {}) => ({ name: X, art: 'notschalter', dauer: 'laeuft-ab', zweck: 'Schaltet den neuen Weg ab.', pruefen_ab: '2027-01-01', ...o });
const found = (n = X) => new Map([[n, { rules: new Set(['env-cmp']), sites: ['a.ts:1'] }]]);
const check = (o) => checkRegistry({ found: found(), words: new Set([X]), today: '2026-12-10', set: null, ...o });

test('Pruefung: gueltiger Eintrag ohne Fehler, fehlender Eintrag mit fertigem Vorschlag', () => {
  assert.deepEqual(check({ registry: { schalter: [entry()] } }).errors, []);
  const r = check({ registry: { schalter: [] } });
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], new RegExp(`Schalter ${X} \\(a\\.ts:1\\) steht nicht`));
  assert.match(r.errors[0], /"pruefen_ab":"2027-02-08"/);
});

test('Pruefung: Eintrag ohne Fundstelle, Pflichtfelder, doppelt', () => {
  assert.match(check({ registry: { schalter: [entry()] }, words: new Set() }).errors.join('\n'), /nirgends mehr genannt/);
  assert.match(check({ registry: { schalter: [entry({ zweck: '' })] } }).errors.join('\n'), /zweck fehlt/);
  assert.match(check({ registry: { schalter: [entry({ zweck: '<ein Satz>' })] } }).errors.join('\n'), /zweck fehlt/);
  assert.match(check({ registry: { schalter: [entry({ art: 'x' })] } }).errors.join('\n'), /art muss/);
  assert.match(check({ registry: { schalter: [entry({ dauer: 'dauerhaft' })] } }).errors.join('\n'), /dauerhaft_grund/);
  assert.deepEqual(check({ registry: { schalter: [entry({ dauer: 'dauerhaft', dauerhaft_grund: 'Notaus fuer einen schreibenden Lauf.' })] } }).errors, []);
  assert.match(check({ registry: { schalter: [entry({ pruefen_ab: '10.12.2026' })] } }).errors.join('\n'), /pruefen_ab muss/);
  assert.match(check({ registry: { schalter: [entry(), entry()] } }).errors.join('\n'), /doppelt/);
  assert.match(check({ registry: null }).errors.join('\n'), /schalter.*fehlt/);
});

test('Pruefung: faellig ist nur ein Hinweis, nie ein Fehler', () => {
  const r = check({ registry: { schalter: [entry({ pruefen_ab: '2026-12-01' })] } });
  assert.deepEqual(r.errors, []);
  assert.equal(r.due.length, 1);
  assert.match(r.warnings[0], /1 Schalter zur Pruefung faellig/);
  assert.equal(check({ registry: { schalter: [entry({ pruefen_ab: '2026-12-11' })] } }).due.length, 0);
});

test('Pruefdatum je Set: erst nach dem Set-Start, robust gegen fehlende Felder', () => {
  assert.equal(dueDate('set:20+14', { setNumber: 19, setStartDate: '2026-12-01' }), null);
  assert.equal(dueDate('set:20+14', { setNumber: 20, setStartDate: '2027-03-01' }), '2027-03-15');
  assert.equal(dueDate('set:20+14', { setNumber: 21, setStartDate: '2027-07-01' }), '2027-07-01');
  for (const s of [null, undefined, {}, { setNumber: 20 }, { setNumber: 20, setStartDate: null }, { setNumber: 'x', setStartDate: '2027-03-01' }]) {
    assert.equal(dueDate('set:20+14', s), null);
  }
  assert.equal(dueDate('2027-01-05', null), '2027-01-05');
  assert.equal(dueDate(undefined, null), null);
});

test('addDays rechnet in UTC, auch ueber die Zeitumstellung', () => {
  assert.equal(addDays('2026-10-20', 60), '2026-12-19');
  assert.equal(addDays('2026-03-20', 10), '2026-03-30');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('wordSet: Schalter-Datei in einem Pfad zaehlt als Fundstelle', () => {
  const w = wordSet([{ file: 'a.sh', text: 'touch "$STATE_DIR/x.foo-bar.off"' }]);
  assert.ok(w.has('foo-bar.off'));
});

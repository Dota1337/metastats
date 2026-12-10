// Lade-Waechter (scripts/check-box-imports.mjs): Repo gruen, und jede der
// fuenf Fehlerklassen, die npm test sonst verdeckt, wird an einem Mini-Repo rot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, checkBoxImports, staticProblems } from './check-box-imports.mjs';

const GOOD = {
  'scripts/run.mjs': "import { foo } from './lib/a.mjs';\nconsole.log(foo);\n",
  'scripts/lib/a.mjs': "export * from '../../app/lib/a.ts';\n",
  'app/lib/a.ts': "// box-geladen\nimport { b } from './b.ts';\nimport type { T } from './typ';\nexport const foo: number = b + 1;\nexport type U = T;\n",
  'app/lib/b.ts': '// box-geladen\nexport const b: number = 1;\n',
  'app/lib/typ.ts': 'export type T = number;\n',
};

function fixture(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'box-imports-'));
  for (const [rel, src] of Object.entries({ ...GOOD, ...overrides })) {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, src);
  }
  return dir;
}

function run(overrides, opts = {}) {
  const dir = fixture(overrides);
  try { return checkBoxImports({ root: dir, ...opts }); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('Repo: jede von Box-Skripten erreichte app/-Datei laedt ohne Hook, alle Namen da', () => {
  const { errors, counts } = checkBoxImports({ root: ROOT });
  assert.deepEqual(errors, []);
  assert.ok(counts.loaded >= 5, `nur ${counts.loaded} Dateien geladen — Suche kaputt?`);
});

test('Mini-Repo ohne Fehler ist gruen (Weiterleitung auf .ts, Typ-Import ohne Endung erlaubt)', () => {
  const { errors, counts } = run({});
  assert.deepEqual(errors, []);
  assert.equal(counts.forwarders, 1);
  assert.equal(counts.ts, 2); // a.ts + b.ts; typ.ts nur per import type
});

test('Gegenprobe 1: Import ohne Endung → statisch R1 und Ladefehler', () => {
  const { errors } = run({ 'app/lib/a.ts': "// box-geladen\nimport { b } from './b';\nexport const foo: number = b + 1;\n" });
  assert.ok(errors.some((e) => /ohne Endung.*\(R1\)/.test(e)), errors.join('\n'));
  assert.ok(errors.some((e) => /laedt nicht — ERR_MODULE_NOT_FOUND/.test(e)), errors.join('\n'));
});

test('Gegenprobe 2: enum → statisch R5 und Ladefehler', () => {
  const { errors } = run({ 'app/lib/b.ts': '// box-geladen\nexport enum E { A }\nexport const b: number = 1;\n' });
  assert.ok(errors.some((e) => /enum.*\(R5\)/.test(e)), errors.join('\n'));
  assert.ok(errors.some((e) => /laedt nicht/.test(e)), errors.join('\n'));
});

test('Gegenprobe 3: benannter Import, den es nicht gibt → R4', () => {
  const { errors } = run({ 'scripts/run.mjs': "import { foo, gibtEsNicht } from './lib/a.mjs';\nconsole.log(foo, gibtEsNicht);\n" });
  assert.ok(errors.some((e) => /importiert gibtEsNicht aus \.\/lib\/a\.mjs.*\(R4\)/.test(e)), errors.join('\n'));
});

test('Gegenprobe 4: process.env → R7 (nur statisch; zur Laufzeit laedt es)', () => {
  const over = { 'app/lib/b.ts': '// box-geladen\nexport const b: number = Number(process.env.X ?? 1);\n' };
  assert.ok(run(over).errors.some((e) => /process\.env.*\(R7\)/.test(e)));
  assert.deepEqual(run(over, { runtimeOnly: true }).errors, []);
});

test('Gegenprobe 5: server-only → R6', () => {
  const { errors } = run({ 'app/lib/b.ts': "// box-geladen\nimport 'server-only';\nexport const b: number = 1;\n" });
  assert.ok(errors.some((e) => /server-only.*\(R6\)/.test(e)), errors.join('\n'));
});

test('CLI: Exit 1 bei Ladefehler, auch mit --runtime-only (Box-Deploy)', () => {
  const dir = fixture({ 'app/lib/a.ts': "// box-geladen\nimport { b } from './b';\nexport const foo: number = b + 1;\n" });
  try {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-box-imports.mjs'), '--root', dir, '--runtime-only', '--quiet'], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /ERR_MODULE_NOT_FOUND/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Gegenprobe 6: Kopfvermerk box-geladen fehlt → R0', () => {
  const { errors } = run({ 'app/lib/b.ts': 'export const b: number = 1;\n' });
  assert.ok(errors.some((e) => /app\/lib\/b\.ts: Kopfvermerk.*\(R0\)/.test(e)), errors.join('\n'));
});

test('statische Regeln: JSON ohne Attribut, Alias, Parameter-Property, Kommentare zaehlen nicht', () => {
  const p = staticProblems('app/lib/x.ts', [
    '// box-geladen',
    "import data from './d.json';",
    "import ok from './e.json' with { type: 'json' };",
    "import { a } from '@/lib/a';",
    'class K { constructor(private readonly n: number) {} }',
    "// import { alt } from './ohne-endung';",
    '// process.env.NUR_IM_KOMMENTAR',
  ].join('\n'));
  assert.equal(p.filter((x) => /R3/.test(x)).length, 1, p.join('\n'));
  assert.ok(p.some((x) => /@\/lib\/a.*R2/.test(x)));
  assert.ok(p.some((x) => /Parameter-Property/.test(x)));
  assert.ok(!p.some((x) => /ohne-endung|R7/.test(x)), p.join('\n'));
});

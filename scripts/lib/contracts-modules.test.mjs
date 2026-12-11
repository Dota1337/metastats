// Aufteilung der Vertragspruefung (scripts/lib/contracts.mjs → scripts/lib/contracts/*.mjs,
// 10.12.2026). Die Box laedt contracts.mjs beim Start des Tagessammlers, des
// Marktwert-Laufs und des Abgleichs (assertContracts). Ein Ladefehler oder ein
// fehlender Name legt diese Laeufe still, ein vergessener Import zeigt sich erst
// nachts als `error` — und die Ladeprobe des Box-Deploys deckt diese Dateien
// nicht ab (check-box-imports.mjs: nur app/-Dateien und .ts-Weiterleitungen).
// Darum prueft dieser Test die Bruchstellen der Aufteilung direkt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ESLint } from 'eslint';
import { parseImports, resolveSpec } from './import-graph.mjs';

const LIB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LIB, '..', '..');
const ENTRY = join(LIB, 'contracts.mjs');
const MODDIR = join(LIB, 'contracts');
const MODULES = readdirSync(MODDIR).filter((f) => f.endsWith('.mjs')).map((f) => join(MODDIR, f));
const ALL = [ENTRY, ...MODULES];
const src = (f) => readFileSync(f, 'utf8');

// Die oeffentlichen Namen von contracts.mjs, eingefroren am Tag der Aufteilung
// (54, gleich der Liste vor dem Umbau). Neue Namen hier bewusst ergaenzen.
const PUBLIC = [
  'JOURNAL_UNIT_FAILED', 'JOURNAL_UNIT_STOPPED', 'JOURNAL_UNIT_SUCCESS', 'MIN_ROWS_REF_SOURCES',
  'QUIET_MET_STREAK', 'applyArming', 'applySetStartQuiet', 'assertContracts', 'canonicalOf',
  'checkContract', 'closePools', 'combineLolPatchShift', 'compDetailPaths', 'coverageExemptions',
  'dayAggregateParts', 'dayAggregatesSupported', 'dayVolumeVerdict', 'deployPathsFrom',
  'effectiveMinRows', 'englishNamesIn', 'evaluateBackupFile', 'evaluateBoxMain', 'evaluateCanonical',
  'evaluateCompCatalogDays', 'evaluateCompCatalogWindow', 'evaluateCompCoverage',
  'evaluateDayAggregates', 'evaluateDiskFree', 'evaluateFailedUnits', 'evaluateGhWorkflowFresh',
  'evaluateLolPatchShift', 'evaluatePatchAxis', 'evaluateTlsCert', 'evaluateTraitStyleAxis',
  'freshnessPause', 'globToRegExp', 'inDeployPaths', 'inSetStartWindow', 'isOnBox', 'loadContracts',
  'loadEnv', 'minRowsRefParts', 'minRowsRefSupported', 'nextQuietState', 'playerLinks',
  'quietPathsFor', 'quietStateSet', 'rowFilterParts', 'rowFilterSupported', 'setAxisQueries',
  'setStartDay', 'tlsCertTarget', 'traitIdLinks', 'unitSeries',
];

test('contracts.mjs bietet genau die 54 bisherigen Namen, assertContracts eingeschlossen', async () => {
  const m = await import('./contracts.mjs');
  assert.deepEqual(Object.keys(m).sort(), [...PUBLIC].sort());
  assert.equal(typeof m.assertContracts, 'function');
  assert.doesNotMatch(src(ENTRY), /^export \*/m,'nur benannte Weitergaben — `export *` verliert Namen still');
});

test('ohne Test-Hook ladbar (Box-Bedingung: Endungen muessen stimmen)', () => {
  // Der Test-Hook ergaenzt fehlende Endungen; die Box nicht. Deshalb ein
  // eigener node-Prozess ohne Hook und ohne Testumgebung.
  const env = { ...process.env };
  delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(pathToFileURL(ENTRY).href)}); console.log(Object.keys(m).length);`],
  { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), String(PUBLIC.length));
});

test('kein Teilmodul importiert contracts.mjs (kein Ring)', () => {
  for (const f of MODULES) {
    for (const i of parseImports(src(f))) {
      if (!i.spec.startsWith('.')) continue;
      assert.notEqual(resolveSpec(f, i.spec), ENTRY, `${f}: ${i.spec}`);
    }
  }
});

test('jeder relative Import loest auf, fest und dynamisch, mit Endung', () => {
  let dynamic = 0;
  for (const f of ALL) {
    for (const i of parseImports(src(f))) {
      if (!i.spec.startsWith('.')) continue;
      if (i.dynamic) dynamic++;
      assert.match(i.spec, /\.m?[jt]s$/, `${f}: ${i.spec} ohne Endung`);
      assert.ok(existsSync(join(dirname(f), i.spec)), `${f}: ${i.spec} gibt es nicht`);
    }
  }
  assert.equal(dynamic, 15, 'Zahl der nachgeladenen Helfer (Kommentar contracts/patch-axis.mjs: dynamisch, damit ein kaputter Helfer nur einen Vertrag kippt)');
});

test('Projektpfad, Pool und Einstellungen gibt es je genau einmal', async () => {
  const { REPO_ROOT } = await import('./contracts/core.mjs');
  assert.equal(REPO_ROOT, ROOT);
  assert.ok(existsSync(join(REPO_ROOT, 'infra', 'contracts.json')));
  const where = (re) => ALL.filter((f) => re.test(src(f))).map((f) => f.slice(LIB.length + 1).replace(/\\/g, '/'));
  assert.deepEqual(where(/__dirname/), ['contracts/core.mjs']);
  assert.deepEqual(where(/\blet pgPoolPromise\b/), ['contracts/pg.mjs']);
  assert.deepEqual(where(/\bpgPoolPromise\b/), ['contracts/pg.mjs'], 'closePools setzt den Pool zurueck — nur in derselben Datei moeglich');
  assert.deepEqual(where(/^(export )?const today = /m), ['contracts/core.mjs'], 'eine Definition von „heute"');
});

test('keine unbekannten oder ungenutzten Namen (sonst Laufzeitfehler erst nachts)', async () => {
  const globals = Object.fromEntries([
    'process', 'console', 'Buffer', 'URL', 'URLSearchParams', 'fetch', 'AbortController', 'AbortSignal',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'structuredClone', 'TextEncoder',
    'TextDecoder', 'performance', 'queueMicrotask', 'globalThis', 'Response', 'Headers',
  ].map((g) => [g, 'readonly']));
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [{
      files: ['**/*.mjs'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals },
      rules: { 'no-undef': 'error', 'no-unused-vars': ['error', { vars: 'all', args: 'none', caughtErrors: 'none' }] },
    }],
  });
  const results = await eslint.lintFiles(ALL);
  const msgs = results.flatMap((r) => r.messages.map((m) => `${r.filePath.slice(LIB.length + 1)}:${m.line} ${m.message}`));
  assert.deepEqual(msgs, []);
});

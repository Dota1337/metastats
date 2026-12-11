// Prueft scripts/lib/env-file.mjs:
// 1. Differenztest: jede eingefrorene Original-Kopie (env-file.originals.mjs)
//    und ihr Ersatz liefern auf denselben Dateien dasselbe Ergebnis — oder
//    denselben Fehler. Ausgefuehrt werden nur die Funktionstexte, nie Skripte.
// 2. Die umgestellten Skripte importieren nur Namen, die es gibt, und tragen
//    keine eigene Kopie mehr.
// 3. Waechter: keine NEUE Kopie in scripts/ — die Liste der Dateien, die noch
//    eine eigene haben, darf nur schrumpfen.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BOX_ENV_FILE, parseEnvText, readEnvObject, fillProcessEnv } from './env-file.mjs';
import { ORIGINALS } from './env-file.originals.mjs';
import { parseImports } from './import-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const MODULE = join(HERE, 'env-file.mjs');

const tmp = mkdtempSync(join(tmpdir(), 'env-file-test-'));
const LOCAL = join(tmp, '.env.local');
const BOX = join(tmp, 'box-env');
const SCRIPTS_DIR = join(tmp, 'scripts');
after(() => rmSync(tmp, { recursive: true, force: true }));

// Ausgedachte Inhalte — nie echte Werte. Deckt die Eigenheiten aller Varianten ab.
const TEXTS = [
  'A=1\nB=2\n',
  'A=1\r\nB=two words\r\n',
  '# c=1\n  # d=2\nE=3\n#F=4\n',
  'URL=postgres://u:p@h/db?x=1\nH=a#b\nI==\n',
  'Q1="x"\nQ2=\'y\'\nQ3="z\nQ4=""\nQ5=\'\'\nQ6="a"b"\nQ7=\'a"\n',
  'export K=v\nexport  L = w\n',
  ' K2 = v2 \nk3=lower\nMixed_Case=1\n\tTAB=1\n',
  'EMPTY=\nX=\nY= \n',
  'D=first\nD=second\nE=\nE=filled\nA=\nA=second\n',
  '\uFEFFA=1\nB=2',
  '',
  'A=1',
  'A=1\rB=2\nC=3\r\n',
  '1A=x\n_U=x\n-N=x\nA.B=x\n',
  'noequals\n=novalue\n  =x\n',
  'A=1\r\nA=2\r\nQ1="q"\r\n',
  'RIOT_API_KEY=first\nRIOT_API_KEY=second\nR2=" pad "\nR3=\' x\' \n',
  '# RIOT_API_KEY=kommentar\n RIOT_API_KEY = spaced \nR4="unpaar\nR5=unpaar\'\n',
];
const PREFILLS = [{}, { A: 'pre', D: 'env', Q1: 'pre' }, { A: '', D: '', E: '', RIOT_API_KEY: '' },
  { K2: 'x', 'export K': 'y', RIOT_API_KEY: 'pre' }];

function setFiles(local, box) {
  for (const [p, t] of [[LOCAL, local], [BOX, box]]) {
    if (t == null) rmSync(p, { force: true });
    else writeFileSync(p, t);
  }
}

/** Je Inhalt vier Lagen: beide Dateien, nur lokal, nur Server, keine. */
function* scenarios() {
  for (let i = 0; i < TEXTS.length; i++) {
    const local = TEXTS[i];
    const box = TEXTS[(i + 5) % TEXTS.length];
    for (const [l, b] of [[local, box], [local, null], [null, box], [null, null]]) yield [l, b];
  }
}

const BOX_LITERAL = "'/etc/metastats-crawler/env'";

function original(v, proc) {
  const o = ORIGINALS[v];
  const text = o.text.replaceAll(BOX_LITERAL, JSON.stringify(BOX));
  return new Function('process', 'existsSync', 'readFileSync', 'resolve', '__dirname', `${text}\nreturn ${o.name};`)(
    proc, existsSync, readFileSync, resolve, SCRIPTS_DIR);
}

function outcome(fn) {
  try { return { ok: true, value: fn() }; } catch (e) { return { ok: false, code: e.code, message: e.message }; }
}

const localPath = () => resolve(tmp, '.env.local');
const besideScripts = () => resolve(SCRIPTS_DIR, '..', '.env.local');

// Variante → Ersatz, genau so, wie die Skripte ihn aufrufen.
const FILL = {
  V1: (env) => fillProcessEnv([localPath()], { env }),
  V4: (env) => fillProcessEnv([BOX, localPath()], { env }),
  V5: (env) => fillProcessEnv([BOX, localPath()], { env }),
  V6: (env) => fillProcessEnv([BOX, localPath()], { env }),
  V7: (env) => fillProcessEnv([BOX, localPath()], { env }),
  V9: (env) => fillProcessEnv([BOX, localPath()], { dialect: 'plain-unquote', env }),
  V12: (env) => fillProcessEnv([BOX, localPath()], { dialect: 'plain-unquote', env }),
  V10: (env) => fillProcessEnv([BOX, localPath()], { dialect: 'strict-unquote', split: 'lf', env }),
  V11: (env) => fillProcessEnv([localPath()], { dialect: 'strict', split: 'lf', env }),
  V15: (env) => fillProcessEnv([BOX, localPath()], { env }),
  V18: (env) => fillProcessEnv([localPath()], { dialect: 'strict-quote', env }),
};

test('Originale vollstaendig, Server-Pfad wird im Test wirklich umgelenkt', () => {
  assert.deepEqual(Object.keys(ORIGINALS).sort(), ['V1', 'V10', 'V11', 'V12', 'V14', 'V15', 'V16', 'V17', 'V18', 'V19',
    'V2', 'V20', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9']);
  for (const v of ['V4', 'V5', 'V6', 'V7', 'V9', 'V10', 'V12', 'V15']) {
    assert.ok(ORIGINALS[v].text.includes(BOX_LITERAL), `${v} liest die Server-Datei`);
  }
  assert.equal(BOX_ENV_FILE, '/etc/metastats-crawler/env');
});

test('Differenztest: fuellende Varianten (V1, V4-V7, V9-V12)', () => {
  let changed = 0;
  for (const [v, neu] of Object.entries(FILL)) {
    for (const [l, b] of scenarios()) {
      setFiles(l, b);
      for (const pre of PREFILLS) {
        const proc = { env: { ...pre }, cwd: () => tmp };
        const a = outcome(() => original(v, proc)());
        const env = { ...pre };
        const n = outcome(() => neu(env));
        assert.equal(n.ok, a.ok, `${v} Fehlerfall ${JSON.stringify([l, b, pre])}`);
        assert.deepEqual(env, proc.env, `${v} ${JSON.stringify([l, b, pre])}`);
        if (JSON.stringify(proc.env) !== JSON.stringify(pre)) changed++;
      }
    }
  }
  assert.ok(changed > 500, `Test nicht leer (${changed} Faelle mit Aenderung)`);
});

test('Differenztest: Listen- und relative Varianten V2, V3 (wirft ohne Datei), V8, V14, V16, V17, V19, V20', () => {
  const cwd = process.cwd();
  process.chdir(tmp); // V3 liest '.env.local' relativ zum Arbeitsordner
  try {
    for (const [l, b] of scenarios()) {
      setFiles(l, b);
      for (const p of [LOCAL, BOX]) {
        const a = outcome(() => original('V2', {})(p));
        const n = outcome(() => readEnvObject(p, { dialect: 'dotenv' }));
        assert.deepEqual(n, a, `V2 ${p} ${JSON.stringify([l, b])}`);
      }
      const a3 = outcome(() => original('V3', {})());
      const n3 = outcome(() => readEnvObject('.env.local', { dialect: 'strict', missing: 'throw' }));
      assert.deepEqual(n3, a3, `V3 ${JSON.stringify(l)}`);
      if (l == null) assert.equal(n3.ok, false, 'V3 wirft ohne Datei');
      const a8 = outcome(() => original('V8', {})());
      const n8 = outcome(() => readEnvObject(besideScripts(), { dialect: 'strict' }));
      assert.deepEqual(n8, a8, `V8 ${JSON.stringify(l)}`);
      for (const pre of PREFILLS) {
        const a14 = outcome(() => original('V14', { env: { ...pre } })());
        const n14 = outcome(() => fillProcessEnv([besideScripts()], { dialect: 'strict', env: { ...pre } }));
        assert.deepEqual(n14, a14, `V14 ${JSON.stringify([l, pre])}`);
        // V16 (build-comp-merges) und V17 (publish-*) lesen '.env.local' relativ.
        for (const [v, call] of [['V16', (o) => o('.env.local')], ['V17', (o) => o()]]) {
          const proc = { env: { ...pre }, cwd: () => tmp };
          const a = outcome(() => call(original(v, proc)));
          const env = { ...pre };
          const n = outcome(() => fillProcessEnv(['.env.local'], { dialect: 'strict-dq', env }));
          assert.equal(n.ok, a.ok, `${v} Fehlerfall`);
          assert.deepEqual(env, proc.env, `${v} ${JSON.stringify([l, pre])}`);
        }
        // V20 (refresh-highelo-marketvalues): nur RIOT_API_KEY, Umgebung zuerst.
        const a20 = outcome(() => original('V20', { env: { ...pre }, cwd: () => tmp })());
        const n20 = outcome(() => {
          let API_KEY = pre.RIOT_API_KEY;
          if (!API_KEY && existsSync(resolve(tmp, '.env.local'))) API_KEY = readEnvObject(resolve(tmp, '.env.local')).RIOT_API_KEY;
          return API_KEY;
        });
        assert.deepEqual(n20, a20, `V20 ${JSON.stringify([l, pre])}`);
      }
      // V19 (sync-vercel-blob-env): Liste, Anfuehrungszeichen nur paarweise.
      for (const p of [LOCAL, BOX]) {
        assert.deepEqual(outcome(() => readEnvObject(p, { dialect: 'dotenv-pair' })), outcome(() => original('V19', {})(p)),
          `V19 ${p} ${JSON.stringify([l, b])}`);
      }
    }
  } finally {
    process.chdir(cwd);
  }
});

test('Eigenheiten, die bewusst erhalten bleiben', () => {
  // strict nach '\n' getrennt liest Windows-Zeilenenden gar nicht (V10/V11).
  assert.deepEqual(parseEnvText('A=1\r\nB=2\r\n', { dialect: 'strict', split: 'lf' }), []);
  assert.deepEqual(parseEnvText('A=1\r\nB=2\r\n', { dialect: 'strict' }), [['A', '1'], ['B', '2']]);
  // plain laesst Anfuehrungszeichen stehen, dotenv nimmt je eines weg.
  assert.deepEqual(parseEnvText('A="x"'), [['A', '"x"']]);
  assert.deepEqual(parseEnvText("A='x'", { dialect: 'dotenv' }), [['A', 'x']]);
  // fuellen: gesetzter Wert bleibt, leerer wird gefuellt, erste Zeile gewinnt.
  const env = { A: 'gesetzt', B: '' };
  fillProcessEnv([LOCAL], { env: env }); // Datei kann fehlen → nichts passiert
  setFiles('A=neu\nB=1\nB=2\nC=3\nC=4\n', null);
  fillProcessEnv([LOCAL], { env });
  assert.deepEqual(env, { A: 'gesetzt', B: '1', C: '3' });
  // Liste: letzte Zeile gewinnt.
  assert.deepEqual(readEnvObject(LOCAL), { A: 'neu', B: '2', C: '4' });
  assert.throws(() => parseEnvText('A=1', { dialect: 'gibtsnicht' }), /unbekannte Leseweise/);
  assert.throws(() => parseEnvText('A=1', { split: 'cr' }), /unbekannte Zeilentrennung/);
});

test('liest beim Import nichts: process.env nur als Vorgabe von fillProcessEnv', () => {
  const code = readFileSync(MODULE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hits = code.match(/process\.env/g) ?? [];
  assert.equal(hits.length, 1);
  assert.match(code, /export function fillProcessEnv\([^)]*env = process\.env/);
});

test('laedt ohne Test-Hook (wie auf der Box)', () => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(pathToFileURL(MODULE).href)}); console.log(Object.keys(m).sort().join(','));`],
  { env, encoding: 'utf8' }).trim();
  assert.equal(out, 'BOX_ENV_FILE,fillProcessEnv,parseEnvText,readEnvObject');
});

// ---------------------------------------------------------------------------
// Umgestellte Skripte und Waechter

// Diese Dateien nutzen env-file.mjs (Welle 1 und 2, 10.12.2026).
const CONVERTED = [
  'classify-tft-pros', 'crawl-tft-pro-categories', 'crawl-tft-pro-players', 'crawl-tft-pro-portal-stats',
  'crawl-tft-tournaments', 'crawl-tft-tpc-roster', 'enrich-tft-esportsearnings', 'enrich-tft-pro-history',
  'validate-tft-pro-rank', 'validate-tft-pros-loop',
  'apply-migrations', 'refresh-pros-marketvalue', 'refresh-supabase-key', 'sync-github-secrets',
  'anon-lockout', 'db-exec',
  'deploy-revalidate-secret', 'rotate-refresh-token', 'supabase-restart',
  'check-companion-data',
  // Welle 2: Sammler und Waechter auf der Box
  'build-comp-catalog', 'close-tft-set', 'collect-tft-low', 'freeze-marketvalue-peaks', 'precompute-comp-windows',
  'build-player-scoring-population', 'collect-tft-apex', 'collect-tft-ladder',
  'collect-tft-marketvalues', 'daily-marketvalue-snapshot', 'sync-marketvalue-to-supabase',
  'aggregate-lol-builds', 'collect-lol-matches', 'aggregate-position-observations', 'fetch-tft-live-standings',
  'backfill-companion-placements', 'health-monitor', 'lol-key-check', 'vercel-build-check',
  'refresh-riot-key', 'relabel-tft-bpatch',
  // Welle 2b: anders gebaute Kopien
  'recount-comp-day', 'build-comp-merges', 'publish-lol-builds', 'publish-meta-pulse-diffs',
  'backfill-tft-rank-logs', 'sync-vercel-blob-env', 'refresh-highelo-marketvalues',
].map((n) => `scripts/${n}.mjs`);

// Dateien, die NOCH eine eigene Kopie tragen. Darf nur schrumpfen: eine neue
// Kopie macht den Test rot, eine umgestellte Datei muss hier raus.
const KNOWN_COPIES = new Set([
  // bleibt: refresh-api darf nur feste Namen aus process.env lesen (refresh-api-env.test.mjs)
  'scripts/refresh-api-server.mjs',
  // liest gezielt nur BLOB_READ_WRITE_TOKEN, erste Zeile gewinnt — kein allgemeines Einlesen
  'scripts/mirror-tft-icons.mjs',
  // oeffentlicher Name loadEnv der Vertragspruefung (eigene Leseweise: eingerueckte
  // Kommentare); seit der Aufteilung (11.12.2026) in contracts/core.mjs
  'scripts/lib/contracts/core.mjs',
]);

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');

/** Traegt die Datei eine eigene Einlese-Kopie? (Name ODER Form) */
function hasOwnLoader(src) {
  const s = stripComments(src);
  if (/^(?:export\s+)?(?:async\s+)?function\s+(?:loadEnv|readEnv|loadDotEnv|parseEnv|loadEnvFile|readEnvFile|loadEnvLocal|readDotEnv)\b/m.test(s)) return true;
  // Pfade in Aufrufen von env-file.mjs selbst zaehlen nicht.
  const rest = s.split('\n').filter((l) => !/\b(?:fillProcessEnv|readEnvObject)\(/.test(l)).join('\n');
  const envPath = /['"`][^'"`\n]*(?:\.env\.local|metastats-crawler\/env)['"`]/.test(rest);
  const parsesLines = /indexOf\(\s*['"]=['"]\s*\)|\)=\(\.\*\)|\)\s*=\s*\(\.\*\??\)|split\(\s*['"]=['"]/.test(s);
  return envPath && parsesLines;
}

function scriptFiles() {
  const out = execFileSync('git', ['ls-files', 'scripts'], { cwd: ROOT, encoding: 'utf8' });
  // eine Unterordner-Ebene unter scripts/lib mitpruefen (z. B. scripts/lib/contracts/)
  return out.split('\n').filter((f) => /^scripts\/(?:lib\/(?:[^/]+\/)?)?[^/]+\.mjs$/.test(f)
    && !/\.test\.mjs$/.test(f) && !/^scripts\/lib\/env-file(?:\.originals)?\.mjs$/.test(f));
}

test('umgestellte Skripte: Import vorhanden, nur bekannte Namen, keine eigene Kopie', () => {
  const exported = new Set(['BOX_ENV_FILE', 'parseEnvText', 'readEnvObject', 'fillProcessEnv']);
  for (const f of CONVERTED) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    const imp = parseImports(src).filter((i) => i.spec === './lib/env-file.mjs');
    assert.equal(imp.length, 1, `${f}: genau ein Import von ./lib/env-file.mjs`);
    for (const n of imp[0].names) assert.ok(exported.has(n), `${f}: ${n} gibt es nicht`);
    assert.equal(hasOwnLoader(src), false, `${f}: traegt noch eine eigene Kopie`);
  }
});

test('Waechter: keine neue Kopie, Liste nur mit echten Kopien', () => {
  const found = scriptFiles().filter((f) => hasOwnLoader(readFileSync(join(ROOT, f), 'utf8')));
  const neu = found.filter((f) => !KNOWN_COPIES.has(f));
  assert.deepEqual(neu, [], 'neue eigene Kopie — bitte scripts/lib/env-file.mjs nutzen');
  const weg = [...KNOWN_COPIES].filter((f) => !found.includes(f));
  assert.deepEqual(weg, [], 'umgestellt — bitte aus KNOWN_COPIES in env-file.test.mjs streichen');
});

test('Erkenner: Gegenproben', () => {
  assert.equal(hasOwnLoader("function loadEnv() {}"), true);
  assert.equal(hasOwnLoader("const t = readFileSync('.env.local','utf8'); for (const l of t.split('\\n')) { const i = l.indexOf('='); }"), true);
  assert.equal(hasOwnLoader("import { fillProcessEnv } from './lib/env-file.mjs';\n// function loadEnv() alt\n"), false);
  assert.equal(hasOwnLoader("const p = '.env.local'; // nur erwaehnt\n"), false);
  // Aufruf der neuen Datei + eigenes --x=y-Zerlegen ist keine Kopie (crawl-tft-pro-players).
  assert.equal(hasOwnLoader("fillProcessEnv([resolve(process.cwd(), '.env.local')]);\nconst eq = raw.indexOf('=');\n"), false);
});

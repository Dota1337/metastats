// Tests fuer den Leck-Schutz (lib/leak-policy.mjs, secret-redact.mjs, write-gate.mjs).
// Pruefwerte werden zur Laufzeit zusammengesetzt (j(...)) — als Literal im
// oeffentlichen Repo wuerden GitHubs Push-Schutz und gitleaks anschlagen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  geheimeWerte, redactText, redactDeep, withholdDeep, checkLeak, wrapCommand, beruehrtGeheimnis, imProjekt, FALLE_MARKE,
} from './leak-policy.mjs';

const j = (...t) => t.join('');
const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..');

const FAKE_ENV = {
  SUPABASE_SERVICE_ROLE_KEY: j('sb_', 'secret_', 'AbCdEfGhIjKlMnOpQrStUvWxYz012'),
  REFRESH_API_TOKEN: j('Zq8', 'Lw2Xv9Pn4Rt7Ky1Hm6Bc3Df5Gj0Ns8Ua'),
  DATABASE_URL: j('postgresql://postgres.abc:', 'Pw9xQ2mZ7kLs', '@aws-0-eu.pooler.supabase.com:6543/postgres'),
  NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: j('sb_', 'publishable_', 'OeffentlichOeffentlich123456'),
  OVERWOLF_APP_SECRET: 'oeffentlich-in-der-app-0123456789',
  SNAPSHOT_MANIFEST_URL: 'https://example.public.blob.vercel-storage.com/manifest.json',
  KURZ: 'abc123',
  ZAHL: '123456789012345',
};
const werte = geheimeWerte(FAKE_ENV);

test('geheimeWerte: oeffentliche, kurze und reine Adressen bleiben draussen', () => {
  const namen = new Set(werte.map((w) => w.name));
  assert.ok(namen.has('SUPABASE_SERVICE_ROLE_KEY'));
  assert.ok(namen.has('REFRESH_API_TOKEN'));
  assert.ok(namen.has('DATABASE_URL:passwort'));
  for (const n of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'OVERWOLF_APP_SECRET', 'SNAPSHOT_MANIFEST_URL', 'KURZ', 'ZAHL']) {
    assert.ok(!namen.has(n), `${n} darf nicht als Geheimnis gelten`);
  }
});

test('redactText: echte Werte werden geschwaerzt, oeffentliche bleiben', () => {
  const ein = `a ${FAKE_ENV.REFRESH_API_TOKEN} b ${FAKE_ENV.NEXT_PUBLIC_SUPABASE_URL} c ${FAKE_ENV.OVERWOLF_APP_SECRET}`;
  const r = redactText(ein, { werte });
  assert.ok(!r.text.includes(FAKE_ENV.REFRESH_API_TOKEN));
  assert.ok(r.text.includes('[geheim:REFRESH_API_TOKEN,'));
  assert.ok(r.text.includes(FAKE_ENV.NEXT_PUBLIC_SUPABASE_URL));
  assert.ok(r.text.includes(FAKE_ENV.OVERWOLF_APP_SECRET));
  // auch URL-kodiert
  const kodiert = redactText(`x=${encodeURIComponent(FAKE_ENV.DATABASE_URL)}`, { werte });
  assert.ok(!kodiert.text.includes('Pw9xQ2mZ7kLs'));
});

const MUSTERFAELLE = [
  ['jwt', j('eyJhbGciOiJIUzI1NiJ9', '.', 'eyJyb2xlIjoic2VydmljZV9yb2xlIn0', '.', 'abcdefghijklmnopqrstuvwxyz012345')],
  ['supabase-secret', j('sb_secret_', 'Q1'.repeat(12))],
  ['supabase-pat', j('sbp_', '0123456789abcdef0123456789abcdef01234567')],
  ['riot', j('RGAPI-', ['1'.repeat(8), 'a'.repeat(4), 'b'.repeat(4), 'c'.repeat(4), 'd'.repeat(12)].join('-'))],
  ['github', j('github_pat_', '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV')],
  ['github', j('gh', 'p_', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ')],
  ['anthropic', j('sk-', 'ant-', 'api03-abcdefghijklmnopqrstuvwxyz')],
  ['vercel-blob', j('vercel_blob_', 'rw_', 'AbCdEfGhIjKlMnOp_QrStUvWxYz0123456789')],
  ['vercel', j('vc', 'p_', 'AbCdEfGhIjKlMnOpQrStUvWxYz012345')],
  ['cloudflare', j('cf', 'at_', 'AbCdEfGhIjKlMnOpQrStUvWxYz012345')],
];

test('redactText: jedes Schluessel-Format wird erkannt', () => {
  for (const [name, wert] of MUSTERFAELLE) {
    const r = redactText(`vorher ${wert} nachher`, { werte: [] });
    assert.ok(!r.text.includes(wert), `${name} nicht geschwaerzt`);
    assert.ok(r.text.includes(`[geheim:${name},`), `${name}: falsche Marke in ${r.text}`);
    assert.ok(r.text.startsWith('vorher ') && r.text.endsWith(' nachher'));
  }
});

test('redactText: Kontext-Regeln (Passwort, Kopfzeile, JSON, KEY=Wert, Tabelle, Nachbar)', () => {
  const pk = j('-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END ', 'PRIVATE KEY-----');
  const faelle = [
    [j('postgres://user:', 'GeheimPass99', '@host:5432/db'), 'GeheimPass99', 'postgres://user:'],
    [j('Authorization: Bearer ', 'abcdefghijklmnopqrstuvwxyz0123'), 'abcdefghijklmnopqrstuvwxyz0123', 'Authorization: Bearer '],
    [j('-H "apikey: ', 'abcdefghijklmnopqrstuvwxyz0123"'), 'abcdefghijklmnopqrstuvwxyz0123', 'apikey: '],
    [j('{"db_schema":"public","jwt_secret":"', 'superlangesgeheimnis0123456789', '"}'), 'superlangesgeheimnis0123456789', '"db_schema":"public"'],
    [j('CONTRACTS_READ_TOKEN=', 'f00dbabe0123456789abcdef'), 'f00dbabe0123456789abcdef', 'CONTRACTS_READ_TOKEN='],
    [j('Environment=A=1 CRON_SECRET=', 'q1w2e3r4t5y6u7i8'), 'q1w2e3r4t5y6u7i8', 'Environment=A=1 CRON_SECRET='],
    [j('INTERNAL_DASHBOARD_SECRET      ', 'z9'.repeat(8)), 'z9'.repeat(8), 'INTERNAL_DASHBOARD_SECRET'],
    [j('{"key":"CRON_SECRET","target":["production"],"value":"', 'nachbarwert012345', '"}'), 'nachbarwert012345', '"key":"CRON_SECRET"'],
    [pk, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', ''],
    [j('A=1\0DATABASE_URL=', 'postgresql://u:pw0123456@h/d', '\0B=2'), 'pw0123456', 'A=1'],
  ];
  for (const [ein, geheim, bleibt] of faelle) {
    const r = redactText(ein, { werte: [] });
    assert.ok(!r.text.includes(geheim), `nicht geschwaerzt: ${ein.slice(0, 40)}`);
    if (bleibt) assert.ok(r.text.includes(bleibt), `Kontext verloren: ${r.text}`);
  }
});

test('redactText: normaler Text bleibt byte-gleich', () => {
  const normal = [
    'export const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || \'\';',
    'NEXT_PUBLIC_SUPABASE_URL= SUPABASE_SERVICE_ROLE_KEY= GH_TOKEN=',
    '{"output_tokens": 1234, "name": "metastats", "status": "ok"}',
    'commit 289d10c7 fix(tft/comps): Comp-Detail fasst in der Datenbank zusammen',
    'https://metastats.gg/api/tft/comps?region=euw1 HTTP 200 651 KB',
    'C:\\Users\\dtaub\\AppData\\Local\\Temp\\claude\\s\\860846290688\\scratchpad\\forgetest2.mjs',
    'Signierschluessel HS256 revoked geaendert 2026-12-13T15:20:50.898+00:00',
  ].join('\n');
  assert.equal(redactText(normal, { werte }).text, normal);
});

test('redactText: muster=false (Repo-Dateien) laesst Schein-Passwoerter stehen, echte Werte nicht', () => {
  const ein = `const url = 'postgres://u:geheim@h/d'; // ${FAKE_ENV.REFRESH_API_TOKEN}`;
  const r = redactText(ein, { werte, muster: false });
  assert.ok(r.text.includes('postgres://u:geheim@h/d'));
  assert.ok(!r.text.includes(FAKE_ENV.REFRESH_API_TOKEN));
});

test('redactText: Hash-Liste fuer Werte, die nur auf der Box liegen', () => {
  const box = j('BoxNurHier', '0123456789abcdefXYZ');
  const hashes = new Map([[createHash('sha256').update(box).digest('hex'), 'BOX_ONLY_TOKEN']]);
  const r = redactText(`wert: ${box}.`, { werte: [], hashes, muster: false });
  assert.ok(!r.text.includes(box));
  assert.ok(r.text.includes('[geheim:BOX_ONLY_TOKEN,'));
});

test('redactText: ungünstige Eingaben bleiben schnell (perf-critic A1)', () => {
  const boese = [
    'eyJ'.repeat(10_000),
    `${j('sb_', 'secret_')}`.repeat(3000),
    'a'.repeat(30_000),
    `${'"secret":"'.repeat(2000)}x`,
    `${'Authorization: Bearer '.repeat(1500)}`,
    `${'A_TOKEN='.repeat(4000)}`,
  ];
  for (const b of boese) {
    const t = performance.now();
    redactText(b, { werte, hashes: new Map([['00', 'X']]) });
    const ms = performance.now() - t;
    assert.ok(ms < 60, `${b.slice(0, 12)}…: ${ms.toFixed(1)} ms`);
  }
});

test('redactDeep/withholdDeep: Form bleibt gleich', () => {
  const resp = { stdout: `x ${FAKE_ENV.REFRESH_API_TOKEN}`, stderr: '', interrupted: false, isImage: false, n: 3, a: ['ok', FAKE_ENV.REFRESH_API_TOKEN] };
  const z = { treffer: 0 };
  const neu = redactDeep(resp, { werte }, z);
  assert.deepEqual(Object.keys(neu), Object.keys(resp));
  assert.equal(neu.interrupted, false);
  assert.equal(neu.n, 3);
  assert.equal(neu.stderr, '');
  assert.equal(z.treffer, 2);
  const w = withholdDeep(resp, 'H');
  assert.equal(w.stdout, 'H');
  assert.equal(w.stderr, '');
  assert.equal(w.n, 3);
});

test('checkLeak: bekannte Geheimnis-Abrufe werden gesperrt', () => {
  const gesperrt = [
    ['Bash', 'curl -s https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/postgrest -H "Authorization: Bearer $T"'],
    ['Bash', 'node -e "fetch(\'https://api.supabase.com/v1/projects/\'+ref+\'/postgrest\')"'],
    ['Bash', 'node -e "get(\'https://api.supabase.com/v1/projects/x/config/auth\')"'],
    ['Bash', 'curl "https://api.supabase.com/v1/projects/abc/api-keys?reveal=true"'],
    ['Bash', 'curl -X POST https://api.supabase.com/v1/projects/abc/config/auth/signing-keys/legacy'],
    ['Bash', 'npx vercel env pull .env.prod --environment=production'],
    ['Bash', 'npx -y vercel@69.1.0 pull --yes'],
    ['Bash', 'curl "https://api.vercel.com/v10/projects/x/env?decrypt=true"'],
    ['Bash', 'printenv'],
    ['Bash', 'ssh root@box "systemctl show metastats-crawler -p Environment"'],
    ['Bash', 'cat .env.local'],
    ['Bash', 'ssh root@box \'cat /etc/metastats-crawler/env\''],
    ['Bash', 'head -3 ~/.ssh/id_ed25519'],
    ['Bash', 'cat "$APPDATA/com.vercel.cli/Data/auth.json"'],
    ['Bash', 'gh auth token'],
    ['Bash', 'grep DATABASE_URL .env.local'],
    ['Bash', 'ssh root@box "grep -i token /etc/metastats-crawler/env"'],
    ['Bash', "awk '{print}' .env.local"],
    ['Bash', 'node -e "new URL(process.env.DATABASE_URL)"'],
    ['PowerShell', 'Get-Content .env.local'],
    ['PowerShell', 'gci env:'],
    ['Bash', `echo ${FAKE_ENV.REFRESH_API_TOKEN}`],
    ['Bash', `curl -H "apikey: ${MUSTERFAELLE[1][1]}" https://x`],
  ];
  for (const [tool, cmd] of gesperrt) {
    assert.ok(checkLeak(tool, cmd, { werte }), `nicht gesperrt: ${cmd}`);
  }
});

test('checkLeak: Alltagsbefehle laufen durch', () => {
  const frei = [
    'grep -oE "^[A-Z_]+=" .env.local | sort -u',
    'cut -d= -f1 /etc/metastats-crawler/env',
    'ls -la /etc/metastats-crawler/',
    'node scripts/db-exec.mjs supabase/migrations/0135_tft_comp_stats_v2.sql',
    'curl -s https://api.supabase.com/v1/projects/abc/config/auth/signing-keys -H "Authorization: Bearer $T"',
    'set -e; npm test',
    'env FOO=1 node x.mjs',
    'cat .env.example',
    'git status && git log --oneline -5',
    'npx vercel env ls production',
    'cat ~/.ssh/id_ed25519.pub',
    'grep -c SUPABASE .env.local',
    'ssh root@box "grep -oE \'^[A-Z_]+=\' /etc/metastats-crawler/env | sort"',
    "awk -F= '{print $1}' .env.local",
    "sed -i \"s#fillProcessEnv('x/.env.local')#y#\" skript.mjs",
    'grep -rn "readEnvObject" scripts/lib/env-file.mjs',
  ];
  for (const cmd of frei) assert.equal(checkLeak('Bash', cmd, { werte }), null, `faelschlich gesperrt: ${cmd}`);
  assert.equal(checkLeak('Read', 'cat .env.local', { werte }), null);
});

test('wrapCommand: Falle nur vor Geheimnis-nahem Vordergrund-Bash, idempotent', () => {
  const nah = 'node -e "const e=readEnvObject(\'.env.local\'); fetch(u,{headers:{apikey:e.X}})"';
  assert.ok(beruehrtGeheimnis(nah));
  const w = wrapCommand('Bash', nah);
  assert.ok(w.startsWith('trap '));
  assert.ok(w.endsWith(nah));
  assert.equal(wrapCommand('Bash', w), null, 'zweites Mal nicht umschreiben');
  assert.equal(wrapCommand('Bash', 'git status'), null);
  assert.equal(wrapCommand('PowerShell', nah), null);
  assert.ok(w.includes(FALLE_MARKE));
});

test('wrapCommand: Falle verwandelt Fehler in Erfolg mit Hinweis, cd bleibt in derselben Shell', { skip: spawnSync('bash', ['-c', 'true']).status !== 0 }, () => {
  const w = wrapCommand('Bash', 'echo "x $DATABASE_URL"; exit 7');
  const r = spawnSync('bash', ['-c', w], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /\[metastats: Exit-Code 7\]/);
  const ok = spawnSync('bash', ['-c', wrapCommand('Bash', 'echo $API_KEY_X ok')], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.ok(!ok.stdout.includes('Exit-Code'));
});

test('imProjekt', () => {
  assert.ok(imProjekt('D:/Metastats/metastats/app/x.ts', 'D:\\Metastats\\metastats'));
  assert.ok(!imProjekt('C:/Users/x/AppData/Local/Temp/out.txt', 'D:/Metastats/metastats'));
});

// ---------------------------------------------------------------- Hook als Prozess

function hookLauf(skript, input, projectDir, env = {}) {
  const r = spawnSync(process.execPath, [join(HOOKS, skript)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    // Eigenes Leck-Protokoll je Testordner: sonst landen die Testtreffer im echten ~/.claude-Protokoll.
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, SECRET_REDACT: '', SECRET_GATE: '', LEAK_LOG_FILE: join(projectDir, 'leak-log.jsonl'), ...env },
  });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

test('secret-redact.mjs: schwaerzt Bash-Ausgabe, laesst Sauberes und Bilder in Ruhe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leak-test-'));
  try {
    writeFileSync(join(dir, '.env.local'), `REFRESH_API_TOKEN=${FAKE_ENV.REFRESH_API_TOKEN}\n`);
    const resp = { stdout: `antwort ${FAKE_ENV.REFRESH_API_TOKEN}`, stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
    const a = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'x' }, tool_response: resp }, dir);
    assert.equal(a.status, 0);
    assert.equal(a.stderr, '');
    const neu = a.out.hookSpecificOutput.updatedToolOutput;
    assert.deepEqual(Object.keys(neu), Object.keys(resp));
    assert.ok(!neu.stdout.includes(FAKE_ENV.REFRESH_API_TOKEN));
    // Leck-Protokoll: im Testordner (nicht in ~/.claude), mit Feld + Regel, ohne den Wert.
    const log = readFileSync(join(dir, 'leak-log.jsonl'), 'utf8');
    assert.match(log, /"pfad":"stdout","regeln":\["REFRESH_API_TOKEN"\]/);
    assert.ok(!log.includes(FAKE_ENV.REFRESH_API_TOKEN));

    const sauber = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response: { stdout: 'nichts', stderr: '' } }, dir);
    assert.equal(sauber.out, null);

    const bild = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: { type: 'image', file: { base64: FAKE_ENV.REFRESH_API_TOKEN } } }, dir);
    assert.equal(bild.out, null);

    const aus = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response: resp }, dir, { SECRET_REDACT: '0' });
    assert.equal(aus.out, null);

    const kaputt = hookLauf('secret-redact.mjs', '{kein json', dir);
    assert.match(kaputt.out.systemMessage, /UNGEPRUEFT/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('secret-redact.mjs: abgelegte Grossausgabe (persistedOutputPath) wird auf der Platte geschwaerzt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leak-test-'));
  try {
    writeFileSync(join(dir, '.env.local'), `REFRESH_API_TOKEN=${FAKE_ENV.REFRESH_API_TOKEN}\n`);
    const datei = join(dir, 'gross.txt');
    writeFileSync(datei, `${'x'.repeat(50_000)}${FAKE_ENV.REFRESH_API_TOKEN}`);
    const a = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response: { stdout: 'Vorschau', stderr: '', persistedOutputPath: datei } }, dir);
    assert.ok(a.out?.hookSpecificOutput, 'Treffer in der Datei muss gemeldet werden');
    assert.ok(!readFileSync(datei, 'utf8').includes(FAKE_ENV.REFRESH_API_TOKEN));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('secret-redact.mjs: Repo-Datei per Read nur nach Werten, nicht nach Mustern', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leak-test-'));
  try {
    writeFileSync(join(dir, '.env.local'), `REFRESH_API_TOKEN=${FAKE_ENV.REFRESH_API_TOKEN}\n`);
    const inhalt = "const u = 'postgres://u:geheim@h/d';";
    const a = hookLauf('secret-redact.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: join(dir, 'x.test.mjs') }, tool_response: { type: 'text', file: { filePath: join(dir, 'x.test.mjs'), content: inhalt } } }, dir);
    assert.equal(a.out, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('write-gate.mjs: Leck-Sperre greift auch mit WRITE_GATE=0 und nennt den Befehl nicht', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leak-test-'));
  try {
    const cmd = 'cat .env.local';
    const a = hookLauf('write-gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, cwd: dir }, dir, { WRITE_GATE: '0' });
    assert.equal(a.out?.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(a.out.hookSpecificOutput.permissionDecisionReason, /Leck-Sperre/);
    assert.ok(!a.out.hookSpecificOutput.permissionDecisionReason.includes(cmd));

    const frei = hookLauf('write-gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, cwd: dir }, dir, { WRITE_GATE: '0', SECRET_GATE: '0' });
    assert.notEqual(frei.out?.hookSpecificOutput?.permissionDecision, 'deny');

    const nah = 'node -e "console.log(process.env.X_TOKEN)"';
    const um = hookLauf('write-gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: nah, description: 'd' }, cwd: dir }, dir, { WRITE_GATE: '0' });
    assert.ok(um.out.hookSpecificOutput.updatedInput.command.startsWith('trap '));
    assert.equal(um.out.hookSpecificOutput.updatedInput.description, 'd');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

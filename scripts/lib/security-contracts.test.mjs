// Tests fuer die Sicherheitsvertraege vom 13.12.2026:
// sicherheit/supabase-schluessel (supabase-keys.mjs) und sicherheit/vercel-env (vercel-env.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSupabaseAuthKeys } from './contracts/supabase-keys.mjs';
import { evaluateVercelEnv, readVercelToken, VERCEL_CREDENTIAL } from './contracts/vercel-env.mjs';
import { mgmtGet, parsePgUrl, maskSecrets } from './secret-safe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NOW = Date.parse('2026-12-13T16:00:00Z');
const contracts = JSON.parse(readFileSync(join(ROOT, 'infra', 'contracts.json'), 'utf8')).contracts;

// Stand vom 13.12.2026 nach der Sperre (gemessen: ES256 in_use, HS256 revoked, legacy aus).
const HEUTE = [
  { id: 'a', algorithm: 'ES256', status: 'in_use', created_at: '2026-03-22T14:59:00Z', updated_at: '2026-03-22T14:59:00Z' },
  { id: 'b', algorithm: 'HS256', status: 'revoked', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-13T15:20:50Z' },
];

test('supabase-auth-keys: heutiger Stand ist gruen', () => {
  const v = evaluateSupabaseAuthKeys({ keys: HEUTE, legacy: { enabled: false }, now: NOW });
  assert.equal(v.status, 'ok', v.detail);
});

test('supabase-auth-keys: Stand vor der Sperre (HS256 previously_used) ist rot', () => {
  const vorher = [HEUTE[0], { ...HEUTE[1], status: 'previously_used' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: vorher, legacy: { enabled: false }, now: NOW }).status, 'broken');
  const standby = [HEUTE[0], { ...HEUTE[1], status: 'standby' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: standby, legacy: { enabled: false }, now: NOW }).status, 'broken');
});

test('supabase-auth-keys: Legacy an, kein/zwei aktive, symmetrisch aktiv → rot', () => {
  assert.equal(evaluateSupabaseAuthKeys({ keys: HEUTE, legacy: { enabled: true }, now: NOW }).status, 'broken');
  assert.equal(evaluateSupabaseAuthKeys({ keys: [HEUTE[1]], legacy: { enabled: false }, now: NOW }).status, 'broken');
  const zwei = [HEUTE[0], { ...HEUTE[0], id: 'c', algorithm: 'RS256' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: zwei, legacy: { enabled: false }, now: NOW }).status, 'broken');
  const hsAktiv = [{ ...HEUTE[1], status: 'in_use' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: hsAktiv, legacy: { enabled: false }, now: NOW }).status, 'broken');
});

test('supabase-auth-keys: alter frueher genutzter Schluessel → gelb, junger → gruen', () => {
  const alt = [...HEUTE, { id: 'd', algorithm: 'ES256', status: 'previously_used', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: alt, legacy: { enabled: false }, now: NOW }).status, 'warn');
  const jung = [...HEUTE, { id: 'd', algorithm: 'ES256', status: 'previously_used', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }];
  assert.equal(evaluateSupabaseAuthKeys({ keys: jung, legacy: { enabled: false }, now: NOW }).status, 'ok');
});

test('supabase-auth-keys: kaputte Antwort ist error, nie gruen', () => {
  assert.equal(evaluateSupabaseAuthKeys({ keys: null, legacy: { enabled: false } }).status, 'error');
  assert.equal(evaluateSupabaseAuthKeys({ keys: HEUTE, legacy: {} }).status, 'error');
  assert.equal(evaluateSupabaseAuthKeys({ keys: HEUTE, legacy: null }).status, 'error');
});

const vc = contracts.find((c) => c.id === 'sicherheit/vercel-env');
const env = (key, extra = {}) => ({ key, target: ['production'], type: 'encrypted', configurationId: null, ...extra });

test('vercel-env: erlaubte Namen ohne Verknuepfung → gruen', () => {
  const v = evaluateVercelEnv({ envs: vc.allowedNames.map((k) => env(k)), allowedNames: vc.allowedNames, requiredNames: vc.requiredNames, now: NOW });
  assert.equal(v.status, 'ok', v.detail);
});

test('vercel-env: Stand vom 11.12. (Verknuepfung, fremde Namen) → rot', () => {
  const envs = [...vc.allowedNames.map((k) => env(k)), env('SUPABASE_JWT_SECRET', { configurationId: 'icfg_x' }), env('POSTGRES_PASSWORD', { configurationId: 'icfg_x' })];
  const v = evaluateVercelEnv({ envs, allowedNames: vc.allowedNames, requiredNames: vc.requiredNames, now: NOW });
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /Verknuepfung/);
  // Verknuepfung auch bei erlaubtem Namen rot
  const v2 = evaluateVercelEnv({ envs: [...vc.allowedNames.map((k) => env(k)), env('RIOT_API_KEY', { configurationId: 'icfg_y' })], allowedNames: vc.allowedNames, requiredNames: vc.requiredNames });
  assert.equal(v2.status, 'broken');
});

test('vercel-env: leere Liste / falsches Projekt → rot, kaputte Antwort → error', () => {
  assert.equal(evaluateVercelEnv({ envs: [], allowedNames: vc.allowedNames, requiredNames: vc.requiredNames }).status, 'broken');
  assert.equal(evaluateVercelEnv({ envs: null, allowedNames: vc.allowedNames }).status, 'error');
  assert.equal(evaluateVercelEnv({ envs: [], allowedNames: [] }).status, 'error');
});

test('vercel-env: Schluessel-Ablauf gelb ab 30 Tagen vorher', () => {
  const envs = vc.allowedNames.map((k) => env(k));
  const base = { envs, allowedNames: vc.allowedNames, requiredNames: vc.requiredNames, now: NOW };
  assert.equal(evaluateVercelEnv({ ...base, tokenExpires: '2027-06-01' }).status, 'ok');
  assert.equal(evaluateVercelEnv({ ...base, tokenExpires: '2026-12-31' }).status, 'warn');
  assert.equal(evaluateVercelEnv({ ...base, tokenExpires: 'morgen' }).status, 'error');
});

test('vercel-env: Schluessel nur aus ImportCredential, nie aus der Umgebung', () => {
  assert.equal(readVercelToken({ VERCEL_TOKEN: 'x', VERCEL_API_TOKEN: 'y' }), null);
  assert.equal(readVercelToken({ CREDENTIALS_DIRECTORY: join(ROOT, 'gibt-es-nicht') }), null);
  const unit = readFileSync(join(ROOT, 'infra', 'hetzner', 'metastats-contracts.service'), 'utf8');
  assert.match(unit, /^ImportCredential=metastats-vercel-api\.token$/m);
  assert.doesNotMatch(unit, /^LoadCredential=/m, 'LoadCredential liesse den ganzen Lauf ausfallen, wenn die Datei fehlt');
});

// Jeder erlaubte Name muss vom Code der Seite gelesen werden — sonst koennte
// jemand einen still angelegten Eintrag (POSTGRES_PASSWORD) einfach erlauben.
// Von Vercel selbst gesetzt und gelesen (Blob-Speicher metastats-snapshots, Vercel-eigen):
// @vercel/blob liest BLOB_READ_WRITE_TOKEN ohne token-Argument; BLOB_STORE_ID und
// BLOB_WEBHOOK_PUBLIC_KEY legt die Speicher-Anbindung an (configurationId leer).
const PLATTFORM = new Set(['BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID', 'BLOB_WEBHOOK_PUBLIC_KEY']);
function codeFiles(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) codeFiles(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(n) && !/\.test\.mjs$/.test(n)) out.push(p);
  }
  return out;
}
test('vercel-env: jeder erlaubte Name wird vom Code gelesen (Liste kann nicht still wachsen)', () => {
  const files = codeFiles(join(ROOT, 'app'));
  for (const n of readdirSync(ROOT)) if (/^(middleware|instrumentation[\w-]*|next\.config|sentry\.[\w.]+)\.(ts|mjs|js)$/.test(n)) files.push(join(ROOT, n));
  const gelesen = new Set();
  const idents = new Set();
  const texte = files.map((f) => readFileSync(f, 'utf8'));
  for (const txt of texte) {
    for (const m of txt.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g)) gelesen.add(m[1] || m[2]);
    for (const m of txt.matchAll(/process\.env\[([A-Za-z_][A-Za-z0-9_]*)\]/g)) idents.add(m[1]);
  }
  // indirekt: process.env[PUBLISHER_TOKEN_ENV] mit `PUBLISHER_TOKEN_ENV = 'NAME'` in irgendeiner Datei
  for (const txt of texte) {
    for (const m of txt.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*['"]([A-Z][A-Z0-9_]+)['"]/g)) if (idents.has(m[1])) gelesen.add(m[2]);
  }
  const ungelesen = vc.allowedNames.filter((n) => !gelesen.has(n) && !PLATTFORM.has(n));
  assert.deepEqual(ungelesen, [], 'erlaubte Namen, die kein Code liest');
  for (const n of vc.requiredNames) assert.ok(vc.allowedNames.includes(n), n);
});

test('beide Vertraege: geheimer Typ, Kennung sicherheit/', async () => {
  const { isSensitive } = await import('./contracts-alert.mjs');
  for (const id of ['sicherheit/supabase-schluessel', 'sicherheit/vercel-env']) {
    const c = contracts.find((x) => x.id === id);
    assert.ok(c, id);
    assert.ok(isSensitive(c.id, c.type), id);
  }
  for (const c of contracts.filter((x) => x.id.startsWith('sicherheit/'))) assert.ok(isSensitive(c.id, c.type), c.id);
});

test('secret-safe: mgmtGet sperrt Geheimnis-Pfade und verlangt eine Feldliste', async () => {
  await assert.rejects(mgmtGet('/v1/projects/{ref}/postgrest', { fields: ['x'], env: { SUPABASE_MANAGEMENT_TOKEN: 't' } }), /gesperrt/);
  await assert.rejects(mgmtGet('/v1/projects/{ref}/config/auth', { fields: ['x'], env: { SUPABASE_MANAGEMENT_TOKEN: 't' } }), /gesperrt/);
  await assert.rejects(mgmtGet('/v1/projects/{ref}/api-keys?reveal=true', { fields: ['x'], env: { SUPABASE_MANAGEMENT_TOKEN: 't' } }), /gesperrt/);
  await assert.rejects(mgmtGet('/v1/projects/{ref}/secrets', { fields: ['x'], env: { SUPABASE_MANAGEMENT_TOKEN: 't' } }), /gesperrt/);
  await assert.rejects(mgmtGet('/v1/projects/{ref}/api-keys/legacy', { env: { SUPABASE_MANAGEMENT_TOKEN: 't' } }), /fields/);
});

test('secret-safe: parsePgUrl gibt das Passwort nur als Laenge zurueck, maskSecrets schwaerzt', () => {
  const pw = ['Pw9x', 'Q2mZ7kLs'].join('');
  const url = `postgresql://postgres.abc:${pw}@aws-0-eu.pooler.supabase.com:6543/postgres`;
  const p = parsePgUrl(url);
  assert.equal(p.passwortLaenge, pw.length);
  assert.ok(!JSON.stringify(p).includes(pw));
  assert.equal(parsePgUrl('kaputt'), null);
  assert.ok(!maskSecrets(`x ${url}`, { DATABASE_URL: url }).includes(pw));
});

test('Box-Unit: Vercel-Schluessel nicht in der gemeinsamen Umgebungsdatei vorgesehen', () => {
  assert.ok(existsSync(join(ROOT, 'infra', 'hetzner', 'metastats-contracts.service')));
  for (const f of readdirSync(join(ROOT, 'infra', 'hetzner')).filter((n) => n.endsWith('.service') && n !== 'metastats-contracts.service')) {
    assert.doesNotMatch(readFileSync(join(ROOT, 'infra', 'hetzner', f), 'utf8'), new RegExp(VERCEL_CREDENTIAL), f);
  }
});

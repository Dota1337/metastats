// Ausweis beim Token-Tausch der Riot-Anmeldung (riot-rso-client-auth.ts) und
// der Schalter in riot-rso-config.ts. Alle Schluessel entstehen zur Laufzeit
// (generateKeyPairSync) — keine Schluessel- oder Token-Texte im Repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { resolveRsoClientAuth, CLIENT_ASSERTION_TYPE, RSO_ASSERTION_TTL_S } from './riot-rso-client-auth.ts';
import { rsoConfig, riotRsoEnabled } from './riot-rso-config.ts';
import { RSO_TOKEN_URL } from './riot-rso.ts';

const CID = 'client-id-123';
const T0 = 1_800_000_000_000;
const LINK = 'link-secret-0123456789-abcdefghijklmnopqrstuvwxyz';

const pemOf = (k) => k.export({ type: 'pkcs8', format: 'pem' });
const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const readPart = (p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));

const RSA = generateKeyPairSync('rsa', { modulusLength: 2048 });
const EC = {
  ES256: generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  ES384: generateKeyPairSync('ec', { namedCurve: 'P-384' }),
  ES512: generateKeyPairSync('ec', { namedCurve: 'P-521' }),
};
const SIG_BYTES = { ES256: 64, ES384: 96, ES512: 132 };
const HASH = { RS256: 'sha256', ES256: 'sha256', ES384: 'sha384', ES512: 'sha512' };

function sample(header = { alg: 'RS256', typ: 'JWT' }, claims = {}) {
  return [part(header), part({ iss: CID, sub: CID, aud: RSO_TOKEN_URL, ...claims }), randomBytes(32).toString('base64url')].join('.');
}

function decode(token) {
  const [h, p, s] = token.split('.');
  return { h, p, s, header: readPart(h), claims: readPart(p) };
}

function verifies(token, publicKey, alg) {
  const { h, p, s } = decode(token);
  const key = alg.startsWith('ES') ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey;
  return cryptoVerify(HASH[alg], Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
}

const resolve = (extra) => resolveRsoClientAuth({ clientId: CID, tokenUrl: RSO_TOKEN_URL, ...extra });

// ------------------------------------------------------------- Schluessel

test('RSA 2048: RS256, Kopf + Claims stimmen, exp-iat = 300, Signatur prueft, nur Formularfelder', () => {
  const s = resolve({ privateKey: pemOf(RSA.privateKey) });
  assert.equal(s.mode, 'key');
  assert.deepEqual(s.problems, []);
  const out = s.clientAuth(T0);
  assert.equal(out.headers, undefined);
  assert.deepEqual(Object.keys(out.body).sort(), ['client_assertion', 'client_assertion_type']);
  assert.equal(out.body.client_assertion_type, CLIENT_ASSERTION_TYPE);
  const { header, claims } = decode(out.body.client_assertion);
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT' });
  assert.equal(claims.iss, CID);
  assert.equal(claims.sub, CID);
  assert.equal(claims.aud, RSO_TOKEN_URL);
  assert.equal(claims.iat, T0 / 1000);
  assert.equal(claims.exp - claims.iat, RSO_ASSERTION_TTL_S);
  assert.equal(RSO_ASSERTION_TTL_S, 300);
  assert.match(claims.jti, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(verifies(out.body.client_assertion, RSA.publicKey, 'RS256'));
});

test('jti ist bei zwei Anmeldungen verschieden, iat folgt der uebergebenen Zeit', () => {
  const s = resolve({ privateKey: pemOf(RSA.privateKey) });
  const a = decode(s.clientAuth(T0).body.client_assertion).claims;
  const b = decode(s.clientAuth(T0 + 61_500).body.client_assertion).claims;
  assert.notEqual(a.jti, b.jti);
  assert.equal(b.iat - a.iat, 61);
});

for (const [alg, pair] of Object.entries(EC)) {
  test(`EC ${alg}: Signatur als r||s (${SIG_BYTES[alg]} Byte) und gegen den oeffentlichen Schluessel gueltig`, () => {
    const s = resolve({ privateKey: pemOf(pair.privateKey) });
    assert.equal(s.mode, 'key');
    const token = s.clientAuth(T0).body.client_assertion;
    const { header, s: sig } = decode(token);
    assert.equal(header.alg, alg);
    assert.equal(Buffer.from(sig, 'base64url').length, SIG_BYTES[alg]);
    assert.ok(verifies(token, pair.publicKey, alg));
  });
}

test('PEM mit woertlichem \\n (eine Zeile, wie in Vercel) und JWK werden gelesen', () => {
  const oneLine = pemOf(EC.ES256.privateKey).replace(/\n/g, '\\n');
  assert.ok(!oneLine.includes('\n'));
  assert.equal(resolve({ privateKey: oneLine }).mode, 'key');

  const jwk = { ...EC.ES384.privateKey.export({ format: 'jwk' }), kid: 'jwk-kid-1' };
  const s = resolve({ privateKey: JSON.stringify(jwk) });
  assert.equal(s.mode, 'key');
  const token = s.clientAuth(T0).body.client_assertion;
  assert.deepEqual(decode(token).header, { alg: 'ES384', typ: 'JWT', kid: 'jwk-kid-1' });
  assert.ok(verifies(token, EC.ES384.publicKey, 'ES384'));
});

test('Muster-Token mit gleichem alg: Schluessel-Weg uebernimmt kid und aud daraus', () => {
  const tpl = sample({ alg: 'RS256', typ: 'JWT', kid: 'riot-kid-7' }, { aud: 'https://auth.riotgames.com' });
  const s = resolve({ privateKey: pemOf(RSA.privateKey), clientAssertion: tpl });
  assert.equal(s.mode, 'key');
  const out = s.clientAuth(T0).body.client_assertion;
  assert.notEqual(out, tpl);
  const { header, claims } = decode(out);
  assert.equal(header.kid, 'riot-kid-7');
  assert.equal(claims.aud, 'https://auth.riotgames.com');
  assert.ok(verifies(out, RSA.publicKey, 'RS256'));
});

test('Muster-Token mit anderem alg als der Schluessel → Rueckfall auf das Muster-Token', () => {
  const tpl = sample({ alg: 'ES256', typ: 'JWT' });
  const s = resolve({ privateKey: pemOf(RSA.privateKey), clientAssertion: tpl, clientSecret: 'sec' });
  assert.equal(s.mode, 'assertion');
  assert.deepEqual(s.problems, ['rso_key_alg_mismatch']);
  assert.deepEqual(s.clientAuth(T0), { body: { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: tpl } });
});

test('nicht unterstuetzte Schluessel (ed25519, DSA, RSA 1024, secp256k1) → abgelehnt', () => {
  const keys = {
    ed25519: generateKeyPairSync('ed25519').privateKey,
    dsa: generateKeyPairSync('dsa', { modulusLength: 1024, divisorLength: 160 }).privateKey,
    rsa1024: generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey,
    secp256k1: generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey,
  };
  for (const [name, k] of Object.entries(keys)) {
    const s = resolve({ privateKey: pemOf(k) });
    assert.equal(s.mode, 'none', name);
    assert.deepEqual(s.problems, ['rso_key_unsupported'], name);
    assert.equal(s.clientAuth, null, name);
  }
});

test('kaputter Schluessel: ohne Alternative AUS, mit Secret → Secret; nichts vom Schluessel in den Codes', () => {
  const broken = pemOf(RSA.privateKey).replace(/[A-Za-z]{20}/, 'x');
  for (const bad of [broken, 'kein-schluessel', '{"kty":"RSA"', publicPem()]) {
    const s = resolve({ privateKey: bad });
    assert.equal(s.mode, 'none');
    assert.deepEqual(s.problems, ['rso_key_invalid']);
    assert.ok(!JSON.stringify(s).includes('BEGIN'));
  }
  const s = resolve({ privateKey: broken, clientSecret: 'sec' });
  assert.equal(s.mode, 'secret');
  assert.deepEqual(s.problems, ['rso_key_invalid']);
});

function publicPem() {
  return RSA.publicKey.export({ type: 'spki', format: 'pem' });
}

// ------------------------------------------------------- Muster-Token, Secret

test('Muster-Token: iss/sub fremd, kaputt oder alg none → verworfen', () => {
  for (const bad of [
    sample(undefined, { iss: 'other' }),
    sample(undefined, { sub: 'other' }),
    sample({ alg: 'none' }),
    'a.b',
    `${part({ alg: 'RS256' })}.nicht-json.sig`,
  ]) {
    const s = resolve({ clientAssertion: bad });
    assert.equal(s.mode, 'none');
    assert.deepEqual(s.problems, ['rso_assertion_invalid']);
  }
  // Mit Schluessel: Schluessel-Weg mit Standard-aud.
  const s = resolve({ clientAssertion: sample(undefined, { iss: 'other' }), privateKey: pemOf(RSA.privateKey) });
  assert.equal(s.mode, 'key');
  assert.equal(decode(s.clientAuth(T0).body.client_assertion).claims.aud, RSO_TOKEN_URL);
});

test('Vorrang Muster-Token vor Secret; Secret-Weg unveraendert mit Basic-Kopf', () => {
  const tpl = sample();
  assert.equal(resolve({ clientAssertion: tpl, clientSecret: 'sec' }).mode, 'assertion');
  const s = resolve({ clientSecret: 'sec' });
  assert.equal(s.mode, 'secret');
  assert.deepEqual(s.clientAuth(T0), { headers: { Authorization: `Basic ${Buffer.from(`${CID}:sec`).toString('base64')}` } });
});

test('ohne client_id oder ohne Zugangsdaten → none', () => {
  assert.deepEqual(resolveRsoClientAuth({ clientId: '', clientSecret: 'sec', tokenUrl: RSO_TOKEN_URL }),
    { mode: 'none', clientAuth: null, problems: ['rso_client_id_missing'] });
  assert.deepEqual(resolve({}), { mode: 'none', clientAuth: null, problems: [] });
});

// ------------------------------------------------------------- Schalter

const ENV_KEYS = ['RIOT_RSO_CLIENT_ID', 'RIOT_RSO_PRIVATE_KEY', 'RIOT_RSO_CLIENT_ASSERTION', 'RIOT_RSO_CLIENT_SECRET',
  'RIOT_RSO_LINK_SECRET', 'RIOT_RSO_ENABLED'];

function withEnv(vars, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  const origLog = console.log;
  const logs = [];
  console.log = (...a) => logs.push(a.join(' '));
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, vars);
    return fn(logs);
  } finally {
    console.log = origLog;
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('Schalter-Matrix: an nur mit Client-ID, lesbarem Ausweis, Link-Secret >= 32 und ohne Notschalter', () => {
  const key = pemOf(RSA.privateKey);
  const base = { RIOT_RSO_CLIENT_ID: CID, RIOT_RSO_LINK_SECRET: LINK };
  const cases = [
    [{}, false, 'none'],
    [{ ...base }, false, 'none'],
    [{ ...base, RIOT_RSO_CLIENT_SECRET: 'sec' }, true, 'secret'],
    [{ ...base, RIOT_RSO_CLIENT_ASSERTION: sample() }, true, 'assertion'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: key }, true, 'key'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: key.replace(/\n/g, '\\n') }, true, 'key'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: 'kaputt' }, false, 'none'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: 'kaputt', RIOT_RSO_CLIENT_SECRET: 'sec' }, true, 'secret'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: key, RIOT_RSO_ENABLED: '0' }, false, 'key'],
    [{ ...base, RIOT_RSO_PRIVATE_KEY: key, RIOT_RSO_LINK_SECRET: 'zu-kurz' }, false, 'key'],
    [{ RIOT_RSO_LINK_SECRET: LINK, RIOT_RSO_PRIVATE_KEY: key }, false, 'none'],
  ];
  for (const [vars, enabled, mode] of cases) {
    withEnv(vars, () => {
      const cfg = rsoConfig();
      const label = JSON.stringify(Object.keys(vars));
      assert.equal(cfg.enabled, enabled, label);
      assert.equal(riotRsoEnabled(), enabled, label);
      assert.equal(cfg.authMode, mode, label);
      assert.equal(cfg.clientAuth === null, mode === 'none', label);
      assert.equal('clientSecret' in cfg, false);
    });
  }
});

test('Protokoll: nur Weg und feste Codes, einmal je Wert, nie Schluessel/Token/Secret', () => {
  const key = pemOf(RSA.privateKey);
  const tpl = sample({ alg: 'ES256' });
  withEnv({ RIOT_RSO_CLIENT_ID: CID, RIOT_RSO_LINK_SECRET: LINK, RIOT_RSO_PRIVATE_KEY: key, RIOT_RSO_CLIENT_ASSERTION: tpl,
    RIOT_RSO_CLIENT_SECRET: 'client-secret-SHOULD-NEVER-LEAK' }, (logs) => {
    rsoConfig();
    rsoConfig();
    assert.deepEqual(logs, ['[riot-rso] auth: assertion rso_key_alg_mismatch']);
    const out = rsoConfig().clientAuth(T0);
    assert.equal(out.body.client_assertion, tpl);
  });
  withEnv({ RIOT_RSO_CLIENT_ID: CID, RIOT_RSO_LINK_SECRET: LINK, RIOT_RSO_PRIVATE_KEY: `${key.slice(0, 80)}kaputt` }, (logs) => {
    assert.equal(rsoConfig().enabled, false);
    assert.deepEqual(logs, ['[riot-rso] auth: none rso_key_invalid']);
  });
  withEnv({}, (logs) => {
    rsoConfig();
    assert.deepEqual(logs, []);  // ohne Zugangsdaten still
  });
});

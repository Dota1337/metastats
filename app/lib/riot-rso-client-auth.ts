// Wie sich metastats beim Token-Tausch der Riot-Anmeldung (RSO) gegenueber
// Riot ausweist. riot-rso.ts mischt das Ergebnis nur in den Abruf.
//
// Drei Wege, Vorrang in dieser Reihenfolge (Plan 06.12.2026, Variante C):
//   key        eigener privater Schluessel (RIOT_RSO_PRIVATE_KEY): je Anmeldung
//              ein frisches, 5 Minuten gueltiges Token („private key JWT",
//              RFC 7523). Algorithmus aus dem Schluessel: RSA → RS256,
//              EC P-256/P-384/P-521 → ES256/ES384/ES512, alles andere abgelehnt.
//   assertion  Riots Muster-Token (RIOT_RSO_CLIENT_ASSERTION, 100 Jahre gueltig)
//              unveraendert mitschicken.
//   secret     Client-Secret im Basic-Kopf (RIOT_RSO_CLIENT_SECRET, alter Weg).
// Riots Anleitung nennt Algorithmus und kid nicht. Deshalb richtet sich der
// Schluessel-Weg nach dem Muster-Token, wenn es da ist (kid, aud), und weicht
// auf das Muster-Token aus, wenn dessen alg nicht zum Schluessel passt.
// Beide JWT-Wege schicken client_assertion_type + client_assertion im Formular,
// keinen Authorization-Kopf und keine client_id.
//
// Nur node:crypto. Bewusst kein `import 'server-only'`: der Test-Hook kennt es
// nicht. Schluessel, Token, Signatur und Fehlermeldungen von createPrivateKey
// verlassen diese Datei nie in Problem-Codes — nur im Ergebnis fuer den Abruf.

import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export type RsoAuthMode = 'key' | 'assertion' | 'secret' | 'none';
/** Bausteine fuer den Token-Abruf: Kopfzeilen und/oder Formularfelder. */
export type RsoTokenAuth = { headers?: Record<string, string>; body?: Record<string, string> };
export type RsoClientAuth = (now: number) => RsoTokenAuth;
export type RsoAuthProblem =
  | 'rso_client_id_missing' | 'rso_key_invalid' | 'rso_key_unsupported' | 'rso_key_alg_mismatch' | 'rso_assertion_invalid';

export type RsoClientAuthInput = {
  clientId: string;
  privateKey?: string;
  clientAssertion?: string;
  clientSecret?: string;
  /** Standard-aud, wenn das Muster-Token keins vorgibt. */
  tokenUrl: string;
};

export type RsoClientAuthSetup = { mode: RsoAuthMode; clientAuth: RsoClientAuth | null; problems: RsoAuthProblem[] };

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
export const RSO_ASSERTION_TTL_S = 300;
const MIN_RSA_BITS = 2048;

type JwtAlg = 'RS256' | 'ES256' | 'ES384' | 'ES512';
const HASH: Record<JwtAlg, string> = { RS256: 'sha256', ES256: 'sha256', ES384: 'sha384', ES512: 'sha512' };
const EC_ALG: Record<string, JwtAlg> = { prime256v1: 'ES256', secp384r1: 'ES384', secp521r1: 'ES512' };

const b64urlJson = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

function readJsonPart(part: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

type Sample = { token: string; alg: string; kid: string | null; aud: string | string[] | null };

/** Muster-Token lesen (nicht pruefen — die Signatur prueft Riot). Verworfen,
 *  wenn es kein JWT ist oder iss/sub nicht unsere client_id sind. */
function readSample(raw: string, clientId: string): Sample | null {
  const token = raw.trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  const head = readJsonPart(parts[0]);
  const claims = readJsonPart(parts[1]);
  if (!head || !claims) return null;
  if (typeof head.alg !== 'string' || !head.alg || head.alg === 'none') return null;
  if (claims.iss !== clientId || claims.sub !== clientId) return null;
  const aud = typeof claims.aud === 'string' && claims.aud ? claims.aud
    : Array.isArray(claims.aud) && claims.aud.length > 0 && claims.aud.every(a => typeof a === 'string' && a)
      ? claims.aud as string[] : null;
  const kid = typeof head.kid === 'string' && head.kid ? head.kid : null;
  return { token, alg: head.alg, kid, aud };
}

type SigningKey = { key: KeyObject; alg: JwtAlg; kid: string | null };

/** PEM (woertliches `\n` erlaubt) oder JWK (Wert beginnt mit `{`). */
function readKey(raw: string): SigningKey | RsoAuthProblem {
  const text = raw.trim();
  let key: KeyObject;
  let kid: string | null = null;
  try {
    if (text.startsWith('{')) {
      const jwk = JSON.parse(text);
      if (typeof jwk?.kid === 'string' && jwk.kid) kid = jwk.kid;
      key = createPrivateKey({ key: jwk, format: 'jwk' });
    } else {
      key = createPrivateKey(text.replace(/\\n/g, '\n'));
    }
  } catch {
    // Ohne e.message: die Meldung kann Teile des Schluessels enthalten.
    return 'rso_key_invalid';
  }
  if (key.type !== 'private') return 'rso_key_invalid';
  const details = key.asymmetricKeyDetails ?? {};
  if (key.asymmetricKeyType === 'rsa') {
    return (details.modulusLength ?? 0) >= MIN_RSA_BITS ? { key, alg: 'RS256', kid } : 'rso_key_unsupported';
  }
  if (key.asymmetricKeyType === 'ec') {
    const alg = EC_ALG[details.namedCurve ?? ''];
    return alg ? { key, alg, kid } : 'rso_key_unsupported';
  }
  return 'rso_key_unsupported';
}

function keyAuth(clientId: string, k: SigningKey, sample: Sample | null, tokenUrl: string): RsoClientAuth {
  const header: Record<string, string> = { alg: k.alg, typ: 'JWT' };
  const kid = sample?.kid ?? k.kid;
  if (kid) header.kid = kid;
  const aud = sample?.aud ?? tokenUrl;
  const head = b64urlJson(header);
  // ES* als r||s (JWS, RFC 7518 3.4), nicht als DER.
  const signKey = k.alg === 'RS256' ? k.key : { key: k.key, dsaEncoding: 'ieee-p1363' as const };
  return (now) => {
    const iat = Math.floor(now / 1000);
    const claims = { iss: clientId, sub: clientId, aud, iat, exp: iat + RSO_ASSERTION_TTL_S, jti: randomUUID() };
    const input = `${head}.${b64urlJson(claims)}`;
    const sig = sign(HASH[k.alg], Buffer.from(input, 'utf8'), signKey).toString('base64url');
    return { body: { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: `${input}.${sig}` } };
  };
}

/** Waehlt den Weg (Schluessel → Muster-Token → Secret). Wirft nie; ein nicht
 *  lesbarer Schluessel ohne Alternative ergibt `none` (Anmeldung aus). */
export function resolveRsoClientAuth(i: RsoClientAuthInput): RsoClientAuthSetup {
  const problems: RsoAuthProblem[] = [];
  const keyRaw = i.privateKey?.trim() || '';
  const assertionRaw = i.clientAssertion?.trim() || '';
  if (!i.clientId) {
    if (keyRaw || assertionRaw || i.clientSecret) problems.push('rso_client_id_missing');
    return { mode: 'none', clientAuth: null, problems };
  }

  let sample: Sample | null = null;
  if (assertionRaw) {
    sample = readSample(assertionRaw, i.clientId);
    if (!sample) problems.push('rso_assertion_invalid');
  }
  if (keyRaw) {
    const k = readKey(keyRaw);
    if (typeof k === 'string') problems.push(k);
    else if (sample && sample.alg !== k.alg) problems.push('rso_key_alg_mismatch');
    else return { mode: 'key', clientAuth: keyAuth(i.clientId, k, sample, i.tokenUrl), problems };
  }
  if (sample) {
    const token = sample.token;
    return {
      mode: 'assertion',
      clientAuth: () => ({ body: { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: token } }),
      problems,
    };
  }
  if (i.clientSecret) {
    const basic = Buffer.from(`${i.clientId}:${i.clientSecret}`).toString('base64');
    return { mode: 'secret', clientAuth: () => ({ headers: { Authorization: `Basic ${basic}` } }), problems };
  }
  return { mode: 'none', clientAuth: null, problems };
}

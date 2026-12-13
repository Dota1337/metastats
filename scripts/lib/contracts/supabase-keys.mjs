// Teil der Vertragspruefung (scripts/lib/contracts.mjs).
// Pruefart supabase-auth-keys (sicherheit/supabase-schluessel), seit 13.12.2026.
// Importiert nie contracts.mjs (kein Ring).
//
// Warum: Am 13.12.2026 stand das alte HS256-JWT-Geheimnis im Sitzungsprotokoll.
// Es war seit dem Umstieg auf ES256 (22.03.2026) nur noch „previously_used" —
// aber genau damit nahm Supabase weiterhin damit signierte Tokens an: ein
// gefaelschtes service_role-Token las Tabellen, die Nutzerliste und den Speicher
// (gemessen 4/4). Erst die Sperre (revoked, 15:20 UTC) schloss das.
// Dieser Vertrag faengt, wenn so ein Schluessel wieder auflebt oder ein alter
// zu lange gueltig bleibt.
//
// Regeln:
//   rot   HS256 vorhanden und nicht revoked (auch standby: jederzeit aktivierbar)
//   rot   nicht genau ein Schluessel in_use, oder dieser nicht asymmetrisch
//   rot   alte anon/service_role-Schluessel wieder eingeschaltet (api-keys/legacy)
//   gelb  ein previously_used-Schluessel aelter als previousMaxDays (Standard 14)
//   error Token fehlt, HTTP-Fehler, Zeitlimit — nie gruen, nie skipped auf der Box
// Gelesen werden nur id, algorithm, status, created_at, updated_at — nie
// public_jwk. Nie POST auf signing-keys/legacy: das machte das (geleakte)
// alte Geheimnis wieder zum aktiven Schluessel.

import { mgmtGet } from '../secret-safe.mjs';
import { isOnBox } from './core.mjs';

const ASYM = new Set(['ES256', 'RS256', 'EdDSA']);
const DAY = 86_400_000;

export function evaluateSupabaseAuthKeys({ keys, legacy, now = Date.now(), previousMaxDays = 14 }) {
  if (!Array.isArray(keys)) return { status: 'error', detail: 'Antwort ohne Schluesselliste' };
  if (!legacy || typeof legacy.enabled !== 'boolean') return { status: 'error', detail: 'Antwort ohne Legacy-Zustand' };
  const rot = [];
  const hs = keys.filter((k) => String(k.algorithm).toUpperCase() === 'HS256');
  const hsOffen = hs.filter((k) => k.status !== 'revoked');
  if (hsOffen.length) rot.push(`HS256-Schluessel nicht gesperrt (${hsOffen.map((k) => k.status).join(', ')})`);
  const aktiv = keys.filter((k) => k.status === 'in_use');
  if (aktiv.length !== 1) rot.push(`${aktiv.length} aktive Schluessel statt genau einem`);
  else if (!ASYM.has(String(aktiv[0].algorithm))) rot.push(`aktiver Schluessel ist ${aktiv[0].algorithm}, nicht asymmetrisch`);
  if (legacy.enabled) rot.push('alte anon/service_role-Schluessel sind wieder eingeschaltet');
  if (rot.length) return { status: 'broken', detail: rot.join('; ') };

  const alt = keys.filter((k) => k.status === 'previously_used'
    && (now - Date.parse(k.updated_at || k.created_at)) > previousMaxDays * DAY);
  if (alt.length) {
    return { status: 'warn', detail: `${alt.length} frueher genutzte(r) Schluessel seit ueber ${previousMaxDays} Tagen noch gueltig — sperren (revoked)` };
  }
  return {
    status: 'ok',
    detail: `aktiv ${aktiv[0].algorithm}, HS256 ${hs.length ? 'gesperrt' : 'nicht vorhanden'}, Legacy aus, ${keys.length} Schluessel`,
  };
}

export async function checkSupabaseAuthKeys(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  if (!process.env.SUPABASE_MANAGEMENT_TOKEN) return r('error', 'SUPABASE_MANAGEMENT_TOKEN fehlt');
  try {
    // Antwort {keys:[...]} (gemessen 13.12.2026).
    const keys = await mgmtGet('/v1/projects/{ref}/config/auth/signing-keys', {
      list: 'keys', fields: ['id', 'algorithm', 'status', 'created_at', 'updated_at'],
    });
    const legacy = await mgmtGet('/v1/projects/{ref}/api-keys/legacy', { fields: ['enabled'] });
    const v = evaluateSupabaseAuthKeys({ keys, legacy, previousMaxDays: c.previousMaxDays ?? 14 });
    return r(v.status, v.detail);
  } catch (e) {
    return r('error', String(e?.message || 'Fehler').slice(0, 120));
  }
}

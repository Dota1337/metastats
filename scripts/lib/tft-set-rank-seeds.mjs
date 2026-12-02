// Raenge aus der Spieler-Auswahl der Sammler in tft_player_set_rank eintragen
// (Migration 0126). Nachtlauf und 3-Stunden-Stuecke holen ohnehin Bronze bis
// Diamant aus der Liga-Liste; Master und hoeher kommt alle 15 Minuten aus
// collect-tft-apex.mjs und bleibt hier draussen.
//
// Nur auf der Box (lokale Datenbank). Wirft nie: die Statistik laeuft auch ohne.
// Schalter: SET_RANK_WRITE=0.

import { observationRows, observeRanks } from './tft-set-state.mjs';

const APEX = new Set(['MASTER', 'GRANDMASTER', 'CHALLENGER']);

/** Saat-Spieler (tft-discovery.mjs) → Beobachtungen; `at` = Beginn der Abfrage, nie spaeter als der Abruf. */
export function seedRows(region, seeds, at) {
  return observationRows(region, seeds
    .filter(s => s?.puuid && s.count != null && !APEX.has(String(s.tier || '').toUpperCase()))
    .map(s => ({ puuid: s.puuid, tier: s.tier, rank: s.division ?? null, lp: s.lp, games: s.count })), at);
}

/** Zeigt die Adresse auf die Datenbank dieser Maschine? Nie new URL() (Passwort in der Fehlermeldung). */
export function isLocalPg(url) {
  return /^postgres(?:ql)?:\/\/(?:.*@)?(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(String(url || ''));
}

export async function observeSeeds(region, seeds, at, { env = process.env, log = console.log } = {}) {
  if (env.SET_RANK_WRITE === '0' || !isLocalPg(env.DATABASE_URL)) return null;
  const rows = seedRows(region, seeds, at);
  if (!rows.length) return null;
  let db = null;
  try {
    const { default: pg } = await import('pg');
    db = new pg.Client({ connectionString: env.DATABASE_URL, statement_timeout: 60_000, connectionTimeoutMillis: 10_000 });
    db.on('error', () => {});
    await db.connect();
    const r = await observeRanks(db, rows);
    log(`[set-rang] ${r.in} Spieler unter Master, ${r.written} geschrieben`
      + (r.no_set ? `, ${r.no_set} ohne offenes Set` : '') + (r.behind ? `, ${r.behind} aelter` : ''));
    return r;
  } catch (err) {
    log(`[set-rang] uebersprungen: ${String(err?.code || '')} ${String(err?.message || err).slice(0, 120)}`);
    return null;
  } finally {
    await db?.end().catch(() => {});
  }
}

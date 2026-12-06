#!/usr/bin/env node
// Einmal-Reparatur (06.12.2026): 279 vn2-Zeilen in tft_player_match_cache
// (Set 19, geschrieben 02.12. 00:18–02:22 UTC) hat der Marktwert-Lauf
// eingeordnet, bevor public/tft-assets-19.json auf der Box lag — ohne Kosten
// und Einzel-Synergien (5 tragen eine Seraphine-Synergie als Comp-Namen).
//
// Warum nicht scripts/reclassify-match-cache.mjs: der Cache speichert Units ohne
// rarity, die Neu-Einordnung aus dem Cache waehlt bei Gleichstand teils einen
// anderen Carry (gemessen: 44 von 600 korrekten Zeilen derselben Spieler).
// Deshalb hier: jedes Spiel EINMAL neu bei Riot holen und mit demselben
// Zeilenbauer wie der Cache-Schreiber einordnen (buildCachedRow). Geaendert
// werden nur comp_cluster_key, carry_unit, carry_items und nur bei Abweichung.
// Supabase-Spiegel traegt diese Spalten nicht (tft-match-cache-pg.mjs).
//
// Nur auf der Box, aus /opt/metastats-crawler (Set-Datei relativ zum
// Arbeitsverzeichnis), mit /etc/metastats-crawler/env:
//   node scripts/oneoff/repair-set19-vn2-bundle-gap.mjs              # Probelauf
//   node scripts/oneoff/repair-set19-vn2-bundle-gap.mjs --apply      # schreibt
// Vor dem Schreiben gehen die alten Werte nach --backup (Rueckweg).
import fs from 'node:fs';
import pg from 'pg';
import { createRiotClient } from '../lib/riot-client.mjs';
import { riotWindowFor } from '../lib/riot-limits.mjs';
import { encodePasswordInPgUrl } from '../lib/pg-url.mjs';
import { buildCachedRow } from '../lib/tft-match-cache-pg.mjs';
import { classifierBundleReady } from '../lib/tft-classify-comp.mjs';

const SET = 19;
const REGION = 'vn2';
const ROUTING = 'sea';
const WINDOW_END = '2026-12-02 02:24:00+00';
const EXPECTED_ROWS = 279;
// Derselbe Schluessel wie reclassify-match-cache.mjs: nie beide zugleich.
const ADVISORY_LOCK_KEY = 782_610_517;

const APPLY = process.argv.includes('--apply');
const backupArg = process.argv.find((a) => a.startsWith('--backup='));
const BACKUP = backupArg ? backupArg.slice(9) : `/root/repair-set19-vn2-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

const DB_URL = process.env.DATABASE_URL || '';
const mask = (s) => (DB_URL ? String(s).split(DB_URL).join('***') : String(s));

async function main() {
  const ready = classifierBundleReady(SET);
  if (!ready.ok) throw new Error(`${ready.why} — ohne Set-Datei wird nichts eingeordnet`);
  if (!DB_URL) throw new Error('DATABASE_URL fehlt (/etc/metastats-crawler/env)');
  const apiKey = process.env.RIOT_API_KEY_TFT;
  if (!apiKey) throw new Error('RIOT_API_KEY_TFT fehlt');

  const pool = new pg.Pool({ connectionString: encodePasswordInPgUrl(DB_URL), max: 2, statement_timeout: 120_000 });
  pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${mask(e.message)}`));
  try {
    const { rows } = await pool.query(
      `select puuid, match_id, comp_cluster_key, carry_unit, carry_items
         from tft_player_match_cache
        where set_number = $1 and region = $2 and fetched_at < $3`,
      [SET, REGION, WINDOW_END],
    );
    console.log(`Zeilen im Fenster: ${rows.length} (erwartet ${EXPECTED_ROWS})`);
    if (rows.length !== EXPECTED_ROWS) throw new Error('Zeilenzahl weicht ab — Auswahl pruefen, nichts geschrieben');

    const byMatch = new Map();
    for (const r of rows) {
      if (!byMatch.has(r.match_id)) byMatch.set(r.match_id, []);
      byMatch.get(r.match_id).push(r);
    }
    console.log(`Spiele: ${byMatch.size}`);

    const riot = createRiotClient({ ...riotWindowFor('ladder'), apiKey, log: () => {} });
    const changes = [];
    const stats = { fetched: 0, failed: 0, notFound: 0, same: 0, key: 0, carryOnly: 0, itemsOnly: 0, nullBefore: 0 };
    let n = 0;
    for (const [matchId, matchRows] of byMatch) {
      n++;
      const raw = await riot.fetchJson(`https://${ROUTING}.api.riotgames.com/tft/match/v1/matches/${matchId}`, { safe: true });
      if (!raw || raw._status) { stats.failed++; console.log(`  ${matchId}: Riot ${raw?._status ?? 'ohne Antwort'}`); continue; }
      if (Number(raw.info?.tft_set_number) !== SET) { stats.failed++; console.log(`  ${matchId}: Set ${raw.info?.tft_set_number}`); continue; }
      stats.fetched++;
      for (const r of matchRows) {
        const fresh = buildCachedRow(raw, r.puuid, REGION);
        if (!fresh) { stats.notFound++; continue; }
        const oldItems = JSON.stringify(r.carry_items ?? []);
        const newItems = JSON.stringify(fresh.carry_items ?? []);
        const keyDiff = fresh.comp_cluster_key !== r.comp_cluster_key;
        const carryDiff = fresh.carry_unit !== r.carry_unit;
        if (!keyDiff && !carryDiff && oldItems === newItems) { stats.same++; continue; }
        if (keyDiff) stats.key++; else if (carryDiff) stats.carryOnly++; else stats.itemsOnly++;
        if (r.comp_cluster_key == null) stats.nullBefore++;
        changes.push({
          puuid: r.puuid, match_id: matchId,
          old: { comp_cluster_key: r.comp_cluster_key, carry_unit: r.carry_unit, carry_items: r.carry_items },
          new: { comp_cluster_key: fresh.comp_cluster_key, carry_unit: fresh.carry_unit, carry_items: fresh.carry_items },
        });
      }
      if (n % 50 === 0) console.log(`  ${n}/${byMatch.size} Spiele`);
    }
    console.log(`Ergebnis: ${JSON.stringify(stats)}, zu aendern: ${changes.length}`);
    for (const c of changes.slice(0, 12)) console.log(`  ${c.match_id}: ${c.old.comp_cluster_key} → ${c.new.comp_cluster_key}`);
    if (stats.failed > 0 || stats.notFound > 0) console.log('Hinweis: nicht geholte Spiele bleiben unveraendert.');

    if (!APPLY) { console.log('Probelauf — nichts geschrieben (--apply zum Schreiben).'); return; }
    if (changes.length === 0) { console.log('Nichts zu aendern.'); return; }

    fs.writeFileSync(BACKUP, JSON.stringify({ at: new Date().toISOString(), set: SET, region: REGION, changes }, null, 1));
    console.log(`Alte Werte gesichert: ${BACKUP}`);

    const client = await pool.connect();
    try {
      const lock = await client.query('select pg_try_advisory_lock($1) as ok', [ADVISORY_LOCK_KEY]);
      if (!lock.rows[0].ok) throw new Error('advisory lock belegt — laeuft gerade ein Reclassify?');
      try {
        await client.query('begin');
        await client.query("set local lock_timeout = '5s'");
        const res = await client.query(
          `update tft_player_match_cache c
              set comp_cluster_key = u.k, carry_unit = u.c, carry_items = u.i
             from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[]) as u(p, m, k, c, i)
            where c.puuid = u.p and c.match_id = u.m and c.set_number = $6 and c.region = $7`,
          [
            changes.map((x) => x.puuid), changes.map((x) => x.match_id),
            changes.map((x) => x.new.comp_cluster_key), changes.map((x) => x.new.carry_unit),
            changes.map((x) => JSON.stringify(x.new.carry_items ?? [])), SET, REGION,
          ],
        );
        if (res.rowCount !== changes.length) throw new Error(`${res.rowCount} statt ${changes.length} Zeilen getroffen — zurueckgerollt`);
        await client.query('commit');
        console.log(`Geschrieben: ${res.rowCount} Zeilen`);
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        await client.query('select pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(`FEHLER: ${mask(e && e.message)}`);
  process.exit(1);
});

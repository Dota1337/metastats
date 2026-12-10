#!/usr/bin/env node
/**
 * Zaehlt einen klassisch gesammelten Tag je Brett nach (User 02.12.2026: jedes
 * Spiel zaehlt in seiner Comp). Der erste Patch eines Sets hat keinen
 * vorigen Katalog, seine ersten Tage zaehlt der Nachtlauf deshalb klassisch.
 *
 * Grundlage ist allein die Ablage des Nachtlaufs (TFT_DETAIL_STORE=1): Reihenfolge,
 * Rang je Spiel und Auswahl aus final-order.json, die Spiele aus der Ablage. Nichts
 * geht zu Riot. Je Region wird nur geschrieben, wenn Spielzahl, uebersprungene
 * Spiele und Bretter je Rang EXAKT crawl_meta treffen. Geschrieben werden nur die
 * Comp-Teile (compsOnly) und zuletzt der Katalog-Marker; Units, Items, Traits,
 * Schattenzaehlung und finished_at bleiben, wie der Nachtlauf sie geschrieben hat.
 *
 * Ablage NIE die laufende benutzen, sondern eine Kopie (--store): pruneStore
 * loescht Tage, und store.get loescht unlesbare Dateien. Die Ablage behaelt seit
 * 06.12.2026 STORE_KEEP_DAYS (40) Sammeltage — nachzaehlbar sind also die
 * Listen-Fenster, die 30-Tage-Verlaufskurve und der Vorpatch-Vergleich.
 *
 * Sperren: die des Tageslaufs (belegt → Ende) und je Region die Schreib-Sperre.
 * Meldet sich der Nachtlauf an (.want), endet der Lauf nach der laufenden Region.
 *
 * Danach von Hand, in dieser Reihenfolge:
 *   node scripts/crawl-allranks-all-regions.mjs --vacuum-only
 *   node scripts/precompute-comp-windows.mjs --force   (laeuft im Publisher mit,
 *     dort ohne --force: der Fingerabdruck sieht das Nachzaehlen nicht)
 *   danach den Snapshot-Publisher starten (gleiche Reihenfolge wie nach dem Nachtlauf)
 *
 * Usage (Box): node scripts/recount-comp-day.mjs --day 2026-12-02 --catalog-id 123 --store <kopie>
 *              [--regions euw1,kr] [--dry-run] [--heroes]
 *   --heroes: Helden-Bretter in die Helden-Comps des Katalogs umlegen (wie der
 *   Nachtlauf mit COMP_HERO_COLLECT=1; der Katalog muss Helden-Comps haben).
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { loadProPuuids, proListLogLine } from './lib/tft-pro-puuids.mjs';

for (const path of ['/etc/metastats-crawler/env', resolve(process.cwd(), '.env.local')]) {
  if (!existsSync(path)) continue;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.includes('=') || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    const k = line.slice(0, i).trim();
    if (!process.env[k]) process.env[k] = line.slice(i + 1).trim();
  }
  break;
}

// Erst nach der Env laden: der Writer liest sie beim Laden.
const [{ aggregateMatch, compMinGames, emptyAggregate, finalize, SAVE_MIN_GAMES }, { openMatchStore },
  { writeTftStatsToSupabase, matchupKeepFrom }, { createCatalogStore }, { CATALOG_RULES }, { ACTIVE_REGIONS },
  { supabasePgUrl }, { blockAcquire, releaseLock, tryAcquire, wantPending }, { dailyCrawlLockPath }, { compareWithMeta }] = await Promise.all([
  import('./lib/tft-build-aggregator.mjs'), import('./lib/tft-match-store.mjs'), import('./lib/tft-supabase-writer.mjs'),
  import('./lib/comp-catalog-store.mjs'), import('../app/lib/tft-comp-catalog.mjs'), import('./lib/active-regions.mjs'),
  import('./lib/pg-url.mjs'), import('./lib/advisory-lock.mjs'), import('./lib/daily-crawl-post.mjs'),
  import('./lib/recount-day.mjs'),
]);

const args = process.argv.slice(2);
const arg = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const DRY = args.includes('--dry-run');
const HEROES = args.includes('--heroes');
const DAY = arg('--day');
const CATALOG_ID = Number(arg('--catalog-id'));
const STORE = arg('--store');
const fail = msg => { console.error(`[recount] ${msg}`); process.exit(1); };
if (!/^\d{4}-\d{2}-\d{2}$/.test(DAY ?? '')) fail('--day YYYY-MM-DD fehlt');
if (!Number.isInteger(CATALOG_ID) || CATALOG_ID <= 0) fail('--catalog-id fehlt');
if (!STORE || !existsSync(`${STORE}/${DAY}`)) fail(`--store: ${STORE}/${DAY} gibt es nicht`);
const only = arg('--regions')?.split(',').map(r => r.trim()).filter(Boolean) ?? null;

const LOCK_PATH = dailyCrawlLockPath();
const WRITE_LOCK = process.env.TFT_WRITE_LOCK
  || (LOCK_PATH.startsWith('/run/lock/') ? '/run/lock/metastats-tft-write.lock' : '.tft-write.lock');

let dbUrl;
try { dbUrl = supabasePgUrl(process.env); } catch (err) { fail(err.message); }
async function withDb(fn) {
  // pg-timeout: Handwerkzeug zum Nachzaehlen eines Tages, laeuft nur von Hand
  const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15_000 });
  client.on('error', err => console.error(`[recount] Verbindung: ${err.message}`));
  await client.connect();
  try {
    await client.query('SET statement_timeout = 240000');
    await client.query('SET lock_timeout = 10000');
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Pro-Liste ueber denselben Lader wie der Nachtlauf (tft-pro-puuids.mjs);
// ohne Liste bricht das Nachzaehlen ab, statt pro_pool leer zu schreiben.
async function loadPros() {
  const res = await loadProPuuids();
  console.log(proListLogLine(res));
  if (res.status !== 'db' && res.status !== 'file') throw new Error(`Pro-Liste nicht geladen (${res.status}: ${res.reason ?? ''})`);
  return res.puuids;
}

async function main() {
  const proPuuids = await loadPros();
  const { version, metaRows } = await withDb(async client => ({
    version: await createCatalogStore(client).versionById(CATALOG_ID),
    metaRows: (await client.query(
      `select region, bucket, patch, set_number, matches_analyzed, matches_skipped, participants, catalog_id
         from tft_daily_crawl_meta where day = $1::date`, [DAY])).rows,
  }));
  if (!version?.catalog?.comps?.length) fail(`Katalog ${CATALOG_ID} nicht gefunden`);
  if (version.catalog.version !== CATALOG_RULES.version) fail(`Katalog ${CATALOG_ID} hat andere Regeln`);
  const regions = readdirSync(`${STORE}/${DAY}`).filter(r => ACTIVE_REGIONS.includes(r) && (!only || only.includes(r))).sort();
  console.log(`=== Nachzaehlen ${DAY} mit Katalog ${CATALOG_ID} (${version.catalog.comps.length} Comps, Version ab ${String(version.day).slice(0, 10)}), Regionen ${regions.join(',')}${DRY ? ', Probelauf' : ''}${HEROES ? ', mit Helden' : ''} ===`);

  const done = [];
  const skipped = [];
  for (const region of regions) {
    if (wantPending(LOCK_PATH)) { skipped.push(`${region}: der Nachtlauf wartet`); continue; }
    const t0 = Date.now();
    const store = openMatchStore(STORE, DAY, region);
    const order = store.readJson('final-order.json');
    const meta = metaRows.filter(m => m.region === region);
    if (!order) { skipped.push(`${region}: keine final-order.json`); continue; }
    const label = meta[0];
    if (!label || Number(label.set_number) !== Number(order.set)) { skipped.push(`${region}: crawl_meta passt nicht zur Ablage`); continue; }
    const agg = emptyAggregate();
    let missing = 0;
    order.order.forEach((id, i) => {
      const raw = store.get(id);
      if (!raw) { missing++; return; }
      aggregateMatch(raw, agg, { tierBucket: order.tiers[i], currentSet: Number(order.set), proPuuids, catalog: version.catalog, heroes: HEROES });
    });
    const bad = compareWithMeta({ agg, meta, missing, orderSkipped: Number(order.skipped) || 0 });
    if (bad.length > 0) { skipped.push(`${region}: ${bad.slice(0, 3).join('; ')}`); continue; }
    const payload = finalize(agg, { ...SAVE_MIN_GAMES, minCompGames: compMinGames(true) });
    let games = 0;
    let place = 0;
    for (const buckets of Object.values(payload.byComp)) {
      for (const m of meta) {
        if (m.bucket === 'pro_pool') continue;
        games += buckets[m.bucket]?.games ?? 0;
        place += buckets[m.bucket]?.sumPlacement ?? 0;
      }
    }
    const boards = meta.reduce((s, m) => s + (m.bucket === 'pro_pool' ? 0 : Number(m.participants)), 0);
    const share = (games / boards) * 100;
    console.log(`[${region}] ${agg.matchesAnalyzed} Spiele, ${games} von ${boards} Brettern in Comps (${share.toFixed(2)} %), Schnitt ${(place / games).toFixed(3)} (${Math.round((Date.now() - t0) / 1000)} s)`);
    if (!(share >= 99.5 && share <= 100.5)) { skipped.push(`${region}: Abdeckung ${share.toFixed(2)} %`); continue; }
    if (DRY) { done.push(region); continue; }
    const got = await blockAcquire(WRITE_LOCK, { timeoutMs: 45 * 60_000, pollMs: 2_000 });
    if (!got) { skipped.push(`${region}: Schreib-Sperre belegt`); continue; }
    try {
      const res = await writeTftStatsToSupabase({
        region, day: DAY, patch: label.patch, setNumber: Number(label.set_number),
        payload: { ...payload, region, day: DAY, set: Number(label.set_number), patch: label.patch },
        catalogId: CATALOG_ID, compsOnly: true, log: m => console.log(`[${region}]${m}`),
      });
      if (res.failed) skipped.push(`${region}: geschrieben, aber Fehler bei ${res.failed.join(', ')}`);
      done.push(region);
    } finally {
      releaseLock(WRITE_LOCK);
    }
  }

  if (!DRY && done.length > 0) {
    // Duell-Summe des Tages neu: ihre Merkzeile passt sonst noch und sie bliebe alt.
    await withDb(async client => {
      await client.query('delete from tft_comp_matchups_all_days where day = $1::date', [DAY]);
      const { rows } = await client.query('select refresh_tft_comp_matchups_all($1, $2, $3) as r', [DAY, ACTIVE_REGIONS, matchupKeepFrom(DAY)]);
      console.log(`[recount] Duell-Summe ${DAY}: ${JSON.stringify(rows[0]?.r ?? null)}`);
    }).catch(err => skipped.push(`Duell-Summe: ${err.message}`));
  }
  console.log(`=== ${done.length} Regionen ${DRY ? 'geprueft' : 'geschrieben'}${skipped.length ? `, ${skipped.length} Meldungen` : ''} ===`);
  for (const s of skipped) console.error(`  ! ${s}`);
  return skipped.length > 0 || done.length === 0 ? 1 : 0;
}

if (!tryAcquire(LOCK_PATH)) fail('Sperre des Tageslaufs belegt');
let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`[recount] abgebrochen: ${err.message}`);
} finally {
  releaseLock(LOCK_PATH);
}
process.exit(code);

#!/usr/bin/env node
/**
 * Collects TFT champion / item / augment / trait stats across every ranked
 * tier — Iron through Challenger — for one region and one 24h window. Writes
 * one row per (region, day, patch) to Supabase and, unless --no-json, the
 * snapshot public/tft-stats-{region}.json.
 *
 * Uses RIOT_API_KEY_TFT (production tier, ~50 req/s app-wide).
 *
 * Pulls the most recently completed 24h window [yesterday 05:00 UTC, today
 * 05:00 UTC) via Riot's startTime/endTime match-ids filter, paginating
 * through up to N pages of 100 ids per player.
 *
 * Patch label: one label per window day, the same for every region, taken
 * from Riot's official TFT patch schedule (tft-set.json patchStarts and
 * patchCuts) via scripts/lib/tft-patch-day.mjs — the go-live day belongs to
 * the new patch. Matches can't be grouped by their own version: Match-V1
 * game_version carries no number since set 18 ("TFT Unreal Version ?.?.?.?").
 * The all-regions driver computes the label once per run and passes it as
 * --set/--patch, so a tft-set.json deploy mid-run can't split the regions.
 * Without a usable label the run aborts before the first Riot call.
 *
 * Tempo + Ablage (Teil 3, 3-Stunden-Stuecke, alles per Schalter, Standard aus):
 *   --concurrency N   bis zu N Riot-Anfragen gleichzeitig; verarbeitet wird
 *                     trotzdem in der alten Reihenfolge (scripts/lib/ordered-pool.mjs)
 *   --detail-store    Spiele zuerst in der Ablage der Stuecke suchen und neu
 *                     geholte dort ablegen (scripts/lib/tft-match-store.mjs) —
 *                     gleiche Tageszahlen, weniger Riot-Abrufe
 *   TFT_WRITE_LOCK=<datei>  Supabase-Schreiben nacheinander, wenn mehrere
 *                     Regionen parallel laufen (Spuren im Treiber)
 * Findet der Nachtlauf keine Spiele, raeumt er die Stueck-Zeilen des Tages weg.
 *
 * Comp-Katalog (Phase 2): mit --catalog <datei> ordnet der Lauf jedes Brett
 * seiner Katalog-Comp zu (statt klassisch nach dem staerksten Trait). Passt die
 * Datei nicht zu Tag/Set/Patch/Pruefsumme → Exit 3, nichts geschrieben; der
 * Treiber schreibt sie neu und wiederholt. --min-comp-games: Mindestspiele je
 * Comp-Zeile (Standard compMinGames: mit Katalog 1, klassisch 3).
 *
 * Usage:
 *   node scripts/collect-tft-allranks.mjs --region euw1
 *   node scripts/collect-tft-allranks.mjs --region kr --day 2026-09-24
 *   node scripts/collect-tft-allranks.mjs --region kr --set <set> --patch <patch>
 *   node scripts/collect-tft-allranks.mjs --day 2026-09-24 --label-only   (prints the label, no key needed)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { aggregateMatch, compMinGames, finalize, emptyAggregate, SAVE_MIN_GAMES } from './lib/tft-build-aggregator.mjs';
import { createRiotClient } from './lib/riot-client.mjs';
import { writeTftStatsToSupabase } from './lib/tft-supabase-writer.mjs';
import { computeWindow } from './lib/tft-crawl-window.mjs';
import { crawlPatch, isDay } from './lib/tft-patch-day.mjs';
import { checkCatalogFile } from './lib/comp-catalog-day.mjs';
import { createDiscovery, DEFAULT_SAMPLE_SIZES, buildMatchOrder } from './lib/tft-allranks-discovery.mjs';
import { mapPool, orderedPool } from './lib/ordered-pool.mjs';
import { observeSeeds } from './lib/tft-set-rank-seeds.mjs';
import { openMatchStore, storeRoot } from './lib/tft-match-store.mjs';
import { blockAcquire, releaseLock } from './lib/advisory-lock.mjs';
import { clearSliceDay } from './lib/tft-supabase-writer.mjs';
import { feedAllowed, openFeedWriter } from './lib/explorer-feed.mjs';
import { writeNamesChunked, rotateRows, describeResult, recordNamesRun, namesStatusDirOnBox } from './lib/tft-player-names-writer.mjs';
import { loadProPuuids, readProListFile, proListLogLine, PRO_LIST_EXIT_CODE } from './lib/tft-pro-puuids.mjs';

const args = process.argv.slice(2);
const arg = (k, def) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : def; };
const hasFlag = (k) => args.includes(k);
// Value of a flag, as `--k v` or `--k=v`: undefined = not given, '' = given
// without a value (so a missing value fails loudly instead of being skipped).
function flagValue(k) {
  const eq = args.find((a) => a.startsWith(`${k}=`));
  if (eq) return eq.slice(k.length + 1);
  const i = args.indexOf(k);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? '' : v;
}

const REGION = (arg('--region', 'euw1') || 'euw1').toLowerCase();
const SKIP_SUPABASE = hasFlag('--no-supabase');
const SKIP_JSON = hasFlag('--no-json');
// Window mode:
//   'auto'  (default) — most recent completed 24h window [yesterday 05, today 05),
//                       day = yesterday. Used by the 05:15 UTC final daily run.
//   'today'           — rolling window [today 05 UTC, now), day = today. Used
//                       by the intraday runs (11/17/23 UTC) so the current
//                       day's aggregates grow throughout the day.
const MODE = (arg('--mode', 'auto') || 'auto').toLowerCase();
// Backfill flag: --day YYYY-MM-DD treats the window as [day 05 UTC, day+1 05 UTC)
// and writes `day = YYYY-MM-DD`. Used when a daily run was missed.
const DAY_OVERRIDE_RAW = flagValue('--day');
if (DAY_OVERRIDE_RAW !== undefined && !isDay(DAY_OVERRIDE_RAW)) {
  console.error(`Invalid --day '${DAY_OVERRIDE_RAW}', expected a real date YYYY-MM-DD`);
  process.exit(1);
}
const DAY_OVERRIDE = DAY_OVERRIDE_RAW ?? null;
// Hard cap per player to bound runtime when something goes weird (e.g. an
// inflated startTime would normally page forever). 200 is well above any
// realistic 24h grinding session (max ~45 matches/24h given 30min game length).
const MAX_MATCHES_PER_PLAYER = Number(arg('--max-matches-per-player', '200'));
// Graceful shutdown: on SIGTERM (systemctl stop) stop discovering/aggregating
// and jump to the write phase, so a manual stop still writes the aggregates
// built so far. No artificial time budget — a region runs until it finishes.
let aborting = false;
process.on('SIGTERM', () => {
  if (aborting) return;
  aborting = true;
  console.log('\n[signal] SIGTERM — finishing current step, then writing partial aggregates');
});
// Iron is intentionally skipped — too few games per day for meaningful
// per-region stats below Bronze.
const SAMPLE_SIZES = {
  BRONZE:      Number(arg('--max-bronze',      String(DEFAULT_SAMPLE_SIZES.BRONZE))),
  SILVER:      Number(arg('--max-silver',      String(DEFAULT_SAMPLE_SIZES.SILVER))),
  GOLD:        Number(arg('--max-gold',        String(DEFAULT_SAMPLE_SIZES.GOLD))),
  PLATINUM:    Number(arg('--max-platinum',    String(DEFAULT_SAMPLE_SIZES.PLATINUM))),
  EMERALD:     Number(arg('--max-emerald',     String(DEFAULT_SAMPLE_SIZES.EMERALD))),
  DIAMOND:     Number(arg('--max-diamond',     String(DEFAULT_SAMPLE_SIZES.DIAMOND))),
};
const CONCURRENCY_RAW = flagValue('--concurrency');
const CONCURRENCY = CONCURRENCY_RAW === undefined ? 1 : Number(CONCURRENCY_RAW);
if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1 || CONCURRENCY > 32) {
  console.error(`Invalid --concurrency '${CONCURRENCY_RAW}', expected 1..32`);
  process.exit(1);
}
const DETAIL_STORE = hasFlag('--detail-store');
import { getRegionalRouting } from './lib/regional-routing.mjs';
const REGIONAL = getRegionalRouting(REGION);

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://bwawxwgxxfafbruebixa.supabase.co';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// 24h window anchored at 05:00 UTC. computeWindow now lives in
// ./lib/tft-crawl-window.mjs (single source — the all-regions driver imports
// the same logic to pin a run-wide targetDay; see Backlog-Item 2 L2).
const WINDOW = computeWindow(new Date(), MODE, DAY_OVERRIDE);
const WINDOW_START_SEC = Math.floor(WINDOW.startTime.getTime() / 1000);
const WINDOW_END_SEC = Math.floor(WINDOW.endTime.getTime() / 1000);
// `day` column = the calendar date the window primarily covers (its start).
const DAY = WINDOW.startTime.toISOString().slice(0, 10);

// tft-set.json is rewritten by deploys; a read during one can hit a missing or
// half-written file, so retry briefly before giving up.
async function loadSetMeta(file) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) return j;
      lastErr = new Error('kein JSON-Objekt');
    } catch (err) { lastErr = err; }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${file} nicht lesbar: ${lastErr?.message}`);
}

// The label every match of this window is stored under (see header). No label,
// no crawl: a gap is repaired by a re-run, a wrong label spreads into every view.
let setMeta;
try {
  setMeta = await loadSetMeta('public/tft-set.json');
} catch (err) {
  console.error(`[set] ${err.message} — Abbruch, nichts geschrieben`);
  process.exit(1);
}
const LABEL = crawlPatch(DAY, setMeta, { set: flagValue('--set'), patch: flagValue('--patch') });
for (const w of LABEL.warnings) console.error(`[patch] ${w}`);
if (LABEL.error) {
  console.error(`[patch] ${LABEL.error} — Abbruch, nichts geschrieben`);
  process.exit(1);
}
const CURRENT_SET = LABEL.set;
const PATCH = LABEL.patch;
if (hasFlag('--label-only')) {
  console.log(`[label] day=${DAY} set=${CURRENT_SET} patch=${PATCH}`);
  process.exit(0);
}

const MIN_COMP_GAMES_RAW = flagValue('--min-comp-games');
const MIN_COMP_GAMES = MIN_COMP_GAMES_RAW === undefined
  ? compMinGames(flagValue('--catalog') !== undefined) : Number(MIN_COMP_GAMES_RAW);
if (!Number.isInteger(MIN_COMP_GAMES) || MIN_COMP_GAMES < 1) {
  console.error(`Invalid --min-comp-games '${MIN_COMP_GAMES_RAW}'`);
  process.exit(1);
}
// Katalog-Datei vor dem ersten Riot-Aufruf pruefen: eine falsche Datei kostet
// sonst einen ganzen Regionen-Lauf.
const CATALOG_FILE = flagValue('--catalog');
let CATALOG = null;
if (CATALOG_FILE !== undefined) {
  let body = null;
  try { body = JSON.parse(readFileSync(CATALOG_FILE, 'utf8')); } catch (err) { body = null; console.error(`[catalog] ${err.message}`); }
  const chk = checkCatalogFile(body, { set: CURRENT_SET, patch: PATCH, day: DAY });
  if (!chk.ok) {
    console.error(`[catalog] ${chk.error} — Exit 3, nichts geschrieben`);
    process.exit(3);
  }
  CATALOG = chk;
  console.log(`[catalog] Katalog ${chk.catalogId} (${chk.catalog.comps.length} Comps, Pruefsumme ${chk.hash}, Helden ${chk.heroes ? 'an' : 'aus'})`);
}

const API_KEY = process.env.RIOT_API_KEY_TFT;
if (!API_KEY) { console.error('RIOT_API_KEY_TFT env var required'); process.exit(1); }

// Pro-Spieler fuer den Eimer pro_pool (tft-pro-puuids.mjs), geladen VOR dem
// ersten Riot-Aufruf (10.12.2026; vorher erst nach der Arbeit und bei jedem
// Fehler still leer). Der Treiber gibt seine Liste als Datei (--pro-list);
// sonst laedt das Kind selbst. Keine Liste → Exit 4, der Treiber wertet das
// nicht als Fehlversuch. --no-pro-list: bewusst ohne (Treiber nach dem letzten
// Zurueckstellen) — dann fehlt pro_pool, laut im Protokoll.
const PRO_LIST_FILE = flagValue('--pro-list');
async function loadProList() {
  if (process.argv.includes('--no-pro-list')) {
    console.error('[pro-liste] OHNE Pro-Liste (--no-pro-list) — pro_pool fehlt in diesem Lauf');
    return new Set();
  }
  if (PRO_LIST_FILE !== undefined) {
    const f = readProListFile(PRO_LIST_FILE);
    if (!f) {
      console.error(`[pro-liste] Datei ${PRO_LIST_FILE} fehlt oder ungueltig — Region endet ohne Fehlversuch (Exit ${PRO_LIST_EXIT_CODE})`);
      process.exit(PRO_LIST_EXIT_CODE);
    }
    console.log(`[pro-liste] datei ${f.puuids.length} (vom Treiber)`);
    return new Set(f.puuids);
  }
  const res = await loadProPuuids({ supaUrl: SUPA_URL, supaKey: SUPA_KEY, shouldStop: () => aborting });
  console.log(proListLogLine(res));
  if (res.status === 'stopped') process.exit(143);
  if (res.status === 'none') {
    console.error(`[pro-liste] keine Pro-Liste — Region endet vor dem ersten Riot-Aufruf (Exit ${PRO_LIST_EXIT_CODE})`);
    process.exit(PRO_LIST_EXIT_CODE);
  }
  return res.puuids;
}

// Production TFT limits (verified from X-App-Rate-Limit: 500:10,30000:600 +
// match-detail method-limit 200:10). We cap below the match-detail method
// (the bottleneck) so we never blow it across alternating endpoints.
const riot = createRiotClient({
  apiKey: API_KEY,
  // 130 statt 180 (2026-08-02): 180 waren 86% des Match-Detail-Limits
  // (200/10s) und produzierten schon solo abgefangene 429er — 16 binnen drei
  // Tagen. Alle Prozesse teilen EINEN Key-Bucket; Budget siehe Kommentar in
  // scripts/daily-marketvalue-snapshot.mjs.
  shortWindowRequests: 130,
  shortWindowMs: 10_500,
  longWindowRequests: 28000,   // 93% of app 30000/600s
  longWindowMs: 605_000,
});
const rl = url => riot.fetchJson(url, { safe: true });

// Spieler-Auswahl: gemeinsam mit den 3-Stunden-Stuecken (gleiche Raenge, gleiche Stichproben).
const { discoverPlayers } = createDiscovery({ rl, region: REGION, sampleSizes: SAMPLE_SIZES });

// Page through match-ids for a single player, restricted to the configured
// 24h window. Stops when Riot returns fewer than `count` ids (no more pages)
// or when we hit the safety cap.
async function fetchMatchIdsForPlayer(puuid) {
  const COUNT = 100;
  const ids = [];
  let start = 0;
  while (ids.length < MAX_MATCHES_PER_PLAYER) {
    const url = `https://${REGIONAL}.api.riotgames.com/tft/match/v1/matches/by-puuid/${puuid}/ids`
      + `?startTime=${WINDOW_START_SEC}&endTime=${WINDOW_END_SEC}`
      + `&start=${start}&count=${COUNT}`;
    const batch = await rl(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    ids.push(...batch);
    if (batch.length < COUNT) break;
    start += COUNT;
  }
  return ids.slice(0, MAX_MATCHES_PER_PLAYER);
}

// Name je Teilnehmer aus Match-V1 (riotIdGameName/riotIdTagline). Bei
// mehreren Partien gewinnt die neueste nach game_datetime.
function collectNames(raw, names) {
  const t = Number(raw?.info?.game_datetime) || 0;
  for (const p of raw?.info?.participants || []) {
    const gameName = typeof p.riotIdGameName === 'string' ? p.riotIdGameName.trim() : '';
    const tagLine = typeof p.riotIdTagline === 'string' ? p.riotIdTagline.trim() : '';
    if (!p.puuid || !gameName || !tagLine || !t) continue;
    const prev = names.get(p.puuid);
    if (!prev || prev.t < t) names.set(p.puuid, { game_name: gameName, tag_line: tagLine, t });
  }
}

// Namensverzeichnis fuer die Spielersuche: Stapel, Halbieren bei Zeitabbruch
// und Statusdatei je Region stehen in lib/tft-player-names-writer.mjs (dort
// auch der Vertrag daily-crawl/player-names). Rang NUR fuer Saat-Spieler aus
// der Liga-Liste — der Rang der Mitspieler ist unbekannt und wird nie geraten.
// Wirft nie.
async function writePlayerNames(names, seeds) {
  const statusDir = namesStatusDirOnBox();
  const onStatusError = (e) => console.log(`[names] Statusdatei nicht geschrieben: ${e?.code || e?.name || 'Fehler'}`);
  try {
    const rows = [];
    for (const [puuid, n] of names) {
      const seed = seeds[puuid];
      rows.push({
        puuid, game_name: n.game_name, tag_line: n.tag_line, region: REGION,
        tier: seed?.tier ?? null,
        division: seed ? (seed.division ?? null) : null,
        lp: seed ? (seed.lp ?? null) : null,
        last_seen: new Date(n.t).toISOString(),
      });
    }
    const result = await writeNamesChunked({
      rows: rotateRows(rows, DAY),
      rpcUrl: `${SUPA_URL}/rest/v1/rpc/upsert_tft_player_names`,
      key: SUPA_KEY,
      log: (line) => console.log(line),
    });
    console.log(describeResult(result));
    recordNamesRun({ dir: statusDir, region: REGION, day: DAY, result, onError: onStatusError });
  } catch (err) {
    console.log(`[names] Fehler: ${err?.name || 'Error'} — Statistik unberuehrt`);
    recordNamesRun({
      dir: statusDir, region: REGION, day: DAY, onError: onStatusError,
      result: { seen: names.size, sent: 0, written: 0, requests: 0, splits: 0, lostFailed: names.size, lostBudget: 0, error: 'exception', durationMs: 0, sample: [] },
    });
  }
}

// Laufen mehrere Regionen gleichzeitig (Spuren im Treiber), schreibt immer nur
// eine nach Supabase (perf-critic 01.12.2026). Ohne TFT_WRITE_LOCK wie bisher.
async function withWriteLock(fn) {
  const lockPath = process.env.TFT_WRITE_LOCK;
  if (!lockPath) return fn();
  const t0 = Date.now();
  const got = await blockAcquire(lockPath, { timeoutMs: 45 * 60_000, pollMs: 2_000 });
  const waited = Math.round((Date.now() - t0) / 1000);
  if (!got) console.log(`[supabase] Schreib-Sperre nach ${waited}s nicht frei — schreibe trotzdem`);
  else if (waited > 2) console.log(`[supabase] ${waited}s auf die Schreib-Sperre gewartet`);
  try {
    return await fn();
  } finally {
    if (got) releaseLock(lockPath);
  }
}

async function main() {
  console.log(`=== TFT Crawler ${REGION} (regional ${REGIONAL}) — set ${CURRENT_SET}, patch ${PATCH} ===`);
  console.log(`[window] ${WINDOW.startTime.toISOString()} → ${WINDOW.endTime.toISOString()}  (day=${DAY})`);
  const proPuuids = await loadProList();

  // Step 1: discover sample players per tier
  const seedsAt = new Date();
  const players = await discoverPlayers();
  await observeSeeds(REGION, players, seedsAt);
  const playersByPuuid = {};
  for (const p of players) {
    // Keep the highest-tier mapping if we have duplicates (shouldn't happen but be safe)
    if (!playersByPuuid[p.puuid]) playersByPuuid[p.puuid] = p;
  }
  const uniquePlayers = Object.values(playersByPuuid);
  console.log(`\n[1/3] ${uniquePlayers.length} unique players (after dedup)\n`);

  // Step 2: fetch match IDs per player, restricted to the 24h window.
  // Bis zu CONCURRENCY Spieler gleichzeitig; zusammengefuehrt wird danach in
  // Spieler-Reihenfolge (erstes Auftreten zaehlt, Rang des ersten Finders) —
  // dieselbe Liste wie mit einer Anfrage nach der anderen.
  console.log(`[2/3] Fetching match IDs in window${CONCURRENCY > 1 ? ` (${CONCURRENCY} parallel)` : ''}`);
  let i = 0;
  let totalCalls = 0;
  let seenIds = 0;
  const { results: idLists, done: idDone } = await mapPool(uniquePlayers, CONCURRENCY, async (p) => {
    const ids = await fetchMatchIdsForPlayer(p.puuid);
    i++;
    totalCalls += Math.max(1, Math.ceil(ids.length / 100));
    seenIds += ids.length;
    if (i % 100 === 0 || i === uniquePlayers.length) {
      console.log(`  ${i}/${uniquePlayers.length} players (${seenIds} match ids incl. duplicates, ${totalCalls} ids-calls)`);
    }
    return ids;
  }, { shouldStop: () => aborting });
  const { order: orderedIds, tierOf } = buildMatchOrder(uniquePlayers, (_p, k) => (idDone[k] ? idLists[k] : null));
  const allMatchIds = new Set(orderedIds);
  const matchTier = Object.fromEntries(tierOf);   // matchId -> tierBucket of the source player (first one wins)
  if (aborting) {
    console.log(`  [signal] stopping ID discovery at ${idDone.filter(Boolean).length}/${uniquePlayers.length} — proceeding with ${allMatchIds.size} match ids`);
  }
  console.log(`  ${allMatchIds.size} unique match ids`);

  // Step 3: fetch match details + aggregate. Every match of the window goes
  // into one aggregate under the window day's label (PATCH, see header).
  console.log(`\n[3/3] Aggregating ${allMatchIds.size} matches`);
  console.log(`  [pro] loaded ${proPuuids.size} pro PUUIDs for pro_pool tagging`);
  let agg = null; // created with the first fetched match — stays null if none could be fetched
  const namesByPuuid = new Map(); // puuid -> { game_name, tag_line, t } — neuester Name je Spieler
  let totalSkipped = 0;
  const ids = [...allMatchIds];
  // Ablage der Stuecke (Teil 3): ein Spiel, das ein Stueck schon geholt hat,
  // kommt von der Platte statt von Riot. Fehler der Ablage kosten nur Tempo.
  let store = null;
  let storeHits = 0;
  let storePuts = 0;
  let storeBroken = false;
  if (DETAIL_STORE) {
    try {
      store = openMatchStore(storeRoot(), DAY, REGION);
      console.log(`  [store] ${store.dir}: ${store.size()} Spiele abgelegt`);
    } catch (err) {
      console.log(`  [store] nicht nutzbar (${err.message}) — alles von Riot`);
    }
  }
  const fetchDetail = async (id) => {
    const cached = store?.get(id);
    if (cached) { storeHits++; return cached; }
    const raw = await rl(`https://${REGIONAL}.api.riotgames.com/tft/match/v1/matches/${id}`);
    if (store && !storeBroken && raw && !raw._status) {
      try { if (store.put(id, raw)) storePuts++; } catch (err) {
        storeBroken = true;
        console.log(`  [store] Schreiben fehlgeschlagen (${err.message}) — ab jetzt ohne Ablage`);
      }
    }
    return raw;
  };
  // Explorer-Zufluss (lib/explorer-feed.mjs): genau die Spiele, die hier
  // gezaehlt werden, mit allen 8 Spielern. Geliefert wird erst, wenn die
  // Tagesstatistik geschrieben ist; jeder Fehler kostet nur den Zufluss.
  let feed = null;
  const feedBlock = feedAllowed({ mode: MODE, skipSupabase: SKIP_SUPABASE, labelSet: CURRENT_SET, fileSet: setMeta.setNumber });
  if (feedBlock) console.log(`  [feed] kein Explorer-Zufluss: ${feedBlock}`);
  else {
    try { feed = openFeedWriter({ set: CURRENT_SET, day: DAY, region: REGION }); } catch (err) {
      console.log(`  [feed] nicht nutzbar (${err.message}) — ohne Explorer-Zufluss`);
    }
  }
  const { consumed, stopped } = await orderedPool(ids, { concurrency: CONCURRENCY, shouldStop: () => aborting }, fetchDetail, (raw, id, j) => {
    if (!raw || raw._status) { totalSkipped++; }
    else {
      agg ??= emptyAggregate();
      if (aggregateMatch(raw, agg, { tierBucket: matchTier[id], currentSet: CURRENT_SET, proPuuids, catalog: CATALOG?.catalog ?? null, heroes: CATALOG?.heroes === true })) {
        feed?.add(raw);
      }
      collectNames(raw, namesByPuuid);
    }
    if ((j + 1) % 100 === 0 || j === ids.length - 1) {
      console.log(`  ${j+1}/${ids.length} (${agg?.matchesAnalyzed ?? 0} aggregated, ${totalSkipped} skipped)`);
    }
  });
  if (stopped) {
    console.log(`  [signal] stopping aggregation at ${consumed}/${ids.length} — writing partial aggregates`);
  }
  if (store) {
    console.log(`  [store] ${storeHits}/${consumed} aus der Ablage, ${storePuts} neu abgelegt`);
    if (!aborting && !storeBroken) {
      try {
        store.writeJson('final-order.json', {
          set: CURRENT_SET, patch: PATCH, players: uniquePlayers.length, at: new Date().toISOString(),
          order: ids, tiers: ids.map(id => matchTier[id]), hits: storeHits, puts: storePuts, skipped: totalSkipped,
        });
      } catch (err) {
        console.log(`  [store] final-order.json nicht geschrieben: ${err.message}`);
      }
    }
  }

  // Mit Katalog keine Teilzahlen: ein abgebrochener Tag bliebe sonst mit
  // Marker und halben Comp-Zeilen stehen (catchup holt ihn vollstaendig nach).
  if (agg && aborting && CATALOG) {
    console.log('  [signal] Katalog-Lauf abgebrochen — nichts geschrieben');
    agg = null;
  }
  // Explorer-Zufluss gilt nur, wenn die Tagesstatistik desselben Laufs voll
  // geschrieben ist — sonst zaehlten Explorer und Tagesseiten verschiedene Spiele.
  let supaWritten = false;
  if (agg) {
    const finalized = finalize(agg, { ...SAVE_MIN_GAMES, minCompGames: MIN_COMP_GAMES });
    const payload = {
      set: CURRENT_SET,
      // Only when it names the set we collected — a --set override may differ.
      setName: Number(setMeta.setNumber) === CURRENT_SET ? setMeta.setName : undefined,
      patch: PATCH,
      region: REGION,
      collectedAt: new Date().toISOString(),
      windowStart: WINDOW.startTime.toISOString(),
      windowEnd: WINDOW.endTime.toISOString(),
      day: DAY,
      sampledPlayers: uniquePlayers.length,
      ...finalized,
      catalog: CATALOG ? { id: CATALOG.catalogId, hash: CATALOG.hash } : null,
    };

    if (!SKIP_JSON) {
      const file = `public/tft-stats-${REGION}.json`;
      // persistTopItems (0069), persistBuilds (0096), persistExtras (0097), outcome (0078), compMatchups (0092), compClassic (0101) und compClassicBucket (0107) sind nur fuer die DB — die JSON bleibt wie sie war.
      writeFileSync(file, JSON.stringify(payload, (k, v) => (k === 'persistTopItems' || k === 'persistBuilds' || k === 'persistExtras' || k === 'outcome' || k === 'compMatchups' || k === 'compClassic' || k === 'compClassicBucket' ? undefined : v)));
      console.log(`\n  -> ${file} (patch=${PATCH}, ${payload.matchesAnalyzed} matches, ${Object.keys(payload.byUnit).length} units, ${Object.keys(payload.byItem).length} items)`);
    }

    if (!SKIP_SUPABASE) {
      console.log(`\n[supabase] writing ${REGION} day=${DAY} patch=${PATCH} set=${CURRENT_SET} (${payload.matchesAnalyzed} matches)`);
      const res = await withWriteLock(() => writeTftStatsToSupabase({
        region: REGION,
        day: DAY,
        patch: PATCH,
        setNumber: CURRENT_SET,
        payload,
        catalogId: CATALOG?.catalogId ?? null,
        partial: aborting,
      }));
      supaWritten = res?.written === true;
    }
  } else if (!SKIP_SUPABASE && !aborting) {
    // Keine Spiele im vollen Tag: Stueck-Zeilen des Tages duerfen nicht als
    // Tageswert stehen bleiben (logic-flow-critic 01.12.2026).
    try {
      await clearSliceDay({ region: REGION, day: DAY });
      supaWritten = true; // leerer Tag: Zeiger mit 0 Spielen = „geliefert, nichts da“
    } catch (err) {
      console.log(`[supabase] Stueck-Zeilen nicht geraeumt: ${err.message}`);
    }
  }
  if (feed) {
    try {
      if (supaWritten && !aborting) await feed.commit({ patch: PATCH, sampledPlayers: uniquePlayers.length });
      else await feed.abort(aborting ? 'Lauf abgebrochen' : 'Tagesstatistik nicht geschrieben');
    } catch (err) {
      console.log(`  [feed] ${err.message} — ohne Explorer-Zufluss`);
    }
  }

  // Namensverzeichnis fuer die Spielersuche — bewusst NACH den Aggregaten und
  // gekapselt: ein Fehler hier darf weder die Statistik noch den Exit-Code
  // beruehren. Beim Abbruch (SIGTERM) nicht schreiben, der Stand ist halb —
  // nur „abgebrochen“ vermerken, damit der Vertrag keinen Ausfall meldet.
  // Unter der Schreib-Sperre: mit Spuren schreibt immer nur eine Region.
  if (!SKIP_SUPABASE && process.env.TFT_NAMES_WRITE !== '0') {
    if (aborting) recordNamesRun({ dir: namesStatusDirOnBox(), region: REGION, day: DAY, result: null });
    else await withWriteLock(() => writePlayerNames(namesByPuuid, playersByPuuid));
  }

  console.log(`\n[done] window=${WINDOW.startTime.toISOString()}..${WINDOW.endTime.toISOString()} day=${DAY}`);
  if (agg) console.log(`       patch=${PATCH}: ${agg.matchesAnalyzed} matches`);
  else console.log('       no matches found in window');
}

main().catch(err => { console.error('FAIL:', err.message); console.error(err.stack); process.exit(1); });

#!/usr/bin/env node
/**
 * 3-Stunden-Stueck des laufenden Sammeltags D fuer EINE Region (Teil 3).
 *
 * Gleiche Spieler-Auswahl und gleiche Raenge wie der Nachtlauf
 * (scripts/lib/tft-allranks-discovery.mjs), aber:
 *  - abgefragt werden nur Spieler, deren Zahl gewerteter Spiele sich seit dem
 *    letzten Stueck geaendert hat, und neue Spieler (scripts/lib/tft-slice-players.mjs);
 *  - Spiele kommen in die Ablage auf der Box (scripts/lib/tft-match-store.mjs)
 *    und werden nur einmal bei Riot geholt — auch der Nachtlauf nutzt sie;
 *  - jedes Stueck rechnet den GANZEN bisherigen Tag aus der Ablage neu
 *    (gleiche Reihenfolge wie der Nachtlauf) und schreibt ihn als Teilstand
 *    (tft_daily_slice_meta, nie tft_daily_crawl_meta). Der Nachtlauf ersetzt ihn.
 *  - Comps immer klassisch: ein Stueck legt nie eine Katalog-Version an.
 *  - kein Namensverzeichnis, keine JSON-Datei, keine Duelle.
 *  - SIGTERM: nichts nach Supabase, die Ablage bleibt (das naechste Stueck holt nach).
 *
 * Usage (der Treiber crawl-allranks-all-regions.mjs --mode slice ruft das auf):
 *   node scripts/collect-tft-slice.mjs --region euw1 --day 2026-12-02 --set 19 --patch 19.1 [--no-supabase]
 *
 * Schalter (Box-Env): TFT_SLICE_RIOT_CAP Anfragen je 10,5 s (Standard RESERVED.slice),
 * TFT_SLICE_STORE Ablage-Ordner, TFT_WRITE_LOCK Schreib-Sperre.
 */

import { readFileSync } from 'node:fs';
import { aggregateMatch, compMinGames, finalize, emptyAggregate, SAVE_MIN_GAMES } from './lib/tft-build-aggregator.mjs';
import { createRiotClient } from './lib/riot-client.mjs';
import { RESERVED, riotWindowFor } from './lib/riot-limits.mjs';
import { writeTftStatsToSupabase } from './lib/tft-supabase-writer.mjs';
import { crawlPatch, isDay } from './lib/tft-patch-day.mjs';
import { getRegionalRouting } from './lib/regional-routing.mjs';
import { createDiscovery, uniqueByPuuid, buildMatchOrder } from './lib/tft-allranks-discovery.mjs';
import { mapPool } from './lib/ordered-pool.mjs';
import { observeSeeds } from './lib/tft-set-rank-seeds.mjs';
import { openMatchStore, storeRoot } from './lib/tft-match-store.mjs';
import { queryReason, nextPlayerState } from './lib/tft-slice-players.mjs';
import { blockAcquire, releaseLock, wantPending } from './lib/advisory-lock.mjs';
import { dailyCrawlLockPath } from './lib/daily-crawl-post.mjs';
import { loadProPuuids, proListLogLine, PRO_LIST_EXIT_CODE } from './lib/tft-pro-puuids.mjs';

const args = process.argv.slice(2);
function flagValue(k) {
  const eq = args.find((a) => a.startsWith(`${k}=`));
  if (eq) return eq.slice(k.length + 1);
  const i = args.indexOf(k);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? '' : v;
}
const hasFlag = (k) => args.includes(k);
const fail = (msg) => { console.error(msg); process.exit(1); };

const REGION = String(flagValue('--region') || '').toLowerCase();
if (!/^[a-z0-9]{2,6}$/.test(REGION)) fail(`--region fehlt oder ungueltig: '${REGION}'`);
const REGIONAL = getRegionalRouting(REGION);
const DAY = flagValue('--day');
if (!DAY || !isDay(DAY)) fail(`--day fehlt oder ungueltig: '${DAY}'`);
const SKIP_SUPABASE = hasFlag('--no-supabase');
const MIN_COMP_GAMES = flagValue('--min-comp-games') === undefined ? compMinGames(false) : Number(flagValue('--min-comp-games'));
if (!Number.isInteger(MIN_COMP_GAMES) || MIN_COMP_GAMES < 1) fail('ungueltiges --min-comp-games');
const CONCURRENCY = flagValue('--concurrency') === undefined ? 4 : Number(flagValue('--concurrency'));
if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1 || CONCURRENCY > 32) fail('ungueltiges --concurrency');
const MAX_MATCHES_PER_PLAYER = 200;

// Fenster des Sammeltags [D 05:00, D+1 05:00) UTC — wie der Nachtlauf.
const WINDOW_START_MS = Date.parse(`${DAY}T05:00:00Z`);
const WINDOW_END_MS = WINDOW_START_MS + 86_400_000;
if (Date.now() < WINDOW_START_MS) fail(`Tag ${DAY} hat noch nicht begonnen`);

let aborting = false;
process.on('SIGTERM', () => {
  if (aborting) return;
  aborting = true;
  console.log('\n[signal] SIGTERM — Stueck endet ohne Supabase-Schreiben, die Ablage bleibt');
});
// Vorfahrt: meldet sich der Nachtlauf an der gemeinsamen Sperre an
// (`<lock>.want`), endet das Stueck wie bei SIGTERM — binnen Sekunden statt
// erst nach der Region (bis zu 90 min beim ersten Stueck des Tages).
const YIELD_LOCK = dailyCrawlLockPath(process.env);
setInterval(() => {
  if (!aborting && wantPending(YIELD_LOCK)) {
    aborting = true;
    console.log('\n[vorfahrt] der Nachtlauf wartet — Stueck endet ohne Supabase-Schreiben, die Ablage bleibt');
  }
}, 5_000).unref();

let setMeta;
try {
  setMeta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
} catch (err) {
  fail(`[set] public/tft-set.json nicht lesbar: ${err.message}`);
}
const LABEL = crawlPatch(DAY, setMeta, { set: flagValue('--set'), patch: flagValue('--patch') });
for (const w of LABEL.warnings) console.error(`[patch] ${w}`);
if (LABEL.error) fail(`[patch] ${LABEL.error} — Abbruch, nichts geschrieben`);
const CURRENT_SET = LABEL.set;
const PATCH = LABEL.patch;

const API_KEY = process.env.RIOT_API_KEY_TFT;
if (!API_KEY) fail('RIOT_API_KEY_TFT env var required');
const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://bwawxwgxxfafbruebixa.supabase.co';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Kleine feste Decke je Weltregion (wie `ladder`): das Stueck laeuft neben dem
// Marktwert-Lauf her, ohne Conflicts=. Je Weltregion laeuft hoechstens ein
// Stueck-Kind gleichzeitig (Spuren im Treiber).
function sliceCap() {
  const raw = process.env.TFT_SLICE_RIOT_CAP;
  if (raw === undefined || raw === '') return RESERVED.slice;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 1 || v > 130) {
    console.error(`[riot] TFT_SLICE_RIOT_CAP=${JSON.stringify(raw)} ungueltig (1..130) — ${RESERVED.slice}`);
    return RESERVED.slice;
  }
  return v;
}
const RIOT_CAP = sliceCap();
const riot = createRiotClient({ apiKey: API_KEY, ...riotWindowFor('slice'), shortWindowRequests: RIOT_CAP });
const rl = (url) => riot.fetchJson(url, { safe: true });
let riotCalls = 0;
const counted = async (url) => { riotCalls++; return rl(url); };

const { discoverPlayers } = createDiscovery({ rl: counted, region: REGION });

const isRanked = (raw) => ((raw?.info?.queue_id ?? raw?.info?.queueId) === 1100);


// ID-Liste eines Spielers fuer den bisherigen Tag. ok=false, wenn eine Seite
// scheiterte — dann merkt sich das Stueck die Spielzahl NICHT (Sicherung 1).
async function fetchIds(puuid) {
  const startSec = Math.floor(WINDOW_START_MS / 1000);
  const endSec = Math.floor(Math.min(Date.now(), WINDOW_END_MS) / 1000);
  const ids = [];
  let start = 0;
  while (ids.length < MAX_MATCHES_PER_PLAYER) {
    const batch = await counted(`https://${REGIONAL}.api.riotgames.com/tft/match/v1/matches/by-puuid/${puuid}/ids`
      + `?startTime=${startSec}&endTime=${endSec}&start=${start}&count=100`);
    if (!Array.isArray(batch)) return { ok: false, ids };
    if (batch.length === 0) break;
    ids.push(...batch);
    if (batch.length < 100) break;
    start += 100;
  }
  return { ok: true, ids: ids.slice(0, MAX_MATCHES_PER_PLAYER) };
}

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
  const t0 = Date.now();
  const sec = () => Math.round((Date.now() - t0) / 1000);
  console.log(`=== TFT-Stueck ${REGION} (${REGIONAL}) — Tag ${DAY}, set ${CURRENT_SET}, patch ${PATCH}, `
    + `Decke ${RIOT_CAP}/10,5 s, ${CONCURRENCY} parallel${SKIP_SUPABASE ? ', ohne Supabase (Schatten)' : ''} ===`);

  const store = openMatchStore(storeRoot(), DAY, REGION);
  const tmpRemoved = store.cleanTmp();
  const prevState = store.readJson('players.json');
  const prevPlayers = prevState?.players ?? {};
  const storedBefore = store.size();
  console.log(`[store] ${store.dir}: ${storedBefore} Spiele, ${Object.keys(prevPlayers).length} Spieler aus dem letzten Stueck`
    + (tmpRemoved ? `, ${tmpRemoved} Reste entfernt` : ''));

  // 1) Spieler wie im Nachtlauf
  const { unique } = uniqueByPuuid(await discoverPlayers());
  if (aborting) return { aborted: true };
  await observeSeeds(REGION, unique, new Date(t0));
  const reasons = {};
  const toQuery = [];
  unique.forEach((p, k) => {
    const r = queryReason(prevPlayers[p.puuid], p);
    if (!r) return;
    reasons[r] = (reasons[r] || 0) + 1;
    toQuery.push(k);
  });
  console.log(`[1/4] ${unique.length} Spieler, neu abzufragen ${toQuery.length} ${JSON.stringify(reasons)} (${sec()} s)`);

  // 2) ID-Listen nur fuer diese Spieler
  const fetched = new Map();
  let n = 0;
  await mapPool(toQuery, CONCURRENCY, async (k) => {
    fetched.set(k, await fetchIds(unique[k].puuid));
    if (++n % 500 === 0) console.log(`  ${n}/${toQuery.length} Listen`);
  }, { shouldStop: () => aborting });
  if (aborting) return { aborted: true };
  const idsFailed = [...fetched.values()].filter((f) => !f.ok).length;
  const idsOf = (p, k) => {
    const f = fetched.get(k);
    if (f?.ok) return f.ids;
    return prevPlayers[p.puuid]?.ids ?? f?.ids ?? [];
  };
  const { order, tierOf } = buildMatchOrder(unique, idsOf);
  const missing = order.filter((id) => !store.has(id));
  console.log(`[2/4] ${order.length} Spiele am Tag, davon ${missing.length} neu, ${idsFailed} Listen fehlgeschlagen (${sec()} s)`);

  // 3) Nur neue Spiele bei Riot holen, sofort ablegen
  let detailFailed = 0;
  n = 0;
  await mapPool(missing, CONCURRENCY, async (id) => {
    const raw = await counted(`https://${REGIONAL}.api.riotgames.com/tft/match/v1/matches/${id}`);
    if (!raw || raw._status) { detailFailed++; return; }
    store.put(id, raw);
    if (++n % 500 === 0) console.log(`  ${n}/${missing.length} Spiele geholt`);
  }, { shouldStop: () => aborting });
  if (aborting) return { aborted: true };
  console.log(`[3/4] ${missing.length - detailFailed} Spiele abgelegt, ${detailFailed} fehlgeschlagen (${sec()} s)`);

  // 4) Ganzen Tag aus der Ablage rechnen — Reihenfolge wie der Nachtlauf
  // Pro-Liste (tft-pro-puuids.mjs, 10.12.2026): ohne sie fehlte pro_pool still.
  // Das Stueck liest die Datei des Nachtlaufs nur (darf /etc nicht schreiben).
  // Keine Liste → nichts schreiben, Exit 4; die Ablage bleibt fuer das naechste.
  const pro = await loadProPuuids({ supaUrl: SUPA_URL, supaKey: SUPA_KEY, persist: false, shouldStop: () => aborting });
  if (aborting) return { aborted: true };
  console.log(proListLogLine(pro));
  if (pro.status !== 'db' && pro.status !== 'file') return { aborted: true, noProList: true };
  const proPuuids = pro.puuids;
  const rankedMap = new Map();
  let agg = null;
  let notStored = 0;
  for (const id of order) {
    if (aborting) return { aborted: true };
    const raw = store.get(id);
    if (!raw) { notStored++; rankedMap.set(id, null); continue; }
    rankedMap.set(id, isRanked(raw));
    agg ??= emptyAggregate();
    aggregateMatch(raw, agg, { tierBucket: tierOf.get(id), currentSet: CURRENT_SET, proPuuids, catalog: null });
  }

  // Spieler-Stand merken (Sicherungen in tft-slice-players.mjs)
  const nextPlayers = {};
  let pending = 0;
  unique.forEach((p, k) => {
    const s = nextPlayerState({
      prev: prevPlayers[p.puuid],
      entry: p,
      fetched: fetched.has(k) ? fetched.get(k) : null,
      rankedOf: (id) => (rankedMap.has(id) ? rankedMap.get(id) : null),
    });
    if (s.pending) pending++;
    nextPlayers[p.puuid] = { ...s, tier: p.tier };
  });
  store.writeJson('players.json', { at: new Date().toISOString(), set: CURRENT_SET, patch: PATCH, players: nextPlayers });

  const summary = {
    region: REGION, day: DAY, set: CURRENT_SET, patch: PATCH, mode: SKIP_SUPABASE ? 'shadow' : 'on',
    players: unique.length, queried: toQuery.length, reasons, idsFailed, pending,
    matches: order.length, newMatches: missing.length, detailFailed, notStored,
    storedBefore, storedAfter: store.size(), riotCalls, cap: RIOT_CAP,
    aggregated: agg?.matchesAnalyzed ?? 0, skipped: agg?.matchesSkipped ?? 0, seconds: sec(),
  };
  console.log(`[4/4] ${summary.aggregated} Spiele gerechnet, ${pending} Spieler bleiben markiert (${sec()} s)`);

  if (agg && !aborting) {
    const finalized = finalize(agg, { ...SAVE_MIN_GAMES, minCompGames: MIN_COMP_GAMES });
    const payload = {
      set: CURRENT_SET, patch: PATCH, region: REGION, collectedAt: new Date().toISOString(),
      windowStart: new Date(WINDOW_START_MS).toISOString(), windowEnd: new Date(Math.min(Date.now(), WINDOW_END_MS)).toISOString(),
      day: DAY, sampledPlayers: unique.length, ...finalized, catalog: null,
    };
    if (SKIP_SUPABASE) {
      // Schatten: Ergebnis nur in die Ablage (Vergleich mit dem Nachtlauf,
      // scripts/compare-tft-slices.mjs).
      store.writeGz('slice-payload.json.gz', payload);
    } else {
      console.log(`[supabase] Teilstand ${REGION} ${DAY} (${payload.matchesAnalyzed} Spiele)`);
      await withWriteLock(() => writeTftStatsToSupabase({
        region: REGION, day: DAY, patch: PATCH, setNumber: CURRENT_SET, payload, provisional: true,
      }));
    }
  }
  summary.seconds = sec();
  store.writeJson('slice-last.json', { ...summary, at: new Date().toISOString() });
  console.log(`[slice] ${JSON.stringify(summary)}`);
  return summary;
}

main()
  .then((r) => {
    if (r?.aborted) console.log('[slice] abgebrochen — nichts geschrieben');
    if (r?.noProList) process.exit(PRO_LIST_EXIT_CODE);
  })
  .catch((err) => { console.error('FAIL:', err.message); console.error(err.stack); process.exit(1); });

// Per-player TFT match cache against the Hetzner Postgres instance.
//
// This is the Node/pg port of app/lib/tft-player-cache.ts — same idea
// (incremental + initial-fill walk of Riot's match-V1 ids endpoint with
// dedup against what we've already cached), but it writes a *lean* row
// shape: only the fields the marketvalue agents consume.
//
// The schema lives in /etc/metastats-crawler — see migration 0004 (Supabase)
// and the parallel CREATE TABLE on Hetzner. Both keep (puuid, match_id) as
// the PK so upserts are safe under concurrent crawls.

import { buildSnapshotForPlayer, detectSetNumber } from './tft-marketvalue.mjs';
import { classifierBundleReady } from './tft-classify-comp.mjs';
import { createBundleGate } from './tft-bundle-ready.mjs';
import { timed } from './perf-timing.mjs';
import { loadCurrentSet } from './current-set.mjs';
import { historyStartSec } from '../../app/lib/tft-history-window.mjs';
import { buildLobbyRow, lobbyCaptureEnabled, lobbySet, noteLobbyFailure, saveLobbies } from './tft-match-lobby.mjs';

// Match-V1 detail endpoint has a 200/10s method limit per routing cluster.
// riot-client.mjs enforces a sliding window, so callers can fetch with bounded
// concurrency (see opts.concurrency) to fill the rate-limit headroom without
// risking 429s — the window gates the true rate either way.

const STALE_AFTER_MINUTES_DEFAULT = 5;
const RIOT_HISTORY_PAGE = 200;
const RIOT_HISTORY_MAX = 1000;          // hard ceiling Riot returns
const TFT_RANKED_QUEUE = 1100;
// Besucher-Abruf: so viele mit 5xx gescheiterte Spiele werden einmal nachgeladen. Sind es
// mehr, ist Riot gestoert und Nachfassen hielte nur den Besucher auf.
const VISIT_RETRY_MAX = 5;

// Kein Spiel ohne die Set-Datei seines Sets einordnen (06.12.2026): am 02.12.
// ordnete der Marktwert-Lauf 279 vn2-Zeilen aus Set 19 ein, bevor
// tft-assets-19.json auf der Box lag — falsche Comps, die der Cache nie wieder
// neu holt (on conflict do nothing) und die sich aus dem Cache auch nicht exakt
// neu berechnen lassen (Units ohne rarity). Hier sitzt der Schutz, weil alle
// Cache-Schreiber hier durchgehen: Marktwert-Lauf, Ranglisten-Sammler,
// refresh-api. Der Tagestreiber wartet schon selbst (crawl-allranks).
const defaultBundleGate = createBundleGate({
  ready: (set) => classifierBundleReady(set),
  log: (msg) => console.log(`[cache] ${msg}`),
});

/**
 * Bring a player's match cache up to date with Riot.
 *
 * @param {import('pg').PoolClient | import('pg').Pool} db
 * @param {string} puuid
 * @param {string} region          platform routing value (euw1, kr, …)
 * @param {string} regional        regional routing (europe/americas/asia/sea)
 * @param {{ fetchJson: (url: string, opts?: { safe?: boolean }) => Promise<any> }} riot
 * onMissingBundle: fehlt die Set-Datei eines Spiels — 'wait' (Standard, Hintergrund-
 * Laeufe: warten, nach 3 h Fehler fuer diesen Spieler) oder 'skip' (Besucher-
 * Abrufe: Spiel nicht speichern, `bundleSkipped` zaehlt es; der naechste Abruf
 * holt es neu). bundleGate nur fuer Tests.
 * @param {{ force?: boolean, maxStaleMinutes?: number, startTimeSec?: number, sinceChecked?: boolean, maxIds?: number, concurrency?: number, syncSupabase?: boolean, log?: (s: string) => void, onMissingBundle?: 'wait'|'skip', bundleGate?: (set: number, mode: string) => Promise<'ok'|'skip'> }} [opts]
 * complete: false = Riot hat die Liste oder einzelne Spiele nicht geliefert (404 zaehlt nicht,
 * das Spiel gibt es dort nicht). Dann bleiben bei sinceChecked auch checked_until und
 * last_fetched_at stehen — der naechste Lauf, auch der Nachtlauf, holt die Luecke nach.
 * @returns {Promise<{ cached: number, newMatches: number, skippedFresh: boolean, complete?: boolean, bundleSkipped?: number }>}
 */
export async function refreshPlayerMatchCache(db, puuid, region, regional, riot, opts = {}) {
  const log = opts.log || (() => {});
  const onMissingBundle = opts.onMissingBundle === 'skip' ? 'skip' : 'wait';
  const bundleGate = opts.bundleGate || defaultBundleGate;
  let bundleSkipped = 0;
  const maxStale = opts.maxStaleMinutes ?? STALE_AFTER_MINUTES_DEFAULT;
  // startTimeSec: limit the id walk to the current set (caller passes the
  // set-start epoch); maxIds: cap the cold backfill. Without these a cold
  // player's first touch fetches their entire ~1000-match multi-set history —
  // the marketvalue first-fill throughput killer (~55s/cold player, no 429s).
  let startTimeSec = opts.startTimeSec ?? null;
  // sinceChecked (Auffrischung eines Besuchers): nur Spiele seit der letzten
  // lueckenlosen Durchsicht (checked_until, 0139). Die Nacht-Laeufe bleiben beim
  // Set-Start — sie sind mit maxIds gedeckelt und duerfen den Stand nicht setzen.
  const startedAt = new Date();
  const visit = opts.sinceChecked === true;
  let complete = true;
  let knownTotal = 0;
  let knownLatest = null;
  /** checkUntil: hat die Durchsicht belegt, dass bis jetzt nichts fehlt? */
  const saveState = async (latestId, total, initialDone, checkUntil = true) => {
    if (visit && !complete) return;
    await timed('cache.upsertFetchState', () => upsertFetchState(db, puuid, region, latestId, total, initialDone, visit && checkUntil ? startedAt : null));
  };
  if (visit) {
    const { rows } = await db.query(
      'select checked_until, total_cached_matches, latest_match_id from tft_player_fetch_state where puuid = $1 and region = $2',
      [puuid, region],
    );
    startTimeSec = historyStartSec(startTimeSec, rows[0]?.checked_until);
    knownTotal = rows[0]?.total_cached_matches ?? 0;
    knownLatest = rows[0]?.latest_match_id ?? null;
  }
  const maxIds = opts.maxIds ?? RIOT_HISTORY_MAX;

  if (!opts.force) {
    const stateRow = await timed('cache.fetchState', () => db.query(
      'select last_fetched_at, total_cached_matches, initial_backfill_done from tft_player_fetch_state where puuid = $1 and region = $2',
      [puuid, region],
    ));
    const state = stateRow.rows[0];
    if (state && Date.now() - new Date(state.last_fetched_at).getTime() < maxStale * 60_000) {
      return { cached: state.total_cached_matches, newMatches: 0, skippedFresh: true };
    }
  }

  // Pull recent ids first — if everything is already cached we exit cheap.
  // `maxIds` MUSS hier durchgereicht werden: vorher stand hier fix
  // RIOT_HISTORY_PAGE (200), womit `--max-ids 30` des Daily-Drivers wirkungslos
  // war — pro Spieler wurden bis zu 200 IDs geholt und deren Details gefetcht
  // und persistiert. Das trieb sowohl die Laufzeit (~2,2s statt ~1,2s/Spieler)
  // als auch das Wachstum des 39-GB-Match-Caches. Die Backfill-Schleife unten
  // laeuft ab RIOT_HISTORY_PAGE und ist bei maxIds < 200 ohnehin ein No-Op,
  // es entsteht also keine Luecke. Caller ohne maxIds (player-stats,
  // refresh-api) bekommen ueber RIOT_HISTORY_MAX weiterhin die vollen 200.
  const firstPageSize = Math.min(maxIds, RIOT_HISTORY_PAGE);
  const recentIds = await timed('cache.fetchIds', () => fetchIds(regional, puuid, riot, 0, firstPageSize, startTimeSec, () => { complete = false; }));
  if (recentIds.length === 0) {
    // Eine leere Liste schiebt checked_until nie weiter: kaeme sie von einem Aussetzer bei
    // Riot, fehlten die Spiele davor fuer immer.
    await saveState(knownLatest, knownTotal, false, false);
    return { cached: 0, newMatches: 0, skippedFresh: false, complete };
  }
  const cachedRecent = await timed('cache.listCachedIds', () => listCachedIds(db, puuid, recentIds));
  const cachedSet = new Set(cachedRecent);
  const missingRecent = recentIds.filter(id => !cachedSet.has(id));

  // Decide between "incremental top-up" (most days) vs. "first-time backfill".
  let allMissing;
  const fullPage = recentIds.length >= firstPageSize;
  if (missingRecent.length === recentIds.length || (visit && fullPage)) {
    // Either truly first-time, or our cache is way out of sync. Walk up to
    // Riot's 1000-id cap.
    const fullIds = [...recentIds];
    for (let start = RIOT_HISTORY_PAGE; start < maxIds; start += RIOT_HISTORY_PAGE) {
      const page = await timed('cache.fetchIds', () => fetchIds(regional, puuid, riot, start, RIOT_HISTORY_PAGE, startTimeSec, () => { complete = false; }));
      if (page.length === 0) break;
      fullIds.push(...page);
      if (page.length < RIOT_HISTORY_PAGE) break;
    }
    // Gedeckelt abgebrochen: aeltere Spiele fehlen vielleicht (Riots eigene Grenze zaehlt nicht).
    if (fullIds.length >= maxIds && maxIds < RIOT_HISTORY_MAX) complete = false;
    const alreadyCached = await timed('cache.listCachedIds', () => listCachedIds(db, puuid, fullIds));
    const acSet = new Set(alreadyCached);
    allMissing = fullIds.filter(id => !acSet.has(id));
    log(`[cache] first-time fill: ${fullIds.length} ids on Riot, ${allMissing.length} new`);
  } else {
    allMissing = missingRecent;
    log(`[cache] incremental: ${missingRecent.length} new since last visit`);
  }

  if (allMissing.length === 0) {
    const total = await timed('cache.countCachedTotal', () => countCachedTotal(db, puuid));
    await saveState(recentIds[0], total, true);
    return { cached: total, newMatches: 0, skippedFresh: false, complete };
  }

  // Fetch details with bounded concurrency. The riot-client sliding window
  // still enforces the global safe rate — concurrency only fills the headroom
  // between our serial ~3 req/s and the method limit (200/10s), which is the
  // difference between a cold apex region finishing in hours vs. never. With
  // concurrency 1 (the default for non-marketvalue callers) this is exactly
  // the old serial loop. A failed fetch is skipped, same as before.
  const concurrency = Math.max(1, opts.concurrency ?? 1);
  const newRows = [];
  // Lobby aller 8 fuer die Spieler-Bewertung (tft-match-lobby.mjs). Nur hier
  // liegt das volle Match vor; ein Fehler darf den Cache-Write nie kippen.
  const captureLobby = lobbyCaptureEnabled();
  const captureSet = captureLobby ? lobbySet() : null;
  const lobbyRows = [];
  const failed = [];
  const fetchOne = async (id, again = false) => {
    const raw = await riot.fetchJson(
      `https://${regional}.api.riotgames.com/tft/match/v1/matches/${id}`,
      { safe: true },
    );
    if (!raw || raw._status) {
      const status = raw?._status;
      if (status === 400 || status === 404) return;
      // Netzfehler (null) hat der Riot-Client schon mehrfach versucht, 429 abgewartet.
      if (visit && !again && status >= 500) failed.push(id);
      else complete = false;
      return;
    }
    if ((raw.info?.queue_id ?? raw.info?.queueId) !== TFT_RANKED_QUEUE) return;
    const matchSet = detectSetNumber(raw.info);
    if (matchSet && (await bundleGate(matchSet, onMissingBundle)) === 'skip') {
      bundleSkipped++;
      complete = false;
      return;
    }
    const row = buildCachedRow(raw, puuid, region);
    if (row) newRows.push(row);
    if (row && captureSet != null && row.set_number === captureSet) {
      try {
        const lobby = buildLobbyRow(raw, region, captureSet);
        if (lobby) lobbyRows.push(lobby);
      } catch (e) {
        noteLobbyFailure(e, log);
      }
    }
  };
  // Wandzeit des ganzen Detail-Abrufs, nicht pro Match — das ist die Zahl, die
  // gegen die anderen Segmente steht. Bei concurrency > 1 wäre eine Summe der
  // Einzelfetches irreführend hoch.
  await timed('cache.fetchDetails', async () => {
    if (concurrency === 1) {
      for (const id of allMissing) await fetchOne(id);
    } else {
      // Simple fixed-size worker pool draining a shared index cursor.
      let cursor = 0;
      const worker = async () => {
        while (cursor < allMissing.length) {
          const id = allMissing[cursor++];
          await fetchOne(id);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, allMissing.length) }, worker));
    }
    if (failed.length > VISIT_RETRY_MAX) complete = false;
    else for (const id of failed) await fetchOne(id, true);
  });

  if (newRows.length > 0) {
    // Lobby VOR dem Cache-Write: bricht der Prozess dazwischen ab, holt der
    // naechste Lauf das Match neu (Cache-Zeile fehlt noch) statt die Lobby
    // fuer immer zu verlieren. saveLobbies wirft nie.
    if (lobbyRows.length > 0) await timed('cache.lobby', () => saveLobbies(db, lobbyRows, log));
    await timed('cache.upsertMatchRows', () => upsertMatchRows(db, newRows));
    // Mirror to Supabase so Vercel-side aggregations see the new matches.
    // Failure is non-fatal — Hetzner-PG is the source of truth, Supabase is
    // the read-replica.
    if (opts.syncSupabase !== false) {
      try {
        await timed('cache.syncSupabase', () => syncPlayerCacheToSupabase(newRows, { log }));
      } catch (e) {
        log(`[cache] supabase mirror failed: ${e.message}`);
      }
    }
  }

  const total = await timed('cache.countCachedTotal', () => countCachedTotal(db, puuid));
  await saveState(recentIds[0], total, true);

  log(`[cache] +${newRows.length} new matches, ${total} cached total${bundleSkipped ? `, ${bundleSkipped} ohne Set-Datei uebersprungen` : ''}`);
  return { cached: total, newMatches: newRows.length, skippedFresh: false, complete, bundleSkipped };
}

// ── Riot helpers ────────────────────────────────────────────────────────────

async function fetchIds(regional, puuid, riot, start, count, startTimeSec, onFail = () => {}) {
  // startTime (epoch seconds) restricts the result to matches after the set
  // start, so a cold player's walk covers the current set instead of years of
  // multi-set history.
  const st = startTimeSec ? `&startTime=${startTimeSec}` : '';
  const url = `https://${regional}.api.riotgames.com/tft/match/v1/matches/by-puuid/${puuid}/ids?start=${start}&count=${count}${st}`;
  const ids = await riot.fetchJson(url, { safe: true });
  if (!Array.isArray(ids)) { onFail(); return []; }
  return ids;
}

// Convert a raw Match-V1 DTO + puuid into the row shape the schema expects.
// Reuses buildSnapshotForPlayer (which detects set, classifies comp, etc.)
// so the cache stays in lockstep with what the marketvalue pipeline reads.
// Exportiert fuer den Explorer-Zufluss des Nachtlaufs (lib/explorer-feed.mjs):
// gleiche Zeile wie im Cache, damit der Explorer beide gleich zerlegt.
export function buildCachedRow(rawMatch, puuid, region) {
  const snap = buildSnapshotForPlayer(rawMatch, puuid);
  if (!snap) return null;
  const me = rawMatch.info.participants.find(p => p.puuid === puuid);
  if (!me) return null;
  return {
    puuid,
    match_id: snap.matchId,
    region,
    set_number: snap.setNumber ?? 0,
    queue_id: TFT_RANKED_QUEUE,
    game_datetime: rawMatch.info.game_datetime ?? rawMatch.info.gameDatetime ?? 0,
    placement: snap.placement,
    level: me.level ?? 0,
    last_round: me.last_round ?? 0,
    total_damage: me.total_damage_to_players ?? 0,
    // gold_left can legitimately be 0 (Top-1 player spent everything) — only
    // null it when Riot omitted the field entirely.
    gold_left: typeof me.gold_left === 'number' ? me.gold_left : null,
    players_eliminated: me.players_eliminated ?? 0,
    comp_cluster_key: snap.comp?.clusterKey ?? null,
    carry_unit: snap.comp?.carryUnit ?? null,
    carry_items: snap.comp?.carryItems ?? [],
    augments: snap.augments,
    units: snap.units,
    traits: (me.traits || []).map(t => ({
      name: t.name,
      style: t.style ?? 0,
      tier_current: t.tier_current ?? 0,
      num_units: t.num_units ?? 0,
    })),
  };
}

// ── DB wrappers ─────────────────────────────────────────────────────────────

async function listCachedIds(db, puuid, ids) {
  if (ids.length === 0) return [];
  const r = await db.query(
    'select match_id from tft_player_match_cache where puuid = $1 and match_id = any($2)',
    [puuid, ids],
  );
  return r.rows.map(row => row.match_id);
}

async function countCachedTotal(db, puuid) {
  const r = await db.query(
    'select count(*)::int as n from tft_player_match_cache where puuid = $1',
    [puuid],
  );
  return r.rows[0]?.n ?? 0;
}

async function upsertFetchState(db, puuid, region, latestId, total, initialDone, checkedUntil = null) {
  // Ohne lueckenlose Durchsicht bleibt die Spalte ganz weg: so laufen die
  // Nacht-Sammler auch auf einer Datenbank ohne Migration 0139.
  if (checkedUntil) {
    await db.query(
      `insert into tft_player_fetch_state (puuid, region, last_fetched_at, checked_until)
         values ($1, $2, now(), $3) on conflict (puuid, region) do update set checked_until = excluded.checked_until`,
      [puuid, region, checkedUntil],
    );
  }
  await db.query(
    `insert into tft_player_fetch_state (puuid, region, last_fetched_at, latest_match_id, total_cached_matches, initial_backfill_done)
       values ($1, $2, now(), $3, $4, $5)
     on conflict (puuid, region) do update set
       last_fetched_at = excluded.last_fetched_at,
       latest_match_id = excluded.latest_match_id,
       total_cached_matches = excluded.total_cached_matches,
       initial_backfill_done = tft_player_fetch_state.initial_backfill_done or excluded.initial_backfill_done`,
    [puuid, region, latestId, total, initialDone],
  );
}

async function upsertMatchRows(db, rows) {
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    // Parameter-positional bulk insert — 16 columns × N rows.
    const values = [];
    const params = [];
    let p = 1;
    for (const row of batch) {
      values.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::jsonb, $${p++}::jsonb, $${p++}::jsonb, $${p++}::jsonb)`,
      );
      params.push(
        row.puuid,
        row.match_id,
        row.region,
        row.set_number,
        row.queue_id,
        row.game_datetime,
        row.placement,
        row.level,
        row.last_round,
        row.total_damage,
        row.gold_left,
        row.players_eliminated,
        row.comp_cluster_key,
        row.carry_unit,
        JSON.stringify(row.carry_items),
        JSON.stringify(row.augments),
        JSON.stringify(row.units),
        JSON.stringify(row.traits),
      );
    }
    const sql = `insert into tft_player_match_cache
      (puuid, match_id, region, set_number, queue_id, game_datetime, placement,
       level, last_round, total_damage, gold_left, players_eliminated,
       comp_cluster_key, carry_unit, carry_items, augments, units, traits)
      values ${values.join(',')}
      on conflict (puuid, match_id) do nothing`;
    await db.query(sql, params);
  }
}

// Mirror a player's match-cache rows to Supabase so the Vercel-side
// /api/tft/player-stats endpoint can serve per-match detail (placement
// distribution, top units, averages) without us having to give Vercel
// direct access to the Hetzner Postgres. The Supabase schema doesn't
// have the comp/carry columns we use locally for the marketvalue
// aggregator — we strip those before pushing. Idempotent (PK on
// puuid+match_id), so this is safe to call after every refresh.
const SUPABASE_BATCH = 200;
export async function syncPlayerCacheToSupabase(rows, opts = {}) {
  const log = opts.log || (() => {});
  const supaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supaKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supaUrl || !supaKey) {
    log('  [supabase] missing env, skipping match-cache sync');
    return { pushed: 0, skipped: rows.length };
  }
  // Nur das laufende Set nach Supabase: aeltere Sets liest dort niemand mehr (Vercel fragt nur das
  // aktuelle Set ab), die Box raeumt sie woechentlich selbst ab (metastats-pg-prune.sh). Ohne Set-Angabe
  // bleibt alles wie bisher.
  const cur = loadCurrentSet();
  if (Number.isFinite(cur)) {
    const before = rows.length;
    rows = rows.filter(r => Number(r.set_number) >= cur);
    if (rows.length < before) log(`  [supabase] ${before - rows.length} Zeilen aelterer Sets nicht gespiegelt`);
  }
  if (rows.length === 0) return { pushed: 0, skipped: 0 };

  // Reshape for the Supabase schema: drop Hetzner-only columns, ensure
  // every required field is present with a fallback default.
  const supaRows = rows.map(r => ({
    puuid: r.puuid,
    match_id: r.match_id,
    region: r.region,
    set_number: r.set_number,
    queue_id: r.queue_id,
    game_datetime: r.game_datetime,
    placement: r.placement,
    level: r.level ?? 0,
    gold_left: r.gold_left ?? 0,
    players_eliminated: r.players_eliminated ?? 0,
    total_damage: r.total_damage ?? 0,
    last_round: r.last_round ?? 0,
    units: r.units || [],
    augments: r.augments || [],
    traits: r.traits || [],
  }));

  for (let i = 0; i < supaRows.length; i += SUPABASE_BATCH) {
    const batch = supaRows.slice(i, i + SUPABASE_BATCH);
    const res = await fetch(`${supaUrl}/rest/v1/tft_player_match_cache?on_conflict=puuid,match_id`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        apikey: supaKey,
        Authorization: `Bearer ${supaKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(batch),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Supabase match_cache upsert failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
  }
  log(`  [supabase] mirrored ${supaRows.length} match-cache rows`);
  return { pushed: supaRows.length, skipped: 0 };
}

// One-time backfill: push every already-cached match for a player from
// Hetzner Postgres up to Supabase. Used by the refresh API on first
// touch — the Hetzner Postgres has the player's full cache from the
// daily crawler but Supabase only has whatever was opportunistically
// written by older Vercel-side code paths.
export async function backfillPlayerCacheToSupabase(db, puuid, opts = {}) {
  const log = opts.log || (() => {});
  const r = await db.query(
    `select puuid, match_id, region, set_number, queue_id, game_datetime,
            placement, level, last_round, total_damage, gold_left,
            players_eliminated, units, augments, traits
       from tft_player_match_cache
       where puuid = $1`,
    [puuid],
  );
  if (r.rows.length === 0) {
    log('[backfill] no cached matches yet for player');
    return { pushed: 0 };
  }
  return syncPlayerCacheToSupabase(r.rows, { log });
}

// Read all cached matches for a player in a given set. Used by the season
// aggregator + marketvalue calc; returns the TftMatchSnapshot shape the
// agents already consume.
export async function listSeasonMatches(db, puuid, setNumber) {
  const r = await db.query(
    `select match_id, set_number, placement, augments, units, traits,
            comp_cluster_key, carry_unit, carry_items, game_datetime,
            last_round, gold_left, level, total_damage
       from tft_player_match_cache
       where puuid = $1 and queue_id = $2 and set_number = $3
       order by game_datetime desc`,
    [puuid, TFT_RANKED_QUEUE, setNumber],
  );
  return r.rows.map(row => ({
    matchId: row.match_id,
    placement: row.placement,
    setNumber: row.set_number,
    augments: row.augments || [],
    comp: row.comp_cluster_key ? {
      clusterKey: row.comp_cluster_key,
      primaryTrait: row.comp_cluster_key.split('@')[0],
      primaryTraitLevel: Number(row.comp_cluster_key.split('@')[1]?.split('_')[0] || 0),
      carryUnit: row.carry_unit,
      carryItems: row.carry_items || [],
    } : undefined,
    units: row.units || [],
    gameDatetime: Number(row.game_datetime),
    lastRound: row.last_round,
    // gold_left: null for matches cached before migration 0012 — agents skip null
    goldLeft: row.gold_left,
    level: row.level,
    totalDamage: row.total_damage,
  }));
}

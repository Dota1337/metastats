#!/usr/bin/env node
/**
 * HTTP API on the Hetzner crawler box for on-demand single-player refresh.
 *
 * Vercel calls POST /refresh-player with { puuid, region } and a bearer token.
 * We refresh the player's match cache, re-compute their season stats and
 * marketvalue snapshot, and push the snapshot+stats straight to Supabase so
 * the Vercel API picks it up immediately without waiting for the daily sync.
 *
 * Routes:
 *   GET  /healthz         — liveness probe
 *   POST /refresh-player  — { puuid, region } → snapshot result
 *   POST /explore         — Data-Explorer-Anfrage, durchgereicht an explorer-duckdb-server.mjs
 *   POST /player-matches  — { puuids, set_number, queue_id?, limit_per_puuid? } → match rows
 *                            Generic per-player cache read. The Hetzner box is the only
 *                            source-of-truth for the Set-17 match cache (Supabase only has
 *                            the marketvalue + season snapshots replicated, not the full
 *                            per-match jsonb). All onetricks/specialty/companion-lobby
 *                            endpoints route through here.
 *   POST /pros-by-comp    — { puuids, family_key | cluster_key, set_number?, min_games?, top_n?, since_ms? }
 *                            Reverse-lookup: welche Pro-Players spielen eine bestimmte Comp.
 *                            Cluster-Key Exact-Match ODER Family-Mode (<trait>__<carry>).
 *                            Voraussetzung: Cache muss mit unifizierter Klassifikations-Lib
 *                            re-klassifiziert sein (reference_tft_classification_bridge.md).
 *
 * Auth: Bearer token from $REFRESH_API_TOKEN (managed by /etc/metastats-crawler/env).
 * Rate limit: 60s per (puuid, region) — protects Riot quota from spam.
 */

import http from 'node:http';
import https from 'node:https';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { classifyComp } from './lib/tft-classify-comp.mjs';

const execFileAsync = promisify(execFile);

// Liest systemd-Status für alle metastats-*.service Units. Dynamische Discovery
// via `systemctl list-units` — keine hardgecodete Service-Liste, damit der
// Aggregator bei neuem Service auf der Box automatisch aufnimmt.
async function collectServiceStatus() {
  // list-units --all liefert auch inactive Services; ohne --all würde
  // ein gestoppter Service einfach fehlen statt mit `inactive` zu erscheinen.
  const { stdout } = await execFileAsync('systemctl', [
    'list-units', '--type=service', '--all', '--no-pager', '--no-legend',
    '--plain', 'metastats-*',
  ]);
  const names = stdout
    .split('\n')
    .map(line => line.trim().split(/\s+/)[0])
    .filter(n => n && n.endsWith('.service') && n.startsWith('metastats-'));
  if (names.length === 0) return [];
  // Bulk `show` ist ein einzelner Roundtrip statt 1 pro Service.
  const props = [
    'Id', 'ActiveState', 'SubState', 'Result',
    'ActiveEnterTimestamp', 'ActiveExitTimestamp',
    'InactiveEnterTimestamp', 'InactiveExitTimestamp',
    'ExecMainStartTimestamp', 'ExecMainExitTimestamp',
    'Type',
  ];
  const { stdout: showOut } = await execFileAsync('systemctl', [
    'show', '--property=' + props.join(','), ...names,
  ]);
  const services = [];
  let current = {};
  for (const line of showOut.split('\n')) {
    if (line === '') {
      if (current.Id) services.push(normalizeServiceRecord(current));
      current = {};
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    current[line.slice(0, eq)] = line.slice(eq + 1);
  }
  if (current.Id) services.push(normalizeServiceRecord(current));
  return services;
}

function normalizeServiceRecord(raw) {
  // systemd-Timestamp ist locale-formatted, ISO-Konversion ist zuverlässiger.
  const ts = v => v && v !== 'n/a' && v !== '' ? new Date(v).toISOString() : null;
  return {
    name: raw.Id,
    type: raw.Type || null,
    activeState: raw.ActiveState || null,
    subState: raw.SubState || null,
    result: raw.Result || null,
    activeEnterTs: ts(raw.ActiveEnterTimestamp),
    activeExitTs: ts(raw.ActiveExitTimestamp),
    inactiveEnterTs: ts(raw.InactiveEnterTimestamp),
    inactiveExitTs: ts(raw.InactiveExitTimestamp),
    execMainStartTs: ts(raw.ExecMainStartTimestamp),
    execMainExitTs: ts(raw.ExecMainExitTimestamp),
  };
}
import { createRiotClient } from './lib/riot-client.mjs';
import { refreshPlayerMatchCache, listSeasonMatches, backfillPlayerCacheToSupabase } from './lib/tft-match-cache-pg.mjs';
import {
  upsertSeasonStats,
  buildHotCompKeys,
  buildRecommendedItems,
} from './lib/tft-season-aggregator.mjs';
import { computeBaseValue } from './lib/tft-marketvalue.mjs';
import { fetchChallengerLadder, soloRankOf } from './lib/tft-league-entries.mjs';
import { extractRawMetrics, scoreSkill } from './lib/tft-skill-score.mjs';
// loadPopulation: gespeicherte Vergleichsgruppe der Region (null, wenn der
// Tageslauf sie noch nicht gebaut hat → neutraler Multiplikator). Lag hier als
// eigene Kopie; jetzt aus der Pipeline, die auch Treiber und Sammler nutzen.
import { loadPopulation, writeUnratedMarker } from './lib/tft-marketvalue-pipeline.mjs';

import { REGIONAL_ROUTING as REGIONAL, getAccountRouting } from './lib/regional-routing.mjs';
import { CURRENT_SET, loadCurrentSet, loadSetStartMs } from './lib/current-set.mjs';
import { playerLadderSet } from './lib/mv-ladder-set.mjs';
import { loadSetStatesIfAny, runningSet, writableSet } from './lib/tft-set-state.mjs';
import { queryRisingCandidates, playstyleOf, risingCacheUsable, RISING_DAYS, RISING_LIMIT } from './lib/tft-rising.mjs';
import { ACTIVE_REGIONS } from './lib/active-regions.mjs';
import { redactReport, verifySignature } from './lib/contracts-alert.mjs';
import { createPlayerScoring } from './lib/tft-player-scoring-endpoint.mjs';
import { BOX_TLS_CERTS, BOX_TLS_PORT } from '../app/lib/box-tls.mjs';

// ─ env loader (matches crawler) ────────────────────────────────────────────
// Nur die Schluessel, die dieser Dienst samt seiner 17 importierten Dateien
// liest (gemessen 24.10.2026). Er ist der einzige aus dem Internet erreichbare
// Dienst der Box; die gemeinsame Env-Datei traegt 17 Geheimnisse, darunter
// solche, die er nie braucht (Sicherheitsdurchsicht, geteilte-env-datei). Die
// Unit reicht ihm seit derselben Durchsicht eine gefilterte Datei und sperrt die
// gemeinsame — dieser Lader ist der zweite Riegel, z. B. beim Handstart.
// Kommt ein neuer process.env-Zugriff dazu: hier UND in KEYS des Hilfsskripts
// infra/hetzner/metastats-refresh-api-env.sh ergaenzen (refresh-api-env.test.mjs
// prueft beides gegen alle Zugriffe im Importbaum).
const ENV_KEYS = [
  'CONTRACTS_READ_TOKEN', 'CONTRACTS_STATUS_PATH', 'DATABASE_URL', 'EXPLORER_API_URL', 'LOBBY_CAPTURE', 'MV_TIMING',
  'NEXT_PUBLIC_SUPABASE_URL', 'REFRESH_API_PORT', 'REFRESH_API_TOKEN', 'RIOT_API_KEY_TFT',
  'SUPABASE_SERVICE_ROLE_KEY',
];
function loadEnv() {
  const candidates = ['/etc/metastats-crawler/env', resolve(process.cwd(), '.env.local')];
  for (const path of candidates) {
    let text;
    try {
      if (!existsSync(path)) continue;
      text = readFileSync(path, 'utf8');
    } catch {
      // EACCES: die Unit sperrt die gemeinsame Datei (InaccessiblePaths). Dann
      // kommt alles Noetige ueber EnvironmentFile= — weiter zum naechsten Kandidaten.
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('=') || line.startsWith('#')) continue;
      const i = line.indexOf('=');
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (ENV_KEYS.includes(k) && !process.env[k]) process.env[k] = v;
    }
    break;
  }
}
loadEnv();

const PORT = Number(process.env.REFRESH_API_PORT || 4000);
const AUTH_TOKEN = process.env.REFRESH_API_TOKEN;
const RIOT_KEY = process.env.RIOT_API_KEY_TFT;
const DB_URL = process.env.DATABASE_URL;
const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
// Optional — bewusst nicht in der Pflichtliste unten.
const CONTRACTS_READ_TOKEN = process.env.CONTRACTS_READ_TOKEN || '';
const CONTRACTS_STATUS_PATH = process.env.CONTRACTS_STATUS_PATH || '/var/lib/metastats/contracts-status.json';
if (!AUTH_TOKEN || !RIOT_KEY || !DB_URL || !SUPA_URL || !SUPA_KEY) {
  console.error('Missing env: REFRESH_API_TOKEN / RIOT_API_KEY_TFT / DATABASE_URL / SUPABASE_*');
  process.exit(1);
}

// statement_timeout bounds every query so a Supabase/PG stall can't pin all 5
// connections forever and exhaust the pool — this is an always-on service, so
// pool exhaustion = total unresponsiveness until restart. Audit H2, 2026-06-28.
const pool = new pg.Pool({ connectionString: DB_URL, max: 5, statement_timeout: 30_000 });
// Ruhende Verbindungen, die der Server kappt (z. B. DB-Neustart), reissen sonst den Prozess.
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));

// Single shared riot client — the rate-limiter is process-wide so a burst of
// refresh calls doesn't trip 429s. Capped at ~180/10s = 90% of Riot's
// match-detail 200/10s method limit (the external API limit). If a crawl
// overlaps this always-on server, riot-client's 429 Retry-After handling
// reconciles the shared bucket — no artificial sub-limit beyond Riot's own.
// Eigene, kleine Reserve im geteilten Key-Bucket (2026-08-02): 60 statt 180
// pro 10,5s. Dieser Dienst ist nutzerseitig und laeuft immer, die Batch-
// Prozesse laufen stundenlang — mit je 180 kamen beide zusammen auf das
// 1,8-Fache des Match-Detail-Limits. Ein einzelner Spieler-Refresh braucht
// ~30 Calls, mit 60/10,5s also ~5s Wartezeit im Limiter statt ~2s. Die Route
// hat 90s Timeout, das traegt. Budget-Herleitung siehe
// scripts/daily-marketvalue-snapshot.mjs.
const riot = createRiotClient({
  apiKey: RIOT_KEY,
  shortWindowRequests: 18,
  shortWindowMs: 1100,
  longWindowRequests: 60,
  longWindowMs: 10_500,
});

// ─ KG cache per region ─────────────────────────────────────────────────────
const kgCache = new Map();   // region → { hotCompKeys, recommendedItems, graph }
function loadGraph(region) {
  const path = resolve(process.cwd(), 'public', `tft-graph-${region}.json`);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return null; }
}
function getRegionCtx(region) {
  if (kgCache.has(region)) return kgCache.get(region);
  const graph = loadGraph(region);
  const ctx = {
    graph,
    hotCompKeys: buildHotCompKeys(graph),
    recommendedItems: buildRecommendedItems(graph),
  };
  kgCache.set(region, ctx);
  return ctx;
}
// loadCurrentSet lag hier als Zeile-fuer-Zeile-Kopie von
// scripts/lib/tft-marketvalue-pipeline.mjs — und 220 Zeilen weiter unten stand
// trotzdem `const SET_NUMBER = 17`. Beides ersetzt durch die geteilte Lib.

// ─ Supabase push of one snapshot + one season-stats row ────────────────────
async function pushToSupabase(snapshotRow, seasonRow) {
  const headers = {
    apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal',
  };
  await fetch(`${SUPA_URL}/rest/v1/tft_player_marketvalue_snapshots?on_conflict=puuid,region,snapshot_date`, {
    method: 'POST', headers, body: JSON.stringify([snapshotRow]), signal: AbortSignal.timeout(15_000),
  }).then(r => { if (!r.ok) throw new Error(`snapshot push ${r.status}`); });
  if (!seasonRow) return;
  await fetch(`${SUPA_URL}/rest/v1/tft_player_season_stats?on_conflict=puuid,region,set_number`, {
    method: 'POST', headers, body: JSON.stringify([seasonRow]), signal: AbortSignal.timeout(15_000),
  }).then(r => { if (!r.ok) throw new Error(`season push ${r.status}`); });
}

// ─ Fetch ranked + account for the puuid ────────────────────────────────────
async function fetchPlayerRanked(puuid, region) {
  const rankedUrl = `https://${region}.api.riotgames.com/tft/league/v1/by-puuid/${puuid}`;
  return soloRankOf(await riot.fetchJson(rankedUrl, { safe: true }));
}

// ─ Challenger-Plaetze je Region, 10 Min zwischengespeichert ────────────────
// Ein Abruf liefert die ganze Liga; bei mehreren Refreshes kurz hintereinander
// soll nicht jeder einzeln fragen. Laufende Abrufe werden geteilt.
const LADDER_TTL_MS = 10 * 60_000;
const ladderCache = new Map();   // region → { at, promise }
async function getChallengerLadder(region) {
  const hit = ladderCache.get(region);
  if (hit && Date.now() - hit.at < LADDER_TTL_MS) return hit.promise;
  const promise = fetchChallengerLadder(region, url => riot.fetchJson(url, { safe: true }));
  ladderCache.set(region, { at: Date.now(), promise });
  const ladder = await promise;
  // Fehlschlag nicht 10 Min lang festhalten.
  if (!ladder) ladderCache.delete(region);
  return ladder;
}

// ─ Main work: refresh one player end-to-end ────────────────────────────────
// Abgestiegen (unter Diamond II oder ohne Rang): "nicht bewertet"-Zeile
// schreiben, damit keine Liste mehr den alten Marktwert zeigt — dieselbe
// Markierung wie im Tageslauf. Nur fuer Spieler mit einer Vorzeile in der
// Region. Ein Fehler hier darf die Antwort des Knopfs nicht kippen.
async function markUnrated(puuid, region, setNumber, ranked, reason) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const written = await writeUnratedMarker(pool, {
      puuid,
      tier: ranked?.tier ?? null, rank: ranked?.rank ?? null, lp: ranked?.leaguePoints ?? 0,
    }, { region, setNumber, snapshotDate: today, reason });
    if (!written) return;
    const r = await pool.query(
      `select puuid, region, snapshot_date, set_number, game_name, tag_line, tier, rank, lp,
              ladder_rank, base_value, multiplier::float8, final_value, sample_size,
              damping::float8, agents, games_played, rated
         from tft_player_marketvalue_snapshots
        where puuid = $1 and region = $2 and snapshot_date = $3::date`,
      [puuid, region, today],
    );
    if (r.rows[0]) await pushToSupabase({ ...r.rows[0], snapshot_date: today }, null);
  } catch (err) {
    console.error(`[refresh] Markierung "nicht bewertet" ${region}/${puuid.slice(0, 8)}… fehlgeschlagen: ${err.message}`);
  }
}

async function refreshOnePlayer(puuid, region) {
  const fileSet = loadCurrentSet();
  if (fileSet == null) throw new Error('no current set');
  const regional = REGIONAL[region];
  if (!regional) throw new Error(`unknown region ${region}`);

  const ctx = getRegionCtx(region);

  // 0) Kennt Riot die Kennung? Sonst schrieben Schritt 1 und 3 fuer jede
  //    erfundene Kennung eine Zustands- und eine Saisonzeile (Sicherheits-
  //    durchsicht 24.10.2026). Das Konto braucht Schritt 4 ohnehin — kein
  //    zusaetzlicher Riot-Aufruf.
  const known = await riot.fetchJson(
    `https://${getAccountRouting(region)}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${encodeURIComponent(puuid)}`,
    { safe: true },
  );
  if (!known || known._status) {
    const unknown = known?._status === 400 || known?._status === 404;
    throw Object.assign(new Error(unknown ? 'unknown_player' : 'riot_unavailable'), { status: unknown ? 404 : 503 });
  }

  // 1) Cache refresh (Hetzner-PG, with Supabase mirror of new rows). Laeuft
  //    gerade der Cache-Abruf der Spieler-Bewertung, erst darauf warten — sonst
  //    holen beide dieselben Matches doppelt bei Riot.
  await cacheInflight.get(`${puuid}|${region}`)?.catch(() => {});
  // Fehlt die Set-Datei eines neuen Spiels (Set-Start, bevor der Deploy sie
  // bringt), wird es nicht gespeichert und hier kein Marktwert geschrieben:
  // ein Wert von heute schoebe den Startpunkt des Nachtlaufs (letzter
  // Bewertungstag − 1 h) ueber das ausgelassene Spiel, es kaeme nie nach.
  // Nur Spiele des Sets, das in dieser Region laeuft, und davon nur die seit der
  // letzten Durchsicht (User 20.12.2026). Vorher lud jeder Klick bis zu 1.000
  // Spiele aus allen Sets, einzeln nacheinander.
  const states = await loadSetStatesIfAny(pool);
  const stateSet = writableSet(states, region, fileSet);
  const start = loadSetStartMs(runningSet(states, region, fileSet)) ?? loadSetStartMs(fileSet);
  const cacheRes = await refreshPlayerMatchCache(pool, puuid, region, regional, riot, {
    force: true, onMissingBundle: 'skip', sinceChecked: true,
    startTimeSec: start === null ? undefined : Math.floor(start / 1000) - 3600,
  });
  if (cacheRes.bundleSkipped > 0) {
    console.log(`[refresh] ${region}: ${cacheRes.bundleSkipped} Spiele ohne Set-Datei → kein Marktwert geschrieben`);
    return { ok: true, rated: false, reason: 'set_file_missing', sampleSize: 0 };
  }
  const today = new Date().toISOString().slice(0, 10);
  const lastRow = await pool.query(
    `select set_number, games_played, snapshot_date::text as day from tft_player_marketvalue_snapshots
      where puuid = $1 and region = $2 and rated
      order by snapshot_date desc, created_at desc limit 1`,
    [puuid, region],
  );
  // Riot hat Spiele nicht geliefert: aus demselben Grund kein Wert von heute. Steht heute
  // schon einer, verschiebt ein weiterer nichts — sonst sperrte ein Spiel, das Riot nie
  // ausliefert, den Marktwert bis zum Set-Ende.
  if (!cacheRes.complete && lastRow.rows[0]?.day !== today) {
    console.log(`[refresh] ${region}: Riot hat nicht alle Spiele geliefert → kein Marktwert geschrieben`);
    throw Object.assign(new Error('riot_unavailable'), { status: 503 });
  }

  // 1b) Backfill Supabase with ANY cached matches not yet mirrored. The
  //     refresh above only mirrors *new* rows — for players who were
  //     crawled before the mirror was wired up this is the catch-up.
  //     Fire-and-forget; failure shouldn't block the marketvalue compute.
  backfillPlayerCacheToSupabase(pool, puuid).catch(() => {});

  // 1c) Rang vorab: er entscheidet, zu welchem Set dieser Wert gehoert. Am
  //     Set-Start laeuft die Rangliste noch im alten Set weiter (Spielzaehler
  //     waechst) — dann bleibt der Wert im alten Set (mv-ladder-set.mjs,
  //     Vorfall vn2 02.12.2026).
  const ranked = await fetchPlayerRanked(puuid, region);
  // Waehrend eines Verdachts auf Reset gehoert der Wert zu keinem Set sicher.
  if (stateSet.skip) {
    console.log(`[refresh] ${region}: ${stateSet.skip} → kein Marktwert geschrieben`);
    return { ok: true, rated: false, reason: 'set_change', sampleSize: 0 };
  }
  const setNumber = stateSet.known ? stateSet.set : playerLadderSet({
    currentSet: fileSet,
    lastSet: lastRow.rows[0]?.set_number ?? null,
    lastGames: lastRow.rows[0]?.games_played ?? null,
    games: ranked ? Number(ranked.wins ?? 0) + Number(ranked.losses ?? 0) : null,
  });

  // 2) Read set matches
  const matches = await listSeasonMatches(pool, puuid, setNumber);

  // 3) Aggregate season stats
  await upsertSeasonStats(pool, puuid, region, setNumber, {
    matches, hotCompKeys: ctx.hotCompKeys, recommendedItems: ctx.recommendedItems,
  });

  if (matches.length < 5) {
    return { ok: true, rated: false, reason: 'too_few_matches', sampleSize: matches.length };
  }

  // 4) Ranked (oben in 1c geholt) + account
  if (!ranked) {
    await markUnrated(puuid, region, setNumber, null, 'unranked');
    return { ok: true, rated: false, reason: 'unranked', sampleSize: matches.length };
  }
  const account = { gameName: known.gameName, tagLine: known.tagLine };

  // Tabellenplatz frisch aus der Challenger-Liste (10 Min je Region
  // zwischengespeichert). Bis 2026-09-27 wurde hier der letzte gespeicherte
  // Platz weitergereicht — der war seit August eingefroren. Faellt die Liste
  // aus, bleibt der letzte Platz des laufenden Sets stehen, damit ein
  // Challenger nicht auf die LP-Kurve stuerzt.
  let ladderRank = null;
  if (ranked.tier === 'CHALLENGER') {
    const ladder = await getChallengerLadder(region);
    if (ladder) {
      ladderRank = ladder.get(puuid) ?? null;
    } else {
      console.warn(`[refresh] WARNUNG ${region}: Challenger-Liste nicht geladen — letzter Platz bleibt`);
      const ladderRankRow = await pool.query(
        `select ladder_rank from tft_player_marketvalue_snapshots where puuid = $1 and region = $2 and set_number = $3 and ladder_rank is not null and rated and not agents @> '[{"signal":"estimated"}]' order by snapshot_date desc limit 1`,
        [puuid, region, setNumber],
      );
      ladderRank = ladderRankRow.rows[0]?.ladder_rank ?? null;
    }
  }

  // 5) Marketvalue compute — base × population-relative skill-score multiplier
  const base = computeBaseValue(
    { tier: ranked.tier, rank: ranked.rank, leaguePoints: ranked.leaguePoints, wins: ranked.wins, losses: ranked.losses },
    ranked.tier === 'CHALLENGER' && ladderRank ? ladderRank : undefined,
  );
  if (!base.rated) {
    await markUnrated(puuid, region, setNumber, ranked, base.notRatedReason);
    return { ok: true, rated: false, reason: base.notRatedReason, sampleSize: matches.length };
  }
  // Normalise against the persisted population. If the batch hasn't populated
  // this region yet, fall back to a neutral 1.0 multiplier (base-only) so the
  // player still gets a rank-based value rather than nothing.
  const popData = await loadPopulation(pool, region, setNumber);
  let multiplier = 1, sampleSize = matches.length, damping = 1, signals = [];
  if (popData) {
    const raw = extractRawMetrics(matches, { wins: ranked.wins, losses: ranked.losses }, popData.compMeta);
    const sk = scoreSkill(raw, popData.pop);
    multiplier = sk.multiplier; sampleSize = sk.sampleSize; damping = sk.damping; signals = sk.signals;
  }
  const baseValue = Math.round(base.baseValue);
  const finalValue = Math.round(base.baseValue * multiplier);

  // 6) Persist locally + remotely
  const snapshotRow = {
    puuid, region, snapshot_date: today, set_number: setNumber,
    game_name: account?.gameName ?? null, tag_line: account?.tagLine ?? null,
    tier: ranked.tier, rank: ranked.rank, lp: ranked.leaguePoints,
    ladder_rank: ladderRank,
    base_value: baseValue, multiplier,
    final_value: finalValue, sample_size: sampleSize,
    damping, agents: signals, rated: true,
  };
  const written = await pool.query(
    `insert into tft_player_marketvalue_snapshots (
       puuid, region, snapshot_date, set_number, game_name, tag_line, tier, rank, lp, ladder_rank,
       base_value, multiplier, final_value, sample_size, damping, agents, rated
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,true)
     on conflict (puuid, region, snapshot_date) do update set
       game_name = excluded.game_name, tag_line = excluded.tag_line,
       tier = excluded.tier, rank = excluded.rank, lp = excluded.lp,
       ladder_rank = excluded.ladder_rank,
       base_value = excluded.base_value, multiplier = excluded.multiplier,
       final_value = excluded.final_value, sample_size = excluded.sample_size,
       damping = excluded.damping, agents = excluded.agents,
       rated = excluded.rated
     -- Eine Tageszeile wechselt ihr Set nie: der letzte Stand des alten Sets bleibt.
     where tft_player_marketvalue_snapshots.set_number = excluded.set_number`,
    [
      snapshotRow.puuid, snapshotRow.region, snapshotRow.snapshot_date, snapshotRow.set_number,
      snapshotRow.game_name, snapshotRow.tag_line, snapshotRow.tier,
      snapshotRow.rank, snapshotRow.lp, snapshotRow.ladder_rank,
      snapshotRow.base_value, snapshotRow.multiplier, snapshotRow.final_value,
      snapshotRow.sample_size, snapshotRow.damping, JSON.stringify(snapshotRow.agents),
    ],
  );

  // Heute steht schon eine Zeile eines anderen Sets: nichts spiegeln.
  if (written.rowCount === 0) {
    return { ok: true, rated: false, reason: 'set_change', sampleSize };
  }

  // Reload the season row so we push the same shape to Supabase
  const seasonRowRes = await pool.query(
    `select puuid, region, set_number, sample_size,
            avg_placement::float8, top4_rate::float8, top1_rate::float8,
            bottom4_rate::float8, placement_stddev::float8, best_top4_streak,
            unique_comps, dominant_share::float8, meta_pick_share::float8,
            item_slam_score::float8, first_match_at, last_match_at, updated_at
       from tft_player_season_stats
      where puuid = $1 and region = $2 and set_number = $3`,
    [puuid, region, setNumber],
  );
  await pushToSupabase(snapshotRow, seasonRowRes.rows[0]);

  return {
    ok: true, rated: true,
    snapshotDate: today, finalValue,
    multiplier, sampleSize,
  };
}

// ─ Per-key in-flight + rate-limit map ──────────────────────────────────────
const recent = new Map();        // key → last completion timestamp
const inflight = new Map();      // key → Promise<result>  (dedupe concurrent calls)
const REFRESH_MIN_INTERVAL_MS = 60_000;

// Nur Match-Cache, fuer die Spieler-Bewertung (/player-scoring). Laeuft fuer
// den Spieler schon ein Komplett-Refresh (/refresh-player), wird der genutzt.
const cacheInflight = new Map();   // key → Promise
function refreshCacheShared(puuid, region, opts) {
  const key = `${puuid}|${region}`;
  if (inflight.has(key)) return inflight.get(key);
  if (cacheInflight.has(key)) return cacheInflight.get(key);
  // Besucher-Abruf: ohne Set-Datei nicht stundenlang warten, das Spiel
  // auslassen — der naechste Abruf holt es (refreshPlayerMatchCache).
  const p = refreshPlayerMatchCache(pool, puuid, region, REGIONAL[region], riot, { ...opts, sinceChecked: true, onMissingBundle: 'skip' })
    .finally(() => cacheInflight.delete(key));
  cacheInflight.set(key, p);
  return p;
}
const playerScoring = createPlayerScoring({
  pool,
  riot,
  regionalOf: (region) => REGIONAL[region],
  accountRoutingOf: getAccountRouting,
  refreshCache: refreshCacheShared,
});

// Prune stale throttle entries so `recent` doesn't grow unbounded on this
// long-lived server (an entry older than the interval can never throttle again).
setInterval(() => {
  const cutoff = Date.now() - REFRESH_MIN_INTERVAL_MS;
  for (const [k, ts] of recent) if (ts < cutoff) recent.delete(k);
}, 3_600_000).unref();

async function handleRefresh(body) {
  const { puuid, region } = body;
  if (!puuid || !region) throw Object.assign(new Error('puuid+region required'), { status: 400 });
  if (!REGIONAL[region]) throw Object.assign(new Error(`unknown region ${region}`), { status: 400 });

  const key = `${puuid}|${region}`;
  const now = Date.now();
  const last = recent.get(key);
  if (last && now - last < REFRESH_MIN_INTERVAL_MS) {
    const retryAfter = Math.ceil((REFRESH_MIN_INTERVAL_MS - (now - last)) / 1000);
    throw Object.assign(new Error(`rate_limited`), { status: 429, retryAfter });
  }
  if (inflight.has(key)) return inflight.get(key);

  const promise = (async () => {
    try {
      return await refreshOnePlayer(puuid, region);
    } finally {
      // Stamp the cooldown on BOTH success and failure — a failing Riot endpoint
      // must not be hammered with zero backoff on every retry (retry-storm that
      // burns Riot quota + DB connections). Audit M1, 2026-06-28.
      recent.set(key, Date.now());
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

// ─ HTTP server ─────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    // Bound slow-body clients so they can't pin a connection (and, with the
    // capped pool, contribute to exhaustion). Audit M2, 2026-06-28.
    //
    // req.setTimeout setzt den SOCKET-Idle-Timer, nicht nur ein Body-Read-Limit.
    // Blieb er stehen, lief er waehrend der DB-Query weiter (der Socket ist dann
    // idle) und zerstoerte die Verbindung mitten in der Antwort - undici meldet
    // das als 'fetch failed', die Route gibt daraufhin 502 aus. Gemessen am
    // 2026-08-24 auf der Box: http=000 bei exakt 10,0019 s / 0 Bytes, sobald
    // eine Query die 10 s ueberschritt. Betraf jeden POST-Endpunkt, weil
    // readBody genau eine Aufrufstelle hat. Deshalb den Timer wieder loesen,
    // sobald der Body vollstaendig gelesen ist.
    const onTimeout = () => req.destroy(new Error('request body timeout'));
    req.setTimeout(10_000, onTimeout);
    const clearBodyTimeout = () => {
      req.setTimeout(0);
      req.removeListener('timeout', onTimeout);
    };
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > 1_048_576) { clearBodyTimeout(); reject(new Error('body too large')); }
    });
    req.on('end', () => { clearBodyTimeout(); resolve(buf); });
    req.on('error', err => { clearBodyTimeout(); reject(err); });
  });
}

// ─ Data Explorer ─────────────────────────────────────────────────────────
// Der Explorer rechnet nicht mehr hier gegen Postgres, sondern im eigenen
// Dienst scripts/explorer-duckdb-server.mjs (nur 127.0.0.1). Dieser Pfad
// reicht die Anfrage nur durch: Token-Pruefung bleibt hier, Status und
// Antwort (auch 503 "busy"/"explorer_unavailable") kommen unveraendert zurueck.
const SET_NUMBER = CURRENT_SET;
const QUEUE_RANKED = 1100;
const EXPLORER_URL = process.env.EXPLORER_API_URL || 'http://127.0.0.1:4110/explore';
// Laenger als die laengste Dienst-Frist (30 s fuer „alle Patches + Filter",
// EXPLORER_LONG_TIMEOUT_MS) plus Mitwarten (+1 s); die Vercel-Route wartet 40 s.
const EXPLORER_TIMEOUT_MS = 35_000;

async function forwardExplore(rawBody, res) {
  let upstream;
  try {
    upstream = await fetch(EXPLORER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
      signal: AbortSignal.timeout(EXPLORER_TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = err?.name === 'TimeoutError';
    res.writeHead(timeout ? 504 : 503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: timeout ? 'timeout' : 'explorer_unavailable' }));
  }
  const headers = { 'Content-Type': 'application/json' };
  for (const h of ['x-explorer-built-at', 'retry-after']) {
    const v = upstream.headers.get(h);
    if (v) headers[h] = v;
  }
  res.writeHead(upstream.status, headers);
  res.end(await upstream.text().catch(() => JSON.stringify({ error: 'explorer_unavailable' })));
}

// ─ Marketvalue pool (Master+ players) ──────────────────────────────────────
// PostgREST caps the public RPC at 1000 rows, so Master tier never makes it
// out of get_tft_latest_marketvalues for big regions (Challenger + GM alone
// take all 1000 slots). This endpoint queries the snapshot table directly
// on Hetzner-PG (no PostgREST cap) and returns the full Master+ pool.
async function handleMarketvaluePool(body) {
  const region = typeof body?.region === 'string' ? body.region.toLowerCase() : null;
  if (!region) throw new Error('region_required');
  const tiers = Array.isArray(body?.tiers) && body.tiers.length > 0
    ? body.tiers.filter(t => typeof t === 'string').map(t => t.toUpperCase())
    : ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
  const limit = Math.max(50, Math.min(10000, Number(body?.limit) || 3000));

  const recencyDays = Math.max(1, Math.min(60, Number(body?.recency_days) || 14));
  // Erst die juengste Zeile je Spieler, DANN Rang und rated filtern. Andersrum
  // faende ein Abgestiegener (juengste Zeile: "nicht bewertet", Rang Platin)
  // seine alte Master-Zeile und stuende mit dem alten Wert im Pool.
  const sql = `
    select * from (
      select distinct on (puuid)
        puuid, game_name, tag_line, tier, rank, lp, ladder_rank, final_value, snapshot_date, rated
      from tft_player_marketvalue_snapshots
      where region = $1
        and snapshot_date >= current_date - $3::int
      order by puuid, snapshot_date desc, created_at desc
    ) latest
    where rated and tier = ANY($2::text[])
  `;
  const t0 = Date.now();
  const rows = (await pool.query(sql, [region, tiers, recencyDays])).rows;
  // Sort by final_value desc + cap to `limit`.
  rows.sort((a, b) => Number(b.final_value || 0) - Number(a.final_value || 0));
  const capped = rows.slice(0, limit);
  return {
    region, tiers, count: capped.length, queryMs: Date.now() - t0,
    players: capped.map(r => ({
      puuid: r.puuid,
      gameName: r.game_name,
      tagLine: r.tag_line,
      tier: r.tier,
      rank: r.rank,
      lp: r.lp,
      ladderRank: r.ladder_rank,
      finalValue: r.final_value,
      snapshotDate: r.snapshot_date,
    })),
  };
}

// ─ Per-player match-cache read ─────────────────────────────────────────────
// Generic read endpoint for the app's match-driven views (onetricks,
// specialty, companion lobby, positions/by-units). All of these used to read
// from Supabase directly, but the per-match jsonb cache only lives on
// Hetzner — Supabase only has the Set-15-era rows mirrored from way back.
// So everything routes through here now.
// Spaltenlisten fuer buildPerPuuidQuery. Getrennt, weil das Histogramm die
// grossen jsonb-Spalten nur im Live-Modus ueberhaupt braucht.
const PLAYER_MATCH_COLUMNS = `m.puuid, m.match_id, m.region, m.set_number, m.queue_id, m.game_datetime,
           m.placement, m.level, m.last_round, m.total_damage, m.gold_left,
           m.players_eliminated, m.comp_cluster_key, m.carry_unit,
           m.units, m.traits, m.augments, m.carry_items`;
const HISTOGRAM_LIVE_COLUMNS = `m.puuid, m.placement, m.level, m.units, m.traits, m.augments`;
const HISTOGRAM_COLUMN_COLUMNS = `m.puuid, m.placement, m.comp_cluster_key`;

// Gemeinsamer Query-Bau fuer alle Per-Puuid-Reads. Bewusst EINE Stelle:
// /player-matches und /player-comp-histogram muessen zeilengleich lesen,
// sonst driften Fenster und Reihenfolge auseinander -- und genau die
// Reihenfolge traegt den Tie-Break der Onetricks-Liste (siehe unten).
function buildPerPuuidQuery({ puuids, setNumber, queueId, limitPerPuuid, totalLimit, columns }) {
  const params = [puuids, setNumber];
  let p = 3;
  const innerFilters = [`c.puuid = req.puuid`, 'c.set_number = $2'];
  if (queueId != null) {
    innerFilters.push(`c.queue_id = $${p}`);
    params.push(queueId);
    p++;
  }
  params.push(limitPerPuuid);
  const lpuuidPlaceholder = `$${p}`;
  const sql = `
    SELECT ${columns}
    FROM unnest($1::text[]) WITH ORDINALITY AS req(puuid, ord)
    JOIN LATERAL (
      SELECT *
      FROM tft_player_match_cache c
      WHERE ${innerFilters.join(' AND ')}
      ORDER BY c.game_datetime DESC
      LIMIT ${lpuuidPlaceholder}
    ) m ON true
    ORDER BY req.ord, m.game_datetime DESC
    LIMIT ${totalLimit}
  `;
  return { sql, params };
}

// -- Comp-Histogramm pro Spieler ------------------------------------------
// Fuer /api/tft/onetricks. Die Route zog bisher die kompletten Match-Rows
// (gemessen 2026-08-24: 96,3 MB fuer 1000 Spieler x 50 Matches) nur um daraus
// je Spieler eine Comp-Zaehlung zu bauen. Das Zaehlen passiert jetzt hier;
// ueber die Leitung geht nur noch das Histogramm.
//
// Zwei Dinge muessen exakt so bleiben wie in der Route:
//   1. Nenner: nur klassifizierte Spiele. Unklassifizierbare Matches fallen
//      aus Zaehler UND Nenner -- sonst verschiebt sich jede Quote.
//   2. Reihenfolge: `clusters` steht in der Reihenfolge des ERSTEN Auftretens
//      je Spieler, die Zeilen kommen als `req.ord, game_datetime DESC`. Die
//      Route sortiert stabil nach games -- bei Gleichstand gewinnt damit die
//      zuletzt gespielte Comp. Ein GROUP BY wuerde genau das verlieren.
//
// `source` steuert die Herkunft des Cluster-Keys:
//   'live'   (Default) -- klassifiziert die Cache-Rows zur Laufzeit, identisch
//                         zu dem, was die Route vorher selbst tat.
//   'column' -- nimmt die gespeicherte Spalte comp_cluster_key. Billiger, aber
//               sie weicht in 7,37 % der Zeilen ab (gemessen 2026-08-24 ueber
//               5 Regionen / 50.000 Matches), weil beim Schreiben `rarity`
//               vorlag und in der Cache-Zeile fehlt. Erst nach dem Wurzelfix
//               umschalten.
async function handlePlayerCompHistogram(body) {
  const puuids = Array.isArray(body?.puuids)
    ? body.puuids.filter(p => typeof p === 'string' && p.length > 0).slice(0, 3000)
    : [];
  if (puuids.length === 0) return { players: [], rows: 0, unclassified: 0 };

  const setNumber = Number.isFinite(Number(body?.set_number)) ? Number(body.set_number) : SET_NUMBER;
  const queueId = body?.queue_id == null ? null : Number(body.queue_id);
  const limitPerPuuid = Math.max(1, Math.min(500, Number(body?.limit_per_puuid) || 50));
  const totalLimit = Math.max(1, Math.min(200000, Number(body?.limit) || puuids.length * limitPerPuuid));
  const source = body?.source === 'column' ? 'column' : 'live';

  const { sql, params } = buildPerPuuidQuery({
    puuids, setNumber, queueId, limitPerPuuid, totalLimit,
    columns: source === 'column' ? HISTOGRAM_COLUMN_COLUMNS : HISTOGRAM_LIVE_COLUMNS,
  });

  const t0 = Date.now();
  const rows = (await pool.query(sql, params)).rows;
  const queryMs = Date.now() - t0;

  const t1 = Date.now();
  const perPuuid = new Map();
  let unclassified = 0;
  for (const r of rows) {
    let key = null;
    if (source === 'column') {
      key = r.comp_cluster_key || null;
    } else {
      const cls = classifyComp(
        { traits: r.traits, units: r.units, augments: r.augments, level: r.level },
        { withAugmentSuffix: false, currentSet: setNumber },
      );
      key = cls ? cls.clusterKey : null;
    }
    if (!key) { unclassified++; continue; }
    let m = perPuuid.get(r.puuid);
    if (!m) { m = new Map(); perPuuid.set(r.puuid, m); }
    const e = m.get(key) || { games: 0, sumPlacement: 0 };
    e.games++;
    // `|| 9` wie in der Route: eine fehlende Platzierung wird als schlechtest-
    // moegliche gewertet, nicht als 0.
    e.sumPlacement += (r.placement || 9);
    m.set(key, e);
  }
  const classifyMs = Date.now() - t1;

  const players = [];
  for (const [puuid, m] of perPuuid) {
    const clusters = [];
    for (const [key, e] of m) clusters.push({ key, games: e.games, sumPlacement: e.sumPlacement });
    players.push({ puuid, clusters });
  }

  return { players, rows: rows.length, unclassified, source, queryMs, classifyMs };
}

// Aufsteiger (/tft/rising), 1:1 nach MetaTFTs /rising. Die Spielerliste kommt
// aus tft_ladder_daily (scripts/lib/tft-rising.mjs), die Partien des
// Zeitraums aus dem Match-Cache — der Sammler holt sie fuer genau diese
// Kandidaten nach. Comp = Familie <trait>__<carry>, wie auf der Comps-Seite.
const FAMILY_RE = /^(.+)@\d+_([^*~#]+)/;
async function handleRising(body) {
  const days = Number(body?.days);
  if (!RISING_DAYS.includes(days)) {
    const e = new Error('invalid_days'); e.status = 400; throw e;
  }
  const regionRaw = body?.region == null ? 'all' : String(body.region);
  if (regionRaw !== 'all' && !ACTIVE_REGIONS.includes(regionRaw)) {
    const e = new Error('invalid_region'); e.status = 400; throw e;
  }
  const region = regionRaw === 'all' ? null : regionRaw;
  const warm = body?.warm === true;
  if (warm && region !== null) {
    const e = new Error('warm_only_all'); e.status = 400; throw e;
  }
  if (warm) return await warmRising(days);

  // „Alle Regionen" kostet live 18-26 s (5,8 Mio Ranglisten-Zeilen), die
  // Vercel-Route wartet 15 s. Der Sammler legt die Liste deshalb am Laufende
  // ab (tft_rising_cache, 0106). Fehlt sie oder ist sie zu alt: live wie bisher.
  if (region === null) {
    try {
      const { rows } = await pool.query(
        'select set_number, payload, built_at from tft_rising_cache where days = $1', [days]);
      if (risingCacheUsable(rows[0], { setNumber: SET_NUMBER })) return rows[0].payload;
    } catch (err) {
      console.error(`[rising] Vorrat nicht lesbar: ${err.message}`);
    }
  }
  return computeRising(pool, days, region, regionRaw);
}

// Rechnet „alle Regionen" neu und legt das Ergebnis ab. Nur der Ranglisten-
// Sammler ruft das, nach dem Schreiben — so liegt nie ein Teilstand im Vorrat.
// Eigene Verbindung mit 120 s statt der Pool-Frist von 30 s: direkt nach dem
// Sammeln ist der Plattencache kalt.
async function warmRising(days) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local statement_timeout = '120s'`);
    const result = await computeRising(client, days, null, 'all');
    if (!result.hasData) {
      await client.query('rollback');
      return { warmed: false, days, players: 0, endDay: null };
    }
    await client.query(
      `insert into tft_rising_cache (days, set_number, payload, built_at)
       values ($1, $2, $3::jsonb, now())
       on conflict (days) do update
         set set_number = excluded.set_number, payload = excluded.payload, built_at = excluded.built_at`,
      [days, SET_NUMBER, JSON.stringify(result)],
    );
    await client.query('commit');
    return { warmed: true, days, players: result.players.length, endDay: result.endDay };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function computeRising(db, days, region, regionRaw) {
  const cands = await queryRisingCandidates(db, { setNumber: SET_NUMBER, days, region, limit: RISING_LIMIT });
  if (cands.length === 0) return { hasData: false, days, region: regionRaw, endDay: null, players: [] };

  const { rows } = await db.query(
    `select m.puuid, m.region, m.placement, m.level, m.units, m.traits, m.augments, m.game_datetime
       from unnest($1::text[], $2::text[], $3::bigint[], $4::bigint[]) as c(puuid, region, s, e)
       join tft_player_match_cache m
         on m.puuid = c.puuid and m.set_number = $5 and m.queue_id = 1100
        and m.game_datetime > c.s and m.game_datetime <= c.e`,
    [
      cands.map(c => c.puuid),
      cands.map(c => c.region),
      cands.map(c => String(c.startAt.getTime())),
      cands.map(c => String(c.endAt.getTime())),
      SET_NUMBER,
    ],
  );
  const byKey = new Map();
  for (const r of rows) {
    const k = `${r.puuid}|${r.region}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }

  const players = cands.map(c => {
    const ms = (byKey.get(`${c.puuid}|${c.region}`) || []).sort((a, b) => Number(b.game_datetime) - Number(a.game_datetime));
    const placements = [0, 0, 0, 0, 0, 0, 0, 0];
    let sum = 0, n = 0;
    const fam = new Map();
    let classified = 0;
    for (const m of ms) {
      const pl = Number(m.placement);
      if (pl >= 1 && pl <= 8) { placements[pl - 1]++; sum += pl; n++; }
      const cls = classifyComp(
        { traits: m.traits, units: m.units, augments: m.augments, level: m.level },
        { withAugmentSuffix: false, currentSet: SET_NUMBER },
      );
      const mm = cls?.clusterKey ? FAMILY_RE.exec(cls.clusterKey) : null;
      if (!mm) continue;
      classified++;
      const key = `${mm[1]}__${mm[2]}`;
      const f = fam.get(key) || { count: 0, latest: null, stars: 0, starN: 0 };
      f.count++;
      if (!f.latest) f.latest = m;   // ms ist absteigend sortiert
      // Sterne des Carrys ueber ALLE Partien der Familie, nicht nur die juengste.
      if (Number.isFinite(Number(cls.carryStar))) { f.stars += Number(cls.carryStar); f.starN++; }
      fam.set(key, f);
    }
    let top = null;
    for (const [key, f] of fam) {
      if (!top || f.count > top.f.count
        || (f.count === top.f.count && Number(f.latest.game_datetime) > Number(top.f.latest.game_datetime))) {
        top = { key, f };
      }
    }
    let topComp = null;
    if (top) {
      const units = (Array.isArray(top.f.latest.units) ? top.f.latest.units : []).map(u => ({
        characterId: u.characterId ?? u.character_id ?? '',
        star: Number(u.tier ?? u.star ?? 1),
        items: Array.isArray(u.itemNames) ? u.itemNames : Array.isArray(u.items) ? u.items : [],
      })).filter(u => u.characterId);
      const traits = (Array.isArray(top.f.latest.traits) ? top.f.latest.traits : [])
        .map(t => ({ name: t.name, numUnits: Number(t.num_units ?? t.numUnits ?? 0), style: Number(t.style ?? 0) }))
        .filter(t => t.name && t.style > 0)
        .sort((a, b) => (b.style - a.style) || (b.numUnits - a.numUnits));
      topComp = { key: top.key, count: top.f.count, avgStars: top.f.starN ? top.f.stars / top.f.starN : null, units, traits };
    }
    const share = classified ? top.f.count / classified : null;
    return {
      puuid: c.puuid,
      region: c.region,
      before: c.before,
      after: c.after,
      lpChange: c.lpChange,
      games: c.games,
      avgPlacement: n ? sum / n : null,
      placements: n ? placements : [],
      compsPlayed: fam.size,
      topComp,
      topCompRate: share,
      playstyle: playstyleOf(share),
    };
  });

  const endDay = cands.reduce((m, c) => {
    const d = c.endDay instanceof Date ? c.endDay.toISOString().slice(0, 10) : String(c.endDay);
    return !m || d > m ? d : m;
  }, null);
  return { hasData: true, days, region: regionRaw, endDay, players };
}

async function handlePlayerMatches(body) {
  const puuids = Array.isArray(body?.puuids)
    ? body.puuids.filter(p => typeof p === 'string' && p.length > 0).slice(0, 3000)
    : [];
  if (puuids.length === 0) {
    return { matches: [] };
  }
  const setNumber = Number.isFinite(Number(body?.set_number)) ? Number(body.set_number) : SET_NUMBER;
  const queueId = body?.queue_id == null ? null : Number(body.queue_id);
  const limitPerPuuid = Math.max(1, Math.min(500, Number(body?.limit_per_puuid) || 50));
  const totalLimit = Math.max(1, Math.min(200000, Number(body?.limit) || puuids.length * limitPerPuuid));

  // LATERAL JOIN to get up to limit_per_puuid most-recent matches PER puuid.
  // The previous ROW_NUMBER+OUTER-LIMIT combo had a planner pathology with
  // large puuid lists where the outer LIMIT clipped at ~20% of expected.
  // LATERAL is the canonical per-group-LIMIT pattern and uses the
  // (puuid, set_number, queue_id, game_datetime) btree directly.
  const { sql, params } = buildPerPuuidQuery({
    puuids, setNumber, queueId, limitPerPuuid, totalLimit,
    columns: PLAYER_MATCH_COLUMNS,
  });

  const t0 = Date.now();
  const rows = (await pool.query(sql, params)).rows;
  return {
    matches: rows.map(r => ({
      puuid: r.puuid,
      matchId: r.match_id,
      region: r.region,
      setNumber: r.set_number,
      queueId: r.queue_id,
      gameDatetime: Number(r.game_datetime),
      placement: r.placement,
      level: r.level,
      lastRound: r.last_round,
      totalDamage: r.total_damage,
      goldLeft: r.gold_left,
      playersEliminated: r.players_eliminated,
      compClusterKey: r.comp_cluster_key,
      carryUnit: r.carry_unit,
      units: r.units,
      traits: r.traits,
      augments: r.augments,
      carryItems: r.carry_items,
    })),
    queryMs: Date.now() - t0,
    count: rows.length,
  };
}

// ─ Pros-by-Comp: welche Pros spielen eine bestimmte Comp? ──────────────────
// Cross-Lookup von Aggregator-Listing-Comp (cluster_key oder Family-Key) zu
// den Pro-Players die diese Comp am haeufigsten gespielt haben. Aggregat
// pro Pro: games, sumPlacement, top4, top1.
//
// Klassifikations-Bridge-Voraussetzung: tft_player_match_cache muss mit der
// unifizierten Lib (scripts/lib/tft-classify-comp.mjs) re-klassifiziert sein —
// sonst matchen die cluster_keys nicht. Siehe reference_tft_classification_bridge.md.
//
// Family-Mode (recommended): family_key = `<trait>__<carry>` — matched alle
// Cluster mit gleichem Trait+Carry, unabhaengig von Level/Star/Augment. JS-
// post-filter ueber substring-Parse von comp_cluster_key.
async function handleProsByComp(body) {
  const puuids = Array.isArray(body?.puuids)
    ? body.puuids.filter(p => typeof p === 'string' && p.length > 0).slice(0, 500)
    : [];
  if (puuids.length === 0) return { pros: [], totalGames: 0 };

  const setNumber = Number.isFinite(Number(body?.set_number)) ? Number(body.set_number) : SET_NUMBER;
  const familyKey = typeof body?.family_key === 'string' ? body.family_key : null;
  const clusterKey = typeof body?.cluster_key === 'string' ? body.cluster_key : null;
  const minGames = Math.max(1, Math.min(20, Number(body?.min_games) || 2));
  const topN = Math.max(1, Math.min(50, Number(body?.top_n) || 10));
  // Optional Time-Window (epoch ms, exclusive lower bound)
  const sinceMs = Number.isFinite(Number(body?.since_ms)) ? Number(body.since_ms) : null;

  if (!familyKey && !clusterKey) {
    const e = new Error('family_key or cluster_key required');
    e.status = 400;
    throw e;
  }

  // Pro-Cohort wurde 2026-06-21 via scripts/reclassify-match-cache.mjs mit der
  // unifizierten Klassifikations-Lib re-klassifiziert (~41k rows, ~81% delta).
  // Cache haelt jetzt korrekte cluster_keys, kein Live-Re-Classify mehr noetig.
  //
  // Cluster-Mode: exact match auf comp_cluster_key (Index-Hit).
  // Family-Mode: load (puuid, placement, comp_cluster_key) der Cohort + parse
  // family aus cluster_key in JS. Drei Spalten statt vier JSONB → ~10x
  // schneller als der Live-Re-Classify-Vorgaenger.
  const t0 = Date.now();
  let sql, params;
  if (clusterKey && !familyKey) {
    sql = `
      SELECT puuid, placement
        FROM tft_player_match_cache
       WHERE set_number = $1
         AND queue_id = $2
         AND puuid = ANY($3::text[])
         AND comp_cluster_key = $4
         ${sinceMs ? 'AND game_datetime > $5' : ''}
    `;
    params = [setNumber, QUEUE_RANKED, puuids, clusterKey];
    if (sinceMs) params.push(sinceMs);
  } else {
    sql = `
      SELECT puuid, placement, comp_cluster_key
        FROM tft_player_match_cache
       WHERE set_number = $1
         AND queue_id = $2
         AND puuid = ANY($3::text[])
         AND comp_cluster_key IS NOT NULL
         ${sinceMs ? 'AND game_datetime > $4' : ''}
    `;
    params = [setNumber, QUEUE_RANKED, puuids];
    if (sinceMs) params.push(sinceMs);
  }
  const r = await pool.query(sql, params);
  const queryMs = Date.now() - t0;

  // Family-Key parsen: `<trait>@<level>_<carry>[*~#suffix]` → `<trait>__<carry>`.
  const parseFamily = (key) => {
    const m = /^(.+)@\d+_([^*~#]+)/.exec(key || '');
    return m ? `${m[1]}__${m[2]}` : null;
  };

  const acc = new Map();
  let matchedCount = 0;
  for (const row of r.rows) {
    if (familyKey) {
      if (parseFamily(row.comp_cluster_key) !== familyKey) continue;
    }
    // Cluster-Mode wurde im SQL gefiltert, kein zusaetzlicher Check noetig.
    matchedCount++;
    const e = acc.get(row.puuid) || { games: 0, sumPlacement: 0, top4: 0, top1: 0 };
    const p = row.placement || 9;
    e.games++;
    e.sumPlacement += p;
    if (p <= 4) e.top4++;
    if (p === 1) e.top1++;
    acc.set(row.puuid, e);
  }

  const pros = [...acc.entries()]
    .map(([puuid, e]) => ({
      puuid,
      games: e.games,
      avgPlacement: e.games > 0 ? e.sumPlacement / e.games : null,
      top4Rate: e.games > 0 ? e.top4 / e.games : null,
      top1Rate: e.games > 0 ? e.top1 / e.games : null,
    }))
    .filter(p => p.games >= minGames)
    .sort((a, b) => b.games - a.games)
    .slice(0, topN);

  return { pros, totalGames: matchedCount, queryMs };
}

async function handleRequest(req, res) {
  // Liveness + optional service-detail für das Internal-Ops-Dashboard.
  // ?detail=services listet alle metastats-*.service Units mit ActiveState,
  // SubState, Result, ActiveEnterTimestamp und InactiveEnterTimestamp.
  // Dynamische Discovery via `systemctl list-units` — keine hardgecodete Liste.
  if (req.method === 'GET' && req.url?.startsWith('/healthz')) {
    const wantDetail = req.url.includes('detail=services');
    const base = { ok: true, ts: Date.now() };
    if (!wantDetail) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(base));
    }
    // Die Dienstliste nur mit Schluessel: ohne ihn sah jeder, welche Dienste
    // wann liefen und welche gescheitert sind (Sicherheitsdurchsicht 24.10.2026,
    // statusseite-ohne-zugang). Der einfache Lebenszeichen-Abruf bleibt offen —
    // rotate-refresh-token und refresh-supabase-key pruefen damit den Neustart.
    if (req.headers.authorization !== `Bearer ${AUTH_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    try {
      const services = await collectServiceStatus();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ...base, services }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ...base, ok: false, error: String(err?.message || err) }));
    }
  }

  // Gekuerzter Vertragsstatus fuer die GitHub-Action contracts-alert. Eigenes
  // Geheimnis (nicht REFRESH_API_TOKEN), per HMAC ueber einen Zeitstempel —
  // entstanden, als es zur Box noch kein HTTPS gab (seit 24.10.2026 per https
  // auf BOX_TLS_PORT mit Pinning). Fehlt das Geheimnis, antwortet nur diese Route
  // 503; der Dienst selbst laeuft weiter.
  if (req.method === 'GET' && req.url === '/contracts-status') {
    const noStore = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    if (!CONTRACTS_READ_TOKEN) {
      res.writeHead(503, noStore);
      return res.end(JSON.stringify({ error: 'not_configured' }));
    }
    if (!verifySignature(CONTRACTS_READ_TOKEN, req.headers['x-ms-ts'], req.headers['x-ms-sig'])) {
      res.writeHead(401, noStore);
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    try {
      const report = JSON.parse(readFileSync(CONTRACTS_STATUS_PATH, 'utf8'));
      const registry = JSON.parse(readFileSync(resolve('infra/contracts.json'), 'utf8'));
      const typeById = new Map((registry.contracts || registry).map((c) => [c.id, c.type ?? '']));
      res.writeHead(200, noStore);
      return res.end(JSON.stringify(redactReport(report, typeById, { secret: CONTRACTS_READ_TOKEN })));
    } catch {
      res.writeHead(503, noStore);
      return res.end(JSON.stringify({ error: 'status_unavailable' }));
    }
  }

  const isRefresh = req.method === 'POST' && req.url === '/refresh-player';
  const isExplore = req.method === 'POST' && req.url === '/explore';
  const isPlayerMatches = req.method === 'POST' && req.url === '/player-matches';
  const isMvPool = req.method === 'POST' && req.url === '/marketvalue-pool';
  const isProsByComp = req.method === 'POST' && req.url === '/pros-by-comp';
  const isCompHistogram = req.method === 'POST' && req.url === '/player-comp-histogram';
  const isRising = req.method === 'POST' && req.url === '/rising';
  const isScoring = req.method === 'POST' && req.url === '/player-scoring';
  if (!isRefresh && !isExplore && !isPlayerMatches && !isMvPool && !isProsByComp && !isCompHistogram && !isRising && !isScoring) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'not_found' }));
  }

  // Auth
  if (req.headers.authorization !== `Bearer ${AUTH_TOKEN}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'unauthorized' }));
  }

  let body;
  try {
    const raw = await readBody(req);
    if (isExplore) return await forwardExplore(raw, res);
    body = JSON.parse(raw);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'invalid_json' }));
  }

  try {
    const result = isPlayerMatches ? await handlePlayerMatches(body)
                  : isMvPool ? await handleMarketvaluePool(body)
                  : isProsByComp ? await handleProsByComp(body)
                  : isCompHistogram ? await handlePlayerCompHistogram(body)
                  : isRising ? await handleRising(body)
                  : isScoring ? await playerScoring.handle(body)
                  : await handleRefresh(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    const status = err.status || 500;
    const payload = { error: err.message || 'internal' };
    if (err.retryAfter) {
      payload.retryAfter = err.retryAfter;
      res.setHeader('Retry-After', String(err.retryAfter));
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }
}

const server = http.createServer(handleRequest);

// Verschluesselter Zugang (Sicherheitsdurchsicht 24.10.2026, klartext-token):
// derselbe Dienst zusaetzlich per https auf BOX_TLS_PORT. Das Zertifikat kommt
// aus app/lib/box-tls.mjs (dem vertrauen alle Aufrufer), der Schluessel per
// ImportCredential aus /etc/credstore. Passt keiner der beiden zusammen oder
// fehlt der Schluessel, laeuft der Dienst laut gemeldet nur per http weiter —
// ein TLS-Fehler darf den bestehenden Zugang nie mitreissen.
function loadTlsPair() {
  const dir = process.env.CREDENTIALS_DIRECTORY;
  const file = dir ? join(dir, 'metastats-refresh-api-tls.key') : null;
  if (!file || !existsSync(file)) {
    console.error('[tls] AUS: kein Schluessel (ImportCredential metastats-refresh-api-tls.key) — nur http');
    return null;
  }
  try {
    const key = readFileSync(file, 'utf8');
    const pk = createPrivateKey(key);
    const cert = BOX_TLS_CERTS.find((pem) => new X509Certificate(pem).checkPrivateKey(pk));
    if (!cert) {
      console.error('[tls] AUS: Schluessel passt zu keinem Zertifikat in app/lib/box-tls.mjs — nur http');
      return null;
    }
    return { key, cert, validTo: new X509Certificate(cert).validTo };
  } catch (err) {
    console.error(`[tls] AUS: Schluessel unlesbar (${err.message}) — nur http`);
    return null;
  }
}
const tlsPair = loadTlsPair();
const tlsServer = tlsPair ? https.createServer({ key: tlsPair.key, cert: tlsPair.cert }, handleRequest) : null;
if (tlsServer) {
  // Laenger als der Ruhe-Abbau im Verbindungs-Pool der Aufrufer (4 s,
  // box-tls.mjs), damit nie der Dienst eine Verbindung schliesst, die der
  // Aufrufer gerade wiederverwenden will.
  tlsServer.keepAliveTimeout = 10_000;
  tlsServer.on('error', (err) => console.error(`[tls] Listener-Fehler auf :${BOX_TLS_PORT}: ${err.message} — http laeuft weiter`));
}

// Die Klassifikation liest public/tft-assets-<set>.json relativ zum cwd und
// schluckt einen Lesefehler still (leere costMap, danach greift der Regex-
// Fail-Safe). Auf der Box faellt das sonst erst als stille Fehlklassifikation
// auf -- deshalb hier einmal beim Start laut pruefen.
function checkClassificationBundle() {
  const bundlePath = resolve(process.cwd(), `public/tft-assets-${SET_NUMBER}.json`);
  if (!existsSync(bundlePath)) {
    console.error(`[classify] WARNUNG: ${bundlePath} fehlt -- /player-comp-histogram klassifiziert ohne Kosten-Map (Fail-Safe-Modus).`);
    return;
  }
  // Probe-Einheit aus dem Bundle ziehen statt hartkodieren: mit festen
  // TFT17_-IDs lief dieser Selbsttest auch im Set 18 gruen (der Regex-Fail-
  // Safe liefert dann trotzdem einen Key) und bewies damit nichts mehr.
  let bundle;
  try { bundle = JSON.parse(readFileSync(bundlePath, 'utf8')); }
  catch (e) { console.error(`[classify] WARNUNG: ${bundlePath} nicht lesbar (${e.message}).`); return; }
  const champs = Object.entries(bundle.champions || {});
  // UniqueTrait-Traits ausklammern: eine Ein-Helden-Comp darauf klassifiziert
  // zu null und der Selbsttest wuerde faelschlich Alarm schlagen.
  const traitKeys = Object.keys(bundle.traits || {}).filter((k) => !/UniqueTrait/i.test(k));
  const traitKeyFor = (label) => traitKeys.find((k) => ((bundle.traits[k] || {}).name || k) === label);
  let unitId = null, traitName = null;
  for (const [id, c] of champs) {
    if ((c.cost || 0) < 4) continue;
    const hit = (c.traits || []).map(traitKeyFor).find(Boolean);
    if (hit) { unitId = id; traitName = hit; break; }
  }
  if (!unitId) {
    console.error('[classify] WARNUNG: kein 4/5-Kosten-Champion mit Normal-Trait im Bundle -- Klassifikation laeuft blind.');
    return;
  }
  const probe = classifyComp({
    traits: [{ name: traitName, tier_current: 2, style: 2, num_units: 4 }],
    units: [{ characterId: unitId, tier: 2, items: ['TFT_Item_InfinityEdge', 'TFT_Item_LastWhisper', 'TFT_Item_GiantSlayer'] }],
    level: 8,
  }, { withAugmentSuffix: false, currentSet: SET_NUMBER });
  if (!probe || !String(probe.clusterKey).includes(unitId)) {
    console.error(`[classify] WARNUNG: Probe ${unitId} nicht im Cluster-Key (${probe ? probe.clusterKey : 'null'}) -- Bundle passt nicht zu Set ${SET_NUMBER}.`);
    return;
  }
  console.log(`[classify] Bundle Set ${SET_NUMBER} geladen, Probe-Key: ${probe.clusterKey}`);
}
checkClassificationBundle();

// http nur noch fuer die Box selbst (Sicherheitsdurchsicht 24.10.2026,
// netzbindung): von aussen kommt alles per https auf BOX_TLS_PORT. Bis dahin
// lief das Token hier im Klartext durchs Netz.
server.listen(PORT, '127.0.0.1', () => console.log(`refresh-api listening on 127.0.0.1:${PORT}`));
tlsServer?.listen(BOX_TLS_PORT, () => console.log(`refresh-api listening (tls) on :${BOX_TLS_PORT}, Zertifikat bis ${tlsPair.validTo}`));

// Graceful shutdown so systemd restart doesn't drop in-flight work mid-DB
const closeServer = (s) => new Promise((done) => (s && s.listening ? s.close(() => done()) : done()));
['SIGTERM', 'SIGINT'].forEach(sig => process.on(sig, () => {
  console.log(`${sig} received, draining`);
  Promise.all([closeServer(server), closeServer(tlsServer)]).then(() => pool.end()).then(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}));

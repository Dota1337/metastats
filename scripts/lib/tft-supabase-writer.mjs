// Writes a finalized TFT crawl payload into the Supabase daily-stats tables.
// One call per region/day. Idempotent: each row is upserted on its unique
// (region, bucket, patch, set, day, …entity) constraint, so re-running the
// crawler for the same day just overwrites the previous numbers.
//
// Uses the REST API + Service Role Key (no direct Postgres connection), so
// it works from GitHub Actions runners without any extra secret.

import { randomUUID } from 'node:crypto';

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://bwawxwgxxfafbruebixa.supabase.co';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Buckets we actually persist. 'all' / 'master_plus' are computed on read
// (the API GROUP BYs across the requested set of base buckets), so we never
// store rolled-up duplicates and the storage footprint stays manageable.
// 'iron' is excluded per the product spec — too few players for meaningful
// per-region stats below Bronze.
const PERSIST_BUCKETS = [
  'bronze', 'silver', 'gold', 'platinum', 'emerald',
  'diamond', 'master', 'grandmaster', 'challenger',
  // Synthetic dimension: rows tagged `pro_pool` exist alongside the
  // tier-bucket rows for any match containing a TFT pro participant.
  // Lets the API filter to pro-only stats via `bucket=pro_pool`.
  'pro_pool',
];

const BATCH = 200;

// Alle Tagestabellen, die dieser Writer befuellt — der Tagestreiber raeumt genau
// diese nach dem Sammeln auf (VACUUM). daily-crawl-post.test.mjs prueft, dass
// die Liste zu den upsertRows-Aufrufen unten passt.
export const DAILY_TABLES = [
  'tft_daily_comp_stats',
  'tft_daily_unit_stats',
  'tft_daily_unit_top_items',
  'tft_daily_unit_builds',
  'tft_daily_unit_extras',
  'tft_daily_item_stats',
  'tft_daily_trait_stats',
  'tft_daily_comp_pairs',
  'tft_daily_trait_unitcount_stats',
  'tft_daily_crawl_meta',
  'tft_daily_comp_outcome',
  'tft_daily_comp_matchups',
  'tft_daily_comp_classic',
  'tft_daily_comp_classic_bucket',
  'tft_daily_slice_meta',
];

// Tabellen mit run_id (0101 + 0124). Aus ihnen raeumt der Writer die Zeilen
// frueherer Stuecke (3-Stunden-Laeufe) per run_id weg — auch dann, wenn ein
// Stueck noch unter einem anderen Set-Namen geschrieben hat (Set-Wechsel-Tag).
export const RUN_ID_TABLES = [
  'tft_daily_comp_stats',
  'tft_daily_comp_pairs',
  'tft_daily_comp_outcome',
  'tft_daily_comp_classic',
  'tft_daily_comp_classic_bucket',
  'tft_daily_unit_stats',
  'tft_daily_item_stats',
  'tft_daily_trait_stats',
  'tft_daily_trait_unitcount_stats',
  'tft_daily_unit_top_items',
  'tft_daily_unit_builds',
];

// Schattenzaehlung (0101): 40 Tage — reicht fuer den laengsten Patch plus den
// Vorpatch, aus dem ein neuer Patch seine Namen holt.
const SHADOW_KEEP_DAYS = 40;
// Raenge der Comp-Zeilen (Aufraeumen nach run_id mit Rang-Filter: ohne ihn
// 0,2-0,7 s je Tabelle statt 3-8 ms, perf-critic 20.10.2026).
const COMP_TIER_BUCKETS = PERSIST_BUCKETS.filter(b => b !== 'pro_pool');
// tft_daily_comp_classic_bucket (0107): schmale Zeilen (Zahlen + Schluessel),
// je Region und Tag Raenge × Cluster — groessere Pakete wie bei den Duellen.
const CLASSIC_BUCKET_BATCH = 1000;

// tft_daily_comp_matchups (0092): 17k (me1) bis 188k (kr) schmale Zeilen je
// Region und Tag (gemessen am 10.10.2026) — 200er-Pakete waeren bis zu 940
// Anfragen. Aufbewahrung 8 Tage vor dem geschriebenen Tag, also 9 Tage
// gespeichert: die App sendet nie einen Patch. Seit den vollen Tagen (0095)
// endet ihr Fenster (1-7 Tage) am letzten vollstaendigen Tag E, meist
// neuester Tag - 1, und reicht damit bis neuester Tag - 7 (snapshot-matrix.ts
// dataWindow); der neunte Tag ist Puffer fuer einen Patch-Cache, der einen
// Tag hinterherhaengt. Nur direkte API-Aufrufe mit einem laengst abgelaufenen
// Patch reichen weiter zurueck und sehen dann weniger Tage.
const MATCHUP_BATCH = 1000;
const MATCHUP_KEEP_DAYS = 8;
// tft_daily_unit_builds (0096): gleiche Aufbewahrung, gleiche Begruendung.
// Zeilen 1-6 KB (Arrays je Stern und Platz) → kleinere Pakete als 200.
const UNIT_BUILDS_KEEP_DAYS = 8;
const UNIT_BUILDS_BATCH = 100;

/** Erster Tag, der fuer `day` (YYYY-MM-DD) noch aufbewahrt wird. */
export function matchupKeepFrom(day, keepDays = MATCHUP_KEEP_DAYS) {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new Error(`bad day ${day}`);
  return new Date(t - keepDays * 86_400_000).toISOString().slice(0, 10);
}

// Transient-failure resilience (Backlog-Item 2, L1). A Supabase compute
// saturation event answers with Cloudflare 522/504 or drops the connection
// entirely (fetch rejects). Before this layer a single such blip on the very
// first upsert (crawl_meta) aborted the whole region for the day — the
// 2026-06-23 outage lost all 15 regions this way. We retry the batch a few
// times with growing backoff that spans a full Supabase restart (~60-120s),
// and bound every attempt with a fetch timeout so a wedged socket can't hang
// the crawl indefinitely (the old code had no timeout at all).
const RETRY_STATUS = new Set([429, 500, 502, 503, 504, 522, 524]);
const RETRY_BACKOFF_MS = [30_000, 60_000, 120_000];
const FETCH_TIMEOUT_MS = 30_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// tft_daily_comp_outcome: Zeilen von mehreren KB. 200 davon waeren bis zu
// ~2 MB je Anfrage und reissen das 30-s-Zeitlimit bei einer langsamen DB.
const OUTCOME_CHUNK_BYTES = 1_500_000;

// Teilt Zeilen in Pakete von hoechstens maxBytes (JSON-Laenge) und hoechstens
// BATCH Zeilen. Eine einzelne zu grosse Zeile bildet ihr eigenes Paket.
export function chunkByBytes(rows, maxBytes) {
  const chunks = [];
  let cur = [];
  let size = 0;
  for (const r of rows) {
    const len = JSON.stringify(r).length;
    if (cur.length > 0 && (size + len > maxBytes || cur.length >= BATCH)) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(r);
    size += len;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

// Eine Anfrage mit den Wiederholungen oben; wirft nach dem letzten Versuch.
async function requestWithRetry(url, init, label, log) {
  for (let attempt = 0; ; attempt++) {
    let res = null;
    let netErr = null;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (err) {
      // fetch rejects on connection refused/reset (TypeError) or on the
      // AbortSignal timeout (TimeoutError). Both are transient → retriable.
      netErr = err;
    }
    if (res && res.ok) return;

    const retriable = netErr != null || RETRY_STATUS.has(res.status);
    if (retriable && attempt < RETRY_BACKOFF_MS.length) {
      const waitMs = RETRY_BACKOFF_MS[attempt];
      const reason = netErr ? `${netErr.name || 'fetch error'}` : `HTTP ${res.status}`;
      log(`  [supabase] ${label} transient ${reason} — retry ${attempt + 1}/${RETRY_BACKOFF_MS.length} in ${waitMs / 1000}s`);
      await sleep(waitMs);
      continue;
    }

    if (netErr) {
      throw new Error(`Supabase ${label} failed: ${netErr.name || 'fetch error'} ${netErr.message || ''}`.trim());
    }
    const errBody = await res.text();
    throw new Error(`Supabase ${label} failed: HTTP ${res.status} ${errBody.slice(0, 300)}`);
  }
}

async function upsertRows(table, rows, conflictCols, log = console.log, batchSize = BATCH) {
  if (rows.length === 0) return;
  const headers = {
    apikey: SUPA_KEY,
    Authorization: `Bearer ${SUPA_KEY}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal',
  };
  const url = `${SUPA_URL}/rest/v1/${table}?on_conflict=${conflictCols}`;
  for (let i = 0; i < rows.length; i += batchSize) {
    const body = JSON.stringify(rows.slice(i, i + batchSize));
    await requestWithRetry(url, { method: 'POST', headers, body }, `upsert ${table}`, log);
  }
}

// filters: PostgREST-Filter je Spalte, z. B. { region: 'eq.euw1', day: 'lt.2026-10-01' }.
// Ohne Filter verweigert die Funktion — ein DELETE ohne WHERE leert die Tabelle.
async function deleteRows(table, filters, log = console.log) {
  const qs = new URLSearchParams(filters).toString();
  if (!qs) throw new Error(`deleteRows ${table}: kein Filter`);
  const headers = { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, Prefer: 'return=minimal' };
  await requestWithRetry(`${SUPA_URL}/rest/v1/${table}?${qs}`, { method: 'DELETE', headers }, `delete ${table}`, log);
}

async function patchRows(table, filters, body, log = console.log) {
  const qs = new URLSearchParams(filters).toString();
  if (!qs) throw new Error(`patchRows ${table}: kein Filter`);
  const headers = { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  await requestWithRetry(`${SUPA_URL}/rest/v1/${table}?${qs}`, { method: 'PATCH', headers, body: JSON.stringify(body) }, `patch ${table}`, log);
}

// Zeilen eines frueheren Laufs fuer Region×Tag×Set wegraeumen (0101): erst
// upsert mit neuer run_id, dann alles mit anderer oder ohne run_id loeschen —
// kein Loch fuer Leser wie bei Loeschen-dann-Schreiben.
function staleFilter({ region, day, setNumber, runId, buckets }) {
  const f = { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${setNumber}`, or: `(run_id.is.null,run_id.neq.${runId})` };
  if (buckets) f.bucket = `in.(${buckets.join(',')})`;
  return f;
}

/**
 * Stuecke (0124) eines Region×Tags: je run_id der Set-Name, unter dem es
 * geschrieben hat. Leere Liste = keine Stueck-Zeilen. Wirft bei Fehlern.
 * @returns {Promise<Array<{ runId: string, setNumber: number }>>}
 */
export async function sliceRunsFor({ region, day }) {
  if (!SUPA_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  const qs = new URLSearchParams({ select: 'run_id,set_number', region: `eq.${region}`, day: `eq.${day}` });
  const res = await fetch(`${SUPA_URL}/rest/v1/tft_daily_slice_meta?${qs}`, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`slice_meta HTTP ${res.status}`);
  return distinctSliceRuns(await res.json());
}

/** Zeilen aus slice_meta → eindeutige { runId, setNumber } (je run_id ein Set). */
export function distinctSliceRuns(rows) {
  const out = new Map();
  for (const r of rows || []) {
    if (!r?.run_id || out.has(r.run_id)) continue;
    out.set(r.run_id, { runId: r.run_id, setNumber: Number(r.set_number) });
  }
  return [...out.values()];
}

/**
 * Loesch-Auftraege fuer die Zeilen frueherer Stuecke (rein, fuer Tests):
 * je run_id ≠ keepRunId alle RUN_ID_TABLES; dazu die Duelle frueherer Sets
 * (die raeumt der Writer sonst nur fuer das eigene Set, writeCompMatchups).
 */
export function sliceCleanupPlan({ region, day, runs, keepRunId = null, keepSet = null }) {
  const jobs = [];
  for (const r of runs || []) {
    if (!r?.runId || r.runId === keepRunId) continue;
    for (const table of RUN_ID_TABLES) {
      jobs.push({ table, filters: { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${r.setNumber}`, run_id: `eq.${r.runId}` } });
    }
  }
  const otherSets = [...new Set((runs || []).map(r => r.setNumber))].filter(s => Number.isFinite(s) && s !== keepSet);
  for (const s of otherSets) {
    jobs.push({ table: 'tft_daily_comp_matchups', filters: { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${s}` } });
  }
  return jobs;
}

async function removeSliceRuns({ region, day, runs, keepRunId, keepSet, log }) {
  const jobs = sliceCleanupPlan({ region, day, runs, keepRunId, keepSet });
  for (const j of jobs) await deleteRows(j.table, j.filters, log);
  if (jobs.length) log(`  [supabase] Stueck-Zeilen geraeumt: ${jobs.length} Loeschauftraege`);
}

/**
 * Alle Stueck-Zeilen eines Region×Tags weg (Region aufgegeben, Nachtlauf ohne
 * Spiele): Zeilen der Stuecke + slice_meta. Ohne Stuecke nichts. Wirft bei Fehlern.
 * @returns {Promise<number>} Zahl der geraeumten Stuecke
 */
export async function clearSliceDay({ region, day, log = console.log }) {
  if (!SUPA_KEY) return 0;
  const runs = await sliceRunsFor({ region, day });
  if (runs.length === 0) return 0;
  await removeSliceRuns({ region, day, runs, keepRunId: null, keepSet: null, log });
  await deleteRows('tft_daily_slice_meta', { region: `eq.${region}`, day: `eq.${day}` }, log);
  log(`  [supabase] ${region} ${day}: ${runs.length} Stueck(e) entfernt`);
  return runs.length;
}

/** Hat Region×Tag×Set einen Katalog-Marker (Comp-Zeilen je Brett zugeordnet)? */
export async function dayHasCatalogMarker({ region, day, setNumber }) {
  if (!SUPA_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  const qs = new URLSearchParams({ select: 'catalog_id', region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${setNumber}`, catalog_id: 'not.is.null', limit: '1' });
  const res = await fetch(`${SUPA_URL}/rest/v1/tft_daily_crawl_meta?${qs}`, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`crawl_meta HTTP ${res.status}`);
  return (await res.json()).length > 0;
}

/**
 * @param {object} opts
 * @param {string} opts.region        platform routing value ('euw1','kr',…)
 * @param {string} opts.day           YYYY-MM-DD (UTC)
 * @param {string} opts.patch         e.g. '17.2b'
 * @param {number} opts.setNumber     e.g. 17
 * @param {object} opts.payload       finalize() output from tft-build-aggregator
 * @param {number | null} [opts.catalogId] Katalog, mit dem die Comp-Zeilen je Brett zugeordnet wurden (0101)
 * @param {boolean} [opts.partial]   Teilzahlen nach SIGTERM: Zeilen frueherer Laeufe bleiben stehen
 * @param {boolean} [opts.provisional] Stueck (0124): Teilstand des laufenden Tages — schreibt
 *   tft_daily_slice_meta statt tft_daily_crawl_meta, keine Schattenzaehlung, keine Duelle
 * @param {boolean} [opts.compsOnly] Nachzaehlen (recount-comp-day.mjs): nur Comp-Zeilen, Paare,
 *   Ergebnisse, Duelle und der Katalog-Marker; crawl_meta (finished_at), Schatten, Units,
 *   Items und Traits bleiben unberuehrt. Nur mit catalogId.
 * @param {string} [opts.runId]
 * @param {(msg: string) => void} [opts.log]
 */
export async function writeTftStatsToSupabase(opts) {
  const { region, day, patch, setNumber, log = console.log } = opts;
  const catalogId = opts.catalogId ?? null;
  const compsOnly = opts.compsOnly === true;
  if (compsOnly && (!catalogId || opts.partial || opts.provisional)) throw new Error('compsOnly nur fuer volle Tage mit Katalog');
  // Leere Teile schreiben und raeumen nichts (jeder Block prueft seine Zeilenzahl).
  const payload = compsOnly
    ? { ...opts.payload, compClassic: [], compClassicBucket: [], byUnit: {}, byItem: {}, byTrait: {}, byTraitUnitCount: {} }
    : opts.payload;
  const failed = []; // abgefangene Bloecke (non-fatal), fuer das Nachzaehlen
  const partial = opts.partial === true;
  const provisional = opts.provisional === true;
  const runId = opts.runId ?? randomUUID();
  if (!SUPA_KEY) {
    log('  [supabase] SUPABASE_SERVICE_ROLE_KEY missing, skipping DB write');
    return { written: false, reason: 'no-key' };
  }
  if (!patch || setNumber == null) {
    log('  [supabase] patch/setNumber missing, skipping DB write');
    return { written: false, reason: 'no-label' };
  }
  if (provisional && (partial || catalogId)) {
    throw new Error('Stueck: partial/catalogId nicht erlaubt');
  }

  // Stuecke dieses Region×Tags, VOR dem Schreiben gelesen: der Lauf raeumt
  // ihre Zeilen am Ende weg (0124). Ein Stueck ohne diesen Ueberblick schreibt
  // nicht; der Nachtlauf schreibt trotzdem (Tabelle fehlt = es gab nie Stuecke).
  let prevSlices = [];
  try {
    prevSlices = await sliceRunsFor({ region, day });
  } catch (e) {
    if (provisional) throw e;
    log(`  [supabase] slice_meta nicht lesbar (${e.message}) — ohne Stueck-Abgleich weiter`);
  }
  // Abbruch (SIGTERM) auf einem Tag mit Stuecken: Teilzahlen des Nachtlaufs
  // neben Stueck-Zeilen waeren ein Mischstand, der als voller Tag zaehlt.
  // Nichts schreiben — der Cursor bleibt offen, der naechste Lauf schreibt ganz.
  if (partial && prevSlices.length > 0) {
    log(`  [supabase] Abbruch auf einem Tag mit ${prevSlices.length} Stueck(en) — nichts geschrieben`);
    return { written: false, reason: 'partial-on-slices' };
  }

  const baseRow = { region, patch, set_number: setNumber, day };

  // 1) Crawl meta — one row per bucket. Ein Stueck schreibt stattdessen ganz am
  // Ende tft_daily_slice_meta (0124): crawl_meta heisst fuer alle Leser „voller Tag“.
  const metaRows = [];
  const sliceAt = new Date().toISOString();
  for (const bucket of PERSIST_BUCKETS) {
    const participants = payload.participantsByBucket?.[bucket] || 0;
    if (participants === 0) continue;
    metaRows.push({
      ...baseRow,
      bucket,
      matches_analyzed: payload.matchesAnalyzed || 0,
      matches_skipped: payload.matchesSkipped || 0,
      participants,
      finished_at: new Date().toISOString(),
      // Klassisch: Marker sofort weg. Mit Katalog bleibt er bis zum Schluss
      // unberuehrt und wird erst nach allen Comp-Zeilen gesetzt (unten).
      ...(catalogId ? {} : { catalog_id: null }),
    });
  }
  if (!provisional && !compsOnly) {
    log(`  [supabase] crawl_meta: ${metaRows.length} rows`);
    await upsertRows('tft_daily_crawl_meta', metaRows, 'region,bucket,day,set_number');
  }
  if (!catalogId && !provisional) {
    await patchRows('tft_daily_crawl_meta',
      { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${setNumber}`, catalog_id: 'not.is.null' }, { catalog_id: null }, log);
  }

  // 1b) Schattenzaehlung (0101): klassische Familien je Region×Tag, Raenge
  // zusammengelegt. Der Katalog wird nur aus ihr gebaut. Mit Katalog fatal —
  // ohne Schatten waeren die zugeordneten Comp-Zeilen die einzige Spur des Tags,
  // und die duerfen nie als klassische Familien zaehlen.
  // Stuecke schreiben 1b/1c nicht: kein Leser auf der Seite, der Katalog liest
  // nur abgeschlossene Tage, und der Nachtlauf schreibt sie ganz.
  if (!provisional) try {
    const shadowRows = (payload.compClassic || []).map(r => ({
      ...baseRow, family_key: r.family, games: r.games, sum_placement: r.sumPlacement, top4: r.top4,
      units: r.units, top4_by_level: r.top4ByLevel, run_id: runId,
    }));
    log(`  [supabase] comp_classic: ${shadowRows.length} rows`);
    await upsertRows('tft_daily_comp_classic', shadowRows, 'region,set_number,day,family_key', log);
    if (shadowRows.length > 0 && !partial) {
      await deleteRows('tft_daily_comp_classic', staleFilter({ region, day, setNumber, runId }), log);
    }
    await deleteRows('tft_daily_comp_classic',
      { region: `eq.${region}`, day: `lt.${matchupKeepFrom(day, SHADOW_KEEP_DAYS)}` }, log);
  } catch (e) {
    if (catalogId) throw e;
    log(`  [supabase] comp_classic FAILED (non-fatal): ${e.message}`);
  }

  // 1c) Klassische Cluster je Rang (0107), an klassischen UND Katalog-Tagen —
  // Spur fuer kuenftige Wechsel der Zaehlart. Noch kein Leser, deshalb nie
  // fatal. Aufraeumen per run_id wie die Schattenzaehlung, 40 Tage aufbewahrt.
  if (!provisional) try {
    const bucketRows = (payload.compClassicBucket || []).map(r => ({
      ...baseRow, bucket: r.bucket, cluster_key: r.clusterKey, games: r.games, sum_placement: r.sumPlacement,
      top4: r.top4, top1: r.top1, run_id: runId,
    }));
    log(`  [supabase] comp_classic_bucket: ${bucketRows.length} rows`);
    await upsertRows('tft_daily_comp_classic_bucket', bucketRows, 'region,set_number,day,bucket,cluster_key', log, CLASSIC_BUCKET_BATCH);
    if (bucketRows.length > 0 && !partial) {
      await deleteRows('tft_daily_comp_classic_bucket', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
    }
    await deleteRows('tft_daily_comp_classic_bucket',
      { region: `eq.${region}`, day: `lt.${matchupKeepFrom(day, SHADOW_KEEP_DAYS)}` }, log);
  } catch (e) {
    log(`  [supabase] comp_classic_bucket FAILED (non-fatal): ${e.message}`);
  }

  // 2) Units
  const unitRows = [];
  for (const [cid, buckets] of Object.entries(payload.byUnit || {})) {
    for (const bucket of PERSIST_BUCKETS) {
      const b = buckets[bucket];
      if (!b || !b.games) continue;
      unitRows.push({
        ...baseRow, bucket, character_id: cid,
        games: b.games, sum_placement: b.sumPlacement, top4: b.top4, top1: b.top1 ?? 0,
        run_id: runId,
      });
    }
  }
  log(`  [supabase] unit_stats: ${unitRows.length} rows`);
  await upsertRows('tft_daily_unit_stats', unitRows,
    'region,bucket,patch,set_number,day,character_id');
  // 0124: Zeilen frueherer Laeufe (andere run_id) weg — wie bei den Comps.
  const cleanStale = !partial;
  if (cleanStale && unitRows.length > 0) {
    await deleteRows('tft_daily_unit_stats', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
  }

  // 3) Items (with topUsers jsonb)
  const itemRows = [];
  for (const [apiName, buckets] of Object.entries(payload.byItem || {})) {
    for (const bucket of PERSIST_BUCKETS) {
      const b = buckets[bucket];
      if (!b || !b.games) continue;
      itemRows.push({
        ...baseRow, bucket, api_name: apiName,
        games: b.games, sum_placement: b.sumPlacement, top4: b.top4,
        top1: b.top1 ?? 0,
        top_users: b.topUsers || [],
        run_id: runId,
      });
    }
  }
  log(`  [supabase] item_stats: ${itemRows.length} rows`);
  await upsertRows('tft_daily_item_stats', itemRows,
    'region,bucket,patch,set_number,day,api_name');
  if (cleanStale && itemRows.length > 0) {
    await deleteRows('tft_daily_item_stats', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
  }

  // 4) Augments: Schreibweg am 08.11.2026 entfernt. Riots Match-V1 liefert seit
  // Juni 2026 keine Augments mehr, es kamen nur noch 0 Zeilen an. Die Tabelle
  // tft_daily_augment_stats bleibt mit ihrem Altbestand fuer /tft/augments.

  // 5) Traits — per activation level
  const traitRows = [];
  for (const [name, levels] of Object.entries(payload.byTrait || {})) {
    for (const [actKey, buckets] of Object.entries(levels)) {
      const activation = Number(actKey);
      if (Number.isNaN(activation)) continue;
      for (const bucket of PERSIST_BUCKETS) {
        const b = buckets[bucket];
        if (!b || !b.games) continue;
        traitRows.push({
          ...baseRow, bucket, name, activation,
          games: b.games, sum_placement: b.sumPlacement, top4: b.top4,
          run_id: runId,
        });
      }
    }
  }
  log(`  [supabase] trait_stats: ${traitRows.length} rows`);
  await upsertRows('tft_daily_trait_stats', traitRows,
    'region,bucket,patch,set_number,day,name,activation');
  if (cleanStale && traitRows.length > 0) {
    await deleteRows('tft_daily_trait_stats', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
  }

  // 5b) Traits by actual unit count (overcapping signal — migration 0025)
  const traitUcRows = [];
  for (const [name, counts] of Object.entries(payload.byTraitUnitCount || {})) {
    for (const [ucKey, buckets] of Object.entries(counts)) {
      const numUnits = Number(ucKey);
      if (Number.isNaN(numUnits)) continue;
      for (const bucket of PERSIST_BUCKETS) {
        const b = buckets[bucket];
        if (!b || !b.games) continue;
        traitUcRows.push({
          ...baseRow, bucket, name, num_units: numUnits,
          games: b.games, sum_placement: b.sumPlacement, top4: b.top4,
          run_id: runId,
        });
      }
    }
  }
  log(`  [supabase] trait_unitcount_stats: ${traitUcRows.length} rows`);
  await upsertRows('tft_daily_trait_unitcount_stats', traitUcRows,
    'region,bucket,patch,set_number,day,name,num_units');
  if (cleanStale && traitUcRows.length > 0) {
    await deleteRows('tft_daily_trait_unitcount_stats', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
  }

  // 6) Comps — with jsonb typical_units / augments / carry items
  const compRows = [];
  for (const [clusterKey, buckets] of Object.entries(payload.byComp || {})) {
    for (const bucket of PERSIST_BUCKETS) {
      const b = buckets[bucket];
      if (!b || !b.games) continue;
      compRows.push({
        ...baseRow, bucket, cluster_key: clusterKey,
        games: b.games, sum_placement: b.sumPlacement, top4: b.top4, top1: b.top1 ?? 0,
        sum_level: b.sumLevel ?? 0,
        sum_last_round: b.sumLastRound ?? 0,
        sum_players_eliminated: b.sumPlayersEliminated ?? 0,
        sum_gold_left: b.sumGoldLeft ?? 0,
        typical_units: b.typicalUnits || [],
        typical_augments: b.typicalAugments || [],
        carry_items: b.carryItems || [],
        last_round_dist: b.lastRoundDist || {},
        top4_by_round: b.top4ByRound || {},
        level_dist: b.levelDist || {},
        level_sum_last_round: b.levelSumLastRound || {},
        carry_star_dist: b.carryStarDist || {},
        contested_dist: b.contestedDist || {},
        // 0101: null = nicht bewertet. Immer mitschicken (gleiche Schluessel je Paket).
        perfect_games: b.perfect?.games ?? null,
        perfect_sum_placement: b.perfect?.sumPlacement ?? null,
        perfect_top4: b.perfect?.top4 ?? null,
        perfect_top1: b.perfect?.top1 ?? null,
        run_id: runId,
      });
    }
  }
  log(`  [supabase] comp_stats: ${compRows.length} rows`);
  await upsertRows('tft_daily_comp_stats', compRows,
    'region,bucket,patch,set_number,day,cluster_key');
  // Direkt nach dem Schreiben aufraeumen: so kurz wie moeglich stehen alte und
  // neue Zeilen nebeneinander (Wechsel klassisch ↔ Katalog am selben Tag).
  const cleanComps = compRows.length > 0 && !partial;
  if (cleanComps) {
    await deleteRows('tft_daily_comp_stats', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
  }

  // 7) Comp pairs (not bucket-stratified in the aggregator; persisted as
  // bucket='all' so the reader can grab counter edges without join gymnastics)
  const pairRows = (payload.compPairs || []).map(e => ({
    ...baseRow, bucket: 'all',
    a_key: e.a, b_key: e.b,
    games: e.games, a_better: e.aBetter,
    run_id: runId,
  }));
  log(`  [supabase] comp_pairs: ${pairRows.length} rows`);
  await upsertRows('tft_daily_comp_pairs', pairRows,
    'region,bucket,patch,set_number,day,a_key,b_key');
  if (cleanComps) {
    await deleteRows('tft_daily_comp_pairs', staleFilter({ region, day, setNumber, runId, buckets: ['all'] }), log);
  }

  // 8) Unit-Top-Items (migration 0069) — die 15 meistgespielten fertigen Items
  // je Unit x Bucket fuer die Item-Reihe auf /tft/units. Bewusst als letzter
  // Block und abgefangen: ein Fehler hier darf keine der Kern-Tabellen oben
  // kosten und die Region nicht als gescheitert markieren. Ein Ausfall wird
  // vom Laufzeit-Vertrag daily-crawl/unit-top-items gemeldet.
  try {
    const topItemRows = [];
    for (const [cid, buckets] of Object.entries(payload.byUnit || {})) {
      for (const bucket of PERSIST_BUCKETS) {
        const b = buckets[bucket];
        if (!b || !b.games || !Array.isArray(b.persistTopItems) || b.persistTopItems.length === 0) continue;
        topItemRows.push({ ...baseRow, bucket, character_id: cid, items: b.persistTopItems, run_id: runId });
      }
    }
    log(`  [supabase] unit_top_items: ${topItemRows.length} rows`);
    await upsertRows('tft_daily_unit_top_items', topItemRows,
      'region,bucket,patch,set_number,day,character_id', log);
    if (cleanStale && topItemRows.length > 0) {
      await deleteRows('tft_daily_unit_top_items', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
    }
  } catch (e) {
    log(`  [supabase] unit_top_items FAILED (non-fatal): ${e.message}`);
  }

  // 8b) Unit-Builds (migration 0096) — Item-Bloecke der Unit-Detailseite
  // (Builds, Items je Stern, Item-Plaetze). Abgefangen wie Block 8, der
  // Vertrag daily-crawl/unit-builds meldet einen Ausfall. Tage vor der
  // Aufbewahrung raeumt derselbe Block ab, nur fuer diese Region.
  try {
    const buildRows = [];
    for (const [cid, buckets] of Object.entries(payload.byUnit || {})) {
      for (const bucket of PERSIST_BUCKETS) {
        const b = buckets[bucket];
        const pb = b?.persistBuilds;
        if (!b || !b.games || !pb) continue;
        buildRows.push({
          ...baseRow, bucket, character_id: cid,
          stars: pb.stars, sets: pb.sets,
          items_by_tier: pb.itemsByTier, sets_by_tier: pb.setsByTier, slots_by_tier: pb.slotsByTier,
          run_id: runId,
        });
      }
    }
    await deleteRows('tft_daily_unit_builds',
      { region: `eq.${region}`, day: `lt.${matchupKeepFrom(day, UNIT_BUILDS_KEEP_DAYS)}` }, log);
    log(`  [supabase] unit_builds: ${buildRows.length} rows`);
    await upsertRows('tft_daily_unit_builds', buildRows,
      'region,bucket,patch,set_number,day,character_id', log, UNIT_BUILDS_BATCH);
    if (cleanStale && buildRows.length > 0) {
      await deleteRows('tft_daily_unit_builds', staleFilter({ region, day, setNumber, runId, buckets: PERSIST_BUCKETS }), log);
    }
  } catch (e) {
    log(`  [supabase] unit_builds FAILED (non-fatal): ${e.message}`);
  }

  // 8c) Artefakte + Embleme je Unit (migration 0097) — rechter Block der
  // Item-Reihe auf /tft/units. Erst die ganze Region x Tag loeschen: dort
  // koennen nachgefuellte Zeilen (source='carriers', aus den Traeger-Listen
  // der Item-Statistik) liegen, die sonst neben den genauen Zahlen
  // stehenblieben. Abgefangen wie Block 8, Alarm ueber den Vertrag
  // daily-crawl/unit-extras.
  try {
    const extraRows = [];
    for (const [cid, buckets] of Object.entries(payload.byUnit || {})) {
      for (const bucket of PERSIST_BUCKETS) {
        const b = buckets[bucket];
        if (!b || !b.games || !Array.isArray(b.persistExtras) || b.persistExtras.length === 0) continue;
        extraRows.push({ ...baseRow, bucket, character_id: cid, items: b.persistExtras, source: 'collector' });
      }
    }
    // Ohne Zeilen nichts loeschen: import-tft-json-to-supabase.mjs liest die
    // JSON, die persistExtras nicht enthaelt — er wuerde sonst den Tag leeren.
    if (extraRows.length > 0) {
      await deleteRows('tft_daily_unit_extras', { region: `eq.${region}`, day: `eq.${day}` }, log);
    }
    log(`  [supabase] unit_extras: ${extraRows.length} rows`);
    await upsertRows('tft_daily_unit_extras', extraRows,
      'region,bucket,patch,set_number,day,character_id', log);
  } catch (e) {
    log(`  [supabase] unit_extras FAILED (non-fatal): ${e.message}`);
  }

  // 9) Comp-Ergebnisse je Unit und Item (migration 0078) — eine Zeile je
  // comp_stats-Zeile (ohne pro_pool). Zeilen sind mehrere KB gross, deshalb
  // Pakete nach Bytes statt nach 200 Zeilen. Abgefangen wie Block 8: fehlt ein
  // Tag, blendet die Route die neuen Bloecke fuer dieses Fenster aus
  // (rows_outcome != rows_stats), die Kern-Tabellen bleiben unberuehrt.
  try {
    const outcomeRows = [];
    for (const [clusterKey, buckets] of Object.entries(payload.byComp || {})) {
      for (const bucket of PERSIST_BUCKETS) {
        if (bucket === 'pro_pool') continue;
        const o = buckets[bucket]?.outcome;
        if (!o || !o.games) continue;
        outcomeRows.push({
          ...baseRow, bucket, cluster_key: clusterKey,
          games: o.games,
          placement_hist: o.placementHist,
          level_stats: o.levelStats,
          level_stats_s5: o.levelStatsS5,
          units: o.units,
          unit_levels: o.unitLevels,
          unit_items: o.unitItems,
          unit_sets: o.unitSets,
          // 0091. Immer mitschicken (auch null): PostgREST verlangt in einem
          // Paket dieselben Schluessel in jeder Zeile.
          emblems: o.emblems ?? null,
          run_id: runId,
        });
      }
    }
    const chunks = chunkByBytes(outcomeRows, OUTCOME_CHUNK_BYTES);
    const bytes = outcomeRows.reduce((a, r) => a + JSON.stringify(r).length, 0);
    log(`  [supabase] comp_outcome: ${outcomeRows.length} rows, ${(bytes / 1e6).toFixed(1)} MB in ${chunks.length} requests`);
    for (const chunk of chunks) {
      await upsertRows('tft_daily_comp_outcome', chunk,
        'region,bucket,patch,set_number,day,cluster_key', log);
    }
    if (cleanComps && outcomeRows.length > 0) {
      await deleteRows('tft_daily_comp_outcome', staleFilter({ region, day, setNumber, runId, buckets: COMP_TIER_BUCKETS }), log);
    }
  } catch (e) {
    failed.push('comp_outcome');
    log(`  [supabase] comp_outcome FAILED (non-fatal): ${e.message}`);
  }

  // 10) Comp-Duelle je Familie und Rang (migration 0092). Abgefangen wie
  // Block 8/9: ein Fehler kostet nur die Duelle dieses Tages, der Vertrag
  // daily-crawl/comp-matchups meldet ihn.
  // Stuecke schreiben keine Duelle (bis 188k Zeilen je Region und Tag); die
  // Duell-Summe des Tages baut der Nachtlauf.
  if (!provisional) try {
    await writeCompMatchups({ region, day, patch, setNumber, compMatchups: payload.compMatchups, log });
  } catch (e) {
    failed.push('comp_matchups');
    log(`  [supabase] comp_matchups FAILED (non-fatal): ${e.message}`);
  }

  // 11) Katalog-Marker zuletzt (0101): erst wenn Schatten und alle Comp-Zeilen
  // stehen, gilt der Tag als „je Brett zugeordnet“ — fuer alle Rang-Zeilen.
  if (catalogId) {
    await writeRestBoards({ region, day, setNumber, payload, log });
    await patchRows('tft_daily_crawl_meta',
      { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${setNumber}` }, { catalog_id: catalogId }, log);
    log(`  [supabase] crawl_meta: Katalog ${catalogId} gesetzt`);
  }

  // 12) Stuecke (0124). Ein Stueck setzt seinen Teilstand ZULETZT (erst dann
  // zeigt die Seite den Tag) und raeumt danach Zeilen frueherer Stuecke weg.
  // Der Nachtlauf raeumt alle Stueck-Zeilen und den Teilstand des Tages.
  // Fehler hier sind fatal: stehen gebliebene Stueck-Zeilen verfaelschen den Tag.
  if (provisional) {
    const sliceRows = metaRows.map(({ catalog_id: _c, finished_at: _f, ...r }) => ({ ...r, slice_at: sliceAt, run_id: runId }));
    log(`  [supabase] slice_meta: ${sliceRows.length} rows`);
    await upsertRows('tft_daily_slice_meta', sliceRows, 'region,bucket,day', log);
    await deleteRows('tft_daily_slice_meta', { region: `eq.${region}`, day: `eq.${day}`, run_id: `neq.${runId}` }, log);
    await removeSliceRuns({ region, day, runs: prevSlices, keepRunId: runId, keepSet: setNumber, log });
  } else if (prevSlices.length > 0) {
    await removeSliceRuns({ region, day, runs: prevSlices, keepRunId: runId, keepSet: setNumber, log });
    await deleteRows('tft_daily_slice_meta', { region: `eq.${region}`, day: `eq.${day}` }, log);
    log(`  [supabase] ${prevSlices.length} Stueck(e) durch den vollen Tag ersetzt`);
  }

  log(`  [supabase] write complete for ${region} ${day}${provisional ? ' (Stueck)' : ''}`);
  return { written: true, runId, ...(failed.length ? { failed } : {}) };
}

/**
 * Unfertige Bretter je Rang (Rest-Regel, 0130: crawl_meta.rest_boards). Steigt ihr
 * Anteil, passt der Katalog nicht mehr zum Patch (Vertrag daily-crawl/comp-abdeckung).
 * Nie fatal — auch nicht ohne die Spalte.
 */
export async function writeRestBoards({ region, day, setNumber, payload, log = console.log }) {
  const total = { rest: 0, none: 0, all: 0 };
  let failed = null;
  for (const bucket of PERSIST_BUCKETS) {
    const all = payload.participantsByBucket?.[bucket] || 0;
    if (all === 0) continue;
    const rest = payload.restBoards?.[bucket] || 0;
    if (bucket !== 'pro_pool') {
      total.all += all;
      total.rest += rest;
      total.none += payload.noCompBoards?.[bucket] || 0;
    }
    if (failed) continue;
    try {
      await patchRows('tft_daily_crawl_meta',
        { region: `eq.${region}`, day: `eq.${day}`, set_number: `eq.${setNumber}`, bucket: `eq.${bucket}` }, { rest_boards: rest }, log);
    } catch (e) {
      failed = e.message;
    }
  }
  const pct = n => (total.all > 0 ? ((n / total.all) * 100).toFixed(2) : '0');
  log(`  [supabase] Bretter ${total.all}: unfertig zugeordnet ${total.rest} (${pct(total.rest)} %), ohne Comp ${total.none} (${pct(total.none)} %)`
    + (failed ? ` — rest_boards nicht geschrieben: ${failed}` : ''));
}

/**
 * Block 10 einzeln (auch fuer den Schreibtest mit eigener Test-Region). Erst
 * die Zeilen dieser Region an diesem Tag loeschen — ein Wiederholungslauf mit
 * anderer Stichprobe liesse sonst Paare des ersten Laufs stehen —, dann
 * schreiben. Tage vor der Aufbewahrung raeumt derselbe Aufruf ab, nur fuer
 * diese Region. Wirft bei Fehlern.
 */
export async function writeCompMatchups({ region, day, patch, setNumber, compMatchups, log = console.log }) {
  if (!SUPA_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  const baseRow = { region, patch, set_number: setNumber, day };
  const rows = [];
  for (const e of compMatchups || []) {
    if (e.bucket === 'pro_pool' || !PERSIST_BUCKETS.includes(e.bucket)) continue;
    rows.push({ ...baseRow, bucket: e.bucket, comp_fam: e.comp, opp_fam: e.opp, games: e.games, better: e.better });
  }
  // Je Rang ein Loeschauftrag: bis 142k Zeilen je Region und Tag (Nachzaehlen).
  for (const bucket of PERSIST_BUCKETS) {
    await deleteRows('tft_daily_comp_matchups',
      { region: `eq.${region}`, bucket: `eq.${bucket}`, day: `eq.${day}`, set_number: `eq.${setNumber}` }, log);
  }
  await deleteRows('tft_daily_comp_matchups',
    { region: `eq.${region}`, day: `lt.${matchupKeepFrom(day)}` }, log);
  log(`  [supabase] comp_matchups: ${rows.length} rows`);
  await upsertRows('tft_daily_comp_matchups', rows,
    'region,bucket,patch,set_number,day,comp_fam,opp_fam', log, MATCHUP_BATCH);
  return rows.length;
}

#!/usr/bin/env node
/**
 * Drive collect-tft-allranks.mjs across every active Riot region. Sequential per
 * region — the TFT prod key has one shared 500/10s app-wide bucket, so parallel
 * regions just fight each other.
 *
 * Resumable (Item 2 L2 + F2b/F3, 2026-06-28): the whole run is pinned to ONE
 * targetDay and a PER-DAY cursor file records each region the moment its child
 * exits 0. A region is "done" on exit 0 (not on rows written), or "given up"
 * after MAX_ATTEMPTS failures. Because cursors are per-day, a day left partial
 * after its window passes is not overwritten and can be re-targeted later by
 * `--resume-gaps` (the watchdog path), which crawls the OLDEST still-incomplete
 * day in the last K days. A shared Riot-bucket advisory lock serializes the
 * daily run, watchdog resumes and manual `--day` backfills so they never hammer
 * the bucket in parallel.
 *
 * Patch-Namen (Aufgabe A, 2026-10): Der Treiber rechnet den Namen des Zieltags
 * einmal aus (crawlPatch) und gibt ihn allen Kindern als --set/--patch mit, damit
 * keine Region einen anderen Namen bekommt, falls tft-set.json mitten im Lauf
 * wechselt. Am Ende ruft er einmal relabel-tft-bpatch.mjs --auto --apply als Kind
 * auf (unter seiner Sperre) — das korrigiert Tage, deren B-Patch Riot erst
 * nachtraeglich angekuendigt hat. Regeln: scripts/lib/daily-crawl-post.mjs.
 *
 * Comp-Katalog (Phase 2, 0101): vor der Schleife entscheidet der Treiber einmal
 * je Tag, ob klassisch oder mit Katalog gesammelt wird (Cursor-Datei haelt den
 * Entscheid), und gibt den Kindern die Katalog-Datei mit. Nach der Schleife
 * schreibt er an klassischen Tagen die naechste Katalog-Version fort. Regeln:
 * scripts/lib/comp-catalog-day.mjs. Schalter (Box-Env): COMP_CATALOG_COLLECT=1
 * sammelt mit Katalog (Standard aus), COMP_CATALOG_COLLECT_FROM_PATCH=18.5 erst
 * ab dieser Patch-Familie (catalogCollectOn), COMP_CATALOG_BUILD=0 baut keine
 * Versionen.
 *
 * 3-Stunden-Stuecke (Teil 3, 01.12.2026): `--mode slice` sammelt den LAUFENDEN
 * Sammeltag D als Teilstand (scripts/collect-tft-slice.mjs), je Weltregion eine
 * Spur. Schalter TFT_SLICES=off|shadow|on (Box-Env, Standard off; shadow =
 * nur Ablage, nichts nach Supabase), TFT_SLICES_UNTIL. Gleiche Sperre wie der
 * Nachtlauf; der Nachtlauf (auto/resume-gaps) meldet sich mit `<lock>.want`
 * und wartet bis zu 30 min, das Stueck bricht dann ab (Ablage bleibt).
 * Nachtlauf-Schalter: DAILY_CRAWL_LANES=1 (Spuren je Weltregion),
 * TFT_CRAWL_CONCURRENCY=N (parallele Riot-Anfragen je Region),
 * TFT_DETAIL_STORE=1 (Ablage der Stuecke als Zwischenspeicher). Alle Standard aus.
 * Eine aufgegebene Region verliert ihre Stueck-Zeilen (clearSliceDay).
 *
 * Usage:
 *   node scripts/crawl-allranks-all-regions.mjs                  # all regions, mode=auto (last finished day: D-1 after 05:00 UTC)
 *   node scripts/crawl-allranks-all-regions.mjs --mode slice     # 3-Stunden-Stueck des laufenden Tages (TFT_SLICES)
 *   node scripts/crawl-allranks-all-regions.mjs --resume-gaps    # oldest incomplete day in last K (watchdog)
 *   node scripts/crawl-allranks-all-regions.mjs --mode today     # rolling current-day (not cursor-tracked)
 *   node scripts/crawl-allranks-all-regions.mjs --day 2026-05-15 # backfill a specific day (waits for lock)
 *   node scripts/crawl-allranks-all-regions.mjs --regions=euw1,kr
 *   node scripts/crawl-allranks-all-regions.mjs --reset-cursor   # drop the target day's cursor, full re-crawl
 *   node scripts/crawl-allranks-all-regions.mjs --vacuum-only    # run only the post-crawl VACUUM (manual/recovery)
 */

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { revalidateEdge, finishRevalidateRun, STATS_EDGE_PATHS } from './lib/revalidate-edge.mjs';
import { ACTIVE_REGIONS } from './lib/active-regions.mjs';
import { resolveDailyTargetDay, currentWindowDay } from './lib/tft-crawl-window.mjs';
import { tryAcquire, blockAcquire, releaseLock, announceWant, clearWant, wantPending } from './lib/advisory-lock.mjs';
import { assertContracts } from './lib/contracts.mjs';
import { supabasePgUrl, connectSupabaseClient } from './lib/pg-url.mjs';
import { crawlPatch } from './lib/tft-patch-day.mjs';
import { STATUS_FILE, defaultStateDir } from './lib/tft-patch-relabel.mjs';
import { DAILY_TABLES, matchupKeepFrom, clearSliceDay } from './lib/tft-supabase-writer.mjs';
import { laneGroups, runLanes, lanesOn, crawlConcurrency, sliceSwitch, sliceTooLate } from './lib/tft-crawl-lanes.mjs';
import { storeRoot, pruneStore, recentDays, STORE_KEEP_DAYS } from './lib/tft-match-store.mjs';
import {
  EXPLORER_UNIT, LOCK_OWNER_ENV, PUBLISHER_UNIT, RELABEL_TIMEOUT_MS,
  dailyCrawlLockPath, maintenanceTables, publisherRerunMarkerPath, readRelabelStatus, relabelChildArgs,
  rollupDays, shouldPostCrawl, shouldRunRelabel, triggerPublisherRun,
} from './lib/daily-crawl-post.mjs';
import {
  DEFAULT_K, DEFAULT_MAX_ATTEMPTS, cursorPath, startSeed, readCursor,
  markCompleted, recordAttempt, isSettled, selectTodo, selectGapDay,
  migrateLegacyCursor, pruneOldCursors, setCatalogDecision, writeCursor, CURSOR_DIR,
} from './lib/daily-crawl-cursor.mjs';
import {
  decideDay, buildAfterLoop, catalogFileBody, catalogCollectOn, catalogFassung,
  resolveCatalogDay, catalogDayFallback, nextDeferral, DEFER_MAX, DEFER_EXIT_CODE,
} from './lib/comp-catalog-day.mjs';
import { createCatalogStore, unitCheckForSet } from './lib/comp-catalog-store.mjs';
import { loadProPuuids, defaultProListFile, proListLogLine, PRO_LIST_EXIT_CODE } from './lib/tft-pro-puuids.mjs';
import { heroIdsFor } from '../app/lib/tft-hero-builds.mjs';
import { buildCatalogFromFeed } from './lib/comp-cluster-build.mjs';
import { loadCurrentSet } from './lib/current-set.mjs';
import { waitForBundle, bundleReady, BUNDLE_WAIT_MS } from './lib/tft-bundle-ready.mjs';

const args = process.argv.slice(2);
const arg = (k) => {
  const eq = args.find((a) => a.startsWith(`${k}=`));
  if (eq) return eq.slice(k.length + 1);
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const hasFlag = (k) => args.includes(k);

const MODE = (arg('--mode') || 'auto').toLowerCase();
const DAY_OVERRIDE = arg('--day');
const RESUME_GAPS = hasFlag('--resume-gaps');
const regionFilter = arg('--regions');
const RESET_CURSOR = hasFlag('--reset-cursor');
const VACUUM_ONLY = hasFlag('--vacuum-only');
const regions = regionFilter ? regionFilter.split(',').map((r) => r.trim()).filter(Boolean) : ACTIVE_REGIONS;

// mode=today is the rolling intraday run — no cursor, no lock (unchanged).
const RESUMABLE = MODE !== 'today';
// A manual --day backfill is operator-initiated and should WAIT for the bucket;
// systemd runs (auto / resume-gaps) skip if the lock is held (the watchdog
// re-fires later). Audit F3.
const BLOCK_LOCK = Boolean(DAY_OVERRIDE) && RESUMABLE;

const __dirname = dirname(fileURLToPath(import.meta.url));

const LOCK_PATH = dailyCrawlLockPath(process.env);
let lockHeld = false;
process.on('exit', () => { if (lockHeld) releaseLock(LOCK_PATH); clearWant(LOCK_PATH); });

// Teil 3: Spuren + Schreib-Sperre fuer parallele Regionen.
const LANES = lanesOn(process.env);
const WRITE_LOCK = process.env.TFT_WRITE_LOCK || (LOCK_PATH.startsWith('/run/lock/') ? '/run/lock/metastats-tft-write.lock' : '.tft-write.lock');
const childEnv = () => ({ ...process.env, TFT_WRITE_LOCK: WRITE_LOCK });
// Wie lange der Nachtlauf auf ein laufendes Stueck wartet (es bricht nach der
// Meldung binnen Sekunden ab; die 30 min decken auch einen Backfill ab).
const WANT_WAIT_MS = 30 * 60_000;
process.on('SIGTERM', () => process.exit(143));

// Ziele von systemctl start hier: metastats-snapshot-publisher.service
// (PUBLISHER_UNIT) und metastats-explorer-build.service (EXPLORER_UNIT). Im
// Klartext, weil die Systemkarte (build-system-map.mjs) Unit-Namen nur im
// Quelltext findet, nicht ueber Konstanten.
function startUnit(unit, label, why) {
  try {
    const r = spawnSync('systemctl', ['start', '--no-block', unit], { stdio: 'ignore', timeout: 15_000 });
    if (r.error) console.log(`    [${label}] trigger skipped: ${r.error.code || r.error.message}`);
    else console.log(`    [${label}] triggered (${why})`);
  } catch (err) {
    console.log(`    [${label}] trigger skipped: ${err.message}`);
  }
}

// Trigger the snapshot publisher ONLY when a run did real work (crawled or
// relabeled). Replaces the systemd OnSuccess=publisher that fired even on No-Op
// resume skips — with --resume-gaps a No-Op is the common case, and a needless
// full publish loads Supabase ~3x/day for nothing. Audit HIGH-1. Best-effort
// (no systemctl off the box).
// Laeuft der Publisher noch (Type=oneshot), verpufft der Start — deshalb setzen
// Nachtlauf und Nachholen vorher den Nachlauf-Marker, und die Unit startet nach
// ihrem Ende einmal neu (ExecStopPost). Kein Warten mehr (bis 06.12.2026: 30 min,
// dann aufgegeben). Stuecke (rerun=false) setzen keinen Marker. Regeln:
// triggerPublisherRun in lib/daily-crawl-post.mjs.
function triggerPublisher(why, { rerun = true } = {}) {
  const r = triggerPublisherRun({
    rerun,
    markerPath: publisherRerunMarkerPath(),
    writeMarker: (p) => writeFileSync(p, `${new Date().toISOString()} ${why}\n`),
    start: () => startUnit(PUBLISHER_UNIT, 'publisher', why),
  });
  if (r.marked) console.log('    [publisher] Nachlauf-Marker gesetzt — laeuft er gerade, rechnet er nach dem Ende einmal neu');
  if (r.markError) console.log(`    [publisher] Nachlauf-Marker nicht geschrieben (${r.markError}) — laeuft er gerade, kommen die neuen Spiele erst mit dem naechsten Lauf`);
}

// C1 — post-crawl VACUUM (ANALYZE) targets. After a bulk-upsert the Supabase
// visibility map goes cold and index-only-scans degrade to mass heap-fetches
// (measured 153k fetches / 9s on get_tft_distinct_patches_for_set → 0 / 0.88s
// after VACUUM). These are exactly the crawl-write targets from
// tft-supabase-writer.mjs (DAILY_TABLES, inkl. comp_outcome), plus names and the
// marketvalue snapshot table (leaderboard).
// The aggregates live only on Supabase (see reference_hetzner_supabase_db_split),
// NOT on the crawler's Hetzner-local PG — hence a dedicated Supabase connection.
// Heaviest first; marketvalue_snapshots (slowest, unbounded growth) LAST so it
// can never delay the user-facing tft_daily_* tables. This does NOT fix the
// detoast-bound diamond perms (~22s, CPU-bound, VACUUM-immune) — that's C3.
const MAINTENANCE_TABLES = maintenanceTables(DAILY_TABLES);
const VACUUM_TOTAL_BUDGET_MS = 6 * 60_000; // wall-clock cap across all tables

// Best-effort maintenance: ONE dedicated Supabase session-pooler connection,
// each VACUUM fault-isolated so a failure on one table never aborts the rest,
// never blocks the publisher, and never changes the driver exit code.
// statement_timeout (4 min) + lock_timeout (10 s) bound a hung statement — a
// concurrent anti-wraparound autovacuum does NOT auto-cancel, so without
// lock_timeout a manual VACUUM could hold the Riot-bucket lock forever waiting
// on the ShareUpdateExclusiveLock. NEVER throws.
// Stuecke (Teil 3) raeumen nur die Tagestabellen auf, die sie selbst schreiben —
// Namen und Marktwert-Tabelle bleiben dem Nachtlauf (7 Stuecke am Tag).
const SLICE_VACUUM_TABLES = MAINTENANCE_TABLES.filter((t) => DAILY_TABLES.includes(t)
  && !['tft_daily_comp_classic', 'tft_daily_comp_classic_bucket', 'tft_daily_comp_matchups', 'tft_daily_crawl_meta'].includes(t));

async function runMaintenanceVacuum(tables = MAINTENANCE_TABLES) {
  // supabasePgUrl nimmt nur eine URL, die wirklich auf Supabase zeigt (auf der
  // Box zeigt DATABASE_URL auf die Hetzner-PG), und kodiert das Passwort.
  let dbUrl;
  try {
    dbUrl = supabasePgUrl(process.env);
  } catch (err) {
    console.log(`    [vacuum] skipped: ${err.message}`);
    return;
  }
  let client;
  try {
    // Grenzen auf unserer Seite (pg-url.mjs, Vorfall 07.–09.12.2026): ein
    // stummer Socket hielt sonst den ganzen Nachtlauf fest.
    client = await connectSupabaseClient({
      Client: pg.Client, connectionString: dbUrl, statementMs: 240_000, queryMs: 270_000, label: 'vacuum',
      log: m => console.log(`    ${m}`),
    });
    await client.query('SET lock_timeout = 10000');
    const started = Date.now();
    for (const table of tables) {
      if (Date.now() - started > VACUUM_TOTAL_BUDGET_MS) {
        console.log(`    [vacuum] budget ${VACUUM_TOTAL_BUDGET_MS / 1000}s exceeded — skipping remaining tables`);
        break;
      }
      const t0 = Date.now();
      try {
        // table names come from the hardcoded constant above, not user input.
        await client.query(`VACUUM (ANALYZE) ${table}`);
        console.log(`    [vacuum] ${table} OK (${Date.now() - t0}ms)`);
      } catch (err) {
        console.log(`    [vacuum] ${table} ERR ${err.code || ''} ${err.message}`);
      }
    }
  } catch (err) {
    console.log(`    [vacuum] skipped: ${err.code || ''} ${err.message}`);
  } finally {
    if (client) { try { await client.end(); } catch { /* ignore */ } }
  }
}

// Comp-Duelle als Tagessumme ueber alle Regionen (Migration 0094). Laeuft nach
// dem VACUUM, damit das Zaehlen der Regionen-Zeilen die warme
// Sichtbarkeits-Karte nutzt, und vor dem Publisher, der die Detail-Snapshots
// ueber dieselbe Abfrage baut. Geprueft werden alle Tage der Aufbewahrung: die
// Funktion baut nur Tage neu, deren Zeilenzahl oder Regionen sich geaendert
// haben — ein Tag, den ein frueherer Lauf verpasst hat (Abbruch, Zeitlimit,
// Nachtrag einer Region, anderer Schreiber), heilt hier. Summiert werden nur
// ACTIVE_REGIONS, nie Testregionen. Gemessen 11.10.2026: Bau eines Tages 8 s,
// Pruefung eines unveraenderten Tages 0,2 s. Wirft nie.
const ROLLUP_TABLES = ['tft_daily_comp_matchups_all', 'tft_comp_matchups_all_days'];

async function runMatchupRollup(targetDay) {
  let dbUrl;
  try {
    dbUrl = supabasePgUrl(process.env);
  } catch (err) {
    console.log(`    [rollup] skipped: ${err.message}`);
    return;
  }
  let client;
  try {
    client = await connectSupabaseClient({
      Client: pg.Client, connectionString: dbUrl, statementMs: 240_000, queryMs: 270_000, label: 'rollup',
      log: m => console.log(`    ${m}`),
    });
    await client.query('SET lock_timeout = 10000');
    const keepFrom = matchupKeepFrom(targetDay);
    let built = 0;
    for (const day of rollupDays(targetDay, keepFrom)) {
      const t0 = Date.now();
      try {
        const { rows } = await client.query(
          'select refresh_tft_comp_matchups_all($1, $2, $3) as r', [day, ACTIVE_REGIONS, keepFrom]);
        const r = rows[0]?.r ?? {};
        if (r.action === 'built') built++;
        console.log(`    [rollup] ${day} ${r.action ?? '?'}${r.rows != null ? ` ${r.rows} rows` : ''} (${Date.now() - t0}ms)`);
      } catch (err) {
        console.log(`    [rollup] ${day} ERR ${err.code || ''} ${err.message}`);
      }
    }
    if (built > 0) {
      for (const table of ROLLUP_TABLES) {
        const t0 = Date.now();
        try {
          // table names come from the hardcoded constant above, not user input.
          await client.query(`VACUUM (ANALYZE) ${table}`);
          console.log(`    [rollup] vacuum ${table} OK (${Date.now() - t0}ms)`);
        } catch (err) {
          console.log(`    [rollup] vacuum ${table} ERR ${err.code || ''} ${err.message}`);
        }
      }
    }
  } catch (err) {
    console.log(`    [rollup] skipped: ${err.code || ''} ${err.message}`);
  } finally {
    if (client) { try { await client.end(); } catch { /* ignore */ } }
  }
}

// timeoutMs: das Kind wird nach Ablauf beendet (SIGTERM) und gilt als
// fehlgeschlagen. Ohne Angabe kein Limit (Sammler wie bisher).
function runChild(cmd, cmdArgs, label, { env, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const proc = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
    let killed = false;
    const timer = timeoutMs ? setTimeout(() => { killed = true; proc.kill('SIGTERM'); }, timeoutMs) : null;
    const onLine = (chunk) => {
      const lines = chunk.toString('utf8').split('\n').filter(Boolean);
      for (const line of lines) console.log(`[${label}] ${line}`);
    };
    proc.stdout.on('data', onLine);
    proc.stderr.on('data', onLine);
    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(new Error(`${label} could not start: ${err.message}`));
    });
    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
      if (killed) reject(new Error(`${label} killed after ${elapsed}s (limit ${Math.round(timeoutMs / 1000)}s)`));
      else if (code === 0) resolve({ label, elapsed });
      else reject(Object.assign(new Error(`${label} exited ${code} after ${elapsed}s`), { exitCode: code }));
    });
  });
}

// tft-set.json wie der Sammler lesen (3 Versuche, 2 s Abstand — ein Deploy kann
// die Datei gerade ersetzen). Gibt das Ergebnis von crawlPatch zurueck.
async function crawlLabelFor(day) {
  const file = resolve(__dirname, '..', 'public/tft-set.json');
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const meta = JSON.parse(readFileSync(file, 'utf8'));
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) return crawlPatch(day, meta);
      lastErr = new Error('kein JSON-Objekt');
    } catch (err) { lastErr = err; }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
  }
  return { set: null, patch: null, warnings: [], error: `tft-set.json nicht lesbar: ${lastErr?.message}` };
}

// ── Comp-Katalog (0101) ─────────────────────────────────────────────────────
// Je Zieltag nach dessen Patch (Regel in catalogCollectOn).
const catalogCollectFor = patch => catalogCollectOn({
  collect: process.env.COMP_CATALOG_COLLECT,
  fromPatch: process.env.COMP_CATALOG_COLLECT_FROM_PATCH,
  patch,
});
const CATALOG_BUILD = process.env.COMP_CATALOG_BUILD !== '0';
// Helden-Comps (User 06.12.2026): neue Versionen bekommen sie, die Kinder legen
// Helden-Bretter um. Aus (Standard) → nichts davon.
const HERO_COLLECT = process.env.COMP_HERO_COLLECT === '1';
const heroesFor = set => (HERO_COLLECT ? heroIdsFor(set) : null);
// Bau-Fassung (User 12.12.2026): COMP_CATALOG_FASSUNG=2 baut und waehlt Kataloge
// nach dem MetaTFT-Verfahren aus den Explorer-Tagesdateien; leer/1 = Core-Regel.
const FASSUNG = catalogFassung(process.env);
// Ein Bau je (Set, Familie, Tage) und Lauf: wiederholt resolveCatalogDay den
// Tagesentscheid nach einem Datenbankfehler, baut er nicht noch einmal
// (architect 12.12.2026, A4 — ein Bau dauert Minuten).
const builtV2 = new Map();
const buildV2For = set => (o) => {
  const k = JSON.stringify([set, o.family, o.days]);
  if (!builtV2.has(k)) {
    builtV2.set(k, buildCatalogFromFeed({ ...o, set, isUnit: unitCheckForSet(set), log: msg => console.log(`    ${msg}`) })
      .then(r => { if (!r?.catalog) builtV2.delete(k); return r; }));
  }
  return builtV2.get(k);
};

async function withCatalogStore(fn) {
  // Grenzen auf unserer Seite (pg-url.mjs): error-Listener (ein abgerissener
  // Socket beendete sonst den ganzen Treiber), query_timeout, keepAlive.
  const client = await connectSupabaseClient({
    Client: pg.Client, connectionString: supabasePgUrl(process.env), statementMs: 240_000, queryMs: 270_000,
    label: 'comp-catalog', log: m => console.error(`    ${m}`),
  });
  try {
    return await fn(createCatalogStore(client));
  } finally {
    await client.end().catch(() => {});
  }
}

function writeCatalogFile(path, body) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(body));
  renameSync(tmp, path);
}

// Tagesentscheid unter der Sperre. Steht er schon in der Cursor-Datei, gilt er
// weiter (alle Regionen eines Tages gleich). Wirft nie: jeder Fehler → klassisch.
async function prepareCatalogDay(targetDay, label, cursor) {
  const classic = reason => ({ decision: { mode: 'classic', reason, set: label.set, patch: label.patch }, args: [], file: null });
  const collect = catalogCollectFor(label.patch);
  if (collect.reason === 'from-patch-invalid') {
    console.error(`    [comp-catalog] COMP_CATALOG_COLLECT_FROM_PATCH=${JSON.stringify(process.env.COMP_CATALOG_COLLECT_FROM_PATCH)} ungueltig (erwartet z. B. 18.5) — klassisch`);
  }
  if (FASSUNG.reason === 'invalid') {
    console.error(`    [comp-catalog] COMP_CATALOG_FASSUNG=${JSON.stringify(process.env.COMP_CATALOG_FASSUNG)} ungueltig (erwartet 1 oder 2) — Fassung 1`);
  }
  if (label.error) return classic('no-label');
  try {
    // Regeln (lokale Datei, Wiederholung, Zurueckstellen, Vortages-Datei):
    // resolveCatalogDay in scripts/lib/comp-catalog-day.mjs (Vorfall 09.12.2026).
    const res = await resolveCatalogDay({
      day: targetDay, set: label.set, patch: label.patch,
      cursorDecision: cursor.catalogDecision, deferral: cursor.catalogDeferral,
      readFile: readCatalogFileOf,
      loadById: id => withCatalogStore(store => store.versionById(id)),
      decide: () => withCatalogStore(store => decideDay({
        day: targetDay, set: label.set, patch: label.patch, switchOn: collect.on, store,
        isUnit: unitCheckForSet(label.set), heroes: heroesFor(label.set), log: msg => console.log(`    ${msg}`),
        rulesVersion: FASSUNG.rulesVersion, buildV2: buildV2For(label.set),
      })),
      log: msg => console.log(`    ${msg}`),
      warn: msg => console.error(`    ${msg}`),
      rulesVersion: FASSUNG.rulesVersion,
    });
    if (res.kind === 'defer') return { defer: res };
    return applyCatalogDecision(targetDay, cursor, res);
  } catch (err) {
    // Nur Programmfehler landen hier (Datenbank-Fehler faengt resolveCatalogDay).
    console.error(`    [comp-catalog] Tagesentscheid fehlgeschlagen: ${err.message} — klassisch`);
    return classic('error');
  }
}

const catalogFileOf = day => `${CURSOR_DIR}/comp-catalog-${day}.json`;

// Lokale Katalog-Datei eines Tages; null, wenn sie fehlt oder kaputt ist.
function readCatalogFileOf(day) {
  try { return JSON.parse(readFileSync(catalogFileOf(day), 'utf8')); } catch { return null; }
}

// Entscheid uebernehmen: ggf. im Cursor speichern, Katalog-Datei fuer die Kinder schreiben.
function applyCatalogDecision(targetDay, cursor, res) {
  const decision = res.save ? setCatalogDecision(cursor, res.decision) : res.decision;
  console.log(`    [comp-catalog] ${targetDay}: ${decision.mode}${decision.catalogId ? ` (Katalog ${decision.catalogId})` : ''}, Grund ${decision.reason}`);
  if (decision.mode !== 'catalog') return { decision, args: [], file: null };
  const file = catalogFileOf(targetDay);
  const body = catalogFileBody({ day: targetDay, decision: { ...decision, catalog: res.catalog }, heroes: HERO_COLLECT });
  writeCatalogFile(file, body);
  return { decision, args: ['--catalog', file], file, body };
}

// Nach der Schleife (nach der Umbenennung, vor Sperre/Publisher): Version D an
// klassischen Tagen fortschreiben. Wirft nie.
async function runCatalogAfterLoop(targetDay, label, decision) {
  if (!CATALOG_BUILD || label.error) return;
  try {
    const res = await withCatalogStore(async store => {
      const patch = (await store.dayPatch(label.set, targetDay)) ?? label.patch;
      return buildAfterLoop({
        day: targetDay, set: label.set, patch, decision, store,
        isUnit: unitCheckForSet(label.set), heroes: heroesFor(label.set), log: msg => console.log(`    ${msg}`),
        rulesVersion: FASSUNG.rulesVersion, buildV2: buildV2For(label.set),
      });
    });
    if (!res.built) console.log(`    [comp-catalog] nach dem Lauf keine neue Version (${res.reason})`);
  } catch (err) {
    console.error(`    [comp-catalog] Version nach dem Lauf fehlgeschlagen: ${err.message}`);
  }
}

// Schluss-Umbenennung als Kind. Gibt die Zahl der umbenannten Tage zurueck;
// wirft nie — sie aendert den Exit-Code des Treibers nicht.
async function runFinalRelabel(targetDay, label) {
  const runId = `crawl-${targetDay}.${process.pid}.${Date.now()}`;
  console.log(`\n[relabel] start (${targetDay} = ${label.patch}, run ${runId})`);
  try {
    await runChild('node', relabelChildArgs({ runId, day: targetDay, patch: label.patch }), 'relabel', {
      env: { ...process.env, [LOCK_OWNER_ENV]: String(process.pid) },
      timeoutMs: RELABEL_TIMEOUT_MS,
    });
  } catch (err) {
    console.error(`[relabel] FAILED: ${err.message}`);
  }
  // Auch nach einem Abbruch zaehlen die Tage, die schon umbenannt sind.
  let text;
  try {
    text = readFileSync(join(defaultStateDir(), STATUS_FILE), 'utf8');
  } catch (err) {
    console.error(`[relabel] Statusdatei nicht lesbar: ${err.message}`);
    return 0;
  }
  const s = readRelabelStatus(text, runId);
  if (!s.ok) {
    console.error(`[relabel] ${s.reason}`);
    return 0;
  }
  console.log(`[relabel] ${s.state}, ${s.changedDays.length} day(s) relabeled${s.changedDays.length ? `: ${s.changedDays.join(',')}` : ''}`);
  return s.changedDays.length;
}

// The non-resumable rolling path (mode=today): crawl each region with its own
// per-child rolling window. No cursor, no lock — unchanged legacy behavior.
async function runTodayMode() {
  console.log(`=== crawl-allranks-all-regions (sequential) — mode=today ===`);
  let done = 0, failed = 0;
  for (const region of regions) {
    console.log(`\n[${region}] start`);
    try {
      const { elapsed } = await runChild('node', ['scripts/collect-tft-allranks.mjs', '--region', region, '--no-json', '--mode', 'today'], region);
      console.log(`[${region}] done in ${elapsed}s`); done++;
      await revalidateEdge(STATS_EDGE_PATHS, [], { label: `${region}/revalidate` });
    } catch (err) { console.error(`[${region}] FAILED: ${err.message}`); failed++; }
  }
  console.log(`\n=== complete — ${done} done, ${failed} failed ===`);
  finishRevalidateRun('revalidate/today', 'stats');
  if (failed > 0 && failed >= Math.ceil(regions.length / 2)) process.exit(1);
}

// Nachtlauf (auto / resume-gaps) trifft eine belegte Sperre: Vorfahrt anmelden
// und warten. Ein Stueck bricht nach der Meldung ab; ein anderer Nachtlauf oder
// Backfill haelt die Sperre laenger — nach WANT_WAIT_MS bleibt es beim No-Op
// wie bisher (Cursor wird unten gesaet, --resume-gaps holt nach).
async function waitWithPriority() {
  if (MODE !== 'auto' || DAY_OVERRIDE) return false;
  // Der Waechter startet --resume-gaps mehrmals am Tag, meist ohne Luecke —
  // dann kein laufendes Stueck abbrechen (Auswahl unter der Sperre bleibt).
  if (RESUME_GAPS && !selectGapDay(new Date())) return false;
  announceWant(LOCK_PATH);
  console.log('[lock] Sperre belegt — Vorfahrt angemeldet, warte bis zu 30 min');
  const got = await blockAcquire(LOCK_PATH, {
    timeoutMs: WANT_WAIT_MS,
    onWait: (s) => { if (s > 0 && s % 300 < 5) console.log(`    warte auf die Sperre (${s}s)…`); },
  });
  clearWant(LOCK_PATH);
  if (got) console.log('[lock] Sperre frei — weiter');
  return got;
}

// Rohspiel-Ablage: aelter als STORE_KEEP_DAYS Sammeltage weg (tft-match-store.mjs).
// Nur unter der Sperre des Tageslaufs aufrufen. Fehler kosten nur Platz.
function pruneOldStoreDays(now = new Date()) {
  try {
    const removed = pruneStore(storeRoot(), recentDays(currentWindowDay(now), STORE_KEEP_DAYS));
    if (removed.length) console.log(`    [store] alte Tage entfernt: ${removed.join(',')}`);
  } catch (err) {
    console.error(`    [store] Aufraeumen fehlgeschlagen: ${err.message}`);
  }
}

// ── 3-Stunden-Stueck (Teil 3) ───────────────────────────────────────────────
async function runSliceMode() {
  const now = new Date();
  const day = currentWindowDay(now);
  const sw = sliceSwitch(process.env, day);
  if (sw.mode === 'off') { console.log(`=== slice: aus (${sw.reason}) ===`); return; }
  if (sliceTooLate(now)) { console.log(`=== slice: Sammeltag ${day} endet in < 45 min — kein Stueck ===`); return; }
  if (!tryAcquire(LOCK_PATH)) { console.log('=== slice: Sperre belegt (Nachtlauf/Backfill/Stueck) — No-Op ==='); return; }
  lockHeld = true;
  if (wantPending(LOCK_PATH)) { console.log('=== slice: der Nachtlauf wartet — kein Stueck ==='); return; }

  const t0 = Date.now();
  const label = await crawlLabelFor(day);
  for (const w of label.warnings) console.log(`    [patch] ${w}`);
  if (label.error) { console.error(`=== slice: ${label.error} — kein Stueck ===`); return; }
  const root = resolve(__dirname, '..');
  const ready = bundleReady(root, Number(label.set));
  if (!ready.ok) { console.error(`=== slice: ${ready.why} — kein Stueck ===`); return; }
  pruneOldStoreDays(now);

  const shadow = sw.mode === 'shadow';
  const list = regionFilter ? regions : ACTIVE_REGIONS;
  const lanes = laneGroups(list);
  console.log(`=== slice ${day} (${sw.mode}) — set ${label.set}, ${label.patch} — ${lanes.map((l) => `${l.route}=${l.regions.join('+')}`).join(' | ')} ===`);

  let done = 0, failed = 0, yielded = false;
  await runLanes(lanes, async (region) => {
    console.log(`\n[${region}] Stueck start`);
    try {
      const res = await runChild('node', ['scripts/collect-tft-slice.mjs', '--region', region, '--day', day,
        '--set', String(label.set), '--patch', label.patch, ...(shadow ? ['--no-supabase'] : [])],
      region, { env: childEnv() });
      console.log(`[${region}] Stueck fertig in ${res.elapsed}s`);
      done++;
    } catch (err) {
      console.error(`[${region}] Stueck FAILED: ${err.message}`);
      failed++;
    }
  }, { shouldStop: () => { if (wantPending(LOCK_PATH)) yielded = true; return yielded; } });
  // Die Kinder brechen bei .want selbst ab und enden mit Exit 0 — hier zaehlen.
  if (wantPending(LOCK_PATH)) yielded = true;

  console.log(`\n=== slice ${day} fertig in ${((Date.now() - t0) / 60_000).toFixed(1)} min — ${done} Regionen, ${failed} Fehler${yielded ? ', dem Nachtlauf gewichen' : ''} ===`);
  if (shadow || done === 0 || yielded) return;
  await runMaintenanceVacuum(SLICE_VACUUM_TABLES);
  releaseLock(LOCK_PATH);
  lockHeld = false;
  triggerPublisher(`slice ${day}: ${done} Regionen`, { rerun: false });
}

async function main() {
  if (VACUUM_ONLY) { await runMaintenanceVacuum(); return; }
  if (MODE === 'slice') return runSliceMode();
  if (!RESUMABLE) return runTodayMode();

  // 1) Acquire the shared Riot-bucket lock.
  if (BLOCK_LOCK) {
    const got = await blockAcquire(LOCK_PATH, { onWait: (s) => console.log(`    waiting for daily-crawl lock (${s}s)…`) });
    if (!got) { console.error('[lock] timed out (30 min) waiting for the daily-crawl lock — aborting backfill'); process.exit(1); }
  } else if (!tryAcquire(LOCK_PATH) && !(await waitWithPriority())) {
    // Spur hinterlassen, BEVOR wir aussteigen. Bis 2026-09-01 stand hier ein
    // nacktes `return`: der Lauf verliess main(), ohne den Zieltag ueberhaupt
    // aufgeloest zu haben — kein Cursor, kein Eintrag, Exit 0. Genau so ist der
    // 2026-08-25 verlorengegangen (der 27.08.-Lauf traf um 00:03 die Sperre
    // eines noch laufenden Crawls), und weil kein Cursor fehlte, sah auch die
    // Luecken-Erkennung nichts: selectGapDay wertet die ABWESENHEIT einer Datei
    // zwischen zwei vorhandenen als Loch, und hier fehlte die Datei nicht als
    // Loch, sondern als Randfall am Fensterrand.
    //
    // Der leere Cursor ist die fehlende Spur: er heisst "fuer diesen Tag wurde
    // ein Lauf begonnen, keine Region ist fertig". Damit findet
    // `--resume-gaps` den Tag beim naechsten Durchgang und holt ihn nach.
    // startSeed ist resume-sicher (existiert der Cursor, bleibt er unangetastet),
    // deshalb ist der Aufruf ohne Sperre unbedenklich.
    //
    // NICHT fuer --resume-gaps: dort wird der Zieltag bewusst erst UNTER der
    // Sperre gewaehlt (TOCTOU, Audit HIGH-2), sonst wuerde ein Tag geseedet,
    // den der laufende Prozess gerade abschliesst.
    if (!RESUME_GAPS) {
      try {
        const skippedDay = resolveDailyTargetDay(new Date(), MODE, DAY_OVERRIDE);
        const seeded = startSeed(skippedDay);
        console.log(`[lock] another daily-crawl / resume / backfill holds the lock — skip (No-Op); `
          + `Cursor fuer ${skippedDay} hinterlegt (${seeded.completed.length}/${ACTIVE_REGIONS.length} Regionen fertig), `
          + `--resume-gaps holt den Tag nach`);
      } catch (err) {
        console.error(`[lock] Zieltag liess sich nicht seeden: ${err.message}`);
      }
    } else {
      console.log('[lock] another daily-crawl / resume / backfill holds the lock — skip (No-Op)');
    }
    return;
  }
  lockHeld = true;

  // 2) One-time migration of the legacy single-file cursor — under the lock so
  //    two starters can't race the rename/unlink. Audit MED-3.
  migrateLegacyCursor();

  // 3) Resolve the target day UNDER the lock. For --resume-gaps the gap is
  //    re-selected here (post-acquire) so a day another run just finished is not
  //    re-crawled — TOCTOU fix. Audit HIGH-2.
  let targetDay;
  if (RESUME_GAPS) {
    targetDay = selectGapDay(new Date());
    if (!targetDay) { console.log('=== resume-gaps: no incomplete day in window — nothing to do ==='); return; }
    console.log(`    resume-gaps: oldest incomplete day = ${targetDay}`);
  } else {
    targetDay = resolveDailyTargetDay(new Date(), MODE, DAY_OVERRIDE);
  }

  // 4) Prune old cursors (auto runs only, excluding the running day). Audit MED-4.
  if (MODE === 'auto' && !DAY_OVERRIDE) pruneOldCursors(new Date(), DEFAULT_K, targetDay);

  if (RESET_CURSOR) {
    try { unlinkSync(cursorPath(targetDay)); console.log(`    --reset-cursor: dropped ${targetDay} cursor`); } catch { /* none */ }
  }

  const t0 = Date.now();
  const cursor = startSeed(targetDay);
  const todo = (regionFilter ? regions : ACTIVE_REGIONS).filter((r) => !isSettled(cursor, r, DEFAULT_MAX_ATTEMPTS));
  console.log(`=== targetDay=${targetDay} | ${cursor.completed.length} done, ${todo.length} todo ===`);

  // Ein Name fuer alle Regionen dieses Laufs. Ohne Namen sammeln die Kinder wie
  // bisher mit eigener Rechnung (und brechen selbst ab, wenn sie keinen finden);
  // nur die Schluss-Umbenennung entfaellt.
  const label = await crawlLabelFor(targetDay);
  for (const w of label.warnings) console.log(`    [patch] ${w}`);
  if (label.error) console.error(`    [patch] ${label.error} — Kinder rechnen selbst, keine Umbenennung`);
  else console.log(`    patch label: set ${label.set}, ${label.patch}`);
  const labelArgs = label.error ? [] : ['--set', String(label.set), '--patch', label.patch];

  // "Schon vollstaendig" endet nicht mehr hier: die Schluss-Umbenennung laeuft
  // trotzdem (ein B-Patch kann nach dem Sammeln angekuendigt worden sein).
  if (todo.length === 0) console.log(`=== ${targetDay} already complete — nothing to crawl ===`);
  else console.log(`    regions to crawl: ${todo.join(',')}`);

  // Set-Wechsel: ohne Bundle des Sets klassifizieren die Kinder still mit leerer
  // Kosten-Map, und der Tag gilt trotzdem als erledigt (scripts/lib/tft-bundle-ready.mjs).
  // Deshalb warten, bis der Deploy die Datei bringt; sonst ohne Fehlversuch enden —
  // der Cursor ist gesaet, --resume-gaps (Waechter) holt den Tag nach.
  if (todo.length > 0) {
    const root = resolve(__dirname, '..');
    const bundleSet = label.error ? Number(loadCurrentSet(root)) : Number(label.set);
    if (Number.isInteger(bundleSet) && bundleSet > 0) {
      const ready = await waitForBundle(root, bundleSet, {
        log: (why, min) => { if (min % 10 === 0) console.log(`    [bundle] ${why} — warte (${min} min)`); },
      });
      if (!ready.ok) {
        console.error(`[bundle] ${ready.why} — nach ${BUNDLE_WAIT_MS / 3_600_000} h aufgegeben, kein Fehlversuch; `
          + '--resume-gaps holt den Tag nach');
        process.exit(1);
      }
      console.log(`    bundle: tft-assets-${bundleSet}.json, ${ready.champions} Units`);
    }
  }

  let catalogDay = todo.length > 0 ? await prepareCatalogDay(targetDay, label, cursor) : null;
  if (catalogDay?.defer) {
    // Datenbank fuer den Tagesentscheid nicht erreichbar: Lauf zurueckstellen
    // statt klassisch zu zaehlen (ein Tag, eine Zaehlart). Exit 75 gilt in den
    // Units als Erfolg (SuccessExitStatus), kein Fehlversuch; catchup und der
    // Waechter holen den Tag nach. Ohne speicherbaren Zaehler nie zurueckstellen.
    const { deferral, reason } = catalogDay.defer;
    cursor.catalogDeferral = deferral;
    if (writeCursor(cursor)) {
      console.error(`[comp-catalog] ${targetDay} zurueckgestellt (${deferral.count}/${DEFER_MAX}): ${reason}`
        + ' — kein Fehlversuch, catchup/Waechter holen den Tag nach');
      process.exit(DEFER_EXIT_CODE);
    }
    catalogDay = applyCatalogDecision(targetDay, cursor, catalogDayFallback({
      day: targetDay, set: label.set, patch: label.patch, readFile: readCatalogFileOf,
      why: `Zurueckstellung nicht speicherbar (${reason})`, warn: msg => console.error(`    ${msg}`),
      rulesVersion: FASSUNG.rulesVersion,
    }));
  }
  // Pro-Liste einmal fuer alle Regionen (10.12.2026, tft-pro-puuids.mjs): ein
  // Abruf statt 15, dieselbe Menge fuer den ganzen Tag, als Datei an die Kinder
  // (--pro-list). Gar keine Liste (Supabase weg, keine Datei ≤ 14 Tage): Lauf
  // zurueckstellen wie beim Katalog (Exit 75 = Erfolg, kein Fehlversuch); nach
  // DEFER_MAX laut ohne Pro-Liste weiter, damit eine stillgelegte Tabelle nie
  // die ganze Tagesstatistik anhaelt.
  let proListArgs = [];
  if (todo.length > 0) {
    const proFile = defaultProListFile();
    const pro = await loadProPuuids({ file: proFile, persist: true });
    console.log(`    ${proListLogLine(pro)}`);
    if (pro.status === 'db' || pro.status === 'file') {
      if (proFile) proListArgs = ['--pro-list', proFile];
      if (cursor.proListDeferral) { cursor.proListDeferral = null; writeCursor(cursor); }
    } else {
      const prev = cursor.proListDeferral;
      if (!prev || !(prev.count >= DEFER_MAX)) {
        cursor.proListDeferral = nextDeferral(prev, { now: Date.now(), reason: `pro-liste ${pro.status}` });
        if (writeCursor(cursor)) {
          console.error(`[pro-liste] ${targetDay} zurueckgestellt (${cursor.proListDeferral.count}/${DEFER_MAX}): ${pro.reason ?? pro.status}`
            + ' — kein Fehlversuch, catchup/Waechter holen den Tag nach');
          process.exit(DEFER_EXIT_CODE);
        }
      }
      console.error(`[pro-liste] OHNE Pro-Liste weiter (${pro.status}) — pro_pool fehlt fuer ${targetDay}`);
      proListArgs = ['--no-pro-list'];
    }
  }
  // Kind ohne gueltige Pro-Liste (Exit 4): kein Fehlversuch, Schleife endet,
  // Lauf endet mit 75 (catchup/Waechter holen nach).
  let proListStop = false;
  // Datei von den Sammlern abgelehnt (Exit 3): zaehlt auf denselben Zaehler.
  // Nach DEFER_MAX zaehlt resolveCatalogDay klassisch, statt endlos zu wiederholen.
  const noteCatalogRejected = () => {
    cursor.catalogDeferral = nextDeferral(cursor.catalogDeferral, { now: Date.now(), reason: 'catalog-rejected' });
    writeCursor(cursor);
  };
  const concurrency = crawlConcurrency(process.env);
  const childArgs = region => ['scripts/collect-tft-allranks.mjs', '--region', region, '--no-json', '--day', targetDay,
    ...labelArgs, ...(catalogDay?.args ?? []), ...proListArgs,
    ...(concurrency ? ['--concurrency', String(concurrency)] : []),
    ...(process.env.TFT_DETAIL_STORE === '1' ? ['--detail-store'] : [])];
  if (concurrency || process.env.TFT_DETAIL_STORE === '1') {
    console.log(`    Kinder: ${concurrency ?? 1} parallele Anfragen, Ablage ${process.env.TFT_DETAIL_STORE === '1' ? 'an' : 'aus'}`);
  }

  let done = 0, failed = 0;
  let catalogRetries = 0;
  let stopLoop = false;
  const crawlRegion = async (region) => {
    console.log(`\n[${region}] start`);
    try {
      let res;
      try {
        res = await runChild('node', childArgs(region), region, { env: childEnv() });
      } catch (err) {
        // Exit 3 = Katalog-Datei abgelehnt (kein Versuch): einmal neu schreiben
        // und wiederholen; beim zweiten Mal Schleife beenden, catchup holt nach.
        if (err.exitCode !== 3 || !catalogDay?.file) throw err;
        if (catalogRetries++ > 0) {
          console.error(`[${region}] Katalog-Datei erneut abgelehnt — Schleife endet ohne Fehlversuch`);
          if (!stopLoop) noteCatalogRejected();
          stopLoop = true;
          return;
        }
        console.error(`[${region}] Katalog-Datei abgelehnt — neu geschrieben, einmal wiederholt`);
        writeCatalogFile(catalogDay.file, catalogDay.body);
        try {
          res = await runChild('node', childArgs(region), region, { env: childEnv() });
        } catch (err2) {
          if (err2.exitCode === 3) {
            console.error(`[${region}] Katalog-Datei erneut abgelehnt — Schleife endet ohne Fehlversuch`);
            if (!stopLoop) noteCatalogRejected();
            stopLoop = true;
            return;
          }
          throw err2;
        }
      }
      console.log(`[${region}] done in ${res.elapsed}s`);
      done++;
      markCompleted(cursor, region); // exit-0 = done, persisted before revalidate
      await revalidateEdge(STATS_EDGE_PATHS, [], { label: `${region}/revalidate` });
    } catch (err) {
      if (err.exitCode === PRO_LIST_EXIT_CODE) {
        console.error(`[${region}] ohne Pro-Liste beendet — kein Fehlversuch, Schleife endet`);
        proListStop = true;
        stopLoop = true;
        return;
      }
      console.error(`[${region}] FAILED: ${err.message}`);
      failed++;
      recordAttempt(cursor, region); // ++ attempts; settled after MAX_ATTEMPTS
      // Aufgegeben: Stueck-Zeilen der Region duerfen nicht als Tageswert stehen
      // bleiben (logic-flow-critic 01.12.2026). Ohne Stuecke ein Lesezugriff.
      if (isSettled(cursor, region, DEFAULT_MAX_ATTEMPTS)) {
        try {
          await clearSliceDay({ region, day: targetDay, log: (m) => console.log(`[${region}]${m}`) });
        } catch (e) {
          console.error(`[${region}] Stueck-Zeilen nicht geraeumt: ${e.message}`);
        }
      }
    }
  };
  if (LANES && todo.length > 1) {
    const lanes = laneGroups(todo);
    console.log(`    Spuren: ${lanes.map((l) => `${l.route}=${l.regions.join('+')}`).join(' | ')}`);
    await runLanes(lanes, crawlRegion, { shouldStop: () => stopLoop });
  } else {
    for (const region of todo) {
      if (stopLoop) break;
      await crawlRegion(region);
    }
  }

  if (todo.length > 0) {
    console.log(`\n=== complete in ${((Date.now() - t0) / 60_000).toFixed(1)} min — ${done} done, ${failed} failed ===`);
    finishRevalidateRun(`revalidate/${targetDay}`, 'stats');
  }

  // Genau eine Schluss-Umbenennung je Lauf, noch unter der Sperre. Nie im
  // rollenden Lauf, beim Nachholen nur nach echter Arbeit.
  let relabelChanged = 0;
  if (shouldRunRelabel({ mode: MODE, resumeGaps: RESUME_GAPS, done }) && !label.error) {
    relabelChanged = await runFinalRelabel(targetDay, label);
  }

  // Publish only when this run actually crawled or relabeled something. Audit HIGH-1.
  // C1: VACUUM (ANALYZE) the just-upserted aggregates BEFORE the publisher —
  // warms the Supabase visibility map so the publisher's per-permutation RPC
  // fetches (and the next morning's user reads) hit fresh index-only-scans
  // instead of the cold-map heap-fetch degradation. Best-effort, never blocks.
  if (shouldPostCrawl({ done, relabelChanged })) {
    // Nach der Umbenennung (Patch aus der DB), vor VACUUM, Sperre und Publisher.
    // Gespeicherter Entscheid zuerst: ein ungespeicherter klassischer Rueckfall
    // dieses Laufs (Katalog fehlt, Programmfehler) darf an einem Katalog-Tag keine
    // neue Version bauen (09.12.2026: Version 72 aus einem Fehler-Lauf).
    await runCatalogAfterLoop(targetDay, label, cursor.catalogDecision ?? catalogDay?.decision ?? null);
    await runMaintenanceVacuum();
    await runMatchupRollup(targetDay);
    // Rohspiel-Ablage auch hier aufraeumen: mit TFT_DETAIL_STORE=1 schreibt der
    // Nachtlauf hinein, und ohne Stuecke (TFT_SLICES=off) raeumte sonst niemand.
    pruneOldStoreDays();
    // Ab hier wird nichts mehr bei Riot oder in die Tagestabellen geschrieben;
    // der Rest (Publisher, Explorer, Vertrag) soll den naechsten Lauf nicht aufhalten.
    releaseLock(LOCK_PATH);
    lockHeld = false;
    triggerPublisher(relabelChanged > 0 ? `${done} region(s) crawled, ${relabelChanged} day(s) relabeled` : 'work done this run');
    // Der Explorer liest die Patch-Namen aus denselben Tabellen.
    if (relabelChanged > 0) startUnit(EXPLORER_UNIT, 'explorer', `${relabelChanged} day(s) relabeled`);

    // Laufzeit-Vertrag: hat der Lauf wirklich Aggregate geschrieben? Nicht-fatal,
    // damit die Publisher-/OnSuccess-Kette intakt bleibt — der zentrale
    // check-contracts-Timer meldet einen Bruch hart. Siehe infra/contracts.json.
    // patch-axis prueft die Namen erst nach der Schluss-Umbenennung.
    await assertContracts([
      'daily-crawl/comp-stats',
      'daily-crawl/crawl-meta',
      'daily-crawl/unit-stats',
      'daily-crawl/unit-top-items',
      'daily-crawl/unit-builds',
      'daily-crawl/item-stats',
      'daily-crawl/trait-stats',
      'daily-crawl/comp-matchups',
      'daily-crawl/comp-matchups-all',
      'daily-crawl/comp-classic',
      'daily-crawl/comp-classic-bucket',
      'daily-crawl/patch-axis',
      // Zaehlart der letzten Tage einheitlich (gemischter Tag = rot), 09.12.2026.
      'daily-crawl/comp-catalog-days',
    ]).catch(err => console.error('[contract] Prüfung fehlgeschlagen:', err.message));
  }

  if (proListStop) {
    console.error(`[pro-liste] Schleife ohne Pro-Liste beendet — ${todo.length - done} Region(en) offen, Exit ${DEFER_EXIT_CODE}`);
    process.exit(DEFER_EXIT_CODE);
  }

  // Substantial failure -> exit 1 so even a manual chain wouldn't treat it as a
  // clean success; the failed regions stay un-settled for the next resume tick.
  // Die Umbenennung zaehlt hier nie mit (an diesem Exit-Code haengt OnSuccess).
  if (failed > 0 && failed >= Math.ceil(todo.length / 2)) {
    console.error(`[exit 1] ${failed}/${todo.length} regions failed`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => { console.error('FAIL:', err.message); process.exit(1); });
}

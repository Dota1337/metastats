#!/usr/bin/env node
/**
 * Rechnet die schweren Comp-Listen vorab und legt sie in
 * tft_comp_list_precomputed ab (Migration 0070, Plan D 2026-09-13).
 *
 * Warum: get_tft_comp_stats_list_v2 braucht fuer Region „alle" x breite
 * Rang-Gruppen bis 21 s. Besucher haben 8 s, der Publisher 20 s — beide
 * bekamen 502. Hier laeuft jede Abfrage direkt an der DB mit eigener
 * 120-s-Grenze, eine nach der anderen, und die Route liest nur noch das
 * fertige Ergebnis.
 *
 * Welche Kombinationen, und welches Tagesfenster, rechnet
 * compPrecomputeJobs() in app/lib/snapshot-matrix.ts — dieselbe Funktion,
 * mit der die Route ihr Fenster bestimmt. Deshalb nie hier nachbauen.
 *
 * Laeuft als ExecStartPre von metastats-snapshot-publisher.service, damit
 * die Snapshots danach die frischen Listen sehen. Ein Fehler hier blockiert
 * den Publisher nicht; die Route rechnet dann live.
 *
 * Volle Tage (Migration 0095): der Endtag E (letzter Tag, den alle lebenden
 * Regionen geliefert haben) wird hier EINMAL gepinnt, jede Liste unter
 * window_end abgelegt und E per data-end-handoff.mjs an den Publisher derselben
 * Unit weitergereicht. Die Vortags-Generation bleibt beim Aufraeumen stehen:
 * bis der Publisher sein neues Manifest schreibt (~1,5 h), lesen Besucher noch
 * mit dem alten Endtag.
 *
 * Seit 0108 (Plan 2026-10-29) in derselben Schleife und mit demselben Endtag
 * auch die Item-Listen (tft_item_list_precomputed, gleiche Fenster) und fuer
 * die Region-Gruppen West/Asien Comps + Items in den schweren Fenstern
 * (precomputeCovers in snapshot-matrix.ts). Reihenfolge: Comps alle → Items
 * alle → Gruppen, jede Tabelle als zusammenhaengender Block (warmer Cache).
 * Fehler zaehlt jede Tabelle selbst, aufgeraeumt wird je Tabelle. Bremse:
 * Gesamtfrist PRECOMPUTE_BUDGET_MIN (Standard 70, bis 10.12. 75) und Abbruch nach 3
 * Zeitueberschreitungen in Folge — der Rest faellt dann auf die Live-Abfrage.
 * Seit 10.12.2026 (lib/precompute-plan.mjs): Items zuerst, schwere Comps
 * zuletzt; ein ausgefallenes Fenster ueberspringt nur die Fenster, die es
 * enthalten; nach verlorener Verbindung einmal neu verbinden und die alte
 * Abfrage auf dem Server abbrechen, nach einem DB-Neustart anhalten.
 * Notschalter: PRECOMPUTE_ITEMS=0, PRECOMPUTE_REGION_GROUPS=0, PRECOMPUTE_RECONNECT=0.
 *
 * Seit 11.12.2026 (Plan in .claude/plan-current.md, Migration 0133): die
 * Comp-Listen rechnet die Box auf einer Kopie der Comp-Tagesdaten
 * (lib/box-comp-copy.mjs, Schema supa_copy) mit wortgleichen Funktionen;
 * Supabase liefert nur noch die geaenderten Region×Tage und nimmt das fertige
 * Ergebnis an (strikt nacheinander, Pause nach grossen Zeilen). Anlass: sieben
 * Supabase-Abstuerze 05.–11.12., alle mitten in einer grossen Comp-Liste.
 * Items bleiben auf Supabase. Geht der Box-Weg nicht (Schema fehlt, Funktionen
 * oder Spalten weichen ab, Box-DB weg, Kopie unvollstaendig): Comps wie vorher
 * auf Supabase, aber im Schonmodus — die schweren Fenster behalten den Vortag
 * (User 11.12.2026). Notschalter PRECOMPUTE_ON_BOX=0: alles wie vor dem Umbau.
 *
 * Aufruf: node scripts/precompute-comp-windows.mjs [--only <patchKey|current>] [--kinds comps,items,groups] [--end <YYYY-MM-DD>] [--dry-run] [--force]
 *         [--resync] (Box-Kopie im Fenster ganz neu) [--box-sync-only] (nur abgleichen, Erstbefuellung)
 *         [--box-probe] (Probe: Box rechnet, Vergleich mit Supabase, schreibt keine Listen)
 */

import { readFileSync, readdirSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import {
  compPrecomputeJobs,
  precomputeCovers,
  establishedPatches,
  previousPatchOf,
  listKey,
  fullDayComplete,
  pickPartialDay,
  addDays,
  COMP_PRECOMPUTE_MIN_GAMES,
  META_PULSE_COMPLETE_LOOKBACK_DAYS,
  PRECOMPUTE_GROUP_TARGETS,
  NET_MAX_AGE_DAYS,
} from '../app/lib/snapshot-matrix.generated.mjs';
import { ACTIVE_REGIONS, ACTIVE_REGIONS_WEST, ACTIVE_REGIONS_ASIA } from './lib/active-regions.mjs';
import { CURRENT_SET } from './lib/current-set.mjs';
import {
  supabasePgUrl, supabaseClientOptions, guardPgClient, applySessionLimits,
} from './lib/pg-url.mjs';
import {
  orderWork, runWork, tagged, isConnectionLost, isHeavyJob, HEAVY_BUCKETS,
} from './lib/precompute-plan.mjs';
import {
  compRowsSql, compTotalsSql, BOX_ROWS_SQL, BOX_TOTALS_SQL, boxValues,
} from './lib/precompute-sql.mjs';
import {
  checkBoxGuard, lockBox, syncBoxCopy, boxSessionSql, getMeta, setMeta, DEFAULT_WRITE_LOCK,
} from './lib/box-comp-copy.mjs';
import { isLocalPg } from './lib/tft-set-rank-seeds.mjs';
import { isIsoDay, writeDataEndHandoff } from './lib/data-end-handoff.mjs';
import { BOX_ENV_FILE, fillProcessEnv } from './lib/env-file.mjs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
const endIdx = args.indexOf('--end');
const END_ARG = endIdx >= 0 ? args[endIdx + 1] : null;
if (END_ARG != null && !isIsoDay(END_ARG)) {
  console.error(`[precompute] --end erwartet YYYY-MM-DD, nicht ${END_ARG}`);
  process.exit(2);
}
// --force: laufenden Patch immer neu rechnen, auch wenn er bestaetigt werden koennte
// (z. B. nach einer Reklassifizierung, die keine Spielzahl aendert).
const FORCE = args.includes('--force');
const RESYNC = args.includes('--resync');
const BOX_SYNC_ONLY = args.includes('--box-sync-only');
const BOX_PROBE = args.includes('--box-probe');
// --kinds: Teil-Lauf von Hand (comps = Comps alle, items = Items alle,
// groups = West/Asien). Ohne Angabe alle drei; Teil-Laeufe raeumen nicht auf.
const kindsIdx = args.indexOf('--kinds');
const KINDS_ARG = kindsIdx >= 0 ? new Set(String(args[kindsIdx + 1] ?? '').split(',').filter(Boolean)) : null;
if (KINDS_ARG && [...KINDS_ARG].some(k => !['comps', 'items', 'groups'].includes(k))) {
  console.error(`[precompute] --kinds erwartet comps,items,groups, nicht ${args[kindsIdx + 1]}`);
  process.exit(2);
}
// Erzwungener Neubau beendeter Patches, auch wenn die Spielzahl gleich blieb.
const REBUILD_AFTER_MS = 6 * 24 * 3600 * 1000;
// Bremse (Lehre 01.10.: wiederholte kalte Abfragen legten die DB lahm).
// 70 min (bis 10.12. 75): Frist + schwerster Job + eine Wiederherstellung bleiben
// mit Abstand unter den 90 min der Unit (Waechter in lib/precompute-plan.test.mjs).
const BUDGET_MS = (Number(process.env.PRECOMPUTE_BUDGET_MIN) || 70) * 60_000;
// Neu verbinden nach verlorener Verbindung (lib/precompute-plan.mjs). Ohne die
// Client-Grenzen (PG_CLIENT_TIMEOUTS=0) gibt es keinen Lese-Abbruch — dann wie bisher.
const RECONNECT_ON = process.env.PRECOMPUTE_RECONNECT !== '0' && process.env.PG_CLIENT_TIMEOUTS !== '0';
const RUN_ID = randomUUID().slice(0, 8);

// Je Sorte: Zieltabelle, jsonb-Spalte, Schwelle und die Abfrage, deren Zeilen
// unveraendert abgelegt werden. Parameter wie im INSERT unten ($8 = Schwelle,
// $9 Regionen, $10 Raenge, $11 p_days, $12 Patch, $15 Endtag).
const KINDS = {
  comps: {
    table: 'tft_comp_list_precomputed',
    rowsCol: 'comp_rows',
    minGames: COMP_PRECOMPUTE_MIN_GAMES,
    // Benannte Argumente: v2 hat vor p_end_day noch p_min_share/p_min_cap.
    // p_end_day null = altes Fenster (bis heute, ohne Obergrenze).
    // Je Comp nur die Units, die die Liste liest (10.12.2026, lib/comp-list-trim.mjs):
    // die Zeilen gehen nur einzeln durch listBoard, nie zusammengelegt.
    // Seit 11.12.2026 fest sortiert (games desc, cluster_key) und aus derselben
    // Quelle wie der Box-Weg (lib/precompute-sql.mjs).
    rowsSql: compRowsSql({ regions: '$9', buckets: '$10', days: '$11', patch: '$12', set: '$2', minGames: '$8', endDay: '$15' }),
    // Spiele und Platzierungen ALLER Cluster ab dem ersten Spiel (0130): die Liste
    // summiert daraus ganze Comps. Nur, wenn die Spalte schon da ist (totalsOn).
    totalsSql: compTotalsSql({ regions: '$7', buckets: '$8', days: '$9', patch: '$10', set: '$2', endDay: '$11' }),
  },
  items: {
    table: 'tft_item_list_precomputed',
    rowsCol: 'item_rows',
    // Die Item-RPC kennt keine Schwelle; 0 haelt precomputedEntryUsable passend.
    minGames: 0,
    rowsSql: `coalesce((select jsonb_agg(to_jsonb(v))
                          from get_tft_item_stats_list(
                                 p_regions => $9::text[], p_buckets => $10::text[], p_days => $11::int,
                                 p_patch => $12::text, p_set => $2::int,
                                 p_end_day => $15::date) v), '[]'::jsonb)`,
  },
};

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

// Nur Supabase: auf der Box zeigt DATABASE_URL auf die Hetzner-PG, die die
// Tagestabellen nicht hat. supabasePgUrl prueft den Host und kodiert das Passwort.
let DB_URL;
try {
  DB_URL = supabasePgUrl(process.env);
} catch (err) {
  console.error(`[precompute] ${err.message}`);
  process.exit(1);
}

// Prozesse, die tft_daily_comp_stats schreiben. Laeuft einer davon, darf eine
// Liste weder bestaetigt noch als bestaetigbar markiert werden: der Writer
// schreibt crawl_meta VOR comp_stats (tft-supabase-writer.mjs), der
// Fingerabdruck liefe den Daten also voraus. Ohne /proc (nicht Linux) gilt
// "aktiv" — dann wird wie frueher immer gerechnet.
const WRITER_SCRIPTS = ['collect-tft-allranks', 'collect-tft-slice', 'recount-comp-day', 'import-tft-json-to-supabase', 'relabel-tft-bpatch'];
function statsWriterActive() {
  let pids;
  try { pids = readdirSync('/proc').filter(d => /^\d+$/.test(d)); } catch { return true; }
  for (const pid of pids) {
    let cmd;
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
    if (WRITER_SCRIPTS.some(w => cmd.includes(w))) return true;
  }
  return false;
}

// Grenzen je Abfrage (pg-url.mjs, Vorfall 07.–09.12.2026: der Lauf hing 2741 min
// und 7 h still auf einer offenen Verbindung). 180 s statt bisher 120 s: die
// Pooler-Option wurde verworfen, es galt der Server-Standard 2 min, und der
// schnitt seit 06.12. die schweren Fenster ueber alle Regionen ab (Jobs bis
// 134 s, zwei „statement timeout“ am 06.12.). query_timeout darueber, seit
// 10.12. 240 s statt 210 s: 60 s Abstand, damit ein spaeter Abbruch des
// Servers noch ankommt und die Verbindung nutzbar bleibt.
const STATEMENT_MS = 180_000;
const QUERY_MS = 240_000;
// Frist je Abfrage beim Verbinden (SET der Grenzen, Kennung der Verbindung).
const CONNECT_QUERY_MS = 20_000;
// Nach einem erkannten DB-Neustart: Marker (tmpfs, ReadWritePaths der Unit);
// solange er juenger als 24 h ist, rechnet die Vorab-Rechnung die schweren
// Comp-Fenster nicht — 3 von 5 Abstuerzen 05.–10.12. fielen mitten in eine
// ihrer schweren Listen (07.12. 10:12, 10.12. 10:32 und 12:39 MEZ).
// Der Herausgeber uebernimmt fuer diese Listen dann den Stand des Vortags.
const CRASH_MARKER = process.env.PRECOMPUTE_CRASH_MARKER || '/run/lock/metastats-precompute-db-restart';
const CRASH_PAUSE_MS = 24 * 3600 * 1000;

// Marker mit dem Zeitpunkt des Neustarts (nicht dem Zeitpunkt der Entdeckung):
// die 24 h zaehlen ab dem Absturz. Ein juengerer Marker bleibt stehen.
function markCrash(atMs, why) {
  try {
    let prev = 0;
    try { prev = statSync(CRASH_MARKER).mtimeMs; } catch { /* keiner */ }
    if (prev >= atMs) return;
    writeFileSync(CRASH_MARKER, `${new Date(atMs).toISOString()} ${why}\n`);
    utimesSync(CRASH_MARKER, atMs / 1000, atMs / 1000);
  } catch (e) {
    console.error(`[precompute] Marker ${CRASH_MARKER} nicht geschrieben: ${e.message}`);
  }
}

// Box-Weg (Plan 11.12.2026). Auf der Box zeigt DATABASE_URL auf die eigene
// Datenbank; anderswo (Workstation, CI) gibt es keinen Box-Weg.
const BOX_ON = process.env.PRECOMPUTE_ON_BOX !== '0';
const BOX_URL = isLocalPg(process.env.DATABASE_URL) ? process.env.DATABASE_URL : null;
// Ein schweres Fenster auf der Box: Messung in der Probe; 15 min Grenze je
// Anweisung, Client-Frist 1 min darueber.
const BOX_STATEMENT_MS = 15 * 60_000;
const BOX_QUERY_MS = BOX_STATEMENT_MS + 60_000;
// Abgleich im Regel-Lauf hoechstens 15 min (Rest der 70-min-Frist rechnet).
const BOX_SYNC_BUDGET_MS = 15 * 60_000;
// Hochladen nach Supabase: nach Zeilen ueber 10 MB kurz Luft lassen (perf
// 11.12.: Einlesen einer ~22-MB-Zeile kostet dort ~330 MB Speicher); nach einem
// Neustart in den letzten 24 h laenger und nach jeder Liste.
const UPLOAD_BIG_BYTES = 10 * 1024 * 1024;
const PROBE_LIGHT_MAX = 8;

async function connectBox(onLost) {
  const client = new pg.Client({
    connectionString: BOX_URL,
    connectionTimeoutMillis: 10_000,
    query_timeout: BOX_QUERY_MS,
    application_name: 'precompute-box',
  });
  client.on('error', e => onLost(e));
  try {
    await client.connect();
    for (const sql of boxSessionSql({ statementMs: BOX_STATEMENT_MS })) await client.query(sql);
  } catch (e) {
    await client.end().catch(() => {});
    throw e;
  }
  return client;
}

// Eine Verbindung samt Merkern: lost (guardPgClient meldet Verlust), pid und
// Startzeit des Servers (Neustart-Erkennung, gezielter Abbruch der alten Abfrage).
async function connectDb() {
  const conn = { client: null, lost: false, pid: null, serverStart: null, upS: null, role: null, statementTimeout: null };
  conn.client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: DB_URL,
    statementMs: STATEMENT_MS,
    queryMs: QUERY_MS,
    connectionTimeoutMillis: 20_000,
  })), { label: 'precompute', onLost: () => { conn.lost = true; } });
  try {
    await conn.client.connect();
    await applySessionLimits(conn.client, { statementMs: STATEMENT_MS, queryMs: CONNECT_QUERY_MS });
    // Neustart-Erkennung: Start des Hauptprozesses UND des Checkpointers — nach
    // einem Absturz nur eines Prozesses (restart_after_crash = on) bleibt der
    // erste gleich, der zweite nicht (logic-flow-critic N1, 10.12.2026).
    const { rows: [s] } = await conn.client.query({
      text: `select pg_backend_pid() as pid, pg_postmaster_start_time()::text as server_start,
                    (select backend_start::text from pg_stat_activity
                      where backend_type = 'checkpointer' limit 1) as checkpointer_start,
                    current_user as role, current_setting('statement_timeout') as statement_timeout,
                    extract(epoch from now() - greatest(pg_postmaster_start_time(),
                      coalesce((select backend_start from pg_stat_activity
                                 where backend_type = 'checkpointer' limit 1), pg_postmaster_start_time())))::int as up_s`,
      query_timeout: CONNECT_QUERY_MS,
    });
    conn.pid = s.pid;
    conn.serverStart = `${s.server_start} / ${s.checkpointer_start ?? '-'}`;
    conn.role = s.role;
    conn.statementTimeout = s.statement_timeout;
    conn.upS = s.up_s == null ? null : Number(s.up_s);
  } catch (e) {
    await conn.client.end().catch(() => {});
    throw e;
  }
  return conn;
}
let conn = null;

// Beenden ohne Haengen: end() auf einer schon schliessenden Verbindung wartet
// sonst evtl. auf ein Ereignis, das nie mehr kommt.
function closeConn(c) {
  if (!c) return Promise.resolve();
  return Promise.race([c.client.end().catch(() => {}), sleep(5_000)]);
}

// --- Box-Weg (Plan 11.12.2026) -------------------------------------------------

function closeBox(use) {
  if (!use?.client) return Promise.resolve();
  const c = use.client;
  use.client = null;
  return Promise.race([c.end().catch(() => {}), sleep(5_000)]);
}

// Abfrage auf der Box. Fehler tragen e.box; eine verlorene Verbindung setzt
// broken — ab dann rechnet der Lauf die Comps wie vorher im Schonmodus.
async function boxQueryOn(use, text, values) {
  try {
    return await use.client.query(text, values);
  } catch (e) {
    e.box = true;
    if (!use.broken && (use.lost || isConnectionLost(e))) {
      use.broken = true;
      console.error(`[precompute] Box-DB weg (${e.message}) — schwere Comp-Fenster ab jetzt im Schonmodus`);
    }
    throw e;
  }
}

// Startzeit von Supabase mit der des letzten Laufs vergleichen: so wird ein
// Absturz auch erkannt, wenn er zwischen zwei Laeufen oder beim gescheiterten
// Neuverbinden passierte (11.12. 10:00 UTC blieb so unvermerkt).
async function noteSupabaseStart(box) {
  if (!conn?.serverStart) return;
  const prev = await getMeta(box, 'supabase_start');
  if (prev && prev !== conn.serverStart) {
    console.error(`[precompute] Supabase ist seit dem letzten Lauf neu gestartet (vorher ${prev}, jetzt ${conn.serverStart})`);
    if (conn.upS != null && conn.upS * 1000 < CRASH_PAUSE_MS) markCrash(Date.now() - conn.upS * 1000, 'Neustart zwischen zwei Laeufen');
  }
  await setMeta(box, 'supabase_start', conn.serverStart);
}

// Waechter, Abgleich der Kopie fuer das Fenster aller festen Comp-Jobs.
// { ok, use, stale } oder { ok: false, why } (dann Schonmodus).
async function prepareBox({ ordered, dataEnd, budgetMs }) {
  const jobs = ordered.filter(w => w.kind === 'comps' && w.job.fullDay);
  if (!dataEnd || jobs.length === 0) return { ok: false, why: 'kein Endtag (altes Fenster) — die Box rechnet nur feste Fenster' };
  // Dasselbe Fenster wie die Funktionen: day zwischen Endtag - (Tage - 1) und Endtag.
  const from = jobs.map(w => addDays(w.job.windowEnd, -(w.job.days - 1))).sort()[0];
  const to = jobs.map(w => w.job.windowEnd).sort().at(-1);
  const use = { client: null, broken: false, lost: false };
  try {
    use.client = await connectBox(e => {
      use.lost = true;
      use.broken = true;
      console.error(`[precompute] Box-Verbindung verloren: ${e.message}`);
    });
  } catch (e) {
    return { ok: false, why: `Box-DB nicht erreichbar: ${e.message}` };
  }
  const fail = async why => { await closeBox(use); return { ok: false, why }; };
  try {
    const guard = await checkBoxGuard({ supa: conn.client, box: use.client });
    if (!guard.installed) return await fail(guard.problems.join('; '));
    await noteSupabaseStart(use.client);
    if (guard.problems.length) return await fail(`Waechter: ${guard.problems.join('; ')}`);
    if (!(await lockBox(use.client))) return await fail('ein anderer Abgleich laeuft gerade');
    const t0 = Date.now();
    const s = await syncBoxCopy({
      supa: conn.client, box: use.client, from, to, force: RESYNC, budgetMs,
      prune: !ONLY && !KINDS_ARG, lockPath: process.env.TFT_WRITE_LOCK || DEFAULT_WRITE_LOCK,
      pauseMs: BOX_SYNC_ONLY ? 1_000 : 300, sleep, log: m => console.log(m),
    });
    console.log(`[precompute] Box-Kopie ${from}..${to}: ${s.regionDays} Region×Tage, ${s.copied} kopiert, ${s.dropped} entfernt, `
      + `${s.healChecked} nachgeprueft (${s.healMismatch} abweichend), ${s.busy} belegt, `
      + `${s.budgetSkipped} aus Zeitgruenden offen, ${Math.round((Date.now() - t0) / 1000)} s`);
    if (!s.ready) {
      return await fail(`Kopie unvollstaendig: ${s.missing.length} Region×Tage fehlen `
        + `(${s.missing.slice(0, 5).join(', ')}${s.missing.length > 5 ? ', …' : ''})`);
    }
    if (s.staleOld.length) {
      console.error(`[precompute] Box-Kopie: ${s.staleOld.length} Region×Tage mit altem Stand (Sammler schrieb) — `
        + 'die Listen werden gerechnet, aber nicht als bestaetigbar markiert');
    }
    return { ok: true, use, stale: s.staleOld.length > 0 };
  } catch (e) {
    return await fail(`Box-Abgleich gescheitert: ${e.message}`);
  }
}

// Probe vor dem Scharfschalten (Plan Abnahme 3): kleine Fenster auf Box UND
// Supabase rechnen und Byte fuer Byte vergleichen; schwere nur auf der Box,
// mit Zeit, gegen einen gespeicherten Stand als Menge. Schreibt nichts.
async function probeBox(ordered, use) {
  const md5 = t => createHash('md5').update(String(t ?? '')).digest('hex');
  const byKey = (a, b) => (String(a.cluster_key) < String(b.cluster_key) ? -1 : String(a.cluster_key) > String(b.cluster_key) ? 1 : 0);
  const asSet = t => JSON.stringify((JSON.parse(t ?? '[]') ?? []).slice().sort(byKey));
  const comps = ordered.filter(w => w.kind === 'comps' && w.job.fullDay);
  const light = comps
    .filter(w => w.region === 'all' && !HEAVY_BUCKETS.has(w.job.bucketLabel) && w.job.days <= 3)
    .slice(0, PROBE_LIGHT_MAX);
  const heavy = comps.filter(w => isHeavyJob(w));
  let same = 0;
  let diff = 0;
  let heavyMs = 0;
  for (const w of [...light, ...heavy]) {
    const j = w.job;
    const p = { regions: w.regions, tiers: [...j.tiers], days: j.days, patch: j.patchFilter, set: CURRENT_SET, endDay: j.windowEnd, minGames: KINDS.comps.minGames };
    const t0 = Date.now();
    const boxRows = (await use.client.query(BOX_ROWS_SQL, boxValues(p))).rows[0].rows;
    const boxTot = (await use.client.query(BOX_TOTALS_SQL, boxValues(p, { withMinGames: false }))).rows[0].totals;
    const ms = Date.now() - t0;
    let verdict;
    if (light.includes(w)) {
      const sr = (await conn.client.query(BOX_ROWS_SQL, boxValues(p))).rows[0].rows;
      const st = (await conn.client.query(BOX_TOTALS_SQL, boxValues(p, { withMinGames: false }))).rows[0].totals;
      const rowsOk = md5(sr) === md5(boxRows);
      const totOk = md5(st) === md5(boxTot);
      if (rowsOk && totOk) same++; else diff++;
      verdict = rowsOk && totOk
        ? 'gleich wie Supabase (Liste + Summen)'
        : `ABWEICHUNG: Liste ${rowsOk ? 'gleich' : 'anders'}, Summen ${totOk ? 'gleich' : 'anders'}`;
    } else {
      heavyMs += ms;
      const { rows } = await conn.client.query(
        `select comp_rows::text as rows from ${KINDS.comps.table}
          where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5 and window_end = $6::date`,
        [j.patchKey, CURRENT_SET, w.regionsKey, listKey(j.tiers), j.dataStart, j.windowEnd],
      );
      if (!rows.length) verdict = 'kein gespeicherter Stand zum Vergleich';
      else {
        const ok = asSet(rows[0].rows) === asSet(boxRows);
        if (ok) same++; else diff++;
        verdict = ok ? 'gleich wie gespeicherter Stand (als Menge)' : 'ABWEICHUNG zum gespeicherten Stand';
      }
    }
    console.log(`  probe ${w.label}: Box ${ms} ms, ${Math.round(Buffer.byteLength(boxRows) / 1024)} KB — ${verdict}`);
  }
  console.log(`[precompute] Probe: ${same} gleich, ${diff} abweichend; ${heavy.length} schwere Fenster auf der Box zusammen ${Math.round(heavyMs / 1000)} s`);
  return diff === 0 ? 0 : 1;
}

// Endtag E wie die Seite (resolveDataEnd fuer den Publisher): letzter Tag,
// den alle lebenden Regionen geliefert haben, ohne Wartezeit — der Lauf
// startet erst nach dem Crawl. null = altes Fenster (Notschalter
// FULL_DAY_WINDOW=0 oder crawl_meta nicht lesbar).
async function pinDataEnd(runStart) {
  if (process.env.FULL_DAY_WINDOW === '0') return null;
  if (END_ARG) return END_ARG;
  const today = runStart.toISOString().slice(0, 10);
  try {
    const { rows } = await conn.client.query(
      `select region, day::text as day, finished_at, set_number
         from tft_daily_crawl_meta
        where day >= $1::date and region = any($2::text[])`,
      [addDays(today, -(META_PULSE_COMPLETE_LOOKBACK_DAYS + 2)), ACTIVE_REGIONS],
    );
    const meta = rows.map(r => ({
      region: r.region,
      day: r.day,
      finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      set_number: r.set_number,
    }));
    // Wie der Leser (tft-supabase-reader.ts completeDayFromCrawlMeta): am
    // Set-Start zaehlen nur Regionen, die das laufende Set schon spielen.
    return fullDayComplete(meta, ACTIVE_REGIONS, runStart.getTime(), 0, CURRENT_SET);
  } catch (e) {
    console.error(`[precompute] crawl_meta nicht lesbar, altes Fenster: ${e.message}`);
    return null;
  }
}

// Teiltag D = E + 1 (Plan Teil 3, Schalter TFT_PARTIAL_DAY=1 in der Box-Env):
// die 3-Stunden-Stuecke schreiben den laufenden Tag in die Tagestabellen und
// melden ihn NUR in tft_daily_slice_meta (nie crawl_meta). Dann rechnet die
// Vorab-Rechnung die Listen „N volle Tage bis E + D" (dataWindow) und reicht
// D samt Stand an den Publisher derselben Unit. null = kein Teiltag (Schalter
// aus, kein Stueck fuer E + 1, Tabelle fehlt oder nicht lesbar).
async function readPartialDay(dataEnd) {
  if (process.env.TFT_PARTIAL_DAY !== '1' || !dataEnd) return null;
  try {
    const { rows } = await conn.client.query(
      `select region, set_number, day::text as day, slice_at
         from tft_daily_slice_meta
        where day = $1::date`,
      [addDays(dataEnd, 1)],
    );
    const meta = rows.map(r => ({
      region: r.region,
      set_number: r.set_number,
      day: r.day,
      slice_at: r.slice_at ? new Date(r.slice_at).toISOString() : null,
    }));
    return pickPartialDay(meta, { dataEnd, regions: ACTIVE_REGIONS, setNumber: CURRENT_SET });
  } catch (e) {
    console.error(`[precompute] tft_daily_slice_meta nicht lesbar, ohne Teiltag: ${e.message}`);
    return null;
  }
}

async function main() {
  const runStart = new Date();
  conn = await connectDb();
  console.log(`[precompute] Lauf ${RUN_ID}: Rolle ${conn.role}, statement_timeout ${conn.statementTimeout}, `
    + `Client-Frist ${QUERY_MS / 1000} s, DB laeuft seit ${conn.serverStart}`
    + `${RECONNECT_ON ? '' : ', ohne Neuverbinden'}`);
  const client = conn.client;
  const { rows: rawPatches } = await client.query(
    'select patch, set_number, first_day::text as first_day, last_day::text as last_day, total_matches from get_tft_available_patches(30)',
  );
  // Nur Patches des laufenden Sets, wie getAvailablePatches (seit 02.12.2026).
  const patches = establishedPatches(rawPatches, undefined, CURRENT_SET);
  if (patches.length === 0) {
    console.error('[precompute] keine Patches gefunden — nichts zu tun');
    return 1;
  }
  const latestDay = patches[0].last_day;
  const dataEnd = await pinDataEnd(runStart);
  const { rows: totalsCol } = await client.query(
    `select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'tft_comp_list_precomputed' and column_name = 'totals'`);
  const totalsOn = totalsCol.length > 0;
  if (!totalsOn) console.log('[precompute] Spalte totals fehlt (Migration 0130) — die Seite holt die Summen live');
  const partial = await readPartialDay(dataEnd);
  const partialEnd = partial?.partialThrough ?? null;
  // Auch bei Teil-Laeufen (nicht bei --dry-run): der Publisher nimmt denselben Tag.
  if (!DRY && !BOX_SYNC_ONLY && !BOX_PROBE) writeDataEndHandoff(dataEnd, undefined, partial);
  const onlyPatch = j => !ONLY || (ONLY === 'current' ? j.patchKey === '' : j.patchKey === ONLY);
  const base = { patches, setNumber: CURRENT_SET, today: runStart, dataEnd, partialEnd };
  const allJobs = compPrecomputeJobs(base).filter(onlyPatch);
  const want = k => !KINDS_ARG || KINDS_ARG.has(k);
  const itemsOn = process.env.PRECOMPUTE_ITEMS !== '0';
  const groupsOn = process.env.PRECOMPUTE_REGION_GROUPS !== '0';
  // Eine Zeile je Abfrage. Gerechnet wird in der Reihenfolge von orderWork:
  // Items, leichte Comps, schwere Comps zuletzt — je Tabelle zusammenhaengend.
  const work = [];
  if (want('comps')) for (const job of allJobs) work.push({ kind: 'comps', region: 'all', regions: ACTIVE_REGIONS, job });
  if (want('items') && itemsOn) for (const job of allJobs) work.push({ kind: 'items', region: 'all', regions: ACTIVE_REGIONS, job });
  if (want('groups') && groupsOn) {
    const groupRegions = { west: ACTIVE_REGIONS_WEST, asia: ACTIVE_REGIONS_ASIA };
    for (const kind of itemsOn ? ['comps', 'items'] : ['comps']) {
      for (const region of PRECOMPUTE_GROUP_TARGETS.regionLabels) {
        const regions = groupRegions[region];
        if (!regions) throw new Error(`keine Regionsliste fuer Gruppe ${region}`);
        const jobs = compPrecomputeJobs({ ...base, include: c => precomputeCovers({ regionLabel: region, ...c }) })
          .filter(onlyPatch);
        for (const job of jobs) work.push({ kind, region, regions, job });
      }
    }
  }
  for (const w of work) {
    const j = w.job;
    w.regionsKey = listKey(w.regions);
    // Comps fuer alle behalten das bisherige Log-Format, alles andere traegt Sorte/Region.
    w.name = `${w.kind === 'comps' && w.region === 'all' ? '' : `${w.kind}/${w.region} `}${j.patchKey || 'aktuell'} ${j.bucketLabel}`;
    w.label = `${w.name} ${j.days}d ab ${j.dataStart}`;
  }
  const ordered = orderWork(work);
  // Vorpatch nach derselben Regel wie die Seite (previousPatchOf); ein dabei
  // uebersprungener Kurz-Patch wird nicht vorgerechnet und hier genannt.
  const prevPatch = previousPatchOf(patches, patches[0].patch);
  const prevIdx = prevPatch ? patches.indexOf(prevPatch) : patches.length;
  const skippedPatches = patches.slice(1, prevIdx).map(p => p.patch);
  console.log(`[precompute] set ${CURRENT_SET}, letzter Tag ${latestDay}, Endtag ${dataEnd ?? '— (altes Fenster)'}`
    + `${partial ? `, Teiltag ${partial.partialThrough} (Stand ${partial.partialAt})` : ''}, ${ordered.length} Abfragen`
    + ` (Patches: ${[patches[0].patch, prevPatch?.patch].filter(Boolean).join(', ')}`
    + `${skippedPatches.length ? `; uebersprungen, zu kurz: ${skippedPatches.join(', ')}` : ''})`);
  if (DRY) {
    for (const { kind, region, job: j } of ordered) {
      console.log(`  ${kind} ${region} ${j.patchKey || 'aktuell'} ${j.bucketLabel} ${j.requestedDays}d p_days=${j.days} ${j.dataStart}..${j.windowEnd}${j.fullDay ? '' : ' (altes Fenster)'}`);
    }
    return 0;
  }

  // --- Box-Weg vorbereiten: Waechter, Abgleich der Kopie, Neustart-Erkennung ---
  // boxUse: { client, broken, lost } solange die Box die Comps rechnet.
  // gentle: Box-Weg gewollt, aber nicht moeglich → Schonmodus auf Supabase.
  let boxUse = null;
  let boxStale = false;
  let gentle = false;
  const boxQuery = (text, values) => boxQueryOn(boxUse, text, values);
  // Auch bei --kinds groups: die Gruppen-Comps (West/Asien) rechnet ebenfalls die Box.
  const boxWanted = BOX_ON && BOX_URL != null && ordered.some(w => w.kind === 'comps');
  if ((BOX_SYNC_ONLY || BOX_PROBE) && !boxWanted) {
    console.error('[precompute] --box-sync-only/--box-probe nur auf der Box (DATABASE_URL lokal, PRECOMPUTE_ON_BOX nicht 0)');
    return 2;
  }
  if (boxWanted) {
    const prep = await prepareBox({ ordered, dataEnd, budgetMs: BOX_SYNC_ONLY ? Infinity : BOX_SYNC_BUDGET_MS });
    if (prep.ok) {
      boxUse = prep.use;
      boxStale = prep.stale;
    } else {
      gentle = true;
      console.error(`[precompute] WARNUNG: Box-Weg nicht moeglich (${prep.why}) — Comps auf Supabase im Schonmodus, `
        + 'die schweren Fenster behalten den Vortag');
    }
    if (BOX_SYNC_ONLY) {
      await closeBox(boxUse);
      return prep.ok ? 0 : 1;
    }
    if (BOX_PROBE) {
      if (!prep.ok) return 1;
      const code = await probeBox(ordered, boxUse);
      await closeBox(boxUse);
      return code;
    }
  }

  // Beendete Patches (alles ausser dem neuesten) bekommen hoechstens noch
  // Nachzuegler-Spiele. Ihre Zeile wird nur neu gerechnet, wenn sich die
  // Spielzahl geaendert hat oder sie aelter als REBUILD_AFTER_MS ist; sonst
  // nur bestaetigt (Migration 0084). Der laufende Patch wird immer gerechnet.
  const matchesByPatch = new Map(patches.map(p => [p.patch, Number(p.total_matches)]));
  const endedPatches = new Set(patches.slice(1).map(p => p.patch));
  // Fingerabdruck fuer den Fall ohne Patchfilter: alle Patches, auch die unter
  // der 100k-Schwelle von establishedPatches — deren Spiele stecken mit drin.
  const allMatches = rawPatches.reduce((n, p) => n + Number(p.total_matches), 0);

  // Ein Job: bestaetigen oder rechnen. Jede schwere Anweisung beginnt mit der
  // Kennung des Jobs (tagged), damit eine neue Verbindung genau sie auf dem
  // Server findet und abbrechen kann. Rueckgabe 'confirmed' | 'computed'.
  async function runJob(c, w, jobTag) {
    const { kind, regions, regionsKey, job: j, name } = w;
    const db = c.client;
    const K = KINDS[kind];
    const withTotals = totalsOn && K.totalsSql != null;
    // Eintraege ohne Summen nie bestaetigen: sie stammen von vor 0130.
    const totalsCond = withTotals ? 'and totals is not null' : '';
    const t0 = Date.now();
    const patchMatches = j.patchFilter ? (matchesByPatch.get(j.patchFilter) ?? null) : null;
    if (j.patchFilter && endedPatches.has(j.patchFilter) && patchMatches != null) {
      const u = await db.query(
        tagged(jobTag, 'confirm-ended', `update ${K.table}
            set last_day = $6::date, computed_at = now()
          where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5
            and window_end = $10::date
            and patch_matches = $7 and min_games = $8 and built_at > now() - make_interval(secs => $9) ${totalsCond}`),
        [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, latestDay,
          patchMatches, K.minGames, REBUILD_AFTER_MS / 1000, j.windowEnd],
      );
      if (u.rowCount === 1) {
        console.log(`  = ${name} ${j.days}d ab ${j.dataStart}: unveraendert (${patchMatches} Spiele), bestaetigt`);
        return 'confirmed';
      }
    }
    // Laufender Patch: Wiederholungslaeufe am selben Tag (Resume, Catchup,
    // manueller Start) bestaetigen nur, wenn seit dem Rechnen nachweislich
    // nichts geschrieben wurde. Jede Bedingung, die nicht sicher erfuellt
    // ist, fuehrt zum Neurechnen wie bisher.
    const ended = Boolean(j.patchFilter && endedPatches.has(j.patchFilter));
    const fingerprint = ended ? patchMatches : (j.patchFilter ? patchMatches : allMatches);
    // Box-Kopie teilweise alt (ein Sammler schrieb beim Abgleich): wie ein laufender Writer.
    const writerActive = ended ? false : (statsWriterActive() || (kind === 'comps' && boxStale));
    // Fenster mit Teiltag: jedes Stueck aendert D, ohne crawl_meta oder die
    // Spielzahl der Patch-Liste zu beruehren — der Fingerabdruck merkte es
    // nicht. Deshalb nie bestaetigen, immer neu rechnen.
    const partialWindow = partialEnd != null && j.windowEnd === partialEnd;
    if (!ended && !FORCE && !writerActive && !partialWindow && fingerprint != null) {
      const u = await db.query(
        tagged(jobTag, 'confirm', `update ${K.table}
            set computed_at = now()
          where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5
            and window_end = $9::date
            and last_day = $6::date and patch_matches = $7 and min_games = $8 ${totalsCond}
            and built_at > now() - interval '20 hours'
            and built_at > (select max(finished_at) from tft_daily_crawl_meta where set_number = $2) + interval '2 minutes'`),
        [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, latestDay,
          fingerprint, K.minGames, j.windowEnd],
      );
      if (u.rowCount === 1) {
        console.log(`  = ${name} ${j.days}d ab ${j.dataStart}: seit dem Rechnen nichts Neues, bestaetigt`);
        return 'confirmed';
      }
    }
    // Waehrend ein Writer laeuft, gerechnete Zeilen nie bestaetigbar machen.
    const storedMatches = kind === 'comps' && boxStale
      ? null
      : (ended ? patchMatches : (writerActive || partialWindow ? null : fingerprint));
    // Box-Weg: feste Fenster der Comps rechnet die Box. Ist sie mitten im Lauf
    // ausgefallen, laufen leichte Fenster wie vorher auf Supabase, schwere
    // behalten den Vortag (Schonmodus).
    if (kind === 'comps' && boxUse && j.fullDay) {
      if (!boxUse.broken) return computeOnBox(c, w, jobTag, storedMatches, withTotals, t0);
      if (isHeavyJob(w)) {
        throw Object.assign(new Error('Box ausgefallen — schweres Fenster behaelt den Vortag (Schonmodus)'), { box: true });
      }
    }
    await db.query('begin');
    // Nur genau dieses Fenster ersetzen: die Vortags-Generation (anderes
    // window_end, bei Patch-Fenstern evtl. gleiches data_start) bleibt stehen.
    await db.query(
      tagged(jobTag, 'delete', `delete from ${K.table}
        where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5
          and window_end = $6::date`),
      [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, j.windowEnd],
    );
    const r = await db.query(
      tagged(jobTag, 'rows', `insert into ${K.table}
         (patch_key, set_number, regions_key, buckets_key, data_start, window_end, patch_first_day, last_day, min_games, ${K.rowsCol}, computed_at, patch_matches, built_at)
       select $1, $2, $3, $4, $5::date, $14::date, $6::date, $7::date, $8,
              ${K.rowsSql},
              now(), $13::bigint, now()
       returning jsonb_array_length(${K.rowsCol}) as n, pg_column_size(${K.rowsCol}) as bytes`),
      [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, j.patchFirstDay, latestDay,
        K.minGames, regions, [...j.tiers], j.days, j.patchFilter, storedMatches,
        j.windowEnd, j.fullDay ? j.windowEnd : null],
    );
    const tRows = Date.now() - t0;
    // Eigene Abfrage mit eigener Zeitgrenze; scheitert sie, bleibt totals leer:
    // die Seite rechnet die Summen live, der naechste Lauf rechnet neu.
    if (withTotals) {
      await db.query('savepoint totals');
      try {
        await db.query(
          tagged(jobTag, 'totals', `update ${K.table} set totals = ${K.totalsSql}
            where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5::date
              and window_end = $6::date`),
          [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, j.windowEnd,
            regions, [...j.tiers], j.days, j.patchFilter, j.fullDay ? j.windowEnd : null],
        );
      } catch (e) {
        // Verbindung weg: nicht verdecken (das „rollback to savepoint" auf dem
        // geschlossenen Client hiesse sonst „Client was closed …").
        if (c.lost || isConnectionLost(e)) throw e;
        await db.query('rollback to savepoint totals');
        console.error(`  ! ${name} ${j.days}d ab ${j.dataStart}: Summen fehlen: ${e.message}`);
      }
    }
    await db.query('commit');
    console.log(`  ✓ ${name} ${j.days}d ${j.dataStart}..${j.windowEnd}: `
      + `${r.rows[0].n} ${kind === 'items' ? 'Items' : 'Comps'}, ${Math.round(r.rows[0].bytes / 1024)} KB, ${Date.now() - t0} ms`
      + `${withTotals ? ` (Liste ${tRows} ms, Summen ${Date.now() - t0 - tRows} ms)` : ''}`);
    return 'computed';
  }

  // Ein Comp-Fenster auf der Box rechnen, das Ergebnis als Text nach Supabase
  // (INSERT … VALUES, kein Rechnen dort). Fehler der Box tragen e.box: sie sind
  // kein Verbindungsverlust zu Supabase (lib/precompute-plan.mjs).
  async function computeOnBox(c, w, jobTag, storedMatches, withTotals, t0) {
    const { regions, regionsKey, job: j, name } = w;
    const K = KINDS.comps;
    const p = { regions, tiers: [...j.tiers], days: j.days, patch: j.patchFilter, set: CURRENT_SET, endDay: j.windowEnd, minGames: K.minGames };
    const rowsText = (await boxQuery(tagged(jobTag, 'box-rows', BOX_ROWS_SQL), boxValues(p))).rows[0].rows;
    const tRows = Date.now() - t0;
    let totalsText = null;
    if (withTotals) {
      try {
        totalsText = (await boxQuery(tagged(jobTag, 'box-totals', BOX_TOTALS_SQL), boxValues(p, { withMinGames: false }))).rows[0].totals;
      } catch (e) {
        if (boxUse.broken) throw e;
        console.error(`  ! ${name} ${j.days}d ab ${j.dataStart}: Summen fehlen: ${e.message}`);
      }
    }
    const tBox = Date.now() - t0;
    const db = c.client;
    await db.query('begin');
    await db.query(
      tagged(jobTag, 'delete', `delete from ${K.table}
        where patch_key = $1 and set_number = $2 and regions_key = $3 and buckets_key = $4 and data_start = $5
          and window_end = $6::date`),
      [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, j.windowEnd],
    );
    const r = await db.query(
      tagged(jobTag, 'rows-box', `insert into ${K.table}
         (patch_key, set_number, regions_key, buckets_key, data_start, window_end, patch_first_day, last_day, min_games, ${K.rowsCol}, computed_at, patch_matches, built_at${withTotals ? ', totals' : ''})
       values ($1, $2, $3, $4, $5::date, $6::date, $7::date, $8::date, $9, $10::jsonb, now(), $11::bigint, now()${withTotals ? ', $12::jsonb' : ''})
       returning jsonb_array_length(${K.rowsCol}) as n, pg_column_size(${K.rowsCol}) as bytes`),
      [j.patchKey, CURRENT_SET, regionsKey, listKey(j.tiers), j.dataStart, j.windowEnd, j.patchFirstDay, latestDay,
        K.minGames, rowsText, storedMatches, ...(withTotals ? [totalsText] : [])],
    );
    await db.query('commit');
    const textBytes = Buffer.byteLength(rowsText);
    console.log(`  ✓ ${name} ${j.days}d ${j.dataStart}..${j.windowEnd}: `
      + `${r.rows[0].n} Comps, ${Math.round(r.rows[0].bytes / 1024)} KB, ${Date.now() - t0} ms `
      + `(Box: Liste ${tRows} ms, Summen ${tBox - tRows} ms; Supabase ${Date.now() - t0 - tBox} ms)`);
    const pause = textBytes > UPLOAD_BIG_BYTES ? (crashAt ? 15_000 : 3_000) : (crashAt ? 1_000 : 0);
    if (pause) await sleep(pause);
    return 'computed';
  }

  // DB-Neustart in den letzten 24 h (Marker eines frueheren Laufs): schwere
  // Comp-Fenster auslassen. Teil-Laeufe von Hand (--only/--kinds) rechnen alles.
  let crashAt = null;
  if (RECONNECT_ON && !ONLY && !KINDS_ARG) {
    try {
      const t = statSync(CRASH_MARKER).mtimeMs;
      if (Date.now() - t < CRASH_PAUSE_MS) crashAt = new Date(t).toISOString();
    } catch { /* kein Marker */ }
  }
  if (crashAt) {
    console.error(`[precompute] DB-Neustart erkannt um ${crashAt} — ${boxUse
      ? 'Box rechnet alles, Hochladen gebremst'
      : 'schwere Comp-Fenster bleiben 24 h aus'}`);
  }
  // Auf dem Box-Weg rechnet die Box auch die schweren Fenster (logic-flow A5);
  // ausgelassen wird nur auf Supabase: nach Neustart (Marker) oder im Schonmodus.
  const res = await runWork({
    work: ordered, conn, runJob, connect: connectDb, sleep, runId: RUN_ID,
    budgetMs: BUDGET_MS, startedAt: runStart.getTime(), reconnectOn: RECONNECT_ON,
    skipHeavy: !boxUse && (crashAt != null || gentle), log: m => console.error(m),
  });
  conn = res.conn;
  const { stopReason, connBroken, budgetHit } = res;
  if (res.restarted) {
    try {
      writeFileSync(CRASH_MARKER, `${new Date().toISOString()} ${stopReason ?? ''}\n`);
    } catch (e) {
      console.error(`[precompute] Marker ${CRASH_MARKER} nicht geschrieben: ${e.message}`);
    }
  }
  // Zaehler je Tabelle: ein Item-Fehler darf das Aufraeumen der Comps nicht blockieren.
  const stats = Object.fromEntries(Object.keys(KINDS).map(k =>
    [k, res.stats[k] ?? { computed: 0, confirmed: 0, failed: 0, skipped: 0 }]));
  const total = key => Object.values(stats).reduce((n, s) => n + s[key], 0);
  if (stopReason) {
    console.error(`[precompute] Bremse: ${stopReason} — ${total('skipped')} Abfragen uebersprungen, die Route rechnet sie live`);
  }

  // Aufraeumen je Tabelle: Eintraege aus frueheren Laeufen, die heute nicht neu
  // gerechnet wurden (anderer Tag, alter Patch, altes Set). Ist diese Tabelle
  // heute vollstaendig, wie bisher alles Alte. Mit Endtag bleiben seit
  // 12.12.2026 die Generationen ab E-1-NET_MAX_AGE_DAYS stehen (bis dahin E-1):
  // Besucher lesen bis zum neuen Manifest des Publishers noch mit dem alten
  // Endtag, das Vortags-Netz davon noch zwei Tage zurueck. Teil-Laeufe und
  // abgeschaltete Sorten raeumen nicht auf.
  // Seit 10.12.2026 auch bei Fehlern, aber nur Zeilen ohne Patchfilter mit
  // window_end < E-1: die Seite liest sie nie mehr (Abfrage verlangt window_end
  // = Endtag, 0130), Patch-Fenster beendeter Patches bleiben lesbar und stehen.
  // Vorher blieb seit 06.12. alles liegen (646 MB). Nach verlorener Verbindung
  // oder DB-Neustart wird nichts mehr angefasst.
  for (const [kind, K] of Object.entries(KINDS)) {
    const st = stats[kind];
    if (ONLY || KINDS_ARG) continue;
    if (kind === 'items' && !itemsOn) continue;
    if (connBroken) {
      console.log(`[precompute] ${kind}: nicht aufgeraeumt, Verbindung verloren`);
      continue;
    }
    // Nach der Gesamtfrist nicht mehr aufraeumen: die 90-min-Grenze der Unit
    // soll nie mitten im Loeschen zuschlagen; der naechste Lauf raeumt auf.
    if (budgetHit) {
      console.log(`[precompute] ${kind}: nicht aufgeraeumt, Gesamtfrist erreicht`);
      continue;
    }
    const complete = st.failed === 0 && st.skipped === 0;
    if (!complete && !dataEnd) continue;
    // Aufbewahrung seit 12.12.2026: ab E − 1 − NET_MAX_AGE_DAYS bleibt alles
    // stehen. Das Vortags-Netz der Route liest E′−1/E′−2, und E′ (Endtag der
    // Besucher, aus dem Manifest) liegt bis zum neuen Manifest bei E−1
    // (logic-flow-critic). Geloescht wird je Endtag einzeln: der erste Lauf
    // raeumt ~1 GB, in EINER Anweisung ein grosser Schreibschub (perf-critic).
    // computed_at aufbewahrter Zeilen wird nie angefasst (Vertrag zaehlt es).
    const keepFrom = dataEnd ? addDays(dataEnd, -(1 + NET_MAX_AGE_DAYS)) : null;
    const deleteByDay = async (extra) => {
      const days = await conn.client.query(
        `select distinct window_end::text as d from ${K.table} where computed_at < $1 and window_end < $2::date${extra} order by 1`,
        [runStart, keepFrom],
      );
      let n = 0;
      for (const { d } of days.rows) {
        const del = await conn.client.query(
          `delete from ${K.table} where computed_at < $1 and window_end = $2::date${extra}`,
          [runStart, d],
        );
        n += del.rowCount;
      }
      return n;
    };
    try {
      if (!complete) {
        const n = await deleteByDay(` and patch_key = ''`);
        console.log(`[precompute] ${kind}: ${n} abgelaufene Eintraege ohne Patchfilter entfernt (Lauf unvollstaendig, aufbewahrt ab ${keepFrom})`);
        continue;
      }
      const n = keepFrom
        ? await deleteByDay('')
        : (await conn.client.query(`delete from ${K.table} where computed_at < $1`, [runStart])).rowCount;
      console.log(`[precompute] ${kind}: ${n} alte Eintraege entfernt${keepFrom ? ` (aufbewahrt ab ${keepFrom})` : ''}`);
    } catch (e) {
      // Die Zusammenfassung unten soll trotzdem im Journal stehen.
      console.error(`[precompute] ${kind}: Aufraeumen gescheitert: ${e.message}`);
    }
  }
  if (boxUse && !boxUse.broken && !conn.lost && conn.serverStart) {
    await setMeta(boxUse.client, 'supabase_start', conn.serverStart)
      .catch(e => console.error(`[precompute] Startzeit nicht gemerkt: ${e.message}`));
  }
  await closeBox(boxUse);
  if (gentle) console.error('[precompute] WARNUNG: Schonmodus — Box-Weg war nicht moeglich, siehe oben');
  for (const [kind, st] of Object.entries(stats)) {
    console.log(`[precompute] ${kind}: ${st.computed} gerechnet, ${st.confirmed} bestaetigt, ${st.failed} Fehler, ${st.skipped} uebersprungen`);
  }
  console.log(`[precompute] fertig: ${total('computed')} gerechnet, ${total('confirmed')} unveraendert bestaetigt, ${total('failed')} Fehler, ${Math.round((Date.now() - runStart) / 1000)} s`);
  return total('failed') === 0 && total('skipped') === 0 ? 0 : 1;
}

main()
  .then(code => closeConn(conn).finally(() => process.exit(code)))
  .catch(e => {
    console.error('[precompute] abgebrochen:', e.message);
    closeConn(conn).finally(() => process.exit(1));
  });

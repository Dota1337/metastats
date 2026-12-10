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
 * Aufruf: node scripts/precompute-comp-windows.mjs [--only <patchKey|current>] [--kinds comps,items,groups] [--end <YYYY-MM-DD>] [--dry-run] [--force]
 */

import { readFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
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
} from '../app/lib/snapshot-matrix.generated.mjs';
import { ACTIVE_REGIONS, ACTIVE_REGIONS_WEST, ACTIVE_REGIONS_ASIA } from './lib/active-regions.mjs';
import { trimmedCompRowSql } from './lib/comp-list-trim.mjs';
import { CURRENT_SET } from './lib/current-set.mjs';
import {
  supabasePgUrl, supabaseClientOptions, guardPgClient, applySessionLimits,
} from './lib/pg-url.mjs';
import { orderWork, runWork, tagged, isConnectionLost } from './lib/precompute-plan.mjs';
import { isIsoDay, writeDataEndHandoff } from './lib/data-end-handoff.mjs';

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
    rowsSql: `coalesce((select jsonb_agg(${trimmedCompRowSql({ row: 'to_jsonb(v)', units: 'v.typical_units_merged' })})
                          from get_tft_comp_stats_list_v2(
                                 p_regions => $9::text[], p_buckets => $10::text[], p_days => $11::int,
                                 p_patch => $12::text, p_set => $2::int, p_min_games => $8::int,
                                 p_end_day => $15::date) v), '[]'::jsonb)`,
    // Spiele und Platzierungen ALLER Cluster ab dem ersten Spiel (0130): die Liste
    // summiert daraus ganze Comps. Nur, wenn die Spalte schon da ist (totalsOn).
    totalsSql: `get_tft_comp_totals(p_regions => $7::text[], p_buckets => $8::text[], p_days => $9::int,
                                    p_patch => $10::text, p_set => $2::int, p_end_day => $11::date)`,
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

function loadEnv() {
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
}
loadEnv();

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
const WRITER_SCRIPTS = ['collect-tft-allranks', 'recount-comp-day', 'import-tft-json-to-supabase', 'relabel-tft-bpatch'];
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

// Eine Verbindung samt Merkern: lost (guardPgClient meldet Verlust), pid und
// Startzeit des Servers (Neustart-Erkennung, gezielter Abbruch der alten Abfrage).
async function connectDb() {
  const conn = { client: null, lost: false, pid: null, serverStart: null, role: null, statementTimeout: null };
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
                    current_user as role, current_setting('statement_timeout') as statement_timeout`,
      query_timeout: CONNECT_QUERY_MS,
    });
    conn.pid = s.pid;
    conn.serverStart = `${s.server_start} / ${s.checkpointer_start ?? '-'}`;
    conn.role = s.role;
    conn.statementTimeout = s.statement_timeout;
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
  if (!DRY) writeDataEndHandoff(dataEnd, undefined, partial);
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
    const writerActive = ended ? false : statsWriterActive();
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
    const storedMatches = ended ? patchMatches : (writerActive || partialWindow ? null : fingerprint);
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

  // DB-Neustart in den letzten 24 h (Marker eines frueheren Laufs): schwere
  // Comp-Fenster auslassen. Teil-Laeufe von Hand (--only/--kinds) rechnen alles.
  let crashAt = null;
  if (RECONNECT_ON && !ONLY && !KINDS_ARG) {
    try {
      const t = statSync(CRASH_MARKER).mtimeMs;
      if (Date.now() - t < CRASH_PAUSE_MS) crashAt = new Date(t).toISOString();
    } catch { /* kein Marker */ }
  }
  if (crashAt) console.error(`[precompute] DB-Neustart erkannt um ${crashAt} — schwere Comp-Fenster bleiben 24 h aus`);
  const res = await runWork({
    work: ordered, conn, runJob, connect: connectDb, sleep, runId: RUN_ID,
    budgetMs: BUDGET_MS, startedAt: runStart.getTime(), reconnectOn: RECONNECT_ON,
    skipHeavy: crashAt != null, log: m => console.error(m),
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
  // heute vollstaendig, wie bisher alles Alte. Mit Endtag bleibt die
  // Generation E-1 stehen (window_end >= E-1): Besucher lesen bis zum neuen
  // Manifest des Publishers noch mit dem alten Endtag. Teil-Laeufe und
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
    try {
      if (!complete) {
        const del = await conn.client.query(
          `delete from ${K.table} where computed_at < $1 and window_end < $2::date and patch_key = ''`,
          [runStart, addDays(dataEnd, -1)],
        );
        console.log(`[precompute] ${kind}: ${del.rowCount} abgelaufene Eintraege ohne Patchfilter entfernt (Lauf unvollstaendig)`);
        continue;
      }
      const del = dataEnd
        ? await conn.client.query(
          `delete from ${K.table} where computed_at < $1 and window_end < $2::date`,
          [runStart, addDays(dataEnd, -1)],
        )
        : await conn.client.query(`delete from ${K.table} where computed_at < $1`, [runStart]);
      console.log(`[precompute] ${kind}: ${del.rowCount} alte Eintraege entfernt`);
    } catch (e) {
      // Die Zusammenfassung unten soll trotzdem im Journal stehen.
      console.error(`[precompute] ${kind}: Aufraeumen gescheitert: ${e.message}`);
    }
  }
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

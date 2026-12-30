#!/usr/bin/env node
/**
 * Haelt tft_player_marketvalue_peaks aktuell: pro Spieler und Set die
 * vollstaendige Snapshot-Zeile mit dem hoechsten final_value.
 *
 * Warum eine eigene Tabelle (uebernommen aus 0061 / der abgeloesten
 * scripts/sql/freeze-marketvalue-peaks-set17.sql): ein Peak ist die GANZE
 * Zeile, nicht nur die Zahl. base_value/multiplier/damping/sample_size wandern
 * mit, weil final_value allein spaeter weder erklaerbar noch reproduzierbar ist
 * — final_value ist base_value x multiplier, base_value ist reine Rang/LP-Kurve
 * (scripts/lib/tft-marketvalue-pipeline.mjs). Der Peak ist damit faktisch
 * "bester Ladder-Stand des Sets", nicht "bestes Skill-Fenster".
 * Peak pro puuid, nicht pro (puuid, region): genau 1 von 53.312 puuids hatte
 * ueberhaupt mehr als eine Region.
 *
 * Warum kein Stichtag mehr: die Vorgaenger-SQL zog die Set-Grenze ueber
 * `snapshot_date <= '2026-08-25'`. Seit Migration 0063 hat die Snapshot-Tabelle
 * eine echte set_number — ein Datum daneben waere eine zweite, konkurrierende
 * Wahrheit. Beim naechsten Set-Bump waere sie ausserdem still falsch geworden:
 * public/tft-roadmap.json ist stale und hat keinen Key fuer Set 19, ein aus
 * setStartDate abgeleiteter Cutoff haette auf 2026-08-25 festgehangen und NULL
 * Zeilen erfasst — bei Exit-Code 0.
 *
 * Und darum laeuft das hier laufend statt einmal am Set-Ende: der Peak wird
 * inkrementell hochgezogen, ein bestehender Wert nur bei einem echt hoeheren
 * ueberschrieben. Ein Set-Wechsel braucht damit keinen Trigger — sobald keine
 * Snapshots des alten Sets mehr dazukommen, ist es von selbst eingefroren.
 *
 * --min-sample 40 stammt aus der Set-17-Erstbefuellung und bleibt Default,
 * damit bestehende Zeilen nicht still neu bewertet werden. Vorsicht bei der
 * Begruendung im alten Kopfkommentar ("unter 40 Spielen ist der Multiplier
 * systematisch ueberhoeht"): nachgemessen am 30.08.2026 liegt der hoechste
 * Durchschnitts-Multiplier in Set 17 im Bucket 40-99 (1,501) gegen 1,029 bei
 * >=100, in Set 18 faellt er ueber alle Buckets monoton. Die Schwelle trennt
 * also nicht das, was der Kommentar behauptete.
 *
 * Verwendung:
 *   node scripts/freeze-marketvalue-peaks.mjs                # laufendes Set, letzte 7 Tage
 *   node scripts/freeze-marketvalue-peaks.mjs --set 17 --full
 *   node scripts/freeze-marketvalue-peaks.mjs --since 2026-08-26 --dry-run
 *   node scripts/freeze-marketvalue-peaks.mjs --auto         # Timer-Modus, siehe unten
 *   node scripts/freeze-marketvalue-peaks.mjs --lol-only --full   # nur LoL, ganzer Verlauf
 *   ... --busy-exit 75   # Sperre belegt → Exit 75 statt 0 (nur close-tft-set.mjs)
 *
 * Nach den TFT-Durchgaengen laeuft immer ein LoL-Durchgang (Hoechstwert je
 * Spieler und Split aus market_value_history, siehe runLolPass); --no-lol
 * schaltet ihn ab.
 *
 * --auto ist der Modus fuer metastats-marketvalue-peaks.timer und macht zwei
 * Durchgaenge: erst das laufende Set im normalen 7-Tage-Fenster, danach jedes
 * Set aus public/tft-set.json#history, dessen `endedAt` juenger als 14 Tage
 * ist, einmal mit --full. Grund fuer den zweiten Durchgang: das 7-Tage-Fenster
 * haengt am laufenden Set. In der Sekunde, in der detect-tft-set.mjs die
 * Set-Nummer hochzieht, sieht kein Lauf mehr die letzten Snapshot-Tage des
 * alten Sets — der Peak des alten Sets bliebe auf dem Stand des letzten
 * regulaeren Laufs stehen. 14 Tage sind die Nachlaufzeit, in der der volle
 * Lauf das jede Nacht nachholt, auch wenn der Set-Bump-Tag selbst ausfaellt.
 *
 * Seit 23.11.2026 rechnet --auto das laufende Set mindestens einmal am Tag und
 * ab 4.000 wartenden Spielern ueber das ganze 7-Tage-Fenster, sonst nur fuer die Spieler, deren Snapshot-Zeilen
 * der Marktwert-Sync seitdem neu oder geaendert nach Supabase geschickt hat
 * (Warteliste im gemeinsamen Zustandsordner, scripts/lib/mv-peaks-pending.mjs).
 * Fuer diese Spieler ist die Rechnung dieselbe (cand = altes cand ∩ Liste),
 * alle anderen haetten unveraenderte Eingaben. Stimmt an der Absprache etwas
 * nicht, laeuft das Fenster wie bisher. Schalter: PEAKS_FROM_PENDING=0.
 * Geschrieben wird nur noch bei echter Aenderung (DO UPDATE … WHERE); der
 * LoL-Durchgang bleibt, wie er ist (Vertrag lol-marketvalue/peaks braucht
 * updated_at bei jeder Beruehrung).
 *
 * Seit 10.12.2026 rechnet die Box (lokale Postgres, dieselben Snapshot-Zeilen —
 * die Box ist deren Quelle, Supabase der Spiegel) und schickt nur das Ergebnis
 * in Paketen nach Supabase, wo das Zusammenfuehren (nur nach oben, Sperre)
 * unveraendert bleibt. Auf Supabase lief dieselbe Rechnung vom 08.12. 16:55 MEZ
 * an bei jedem Lauf in die 40-min-Grenze (quadratischer Plan bei seltenem Set,
 * Einzelheiten in scripts/lib/mv-peaks-sql.mjs); auf der Box ganzes Set 18 in
 * ~12 s. Der LoL-Durchgang bleibt auf Supabase. Schalter PEAKS_ON_BOX=0 →
 * Rechnung direkt auf Supabase (so auch an der Workstation ohne lokale DB).
 * Faellt die Box-Datenbank aus, scheitert der Lauf — kein stiller Rueckfall
 * auf den Weg, der gerade die Zeitgrenze riss; Wartelisten bleiben liegen.
 * Zwei Laeufe zugleich (Timer + Handlauf) verhindert eine Sperre auf der Box.
 * Scheitert ein --auto-Lauf (Netz, Datenbank kurz weg), folgen bis zu zwei neue
 * Versuche im selben Lauf (scripts/lib/mv-peaks-retry.mjs, seit 30.12.2026).
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { applyStatementTimeout, connectSupabaseClient, supabasePgUrl } from './lib/pg-url.mjs';
import { isLocalPg } from './lib/tft-set-rank-seeds.mjs';
import { fromCalc, fromJsonPackage, notClosed, peaksCalcSql, peaksUpsertSql, PEAK_MIN_SAMPLE, PEAKS_TABLE as T } from './lib/mv-peaks-sql.mjs';
import { ownStateDir, removeFiles } from './lib/state-dir.mjs';
import {
  MV_SYNC_STATE_NAME, decidePeaksMode, readHeartbeat, readPending, readWindowMark, writeWindowMark,
} from './lib/mv-peaks-pending.mjs';
import { PEAKS_RETRY_WAITS_MS, runWithRetries } from './lib/mv-peaks-retry.mjs';
import { BOX_ENV_FILE, fillProcessEnv } from './lib/env-file.mjs';

const args = process.argv.slice(2);
const arg = (k, def) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : def; };

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

// Die Peaks-Tabelle liegt NUR auf Supabase (auf der Box gemessen: to_regclass
// = NULL). supabasePgUrl: auf der Box SUPABASE_DB_URL, lokal DATABASE_URL, und
// nie still die Box-Datenbank. Gerechnet wird auf der Box, wenn DATABASE_URL
// dorthin zeigt und PEAKS_ON_BOX nicht 0 ist.
let SUPA_URL;
try { SUPA_URL = supabasePgUrl(process.env); } catch (err) { console.error(err.message); process.exit(1); }
const ON_BOX = process.env.PEAKS_ON_BOX !== '0' && isLocalPg(process.env.DATABASE_URL);
const PACK = 2000; // Zeilen je Paket (~1,2 MB jsonb; Supabase work_mem 3500 kB)

function readSetFile() {
  const p = resolve(process.cwd(), 'public/tft-set.json');
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

function currentSet() {
  const n = readSetFile()?.setNumber;
  return Number.isInteger(n) ? n : null;
}

// Sets, deren Ende hoechstens `days` zurueckliegt. detect-tft-set.mjs schreibt
// den Eintrag mit `endedAt` beim Bump nach public/tft-set.json#history.
function recentlyEndedSets(days = 14) {
  const hist = readSetFile()?.history;
  if (!Array.isArray(hist)) return [];
  const cutoff = Date.now() - days * 86_400_000;
  return hist
    .filter(e => Number.isInteger(e?.setNumber) && Date.parse(e?.endedAt) >= cutoff)
    .map(e => Number(e.setNumber));
}

const SET = parseInt(arg('--set', String(currentSet() ?? NaN)), 10);
const MIN_SAMPLE = parseInt(arg('--min-sample', String(PEAK_MIN_SAMPLE)), 10);
const FULL = args.includes('--full');
const AUTO = args.includes('--auto');
const DRY_RUN = args.includes('--dry-run');
const LOL_ONLY = args.includes('--lol-only');
const NO_LOL = args.includes('--no-lol');
// Ist die Sperre belegt (ein anderer Lauf rechnet), endet der Lauf normal mit 0.
// close-tft-set.mjs braucht den Unterschied zu „nachgerechnet“ und gibt deshalb
// --busy-exit 75 mit (75 = „spaeter nochmal“, wie DEFER_EXIT_CODE der Tageslaeufe).
// Der Timer-Lauf setzt es nicht: fuer ihn ist ein belegter Lauf kein Fehler.
const BUSY_EXIT = Number.parseInt(arg('--busy-exit', '0'), 10) || 0;
// LoL: Partien im Split, nicht Snapshot-Tage wie bei TFT. 20 statt der 10, ab
// denen /api/summoner ueberhaupt einen Wert schreibt — ein Hoechstwert haelt
// den ganzen Split, er soll nicht aus dem ersten Dutzend Spiele stammen.
const LOL_MIN_GAMES = parseInt(arg('--lol-min-games', '20'), 10);
const SINCE = FULL
  ? null
  : (arg('--since', null) || new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10));

if (!LOL_ONLY && !Number.isInteger(SET)) {
  console.error('Kein Set: --set N angeben oder public/tft-set.json bereitstellen');
  process.exit(1);
}

// Die Rechnung selbst (cand/cov/peak/rpeak in einer Gruppierung je Spieler) und
// das Zusammenfuehren in Supabase stehen in scripts/lib/mv-peaks-sql.mjs.
// Kurz: peak = bester Wert IM FENSTER (der historische steckt in der Zieltabelle
// und wird nur bei einem hoeheren ersetzt), cov = Abdeckung ueber das GANZE Set
// (sonst haenge snapshot_count vom Laufzeitpunkt ab), ueberall nur bewertete
// Zeilen, Warteliste = nur diese Spieler (fuer sie dasselbe Ergebnis wie im Fenster).

let sdb = null; // Supabase: Sperren lesen, Ergebnis zusammenfuehren, LoL
let box = null; // Box-Postgres: rechnen (nur ON_BOX)

async function closedRegions(set) {
  const { rows } = await sdb.query(
    `select coalesce(min(set_number) > $1, false) as older,
            coalesce(array_agg(region) filter (where set_number = $1 and state in ('closing', 'closed')), '{}') as closed,
            coalesce(array_agg(region) filter (where set_number = $1), '{}') as known
       from tft_set_region_state`, [set]);
  const r = rows[0];
  const closed = r.closed.filter(x => /^[a-z0-9]{2,5}$/.test(x));
  return { closed, all: r.older || (r.known.length > 0 && closed.length === r.known.length) };
}

async function connect() {
  const statementMs = FULL || AUTO ? 2_400_000 : 600_000;
  sdb = await connectSupabaseClient({
    Client: pg.Client, connectionString: SUPA_URL, statementMs, queryMs: statementMs + 60_000, label: 'peaks',
  });
  if (!ON_BOX) return true;
  // pg-timeout: lokale Box-Datenbank (127.0.0.1, isLocalPg), kein Pooler; ganzes Set 18 gemessen ~12 s
  box = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15_000 });
  box.on('error', (e) => console.error(`Box-DB-Verbindung verworfen: ${e.message}`));
  await box.connect();
  await applyStatementTimeout(box, 900_000);
  await box.query("set work_mem = '256MB'");
  // Ein Lauf zur Zeit (Timer, Handlauf, Kind von close-tft-set). Faellt mit der
  // Verbindung weg, auch bei einem Absturz.
  const { rows: [l] } = await box.query("select pg_try_advisory_lock(hashtext('metastats-freeze-marketvalue-peaks')) as ok");
  return l.ok;
}

// LoL-Hoechstwert je Spieler und Split aus market_value_history. Nur Zeilen,
// die die Suche seit 0080 mit Split und Partienzahl schreibt; Altzeilen sind
// aus gemischten Splits gerechnet (split_estimated) und zaehlen nicht. Der
// Split steht in jeder Zeile, deshalb braucht es keinen Nachlauf beim
// Split-Wechsel wie bei TFT: das 7-Tage-Fenster erfasst die letzten Zeilen des
// alten Splits genauso wie die ersten des neuen.
const LT = 'lol_player_marketvalue_peaks';
const lolKeepIfLower = (col) =>
  `${col} = case when excluded.peak_value > ${LT}.peak_value then excluded.${col} else ${LT}.${col} end`;
const LOL_SQL = `
insert into ${LT} (player_id, split_id, peak_value, base_value, multiplier, games_analyzed, peak_at, updated_at)
select distinct on (h.player_id, h.split_id)
       h.player_id, h.split_id, h.market_value, h.base_value, h.multiplier, h.games_analyzed,
       h.recorded_at at time zone 'UTC', now()
  from market_value_history h
 where h.player_id is not null and h.split_id is not null
   and not h.split_estimated and h.games_analyzed >= $1
   and ($2::date is null or h.recorded_at >= $2::date)
 order by h.player_id, h.split_id, h.market_value desc, h.recorded_at asc
on conflict (player_id, split_id) do update set
  ${['base_value', 'multiplier', 'games_analyzed', 'peak_at'].map(lolKeepIfLower).join(',\n  ')},
  peak_value = greatest(excluded.peak_value, ${LT}.peak_value),
  updated_at = now()
`;

async function runLolPass(since) {
  console.log(`=== LoL-Marktwert-Peaks (${since ? `ab ${since}` : 'gesamter Verlauf'}, min ${LOL_MIN_GAMES} Partien im Split) ===`);
  const before = await sdb.query(`select count(*)::int as n from ${LT}`);
  if (DRY_RUN) {
    const c = await sdb.query(
      `select count(distinct (player_id, split_id))::int as n
         from market_value_history
        where player_id is not null and split_id is not null
          and not split_estimated and games_analyzed >= $1
          and ($2::date is null or recorded_at >= $2::date)`,
      [LOL_MIN_GAMES, since],
    );
    console.log(`[dry-run] ${c.rows[0].n} Spieler-Splits, ${before.rows[0].n} Zeilen bereits vorhanden`);
    return;
  }
  const res = await sdb.query(LOL_SQL, [LOL_MIN_GAMES, since]);
  const after = await sdb.query(`select count(*)::int as n from ${LT}`);
  console.log(`[lol-peaks] ${res.rowCount} Zeilen beruehrt, ${before.rows[0].n} -> ${after.rows[0].n} Zeilen`);
}

// Box: Ergebnis in eine Temp-Tabelle, dann seitenweise nach puuid als jsonb-Text
// nach Supabase (kein Umweg ueber JS-Datumswerte). Ein Paketfehler beendet den
// Durchgang — Wartelisten bleiben dann liegen, der naechste Lauf holt nach
// (jedes Paket ist fuer sich idempotent: Werte nur nach oben).
async function upsertFromBox(params, withList, closed) {
  await box.query('drop table if exists pg_temp.peaks_calc');
  await box.query('create temp table peaks_calc (puuid text primary key, doc jsonb not null)');
  await box.query(`insert into peaks_calc (puuid, doc) ${peaksCalcSql({ withList, closed })}`, params);
  const upsert = peaksUpsertSql(fromJsonPackage(), closed);
  let rows = 0; let cand = 0; let packs = 0;
  for (let after = ''; ;) {
    const { rows: [p] } = await box.query(
      `select count(*)::int as n, max(puuid) as last, coalesce(jsonb_agg(doc order by puuid), '[]'::jsonb)::text as docs
         from (select puuid, doc from peaks_calc where puuid > $1 order by puuid limit ${PACK}) b`, [after]);
    if (!p.n) break;
    const res = await sdb.query(upsert, [p.docs]);
    rows += res.rowCount; cand += p.n; packs++;
    after = p.last;
  }
  await box.query('drop table if exists pg_temp.peaks_calc');
  return { rows, cand, packs };
}

// Ein Durchgang. since = null bedeutet "ganzes Set"; list = nur diese Spieler.
async function runPass(set, since, list = null) {
  const scope = list ? `, ${list.length} Spieler aus der Warteliste` : '';
  console.log(`=== Marktwert-Peaks Set ${set} (${since ? `ab ${since}` : 'ganzes Set'}${scope}, min sample ${MIN_SAMPLE}, gerechnet ${ON_BOX ? 'auf der Box' : 'auf Supabase'}) ===`);
  const lock = await closedRegions(set);
  if (lock.all) { console.log(`[peaks] Set ${set} ist abgeschlossen — uebersprungen`); return; }
  if (lock.closed.length) console.log(`[peaks] abgeschlossen, ausgelassen: ${lock.closed.join(', ')}`);
  const before = await sdb.query(`select count(*)::int as n from ${T} where set_number = $1`, [set]);
  const params = list ? [set, MIN_SAMPLE, since, list] : [set, MIN_SAMPLE, since];

  if (DRY_RUN) {
    // Gezaehlt auf der Datenbank, die auch rechnet.
    const c = await (ON_BOX ? box : sdb).query(
      `select count(distinct puuid)::int as n
         from tft_player_marketvalue_snapshots
        where set_number = $1 and sample_size >= $2 and rated
          and ($3::date is null or snapshot_date >= $3::date)${notClosed('region', lock.closed)}${list ? ' and puuid = any($4::text[])' : ''}`,
      params,
    );
    console.log(`[dry-run] ${c.rows[0].n} Kandidaten, ${before.rows[0].n} Zeilen bereits vorhanden`);
    return;
  }

  const t0 = process.hrtime.bigint();
  let rows;
  if (ON_BOX) {
    const r = await upsertFromBox(params, Boolean(list), lock.closed);
    rows = r.rows;
    console.log(`[peaks] ${r.cand} Spieler gerechnet, ${r.packs} Paket(e) nach Supabase`);
  } else {
    const res = await sdb.query(peaksUpsertSql(fromCalc(peaksCalcSql({ withList: Boolean(list), closed: lock.closed })), lock.closed), params);
    rows = res.rowCount;
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const after = await sdb.query(`select count(*)::int as n from ${T} where set_number = $1`, [set]);
  console.log(`[peaks] ${rows} Zeilen neu oder geaendert in ${Math.round(ms)} ms`);
  console.log(`[peaks] Set ${set}: ${before.rows[0].n} -> ${after.rows[0].n} Zeilen`);
}

// Laufendes Set im Timer-Modus: Fenster, Warteliste oder nichts zu tun.
// Wartelisten erst nach dem gelungenen Durchgang loeschen, und nur die beim
// Start gelesenen — eine waehrenddessen geschriebene bleibt fuer den naechsten.
async function runCurrentSetAuto() {
  const stateDir = ownStateDir(MV_SYNC_STATE_NAME);
  const pending = stateDir ? readPending(stateDir) : null;
  const decision = decidePeaksMode({
    enabled: process.env.PEAKS_FROM_PENDING !== '0',
    stateDir,
    heartbeat: stateDir ? readHeartbeat(stateDir) : null,
    windowMark: stateDir ? readWindowMark(stateDir) : null,
    set: SET,
    pending,
  });
  console.log(`[peaks] Set ${SET}: ${decision.mode === 'window' ? 'Fenster-Lauf' : decision.mode === 'pending' ? 'nur Warteliste' : 'uebersprungen'} — ${decision.reason}`);
  if (decision.mode === 'window') await runPass(SET, SINCE);
  else if (decision.mode === 'pending') await runPass(SET, SINCE, [...pending.puuids]);
  if (!stateDir || DRY_RUN) return;
  if (decision.mode === 'window') {
    writeWindowMark(stateDir, SET, { onError: (err) => console.warn(`[peaks] Fenster-Marke nicht geschrieben: ${err.message}`) });
  }
  const n = removeFiles(pending.files);
  if (n) console.log(`[peaks] ${n} Warteliste(n) abgearbeitet`);
}

async function closeAll() {
  await Promise.allSettled([sdb?.end(), box?.end()]);
  sdb = null; box = null;
}

async function main() {
  if (!(await connect())) {
    console.log('[peaks] ein anderer Lauf rechnet gerade — nichts zu tun, Wartelisten bleiben');
    await closeAll();
    if (BUSY_EXIT) process.exit(BUSY_EXIT);
    return;
  }
  // Reihenfolge im Auto-Modus: laufendes Set zuerst. Ein Fehler im
  // Nachlauf-Durchgang darf den taeglichen Normalbetrieb nicht verhindern.
  // Die Warteliste gilt nur im Timer-Modus mit dem normalen 7-Tage-Fenster;
  // --full/--since rechnen wie bisher.
  const pendingAware = AUTO && !FULL && !args.includes('--since');
  const passes = [];
  if (!LOL_ONLY && !pendingAware) passes.push({ set: SET, since: SINCE });
  if (AUTO && !LOL_ONLY) {
    for (const ended of recentlyEndedSets()) {
      if (ended !== SET) passes.push({ set: ended, since: null });
    }
  }
  if (!LOL_ONLY && pendingAware) await runCurrentSetAuto();
  for (const p of passes) await runPass(p.set, p.since);
  if (!NO_LOL) await runLolPass(SINCE);
  await closeAll();
}

// Wiederholt nur der Timer-Lauf: jeder Versuch verbindet neu, liest die Warteliste
// neu und schreibt nur nach oben. --full/Set-Abschluss melden Fehler sofort weiter.
runWithRetries(main, {
  waitsMs: AUTO && !DRY_RUN ? PEAKS_RETRY_WAITS_MS : [],
  cleanup: closeAll,
  onRetry: (err, n, ms) => console.warn(`[peaks] Versuch ${n} gescheitert (${err.message}) — neuer Versuch in ${Math.round(ms / 1000)} s`),
}).catch(async (err) => {
  console.error('FAIL:', err.message);
  await closeAll();
  process.exit(1);
});

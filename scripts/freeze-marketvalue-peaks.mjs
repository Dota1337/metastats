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
 * Seit 23.11.2026 rechnet --auto das laufende Set nur noch einmal am Tag ueber
 * das ganze 7-Tage-Fenster, sonst nur fuer die Spieler, deren Snapshot-Zeilen
 * der Marktwert-Sync seitdem neu oder geaendert nach Supabase geschickt hat
 * (Warteliste im gemeinsamen Zustandsordner, scripts/lib/mv-peaks-pending.mjs).
 * Fuer diese Spieler ist die Rechnung dieselbe (cand = altes cand ∩ Liste),
 * alle anderen haetten unveraenderte Eingaben. Stimmt an der Absprache etwas
 * nicht, laeuft das Fenster wie bisher. Schalter: PEAKS_FROM_PENDING=0.
 * Geschrieben wird nur noch bei echter Aenderung (DO UPDATE … WHERE); der
 * LoL-Durchgang bleibt, wie er ist (Vertrag lol-marketvalue/peaks braucht
 * updated_at bei jeder Beruehrung).
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { pgStatementTimeout } from './lib/pg-url.mjs';
import { ownStateDir, removeFiles } from './lib/state-dir.mjs';
import {
  MV_SYNC_STATE_NAME, decidePeaksMode, readHeartbeat, readPending, readWindowMark, writeWindowMark,
} from './lib/mv-peaks-pending.mjs';

const args = process.argv.slice(2);
const arg = (k, def) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : def; };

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

// Die Peaks-Tabelle liegt NUR auf Supabase (auf der Box gemessen: to_regclass
// = NULL). Auf der Box zeigt DATABASE_URL auf das lokale Postgres, deshalb hat
// SUPABASE_DB_URL Vorrang; lokal existiert nur DATABASE_URL und der zeigt
// bereits auf Supabase.
const DB_URL = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
if (!DB_URL) {
  console.error('Weder SUPABASE_DB_URL noch DATABASE_URL gesetzt');
  process.exit(1);
}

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
const MIN_SAMPLE = parseInt(arg('--min-sample', '40'), 10);
const FULL = args.includes('--full');
const AUTO = args.includes('--auto');
const DRY_RUN = args.includes('--dry-run');
const LOL_ONLY = args.includes('--lol-only');
const NO_LOL = args.includes('--no-lol');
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

const T = 'tft_player_marketvalue_peaks';
// Peak-Spalten nur bei einem echt hoeheren Wert uebernehmen; bei Gleichstand
// gewinnt der frueher erreichte Eintrag (dieselbe Regel wie das order by unten).
const keepIfLower = (col) =>
  `${col} = case when excluded.final_value > ${T}.final_value then excluded.${col} else ${T}.${col} end`;

// cand: welche Spieler das Fenster ueberhaupt beruehrt hat.
// peak: bester Wert IM FENSTER — der historische Peak steckt bereits in der
//       Zieltabelle und wird unten nur bei einem hoeheren Wert ersetzt.
// cov:  Abdeckung ueber das GANZE Set, nicht nur ueber das Fenster, sonst waere
//       snapshot_count vom Laufzeitpunkt abhaengig statt idempotent. Der
//       Set-Filter fehlte in der alten SQL — dort zaehlte sie ueber Sets hinweg.
// Ueberall nur bewertete Zeilen: "nicht bewertet"-Tage sind kein Snapshot.
// withList: cand zusaetzlich auf die Spieler der Warteliste ($4) beschraenkt —
// cov und peak haengen nur an cand, fuer diese Spieler ist das Ergebnis also
// dasselbe wie im Fenster.
// WHERE am DO UPDATE: nur schreiben, wenn sich etwas aendert. Die Spalten aus
// keepIfLower und frozen_at aendern sich nur bei einem hoeheren final_value,
// das deckt die erste Stelle des Vergleichs ab; is distinct from behandelt
// NULL in first/last_snapshot_date richtig.
// listFilter in cov/peak aendert nichts am Ergebnis (cand ⊆ Liste), gibt dem
// Planer aber die Indexbedingung: gemessen 23.11.2026 (nur lesend, 15.584
// Spieler) 106 s und 204 Tsd. gelesene Bloecke statt 207 s / 554 Tsd. fuer das
// ganze Fenster; ohne den Filter las die Liste trotzdem das ganze Set (177 s).
const listFilter = ' and s.puuid = any($4::text[])';

// Hoechster Rang des Sets (Migration 0125, User 02.12.2026): Stufe, dann
// Division, dann LP; bei Gleichstand der frueheste Tag. Unabhaengig vom
// Marktwert — die Marktwert-Spitze liegt bei ~11 % der Spieler nicht auf dem
// hoechsten Rang. Nur nach oben, wie final_value.
const TIER_IDX = (col) => `case ${col} when 'CHALLENGER' then 9 when 'GRANDMASTER' then 8 when 'MASTER' then 7 when 'DIAMOND' then 6 when 'EMERALD' then 5 when 'PLATINUM' then 4 when 'GOLD' then 3 when 'SILVER' then 2 when 'BRONZE' then 1 when 'IRON' then 0 else -1 end`;
const DIV_IDX = (col) => `case ${col} when 'I' then 4 when 'II' then 3 when 'III' then 2 when 'IV' then 1 else 0 end`;
const rankKey = (tier, div, lp) => `(${TIER_IDX(tier)}, ${DIV_IDX(div)}, coalesce(${lp}, 0))`;
const RANK_HIGHER = `${rankKey('excluded.peak_rank_tier', 'excluded.peak_rank_division', 'excluded.peak_rank_lp')} > ${rankKey(`${T}.peak_rank_tier`, `${T}.peak_rank_division`, `${T}.peak_rank_lp`)}`;
const newRank = (col) => `case when ${RANK_HIGHER} then excluded.${col} else ${T}.${col} end`;
const RANK_COLS = ['peak_rank_tier', 'peak_rank_division', 'peak_rank_lp', 'peak_rank_date'];

// Abgeschlossene Regionen sind gesperrt (Migration 0128) und fallen vorher raus.
const notClosed = (col, closed) => (closed.length ? ` and ${col} <> all(array[${closed.map(r => `'${r}'`).join(', ')}]::text[])` : '');

async function closedRegions(set) {
  const { rows } = await pool.query(
    `select coalesce(min(set_number) > $1, false) as older,
            coalesce(array_agg(region) filter (where set_number = $1 and state in ('closing', 'closed')), '{}') as closed,
            coalesce(array_agg(region) filter (where set_number = $1), '{}') as known
       from tft_set_region_state`, [set]);
  const r = rows[0];
  const closed = r.closed.filter(x => /^[a-z0-9]{2,5}$/.test(x));
  return { closed, all: r.older || (r.known.length > 0 && closed.length === r.known.length) };
}

const peaksSql = (withList, closed) => `
with cand as (
  select distinct puuid
    from tft_player_marketvalue_snapshots
   where set_number = $1 and sample_size >= $2 and rated${notClosed('region', closed)}
     and ($3::date is null or snapshot_date >= $3::date)${withList ? `
     and puuid = any($4::text[])` : ''}
),
cov as (
  select s.puuid,
         count(*)::int        as snapshot_count,
         min(s.snapshot_date) as first_snapshot_date,
         max(s.snapshot_date) as last_snapshot_date
    from tft_player_marketvalue_snapshots s
    join cand c on c.puuid = s.puuid
   where s.set_number = $1 and s.rated${withList ? listFilter : ''}
   group by s.puuid
),
peak as (
  select distinct on (s.puuid)
         s.puuid, s.region, s.game_name, s.tag_line, s.snapshot_date,
         s.tier, s.rank, s.lp, s.ladder_rank,
         s.base_value, s.multiplier, s.final_value, s.sample_size, s.damping
    from tft_player_marketvalue_snapshots s
    join cand c on c.puuid = s.puuid
   where s.set_number = $1 and s.sample_size >= $2 and s.rated${notClosed('s.region', closed)}
     and ($3::date is null or s.snapshot_date >= $3::date)${withList ? listFilter : ''}
   order by s.puuid, s.final_value desc, s.snapshot_date asc
),
rpeak as (
  select distinct on (s.puuid)
         s.puuid, s.tier, s.rank, s.lp, s.snapshot_date
    from tft_player_marketvalue_snapshots s
    join cand c on c.puuid = s.puuid
   where s.set_number = $1 and s.rated${notClosed('s.region', closed)}
     and ($3::date is null or s.snapshot_date >= $3::date)${withList ? listFilter : ''}
   order by s.puuid, ${TIER_IDX('s.tier')} desc, ${DIV_IDX('s.rank')} desc,
            coalesce(s.lp, 0) desc, s.snapshot_date asc
)
insert into ${T} (
  puuid, set_number, region, game_name, tag_line, snapshot_date,
  tier, rank, lp, ladder_rank,
  base_value, multiplier, final_value, sample_size, damping,
  low_confidence, snapshot_count, first_snapshot_date, last_snapshot_date,
  ${RANK_COLS.join(', ')}
)
select p.puuid, $1, p.region, p.game_name, p.tag_line, p.snapshot_date,
       p.tier, p.rank, p.lp, p.ladder_rank,
       p.base_value, p.multiplier, p.final_value, p.sample_size, p.damping,
       (p.damping < 1), c.snapshot_count, c.first_snapshot_date, c.last_snapshot_date,
       r.tier, r.rank, r.lp, r.snapshot_date
  from peak p
  join cov c on c.puuid = p.puuid
  left join rpeak r on r.puuid = p.puuid
on conflict (puuid, set_number) do update set
  ${RANK_COLS.map(c => `${c} = ${newRank(c)}`).join(',\n  ')},
  ${[
    'region', 'game_name', 'tag_line', 'snapshot_date', 'tier', 'rank', 'lp',
    'ladder_rank', 'base_value', 'multiplier', 'sample_size', 'damping', 'low_confidence',
  ].map(keepIfLower).join(',\n  ')},
  frozen_at = case when excluded.final_value > ${T}.final_value then now() else ${T}.frozen_at end,
  final_value = greatest(excluded.final_value, ${T}.final_value),
  snapshot_count      = excluded.snapshot_count,
  first_snapshot_date = least(excluded.first_snapshot_date, ${T}.first_snapshot_date),
  last_snapshot_date  = greatest(excluded.last_snapshot_date, ${T}.last_snapshot_date)
where (greatest(excluded.final_value, ${T}.final_value), excluded.snapshot_count,
       least(excluded.first_snapshot_date, ${T}.first_snapshot_date),
       greatest(excluded.last_snapshot_date, ${T}.last_snapshot_date),
       ${RANK_COLS.map(newRank).join(',\n       ')})
      is distinct from
      (${T}.final_value, ${T}.snapshot_count, ${T}.first_snapshot_date, ${T}.last_snapshot_date,
       ${RANK_COLS.map(c => `${T}.${c}`).join(', ')})${notClosed(`${T}.region`, closed)}
`;

// Bewusst kopiert statt importiert: dieselbe Funktion steht bereits in
// db-exec.mjs, anon-lockout.mjs, daily-marketvalue-snapshot.mjs
// und drei weiteren Scripts. Das Supabase-Passwort enthaelt Sonderzeichen; ohne
// das Encoding wirft pg "Invalid URL".
function encodePasswordInPgUrl(url) {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd < 0) return url;
  const after = url.slice(schemeEnd + 3);
  const atIdx = after.lastIndexOf('@');
  if (atIdx < 0) return url;
  const userinfo = after.slice(0, atIdx);
  const rest = after.slice(atIdx);
  const colonIdx = userinfo.indexOf(':');
  if (colonIdx < 0) return url;
  return `${url.slice(0, schemeEnd + 3)}${userinfo.slice(0, colonIdx)}:${encodeURIComponent(userinfo.slice(colonIdx + 1))}${rest}`;
}

// pg-timeout: Abfragen bis 40 min gewollt; Obergrenze ist TimeoutStartSec=7200 der Unit metastats-marketvalue-peaks
const pool = new pg.Pool({
  connectionString: encodePasswordInPgUrl(DB_URL),
  ssl: { rejectUnauthorized: false },
  max: 2,
  // 10 min je Abfrage per SET nach dem Verbinden — die pg-Option
  // statement_timeout verwirft der Supabase-Pooler, dann galten 2 min und der
  // Lauf scheiterte jedes ~3. Mal (Journal 07.–12.11.2026), siehe pg-url.mjs.
  // Das ganze Set (--full, Nachlauf in --auto) bekommt 40 min: gemessen 02.12.2026
  // sonst 6 min, nach grossen Kopien (Supabase-Platte gedrosselt) ueber 10.
  ...pgStatementTimeout(FULL || AUTO ? 2_400_000 : 600_000),
});
// Ruhende Verbindungen, die der Server kappt (z. B. DB-Neustart), reissen sonst den Prozess.
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));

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
  const before = await pool.query(`select count(*)::int as n from ${LT}`);
  if (DRY_RUN) {
    const c = await pool.query(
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
  const res = await pool.query(LOL_SQL, [LOL_MIN_GAMES, since]);
  const after = await pool.query(`select count(*)::int as n from ${LT}`);
  console.log(`[lol-peaks] ${res.rowCount} Zeilen beruehrt, ${before.rows[0].n} -> ${after.rows[0].n} Zeilen`);
}

// Ein Durchgang. since = null bedeutet "ganzes Set"; list = nur diese Spieler.
async function runPass(set, since, list = null) {
  const scope = list ? `, ${list.length} Spieler aus der Warteliste` : '';
  console.log(`=== Marktwert-Peaks Set ${set} (${since ? `ab ${since}` : 'ganzes Set'}${scope}, min sample ${MIN_SAMPLE}) ===`);
  const lock = await closedRegions(set);
  if (lock.all) { console.log(`[peaks] Set ${set} ist abgeschlossen — uebersprungen`); return; }
  if (lock.closed.length) console.log(`[peaks] abgeschlossen, ausgelassen: ${lock.closed.join(', ')}`);
  const before = await pool.query(`select count(*)::int as n from ${T} where set_number = $1`, [set]);
  const params = list ? [set, MIN_SAMPLE, since, list] : [set, MIN_SAMPLE, since];

  if (DRY_RUN) {
    const c = await pool.query(
      `select count(distinct puuid)::int as n
         from tft_player_marketvalue_snapshots
        where set_number = $1 and sample_size >= $2 and rated
          and ($3::date is null or snapshot_date >= $3::date)${list ? ' and puuid = any($4::text[])' : ''}`,
      params,
    );
    console.log(`[dry-run] ${c.rows[0].n} Kandidaten, ${before.rows[0].n} Zeilen bereits vorhanden`);
    return;
  }

  const t0 = process.hrtime.bigint();
  const res = await pool.query(peaksSql(Boolean(list), lock.closed), params);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const after = await pool.query(`select count(*)::int as n from ${T} where set_number = $1`, [set]);
  console.log(`[peaks] ${res.rowCount} Zeilen neu oder geaendert in ${Math.round(ms)} ms`);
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

async function main() {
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
  await pool.end();
}

main().catch(err => {
  console.error('FAIL:', err.message);
  pool.end().catch(() => {});
  process.exit(1);
});

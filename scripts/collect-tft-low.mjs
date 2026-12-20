#!/usr/bin/env node
// Eisen bis Platin einmal je Set, kurz vor dem Set-Ende (Regeln: lib/tft-low-ranks.mjs).
// Laeuft taeglich (metastats-tft-low.timer) und tut an fast allen Tagen nichts.
// Schreibt nur Raenge (tft_player_set_rank, Box) und den Vermerk low_run am
// Regionszustand; den Rest macht der Abschluss (close-tft-set.mjs).
//
//   node scripts/collect-tft-low.mjs [--regions me1,ru] [--dry]
//   --count       alle 8 h (metastats-tft-ladder-counts.timer): nur zaehlen, wie viele
//                 Spieler von Diamant bis Eisen auf welcher Stufe mit wie vielen LP stehen
//                 (Platz im Spielerkopf, tft_ladder_counts). Speichert keine Spieler und
//                 setzt low_run nicht.
//   --force A|B   Lauf ohne Termin; B zaehlt als Endstand wie ein geplanter Lauf
//   --no-mark     low_run nicht setzen (Test)

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { BOX_ENV_FILE, fillProcessEnv } from './lib/env-file.mjs';

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

const { createRiotClient } = await import('./lib/riot-client.mjs');
const { LEAGUE_COUNT_PER_PLATFORM, leagueWindow } = await import('./lib/riot-limits.mjs');
const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
const { loadSetStates, observationRows, observeRanks, openSet, rankingLive } = await import('./lib/tft-set-state.mjs');
const { fetchLowEntries, LOW_TIERS, lowPhase } = await import('./lib/tft-low-ranks.mjs');
const { createLadderCounter } = await import('../app/lib/tft-ladder-place.mjs');
const { ladderCountsRow, saveLadderCounts } = await import('./lib/tft-ladder-counts.mjs');

const args = process.argv.slice(2);
const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const REGIONS = argVal('--regions') ? argVal('--regions').split(',').map(s => s.trim()).filter(Boolean) : ACTIVE_REGIONS;
const FORCE = argVal('--force');
const DRY = args.includes('--dry');
const COUNT = args.includes('--count');
const MARK = !args.includes('--no-mark');
for (const r of REGIONS) if (!ACTIVE_REGIONS.includes(r)) { console.error(`Unbekannte Region: ${r}`); process.exit(1); }
if (FORCE && !['A', 'B'].includes(FORCE)) { console.error('--force A oder B'); process.exit(1); }
if (!process.env.RIOT_API_KEY_TFT || !process.env.DATABASE_URL) { console.error('RIOT_API_KEY_TFT oder DATABASE_URL fehlt'); process.exit(1); }

const { patchStarts } = JSON.parse(readFileSync(resolve(process.cwd(), 'public/tft-set.json'), 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6, statement_timeout: 120_000 });
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));

const ownRows = async (region) => (await loadSetStates(pool)).filter(s => s.region === region);

async function collect(region, set, job) {
  const t0 = new Date();
  const riot = createRiotClient({ ...leagueWindow(), apiKey: process.env.RIOT_API_KEY_TFT, log: () => {} });
  let written = 0;
  const running = () => rankingLive(pool, { region, set, fetchJson: url => riot.fetchJson(url) });
  const res = await fetchLowEntries(region, url => riot.fetchJson(url), async (part) => {
    // Riot setzt die Region mittendrin zurueck → sofort aufhoeren, nichts ins neue Set.
    if (!(await running())) return false;
    const r = await observeRanks(pool, observationRows(region, part));
    written += r.written;
    return true;
  }, { log: console.log });
  // Im Zweifel nicht vollstaendig: ein Abruf waehrend des Resets liefert leere Seiten.
  const stillOpen = await running();
  const complete = !res.stopped && stillOpen && res.incomplete.length === 0 && res.players > 0;
  console.log(`[${region}] Set ${set} Lauf ${job.phase}: ${res.players} Spieler, ${written} geaendert, ${res.calls} Aufrufe, ${Math.round((Date.now() - t0) / 1000)} s`
    + `${complete ? '' : ` — UNVOLLSTAENDIG (${res.stopped || !stillOpen ? 'Reset' : res.incomplete.join(' ') || 'keine Spieler'})`}`);
  if (MARK) {
    await pool.query(
      'update tft_set_region_state set low_run = $3::jsonb, updated_at = now() where set_number = $1 and region = $2',
      [set, region, JSON.stringify({ phase: job.phase, start: job.start, at: t0.toISOString(), done_at: new Date().toISOString(), complete, players: res.players, incomplete: res.incomplete })],
    );
  }
  return complete;
}

// Diamant–Smaragd zuerst: das sind nur wenige Seiten.
const COUNT_PARTS = [['high', ['DIAMOND', 'EMERALD']], ['low', LOW_TIERS]];

/** Jeder Teil wird fuer sich gezaehlt und geschrieben: eine Luecke haelt den anderen nicht auf. */
async function countRegion(region) {
  let ok = true;
  for (const [part, tiers] of COUNT_PARTS) {
    ok = (await countPart(region, part, tiers).catch(err => {
      console.error(`[${region}] ${part}: FEHLER ${String(err?.message || err).slice(0, 200)}`);
      return false;
    })) && ok;
  }
  return ok;
}

/** Unvollstaendig → der alte Stand bleibt stehen. */
async function countPart(region, part, tiers) {
  const at = new Date();
  const tag = `[${region}] ${part}:`;
  const set = openSet(await ownRows(region));
  if (set == null) { console.log(`${tag} kein offenes Set — nicht gezaehlt`); return true; }
  const riot = createRiotClient({ ...leagueWindow(LEAGUE_COUNT_PER_PLATFORM), apiKey: process.env.RIOT_API_KEY_TFT, log: () => {} });
  const counter = createLadderCounter(part);
  const res = await fetchLowEntries(region, url => riot.fetchJson(url), async (entries) => {
    for (const e of entries) counter.add(e);
  }, { tiers, log: console.log, parallel: 4 });
  // Nach einem Reset liefert Riot leere Seiten: dann waere „vollstaendig" falsch.
  const live = await rankingLive(pool, { region, set, fetchJson: url => riot.fetchJson(url) });
  const secs = Math.round((Date.now() - at.getTime()) / 1000);
  if (!live) { console.log(`${tag} Rangliste gerade zurueckgesetzt — nicht geschrieben (${secs} s)`); return true; }
  if (res.incomplete.length) {
    console.log(`${tag} UNVOLLSTAENDIG (${res.incomplete.join(' ')}) — alter Stand bleibt (${secs} s)`);
    return false;
  }
  const row = ladderCountsRow({ region, set, part, at, counter });
  if (!DRY) await saveLadderCounts([row]);
  console.log(`${tag} Set ${set}, ${row.players} Spieler gezaehlt, ${res.calls} Aufrufe, ${secs} s${DRY ? ' (nicht geschrieben)' : ''}`);
  return true;
}

async function countAll() {
  if (process.env.LADDER_COUNTS === '0') { console.log('LADDER_COUNTS=0 — nichts zu tun'); return 0; }
  const ok = await Promise.all(REGIONS.map(countRegion));
  const bad = ok.filter(x => !x).length;
  console.log(`=== gezaehlt: ${ok.length - bad} von ${ok.length} Regionen ===`);
  return bad ? 1 : 0;
}

async function main() {
  if (COUNT) return countAll();
  const jobs = [];
  for (const region of REGIONS) {
    const rows = await ownRows(region);
    const set = openSet(rows);
    const lowRun = rows.find(r => Number(r.set_number) === set)?.low_run ?? null;
    const job = FORCE && set != null ? { phase: FORCE, start: today, reason: 'erzwungen' } : lowPhase({ set, lowRun, patchStarts, today });
    if (job.phase) jobs.push({ region, set, job }); else console.log(`[${region}] nichts zu tun: ${job.reason}`);
  }
  if (DRY || !jobs.length) { console.log(`=== ${jobs.length} Regionen faellig ===`); return 0; }
  // Je Plattform ein eigenes Riot-Limit, deshalb alle Regionen gleichzeitig.
  const ok = await Promise.all(jobs.map(j => collect(j.region, j.set, j.job).catch(err => {
    console.error(`[${j.region}] FEHLER: ${String(err?.message || err).slice(0, 200)}`);
    return false;
  })));
  const bad = ok.filter(x => !x).length;
  console.log(`=== fertig: ${ok.length - bad} von ${ok.length} Regionen vollstaendig ===`);
  return bad ? 1 : 0;
}

let code = 1;
try { code = await main(); } catch (err) { console.error(String(err?.message || err).slice(0, 300)); } finally { await pool.end().catch(() => {}); }
process.exit(code);

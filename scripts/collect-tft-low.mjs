#!/usr/bin/env node
// Eisen bis Platin einmal je Set, kurz vor dem Set-Ende (Regeln: lib/tft-low-ranks.mjs).
// Laeuft taeglich (metastats-tft-low.timer) und tut an fast allen Tagen nichts.
// Schreibt nur Raenge (tft_player_set_rank, Box) und den Vermerk low_run am
// Regionszustand; den Rest macht der Abschluss (close-tft-set.mjs).
//
//   node scripts/collect-tft-low.mjs [--regions me1,ru] [--dry]
//   --force A|B   Lauf ohne Termin; B zaehlt als Endstand wie ein geplanter Lauf
//   --no-mark     low_run nicht setzen (Test)

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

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

const { createRiotClient } = await import('./lib/riot-client.mjs');
const { leagueWindow } = await import('./lib/riot-limits.mjs');
const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
const { loadSetStates, observationRows, MIN_APEX, observeRanks, openSet } = await import('./lib/tft-set-state.mjs');
const { fetchLowEntries, lowPhase } = await import('./lib/tft-low-ranks.mjs');

const args = process.argv.slice(2);
const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const REGIONS = argVal('--regions') ? argVal('--regions').split(',').map(s => s.trim()).filter(Boolean) : ACTIVE_REGIONS;
const FORCE = argVal('--force');
const DRY = args.includes('--dry');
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
  // Reset sofort erkennen: der Zustand haengt dem 15-Minuten-Sammler hinterher, eine
  // leere Challenger-Liste zeigt ihn gleich (nur wo es vorher genug Spitzenspieler gab).
  const running = async () => {
    const rows = await ownRows(region);
    if (openSet(rows) !== set) return false;
    const apex = Number(rows.find(r => Number(r.set_number) === set)?.apex_count ?? 0);
    if (apex < MIN_APEX) return true;
    const list = await riot.fetchJson(`https://${region}.api.riotgames.com/tft/league/v1/challenger`);
    return Array.isArray(list?.entries) && list.entries.length > 0;
  };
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

async function main() {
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

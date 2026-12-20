#!/usr/bin/env node
// Taegliche Rangliste ab Smaragd fuer die Aufsteiger-Seite (/tft/rising).
//
// Pro Region: alle Liga-Listen von Smaragd IV bis Challenger holen, als
// Tagesstand in tft_ladder_daily schreiben, Zeilen aelter als 10 Tage
// loeschen. Danach fuer die Spitzenkandidaten (je Region die besten 20 ueber
// 1/3/5 Tage) die Partien des Zeitraums in den Match-Cache nachholen und
// fehlende Namen aufloesen. Mehr Spieler bekommen keinen einzigen Match-Call.
//
// Laeuft bewusst ohne `Conflicts=` neben dem Marktwert-Snapshot: der wuerde
// sonst mitten im Lauf gestoppt. Die Partien laufen deshalb ueber eine kleine
// eigene Decke (RESERVED.ladder in riot-limits.mjs).
//
// Rueckfall am Set-Start (tft-rising.mjs): hat eine Region heute weniger als
// 20 Master+, werden zusaetzlich ganze Divisionen unterhalb von Smaragd
// geholt, bis mindestens 2.500 Spieler gespeichert sind. Set-Rang und
// Set-Erkennung bekommen weiter nur Smaragd+. Aus mit RISING_FALLBACK=0.
//
// Nebenbei: Zaehlwerte Diamant–Smaragd fuer den Platz im Spielerkopf
// (tft_ladder_counts, 0137). Aus mit LADDER_COUNTS=0.
//
// Flags:
//   --regions euw1,kr   nur diese Regionen
//   --no-matches        nur die Liste schreiben, keine Partien, keine Namen

import { resolve } from 'node:path';
import pg from 'pg';
import { writeNamesChunked } from './lib/tft-player-names-writer.mjs';
import { BOX_ENV_FILE, fillProcessEnv } from './lib/env-file.mjs';

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

const { createRiotClient } = await import('./lib/riot-client.mjs');
const { riotWindowFor, leagueWindow } = await import('./lib/riot-limits.mjs');
const { fetchLadderEntries, fetchLowerDivisions } = await import('./lib/tft-league-entries.mjs');
const { refreshPlayerMatchCache } = await import('./lib/tft-match-cache-pg.mjs');
const { getRegionalRouting, getAccountRouting } = await import('./lib/regional-routing.mjs');
const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
const { CURRENT_SET, loadSetStartDate } = await import('./lib/current-set.mjs');
const {
  queryRisingCandidates, RISING_DAYS, RISING_LIMIT, APEX, RISING_FALLBACK_MIN_APEX, RISING_FALLBACK_STORE,
} = await import('./lib/tft-rising.mjs');
const { ladderSetFromDb } = await import('./lib/mv-ladder-set.mjs');
const { loadSetStatesIfAny, observationRows, observeRanks, rankingLive, writableSet } = await import('./lib/tft-set-state.mjs');
const { countEntries, ladderCountsRow, saveLadderCounts } = await import('./lib/tft-ladder-counts.mjs');

const API_KEY = process.env.RIOT_API_KEY_TFT;
const DATABASE_URL = process.env.DATABASE_URL;
const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || null;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || null;
if (!API_KEY) { console.error('RIOT_API_KEY_TFT fehlt'); process.exit(1); }
if (!DATABASE_URL) { console.error('DATABASE_URL fehlt'); process.exit(1); }
if (!CURRENT_SET) { console.error('Aktuelles Set unbekannt'); process.exit(1); }

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const REGIONS = argVal('--regions')
  ? argVal('--regions').split(',').map(s => s.trim()).filter(Boolean)
  : ACTIVE_REGIONS;
for (const r of REGIONS) {
  if (!ACTIVE_REGIONS.includes(r)) { console.error(`Unbekannte Region: ${r}`); process.exit(1); }
}
const NO_MATCHES = args.includes('--no-matches');
const RETENTION_DAYS = 10;
const FALLBACK_ON = process.env.RISING_FALLBACK !== '0';
// Hoechstens so viele Liga-Aufrufe je Region fuer den Rueckfall (~5 min bei
// 20 Aufrufen je 10,5 s). Greift er, endet die Liste vor der angebrochenen Division.
const FALLBACK_MAX_CALLS = 600;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4, statement_timeout: 120_000 });
// Ruhende Verbindungen, die der Server kappt (z. B. DB-Neustart), reissen sonst den Prozess.
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));

// Ein Liga-Client pro Plattform (eigene Zaehler je Host), ein Partien-Client
// pro Regional-Route (fuenf Regionen teilen sich europe).
const clusterClients = new Map();
function clusterClient(cluster) {
  let c = clusterClients.get(cluster);
  if (!c) {
    c = createRiotClient({ ...riotWindowFor('ladder'), apiKey: API_KEY, log: () => {} });
    clusterClients.set(cluster, c);
  }
  return c;
}

const today = new Date().toISOString().slice(0, 10);

async function writeLadder(region, entries, setNumber) {
  const rows = [...entries.values()];
  const CHUNK = 5000;
  for (let k = 0; k < rows.length; k += CHUNK) {
    const part = rows.slice(k, k + CHUNK);
    await pool.query(
      `insert into tft_ladder_daily
         (puuid, region, day, set_number, tier, rank, lp, wins, losses, fetched_at)
       select u.puuid, $1, $2::date, $3, u.tier, u.rank, u.lp, u.wins, u.losses, u.at
         from unnest($4::text[], $5::text[], $6::text[], $7::int[], $8::int[], $9::int[], $10::timestamptz[])
           as u(puuid, tier, rank, lp, wins, losses, at)
       on conflict (puuid, region, day) do update set
         tier = excluded.tier, rank = excluded.rank,
         lp = excluded.lp, wins = excluded.wins, losses = excluded.losses,
         fetched_at = excluded.fetched_at
       -- Eine Tageszeile wechselt ihr Set nie: der letzte Stand des alten Sets bleibt.
       where tft_ladder_daily.set_number = excluded.set_number`,
      [
        region, today, setNumber,
        part.map(e => e.puuid),
        part.map(e => e.tier),
        part.map(e => (['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(e.tier) ? null : e.rank)),
        part.map(e => e.lp),
        part.map(e => e.wins),
        part.map(e => e.losses),
        part.map(e => e.at.toISOString()),
      ],
    );
  }
  return rows.length;
}

/** Zaehlwerte Diamant–Smaragd: nur aus vollstaendigen Divisionen und nie nach einem Reset. */
async function writeCounts(region, set, at, entries, incomplete, fetchJson) {
  const gaps = incomplete.filter(d => /^(DIAMOND|EMERALD)_/.test(d));
  if (gaps.length) { console.log(`[${region}] Zaehlwerte ausgelassen: ${gaps.join(' ')}`); return; }
  if (!(await rankingLive(pool, { region, set, fetchJson }))) { console.log(`[${region}] Zaehlwerte ausgelassen: Rangliste zurueckgesetzt`); return; }
  const row = ladderCountsRow({ region, set, part: 'high', at, counter: countEntries('high', entries.values()) });
  if (await saveLadderCounts([row])) console.log(`[${region}] Zaehlwerte: ${row.players} Spieler Diamant–Smaragd`);
}

async function collectRegion(region) {
  const t0 = Date.now();
  const league = createRiotClient({ ...leagueWindow(), apiKey: API_KEY, log: () => {} });
  const { entries, apexLoaded, incomplete, calls } = await fetchLadderEntries(
    region, url => league.fetchJson(url), { log: m => console.log(m) },
  );
  // Ohne eine einzige Apex-Liste waere der Tagesstand der Region wertlos: die
  // Seite nimmt den juengsten Tag als Endstand, und dann fehlten dort alle
  // Master+. Lieber den Tag auslassen — der Vortag bleibt der Endstand.
  if (apexLoaded === 0) {
    console.log(`[${region}] keine Apex-Liste geladen — Tag nicht geschrieben (${calls} Aufrufe)`);
    return { region, written: 0, ok: false };
  }
  // Das Set sagt der Zustand der Region (15-Minuten-Sammler, 0126). Nur ohne
  // gefuehrten Zustand: erst das neue, wenn die Rangliste wirklich neu begonnen hat.
  const stateSet = writableSet(await loadSetStatesIfAny(pool), region, CURRENT_SET);
  if (stateSet.skip) {
    console.log(`[${region}] ${stateSet.skip} — Tag nicht geschrieben`);
    return { region, written: 0, ok: true };
  }
  const ladderSet = stateSet.known
    ? { set: stateSet.set, reason: 'Regionszustand' }
    : await ladderSetFromDb(pool, { region, today, currentSet: CURRENT_SET, entries });
  if (ladderSet.set !== CURRENT_SET) console.log(`[${region}] Rangliste laeuft noch im alten Set ${ladderSet.set}`);
  // Rueckfall erst hier: nach der Set-Pruefung (die sieht nur Smaragd+) und nur im
  // laufenden Set. Nur auf einer von oben vollstaendigen Liste — fehlt eine
  // Division darueber, waeren „die besten 500" falsch.
  const apexCount = [...entries.values()].filter(e => APEX.includes(e.tier)).length;
  let toWrite = entries;
  if (FALLBACK_ON && ladderSet.set === CURRENT_SET && apexCount < RISING_FALLBACK_MIN_APEX) {
    if (incomplete.length) {
      console.log(`[${region}] Rueckfall ausgelassen: Liste oben unvollstaendig (${incomplete.join(' ')})`);
    } else {
      toWrite = new Map(entries);
      const fb = await fetchLowerDivisions(region, url => league.fetchJson(url), {
        into: toWrite, minPlayers: RISING_FALLBACK_STORE, maxCalls: FALLBACK_MAX_CALLS, log: m => console.log(m),
      });
      console.log(`[${region}] Rueckfall (${apexCount} Master+): +${fb.added} Spieler bis ${fb.lastDivision ?? 'Smaragd'}, ${toWrite.size} gesamt, ${fb.calls} Aufrufe, Ende: ${fb.stop}`);
    }
  }
  const written = await writeLadder(region, toWrite, ladderSet.set);
  // Rang je Spieler und Set (Migration 0126): Hoechststand + letzter Stand. Ein Fehler
  // hier darf den Tagesstand nicht kippen — der naechste Lauf holt es nach.
  if (stateSet.known && process.env.SET_RANK_WRITE !== '0') {
    try {
      const r = await observeRanks(pool, observationRows(region, entries.values()));
      console.log(`[${region}] Set-Rang: ${r.written} geaendert${r.behind ? `, ${r.behind} aelter` : ''}${r.copied ? `, ${r.copied} Altstaende abgewiesen` : ''}${r.no_set ? `, ${r.no_set} ohne offenes Set` : ''}`);
    } catch (err) {
      console.log(`[${region}] Set-Rang nicht geschrieben: ${err.message}`);
    }
  }
  if (stateSet.known) {
    await writeCounts(region, stateSet.set, new Date(t0), entries, incomplete, url => league.fetchJson(url))
      .catch(err => console.log(`[${region}] Zaehlwerte: ${err.message}`));
  }
  console.log(`[${region}] Set ${ladderSet.set} (${ladderSet.reason}): ${written} Spieler geschrieben, ${calls} Aufrufe, ${Math.round((Date.now() - t0) / 1000)} s`
    + (incomplete.length ? `, unvollstaendig: ${incomplete.join(' ')}` : ''));
  return { region, written, ok: true, set: ladderSet.set, apexCount };
}

async function missingNames(puuids) {
  if (!SUPA_URL || !SUPA_KEY || puuids.length === 0) return new Set();
  const have = new Set();
  for (let k = 0; k < puuids.length; k += 100) {
    const list = puuids.slice(k, k + 100).map(p => `"${p}"`).join(',');
    const res = await fetch(
      `${SUPA_URL}/rest/v1/tft_player_names?select=puuid&puuid=in.(${encodeURIComponent(list)})`,
      { headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` }, signal: AbortSignal.timeout(30_000) },
    );
    if (!res.ok) throw new Error(`tft_player_names HTTP ${res.status}`);
    for (const r of await res.json()) have.add(r.puuid);
  }
  return new Set(puuids.filter(p => !have.has(p)));
}

async function resolveNames(cands) {
  if (!SUPA_KEY) { console.log('[names] kein SUPABASE_SERVICE_ROLE_KEY — uebersprungen'); return; }
  try {
    const missing = await missingNames([...new Set(cands.map(c => c.puuid))]);
    const rows = [];
    const seen = new Set();
    for (const c of cands) {
      if (!missing.has(c.puuid) || seen.has(c.puuid)) continue;
      seen.add(c.puuid);
      const acc = await clusterClient(getAccountRouting(c.region)).fetchJson(
        `https://${getAccountRouting(c.region)}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${c.puuid}`,
        { safe: true },
      );
      if (!acc?.gameName || !acc?.tagLine) continue;
      rows.push({
        puuid: c.puuid, game_name: acc.gameName, tag_line: acc.tagLine, region: c.region,
        tier: c.after.tier, division: c.after.rank, lp: c.after.lp,
        last_seen: new Date().toISOString(),
      });
    }
    if (rows.length === 0) { console.log(`[names] ${missing.size} ohne Namen, 0 aufgeloest`); return; }
    // Gleicher Schreiber wie der Tageslauf (Halbieren bei Zeitabbruch); ohne
    // Statusdatei — die Namen fehlen bis zum naechsten Lauf und werden dann
    // erneut aufgeloest (missingNames).
    const res = await writeNamesChunked({
      rows, rpcUrl: `${SUPA_URL}/rest/v1/rpc/upsert_tft_player_names`, key: SUPA_KEY,
      log: (line) => console.log(line),
    });
    console.log(`[names] ${missing.size} ohne Namen, ${rows.length} aufgeloest, ${res.written} geschrieben${res.error ? ` — Abbruch ${res.error}` : ''}`);
  } catch (err) {
    console.log(`[names] Fehler: ${err?.message || err}`);
  }
}

// Partien fuer die Master+-Liste UND, falls die zu kurz ist, die Liste der
// besten 500 (tft-rising.mjs). Die Master+-Liste immer mit: ein Master-
// Aufsteiger kann in „alle Regionen" stehen, in seiner Region aber von
// Diamant-Aufsteigern aus den 20 verdraengt sein.
async function fillMatches(region, setStartSec) {
  const byPuuid = new Map();
  const add = (cands) => {
    for (const c of cands) {
      const prev = byPuuid.get(c.puuid);
      if (!prev || c.startAt < prev.startAt) byPuuid.set(c.puuid, c);
    }
  };
  for (const days of RISING_DAYS) {
    const base = { setNumber: CURRENT_SET, days, region, limit: RISING_LIMIT };
    const apex = await queryRisingCandidates(pool, { ...base, mode: 'apex' });
    add(apex);
    if (apex.length < RISING_LIMIT) add(await queryRisingCandidates(pool, { ...base, mode: 'top' }));
  }
  return loadMatches(region, [...byPuuid.values()], setStartSec);
}

// „Alle Regionen" entscheidet global (tft-rising.mjs): ist sie im Rueckfall,
// koennen dort Spieler aus Regionen stehen, deren eigene Liste noch Master+
// zeigt — fuer die hat fillMatches keine Partien geholt. Laeuft jede Nacht;
// ist „alle" Master+, stecken die Kandidaten schon in den Regionslisten und es
// wird nichts nachgeholt (kostet dann nur die drei Abfragen).
async function fillGlobalFallback(covered, setStartSec) {
  const byKey = new Map();
  for (const days of RISING_DAYS) {
    const cands = await queryRisingCandidates(pool, { setNumber: CURRENT_SET, days, region: null, limit: RISING_LIMIT });
    for (const c of cands) {
      const k = `${c.puuid}|${c.region}`;
      if (covered.has(k)) continue;
      const prev = byKey.get(k);
      if (!prev || c.startAt < prev.startAt) byKey.set(k, c);
    }
  }
  const byRegion = new Map();
  for (const c of byKey.values()) {
    if (!byRegion.has(c.region)) byRegion.set(c.region, []);
    byRegion.get(c.region).push(c);
  }
  const out = await Promise.all([...byRegion].map(([region, cands]) => loadMatches(region, cands, setStartSec, 'alle Regionen')));
  if (byKey.size === 0) console.log('[alle Regionen] keine zusaetzlichen Kandidaten');
  return out.flat();
}

async function loadMatches(region, cands, setStartSec, label = null) {
  const regional = getRegionalRouting(region);
  const riot = clusterClient(regional);
  let fresh = 0;
  let failed = 0;
  for (const c of cands) {
    // Eine Stunde Vorlauf: der Stand am Starttag kann vor seiner letzten
    // Partie abgerufen worden sein, die Partie selbst liegt dann knapp davor.
    const startSec = Math.max(Math.floor(c.startAt.getTime() / 1000) - 3600, setStartSec ?? 0);
    try {
      const r = await refreshPlayerMatchCache(pool, c.puuid, region, regional, riot, {
        startTimeSec: startSec, maxIds: 200, maxStaleMinutes: 60, concurrency: 4, syncSupabase: false,
      });
      fresh += r.newMatches;
    } catch (err) {
      failed++;
      console.log(`[${region}] Partien ${c.puuid.slice(0, 8)}: ${err.message}`);
    }
  }
  console.log(`[${region}] ${cands.length} Kandidaten${label ? ` (${label})` : ''}, ${fresh} neue Partien${failed ? `, ${failed} Fehler` : ''}`);
  return cands;
}

// Legt „alle Regionen" fuer 1/3/5 Tage im Vorrat des Box-Dienstes ab
// (tft_rising_cache, 0106). Live braucht die Liste 18-26 s, die Vercel-Route
// wartet 15 s. Nacheinander, weil die Abfrage an der Platte haengt. Laeuft auch
// im Fehlerweg — sonst traefe der Nachhol-Spiegel um 06:30 einen alten Vorrat.
// Fehler werden nur gemeldet, der Exit-Code des Sammlers bleibt unberuehrt.
let warmed = false;
async function warmRising() {
  if (warmed) return;
  warmed = true;
  const token = process.env.REFRESH_API_TOKEN;
  if (!token) { console.log('[rising-vorrat] REFRESH_API_TOKEN fehlt — nicht vorgerechnet'); return; }
  const port = Number(process.env.REFRESH_API_PORT || 4000);   // gleicher Default wie refresh-api-server
  for (const days of RISING_DAYS) {
    const t = Date.now();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/rising`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ days, region: 'all', warm: true }),
        signal: AbortSignal.timeout(150_000),
      });
      const j = await res.json().catch(() => ({}));
      const s = Math.round((Date.now() - t) / 1000);
      console.log(!res.ok
        ? `[rising-vorrat] ${days} Tage: HTTP ${res.status} ${j.error ?? ''}`
        : j.warmed
          ? `[rising-vorrat] ${days} Tage: ${j.players} Spieler, Endtag ${j.endDay}, ${s} s`
          : `[rising-vorrat] ${days} Tage: keine Daten — Vorrat unveraendert`);
    } catch (err) {
      console.log(`[rising-vorrat] ${days} Tage: ${err.message}`);
    }
  }
}

async function main() {
  const started = Date.now();
  console.log(`=== Rangliste ${today} — Set ${CURRENT_SET}, ${REGIONS.length} Regionen ===`);

  const results = await Promise.all(REGIONS.map(r => collectRegion(r).catch(err => {
    console.log(`[${r}] Fehler: ${err.message}`);
    return { region: r, written: 0, ok: false };
  })));

  const del = await pool.query(
    `delete from tft_ladder_daily where day < $1::date - $2::int`, [today, RETENTION_DAYS],
  );
  console.log(`[aufraeumen] ${del.rowCount} Zeilen aelter als ${RETENTION_DAYS} Tage geloescht`);

  if (!NO_MATCHES) {
    const setStart = loadSetStartDate();
    const setStartSec = setStart ? Math.floor(Date.parse(`${setStart}T00:00:00Z`) / 1000) : null;
    // Nur Regionen mit Stand im laufenden Set: die anderen haben keine Kandidaten, und
    // ihre Abfrage lief am 02.12. fuer euw1/na1 ins Zeitlimit (120 s).
    // Regionen parallel, die Decke pro Route begrenzt ohnehin.
    const all = await Promise.all(results.filter(r => r.ok && r.written > 0 && r.set === CURRENT_SET).map(r => fillMatches(r.region, setStartSec).catch(err => {
      console.log(`[${r.region}] Kandidaten: ${err.message}`);
      return [];
    })));
    const covered = new Set(all.flat().map(c => `${c.puuid}|${c.region}`));
    all.push(await fillGlobalFallback(covered, setStartSec).catch(err => {
      console.log(`[alle Regionen] Kandidaten: ${err.message}`);
      return [];
    }));
    await resolveNames(all.flat());
  }

  await warmRising();

  const size = await pool.query(`select pg_size_pretty(pg_total_relation_size('tft_ladder_daily')) as s, count(*)::int as n from tft_ladder_daily`);
  console.log(`[tabelle] ${size.rows[0].n} Zeilen, ${size.rows[0].s}`);
  const failed = results.filter(r => !r.ok).map(r => r.region);
  console.log(`=== fertig in ${Math.round((Date.now() - started) / 1000)} s${failed.length ? `, ohne Stand: ${failed.join(' ')}` : ''} ===`);
  await pool.end();
  // Mehr als die Haelfte der Regionen ohne Stand ist kein Einzelausfall mehr.
  if (failed.length > REGIONS.length / 2) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await warmRising().catch(() => {});
  try { await pool.end(); } catch {}
  process.exit(1);
});

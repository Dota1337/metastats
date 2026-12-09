#!/usr/bin/env node
// Raenge eines beendeten TFT-Sets zusammensetzen und nach Supabase bringen.
//
// Laeuft nur auf der Box (tft_ladder_daily und die Marktwert-Zeilen liegen dort).
// Regeln: scripts/lib/tft-set-close.mjs.
//
//   node scripts/close-tft-set.mjs --build --set 18 [--regions kr,vn2] [--dry]
//       setzt die Raenge zusammen (fasst nur tft_player_set_rank an). --dry macht
//       alles in einer Transaktion und nimmt es wieder zurueck.
//   node scripts/close-tft-set.mjs --copy --set 18 [--regions …]
//       gleicht Box und Supabase ab (beide Richtungen, nur Unterschiede).
//   node scripts/close-tft-set.mjs --close [--max 4] [--after-hours 24]
//       Job nach den Marktwert-Hoechstwerten (zweites ExecStart von
//       metastats-marketvalue-peaks.service). Schliesst jede Region, deren Set seit
//       24 h beendet und nicht angehalten (hold) ist:
//         1. Marktwert-Hoechstwerte vollstaendig? Nur sonst nachrechnen (freeze-marketvalue-peaks)
//         2. Raenge bauen, Profilaufrufe aus Supabase dazuholen, Endrang setzen, kopieren
//         3. Marktwert-Zeilen in beiden Datenbanken gleich viele?
//         4. closing → Pruefsummen beider Seiten gleich? → Archivdatei →
//            Supabase closed → Box closed
//       Stimmt etwas nicht, bleibt die Region beendet und der Grund steht in note.

import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createGzip } from 'node:zlib';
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

const { isLocalPg } = await import('./lib/tft-set-rank-seeds.mjs');
const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
const { loadSetStates, setIsOver } = await import('./lib/tft-set-state.mjs');
const { DIGEST_TABLES } = await import('./lib/tft-set-contract.mjs');
const { applyStatementTimeout, pgStatementTimeout, supabasePgUrl } = await import('./lib/pg-url.mjs');
const { buildSetRanks, loadPeakValues, loadSupaRows, markEnd, peakGaps, pullToBox, pushToSupa } = await import('./lib/tft-set-close.mjs');

const args = process.argv.slice(2);
const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const SET = Number.parseInt(argVal('--set') ?? '', 10);
const REGIONS = argVal('--regions') ? argVal('--regions').split(',').map(s => s.trim()).filter(Boolean) : ACTIVE_REGIONS;
const DRY = args.includes('--dry');
const BUILD = args.includes('--build');
const COPY = args.includes('--copy');
const CLOSE = args.includes('--close');
const MAX = Number.parseInt(argVal('--max') ?? '4', 10);
/** So lange nach dem Ende: Tagesliste, Marktwert-Kopie und Profilaufrufe sind durch. */
const CLOSE_AFTER_MS = Math.max(0, Number.parseFloat(argVal('--after-hours') ?? '24')) * 3600_000;
const ARCHIVE = process.env.TFT_SET_ARCHIVE_DIR || '/mnt/HC_Volume_105869432/archiv-tabellen';
if (!isLocalPg(process.env.DATABASE_URL)) { console.error('Nur auf der Box: DATABASE_URL zeigt nicht auf die lokale Datenbank'); process.exit(1); }
if (!CLOSE && (!Number.isInteger(SET) || (!BUILD && !COPY))) { console.error('Aufruf: --close, oder --build | --copy mit --set N'); process.exit(1); }
for (const r of REGIONS) if (!ACTIVE_REGIONS.includes(r)) { console.error(`Unbekannte Region: ${r}`); process.exit(1); }

const SUPA = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
// pg-timeout: lokale Box-Datenbank (127.0.0.1, oben geprueft), kein Pooler dazwischen
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, ...pgStatementTimeout(900_000) });
pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));
const sec = (t) => `${((Date.now() - t) / 1000).toFixed(1)} s`;

async function buildRegion(states, region, set = SET) {
  const t = Date.now();
  const st = states.find(s => Number(s.set_number) === set && s.region === region);
  if (!st) { console.log(`[${region}] kein Zustand fuer Set ${set} — uebersprungen`); return; }
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query("set local work_mem = '128MB'");
    const b = await buildSetRanks(db, { set, region });
    let end = null;
    if (setIsOver(states, set, region)) end = await markEnd(db, { set, region, endedAt: st.ended_at, lowRun: st.low_run });
    await db.query(DRY ? 'rollback' : 'commit');
    console.log(`[${region}] ${b.players} Spieler, ${b.written} geschrieben`
      + (end ? `, Endrang ${end.end_ok} (davon ${end.capped} Master ohne LP, ${end.fresh_only} nach der Liste gemessen), letzte Liste ${end.day}` : ', Set laeuft noch')
      + ` — ${DRY ? 'Trockenlauf, ' : ''}${sec(t)}`);
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

async function copyRegion(region, set = SET) {
  const t = Date.now();
  if (!SUPA.url || !SUPA.key) throw new Error('Supabase-Zugang fehlt');
  const supaRows = await loadSupaRows({ ...SUPA, set, region });
  const pulled = DRY ? 0 : await pullToBox(pool, { set, supaRows });
  const r = DRY ? { total: 0, sent: 0 } : await pushToSupa(pool, { ...SUPA, set, region, supaRows });
  console.log(`[${region}] Supabase hatte ${supaRows.length}, geholt ${pulled}, Box ${r.total}, gesendet ${r.sent} — ${sec(t)}`);
}

async function digests(db, name, set, region, tables = DIGEST_TABLES[name]) {
  const out = {};
  for (const t of tables) {
    const q = await db.query('select public.tft_set_digest($1::int, $2::text, $3::text) as d', [set, region, t]);
    out[t] = q.rows[0].d;
  }
  return out;
}

const sameDigest = (a, b) => a && b && Number(a.n) === Number(b.n) && String(a.h) === String(b.h);

/** Warum die Region (noch) nicht geschlossen werden darf; null = alles gleich. */
function mismatch(box, supa) {
  if (Number(box.tft_player_set_rank.n) === 0) return 'keine Raenge gebaut';
  if (!sameDigest(box.tft_player_set_rank, supa.tft_player_set_rank)) return `Raenge ungleich (Box ${box.tft_player_set_rank.n}, Supabase ${supa.tft_player_set_rank.n})`;
  for (const t of ['tft_player_marketvalue_snapshots', 'tft_player_season_stats']) {
    if (!box[t] && !supa[t]) continue;
    if (Number(box[t].n) !== Number(supa[t].n)) return `${t}: Box ${box[t].n}, Supabase ${supa[t].n} Zeilen`;
  }
  return null;
}

async function archiveRegion(set, region) {
  const dir = join(ARCHIVE, `set${set}-raenge`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${region}.jsonl.gz`);
  const gz = createGzip();
  const out = createWriteStream(`${file}.tmp`);
  gz.pipe(out);
  const done = new Promise((ok, bad) => { out.on('finish', ok); out.on('error', bad); gz.on('error', bad); });
  let n = 0;
  for (let after = ''; ;) {
    const { rows } = await pool.query('select * from tft_player_set_rank where set_number = $1 and region = $2 and puuid > $3 order by puuid limit 5000', [set, region, after]);
    if (!rows.length) break;
    for (const r of rows) gz.write(`${JSON.stringify(r)}\n`);
    n += rows.length;
    after = rows[rows.length - 1].puuid;
  }
  gz.end();
  await done;
  renameSync(`${file}.tmp`, file);
  return { file, n };
}

async function closeRegion(supaDb, set, region) {
  const t = Date.now();
  const note = (text, state) => pool.query(
    `update tft_set_region_state set note = $3${state ? `, state = '${state}'` : ''}, updated_at = now()
      where set_number = $1 and region = $2 and state in ('ended', 'closing')`, [set, region, text]);
  try {
    // Zurueck aus einem abgebrochenen Abschluss: neu bauen darf nur ein beendetes Set.
    await pool.query("update tft_set_region_state set state = 'ended' where set_number = $1 and region = $2 and state = 'closing'", [set, region]);
    const states = await loadSetStates(pool);
    await buildRegion(states, region, set);
    await copyRegion(region, set);
    // Was der Abgleich aus Supabase dazugeholt hat, braucht noch den Endrang-Vermerk.
    await buildRegion(states, region, set);
    await copyRegion(region, set);
    // Vorab nur die Raenge; die grossen Tabellen prueft der zweite Durchgang nach dem Sperren.
    const ranks = ['tft_player_set_rank'];
    const before = mismatch(await digests(pool, 'box', set, region, ranks), await digests(supaDb, 'supa', set, region, ranks));
    if (before) { await note(before); console.log(`[${region}] Set ${set} bleibt offen: ${before}`); return false; }

    const up = await pool.query(
      "update tft_set_region_state set state = 'closing', updated_at = now() where set_number = $1 and region = $2 and state = 'ended' and not hold", [set, region]);
    if (up.rowCount !== 1) { console.log(`[${region}] Set ${set}: Zustand inzwischen anders — nichts geschlossen`); return false; }
    const box = await digests(pool, 'box', set, region);
    const supa = await digests(supaDb, 'supa', set, region);
    const bad = mismatch(box, supa);
    if (bad) { await note(bad, 'ended'); console.log(`[${region}] Set ${set} bleibt offen: ${bad}`); return false; }
    const arch = await archiveRegion(set, region);
    if (arch.n !== Number(box.tft_player_set_rank.n)) { await note('Archivdatei unvollstaendig', 'ended'); return false; }
    const digest = JSON.stringify({ box, supa });
    await supaDb.query(
      "update public.tft_set_region_state set state = 'closed', closed_at = now(), digest = $3::jsonb, updated_at = now() where set_number = $1 and region = $2",
      [set, region, digest]);
    await pool.query(
      "update tft_set_region_state set state = 'closed', closed_at = now(), digest = $3::jsonb, note = 'abgeschlossen', updated_at = now() where set_number = $1 and region = $2 and state = 'closing'",
      [set, region, digest]);
    console.log(`[${region}] Set ${set} abgeschlossen: ${box.tft_player_set_rank.n} Raenge, ${box.tft_player_marketvalue_snapshots.n} Marktwert-Zeilen, Archiv ${arch.file} — ${sec(t)}`);
    return true;
  } catch (err) {
    await note(String(err?.message || err).slice(0, 200), 'ended').catch(() => {});
    throw err;
  }
}

const peaksBySet = new Map();
const refrozen = new Set();
/** Hoechstwerte der Region vollstaendig? Bei Luecken einmal je Set nachrechnen. */
async function peaksComplete(supaDb, set, region) {
  if (!peaksBySet.has(set)) peaksBySet.set(set, await loadPeakValues(supaDb, set));
  let g = await peakGaps(pool, { set, region, peaks: peaksBySet.get(set) });
  if (g.gaps > 0 && !refrozen.has(set)) {
    refrozen.add(set);
    console.log(`[${region}] ${g.gaps} Hoechstwerte fehlen oder sind zu niedrig — Set ${set} wird nachgerechnet`);
    const r = spawnSync(process.execPath, ['scripts/freeze-marketvalue-peaks.mjs', '--set', String(set), '--full', '--no-lol'], { stdio: 'inherit' });
    if (r.status === 0) {
      peaksBySet.set(set, await loadPeakValues(supaDb, set));
      g = await peakGaps(pool, { set, region, peaks: peaksBySet.get(set) });
    }
  }
  if (g.gaps === 0) { console.log(`[${region}] Hoechstwerte Set ${set} vollstaendig (${g.players} Spieler)`); return true; }
  const text = `${g.gaps} Hoechstwerte fehlen oder sind zu niedrig`;
  console.error(`[${region}] Set ${set} bleibt offen: ${text}`);
  await pool.query("update tft_set_region_state set note = $3, updated_at = now() where set_number = $1 and region = $2 and state in ('ended', 'closing')", [set, region, text]);
  return false;
}

async function runClose() {
  const hour = new Date().getUTCHours();
  if (hour >= 23 || hour < 5) { console.log('[abschluss] 23–05 UTC: Supabase und Box sind voll — naechster Lauf'); return 0; }
  const states = await loadSetStates(pool);
  const due = states
    .filter(s => ['ended', 'closing'].includes(s.state) && !s.hold && s.ended_at && Date.now() - new Date(s.ended_at).getTime() >= CLOSE_AFTER_MS)
    .sort((a, b) => Number(a.set_number) - Number(b.set_number) || new Date(a.ended_at) - new Date(b.ended_at))
    .slice(0, MAX);
  if (!due.length) { console.log('[abschluss] nichts faellig'); return 0; }
  if (DRY) { console.log(`[abschluss] faellig: ${due.map(d => `${d.region}/${d.set_number}`).join(', ')}`); return 0; }
  const supaDb = new pg.Client({ connectionString: supabasePgUrl(process.env), ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 20_000, keepAlive: true, query_timeout: 660_000 });
  supaDb.on('error', (e) => console.error(`Supabase-Verbindung verworfen: ${e.message}`));
  await supaDb.connect();
  let bad = 0;
  try {
    await applyStatementTimeout(supaDb, 600_000);
    for (const d of due) {
      try {
        if (!(await peaksComplete(supaDb, Number(d.set_number), d.region))) { bad++; continue; }
        await closeRegion(supaDb, Number(d.set_number), d.region);
      } catch (err) {
        bad++;
        console.error(`[${d.region}] FEHLER: ${String(err?.message || err).slice(0, 300)}`);
      }
    }
  } finally {
    await supaDb.end().catch(() => {});
  }
  return bad;
}

let failed = 0;
try {
  if (CLOSE) failed = await runClose();
  const states = CLOSE ? [] : await loadSetStates(pool);
  for (const region of CLOSE ? [] : REGIONS) {
    try {
      if (BUILD) await buildRegion(states, region);
      if (COPY) await copyRegion(region);
    } catch (err) {
      failed++;
      console.error(`[${region}] FEHLER: ${String(err?.message || err).slice(0, 300)}`);
    }
  }
} finally {
  await pool.end();
}
process.exit(failed ? 1 : 0);

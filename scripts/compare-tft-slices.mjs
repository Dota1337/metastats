#!/usr/bin/env node
/**
 * Vergleich fuer die Probephase der 3-Stunden-Stuecke (Teil 3). Nur lesend.
 *
 * Je Region des Sammeltags D, sobald der Nachtlauf D fertig geschrieben hat
 * (tft_daily_crawl_meta):
 *  1. Abdeckung: letztes Stueck (slice-payload.json.gz der Probephase bzw.
 *     slice-last.json) gegen die Tageszeilen in Supabase — Anteil der Spiele,
 *     groesste Abweichung des Ø-Platzes je Unit ab 200 Spielen. Misst, wie nah
 *     der Teilstand dem vollen Tag kommt (Tageszeit-Verzerrung).
 *  2. Genau: hat der Nachtlauf mit Ablage gesammelt (final-order.json), wird
 *     der Tag aus der Ablage in derselben Reihenfolge neu gerechnet und muss je
 *     Rang × Unit exakt die Supabase-Zeilen treffen (Spiele, Platz-Summe,
 *     Top 4, Siege). Jede Abweichung ist ein Fehler (Exit 2).
 *
 * Usage (Box): node scripts/compare-tft-slices.mjs [--day YYYY-MM-DD] [--regions euw1,kr] [--json]
 *   Standard-Tag: der zuletzt abgeschlossene Sammeltag.
 */

import { readdirSync } from 'node:fs';
import { aggregateMatch, compMinGames, finalize, emptyAggregate, SAVE_MIN_GAMES } from './lib/tft-build-aggregator.mjs';
import { openMatchStore, storeRoot, prevDay } from './lib/tft-match-store.mjs';
import { currentWindowDay } from './lib/tft-crawl-window.mjs';
import { loadProPuuids, proListLogLine } from './lib/tft-pro-puuids.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const DAY = arg('--day') || prevDay(currentWindowDay(new Date()));
const AS_JSON = args.includes('--json');
const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://bwawxwgxxfafbruebixa.supabase.co';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MIN_UNIT_GAMES_DELTA = 200;
const BUCKETS = ['bronze', 'silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'challenger', 'pro_pool'];

async function supaGet(path) {
  const r = await fetch(`${SUPA_URL}/rest/v1/${path}`, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`${path.split('?')[0]} HTTP ${r.status}`);
  return r.json();
}

async function unitRows(region, setNumber) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await supaGet(`tft_daily_unit_stats?select=bucket,character_id,games,sum_placement,top4,top1`
      + `&region=eq.${region}&day=eq.${DAY}&set_number=eq.${setNumber}&order=bucket,character_id&offset=${from}&limit=1000`);
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

// Ohne Pro-Liste waere jeder pro_pool-Vergleich eine falsche „Abweichung":
// laut scheitern (Exit 1) statt still leer (10.12.2026).
async function loadPros() {
  const res = await loadProPuuids({ supaUrl: SUPA_URL, supaKey: SUPA_KEY });
  console.log(proListLogLine(res));
  if (res.status !== 'db' && res.status !== 'file') throw new Error(`Pro-Liste nicht geladen (${res.status}: ${res.reason ?? ''})`);
  return res.puuids;
}

const key = (b, cid) => `${b}|${cid}`;

function payloadUnits(payload) {
  const m = new Map();
  for (const [cid, buckets] of Object.entries(payload?.byUnit || {})) {
    for (const b of BUCKETS) {
      const s = buckets?.[b];
      if (s?.games) m.set(key(b, cid), { games: s.games, sum_placement: s.sumPlacement, top4: s.top4, top1: s.top1 ?? 0 });
    }
  }
  return m;
}

function coverage(slice, finalRows) {
  const fin = new Map(finalRows.map((r) => [key(r.bucket, r.character_id), r]));
  const sum = (m, b) => { let n = 0; for (const [k, v] of m) if (k.startsWith(`${b}|`)) n += v.games; return n; };
  const byBucket = {};
  let sliceAll = 0;
  let finAll = 0;
  for (const b of BUCKETS) {
    const f = sum(fin, b);
    if (b !== 'pro_pool') { sliceAll += sum(slice, b); finAll += f; }
    if (f) byBucket[b] = Math.round((sum(slice, b) / f) * 1000) / 10;
  }
  // Gesamt ueber alle Raenge (ohne pro_pool, das ist eine Teilmenge): am
  // Set-Anfang sagen challenger/master allein wenig.
  if (finAll) byBucket.all = Math.round((sliceAll / finAll) * 1000) / 10;
  let worst = null;
  for (const [k, f] of fin) {
    const s = slice.get(k);
    if (!s || f.games < MIN_UNIT_GAMES_DELTA || s.games < MIN_UNIT_GAMES_DELTA) continue;
    const d = Math.abs(s.sum_placement / s.games - f.sum_placement / f.games);
    if (!worst || d > worst.delta) worst = { unit: k, delta: Math.round(d * 1000) / 1000, sliceGames: s.games, dayGames: f.games };
  }
  return { gamesSharePct: byBucket, worstAvgPlacement: worst };
}

async function exact(store, order, finalRows, proPuuids) {
  // final-order.json: tiers ist eine Liste parallel zu order (collect-tft-allranks.mjs).
  const tiers = order.tiers || [];
  const tierAt = (id, i) => (Array.isArray(tiers) ? tiers[i] : tiers[id]);
  let agg = null;
  let missing = 0;
  (order.order || []).forEach((id, i) => {
    const raw = store.get(id);
    if (!raw) { missing++; return; }
    agg ??= emptyAggregate();
    aggregateMatch(raw, agg, { tierBucket: tierAt(id, i), currentSet: Number(order.set), proPuuids, catalog: null });
  });
  if (!agg) return { ok: false, why: 'keine Spiele in der Ablage', missing };
  const mine = payloadUnits(finalize(agg, { ...SAVE_MIN_GAMES, minCompGames: compMinGames(false) }));
  const fin = new Map(finalRows.map((r) => [key(r.bucket, r.character_id), r]));
  const diffs = [];
  for (const k of new Set([...mine.keys(), ...fin.keys()])) {
    const a = mine.get(k);
    const b = fin.get(k);
    const same = a && b && a.games === b.games && a.sum_placement === b.sum_placement && a.top4 === b.top4 && a.top1 === b.top1;
    if (!same) diffs.push({ unit: k, store: a ?? null, supabase: b ? { games: b.games, sum_placement: b.sum_placement, top4: b.top4, top1: b.top1 } : null });
  }
  return { ok: diffs.length === 0 && missing === 0, rows: fin.size, missing, diffs: diffs.slice(0, 10), diffCount: diffs.length };
}

async function main() {
  if (!SUPA_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY fehlt');
  const root = storeRoot();
  let regions = arg('--regions')?.split(',').map((r) => r.trim()).filter(Boolean);
  if (!regions) {
    try { regions = readdirSync(`${root}/${DAY}`).filter((r) => /^[a-z0-9]{2,6}$/.test(r)).sort(); } catch { regions = []; }
  }
  if (regions.length === 0) { console.log(`Tag ${DAY}: keine Ablage unter ${root}`); return 0; }

  // Nachweis „Nachtlauf fertig" = irgendeine Rang-Zeile der Region. Bis
  // 10.12.2026 zaehlte nur die challenger-Zeile — die fehlt am Set-Anfang
  // (noch keine Challenger), am 08.12. galten so 12 von 16 Regionen als offen.
  const meta = await supaGet(`tft_daily_crawl_meta?select=region,set_number&day=eq.${DAY}`);
  const metaOf = new Map();
  for (const m of meta) if (!metaOf.has(m.region)) metaOf.set(m.region, m);
  const proPuuids = await loadPros();
  const out = [];
  let failed = 0;
  for (const region of regions) {
    const store = openMatchStore(root, DAY, region);
    const m = metaOf.get(region);
    if (!m) { out.push({ region, status: 'Nachtlauf fehlt noch' }); continue; }
    const rows = await unitRows(region, m.set_number);
    const res = { region, set: m.set_number, storedMatches: store.size() };
    const slicePayload = store.readGz('slice-payload.json.gz');
    const sliceLast = store.readJson('slice-last.json');
    if (slicePayload) res.coverage = { at: slicePayload.windowEnd, ...coverage(payloadUnits(slicePayload), rows) };
    if (sliceLast) res.lastSlice = { at: sliceLast.at, matches: sliceLast.matches, queried: sliceLast.queried, players: sliceLast.players, seconds: sliceLast.seconds, riotCalls: sliceLast.riotCalls };
    const order = store.readJson('final-order.json');
    if (order) {
      res.exact = await exact(store, order, rows, proPuuids);
      if (!res.exact.ok) failed++;
    }
    out.push(res);
  }
  if (AS_JSON) console.log(JSON.stringify({ day: DAY, regions: out }, null, 2));
  else {
    console.log(`=== Stueck-Vergleich ${DAY} ===`);
    for (const r of out) {
      if (r.status) { console.log(`${r.region}: ${r.status}`); continue; }
      const cov = r.coverage ? `Abdeckung gesamt ${r.coverage.gamesSharePct.all ?? '-'} %, challenger ${r.coverage.gamesSharePct.challenger ?? '-'} %, master ${r.coverage.gamesSharePct.master ?? '-'} %, `
        + `max ΔØ ${r.coverage.worstAvgPlacement?.delta ?? '-'} (${r.coverage.worstAvgPlacement?.unit ?? '-'})` : 'kein Stueck';
      const ex = r.exact ? (r.exact.ok ? `genau: GLEICH (${r.exact.rows} Zeilen)` : `genau: ${r.exact.diffCount} Abweichungen, ${r.exact.missing} fehlen ${JSON.stringify(r.exact.diffs[0] ?? r.exact.why)}`) : 'genau: keine final-order.json';
      console.log(`${r.region}: ${r.storedMatches} Spiele abgelegt | ${cov} | ${ex}`);
    }
  }
  return failed ? 2 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => { console.error(`FAIL: ${String(err?.message ?? err).split(SUPA_KEY || '\u0000').join('***')}`); process.exit(1); });

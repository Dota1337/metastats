// Spuren je Weltregion und Schalter der 3-Stunden-Stuecke (Teil 3).
//
// Riots Grenzen gelten je Weltregion (riot-limits.mjs: europe/americas/asia/sea
// getrennt gemessen). Der Tagessammler lief trotzdem Region fuer Region
// nacheinander — rund 10 Stunden (journalctl 01.12.2026: 599,7 min). Mit einer
// Spur je Weltregion laufen bis zu vier Regionen gleichzeitig, jede gegen ihren
// eigenen Riot-Zaehler; innerhalb einer Spur weiter nacheinander.

import { getRegionalRouting } from './regional-routing.mjs';
import { currentWindowDay } from './tft-crawl-window.mjs';

export const LANE_ORDER = ['europe', 'americas', 'asia', 'sea'];

/** Regionen → Spuren je Weltregion, Reihenfolge der Regionen bleibt erhalten. */
export function laneGroups(regions) {
  const byRoute = new Map();
  for (const r of regions) {
    let route;
    try { route = getRegionalRouting(r); } catch { route = 'other'; }
    if (!byRoute.has(route)) byRoute.set(route, []);
    byRoute.get(route).push(r);
  }
  const rank = (route) => { const i = LANE_ORDER.indexOf(route); return i < 0 ? LANE_ORDER.length : i; };
  return [...byRoute.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([route, list]) => ({ route, regions: list }));
}

/**
 * Jede Spur arbeitet ihre Regionen nacheinander ab, die Spuren laufen
 * gleichzeitig. `shouldStop` wird vor jeder Region gefragt.
 */
export async function runLanes(lanes, runRegion, { shouldStop = () => false } = {}) {
  await Promise.all(lanes.map(async (lane) => {
    for (const region of lane.regions) {
      if (shouldStop()) return;
      await runRegion(region, lane.route);
    }
  }));
}

/** DAILY_CRAWL_LANES=1 → Spuren im Nachtlauf (Standard aus). */
export function lanesOn(env = process.env) {
  return env.DAILY_CRAWL_LANES === '1';
}

/** TFT_CRAWL_CONCURRENCY → --concurrency fuer die Kinder des Nachtlaufs, null = Standard. */
export function crawlConcurrency(env = process.env) {
  const raw = env.TFT_CRAWL_CONCURRENCY;
  if (raw === undefined || raw === '') return null;
  const v = Number(raw);
  return Number.isInteger(v) && v >= 1 && v <= 16 ? v : null;
}

/**
 * Schalter der Stuecke: TFT_SLICES=off|shadow|on (Standard off), optional
 * TFT_SLICES_UNTIL=YYYY-MM-DD (letzter Sammeltag mit Stuecken).
 * @returns {{ mode: 'off'|'shadow'|'on', reason: string }}
 */
export function sliceSwitch(env = process.env, day = null) {
  const raw = String(env.TFT_SLICES ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'off' || raw === '0') return { mode: 'off', reason: 'switch-off' };
  if (raw !== 'shadow' && raw !== 'on') return { mode: 'off', reason: `invalid TFT_SLICES=${raw}` };
  const until = String(env.TFT_SLICES_UNTIL ?? '').trim();
  if (until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return { mode: 'off', reason: `invalid TFT_SLICES_UNTIL=${until}` };
    if (day && day > until) return { mode: 'off', reason: `after ${until}` };
  }
  return { mode: raw, reason: 'switch-on' };
}

/**
 * Kein Stueck mehr kurz vor dem Tageswechsel (05:00 UTC): endet der Sammeltag
 * innerhalb von `marginMs`, waere das Stueck fast leer und laege dem Nachtlauf
 * (05:45 UTC) im Weg.
 */
export function sliceTooLate(now = new Date(), marginMs = 45 * 60_000) {
  return currentWindowDay(new Date(now.getTime() + marginMs)) !== currentWindowDay(now);
}

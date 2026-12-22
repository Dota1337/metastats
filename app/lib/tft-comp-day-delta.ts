// Tages-Pfeile der Comp-Liste (User 22.12.2026): Ausgangswert ist immer der
// letzte volle Tag E, das Zeitfenster N (1–7) waehlt den Vergleichstag E−N —
// „Last day“ = Vortag, „Last 7 days“ = Tag vor 7 Tagen. Getrennt von der
// Δ-Spalte „vs Vorpatch“ (tft-patch-delta.ts).
//
// Reine Rechnung, von Route (/api/tft/comps/day-delta) und Browser genutzt.
//
// Kein Vergleich („—“), wenn die Tage nicht gleich gezaehlt sind:
//   • anderes Set, andere Zaehlart, klassische Tage, andere Regionen, Tag fehlt;
//   • Katalogwechsel dazwischen (jede Patch-Familie, 4. Tag), sofern die Comp
//     nicht erkennbar dieselbe blieb: Name in beiden Katalogen, Core-Units
//     aehnlich und Spielanteil am Grenztag ohne Sprung. Sonst zeigte z. B.
//     Arcanist · Ahri am 18.12.2026 (67.124 → 10.163 Spiele) einen falschen Pfeil.
import { deltaFromSums, PATCH_DELTA_MIN_GAMES, type PatchDelta } from './tft-patch-delta-core';

export const DAY_DELTA_MAX = 7;
// Geeicht am Wechsel 17. → 18.12.2026 (nur einer): an normalen Nachbartagen
// liegen 10 von 368 Comp-Paaren ueber 1,4x. Beim naechsten Patch nachmessen.
export const CATALOG_SHARE_JUMP_MAX = 1.4;
export const CATALOG_CORE_MIN = 0.4;
// „Deutlich“: groesser als der Zufall. Streuung je Spiel 2,27 Plaetze, dazu
// 0,05 Schwankung von Tag zu Tag, die mit mehr Spielen nicht kleiner wird
// (gemessen 22.12.2026 an 304 normalen Tagespaaren).
export const PLACE_SD = 2.27;
export const DAY_DRIFT = 0.05;

/** Tages-Angaben der Verlaufsdatei (trendDayInfo in comp-trend-files.mjs). */
export interface DayInfo { s: number | null; k: 'classic' | 'catalog' | 'catalog2' | 'mixed'; c: string; r: string }

/** [Spiele, Σ Platz] fuer E, E−1 … E−7; null = kein Vergleich mit diesem Tag. */
export type DaySums = ([number, number] | null)[];

export interface DayDeltaResponse {
  hasData: boolean;
  reason?: string;
  /** E, E−1 … E−7. */
  days?: string[];
  comps?: Record<string, DaySums>;
}

export type CatalogCores = ReadonlyMap<string, { core?: readonly string[] | null }>;

interface FileLike { days: string[]; comps: Record<string, number[]> }

/** Wie viele Tage zurueck vergleichbar sind; je Stelle 0..7, Stelle 0 = E selbst. */
export function comparableDays(info: readonly (DayInfo | null | undefined)[]): boolean[] {
  const e = info[0];
  const ok = !!e && e.s != null && (e.k === 'catalog' || e.k === 'catalog2');
  return info.map(d => ok && !!d && d.s === e.s && d.k === e.k && d.r === e.r);
}

/** Stellen n (1..7), an denen der Katalog zwischen E−n und E−n+1 wechselt. Fehlt
 *  dazwischen ein Tag, wird mit dem naechsten vorhandenen verglichen. */
export function catalogSwitches(info: readonly (DayInfo | null | undefined)[]): { older: number; newer: number }[] {
  const out: { older: number; newer: number }[] = [];
  let newer = 0;
  for (let n = 1; n < info.length; n++) {
    const d = info[n];
    if (!d) continue;
    if (d.c !== info[newer]?.c) out.push({ older: n, newer });
    newer = n;
  }
  return out;
}

/** Tagessummen je Comp fuer die Tage `days` (gleiche Reihenfolge). */
export function sumByComp(file: FileLike, days: readonly string[], keyOf: (clusterKey: string) => string | null): Map<string, [number, number][]> {
  const slot = new Map<number, number>();
  days.forEach((d, n) => { const i = file.days.indexOf(d); if (i >= 0) slot.set(i, n); });
  const out = new Map<string, [number, number][]>();
  for (const ck of Object.keys(file.comps)) {
    const a = file.comps[ck];
    let row: [number, number][] | null = null;
    for (let i = 0; i + 4 < a.length; i += 5) {
      const n = slot.get(a[i]);
      if (n === undefined) continue;
      if (!row) {
        const key = keyOf(ck);
        if (!key) break;
        row = out.get(key) ?? null;
        if (!row) out.set(key, (row = days.map((): [number, number] => [0, 0])));
      }
      row[n][0] += a[i + 1];
      row[n][1] += a[i + 2];
    }
  }
  return out;
}

function coreOverlap(a: readonly string[], b: readonly string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  let both = 0;
  for (const x of sa) if (sb.has(x)) both++;
  const all = sa.size + sb.size - both;
  return all > 0 ? both / all : 0;
}

/** Blieb die Comp ueber den Katalogwechsel dieselbe? `shares` = Tagessummen
 *  aller Regionen und Raenge (dort ist der Anteil am ruhigsten). */
export function sameCompAcross(
  key: string,
  sw: { older: number; newer: number },
  oldCat: CatalogCores | null | undefined,
  newCat: CatalogCores | null | undefined,
  shares: ReadonlyMap<string, [number, number][]>,
  totals: readonly number[],
): boolean {
  const o = oldCat?.get(key);
  const n = newCat?.get(key);
  if (!o || !n || coreOverlap(o.core ?? [], n.core ?? []) < CATALOG_CORE_MIN) return false;
  const row = shares.get(key);
  if (!row || !(totals[sw.older] > 0) || !(totals[sw.newer] > 0)) return false;
  const [gOld] = row[sw.older];
  const [gNew] = row[sw.newer];
  if (gOld < PATCH_DELTA_MIN_GAMES || gNew < PATCH_DELTA_MIN_GAMES) return false;
  const jump = (gNew / totals[sw.newer]) / (gOld / totals[sw.older]);
  return jump <= CATALOG_SHARE_JUMP_MAX && jump >= 1 / CATALOG_SHARE_JUMP_MAX;
}

export function dayTotals(sums: ReadonlyMap<string, [number, number][]>, n: number): number[] {
  const out = new Array<number>(n).fill(0);
  for (const row of sums.values()) row.forEach((v, i) => { out[i] += v[0]; });
  return out;
}

/** Inhalt der Antwort: je Comp die Tagessummen, nicht vergleichbare Tage null. */
export function buildDayDelta(p: {
  days: readonly string[];
  info: readonly (DayInfo | null | undefined)[];
  sums: ReadonlyMap<string, [number, number][]>;
  /** Je Katalogwechsel: blieb die Comp dieselbe? */
  switches: readonly { older: number; same: (key: string) => boolean }[];
}): Record<string, DaySums> {
  const ok = comparableDays(p.info);
  const out: Record<string, DaySums> = {};
  if (!ok[0]) return out;
  for (const [key, row] of p.sums) {
    if (row[0][0] < PATCH_DELTA_MIN_GAMES) continue; // heute zu wenig Spiele: kein Pfeil in keinem Fenster
    let blockedFrom = Infinity;
    for (const sw of p.switches) if (sw.older < blockedFrom && !sw.same(key)) blockedFrom = sw.older;
    out[key] = row.map((v, n) => (ok[n] && n < blockedFrom ? v : null));
  }
  return out;
}

export interface DayDelta extends PatchDelta {
  dayNow: string;
  dayPrev: string;
  /** Groesser als der Zufall — kraeftiger Pfeil, sonst blass. */
  strong: boolean;
}

/** Pfeil einer Comp fuer das Zeitfenster `n`; null = „—“ ohne Zahlen. */
export function dayDeltaOf(res: DayDeltaResponse | null | undefined, key: string, n: number): DayDelta | null {
  const row = res?.hasData && res.comps && Object.hasOwn(res.comps, key) ? res.comps[key] : null;
  const now = row?.[0];
  const prev = row?.[n];
  const dayNow = res?.days?.[0];
  const dayPrev = res?.days?.[n];
  if (!now || !prev || !dayNow || !dayPrev) return null;
  const d = deltaFromSums({ g: now[0], s: now[1] }, { g: prev[0], s: prev[1] }, false);
  if (!d) return null;
  const limit = 1.96 * Math.sqrt(PLACE_SD ** 2 * (1 / Math.max(1, now[0]) + 1 / Math.max(1, prev[0])) + DAY_DRIFT ** 2);
  return { ...d, dayNow, dayPrev, strong: d.deltaAvgPlace != null && Math.abs(d.deltaAvgPlace) >= limit };
}

/** Adresse der Abfrage: eine Antwort fuer alle sieben Zeitfenster. */
export function dayDeltaQuery(region: string, bucket: string, end: string): string {
  return `/api/tft/comps/day-delta?${new URLSearchParams({ region, bucket, end }).toString()}`;
}

/** Tages-Pfeile nur beim laufenden Patch — bei einem aelteren stuenden sonst
 *  heutige Werte neben alten Zahlen. */
export function dayArrowsOn(patch: string, patches: readonly { patch: string }[]): boolean {
  return patch === 'current' || patch === patches[0]?.patch;
}

/** Unterschied der ANGEZEIGTEN Werte („4.25 → 4.25“ ist 0, nicht 0.01); null = kein Vergleich. */
export function shownDayDelta(d: DayDelta | null | undefined): number | null {
  if (!d || d.deltaAvgPlace == null || d.avgPlaceNow == null || d.avgPlacePrev == null) return null;
  return (Math.round(Number(d.avgPlaceNow.toFixed(2)) * 100) - Math.round(Number(d.avgPlacePrev.toFixed(2)) * 100)) / 100;
}

/** „Trending“: groesste Verbesserung zuerst, ohne Vergleich ans Ende, Gleichstand nach Ø. */
export function sortByDayDelta<T>(items: readonly T[], deltaOf: (x: T) => DayDelta | null, avgOf: (x: T) => number | null | undefined): T[] {
  return items
    .map(x => ({ x, d: deltaOf(x)?.deltaAvgPlace ?? 99, a: avgOf(x) ?? 9 }))
    .sort((p, q) => p.d - q.d || p.a - q.a)
    .map(e => e.x);
}

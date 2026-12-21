// Leser der Comp-Verlaufsdateien (scripts/publish-comp-trends.mjs, Regeln in
// comp-trend-files.mjs) fuer /api/tft/comps/trend und /api/tft/comps/day-delta.
import { trendFileKey, trendFileValid } from './comp-trend-files.mjs';
import type { DayInfo } from './tft-comp-day-delta';

// Form siehe buildTrendFile; geprueft von trendFileValid.
export type TrendFile = {
  v: number; endDay: string; firstDay: string; days: string[];
  /** Seit 22.12.2026: Set, Zaehlart, Kataloge, Regionen je Tag (trendDayInfo). */
  dayInfo?: (DayInfo | null)[];
  comps: Record<string, number[]>;
};

const FILE_TIMEOUT_MS = 2500;
const FILE_TTL_MS = 10 * 60_000;
const MISS_TTL_MS = 60_000;
// 160 Gruppen x mehrere Endtage: Obergrenze je Instanz, aelteste zuerst raus.
const FILE_CACHE_MAX = 24;
const fileCache = new Map<string, { at: number; file: TrendFile | null }>();
const fileInflight = new Map<string, Promise<TrendFile | null>>();

function blobBase(): string | null {
  const m = process.env.SNAPSHOT_MANIFEST_URL;
  if (!m) return null;
  try { return new URL(m).origin; } catch { return null; }
}

async function fetchTrendFile(key: string, regions: string[], buckets: string[]): Promise<TrendFile | null> {
  const base = blobBase();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/${key}`, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return trendFileValid(body, regions, buckets) ? (body as TrendFile) : null;
  } catch {
    return null; // Datei nicht erreichbar: der Aufrufer entscheidet (live bzw. keine Pfeile)
  }
}

/** Datei je Endtag + Gruppe, je Instanz zwischengespeichert, gleichzeitige Abrufe
 *  gebuendelt. Notschalter COMP_TREND_BLOB=0 gilt fuer alle Leser. */
export async function loadTrendFile(endDay: string, region: string, bucket: string, regions: string[], buckets: string[]): Promise<TrendFile | null> {
  if (process.env.COMP_TREND_BLOB === '0') return null;
  const key = trendFileKey(endDay, region, bucket);
  const hit = fileCache.get(key);
  if (hit && Date.now() - hit.at < (hit.file ? FILE_TTL_MS : MISS_TTL_MS)) return hit.file;
  const running = fileInflight.get(key);
  if (running) return running;
  const p = fetchTrendFile(key, regions, buckets)
    .then((file) => {
      fileCache.delete(key);
      fileCache.set(key, { at: Date.now(), file });
      while (fileCache.size > FILE_CACHE_MAX) fileCache.delete(fileCache.keys().next().value as string);
      return file;
    })
    .finally(() => fileInflight.delete(key));
  fileInflight.set(key, p);
  return p;
}

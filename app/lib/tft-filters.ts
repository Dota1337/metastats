// Filter-Zustand der TFT-Statistik-Seiten (Comps/Units/Items/Traits/Meta-Pulse):
// Typen, Lesen/Schreiben der Adresse, localStorage-Schicht.
//
// Bewusst ohne 'use client': die Server-Seiten (app/tft/units/page.tsx …)
// rechnen den Start-Filter mit denselben Funktionen wie der Browser, sonst
// passt das Server-HTML nicht zum ersten Client-Rendern. Alle window-Zugriffe
// sind abgesichert. StatsFilterBar.tsx reicht alles weiter, die alten Importe
// bleiben gueltig.
import { tierBucketFromParam } from './tft-tier-bucket';
import { CURRENT_SET } from './current-set';

export interface Filters {
  patch: string;   // 'current' | 'previous' | exact patch (e.g. '17.2b')
  // Beim Aufruf einer Seite immer TFT_DEFAULT_BUCKET, ausser die Adresse nennt
  // einen Rang. Nie aus dem Speicher (User 02.12.2026).
  bucket: string;
  days: number;
  region: string;
  // Δ-Vergleich „vs Vorpatch": 0 = aus, 1 = an (ganzer gewaehlter Patch gegen
  // den ganzen Vorpatch, tft-patch-delta.ts). Bis 18.10.2026 eine Tage-
  // Verschiebung (1/2/3/7/14) — alte Links und gespeicherte Werte > 0 gelten
  // als „an". Kein Teil des Daten-Schluessels: die Listen bleiben dieselben.
  velocity: number;
  // Vergleichsziel bei velocity an (User 24.10.2026, tft-patch-delta.ts):
  // fehlt = „vs Vorpatch", 'base' = „vs Haupt-Patch" (Adresse vs=base).
  deltaVs?: 'base';
}

export interface PatchInfo {
  patch: string;
  set_number: number;
  first_day: string;
  last_day: string;
  total_matches: number;
}

// URL-state helpers — share filters via shareable URLs.

// Δ-Vergleich an/aus aus Adresse oder Speicher: jede positive Zahl ist „an"
// (auch die alten Tage-Werte), alles andere „aus".
export function deltaFlag(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? 1 : 0;
}

// Standardwerte, wenn die Adresse nichts sagt. Exportiert fuer das Vorab-Skript
// (app/lib/seo/stats-pending.ts), das ohne Import im Browser laeuft.
export const FILTER_DEFAULTS = { patch: 'current', days: 3, region: 'all' } as const;
export const DAYS_MIN = 1;
export const DAYS_MAX = 7;

// Die fuenf Filter-Werte in der Adresse. Steht keiner davon drin, gelten die
// gespeicherten Filter (loadInitialFilters).
export const URL_FILTER_KEYS = ['patch', 'bucket', 'days', 'region', 'velocity'] as const;

// Form eines konkreten Patch-Namens ("18.7", "18.5c"). Gemeinsam mit dem
// Vorab-Skript (stats-pending.ts).
export const PATCH_NAME_RE = /^(\d+)\.\d+[a-z]?$/i;

/** Gespeicherter Patch, der auf den Listen nie Zahlen zeigt: ein konkreter Patch
 *  eines frueheren Sets (die Listen lesen nur das laufende Set — gemessen
 *  02.12.2026: 18.7 auf Units/Items/Synergien/Comps ohne Zeilen) oder ein
 *  unbekannter Wert. Gilt nur fuer den Speicher; ein Patch in der Adresse
 *  (geteilter Link) bleibt, wie er ist. */
export function isStaleStoredPatch(patch: string, currentSet: number = CURRENT_SET): boolean {
  if (patch === 'current' || patch === 'previous') return false;
  const m = PATCH_NAME_RE.exec(patch);
  return !m || Number(m[1]) < currentSet;
}

export function hasUrlFilters(searchParams: URLSearchParams): boolean {
  return URL_FILTER_KEYS.some(k => searchParams.has(k));
}

export function filtersFromSearchParams(searchParams: URLSearchParams): Filters {
  const velocity = deltaFlag(searchParams.get('velocity'));
  // Adressen von vor dem 02.12.2026 tragen den damals automatisch bestimmten
  // Rang als bucket=X&bucketAuto=1: kein gewaehlter Rang, also der Standard —
  // gleiche Regel wie resolveFilters (tft-supabase-reader.ts).
  const urlBucket = searchParams.get('bucketAuto') === '1' ? null : searchParams.get('bucket');
  return {
    patch: searchParams.get('patch') || FILTER_DEFAULTS.patch,
    bucket: tierBucketFromParam(urlBucket),
    days: Math.max(DAYS_MIN, Math.min(DAYS_MAX, parseInt(searchParams.get('days') || String(FILTER_DEFAULTS.days), 10))),
    region: searchParams.get('region') || FILTER_DEFAULTS.region,
    velocity,
    ...(searchParams.get('vs') === 'base' ? { deltaVs: 'base' as const } : {}),
  };
}

export function filtersToQueryString(f: Filters): string {
  const sp = new URLSearchParams({
    patch: f.patch,
    bucket: f.bucket,
    days: String(f.days),
    region: f.region,
  });
  // Nur wenn an — die Adresse bleibt im Normalfall kurz.
  if (f.velocity > 0) sp.set('velocity', '1');
  // Ziel nur zusammen mit dem Vergleich — die Listen-Abfrage (velocity 0)
  // traegt es so nie.
  if (f.velocity > 0 && f.deltaVs === 'base') sp.set('vs', 'base');
  return sp.toString();
}

/** Abfrage der Listen-APIs: wie die Adresse, aber ohne den Δ-Vergleich — der
 *  hat eine eigene Abfrage (/api/tft/patch-diff?full=1), die Liste bleibt im
 *  Vorrat. Ohne Vergleich gleicht sie der Adresse Zeichen fuer Zeichen
 *  (Edge-Cache-Schluessel, scripts/warm-tft-stats-cache.mjs). */
export function filtersToApiQueryString(f: Filters): string {
  return filtersToQueryString({ ...f, velocity: 0 });
}

/** Welche Daten ein Filter zeigt. Ohne Δ-Vergleich: der laedt eigene Zahlen,
 *  die Liste bleibt dieselbe. Gleicher
 *  Schluessel = die gezeigten Daten passen, kein neuer Abruf. */
export function filtersDataKey(f: Filters): string {
  return [f.patch, f.bucket, f.days, f.region].join('|');
}

// localStorage-Schicht für Cross-Session-Persistenz. URL ist Single-Source-
// of-Truth pro Tab (Sharing, Browser-History). localStorage liefert nur
// den Default-Wert, wenn der User die Page OHNE Filter-Params besucht
// (neuer Tab, Bookmark ohne Params). Filter werden global geteilt zwischen
// allen Stats-Pages (Comps/Units/Items/Traits/Marktwert/Meta-Pulse) — EUW + 7
// Tage gelten überall einheitlich. Der Rang wird seit 02.12.2026 weder
// gespeichert noch aus dem Speicher gelesen: jeder Aufruf startet mit
// TFT_DEFAULT_BUCKET.
// Gleicher Schluessel im Vorab-Skript app/lib/seo/stats-pending.ts.
export const FILTERS_STORAGE_KEY = 'metastats:tft-filters';

export function loadInitialFilters(searchParams: URLSearchParams): Filters {
  const fromUrl = filtersFromSearchParams(searchParams);
  // Wenn KEINER der 5 Filter-Werte in URL gesetzt ist, versuche localStorage.
  if (hasUrlFilters(searchParams)) return fromUrl;
  if (typeof window === 'undefined') return fromUrl;
  try {
    const raw = window.localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return fromUrl;
    const stored = JSON.parse(raw) as Partial<Filters>;
    return {
      // Vor dem Set-Wechsel gespeichert (z. B. "18.6") → aktueller Patch,
      // sonst stuende auf jeder Seite „Noch keine Daten".
      patch: typeof stored.patch === 'string' && !isStaleStoredPatch(stored.patch) ? stored.patch : fromUrl.patch,
      bucket: fromUrl.bucket,
      days: Number.isFinite(Number(stored.days))
        ? Math.max(DAYS_MIN, Math.min(DAYS_MAX, Number(stored.days))) : fromUrl.days,
      region: typeof stored.region === 'string' ? stored.region : fromUrl.region,
      velocity: deltaFlag(stored.velocity),
      ...(stored.deltaVs === 'base' ? { deltaVs: 'base' as const } : {}),
    };
  } catch {
    return fromUrl;
  }
}

/** Listen mit Server-Startdaten, beim Mount (useTftStatsList, useTftCompsData):
 *  die Filter, die wirklich gelten — aus der Adresse, sonst die gespeicherten —
 *  gegen die der Server-Ansicht. Die Adresse zaehlt auch, weil Next beim
 *  Zurueck-Knopf die Props des ERSTEN Aufrufs wiederherstellt, die Adresse
 *  per replaceState aber andere Filter traegt.
 *  change 'data': andere Zahlen (laden), 'delta': gleiche Zahlen, aber der
 *  Δ-Vergleich steht anders (so uebernehmen), null: unveraendert. */
export function resolveMountFilters(
  initial: Filters,
  params: URLSearchParams,
  /** Comp-Seiten: nicht mehr waehlbaren Patch ersetzen (selectablePatch). */
  fixPatch?: (patch: string) => string,
): { filters: Filters; change: 'data' | 'delta' | null } {
  const wanted = hasUrlFilters(params) ? filtersFromSearchParams(params) : loadInitialFilters(params);
  const actual = fixPatch ? { ...wanted, patch: fixPatch(wanted.patch) } : wanted;
  if (filtersDataKey(actual) !== filtersDataKey(initial)) return { filters: actual, change: 'data' };
  if (actual.velocity !== initial.velocity || actual.deltaVs !== initial.deltaVs) return { filters: actual, change: 'delta' };
  return { filters: initial, change: null };
}

export function persistFilters(f: Filters): void {
  if (typeof window === 'undefined') return;
  try {
    const { patch, days, region, velocity, deltaVs } = f;
    window.localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify({ patch, days, region, velocity, deltaVs }));
  } catch {
    // Storage voll oder Privacy-Mode — Filter bleiben URL-only.
  }
}

/** Nur den Zeitraum in den gemeinsamen Speicher schreiben (Comp-Detailseite,
 *  beim Klick auf die Tage-Auswahl): die Listen nehmen ihn beim Zurueckkehren,
 *  die anderen gespeicherten Werte bleiben. Den Rang schreibt persistFilters nie. */
export function persistDays(days: number): void {
  if (typeof window === 'undefined') return;
  persistFilters({ ...loadInitialFilters(new URLSearchParams()), days });
}

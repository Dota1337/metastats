// Notreserve fuer die Stats-Routen: scheitert die Live-Abfrage (naechtliche
// Vollauslastung der Datenbank, 8-s-Abbruch), liefert die Route den letzten
// gespeicherten Stand derselben Filter statt einer leeren Seite.
//
// Regeln (Plan 2026-10-02):
// - nie fuer den Publisher — sonst schriebe er alte Zahlen als neuen Stand
//   in die Snapshots; der Aufrufer prueft das vor dem Aufruf
// - nur gleicher Patch, gleiche Region, gleicher Zeitraum, gleicher Rang
//   (lookupSnapshot prueft zusaetzlich Patch, Set und Patch-Filter)
// - kurz gecacht (DEGRADED_CACHE_CONTROL), damit nach Erholung sofort wieder
//   frische Zahlen kommen; erkennbar am Header FALLBACK_HEADER
// - Netz (24.10.2026): ohne Patch-Filter und ohne Stand unter dem Patch der
//   Anfrage den Stand unter dem Patch des Manifests — nach einem Patchwechsel,
//   wenn der Daten-Pin nicht greift (Manifest > 50 h alt). Eigener Tag.
import { lookupSnapshot, type LookupOptions } from './snapshot-lookup';
import { addDays, DETAIL_MIN_GAMES, NET_MAX_AGE_DAYS, type SnapshotEndpoint } from './snapshot-matrix';
import { familyPayloadFor, type DetailCatalog } from './comp-detail-snapshot';
import { familyKeyForMerge } from './tft-comp-family-merge';
import { catalogIdFassung } from './tft-comp-merge.mjs';

export const FALLBACK_HEADER = 'x-metastats-fallback';

/** Kopfwert der Comp-Detail-Antwort aus dem Netz (lookupDetailLastGood). */
export const DETAIL_NET_TAG = 'detail-last-good';
/** Hoechstens so viele Tage aelter als das Fenster der Anfrage (User 11.12.2026); eine Zahl mit dem Listen-Netz. */
export const DETAIL_NET_MAX_AGE_DAYS = NET_MAX_AGE_DAYS;
/** Kopfwert der Comp-/Item-Liste aus dem Vortags-Netz (Vorrat E−1/E−2, 12.12.2026). */
export const LIST_NET_TAG = 'list-last-good';

export type CompFallbackHold = 'short' | 'degraded';
type CompFallbackInfo = { hold: CompFallbackHold; inner: 'degraded' | 'short' | null };

/**
 * Gruende einer nicht kanonischen Comp-Antwort (Kopfzeile FALLBACK_HEADER) —
 * EINE Tabelle fuer die eigene Haltezeit der Route (route.ts fallbackJson) und
 * fuer Brett/Companion (innerCatalogFallback). Vorher standen beide getrennt
 * und drifteten: no-pairs hielt 10 s, galt innen aber als normal (architect
 * 12.12.2026). hold: 'short' = 5 min (STATS_CACHE_CONTROL_FRESH), 'degraded' =
 * 10 s. inner: was Brett und Companion daraus machen (null = normal halten).
 * no-outcome / no-emblems (12.12.2026): Ergebnis-Bloecke bzw. nur die Embleme
 * gescheitert (Zeitlimit unter DB-Last) — bisher 6 h ohne Block.
 */
export const COMP_FALLBACK_REASONS: Readonly<Record<string, CompFallbackInfo>> = {
  'catalog-failed': { hold: 'degraded', inner: 'degraded' },
  'merge-failed': { hold: 'degraded', inner: 'degraded' },
  'catalog-last-good': { hold: 'short', inner: 'short' },
  [DETAIL_NET_TAG]: { hold: 'short', inner: 'short' },
  'no-outcome': { hold: 'short', inner: 'short' },
  'no-emblems': { hold: 'short', inner: 'short' },
  'no-pairs': { hold: 'degraded', inner: null },
  // Liste aus dem Vortags-Netz: 5 min, auch bei gescheitertem Katalog
  // (perf-critic 12.12.: 10 s hiesse bis 360 Neuabrufe/h je Adresse, jeder
  // liest ~22 MB Text). Kein innerer Aufrufer liest Listen-Koepfe.
  [LIST_NET_TAG]: { hold: 'short', inner: null },
};

function compReasonInfo(r: string): CompFallbackInfo | null {
  return Object.prototype.hasOwnProperty.call(COMP_FALLBACK_REASONS, r) ? COMP_FALLBACK_REASONS[r] : null;
}

/**
 * Innere Comp-Detail-Antwort (Brett, Companion rufen /api/tft/comps im selben
 * Prozess) aus einem nicht kanonischen Stand (route.ts fallbackJson,
 * 10.12.2026): 'degraded' = Katalog oder Zuordnung gescheitert → selbst nur
 * kurz halten; 'short' = 5 min; null = normal.
 */
export function innerCatalogFallback(res: { headers: { get(name: string): string | null } }): 'degraded' | 'short' | null {
  const r = res.headers.get(FALLBACK_HEADER);
  return r ? compReasonInfo(r)?.inner ?? null : null;
}

/**
 * Mehrere Gruende zugleich (z. B. Paare UND Ergebnis gescheitert, beide von
 * derselben DB-Last; die Kopfzeile traegt nur einen Wert): eigene Haltezeit =
 * strengster Grund, Kopfwert = der fuer Brett/Companion wichtigste
 * (degraded > short > null), bei Gleichstand der erste. Ein Grund ausserhalb
 * der Tabelle gilt wie bisher als 10 s ohne Wirkung innen.
 */
export function pickCompFallback(reasons: readonly (string | null | undefined)[]): { header: string | null; hold: CompFallbackHold | null } {
  const given = reasons.filter((r): r is string => typeof r === 'string' && r.length > 0);
  if (given.length === 0) return { header: null, hold: null };
  const info = (r: string): CompFallbackInfo => compReasonInfo(r) ?? { hold: 'degraded', inner: null };
  const weight = (r: string) => (info(r).inner === 'degraded' ? 2 : info(r).inner === 'short' ? 1 : 0);
  let header = given[0];
  for (const r of given) if (weight(r) > weight(header)) header = r;
  return { header, hold: given.some(r => info(r).hold === 'degraded') ? 'degraded' : 'short' };
}

/**
 * Netz der Comp-Detailseite (Welle 1, 11.12.2026): scheitert die Live-Rechnung
 * (DB ueberlastet, 20-s-Abbruch → bisher 502, am 10.12. 160-mal), liefert die
 * Route den zuletzt gespeicherten Stand derselben Comp — gleicher Patch, gleiches
 * Set, gleiche Region/Tage/Rang (lookupSnapshot), Datenende hoechstens
 * DETAIL_NET_MAX_AGE_DAYS Tage vor dem der Anfrage. Ohne sichtbaren Hinweis
 * (User 11.12.). Nur die Route, nie der Publisher, nie OG-Bild oder Startdaten
 * (die bleiben bei lookupCompDetailSnapshot, streng).
 *
 * Zuordnung lockerer als im Vorrat: die Kennung des Katalogs haengt am Fenster
 * und an den Zusammenlegungen, beide aendern sich von Tag zu Tag. Es zaehlt die
 * Comp: mit Katalog dieselbe compKey, Katalog gescheitert → die Familie des
 * Slugs steht in den Familien des Stands, klassisch (Notschalter) nur Staende
 * ohne Katalog.
 */
export interface DetailNetOptions extends Omit<LookupOptions, 'family' | 'skip'> {
  slug: string;
  catalog: DetailCatalog | null;
  catalogFailed: boolean;
}

export function detailNetPayload(payload: unknown, opts: Pick<DetailNetOptions, 'slug' | 'catalog' | 'catalogFailed' | 'endDay'>): unknown | null {
  const p = payload as { hasData?: unknown; filters?: { endDay?: unknown } | null; comp?: Record<string, unknown> | null } | null;
  const comp = p?.comp;
  if (!p || p.hasData !== true || !comp || !opts.endDay) return null;
  const pe = p.filters?.endDay;
  if (typeof pe !== 'string' || pe < addDays(opts.endDay, -DETAIL_NET_MAX_AGE_DAYS) || pe > addDays(opts.endDay, 1)) return null;
  const catalogId = typeof comp.catalogId === 'string' && comp.catalogId ? comp.catalogId : null;
  if (opts.catalog) {
    // Gleicher Name, andere Katalog-Fassung (Umschalttag, Plan P3): andere Comp.
    if (!catalogId || comp.compKey !== opts.catalog.compKey
      || catalogIdFassung(catalogId) !== catalogIdFassung(opts.catalog.id)) return null;
    return familyPayloadFor(payload, opts.slug, { id: catalogId, compKey: opts.catalog.compKey });
  }
  if (opts.catalogFailed && catalogId) {
    const fams = comp.mergedFamilies;
    if (typeof comp.compKey !== 'string' || !Array.isArray(fams) || !fams.includes(familyKeyForMerge(opts.slug))) return null;
    return familyPayloadFor(payload, opts.slug, { id: catalogId, compKey: comp.compKey });
  }
  return catalogId ? null : familyPayloadFor(payload, opts.slug);
}

export async function lookupDetailLastGood(
  opts: DetailNetOptions,
  lookup: typeof lookupSnapshot = lookupSnapshot,
): Promise<{ payload: unknown; snapshotTag: string } | null> {
  if (opts.minGames !== DETAIL_MIN_GAMES || !opts.endDay) return null;
  const { slug, catalog, catalogFailed, ...rest } = opts;
  const families = [...new Set([familyKeyForMerge(slug), ...(catalog ? [catalog.compKey] : [])])];
  try {
    for (const family of families) {
      // Ohne Endtag: der Fenster-Waechter liesse nur E/E+1 durch.
      const hit = await lookup('comps-detail', { ...rest, endDay: null, family });
      const payload = hit ? detailNetPayload(hit.payload, { slug, catalog, catalogFailed, endDay: opts.endDay }) : null;
      if (hit && payload) return { payload, snapshotTag: hit.tag };
    }
  } catch { /* Netz ist Zugabe */ }
  return null;
}

export interface FallbackFilters {
  patch: string | null;
  regionLabel: string;
  requestedDays: number;
  bucketLabel: string;
  setNumber: number | null;
  patchFilter?: string | null;
  patchFilterNoop?: boolean;
}

export async function lookupFallbackSnapshot(
  endpoint: SnapshotEndpoint,
  listField: string,
  filters: FallbackFilters,
  lookup: typeof lookupSnapshot = lookupSnapshot,
): Promise<{ payload: Record<string, unknown>; tag: string } | null> {
  const usable = (hit: Awaited<ReturnType<typeof lookupSnapshot>>) => {
    const payload = hit?.payload as Record<string, unknown> | undefined;
    const list = payload?.[listField];
    return hit && payload?.hasData && Array.isArray(list) && list.length > 0 ? payload : null;
  };
  try {
    const opts: LookupOptions = {
      patch: filters.patch,
      region: filters.regionLabel,
      days: filters.requestedDays,
      bucket: filters.bucketLabel,
      minGames: 0,
      setNumber: filters.setNumber,
      patchFilter: filters.patchFilter,
      patchFilterNoop: filters.patchFilterNoop,
    };
    const hit = await lookup(endpoint, opts);
    const payload = usable(hit);
    if (hit && payload) return { payload, tag: `snapshot:${hit.tag}` };
    if (filters.patchFilter != null || filters.patch == null) return null;
    // patch: null → lookupSnapshot nimmt manifest.patches.current.
    const net = await lookup(endpoint, { ...opts, patch: null });
    const netPayload = usable(net);
    return net && netPayload ? { payload: netPayload, tag: `snapshot-manifest:${net.tag}` } : null;
  } catch {
    return null;
  }
}

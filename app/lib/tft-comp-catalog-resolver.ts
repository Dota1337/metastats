// Comp-Katalog fuer eine Abfrage der Seite (User 19./20.10.2026: Comp-Liste mit
// dem Durchschnitt ALLER Spieler einer Comp). Laedt die Kataloge der Patches im
// Fenster (Migration 0099) und ordnet jeder klassischen Familie
// `<trait>__<carry>` ihre Comp zu. EINE Stelle fuer alle Comp-Routen — Liste,
// Detail, Varianten, Duelle —, damit sie dieselbe Zuordnung sehen.
//
// Tageszeilen bleiben, wie der Sammler sie schrieb. Fuer Tage mit klassischer
// Einteilung ist die Zuordnung ein reines Nachschlagen (Mitglieder und fest
// zugeordnete Familien des Katalogs); Zeilen, deren Familie keine Comp hat,
// erscheinen nicht. Ab dem Sammler mit Katalog (Phase 2) tragen die Zeilen den
// Comp-Namen schon als Familie, das Nachschlagen liefert ihn unveraendert.
//
// Fenster ueber eine Patch-Grenze (?patch=current filtert nicht nach Patch,
// tft-supabase-reader.ts): alle Kataloge im Fenster, der neuere gewinnt —
// gleiche Comps tragen dank Namensuebernahme (carryNames) denselben Namen.
//
// Versionen (0101): der Tagestreiber schreibt Kataloge „gueltig ab Tag D“. Je
// Patch im Fenster gilt die neueste Version mit Tag ≤ Fensterende (genauer
// Patch, sonst Grund-Patch 18.5b → 18.5, sonst neuester Katalog des Sets) —
// get_tft_comp_catalog_window. Fensterende = filters.endDay, sonst das
// Besucher-Ende (resolveDataEnd), sonst heute.
//
// Notschalter COMP_CATALOG_READ=0 → kein Katalog, alles klassisch wie vorher.
// Ohne Katalog fuer das Fenster (Set ohne Kataloge, RPC-Fehler) ebenfalls
// klassisch; `catalogId` in den Antworten verraet, welcher Stand gilt.
import { callRpc, resolveDataEnd, type ResolvedFilters } from './tft-supabase-reader';
import { compTraitFamilyKey, parseFamilyKey } from './tft-cluster';
import { foldHeroComps, isHeroComp, mergedAliasMap, type CatalogComp, type Catalog } from './tft-comp-catalog.mjs';
import { compReadableEnabled, readableForKey, type CompNameTable } from './tft-comp-path';
import { applyMerges, mergeRowsForWindow, mergeTargets, noMerges } from './tft-comp-merge.mjs';

export interface CompCatalogView {
  /** Kennung des Stands (Kataloge im Fenster + Zuordnung), fuer Vorrat und Antworten. */
  id: string;
  /** Klassische Familie → Comp-Name (nach dem Zusammenlegen, Migration 0109). */
  lookup: Map<string, string>;
  /** Comp-Name → Katalog-Eintrag (neuester Katalog im Fenster gewinnt). */
  comps: Map<string, CatalogComp>;
  /** Zusammengelegte Comps: Grund-Comp → Teil-Comps, Grund-Comp zuerst. */
  parts: Map<string, string[]>;
  /** Familie einer zusammengelegten Comp → ihre Teil-Comp. */
  partOf: Map<string, string>;
  /** Zuordnung nicht lesbar: nur kurz merken. */
  mergeFailed?: boolean;
}

interface MergeRow {
  patch_family: string;
  from_key: string;
  to_key: string;
}

// Notschalter COMP_MERGE_READ=0 → Comps getrennt wie vor 0109.
export function compMergeReadEnabled(): boolean {
  return process.env.COMP_MERGE_READ !== '0';
}

interface CatalogRow {
  patch: string;
  catalog_id: number | string | null;
  catalog_patch: string | null;
  scope: string | null;
  scope_key: string | null;
  rules_version: number | null;
  hash: string | null;
  comps: CatalogComp[] | null;
}

const TTL_MS = 10 * 60_000;
const NEGATIVE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; view: Promise<CompCatalogView | null> }>();

export function compCatalogReadEnabled(): boolean {
  return process.env.COMP_CATALOG_READ !== '0';
}

export function compHeroReadEnabled(): boolean {
  return process.env.COMP_HERO_READ !== '0';
}

// 18.4 < 18.5 < 18.5b < 18.10 — aelteste zuerst, der neuere gewinnt.
export function comparePatchLabels(a: string, b: string): number {
  const pa = /^(\d+)\.(\d+)([a-z]?)$/.exec(a);
  const pb = /^(\d+)\.(\d+)([a-z]?)$/.exec(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  return Number(pa[1]) - Number(pb[1]) || Number(pa[2]) - Number(pb[2]) || (pa[3] < pb[3] ? -1 : pa[3] > pb[3] ? 1 : 0);
}

async function loadView(set: number, start: string, end: string, patches: string[] | null): Promise<CompCatalogView | null> {
  // Parallel: der Seitentitel wartet hoechstens 400 ms auf diese Sicht
  // (compKeyForDefaultView). Der eigene catch verhindert eine unbehandelte
  // Ablehnung, falls der Katalog vorher scheitert.
  const mergeRead: Promise<MergeRow[] | null> = compMergeReadEnabled()
    ? callRpc<MergeRow[]>('get_tft_comp_merges', { p_set: set }, 4000).catch(err => {
      console.error('[comp-catalog] Zuordnung nicht lesbar, Comps getrennt:', (err as Error)?.message ?? err);
      return null;
    })
    : Promise.resolve([]);
  const rows = await callRpc<CatalogRow[]>('get_tft_comp_catalog_window',
    { p_set: set, p_start: start, p_end: end, p_patches: patches }, 8000);
  if (!Array.isArray(rows) || rows.length === 0) return null;
  // Ohne Katalog steht ein Patch nur, wenn das Set gar keinen hat → klassisch.
  if (rows.some(r => r.catalog_id == null)) return null;
  const sorted = [...rows].sort((a, b) => comparePatchLabels(a.patch, b.patch));
  // 18.5 und 18.5b koennen dieselbe Version nutzen: einmal zusammenlegen.
  const seen = new Set<string>();
  const catalogs: Catalog[] = [];
  for (const r of sorted) {
    const id = String(r.catalog_id);
    if (seen.has(id)) continue;
    seen.add(id);
    catalogs.push({ version: r.rules_version ?? 0, comps: r.comps || [] });
  }
  const comps = new Map<string, CatalogComp>();
  for (const cat of catalogs) for (const c of cat.comps) comps.set(c.key, c);
  const baseId = sorted.map(r => `${r.patch}:${r.hash}`).join(',');
  // Helden-Comps (User 06.12.2026): eigene Comps, nie zusammengelegt.
  // Notschalter COMP_HERO_READ=0 legt sie in eine Comp ihres Traits zurueck.
  const baseLookup = compHeroReadEnabled() ? mergedAliasMap(catalogs) : foldHeroComps(mergedAliasMap(catalogs), comps);
  const heroKeys = new Set([...comps.values()].filter(isHeroComp).map(c => c.key));
  // Comps zusammenlegen (0109): hier, damit Liste, Detail, Duelle und Vorrat
  // dieselbe Zuordnung sehen. Fehler → Comps getrennt, die Seite bleibt stehen.
  const mergeRows = await mergeRead;
  const mergeFailed = mergeRows === null;
  const windowFamilies = [...new Set(sorted.map(r => r.patch.replace(/[a-z]$/, '')))];
  const merged = mergeRows
    ? applyMerges(baseLookup, mergeTargets(mergeRowsForWindow(mergeRows, windowFamilies)), heroKeys)
    : noMerges(baseLookup);
  for (const list of merged.parts.values()) for (const part of list.slice(1)) comps.delete(part);
  return {
    id: merged.stamp ? `${baseId}|${merged.stamp}` : baseId,
    lookup: merged.lookup,
    comps,
    parts: merged.parts,
    partOf: merged.partOf,
    ...(mergeFailed ? { mergeFailed } : {}),
  };
}

/**
 * Kataloge fuer Set + Fenster, 10 min je Instanz gemerkt (leere Sicht und
 * Fehler 60 s). `fresh`: Publisher-Anfragen laden neu, damit der Vorrat nie
 * einen Stand von vor dem Lauf einbaeckt.
 */
function compCatalogFor(set: number, start: string, end: string, patches: string[] | null, fresh: boolean): Promise<CompCatalogView | null> {
  const key = `${set}|${start}|${end}|${patches ? patches.join(',') : '*'}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (!fresh && hit && now - hit.at < TTL_MS) return hit.view;
  const view = loadView(set, start, end, patches).then(v => {
    // Leere Sicht nur kurz merken: die erste Version eines neuen Patches kommt
    // nach dem Lauf dazu.
    if (!v) cache.set(key, { at: now - TTL_MS + NEGATIVE_TTL_MS, view: Promise.resolve(null) });
    else if (v.mergeFailed) cache.set(key, { at: now - TTL_MS + NEGATIVE_TTL_MS, view: Promise.resolve(v) });
    return v;
  }, err => {
    console.error('[comp-catalog] Laden fehlgeschlagen, klassisch:', (err as Error)?.message ?? err);
    // Fehler kurz merken, damit nicht jede Anfrage erneut wartet.
    cache.set(key, { at: now - TTL_MS + NEGATIVE_TTL_MS, view: Promise.resolve(null) });
    return null;
  });
  cache.set(key, { at: now, view });
  if (cache.size > 64) {
    for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
  }
  return view;
}

function isoAddDays(day: string, n: number): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Katalog-Sicht fuer die gefilterte Abfrage (null = klassisch). */
export async function compCatalogForFilters(
  filters: Pick<ResolvedFilters, 'patchFilter' | 'setNumber' | 'startDay' | 'endDay' | 'days'>,
  opts: { fresh?: boolean } = {},
): Promise<CompCatalogView | null> {
  if (!compCatalogReadEnabled() || filters.setNumber == null) return null;
  try {
    const end = filters.endDay ?? (await resolveDataEnd(null)) ?? new Date().toISOString().slice(0, 10);
    const start = filters.startDay ?? isoAddDays(end, -(Math.max(1, filters.days) - 1));
    return await compCatalogFor(filters.setNumber, start, end, filters.patchFilter ? [filters.patchFilter] : null, opts.fresh === true);
  } catch (err) {
    console.error('[comp-catalog] Fenster nicht bestimmbar, klassisch:', (err as Error)?.message ?? err);
    return null;
  }
}

/**
 * Adress-Kennung der Comp einer Kennung in der Standardansicht (laufendes Set,
 * 3 Tage) fuer Seitentitel, canonical und Vorschaubild: ihr label (compLinkOf),
 * sonst der Name der Comp. undefined = kein Katalog oder nicht rechtzeitig
 * (dann wie bisher), null = Familie ohne Comp. Wartet hoechstens `timeoutMs`;
 * das Laden laeuft weiter und ist beim naechsten Aufruf gemerkt.
 */
export async function compLinkForDefaultView(key: string, set: number, timeoutMs = 400): Promise<string | null | undefined> {
  if (!compCatalogReadEnabled()) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(res => { timer = setTimeout(() => res(undefined), timeoutMs); });
  try {
    const view = await Promise.race([
      compCatalogForFilters({ patchFilter: null, setNumber: set, startDay: null, endDay: null, days: 3 }),
      timeout,
    ]);
    if (!view) return undefined;
    const comp = compKeyOf(view, key);
    return comp ? compLinkOf(view, comp) : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Katalog-Angabe fuer den Detail-Vorrat (comp-detail-snapshot.ts) bei Lesern
 * ausserhalb der Route (Startdaten der Seite, Vorschaubild): 'classic' = kein
 * Katalog, 'none' = Slug ohne Comp (die Route antwortet ohne Daten).
 */
export async function detailCatalogFor(
  filters: Pick<ResolvedFilters, 'patchFilter' | 'setNumber' | 'startDay' | 'endDay' | 'days'>,
  slug: string,
): Promise<{ id: string; compKey: string } | 'classic' | 'none'> {
  const view = await compCatalogForFilters(filters);
  if (!view) return 'classic';
  const compKey = compKeyOf(view, slug);
  return compKey ? { id: view.id, compKey } : 'none';
}

/** Comp einer Cluster- oder Familien-Kennung; null = ohne Comp (ausblenden). */
export function compKeyOf(view: CompCatalogView, key: string): string | null {
  const fam = parseFamilyKey(key) ? key : compTraitFamilyKey(key);
  return view.lookup.get(fam) ?? null;
}

/**
 * Adress-Kennung einer Comp (Plan 03.12.2026 Punkt 2): ihr label (meistgespielte
 * eigene Familie, Migration 0131), wenn es im Fenster auf genau diese Comp
 * zurueckfuehrt — sonst landete die Adresse auf einer anderen Comp. Ohne label
 * (Kataloge vor dem 04.12.2026) oder bei Abweichung: der Name der Comp.
 * Auch der Name, wenn nur er eine lesbare Adresse hat: am 03.12. haette
 * true-damage-yone sonst /tft/comps/DA_TrueDamage19__DA_Akali_TrueDamage19
 * bekommen (zwei Units heissen „Akali“, kein eindeutiger lesbarer Name).
 */
export function compLinkOf(view: CompCatalogView, compKey: string, table?: CompNameTable): string {
  const label = view.comps.get(compKey)?.label;
  if (!label || label === compKey || view.lookup.get(label) !== compKey) return compKey;
  if (compReadableEnabled() && !readableForKey(label, table) && readableForKey(compKey, table)) return compKey;
  return label;
}

/** Teil-Comp einer Kennung in einer zusammengelegten Comp; null = nicht zusammengelegt. */
export function compPartOf(view: CompCatalogView, key: string): string | null {
  const fam = parseFamilyKey(key) ? key : compTraitFamilyKey(key);
  return view.partOf.get(fam) ?? null;
}

/** Alle klassischen Familien, die zu einer der Comps gehoeren. */
export function membersOfComps(view: CompCatalogView, compKeys: Iterable<string>): string[] {
  const want = new Set(compKeys);
  const out: string[] = [];
  for (const [fam, comp] of view.lookup) if (want.has(comp)) out.push(fam);
  return out.sort();
}

/** Traits, unter denen die Zeilen der Comps liegen (fuer p_cluster_traits). */
export function traitsOfFamilies(families: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const f of families) {
    const p = parseFamilyKey(f);
    if (p) out.add(p.trait);
  }
  return [...out].sort();
}

/** Comps mit demselben Trait im Namen (Kandidaten fuer den Zwei-Carry-Merge). */
export function compsWithTrait(view: CompCatalogView, trait: string): string[] {
  const out: string[] = [];
  for (const k of view.comps.keys()) if (parseFamilyKey(k)?.trait === trait) out.push(k);
  return out.sort();
}

/**
 * Comp-Zeilen der Listen-API mit `compKey` versehen (null = ohne Comp) und mit
 * `compLink`, der Adress-Kennung der Comp (compLinkOf). Ohne Katalog
 * (Notschalter, Set ohne Kataloge) werden vorhandene Felder entfernt — die
 * Seite gruppiert dann klassisch.
 */
export function applyCompCatalog<T extends { clusterKey?: string | null; slug?: string | null; compKey?: string | null; compLink?: string | null }>(
  comps: T[],
  view: CompCatalogView | null,
): T[] {
  // Felder eines anderen Stands (Vorrat) fallen weg.
  const clean = (c: T): T => {
    if (!('compKey' in c) && !('compLink' in c) && !('compPart' in c) && !('compParts' in c)) return c;
    const rest: Partial<T> & { compPart?: unknown; compParts?: unknown } = { ...c };
    delete rest.compKey;
    delete rest.compLink;
    delete rest.compPart;
    delete rest.compParts;
    return rest as T;
  };
  if (!view) return comps.map(clean);
  return comps.map(c => {
    const key = c.slug || c.clusterKey || '';
    const compKey = compKeyOf(view, key);
    const parts = compKey ? view.parts.get(compKey) : undefined;
    return {
      ...clean(c),
      compKey,
      ...(compKey ? { compLink: compLinkOf(view, compKey) } : {}),
      // Zusammengelegt: aus welcher Teil-Comp die Zeile stammt und alle Teile
      // (Hauptbrett und Vorpatch-Vergleich der Liste, tft-comp-families).
      ...(parts ? { compPart: compPartOf(view, key), compParts: parts } : {}),
    };
  });
}

/**
 * Gespeicherte Listen-Antwort mit dem Katalog ihres eigenen Fensters
 * (payload.filters) — fuer Leser, die den Vorrat ohne die Route lesen
 * (Sitemap, Familien-Liste des Publishers, Startdaten der Seite).
 */
export async function listPayloadWithCatalog<P extends { comps?: unknown; catalogId?: string | null; filters?: unknown }>(
  payload: P,
): Promise<P> {
  const f = (payload.filters ?? {}) as {
    patchFilter?: string | null; set?: number | null; startDay?: string | null; endDay?: string | null; days?: number;
  };
  const view = await compCatalogForFilters({
    patchFilter: f.patchFilter ?? null,
    setNumber: typeof f.set === 'number' ? f.set : null,
    startDay: f.startDay ?? null,
    endDay: f.endDay ?? null,
    days: typeof f.days === 'number' ? f.days : 3,
  });
  return listPayloadForCatalog(payload, view);
}

/** Listen-Antwort (auch aus dem Vorrat) auf die gueltige Katalog-Sicht bringen. */
export function listPayloadForCatalog<P extends { comps?: unknown; catalogId?: string | null }>(
  payload: P,
  view: CompCatalogView | null,
): P {
  const want = view?.id ?? null;
  if (!Array.isArray(payload.comps) || ((payload.catalogId ?? null) === want && 'catalogId' in payload)) return payload;
  // Kleine Zeilen (minorRows) hat der Server nach dem Katalog SEINES Stands
  // einer Comp zugeordnet — mit anderem Katalog lieber ohne sie (Summen wie
  // vor 0103) als in einer womoeglich fremden Comp.
  const comps = applyCompCatalog(payload.comps as Array<{ clusterKey?: string | null; minorRows?: unknown }>, view)
    .map(c => {
      if (!('minorRows' in c)) return c;
      const rest = { ...c };
      delete rest.minorRows;
      return rest;
    });
  return { ...payload, catalogId: want, comps };
}

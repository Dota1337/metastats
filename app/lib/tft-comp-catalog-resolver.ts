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
import { callRpc, manifestFresh, resolveDataEnd, type ResolvedFilters } from './tft-supabase-reader';
import { loadManifestWindow, type ManifestWindow } from './snapshot-lookup';
import { compTraitFamilyKey, parseFamilyKey } from './tft-cluster';
import { foldHeroComps, isHeroComp, mergedAliasMap, type CatalogComp, type Catalog } from './tft-comp-catalog.mjs';
import { compReadableEnabled, readableForKey, type CompNameTable } from './tft-comp-path';
import { applyMerges, catalogBasePart, catalogIdOf, catalogIdOnBase, mergeRowsForWindow, mergeTargets, noMerges } from './tft-comp-merge.mjs';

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
  /** Gesetzt, wenn statt eines gescheiterten Abrufs die letzte gute Sicht
   *  geliefert wird (Alter in ms). Inhalt = Stand von vor hoechstens 60 min. */
  lastGoodAgeMs?: number;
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

// Zuordnung aus dem Manifest (Welle 1, 11.12.2026). build-comp-merges schreibt
// neue Zusammenlegungen zu Beginn jedes Herausgeber-Laufs in die DB; las die
// Seite sie dort, passte ab dann kein gespeicherter Detail-Stand mehr zur
// Kennung (|m14 → |m20 am 10.12.), jede Detailseite rechnete live — bis das
// neue Manifest kam (am 10.12. nie). Aus dem Manifest wechseln Liste, Detail
// und Zuordnung gemeinsam. Nie fuer den Herausgeber (fresh: er rechnet mit der
// DB, also dem Stand, den er ins Manifest schreibt). Manifest > 50 h alt oder
// ohne Feld → DB wie bisher.
// Notschalter COMP_MERGE_MANIFEST=0 → Zuordnung wieder je Sicht aus der DB.
export function compMergeManifestEnabled(): boolean {
  return process.env.COMP_MERGE_MANIFEST !== '0';
}

/** Zuordnung des Manifests fuer `set`, oder null (dann die DB). */
export function manifestMergeRows(
  m: Pick<ManifestWindow, 'builtAt' | 'compMerges'> | null,
  set: number,
  isFresh: (m: Pick<ManifestWindow, 'builtAt'>) => boolean = manifestFresh,
): { rows: MergeRow[]; hash: string } | null {
  const cm = m?.compMerges;
  if (!m || !cm || cm.set !== set || typeof cm.hash !== 'string' || !cm.hash || !Array.isArray(cm.rows)) return null;
  if (!isFresh(m)) return null;
  const ok = cm.rows.every(r => r && typeof r.patch_family === 'string' && typeof r.from_key === 'string' && typeof r.to_key === 'string');
  return ok ? { rows: cm.rows, hash: cm.hash } : null;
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
// Letzte gute Sicht je Fenster (10.12.2026): scheitert Katalog oder Zuordnung
// an einer langsamen Datenbank, liefert die Instanz bis zu 60 min lang die
// zuletzt geladene Sicht desselben Fensters statt „klassisch" bzw. „getrennt".
// Gemessen am 09.12.: 253 Katalog- und ~100 Zuordnungs-Ausfaelle; jeder
// verwarf den Vorrat der Detailseite und rechnete 20 s live (meist 502).
// Der Katalog aendert sich nur im Herausgeber-Lauf, die Zuordnung kommt nur
// dazu (reference_tft_comp_merge) — eine Stunde alte Sicht ist derselbe Stand
// oder der direkt davor. Nie fuer den Herausgeber (fresh): sein Vorrat soll
// keinen alten Stand einbacken. Eine erfolgreiche LEERE Antwort (Set ohne
// Katalog) ist kein Fehler und bleibt null.
export const LAST_GOOD_MS = 60 * 60_000;

// Notschalter COMP_CATALOG_LAST_GOOD=0: Fehler wieder wie vor dem 10.12.2026
// (Katalog → klassisch, Zuordnung → Comps getrennt, je 60 s gemerkt).
export function compCatalogLastGoodEnabled(): boolean {
  return process.env.COMP_CATALOG_LAST_GOOD !== '0';
}

/**
 * Zuletzt gelesene Zuordnung je Set (10.12.2026). Zeilen kommen nur dazu
 * (build-comp-merges.mjs: on conflict do nothing) — eine aeltere Liste kann
 * hoechstens eine Zusammenlegung zu wenig haben, nie eine falsche.
 */
export function mergeRowsMemory(opts: { now?: () => number } = {}) {
  const clock = opts.now ?? Date.now;
  const bySet = new Map<number, { at: number; rows: MergeRow[] }>();
  return {
    remember(set: number, rows: MergeRow[]): void {
      bySet.set(set, { at: clock(), rows });
    },
    recall(set: number): { rows: MergeRow[]; ageMs: number } | null {
      if (!compCatalogLastGoodEnabled()) return null;
      const m = bySet.get(set);
      if (!m) return null;
      const ageMs = clock() - m.at;
      return ageMs <= LAST_GOOD_MS ? { rows: m.rows, ageMs } : null;
    },
  };
}

const mergeMemory = mergeRowsMemory();

type CatalogLoad = () => Promise<CompCatalogView | null>;

/**
 * Sicht + ob sie aus einem Fehler stammt. `failed`: Katalog nicht lesbar und
 * keine letzte gute Sicht → view null, obwohl es einen Katalog gaebe. Davon
 * getrennt: view null ohne failed = Set ohne Katalog oder Notschalter (gewollt
 * klassisch). Eine Antwort aus failed oder mergeFailed ist nicht der kanonische
 * Stand und darf am Rand nur kurz liegen (Route: degradiert).
 */
export interface CatalogState { view: CompCatalogView | null; failed: boolean }

const OK_EMPTY: CatalogState = { view: null, failed: false };

/**
 * Zwischenspeicher der Katalog-Sichten je Fenster-Schluessel, eine Instanz je
 * Prozess. Eingeschleust: Uhr und Meldung (Test ohne Datenbank).
 */
export function catalogViewCache(opts: { now?: () => number; warn?: (msg: string) => void } = {}) {
  const clock = opts.now ?? Date.now;
  const warn = opts.warn ?? ((msg: string) => console.error(msg));
  const cache = new Map<string, { at: number; state: Promise<CatalogState> }>();
  const lastGood = new Map<string, { at: number; view: CompCatalogView }>();
  // Fehler und Zuordnungsfehler nur 60 s merken: danach versucht die naechste
  // Anfrage es neu.
  const short = (at: number, s: CatalogState) => ({ at: at - TTL_MS + NEGATIVE_TTL_MS, state: Promise.resolve(s) });
  const fallback = (key: string, at: number, why: string): CompCatalogView | null => {
    if (!compCatalogLastGoodEnabled()) return null;
    const lg = lastGood.get(key);
    if (!lg || at - lg.at > LAST_GOOD_MS) return null;
    const age = at - lg.at;
    warn(`[comp-catalog] letzte gute Sicht (${Math.round(age / 60_000)} min alt) statt ${why}`);
    return { ...lg.view, lastGoodAgeMs: age };
  };
  return function get(key: string, load: CatalogLoad, fresh: boolean): Promise<CatalogState> {
    const now = clock();
    const hit = cache.get(key);
    if (!fresh && hit && now - hit.at < TTL_MS) return hit.state;
    const state = load().then((v): CatalogState => {
      // Leere Sicht nur kurz merken: die erste Version eines neuen Patches kommt
      // nach dem Lauf dazu.
      if (!v) {
        cache.set(key, short(now, OK_EMPTY));
        return OK_EMPTY;
      }
      if (v.mergeFailed) {
        // Der Herausgeber (fresh) sieht nie eine alte Sicht.
        const lg = fresh ? null : fallback(key, now, 'getrennter Comps');
        const s = { view: lg ?? v, failed: false };
        cache.set(key, short(now, s));
        return s;
      }
      if (v.lastGoodAgeMs != null) {
        // Mit gemerkter Zuordnung gebaut: nur kurz, nie als letzte gute Sicht
        // (sonst verjuengte sie sich bei jedem Abruf).
        const s = { view: v, failed: false };
        cache.set(key, short(now, s));
        return s;
      }
      lastGood.set(key, { at: now, view: v });
      return { view: v, failed: false };
    }, (err): CatalogState => {
      warn(`[comp-catalog] Laden fehlgeschlagen, klassisch: ${(err as Error)?.message ?? err}`);
      // Fehler kurz merken, damit nicht jede Anfrage erneut wartet.
      const lg = fresh ? null : fallback(key, now, 'klassischer Comps');
      const s = { view: lg, failed: !lg };
      cache.set(key, short(now, s));
      return s;
    });
    cache.set(key, { at: now, state });
    if (cache.size > 64) {
      for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
    }
    if (lastGood.size > 64) {
      for (const [k, v] of lastGood) if (now - v.at > LAST_GOOD_MS) lastGood.delete(k);
    }
    return state;
  };
}

const catalogViews = catalogViewCache();

export function compCatalogReadEnabled(): boolean {
  return process.env.COMP_CATALOG_READ !== '0';
}

export function compHeroReadEnabled(): boolean {
  return process.env.COMP_HERO_READ !== '0';
}

/**
 * Notschalter COMP_CATALOG_READ_FASSUNG=1: die Seite liest nur Katalog-Fassung 1.
 * Ohne Schalter waehlt get_tft_comp_catalog_window die Fassung aus den Daten
 * (Katalog des neuesten gezaehlten Tags im Fenster, Migration 0134). Erst nach
 * 0134 setzen — die Funktion davor kennt p_rules_version nicht.
 */
export function compCatalogReadFassung(): 1 | null {
  return process.env.COMP_CATALOG_READ_FASSUNG === '1' ? 1 : null;
}

/** Fassung einer Katalog-Sicht: die hoechste ihrer Zeilen (fehlt = 1). Nur bei 1 gilt 0109. */
export function catalogRowsFassung(rows: ReadonlyArray<{ rules_version?: number | null }>): number {
  return rows.reduce((m, r) => Math.max(m, Number(r.rules_version ?? 1) || 1), 1);
}

// 18.4 < 18.5 < 18.5b < 18.10 — aelteste zuerst, der neuere gewinnt.
export function comparePatchLabels(a: string, b: string): number {
  const pa = /^(\d+)\.(\d+)([a-z]?)$/.exec(a);
  const pb = /^(\d+)\.(\d+)([a-z]?)$/.exec(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  return Number(pa[1]) - Number(pb[1]) || Number(pa[2]) - Number(pb[2]) || (pa[3] < pb[3] ? -1 : pa[3] > pb[3] ? 1 : 0);
}

async function loadView(
  set: number, start: string, end: string, patches: string[] | null, fresh: boolean,
  manifestRows: MergeRow[] | null = null,
): Promise<CompCatalogView | null> {
  // Parallel: der Seitentitel wartet hoechstens 400 ms auf diese Sicht
  // (compKeyForDefaultView). Der eigene catch verhindert eine unbehandelte
  // Ablehnung, falls der Katalog vorher scheitert.
  // Scheitert die Zuordnung, die zuletzt gelesene desselben Sets (≤ 60 min,
  // mergeMemory) — sie haengt nicht am Fenster und uebersteht den Tageswechsel.
  // Zuordnung aus dem Manifest (manifestMergeRows): kein DB-Abruf.
  const mergeRead: Promise<{ rows: MergeRow[]; ageMs: number | null } | null> = !compMergeReadEnabled()
    ? Promise.resolve({ rows: [], ageMs: null })
    : manifestRows
    ? Promise.resolve({ rows: manifestRows, ageMs: null })
    : callRpc<MergeRow[]>('get_tft_comp_merges', { p_set: set }, 4000).then(rows => {
      if (Array.isArray(rows)) mergeMemory.remember(set, rows);
      return { rows, ageMs: null };
    }, err => {
      const kept = fresh ? null : mergeMemory.recall(set);
      if (kept) {
        console.error(`[comp-catalog] Zuordnung nicht lesbar, letzte gelesene (${Math.round(kept.ageMs / 60_000)} min alt):`, (err as Error)?.message ?? err);
        return kept;
      }
      console.error('[comp-catalog] Zuordnung nicht lesbar, Comps getrennt:', (err as Error)?.message ?? err);
      return null;
    });
  const forced = compCatalogReadFassung();
  const args = { p_set: set, p_start: start, p_end: end, p_patches: patches };
  const rows = await (forced
    ? callRpc<CatalogRow[]>('get_tft_comp_catalog_window', { ...args, p_rules_version: forced }, 8000).catch((err: unknown) => {
      // Vor 0134 und nach seinem Rueckweg kennt die Funktion p_rules_version
      // nicht (PGRST202) — sie liest dort ohnehin nur Fassung 1.
      if (!/HTTP 404|PGRST202/.test(String((err as Error)?.message ?? err))) throw err;
      return callRpc<CatalogRow[]>('get_tft_comp_catalog_window', args, 8000);
    })
    : callRpc<CatalogRow[]>('get_tft_comp_catalog_window', args, 8000));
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
  // hash ist hier nie null (catalog_id gesetzt); `${null}` = 'null' wie bisher.
  const baseId = sorted.map(r => catalogBasePart(r.patch, String(r.hash), r.rules_version)).join(',');
  // Helden-Comps (User 06.12.2026): eigene Comps, nie zusammengelegt.
  // Notschalter COMP_HERO_READ=0 legt sie in eine Comp ihres Traits zurueck.
  const baseLookup = compHeroReadEnabled() ? mergedAliasMap(catalogs) : foldHeroComps(mergedAliasMap(catalogs), comps);
  const heroKeys = new Set([...comps.values()].filter(isHeroComp).map(c => c.key));
  // Comps zusammenlegen (0109): hier, damit Liste, Detail, Duelle und Vorrat
  // dieselbe Zuordnung sehen. Fehler → Comps getrennt, die Seite bleibt stehen.
  // Katalog-Fassung 2 legt schon beim Bau zusammen (eine Comp je typischem
  // Brett): die Zuordnung 0109 gilt nur fuer Fassung 1 (Plan P3, architect).
  const fassung1 = catalogRowsFassung(sorted) === 1;
  const mergeRead_ = fassung1 ? await mergeRead : { rows: [] as MergeRow[], ageMs: null };
  const mergeRows = mergeRead_?.rows ?? null;
  const mergeFailed = mergeRead_ === null;
  const windowFamilies = [...new Set(sorted.map(r => r.patch.replace(/[a-z]$/, '')))];
  const merged = mergeRows
    ? applyMerges(baseLookup, mergeTargets(mergeRowsForWindow(mergeRows, windowFamilies)), heroKeys)
    : noMerges(baseLookup);
  for (const list of merged.parts.values()) for (const part of list.slice(1)) comps.delete(part);
  return {
    id: catalogIdOf(baseId, merged.stamp),
    lookup: merged.lookup,
    comps,
    parts: merged.parts,
    partOf: merged.partOf,
    ...(mergeFailed ? { mergeFailed } : {}),
    ...(mergeRead_?.ageMs != null ? { lastGoodAgeMs: mergeRead_.ageMs } : {}),
  };
}

/**
 * Kataloge fuer Set + Fenster, 10 min je Instanz gemerkt (leere Sicht und
 * Fehler 60 s). `fresh`: Publisher-Anfragen laden neu, damit der Vorrat nie
 * einen Stand von vor dem Lauf einbaeckt.
 */
async function compCatalogFor(set: number, start: string, end: string, patches: string[] | null, fresh: boolean): Promise<CatalogState> {
  // Zuordnung des Manifests (5 min je Instanz gemerkt, resolveFilters hat es
  // meist schon geladen). Ihr hash geht in den Schluessel — nie die Bauzeit,
  // sonst verfiele jede Sicht bei jedem Zwischenstand (perf-critic 11.12.).
  const fromManifest = !fresh && compMergeReadEnabled() && compMergeManifestEnabled()
    ? manifestMergeRows(await loadManifestWindow().catch(() => null), set)
    : null;
  const key = `${set}|${start}|${end}|${patches ? patches.join(',') : '*'}|${fromManifest ? `m:${fromManifest.hash}` : 'db'}|f:${compCatalogReadFassung() ?? '-'}`;
  return catalogViews(key, () => loadView(set, start, end, patches, fresh, fromManifest?.rows ?? null), fresh);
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
  return (await compCatalogStateForFilters(filters, opts)).view;
}

/**
 * Wie compCatalogForFilters, zusaetzlich `failed` (Katalog gescheitert, keine
 * letzte gute Sicht). Notschalter und Set ohne Nummer sind kein Fehler.
 */
export async function compCatalogStateForFilters(
  filters: Pick<ResolvedFilters, 'patchFilter' | 'setNumber' | 'startDay' | 'endDay' | 'days'>,
  opts: { fresh?: boolean } = {},
): Promise<CatalogState> {
  if (!compCatalogReadEnabled() || filters.setNumber == null) return OK_EMPTY;
  try {
    const end = filters.endDay ?? (await resolveDataEnd(null)) ?? new Date().toISOString().slice(0, 10);
    const start = filters.startDay ?? isoAddDays(end, -(Math.max(1, filters.days) - 1));
    return await compCatalogFor(filters.setNumber, start, end, filters.patchFilter ? [filters.patchFilter] : null, opts.fresh === true);
  } catch (err) {
    console.error('[comp-catalog] Fenster nicht bestimmbar, klassisch:', (err as Error)?.message ?? err);
    return { view: null, failed: true };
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
): Promise<{ id: string; compKey: string; members?: string[] } | 'classic' | 'none'> {
  const view = await compCatalogForFilters(filters);
  if (!view) return 'classic';
  const compKey = compKeyOf(view, slug);
  return compKey ? detailCatalogOf(view, compKey) : 'none';
}

/**
 * Katalog-Angabe fuer den Vorrats-Leser (comp-detail-snapshot.ts). Bei
 * gescheiterter Zuordnung zusaetzlich die Familien der Comp, damit ein Stand
 * mit Zuordnung fuer unbeteiligte Comps weiter passt. Route, Startdaten und
 * Vorschaubild nutzen diese eine Funktion.
 */
export function detailCatalogOf(
  view: CompCatalogView, compKey: string,
): { id: string; compKey: string; members: string[]; mergeFailed?: true } {
  // members immer (Welle 1, 11.12.2026): ein Vorrat mit anderer Zuordnung gilt
  // fuer Comps, die an keiner neuen Zusammenlegung beteiligt sind
  // (comp-detail-snapshot.ts sameStandWithoutMerges).
  return view.mergeFailed
    ? { id: view.id, compKey, members: membersOfComps(view, [compKey]), mergeFailed: true }
    : { id: view.id, compKey, members: membersOfComps(view, [compKey]) };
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

/**
 * Wie listPayloadForCatalog, mit dem Zustand der Sicht. Ist nur die Zuordnung
 * gescheitert und stammt der Vorrat aus demselben Grund-Stand (Kennung
 * `<Sicht>|m…`), ist er der kanonische Stand und bleibt unveraendert — sonst
 * wuerden zusammengelegte Comps wieder getrennt. Gleiche Regel wie
 * comp-detail-snapshot.ts (sameStandWithoutMerges). `canonical`: der Vorrat
 * passt zur Sicht oder ist ihr Stand mit Zuordnung.
 */
export function listPayloadForState<P extends { comps?: unknown; catalogId?: string | null }>(
  payload: P,
  state: CatalogState,
): { payload: P; canonical: boolean } {
  const view = state.view;
  const id = payload.catalogId ?? null;
  if (view && id === view.id && 'catalogId' in payload) return { payload, canonical: true };
  if (view?.mergeFailed && catalogIdOnBase(id, view.id)) return { payload, canonical: true };
  return { payload: listPayloadForCatalog(payload, view), canonical: false };
}

/** Grund einer nicht kanonischen Antwort (Kopfzeile x-metastats-fallback). */
export type CatalogFallbackReason = 'catalog-failed' | 'merge-failed' | 'catalog-last-good';

/**
 * Warum eine Antwort nicht der kanonische Stand ist (null = ist es). Die Route
 * haelt catalog-failed/merge-failed 10 s am Rand, catalog-last-good 5 min
 * (gebaut aus der letzten guten Sicht oder gemerkten Zuordnung). `canonical`:
 * die Antwort ist ein passender Vorrat — dann zaehlt der Zustand nicht.
 * Notschalter und Set ohne Katalog sind kein Grund (gewollt klassisch).
 */
export function catalogFallbackReason(state: CatalogState, canonical = false): CatalogFallbackReason | null {
  if (canonical) return null;
  if (state.failed) return 'catalog-failed';
  if (state.view?.mergeFailed) return 'merge-failed';
  if (state.view?.lastGoodAgeMs != null) return 'catalog-last-good';
  return null;
}

import 'server-only';
// Startdaten fuer die Statistik-Listen (SEO-Plan Schritt 3): die Server-Seite
// liefert die Standardansicht gleich mit Namen und Zahlen aus, statt sie erst
// im Browser nachzuladen — sonst sieht ein Suchmaschinen-Bot eine leere Liste.
//
// Harte Regeln (Pruefrunde 11.10., plan-current.md):
//   - NUR der vorgerechnete Zwischenstand (lookupSnapshot), nie der Live-Weg der
//     API: der umginge deren Edge-Cache, jeder Bot-Aufruf ginge an die DB.
//     Filter bestimmt resolveFilters — dieselbe Funktion wie in den Routen,
//     damit Rang, Patch, Region und Set denselben Snapshot treffen. Ihre zwei
//     DB-Abfragen (Rang, Patchliste) sind je Prozess 6 h zwischengespeichert
//     und stellt jede Stats-API ohnehin.
//   - Notschalter SEO_START_DATA=0: keine Startdaten, die Listen laden wie vor
//     Schritt 3 im Browser.
//   - Hoechstens 1,5 s fuer alles. Danach, bei Fehlern, leerem oder nicht
//     vorgerechnetem Stand: keine Startdaten — die Seite laedt wie bisher im
//     Browser. Nie leere oder erfundene Zahlen.
//   - Startdaten = genau die Antwort, die der Browser von der API bekaeme
//     (gleiche Filter, gleiche Sortierung), sonst springt die Liste nach dem
//     ersten Abruf. Ausnahme Comps (Liste und Uebersicht, gleicher Eintrag):
//     nur die Zeilen der gezeigten Familien, ohne Mitspiel-Anteil (`partial`,
//     compsStart unten). Die Uebersicht bekommt dazu den Vorpatch-Vergleich
//     ihrer Familien (compDeltaStart).
import { lookupSnapshot } from '../snapshot-lookup';
import type { SnapshotEndpoint } from '../snapshot-matrix';
import { resolveFilters, getAvailablePatches, ALL_REGIONS } from '../tft-supabase-reader';
import { snapshotFilterOpts, withDisplayPatch } from '../stats-patch-display';
import { compTraitFamilyKey } from '../tft-cluster';
import { patchDeltaPair, patchDeltaQuery, type PatchDeltaRow, type PatchDeltaStart } from '../tft-patch-delta';
import { compactDeltaRows, loadPatchDeltaBlobs } from '../patch-delta-server';
import { filtersFromSearchParams, filtersToApiQueryString, filtersDataKey, type Filters, type PatchInfo } from '../tft-filters';
import { sortUnitsRareLast } from '../tft-list-sort';
import { parseClusterKey } from '../tft-cluster';
import { dataEndOf, shownFamilyRows, type CompApiRow } from '../tft-comp-families';
import { componentCheckFromItems } from '../tft-comp-roles';
import { startCompRow } from '../tft-comps-start-pack';
import { listPayloadWithCatalog } from '../tft-comp-catalog-resolver';
import { tftAssetsForLang, type TftAssetsBundle } from '../tft-cdragon';
import { heroAugmentIdsFor } from '../tft-hero-augments';
import { getServerLang } from '../server-lang';
import { tftAssets } from '../og/data';
import { withTimeout } from '../og/frame';

const BUDGET_MS = 1500;
const CACHE_TTL_MS = 5 * 60 * 1000;   // wie das Manifest in snapshot-lookup.ts
const CACHE_MAX = 8;

export interface StatsPayload<Row> {
  hasData: boolean;
  filters?: Record<string, unknown>;
  patches: PatchInfo[];
  /** Nur Comps: wirksame Mindestspiele der Antwort (Feld minGames der API). */
  minGames?: number | null;
  rows: Row[];
}

export interface StatsInitial<Row> {
  payload: StatsPayload<Row>;
  // Nur die Eintraege, die die gezeigten Zeilen brauchen, jeweils vollstaendig —
  // das volle Bundle (2,1 MB) laedt der Browser danach wie bisher.
  assets: TftAssetsBundle;
  /** Nur ein Teil der API-Zeilen (Comps: die der gezeigten Familien). Wer mehr
   *  braucht (Suche, Erweitert), laedt die volle Liste nach — nur
   *  useTftCompsData kennt das. */
  partial?: boolean;
  /** Stand des vorgerechneten Zwischenstands (Manifest builtAt). Die
   *  Comps-Liste haengt ihn beim Nachladen an (?sv=), damit keine aeltere
   *  Edge-Kopie der API die Zahlen zurueckspringen laesst. */
  version?: string;
}

export interface StatsStart<Row> {
  /** Start-Filter: Adresse + vom Server bestimmter Standard-Rang. */
  filters: Filters;
  data: StatsInitial<Row> | null;
}

export function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') sp.set(k, v);
    else if (Array.isArray(v) && v.length) sp.set(k, v[0]);
  }
  return sp;
}

const cache = new Map<string, { ts: number; value: StatsInitial<unknown> }>();

function cacheGet<Row>(key: string): StatsInitial<Row> | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) { cache.delete(key); return null; }
  return hit.value as StatsInitial<Row>;
}

function cacheSet(key: string, value: StatsInitial<unknown>): void {
  cache.delete(key);
  cache.set(key, { ts: Date.now(), value });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

// `withAbility: false` laesst den Faehigkeitstext weg (~330 B je Champion), wenn
// die Seite keine Champion-Tooltips zeigt (tftChampionTooltip). Items stehen in
// der Reihenfolge des Bundles: die Item-Detailseite nimmt die ersten 12 Treffer
// einer Suche ueber alle Items („gleiche Bauteile“).
export function subsetBundle(
  bundle: TftAssetsBundle,
  pick: {
    champions?: Iterable<string>;
    items?: Iterable<string>;
    // Traits mit diesem Anzeigenamen, ALLE Varianten: die Traits-Liste fasst
    // nach Anzeigenamen zusammen und sucht ihr Symbol unter allen Varianten.
    traitNames?: Iterable<string>;
    // Traits nach Kennung (Comps: Familien-Trait aus dem Cluster-Schluessel).
    traitIds?: Iterable<string>;
    /** Nur Name und Symbol der Synergien mit diesem englischen Namen (Filterlisten). */
    traitLabels?: Iterable<string>;
    withAbility?: boolean;
    /** active.items mitgeben (auf die enthaltenen Items gekuerzt). */
    activeItems?: boolean;
  },
): TftAssetsBundle {
  const champions: TftAssetsBundle['champions'] = {};
  const traits: TftAssetsBundle['traits'] = {};
  const items: TftAssetsBundle['items'] = {};
  for (const id of pick.champions ?? []) {
    const c = bundle.champions?.[id];
    if (!c) continue;
    if (pick.withAbility === false) {
      const rest = { ...c };
      delete rest.ability;
      champions[id] = rest;
    } else {
      champions[id] = c;
    }
    for (const t of c.traits || []) if (bundle.traits?.[t]) traits[t] = bundle.traits[t];
  }
  const itemIds = new Set(pick.items ?? []);
  if (itemIds.size) {
    for (const [id, it] of Object.entries(bundle.items || {})) if (itemIds.has(id)) items[id] = it;
  }
  for (const id of pick.traitIds ?? []) if (bundle.traits?.[id]) traits[id] = bundle.traits[id];
  const names = new Set(pick.traitNames ?? []);
  if (names.size) {
    for (const [id, tr] of Object.entries(bundle.traits || {})) if (names.has(tr.name)) traits[id] = tr;
  }
  const labels = new Set(pick.traitLabels ?? []);
  if (labels.size) {
    for (const [id, tr] of Object.entries(bundle.traits || {})) {
      if (labels.has(tr.name) && !traits[id]) traits[id] = { name: tr.name, names: tr.names, icon: tr.icon };
    }
  }
  // Helden-Augment der enthaltenen Units: das Abzeichen auf der Kachel
  // (UnitHeroBadge) steht sonst erst mit dem vollen Bundle da.
  const augments: TftAssetsBundle['augments'] = {};
  for (const id of heroAugmentIdsFor(bundle, Object.keys(champions))) augments[id] = bundle.augments[id];
  return {
    set: bundle.set, setName: bundle.setName, mutator: bundle.mutator, fetchedAt: bundle.fetchedAt,
    iconBase: bundle.iconBase, companionsIconBase: bundle.companionsIconBase,
    champions, traits, items, augments,
    ...(pick.activeItems && bundle.active ? { active: { items: (bundle.active.items || []).filter(id => !!items[id]) } } : {}),
  };
}

/**
 * Startdaten stehen im HTML, das volle Bundle laedt der Browser danach sowieso:
 * Namen und Synergie-Texte nur in der Sprache dieser Anfrage. Muss NACH den
 * Zwischenspeichern laufen, deren Schluessel keine Sprache kennen.
 */
export async function assetsForVisitor(bundle: TftAssetsBundle): Promise<TftAssetsBundle> {
  return tftAssetsForLang(bundle, await getServerLang());
}

interface EndpointSpec<Row> {
  endpoint: SnapshotEndpoint;
  /** Feld der API-Antwort mit den Zeilen (units / items / traits). */
  field: string;
  /** Wie die API die Zeilen nach dem Snapshot-Treffer behandelt (Comps: nur
   *  die Zeilen der gezeigten Familien). */
  prepare?: (rows: Row[], bundle: TftAssetsBundle) => Row[] | null;
  assets: (bundle: TftAssetsBundle, rows: Row[]) => TftAssetsBundle;
  /** Gespeicherten Stand so umformen wie die Route (Comps: Comp-Katalog). */
  adapt?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Ansicht, die die Startdaten nicht abbilden — der Browser laedt wie bisher. */
  skip?: boolean;
  partial?: boolean;
}

async function loadStart<Row>(spec: EndpointSpec<Row>, sp: URLSearchParams): Promise<StatsStart<Row>> {
  const deadline = Date.now() + BUDGET_MS;
  const left = () => Math.max(0, deadline - Date.now());

  // Filter wie der Browser (filtersFromSearchParams) und daraus dieselbe Anfrage,
  // die er stellte: aufgeloester Patch und Set. Antwortet das nicht rechtzeitig,
  // kennen wir sie nicht sicher → keine Startdaten, der Browser fragt selbst.
  const filters = filtersFromSearchParams(sp);
  const resolved = process.env.SEO_START_DATA === '0' ? null
    : await withTimeout(resolveFilters(new URLSearchParams(filtersToApiQueryString(filters))), left());
  if (!resolved) return { filters, data: null };

  // Ein ausdruecklich gewaehlter Patch: keine Startdaten (bei units live,
  // siehe units/route.ts). Der Δ-Vergleich zaehlt nicht — er hat eine eigene
  // Abfrage, die Liste ist dieselbe.
  if (resolved.patchFilter != null || spec.skip) return { filters, data: null };

  // Mit aufgeloestem Patch und Set: nach einem Patchwechsel neuer Schluessel.
  // Daten-Patch und angezeigter Patch: in der Uebergangszeit weichen sie ab.
  const key = `${spec.endpoint}|${resolved.patch}|${resolved.displayPatch}|${resolved.setNumber}|${filtersDataKey(filters)}`;
  const cached = cacheGet<Row>(key);
  if (cached) return { filters, data: { ...cached, assets: await assetsForVisitor(cached.assets) } };

  const bundle = tftAssets();
  if (!bundle) return { filters, data: null };

  // Genau der Aufruf der Routen (units/items/traits route.ts, Snapshot-Pfad).
  const hit = await withTimeout(lookupSnapshot(spec.endpoint, { ...snapshotFilterOpts(resolved), minGames: 0 }), left());
  const stored = hit?.payload as Record<string, unknown> | undefined;
  const adapted = stored && spec.adapt ? await withTimeout(spec.adapt(stored), left()) : stored;
  const payload = adapted as (Record<string, unknown> & { hasData?: boolean; patches?: PatchInfo[]; minGames?: unknown }) | null | undefined;
  const raw = payload?.[spec.field];
  // Gleicher Schutz wie die Route: nie einen leeren Stand ausliefern.
  if (!payload?.hasData || !Array.isArray(raw) || raw.length === 0) return { filters, data: null };

  const rows = spec.prepare ? spec.prepare([...raw] as Row[], bundle) : ([...raw] as Row[]);
  if (!rows || rows.length === 0) return { filters, data: null };
  // Wie die Routen (withDisplayPatch): Patchliste der DB, in der Uebergangszeit
  // der angezeigte Patch in filters.patch.
  const shown = withDisplayPatch(
    { filters: payload.filters, patches: Array.isArray(payload.patches) ? payload.patches : [] },
    resolved, await getAvailablePatches(),
  );
  const value: StatsInitial<Row> = {
    payload: {
      hasData: true,
      filters: shown.filters as Record<string, unknown> | undefined,
      patches: shown.patches,
      ...(typeof payload.minGames === 'number' ? { minGames: payload.minGames } : {}),
      rows,
    },
    assets: spec.assets(bundle, rows),
    ...(spec.partial ? { partial: true } : {}),
    ...(hit?.builtAt ? { version: hit.builtAt } : {}),
  };
  cacheSet(key, value as StatsInitial<unknown>);
  return { filters, data: { ...value, assets: await assetsForVisitor(value.assets) } };
}

// ---------- Units ----------

export interface UnitListRow {
  characterId: string;
  games: number;
  avgPlacement: number | null;
  pickRate: number | null;
  topItems?: { item: string; games: number }[];
  // Seit 0097; aeltere gespeicherte Staende haben sie nicht.
  artifacts?: { item: string }[];
  emblems?: { item: string }[];
}

export function unitsStart<Row extends UnitListRow>(sp: URLSearchParams): Promise<StatsStart<Row>> {
  return loadStart<Row>({
    endpoint: 'units',
    field: 'units',
    // /api/tft/units sortiert gespeicherte Staende nach (route.ts, Snapshot-Pfad).
    prepare: rows => { sortUnitsRareLast(rows); return rows; },
    assets: (bundle, rows) => subsetBundle(bundle, {
      champions: rows.map(r => r.characterId),
      items: rows.flatMap(r => [...(r.topItems || []), ...(r.artifacts || []), ...(r.emblems || [])].map(i => i.item)),
      // Synergie-Filter der Liste: champion.traits sind englische Namen, keine Kennungen.
      traitLabels: rows.flatMap(r => bundle.champions?.[r.characterId]?.traits ?? []),
      withAbility: false,
    }),
  }, sp);
}

// ---------- Items ----------

export interface ItemListRow {
  apiName: string;
  topUsers?: string[];
  holders?: [string, ...unknown[]][];
  holdersCommon?: [string, ...unknown[]][];
}

export function itemsStart<Row extends ItemListRow>(sp: URLSearchParams): Promise<StatsStart<Row>> {
  return loadStart<Row>({
    endpoint: 'items',
    field: 'items',
    // /api/tft/items liefert gespeicherte Staende unveraendert aus.
    assets: (bundle, rows) => subsetBundle(bundle, {
      items: rows.map(r => r.apiName),
      // Alle Traeger der Zeile: das Fenster bei ?item= zeigt sie im ersten HTML.
      champions: rows.flatMap(r => [...(r.topUsers || []), ...(r.holders || []).map(h => h[0]), ...(r.holdersCommon || []).map(h => h[0])]),
      withAbility: false,
    }),
  }, sp);
}

// ---------- Traits ----------

export interface TraitListRow {
  name: string;
}

export function traitsStart<Row extends TraitListRow>(sp: URLSearchParams): Promise<StatsStart<Row>> {
  return loadStart<Row>({
    endpoint: 'traits',
    field: 'traits',
    // /api/tft/traits liefert gespeicherte Staende unveraendert aus.
    assets: (bundle, rows) => subsetBundle(bundle, {
      traitNames: rows.map(r => bundle.traits?.[r.name]?.name).filter((n): n is string => !!n),
    }),
  }, sp);
}

// ---------- Comps ----------

export function compsStart<Row extends CompApiRow>(sp: URLSearchParams): Promise<StatsStart<Row>> {
  return loadStart<Row>({
    endpoint: 'comps',
    field: 'comps',
    // Erweitert-Filter und Trend-Sortierung rechnen auf der VOLLEN Liste —
    // aus den Zeilen der Standard-Familien kaeme ein anderes Ergebnis. Ein
    // Vergleich aus der Adresse (compareA) laedt sie sofort: Startdaten waeren
    // doppelt uebertragen.
    // Kaertchen der Suche (?units=, ?traits=) suchen ebenfalls ueber alle Comps.
    skip: sp.has('adv') || sp.get('sort') === 'velocity' || sp.has('compareA') || sp.has('units') || sp.has('traits'),
    partial: true,
    // Wie die Route: jede Zeile bekommt ihre Comp (compKey), auch in Staenden
    // von vor dem Katalog.
    adapt: payload => listPayloadWithCatalog(payload),
    // /api/tft/comps liefert den Stand unveraendert; davon nur die Zeilen der
    // 40 gezeigten Familien (gemessen 14.10.2026: 111 von 293, gleiche Anzeige
    // in 48 Filter-Kombinationen x 5 Sortierungen). shownFamilyRows prueft das
    // bei jedem Aufruf nach; weicht es ab, keine Startdaten.
    // Geprueft wird auf den schlanken Zeilen — genau denen, die der Browser
    // bekommt (startCompRow; gepackt wird erst an der Seite, packCompsStart).
    prepare: (rows, bundle) => {
      const isComponent = componentCheckFromItems(bundle.items);
      const shown = shownFamilyRows(rows, bundle, row => startCompRow(row, isComponent));
      if (!shown) {
        console.warn('[seo] Comps-Startdaten: Teilmenge zeigt andere Familien als die volle Liste — ohne Startdaten');
        return null;
      }
      return shown;
    },
    assets: (bundle, rows) => {
      const champions = new Set<string>();
      const items = new Set<string>();
      const traitIds = new Set<string>();
      for (const r of rows) {
        const p = parseClusterKey(r.slug || r.clusterKey);
        if (p) {
          traitIds.add(p.trait);
          champions.add(p.carry);
          if (p.secondary) champions.add(p.secondary);
        }
        for (const u of r.typicalUnits || []) {
          champions.add(u.characterId);
          for (const it of u.topItems || []) items.add(it.apiName);
        }
        for (const a of r.typicalAugments || []) items.add(a.apiName);
      }
      return subsetBundle(bundle, { champions, items, traitIds });
    },
  }, sp);
}

// ---------- Comp-Uebersicht: Vorpatch-Vergleich ----------

const DELTA_BUDGET_MS = 800;
const deltaCache = new Map<string, { at: number; value: PatchDeltaStart | null }>();

/**
 * Pfeile der Uebersicht im ersten HTML (User 18.10.2026: „immer vs Vorpatch",
 * ohne Nachspringen): dieselbe Antwort, die der Browser von
 * /api/tft/patch-diff?full=1 bekaeme (gleiche Adresse `url`, gleiches Paar aus
 * derselben Patch-Liste), aber nur die Zeilen der gezeigten Familien — der
 * Browser legt sie deshalb nicht in seinen gemeinsamen Speicher
 * (usePatchDelta). Nur alle Regionen (Dateien der Box, keine DB-Abfrage); in
 * hoechstens DELTA_BUDGET_MS, sonst laedt der Browser wie bisher.
 */
export async function compDeltaStart(
  filters: Filters,
  start: StatsInitial<CompApiRow> | null,
): Promise<PatchDeltaStart | null> {
  if (!start || filters.region !== 'all' || process.env.SEO_START_DATA === '0') return null;
  // Wie der Browser der Uebersicht (useTftCompsData, prevOnly): immer gegen
  // den Vorpatch, ab dem ersten vollen Tag der Antwort.
  const pair = patchDeltaPair(start.payload.patches, filters.patch, {
    dataEnd: dataEndOf(start.payload.filters), prevOnly: true,
  });
  if (!pair) return null;
  const url = patchDeltaQuery('comp', filters.bucket, filters.region, pair);
  const families = new Set(start.payload.rows.map(r => compTraitFamilyKey(r.slug || r.clusterKey)));
  const key = `${url}|${[...families].sort().join(',')}`;
  const hit = deltaCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const value = await withTimeout((async (): Promise<PatchDeltaStart | null> => {
    const all = await getAvailablePatches(180);
    const current = all.find(p => p.patch === pair.patch);
    const previous = all.find(p => p.patch === pair.prev);
    if (!current || !previous || !all[0]) return null;
    const blobs = await loadPatchDeltaBlobs({
      entity: 'comp', regions: ALL_REGIONS, bucketLabel: filters.bucket,
      current, previous, newestPatch: all[0].patch, patches: all,
    });
    if (!blobs) return null;
    // Seiten zaehlen verschieden (compDeltaSides): dieselbe Antwort wie die
    // Route, der Browser fragt dann nicht nach.
    if (blobs.kind === 'assign') {
      return { url, res: { hasData: false, currentPatch: pair.patch, previousPatch: pair.prev, reason: 'assign' } };
    }
    const own = (rows: PatchDeltaRow[]) => rows.filter(r => families.has(compTraitFamilyKey(r.k)));
    return {
      url,
      res: {
        hasData: true,
        currentPatch: pair.patch,
        previousPatch: pair.prev,
        ...(blobs.assign ? { assign: blobs.assign } : {}),
        current: own(compactDeltaRows(blobs.current)),
        previous: own(compactDeltaRows(blobs.previous)),
      },
    };
  })().catch(() => null), DELTA_BUDGET_MS);
  // Nur Treffer merken: ein Fehlschlag (Zeitlimit, Datei der Box noch nicht
  // da) soll beim naechsten Aufruf neu versucht werden.
  if (value) {
    deltaCache.set(key, { at: Date.now(), value });
    while (deltaCache.size > CACHE_MAX) deltaCache.delete(deltaCache.keys().next().value as string);
  }
  return value;
}

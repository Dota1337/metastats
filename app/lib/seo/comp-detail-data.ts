import 'server-only';
// Startdaten der Comp-Detailseite (SEO-Plan Schritt 5b): Name, Zahlen und
// Links stehen gleich im ersten HTML. Gleiche Regeln wie detail-data.ts: nur
// vorgerechnete Staende, nie die Datenbank; Filter ueber resolveFilters wie die
// Route; hoechstens 1,5 s; Notschalter SEO_START_DATA=0.
//
// Der Stand ist genau die Antwort von /api/tft/comps?slug=… — dieselbe
// Lese-Funktion wie Route und OG-Bild (comp-detail-snapshot.ts). Nur die
// Familien-Ansicht (Standard); ?variant=exact und der Pro-Vergleich
// (bucket=pro_pool) sind nie vorgerechnet und kommen weiter aus dem Browser.
import { lookupCompDetailSnapshot } from '../comp-detail-snapshot';
import { detailCatalogFor, listPayloadWithCatalog } from '../tft-comp-catalog-resolver';
import { DETAIL_MIN_GAMES } from '../snapshot-matrix';
import { compDetailKey, detailFiltersFrom } from '../tft-detail-filters';
import { compTraitFamilyKey, parseClusterKey } from '../tft-cluster';
import { compDetailTarget, familyKeyOf } from '../tft-comp-path';
import { compDefiningAugmentApiNameFromSlug } from '../tft-comp-defining-augments';
import type { TftAssetsBundle } from '../tft-cdragon';
import { tftAssets } from '../og/data';
import { withTimeout } from '../og/frame';
import { assetsForVisitor, subsetBundle } from './initial-data';
import { deadline, resolveFor, snapshotPayload, type Resolved } from './detail-data';
import { compNameSuffixes, type CompApiRow } from '../tft-comp-families';

// Groessere Staende nicht ins HTML: gemessen 15.10.2026 78–112 KB je Stand,
// das HTML traegt ihn zweimal (Seite + Daten fuer React).
const MAX_BLOB_BYTES = 250 * 1024;

export interface CompDetailInitial {
  key: string;
  /** Antwort von /api/tft/comps?slug=…&minGames=30 (Familien-Ansicht). */
  detail: { hasData?: boolean; comp?: unknown; filters?: { dataEnd?: string | null } };
  assets: TftAssetsBundle;
  /** Namens-Zusatz wie in der Liste derselben Filter (Key-Carry), fehlt ohne Doppel. */
  nameSuffix?: string | null;
}

// Namens-Zusatz (User 06.12.2026: Detailseite heisst wie die Liste): aus dem
// Listen-Stand derselben Filter, ueber alle Familien (compNameSuffixes). Der
// Stand liegt 5 min im Speicher (snapshotPayload), die Zuordnung je Stand hier.
const suffixCache = new WeakMap<object, Promise<Map<string, string>>>();
async function nameSuffixFor(r: Resolved, bundle: TftAssetsBundle, keys: string[]): Promise<string | null> {
  const payload = await snapshotPayload('comps', r);
  if (!payload) return null;
  let map = suffixCache.get(payload);
  if (!map) {
    map = listPayloadWithCatalog(payload).then(p => compNameSuffixes(Array.isArray(p.comps) ? p.comps as CompApiRow[] : [], bundle));
    suffixCache.set(payload, map);
    map.catch(() => suffixCache.delete(payload));
  }
  const m = await map;
  for (const k of keys) {
    const s = m.get(k);
    if (s) return s;
  }
  return null;
}

/**
 * Alle Item-Kennungen, die irgendwo in der Antwort stehen (als Wert oder als
 * Schluessel), dazu die Augments aus Comp-Schluesseln (`~TwoTanky`, Gegner-
 * Liste). Breiter als noetig ist billig, eine fehlende Kennung waere ein
 * Symbol, das erst mit dem vollen Bundle erscheint.
 */
function collectItemIds(value: unknown, items: TftAssetsBundle['items'], out: Set<string>, depth = 0): void {
  if (value == null || depth > 16) return;
  if (typeof value === 'string') {
    if (items[value]) out.add(value);
    else if (value.includes('@')) {
      const slug = parseClusterKey(value)?.augmentSlug;
      const api = slug ? compDefiningAugmentApiNameFromSlug(slug) : null;
      if (api) out.add(api);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectItemIds(v, items, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (items[k]) out.add(k);
      collectItemIds(v, items, out, depth + 1);
    }
  }
}

/**
 * Ausschnitt des Bundles: alle Champions (ohne Faehigkeit — Varianten,
 * Gegner, Brett), alle Traits, die Items der Antwort samt Bauteilen, alle
 * Bauteile (Rollen-Erkennung, Bauteil-Box, Carousel) und die Codes des
 * Team-Planers (Knopf in der Kopfzeile).
 */
function compAssets(bundle: TftAssetsBundle, payload: unknown): TftAssetsBundle {
  const all = bundle.items || {};
  const items = new Set<string>();
  collectItemIds(payload, all, items);
  for (const id of [...items]) for (const c of all[id]?.composition || []) items.add(c);
  for (const [id, it] of Object.entries(all)) if (it.tags?.includes('component')) items.add(id);
  return {
    ...subsetBundle(bundle, {
      champions: Object.keys(bundle.champions || {}),
      traitIds: Object.keys(bundle.traits || {}),
      items,
      withAbility: false,
      activeItems: true,
    }),
    ...(bundle.plannerCodes ? { plannerCodes: bundle.plannerCodes } : {}),
  };
}

// `routeKey`: interne Kennung der Adresse (tft-comp-path.ts compRouteKey). Die
// Auslese von ?variant teilt sich der Server mit der Seite (compDetailTarget),
// sonst passt der Schluessel der Startdaten nie.
export async function compDetailStart(routeKey: string, sp: URLSearchParams): Promise<CompDetailInitial | null> {
  const bundle = tftAssets();
  const target = compDetailTarget(routeKey, sp.get('variant'));
  const slug = target.apiSlug;
  if (!bundle || !slug || target.mode === 'exact') return null;
  const f = detailFiltersFrom(sp);
  const left = deadline();
  const r = await resolveFor({ region: f.region, bucket: f.bucket, days: String(f.days) }, left);
  if (!r) return null;
  // Namens-Zusatz parallel, im selben Zeitbudget; ohne Antwort kein Zusatz.
  const suffixKeys = [routeKey, familyKeyOf(routeKey), compTraitFamilyKey(slug)].filter((k): k is string => !!k);
  const suffixP = withTimeout(nameSuffixFor(r, bundle, suffixKeys).catch(() => null), left());
  // Comp-Katalog wie die Route: nur Staende desselben Katalogs und derselben
  // Comp; Slug ohne Comp oder keine Antwort rechtzeitig → keine Startdaten.
  const cat = await withTimeout(detailCatalogFor(r, slug), left());
  if (!cat || cat === 'none') return null;
  const hit = await withTimeout(lookupCompDetailSnapshot({
    patch: r.patch, region: r.regionLabel, days: r.requestedDays, bucket: r.bucketLabel,
    minGames: DETAIL_MIN_GAMES, setNumber: r.setNumber, endDay: r.endDay, slug,
    catalog: cat === 'classic' ? null : cat,
  }), left());
  if (!hit || !(hit.blobBytes <= MAX_BLOB_BYTES)) return null;
  const detail = hit.payload as CompDetailInitial['detail'] | null;
  if (!detail?.hasData || !detail.comp) return null;
  const [assets, nameSuffix] = await Promise.all([assetsForVisitor(compAssets(bundle, detail)), suffixP]);
  return { key: compDetailKey(slug, f, 'family'), detail, assets, nameSuffix: nameSuffix ?? null };
}

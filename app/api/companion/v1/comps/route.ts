// Comp-Liste fuer die Overwolf-App. Dieselben Familien wie /tft/comps (Top 40,
// nur aktuelles Set), auf das zugeschnitten, was die App anzeigt, statt der
// Rohzeilen. Die Daten kommen aus der bestehenden Comps-Route im selben
// Prozess, damit es nur einen Lesepfad zur Datenbank gibt.
// Ab App 0.9 mit ?list=2: Filter der Seite und alle Comps (listV2 unten); ohne
// den Schalter bleibt die Antwort fuer 0.8.x Zeichen fuer Zeichen wie bisher.
import { NextRequest } from 'next/server';
import { GET as compsGET } from '../../../tft/comps/route';
import { buildCompFamilies, compDeltaKeysOf, currentSetFamilies, dedupeDupOf, dedupeRank, familyCost, topFamilyKeys, visibleFamilies } from '../../../../lib/tft-comp-families';
import { unlockCompsOf, unlockRowsOf } from '../../../../lib/tft-unlock-rows';
import type { CompFamily } from '../../../../components/tft/CompFamilyRow';
import type { PatchInfo } from '../../../../lib/tft-filters';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { callRpc, resolveFilters, rpcWindowArgs } from '../../../../lib/tft-supabase-reader';
import { resolveGuideId, guideStyleFromUnits } from '../../../../lib/tft-comp-guides';
import { parseClusterKey } from '../../../../lib/tft-cluster';
import { loadGuidesFromDisk } from '../../../../lib/tft-comp-guides-server';
import {
  COMPANION_API_VERSION, EARLY_MIN_GAMES, buildCompanionVs, buildCompanionVsFromMatchups, companionJson,
  companionListInnerQuery, companionListQuery, companionListV2,
  companionPreflight, earlyBoards, toCompanionComp, COMPANION_LIST_SORTS, COMPANION_VARIANT_FIELDS,
  type CompanionComp, type CompanionCompsResponse, type CompanionCompsVsResponse, type CompPairInput,
} from '../../../../lib/companion-api';
import { fetchCompMatchups } from '../../../../lib/tft-comp-matchups-server';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import { TFT_DEFAULT_BUCKET, TIER_BUCKETS } from '../../../../lib/tft-tier-bucket';
import { REGION_OPTIONS } from '../../../../lib/tft-region-options';
import { companionUnitComps } from '../../../../lib/companion-unit-detail';

export const maxDuration = 60;

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
const CACHE = { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' };
const VS_FAIL = { cdn: 'public, s-maxage=60, stale-while-revalidate=300' };

export function OPTIONS() {
  return companionPreflight();
}

// Matchups zwischen den gezeigten Comps: dieselben Familien-Duelle je Rang wie
// die Gegnerlisten der Detailseite. Solange das Fenster keine neuen Tage hat,
// die alte Paar-Abfrage (ohne Rang, ab 10 Spielen je Sub-Cluster-Paar).
// Scheitert beides, fehlen nur die Matchups (null) und die Antwort wird nur
// kurz zwischengespeichert (VS_FAIL).
// opp: Gegner-Comps (ab 0.9 nur die Top 40, sonst waechst die Abfrage mit dem
// Quadrat aller Comps); ohne = jede gegen jede.
async function companionVs(
  comps: CompanionCompsResponse['comps'],
  filtersPromise: ReturnType<typeof resolveFilters>,
  opp: CompanionCompsResponse['comps'] | null = null,
): Promise<ReturnType<typeof buildCompanionVs> | null> {
  let f: Awaited<typeof filtersPromise>;
  try {
    f = await filtersPromise;
  } catch (e) {
    console.warn('[companion/comps] matchups skipped:', (e as Error).message);
    return null;
  }
  const fams = [...new Set(comps.flatMap(c => c.members ?? [c.key]))];
  const oppFams = opp ? [...new Set(opp.flatMap(c => c.members ?? [c.key]))] : fams;
  try {
    const m = await fetchCompMatchups(f, fams, oppFams);
    if (m.days > 0) return buildCompanionVsFromMatchups(comps, m.rows);
  } catch (e) {
    console.warn('[companion/comps] comp_matchups skipped, old pairs:', (e as Error).message);
  }
  try {
    const pairs = await callRpc<CompPairInput[]>('get_tft_comp_pairs', {
      p_regions: f.regions, ...rpcWindowArgs(f), p_patch: f.patchFilter, p_set: f.setNumber, p_min_games: 10,
    }, 20000);
    return buildCompanionVs(comps, pairs);
  } catch (e) {
    console.warn('[companion/comps] pairs skipped:', (e as Error).message);
    return null;
  }
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  // Ab App 0.9 (?list=2): Filter der Seite, alle Comps, Kosten je Comp.
  if (companionListV2(sp)) return listV2(request);
  // Region prueft die Comps-Route selbst; hier nur Laenge und Zeichen. Rang: der
  // Standard der Seite, `bucket` der App zaehlt wie bisher nicht.
  const region = /^[a-z0-9_]{2,20}$/.test(sp.get('region') || '') ? sp.get('region')! : 'all';
  const daysRaw = parseInt(sp.get('days') || '3', 10);
  const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(14, daysRaw)) : 3;
  // Tier-Skala S+–C seit 20.10.2026; ab App 0.8.5 mit ?tiers=2. Aeltere Apps
  // kennen kein S+ (sortieren es ganz nach hinten) und bekommen dafuer S.
  const tierScale2 = sp.get('tiers') === '2';

  const origin = request.nextUrl.origin;
  const inner = new URL('/api/tft/comps', origin);
  inner.search = new URLSearchParams({
    patch: 'current', bucket: TFT_DEFAULT_BUCKET, days: String(days), region, source: 'data',
  }).toString();

  const filtersPromise = resolveFilters(inner.searchParams);
  filtersPromise.catch(() => {});

  const [res, assets] = await Promise.all([
    compsGET(new NextRequest(inner)),
    fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`).then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null)).catch(() => null),
  ]);
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'comps_unavailable' }, { status: 503, ...NO_STORE });
  }
  const body = await res.json() as {
    comps?: Parameters<typeof buildCompFamilies>[0];
    filters?: { patch?: string; set?: number; bucket?: string; days?: number; region?: string; dataEnd?: string };
  };
  const families = currentSetFamilies(buildCompFamilies(body.comps ?? [], 'avg', assets), assets);
  const top = topFamilyKeys(families);
  const shown = top ? families.filter(f => top.has(f.familyKey)) : families;
  const set = body.filters?.set ?? assets?.set ?? null;

  const out: CompanionCompsResponse = {
    v: COMPANION_API_VERSION,
    set,
    patch: body.filters?.patch ?? null,
    filters: {
      region: body.filters?.region ?? region,
      bucket: body.filters?.bucket ?? TFT_DEFAULT_BUCKET,
      days: body.filters?.days ?? days,
    },
    generatedAt: new Date().toISOString(),
    comps: shown.map(f => {
      const c = toCompanionComp(f, assets);
      if (!tierScale2 && c.tier === 'S+') c.tier = 'S';
      return c;
    }),
    ...(tierScale2 ? { tierScale: 2 as const } : {}),
  };
  const vs = await companionVs(out.comps, filtersPromise);
  for (const c of out.comps) if (vs?.[c.key]) c.vs = vs[c.key];
  // Anleitung: dieselbe Zuordnung wie die Comp-Zeile der Seite (am Brett der
  // Zeile). Die App schickt sie ans Detail mit (?guide=), damit Early Game,
  // Levelplan und Positionen dort aus derselben MetaTFT-Comp kommen. `guideId`
  // und `guides` misst der Abdeckungs-Vertrag (scripts/lib/guide-coverage.mjs).
  // Spielweise (Reroll / Fast 8) am Key-Carry wie die Comp-Zeile der Seite.
  attachGuides(out, shown);
  return companionJson(out, vs ? CACHE : VS_FAIL);
}

// Anleitung je Comp: dieselbe Zuordnung wie die Comp-Zeile der Seite (am Brett
// der Zeile) — wie im Zweig bis 0.8.5 oben.
type Guides = ReturnType<typeof loadGuidesFromDisk>;
function applyGuide(c: CompanionComp, family: CompFamily, guides: Guides): void {
  if (!guides) return;
  const main = family.mainComp;
  const style = guideStyleFromUnits(parseClusterKey(main.clusterKey || main.slug)?.carry, main.typicalUnits);
  const id = resolveGuideId(guides, c.members ?? [c.key], c.units.map(u => u.id), [...new Set([...c.carries, ...c.itemCarriers])], style);
  if (id) c.guideId = id;
  if (id && Object.keys(earlyBoards(guides.details[id], EARLY_MIN_GAMES)).length > 0) c.hasEarly = true;
}

function attachGuides(out: CompanionCompsResponse, shown: CompFamily[]): void {
  const guides = loadGuidesFromDisk();
  out.guides = guides ? { set: guides.set, clusterId: guides.clusterId ?? null, fetchedAt: guides.fetchedAt } : null;
  for (const [i, c] of out.comps.entries()) applyGuide(c, shown[i], guides);
}

// Kurz zwischenspeichern statt no-store: sonst trifft jeder neue Versuch der
// App wieder die Datenbank (Rang ausserhalb des Vorrats ueber alle Regionen).
const LIST_FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };

// App 0.9 (?list=2): Liste mit Patch/Rang/Tage/Region der Seite. Geliefert
// werden ALLE Comps des laufenden Sets, sortiert nach Ø wie die Seite. Die
// Sortierung waehlt auf der Seite auch die gezeigte Variante — die steht je
// Comp in `bySort` (nur abweichende Felder), damit eine Adresse je Filter
// reicht. Kosten- und Erweitert-Filter, der Schnitt auf die 40 meistgespielten,
// die Sortierung und die Suche laufen in der App mit derselben Regel
// (tft-comp-adv-core.ts) — ein Kosten-Knopf im Spiel wartet so nie aufs Netz.
// Matchups (Datenbank-Abfrage je Fehlgriff) kommen getrennt mit &part=vs, erst
// wenn die App eine Comp oeffnet.
async function listV2(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const q = companionListQuery(sp);
  const inner = new URL('/api/tft/comps', request.nextUrl.origin);
  inner.search = companionListInnerQuery(q);
  const filtersPromise = resolveFilters(inner.searchParams);
  filtersPromise.catch(() => {});

  const [res, assets] = await Promise.all([
    compsGET(new NextRequest(inner)),
    fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`).then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null)).catch(() => null),
  ]);
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'comps_unavailable' }, { status: 503, ...LIST_FAIL });
  }
  const body = await res.json() as {
    comps?: Parameters<typeof buildCompFamilies>[0];
    filters?: { patch?: string; set?: number; bucket?: string; days?: number; region?: string; dataEnd?: string };
    patches?: PatchInfo[];
  };
  const rows = body.comps ?? [];
  const families = currentSetFamilies(buildCompFamilies(rows, 'avg', assets), assets);

  if (sp.get('part') === 'vs') {
    // Wie bis 0.8.5: Matchups unter den 40 meistgespielten Comps des Filters.
    const top = topFamilyKeys(families);
    const comps = families.filter(f => !top || top.has(f.familyKey)).map(f => toCompanionComp(f, assets));
    const vs = await companionVs(comps, filtersPromise);
    const out: CompanionCompsVsResponse = { v: COMPANION_API_VERSION, vs: vs ?? {} };
    return companionJson(out, vs ? CACHE : VS_FAIL);
  }

  const guides = loadGuidesFromDisk();
  const comps = families.map(f => {
    const c = toCompanionComp(f, assets);
    c.cost = assets ? familyCost(f, assets) : null;
    // Δ-Schluessel (Pfeile, Trending) — die Zahlen kommen getrennt (delta-Huelle).
    const one = (keys: string[]) => keys.length === 1 && keys[0] === c.key;
    const dk = compDeltaKeysOf(f, 'classic');
    const dkc = compDeltaKeysOf(f, 'catalog');
    if (!one(dk)) c.dk = dk;
    if (!one(dkc)) c.dkc = dkc;
    return c;
  });
  attachGuides({ comps } as CompanionCompsResponse, families);

  // Doppel fuer die Kachel-Uebersicht (dedupeByCarry) als Beziehung, dazu die
  // Reihenfolge, in der die Seite behaelt (dedupeRank: Ø, dann Spiele).
  const dup = dedupeDupOf(families);
  const rank = dedupeRank(families);
  for (const c of comps) {
    const d = dup.get(c.key); if (d) c.dupOf = d;
    const r = rank.get(c.key); if (r != null) c.dupRank = r;
  }

  // Varianten je Sortierung: dieselben Zeilen, nur die gezeigte Variante wechselt.
  // Die Variante bestimmt Brett und Item-Traeger und damit auch, welche Kachel
  // ein Doppel ist (dedupeInfo) — deshalb dupOf je Sortierung, [] = keins.
  for (const sort of COMPANION_LIST_SORTS) {
    if (sort === 'avg') continue;
    const sortFamilies = currentSetFamilies(buildCompFamilies(rows, sort, assets), assets);
    const bySortFam = new Map(sortFamilies.map(f => [f.familyKey, f]));
    const dupS = dedupeDupOf(sortFamilies);
    for (const c of comps) {
      const f = bySortFam.get(c.key);
      if (!f) continue;
      const alt = toCompanionComp(f, assets);
      applyGuide(alt, f, guides);
      const diff: Partial<CompanionComp> = {};
      for (const k of COMPANION_VARIANT_FIELDS) {
        if (JSON.stringify(alt[k] ?? null) !== JSON.stringify(c[k] ?? null)) (diff as Record<string, unknown>)[k] = alt[k] ?? null;
      }
      const dS = dupS.get(c.key) ?? null;
      if (JSON.stringify(dS) !== JSON.stringify(c.dupOf ?? null)) (diff as Record<string, unknown>).dupOf = dS ?? [];
      if (Object.keys(diff).length) (c.bySort ??= {})[sort] = diff;
    }
  }
  // Comps je Unlock-Unit wie /tft/unlocks (standardListFamilies = sichtbare
  // Familien der Standard-Liste, bis 3 je Unit, meistgespielte zuerst).
  const unlockComps: Record<string, string[]> = {};
  const standard = visibleFamilies(families, topFamilyKeys(families), '', assets);
  for (const [id, fams] of unlockCompsOf(standard, unlockRowsOf(assets, []), 3)) {
    if (fams.length) unlockComps[id] = fams.map(f => f.familyKey);
  }
  // Comps je Unit wie „Comps mit dieser Unit" der Unit-Seite (unitListFamilies =
  // dieselben sichtbaren Familien, gezeigtes Brett traegt die Unit).
  const unitComps = companionUnitComps(standard);

  // Nur der aktuelle Patch (User 05.12.2026). App 0.9.0 baut ihr Patch-Menue
  // aus dieser Liste (filter-bar.ts patchOpts) und zeigt dann nur „Aktuell“;
  // eine leere Liste wuerde dort den alten Rueckfall mit „Vorpatch“ zeigen.
  const newest = (body.patches ?? [])[0];
  const patchOptions = [{ value: 'current', patch: newest?.patch ?? body.filters?.patch ?? 'current' }];

  const out: CompanionCompsResponse = {
    v: COMPANION_API_VERSION,
    set: body.filters?.set ?? assets?.set ?? null,
    patch: body.filters?.patch ?? null,
    filters: {
      region: body.filters?.region ?? q.region,
      bucket: body.filters?.bucket ?? q.bucket,
      days: body.filters?.days ?? q.days,
      patch: q.patch,
      ...(body.filters?.dataEnd ? { dataEnd: body.filters.dataEnd } : {}),
    },
    generatedAt: new Date().toISOString(),
    comps,
    tierScale: 2,
    guides: guides ? { set: guides.set, clusterId: guides.clusterId ?? null, fetchedAt: guides.fetchedAt } : null,
    full: true,
    patchOptions,
    filterOptions: {
      buckets: [...TIER_BUCKETS],
      regions: REGION_OPTIONS.map(o => (o.label ? { value: o.value, label: o.label } : { value: o.value })),
    },
    unlockComps,
    unitComps,
  };
  return companionJson(out, { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' });
}

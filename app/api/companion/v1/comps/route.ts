// Comp-Liste fuer die Overwolf-App. Dieselben Familien wie /tft/comps (Top 40,
// nur aktuelles Set), auf das zugeschnitten, was die App anzeigt, statt der
// Rohzeilen. Die Daten kommen aus der bestehenden Comps-Route im selben
// Prozess, damit es nur einen Lesepfad zur Datenbank gibt.
import { NextRequest } from 'next/server';
import { GET as compsGET } from '../../../tft/comps/route';
import { buildCompFamilies, currentSetFamilies, topFamilyKeys } from '../../../../lib/tft-comp-families';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { callRpc, resolveFilters, rpcWindowArgs } from '../../../../lib/tft-supabase-reader';
import { resolveGuideId, guideStyleFromUnits } from '../../../../lib/tft-comp-guides';
import { parseClusterKey } from '../../../../lib/tft-cluster';
import { loadGuidesFromDisk } from '../../../../lib/tft-comp-guides-server';
import {
  COMPANION_API_VERSION, EARLY_MIN_GAMES, buildCompanionVs, buildCompanionVsFromMatchups, companionJson,
  companionPreflight, earlyBoards, toCompanionComp, type CompanionCompsResponse, type CompPairInput,
} from '../../../../lib/companion-api';
import { fetchCompMatchups } from '../../../../lib/tft-comp-matchups-server';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import { TFT_DEFAULT_BUCKET } from '../../../../lib/tft-tier-bucket';

export const maxDuration = 60;

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };

export function OPTIONS() {
  return companionPreflight();
}

// Matchups zwischen den gezeigten Comps: dieselben Familien-Duelle je Rang wie
// die Gegnerlisten der Detailseite. Solange das Fenster keine neuen Tage hat,
// die alte Paar-Abfrage (ohne Rang, ab 10 Spielen je Sub-Cluster-Paar).
// Scheitert beides, fehlen nur die Matchups.
async function companionVs(
  comps: CompanionCompsResponse['comps'],
  filtersPromise: ReturnType<typeof resolveFilters>,
): Promise<ReturnType<typeof buildCompanionVs>> {
  let f: Awaited<typeof filtersPromise>;
  try {
    f = await filtersPromise;
  } catch (e) {
    console.warn('[companion/comps] matchups skipped:', (e as Error).message);
    return {};
  }
  const fams = [...new Set(comps.flatMap(c => c.members ?? [c.key]))];
  try {
    const m = await fetchCompMatchups(f, fams, fams);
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
    return {};
  }
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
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
    filters?: { patch?: string; set?: number; bucket?: string; days?: number; region?: string };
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
  for (const c of out.comps) if (vs[c.key]) c.vs = vs[c.key];
  // Anleitung: dieselbe Zuordnung wie die Comp-Zeile der Seite (am Brett der
  // Zeile). Die App schickt sie ans Detail mit (?guide=), damit Early Game,
  // Levelplan und Positionen dort aus derselben MetaTFT-Comp kommen. `guideId`
  // und `guides` misst der Abdeckungs-Vertrag (scripts/lib/guide-coverage.mjs).
  const guides = loadGuidesFromDisk();
  out.guides = guides ? { set: guides.set, clusterId: guides.clusterId ?? null, fetchedAt: guides.fetchedAt } : null;
  if (guides) {
    for (const [i, c] of out.comps.entries()) {
      // Spielweise (Reroll / Fast 8) am Key-Carry wie die Comp-Zeile der Seite.
      const main = shown[i].mainComp;
      const style = guideStyleFromUnits(parseClusterKey(main.clusterKey || main.slug)?.carry, main.typicalUnits);
      const id = resolveGuideId(guides, c.members ?? [c.key], c.units.map(u => u.id), [...new Set([...c.carries, ...c.itemCarriers])], style);
      if (id) c.guideId = id;
      if (id && Object.keys(earlyBoards(guides.details[id], EARLY_MIN_GAMES)).length > 0) c.hasEarly = true;
    }
  }
  return companionJson(out, { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' });
}

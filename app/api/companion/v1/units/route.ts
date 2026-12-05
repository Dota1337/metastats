// Units fuer die Overwolf-App: Liste (Platz, Top 4, Sieg, Spiele, meistgebaute
// Items) und mit ?id= die Detail-Werte (Items und Item-Sets mit Ergebnis).
// Duenne Huelle um /api/tft/units im selben Prozess, damit App und Seite
// dieselben Zahlen zeigen.
// Ab App 0.10 (?list=2): Liste mit Rang/Tage/Region der Seite, gezeigte Zeilen,
// Buchstaben und Item-Farben wie /tft/units (companionUnitList). Patch immer
// `current`. Abschalter COMPANION_STATS_V2=0 (Antwort wie bisher).
import { NextRequest } from 'next/server';
import { GET as unitsGET } from '../../../tft/units/route';
import {
  COMPANION_API_VERSION, companionJson, companionListQuery, companionPreflight, companionStats, companionUnitList, companionUnlockList,
  type CompanionUnitDetail, type CompanionUnitListResponse, type CompanionUnitsResponse,
} from '../../../../lib/companion-api';
import { TFT_DEFAULT_BUCKET } from '../../../../lib/tft-tier-bucket';
import { filtersToApiQueryString, type PatchInfo } from '../../../../lib/tft-filters';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import { bundleFitsSetStart, isSetStartResponse, servedMetaOf } from '../../../../lib/tft-set-start-rows';
import { unitSetStartRows, type UnitRow } from '../../../../lib/tft-unit-list';

export const maxDuration = 60;

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
const CACHE = { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' };

export function OPTIONS() {
  return companionPreflight();
}

interface RawStats { games?: number; avgPlacement?: number | null; top4Rate?: number | null; top1Rate?: number | null }

// Kurz zwischenspeichern statt no-store: sonst trifft jeder neue Versuch der
// App wieder die Datenbank (Rang ausserhalb des Vorrats).
const LIST_FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };

async function listV2(request: NextRequest) {
  const q = companionListQuery(request.nextUrl.searchParams);
  const inner = new URL('/api/tft/units', request.nextUrl.origin);
  // Dieselbe Adresse wie die Liste der Seite (useTftStatsList).
  inner.search = filtersToApiQueryString({ patch: q.patch, bucket: q.bucket, days: q.days, region: q.region, velocity: 0 });
  const [res, assets] = await Promise.all([
    unitsGET(new NextRequest(inner)),
    fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`).then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null)).catch(() => null),
  ]);
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...LIST_FAIL });
  }
  const body = await res.json().catch(() => null) as {
    units?: UnitRow[]; patches?: PatchInfo[];
    filters?: { patch?: string; set?: number; region?: string; bucket?: string; days?: number };
  } | null;
  if (!body) return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...LIST_FAIL });
  // Set-Start wie useTftStatsList: Units des Ladens ohne Zahlen dazu.
  const served = servedMetaOf(body, res.ok);
  const setStart = !!assets && isSetStartResponse(served, body.patches ?? []) && bundleFitsSetStart(assets, served);
  const rows = setStart && assets ? unitSetStartRows(assets, body.units ?? []) : (body.units ?? []);
  const out: CompanionUnitListResponse = {
    v: COMPANION_API_VERSION,
    set: body.filters?.set ?? assets?.set ?? null,
    patch: body.filters?.patch ?? null,
    filters: { region: body.filters?.region ?? q.region, bucket: body.filters?.bucket ?? q.bucket, days: body.filters?.days ?? q.days, patch: 'current' },
    generatedAt: new Date().toISOString(),
    setStart,
    units: companionUnitList(rows, assets),
    unlocks: companionUnlockList(rows, assets),
  };
  // Cache der Seiten-Route uebernehmen (6 h, im Patchwechsel 5 min).
  return companionJson(out, { cdn: res.headers.get('Vercel-CDN-Cache-Control') || 'public, s-maxage=1800, stale-while-revalidate=21600' });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  if (sp.get('list') === '2' && !sp.get('id') && process.env.COMPANION_STATS_V2 !== '0') return listV2(request);
  const region = /^[a-z0-9_]{2,20}$/.test(sp.get('region') || '') ? sp.get('region')! : 'all';
  const id = sp.get('id');
  if (id != null && !/^[A-Za-z0-9_]{2,60}$/.test(id)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_id' }, { status: 400, ...NO_STORE });
  }
  const inner = new URL('/api/tft/units', request.nextUrl.origin);
  inner.search = new URLSearchParams({
    region, patch: 'current', bucket: TFT_DEFAULT_BUCKET, days: '3', ...(id ? { id } : {}),
  }).toString();
  const res = await unitsGET(new NextRequest(inner));
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...NO_STORE });
  }
  const body = await res.json().catch(() => null) as {
    filters?: { patch?: string; set?: number };
    set?: number; patch?: string;
    units?: Array<RawStats & { characterId: string; pickRate?: number | null; topItems?: Array<{ item: string }> }>;
    unit?: (RawStats & {
      characterId: string;
      topItems?: Array<RawStats & { item: string }>;
      topItemSets?: Array<RawStats & { items: string[] }>;
    }) | null;
  } | null;
  if (!body) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...NO_STORE });
  }

  if (id) {
    const u = body.unit;
    if (!u) return companionJson({ v: COMPANION_API_VERSION, error: 'not_found' }, { status: 404, ...NO_STORE });
    const out: CompanionUnitDetail = {
      v: COMPANION_API_VERSION,
      id: u.characterId,
      ...companionStats(u),
      items: (u.topItems || []).map(x => ({ id: x.item, ...companionStats(x) })),
      itemSets: (u.topItemSets || []).map(x => ({ items: x.items, ...companionStats(x) })),
    };
    return companionJson(out, CACHE);
  }

  const out: CompanionUnitsResponse = {
    v: COMPANION_API_VERSION,
    set: body.filters?.set ?? null,
    patch: body.filters?.patch ?? null,
    units: (body.units || []).map(u => ({
      id: u.characterId,
      ...companionStats(u),
      pick: u.pickRate == null ? null : Number(u.pickRate.toFixed(4)),
      items: (u.topItems || []).map(t => t.item).slice(0, 6),
    })),
  };
  return companionJson(out, CACHE);
}

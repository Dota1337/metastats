// Items fuer die Overwolf-App: Liste (Platz, Top 4, Sieg, Spiele, haeufigste
// Traeger) und mit ?id= die Traeger mit ihrem Ergebnis. Duenne Huelle um
// /api/tft/items im selben Prozess.
// Ab App 0.10 (?list=2): Liste mit Rang/Tage/Region der Seite, nur gelistete
// Items mit Art, Buchstabe und Traegern wie /tft/items (companionItemList).
// Patch immer `current`. Abschalter COMPANION_STATS_V2=0 (Antwort wie bisher).
import { NextRequest } from 'next/server';
import { GET as itemsGET } from '../../../tft/items/route';
import {
  COMPANION_API_VERSION, companionItemList, companionJson, companionListQuery, companionPreflight, companionStats,
  type CompanionItemDetail, type CompanionItemListResponse, type CompanionItemsResponse,
} from '../../../../lib/companion-api';
import { TFT_DEFAULT_BUCKET } from '../../../../lib/tft-tier-bucket';
import { filtersToApiQueryString, type PatchInfo } from '../../../../lib/tft-filters';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import { bundleFitsSetStart, isSetStartResponse, itemSetStartRows, servedMetaOf } from '../../../../lib/tft-set-start-rows';
import type { ItemRow } from '../../../../lib/tft-item-tier-rows';

export const maxDuration = 60;

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
const CACHE = { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' };

export function OPTIONS() {
  return companionPreflight();
}

interface RawStats { games?: number; avgPlacement?: number | null; top4Rate?: number | null; top1Rate?: number | null }

const LIST_FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };

async function listV2(request: NextRequest) {
  const q = companionListQuery(request.nextUrl.searchParams);
  const inner = new URL('/api/tft/items', request.nextUrl.origin);
  // Dieselbe Adresse wie die Standard-Ansicht der Seite (useTftStatsList).
  inner.search = filtersToApiQueryString({ patch: q.patch, bucket: q.bucket, days: q.days, region: q.region, velocity: 0 });
  const [res, assets] = await Promise.all([
    itemsGET(new NextRequest(inner)),
    fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`).then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null)).catch(() => null),
  ]);
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'items_unavailable' }, { status: 503, ...LIST_FAIL });
  }
  const body = await res.json().catch(() => null) as {
    items?: ItemRow[]; patches?: PatchInfo[];
    filters?: { patch?: string; set?: number; region?: string; bucket?: string; days?: number };
  } | null;
  if (!body) return companionJson({ v: COMPANION_API_VERSION, error: 'items_unavailable' }, { status: 503, ...LIST_FAIL });
  const served = servedMetaOf(body, res.ok);
  const setStart = !!assets && isSetStartResponse(served, body.patches ?? []) && bundleFitsSetStart(assets, served);
  const rows = setStart && assets ? itemSetStartRows(assets, body.items ?? []) : (body.items ?? []);
  const out: CompanionItemListResponse = {
    v: COMPANION_API_VERSION,
    set: body.filters?.set ?? assets?.set ?? null,
    patch: body.filters?.patch ?? null,
    filters: { region: body.filters?.region ?? q.region, bucket: body.filters?.bucket ?? q.bucket, days: body.filters?.days ?? q.days, patch: 'current' },
    generatedAt: new Date().toISOString(),
    setStart,
    items: companionItemList(rows, assets),
  };
  return companionJson(out, { cdn: res.headers.get('Vercel-CDN-Cache-Control') || 'public, s-maxage=1800, stale-while-revalidate=21600' });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  if (sp.get('list') === '2' && !sp.get('id') && process.env.COMPANION_STATS_V2 !== '0') return listV2(request);
  const region = /^[a-z0-9_]{2,20}$/.test(sp.get('region') || '') ? sp.get('region')! : 'all';
  const id = sp.get('id');
  if (id != null && !/^[A-Za-z0-9_]{2,80}$/.test(id)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_id' }, { status: 400, ...NO_STORE });
  }
  const inner = new URL('/api/tft/items', request.nextUrl.origin);
  // combos=0: die App liest nur die Traeger, die Kombinations-Abfrage (0115) entfaellt.
  inner.search = new URLSearchParams({
    region, patch: 'current', bucket: TFT_DEFAULT_BUCKET, days: '3', ...(id ? { id, combos: '0' } : {}),
  }).toString();
  const res = await itemsGET(new NextRequest(inner));
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'items_unavailable' }, { status: 503, ...NO_STORE });
  }
  const body = await res.json().catch(() => null) as {
    filters?: { patch?: string; set?: number };
    items?: Array<RawStats & { apiName: string; pickRate?: number | null; topUsers?: string[] }>;
    item?: (RawStats & { apiName: string; topUsers?: Array<RawStats & { characterId: string }> }) | null;
  } | null;
  if (!body) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'items_unavailable' }, { status: 503, ...NO_STORE });
  }

  if (id) {
    const it = body.item;
    if (!it) return companionJson({ v: COMPANION_API_VERSION, error: 'not_found' }, { status: 404, ...NO_STORE });
    const out: CompanionItemDetail = {
      v: COMPANION_API_VERSION,
      id: it.apiName,
      ...companionStats(it),
      users: (it.topUsers || []).map(u => ({ id: u.characterId, ...companionStats(u) })),
    };
    return companionJson(out, CACHE);
  }

  const out: CompanionItemsResponse = {
    v: COMPANION_API_VERSION,
    set: body.filters?.set ?? null,
    patch: body.filters?.patch ?? null,
    items: (body.items || []).map(i => ({
      id: i.apiName,
      ...companionStats(i),
      pick: i.pickRate == null ? null : Number(i.pickRate.toFixed(4)),
      users: (i.topUsers || []).filter(u => typeof u === 'string').slice(0, 8),
    })),
  };
  return companionJson(out, CACHE);
}

// Units fuer die Overwolf-App: Liste (Platz, Top 4, Sieg, Spiele, meistgebaute
// Items) und mit ?id= die Detail-Werte (Items und Item-Sets mit Ergebnis).
// Duenne Huelle um /api/tft/units im selben Prozess, damit App und Seite
// dieselben Zahlen zeigen.
// Ab App 0.10 (?list=2): Liste mit Rang/Tage/Region der Seite, gezeigte Zeilen,
// Buchstaben und Item-Farben wie /tft/units (companionUnitList). Patch immer
// `current`. Abschalter COMPANION_STATS_V2=0 (Antwort wie bisher).
// Ab App 0.10 auch das Unit-Detail wie /tft/units/[id]: ?list=2&id= (Kopf,
// Seitenleiste, Tabellen der Tages-Statistik; Abschalter COMPANION_STATS_V2=0 →
// alte ?id=-Antwort) und ?list=2&part=builds&id= (Explorer-Teil; Abschalter
// COMPANION_UNIT_BUILDS=0 → 404). Rechnung in companion-unit-detail.ts.
import { NextRequest } from 'next/server';
import { GET as unitsGET } from '../../../tft/units/route';
import { GET as historyGET } from '../../../tft/unit-history/route';
import { GET as explorerGET } from '../../../tft/explorer/route';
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
import {
  COMPANION_EXPLORER_FAIL_CACHE, COMPANION_SHORT_CACHE, COMPANION_UNIT_ID, companionUnitBuilds, companionUnitBuildsQuery,
  companionUnitDetailV2, explorerErrorCode, shortestCdnCache,
  type CompanionExplorerError, type UnitDetailRawBody, type UnitTimelineRaw,
} from '../../../../lib/companion-unit-detail';
import { serializeExplorerQuery, type ExplorerQuery, type ExplorerResponse } from '../../../../lib/tft-explorer-query';
import { unitExplorerQueries } from '../../../../lib/tft-unit-explorer-query';
import { isBelowExplorerRanks } from '../../../../lib/tft-unit-basic-builds';
import type { UnitInfoFile } from '../../../../lib/tft-unit-info';
import { CURRENT_SET } from '../../../../lib/current-set';
import { isLang, type Lang } from '../../../../lib/lang-path';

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

// ---------------------------------------------------------------------------
// Ab App 0.10: Unit-Detail wie /tft/units/[id] (Plan Phase 2, S4, F1).

const DETAIL_SWITCH = () => process.env.COMPANION_STATS_V2 !== '0';
const BUILDS_SWITCH = () => process.env.COMPANION_UNIT_BUILDS !== '0';

// Edge-Cache einer inneren Antwort: Vercel-CDN-Cache-Control, sonst kurz
// (degradierte oder nicht cachebare Antworten tragen keinen).
const innerCdn = (res: Response): string => res.headers.get('Vercel-CDN-Cache-Control') || COMPANION_SHORT_CACHE;

async function loadUnitInfo(request: NextRequest): Promise<UnitInfoFile | null> {
  // Ganze Datei samt Rollen (Mana nur bei Mana-Rolle, unitDisplayStats).
  return fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-unit-info-${CURRENT_SET}.json`)
    .then(r => (r.ok ? r.json() : null))
    .then(j => (j && typeof j === 'object' && j.units && Number(j.set) === CURRENT_SET ? (j as UnitInfoFile) : null))
    .catch(() => null);
}

const loadAssets = (request: NextRequest) =>
  fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`).then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null)).catch(() => null);

// Kernzahlen + Item-Bloecke: dieselbe Adresse wie die Detailseite (UnitDetailClient).
function unitDetailRequest(request: NextRequest, id: string, q: { region: string; bucket: string; days: number }) {
  const inner = new URL('/api/tft/units', request.nextUrl.origin);
  inner.search = `region=${q.region}&bucket=${q.bucket}&days=${q.days}&id=${encodeURIComponent(id)}`;
  return unitsGET(new NextRequest(inner));
}

// ?list=2&id=: Kopf, Seitenleiste (Unlock, Faehigkeit, Item-Plaetze, Verlauf) und
// die Tabellen aus der Tages-Statistik. Der Explorer-Teil kommt mit &part=builds.
async function detailV2(request: NextRequest, id: string) {
  const sp = request.nextUrl.searchParams;
  const q = companionListQuery(sp);
  const rawLang = sp.get('lang');
  const lang: Lang = rawLang && isLang(rawLang) ? rawLang : 'en';
  const hist = new URL('/api/tft/unit-history', request.nextUrl.origin);
  // Wie die Seite: fuenf Patches, Rang und Region der Auswahl.
  hist.search = `characterId=${encodeURIComponent(id)}&bucket=${q.bucket}&region=${q.region}&patches=5`;
  const [res, histRes, assets, info] = await Promise.all([
    unitDetailRequest(request, id, q),
    historyGET(new NextRequest(hist)).catch(() => null),
    loadAssets(request),
    loadUnitInfo(request),
  ]);
  if (!res.ok) return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...LIST_FAIL });
  const body = await res.json().catch(() => null) as UnitDetailRawBody | null;
  if (!body) return companionJson({ v: COMPANION_API_VERSION, error: 'units_unavailable' }, { status: 503, ...LIST_FAIL });
  // Verlauf wie die Seite: Fehler = keine Karte.
  const hb = histRes?.ok ? await histRes.json().catch(() => null) as { timeline?: UnitTimelineRaw[] } | null : null;
  const out = companionUnitDetailV2({ id, q, body, timeline: hb?.timeline ?? [], assets, info, lang });
  const cdn = shortestCdnCache([innerCdn(res), histRes?.ok ? innerCdn(histRes) : COMPANION_SHORT_CACHE], COMPANION_SHORT_CACHE);
  return companionJson(out, { cdn });
}

type ExplorerResult =
  | { ok: true; body: ExplorerResponse; cdn: string }
  | { ok: false; status: number; code: CompanionExplorerError; retryAfter: string | null };

// Frist der ganzen Huelle (maxDuration 60 s): die innere Explorer-Frist ist 40 s je
// Abfrage, drei nacheinander passten nicht hinein.
const BUILDS_BUDGET_MS = 50_000;
// IP des App-Nutzers an die innere Anfrage, sonst zaehlt die Sperre des
// Explorers (30/min je IP, rate-limit.ts) alle App-Nutzer als „unknown".
const IP_HEADERS = ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for'];

async function explorerCall(request: NextRequest, q: ExplorerQuery, deadline: number): Promise<ExplorerResult> {
  const url = new URL(`/api/tft/explorer?${serializeExplorerQuery(q, { forApi: true })}`, request.nextUrl.origin);
  const headers = new Headers();
  for (const h of IP_HEADERS) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  const left = deadline - Date.now();
  if (left <= 0) return { ok: false, status: 504, code: 'timeout', retryAfter: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const res = await Promise.race([
    explorerGET(new NextRequest(url, { headers })),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), left); }),
  ]).finally(() => clearTimeout(timer));
  if (!res) return { ok: false, status: 504, code: 'timeout', retryAfter: null };
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) {
    return { ok: false, status: res.status, code: explorerErrorCode(res.status, body), retryAfter: res.headers.get('retry-after') };
  }
  return { ok: true, body: body as ExplorerResponse, cdn: innerCdn(res) };
}

function explorerFailure(r: Extract<ExplorerResult, { ok: false }>) {
  // Sperre je IP nie im Edge-Cache: sonst trifft sie alle App-Nutzer derselben Adresse.
  const limited = r.code === 'rateLimited';
  const res = companionJson(
    { v: COMPANION_API_VERSION, error: r.code },
    limited ? { status: 429, ...NO_STORE } : { status: 503, cdn: COMPANION_EXPLORER_FAIL_CACHE, browser: 'no-store' },
  );
  if (r.retryAfter) res.headers.set('Retry-After', r.retryAfter);
  res.headers.set('Access-Control-Expose-Headers', 'Retry-After');
  return res;
}

// ?list=2&part=builds&id=: die drei Explorer-Abfragen der Seite (useUnitExplorer),
// NACHEINANDER (der Dienst rechnet auf einer Spur), immer neuester Patch. Parallel
// dazu die Tages-Statistik der Unit fuer „zu duenn" (explorerTooThin).
async function buildsV2(request: NextRequest) {
  if (!BUILDS_SWITCH()) return companionJson({ v: COMPANION_API_VERSION, error: 'disabled' }, { status: 404, ...NO_STORE });
  const q = companionUnitBuildsQuery(request.nextUrl.searchParams);
  if (!q) return companionJson({ v: COMPANION_API_VERSION, error: 'bad_id' }, { status: 400, ...NO_STORE });
  // Gold/Silber/Bronze kennt der Explorer nicht (seine Antwort waere die aller Raenge).
  if (isBelowExplorerRanks(q.bucket)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'no_explorer' }, { status: 400, cdn: COMPANION_SHORT_CACHE });
  }
  const deadline = Date.now() + BUILDS_BUDGET_MS;
  const daily = unitDetailRequest(request, q.id, q)
    .then(async r => ({ r, body: r.ok ? await r.json().catch(() => null) as UnitDetailRawBody | null : null }))
    .catch(() => null);
  const assetsP = loadAssets(request);
  const queries = unitExplorerQueries(q.id, q.region, q.bucket, null, { star: q.star, itemCount: q.itemCount });
  const stars = await explorerCall(request, queries.stars, deadline);
  if (!stars.ok) return explorerFailure(stars);
  const items = await explorerCall(request, queries.items, deadline);
  if (!items.ok) return explorerFailure(items);
  const builds = await explorerCall(request, queries.builds, deadline);
  if (!builds.ok) return explorerFailure(builds);
  const [d, assets] = await Promise.all([daily, assetsP]);
  const out = companionUnitBuilds({
    q, stars: stars.body, items: items.body, builds: builds.body,
    dailyGames: d?.body?.unit ? d.body.unit.games : null,
    assets,
  });
  // Cache des Explorers (bis zum naechsten Aufbau) und der Tages-Statistik, der kuerzere gilt.
  const cdn = shortestCdnCache([stars.cdn, items.cdn, builds.cdn, d?.r.ok ? innerCdn(d.r) : COMPANION_SHORT_CACHE], COMPANION_SHORT_CACHE);
  return companionJson(out, { cdn });
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  if (sp.get('list') === '2') {
    if (sp.get('part') === 'builds') return buildsV2(request);
    const detailId = sp.get('id');
    if (detailId && DETAIL_SWITCH()) {
      if (!COMPANION_UNIT_ID.test(detailId)) return companionJson({ v: COMPANION_API_VERSION, error: 'bad_id' }, { status: 400, ...NO_STORE });
      return detailV2(request, detailId);
    }
  }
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

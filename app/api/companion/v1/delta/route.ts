// Δ zum Vorpatch fuer die Overwolf-App (ab 0.10): Units, Items, Comps.
// Getrennt von den Listen geladen: die Zahlen kommen aus den Dateien der Box
// (/api/tft/patch-diff im selben Prozess, Schluessel ohne Tage). Fehlt eine
// Datei noch, verlangsamt das die Liste nicht und verkuerzt nicht ihren Cache.
// Patch immer `current` (User 05.12.2026), Paar-Regel wie die Website
// (deltaPairFor). Comps: Seiten je Familien-Schluessel — die App summiert sie
// ueber die Δ-Schluessel der Comp aus der Liste (dk/dkc, familyDeltaFromSums).
// Abschalter: COMPANION_STATS_V2=0.
import { NextRequest } from 'next/server';
import { GET as patchDiffGET } from '../../../tft/patch-diff/route';
import { GET as dayDeltaGET } from '../../../tft/comps/day-delta/route';
import { COMPANION_API_VERSION, companionJson, companionListQuery, companionPreflight } from '../../../../lib/companion-api';
import { dayDeltaQuery, type DayDeltaResponse } from '../../../../lib/tft-comp-day-delta';
import type { CompanionDayTiles, CompanionDeltaResponse, CompanionDeltaSide } from '../../../../lib/companion-types';
import { compDeltaFamilySums } from '../../../../lib/tft-comp-families';
import {
  buildPatchDeltaIndex, deltaPairFor, patchDeltaOf, patchDeltaQuery,
  type PatchDeltaPair, type PatchDeltaResponse,
} from '../../../../lib/tft-patch-delta';
import { withTimeout } from '../../../../lib/og/frame';
import { getAvailablePatches, resolveFilters } from '../../../../lib/tft-supabase-reader';

export const maxDuration = 60;

const CACHE = { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' };
// Zahlen der Box fehlen noch (Patchwechsel): bald wieder nachsehen.
const PENDING = { cdn: 'public, s-maxage=300, stale-while-revalidate=600' };
const FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };

type Entity = CompanionDeltaResponse['entity'];
const ENTITIES: readonly Entity[] = ['unit', 'item', 'comp'];

export function OPTIONS() {
  return companionPreflight();
}

async function side(
  request: NextRequest, entity: Entity, bucket: string, region: string, pair: PatchDeltaPair | null,
): Promise<CompanionDeltaSide | null> {
  if (!pair) return { pair: null };
  const url = new URL(patchDeltaQuery(entity, bucket, region, pair), request.nextUrl.origin);
  const res = await patchDiffGET(new NextRequest(url));
  if (!res.ok) return null;
  const body = await res.json().catch(() => null) as PatchDeltaResponse | null;
  if (!body) return null;
  if (!body.hasData) {
    // Wie die Website: das Paar bleibt (Spalte mit „—"), nur ohne Zahlen.
    return body.reason === 'pending' || body.reason === 'too_new' ? { pair, pending: true } : { pair };
  }
  const index = buildPatchDeltaIndex(entity, pair, body);
  if (!index) return { pair };
  // 'catalog2' (Katalog-Fassung 2) heisst fuer die App dasselbe wie 'catalog':
  // je Katalog-Comp summieren (dkc). Die ausgelieferten Apps kennen nur diese zwei.
  if (entity === 'comp') return { pair, assign: index.assign === 'catalog2' ? 'catalog' : index.assign ?? 'classic', sums: compDeltaFamilySums(index) };
  // Nur Zeilen mit Wert oder NEU; fehlt ein Schluessel, zeigt die App „—".
  const rows: Record<string, [number | null, 0 | 1]> = {};
  for (const k of new Set([...index.now.keys(), ...index.prev.keys()])) {
    const d = patchDeltaOf(index, k);
    if (d && (d.deltaAvgPlace != null || d.isNew)) rows[k] = [d.deltaAvgPlace, d.isNew ? 1 : 0];
  }
  return { pair, rows };
}

// Tageswerte der Uebersicht (App ab 0.11.2), dieselbe Antwort wie die Website.
// Eigenes Zeitlimit: die Vorpatch-Spalte der Liste scheitert nie daran.
const DAY_TILES_MS = 6000;
async function dayTilesOf(request: NextRequest, bucket: string, region: string, end: string | null): Promise<CompanionDayTiles | null> {
  if (!end) return null;
  const url = new URL(dayDeltaQuery(region, bucket, end), request.nextUrl.origin);
  const load = async () => {
    const body = await (await dayDeltaGET(new NextRequest(url))).json() as DayDeltaResponse;
    return body.hasData && body.days && body.comps ? { days: body.days, comps: body.comps } : null;
  };
  return withTimeout(load().catch(() => null), DAY_TILES_MS);
}

export async function GET(request: NextRequest) {
  if (process.env.COMPANION_STATS_V2 === '0') {
    return companionJson({ v: COMPANION_API_VERSION, error: 'disabled' }, { status: 404, ...FAIL });
  }
  const sp = request.nextUrl.searchParams;
  const entity = ENTITIES.find(e => e === sp.get('entity'));
  if (!entity) return companionJson({ v: COMPANION_API_VERSION, error: 'bad_entity' }, { status: 400, ...FAIL });
  const q = companionListQuery(sp);
  try {
    // Patch-Liste und letzter voller Tag wie die Listen der Seite (dataEnd).
    const [rf, patches] = await Promise.all([
      resolveFilters(new URLSearchParams({ patch: 'current', bucket: q.bucket, region: q.region, days: '3' })),
      getAvailablePatches(),
    ]);
    // Leere Patchliste = Datenbank nicht erreichbar, nicht „kein Vorpatch“.
    if (patches.length === 0) return companionJson({ v: COMPANION_API_VERSION, error: 'delta_unavailable' }, { status: 503, ...FAIL });
    const dataEnd = rf.dataEnd;
    if (entity !== 'comp') {
      const list = await side(request, entity, q.bucket, q.region, deltaPairFor(entity, patches, 'current', { dataEnd, region: q.region }));
      if (!list) return companionJson({ v: COMPANION_API_VERSION, error: 'delta_unavailable' }, { status: 503, ...FAIL });
      const out: CompanionDeltaResponse = { v: COMPANION_API_VERSION, entity, list };
      return companionJson(out, list.pending ? PENDING : CACHE);
    }
    // Liste: Vorpatch, sonst Haupt-Patch. Kacheln: Tageswerte
    // (?tiles=days, App ab 0.11.2), fuer aeltere Apps immer Vorpatch.
    const listPair = deltaPairFor('comp', patches, 'current', { dataEnd });
    if (sp.get('tiles') === 'days') {
      const [list, dayTiles] = await Promise.all([
        side(request, 'comp', q.bucket, q.region, listPair),
        dayTilesOf(request, q.bucket, q.region, dataEnd),
      ]);
      if (!list) return companionJson({ v: COMPANION_API_VERSION, error: 'delta_unavailable' }, { status: 503, ...FAIL });
      const out: CompanionDeltaResponse = { v: COMPANION_API_VERSION, entity, list, dayTiles };
      return companionJson(out, list.pending || !dayTiles ? PENDING : CACHE);
    }
    const tilesPair = deltaPairFor('comp', patches, 'current', { dataEnd, prevOnly: true });
    const same = JSON.stringify(listPair) === JSON.stringify(tilesPair);
    const [list, tiles] = await Promise.all([
      side(request, 'comp', q.bucket, q.region, listPair),
      same ? Promise.resolve(undefined) : side(request, 'comp', q.bucket, q.region, tilesPair),
    ]);
    if (!list || tiles === null) return companionJson({ v: COMPANION_API_VERSION, error: 'delta_unavailable' }, { status: 503, ...FAIL });
    const out: CompanionDeltaResponse = { v: COMPANION_API_VERSION, entity, list, ...(tiles ? { tiles } : {}) };
    return companionJson(out, list.pending || tiles?.pending ? PENDING : CACHE);
  } catch {
    return companionJson({ v: COMPANION_API_VERSION, error: 'delta_unavailable' }, { status: 503, ...FAIL });
  }
}

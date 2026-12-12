import { NextRequest, NextResponse } from 'next/server';
import { normalizeBucket } from '../../../lib/tft-stats-loader';
import {
  comboUnitIds, coreFromListRow, holderDeltaMap, itemDetailBody, itemHolders, itemHoldersCommon,
  type Blocks, type BuildRow, type CarrierRow, type DetailCore, type ItemHolder,
} from '../../../lib/tft-detail-payload';
import { itemCarriersFor, itemCombosFor } from '../../../lib/tft-detail-builds';
import {
  resolveFilters,
  callRpc,
  getAvailablePatches,
  mergeJsonbCountArrays,
  partialFields,
  rpcWindowArgs,
  type ResolvedFilters,
} from '../../../lib/tft-supabase-reader';
import { isExcludedItem, isExcludedUnit } from '../../../lib/tft-excluded';
import { cachedJson, cacheControlForPatches, maybeRedirectByPatchAlias, DEGRADED_CACHE_CONTROL, STATS_CACHE_CONTROL_FRESH } from '../../../lib/api-cache';
import { lookupSnapshot, isSnapshotPublisher } from '../../../lib/snapshot-lookup';
import { lookupFallbackSnapshot, FALLBACK_HEADER, LIST_NET_TAG, type FallbackFilters } from '../../../lib/snapshot-fallback';
import { snapshotFilterOpts, transitionCacheControl, withDisplayPatch } from '../../../lib/stats-patch-display';
import { publicError } from '../../../lib/public-error';
import { COMP_PRECOMPUTE_BUCKETS, listKey, listNetWindows, precomputeCovers, precomputedEntryUsable, type DataWindow } from '../../../lib/snapshot-matrix';

// C3 (2026-07-04): raised so the snapshot publisher's per-permutation fetch of a
// heavy detoast perm doesn't 504 on the Vercel default (~15s) and leave a gap.
export const maxDuration = 60;

interface ItemListRow {
  api_name: string;
  games: number;
  sum_placement: number;
  top4: number;
  top1: number;
  total_item_slots: number;
  top_users_merged: any[][];
}

// Der Publisher darf laenger warten als ein Besucher (wie /api/tft/comps):
// 25 s liegt ueber dem DB-Deckel von 20 s, damit der sprechende PG-Fehler
// ankommt. Besucher bleiben beim 8-s-Default von callRpc.
const PUBLISHER_RPC_TIMEOUT_MS = 25_000;

// Vorab gerechnete Item-Liste (Migration 0108, scripts/precompute-comp-windows.mjs).
// Region alle/West/Asien x breite Raenge x mehrere Tage braucht live bis 28 s
// (kalt) und reisst die 8 s der Besucher und den 20-s-Deckel der DB. fresh =
// passender, frischer Eintrag; stale = derselbe Eintrag, aber nicht mehr frisch
// (Notreserve nur fuer Besucher). Abschalten ueber die Daten: Zeilen loeschen
// und auf der Box PRECOMPUTE_ITEMS=0 (sonst dienen alte Zeilen weiter als
// Reserve), oder Code-Revert. Den Env-Schalter TFT_ITEM_PRECOMPUTED_DISABLED
// gibt es seit 10.12.2026 nicht mehr.
const PRECOMPUTED_TIMEOUT_MS = 5000;
// Lese-Zustand wie in der Comp-Route (12.12.2026, Vortags-Netz).
type ItemPrecomputedStatus = 'uncovered' | 'error' | 'missing' | 'found';
type ItemListEntry = { last_day: string; window_end?: string | null; min_games: number; computed_at: string; item_rows: ItemListRow[] };

function precomputedItemsKey(filters: ResolvedFilters) {
  if (filters.setNumber == null) return null;
  if (!precomputeCovers({
    regionLabel: filters.regionLabel,
    bucketLabel: filters.bucketLabel,
    requestedDays: filters.requestedDays,
    patchKey: filters.patchFilter ?? '',
  })) return null;
  const tiers = COMP_PRECOMPUTE_BUCKETS[filters.bucketLabel];
  if (!tiers || listKey(tiers) !== listKey(filters.buckets)) return null;
  return {
    p_patch_key: filters.patchFilter ?? '',
    p_set: filters.setNumber,
    p_regions_key: listKey(filters.regions),
    p_buckets_key: listKey(filters.buckets),
  };
}

async function fetchItemsEntry(args: Record<string, unknown>, timeoutMs: number): Promise<ItemListEntry | null> {
  const found = await callRpc<ItemListEntry[]>('get_tft_item_list_precomputed', args, timeoutMs);
  return found?.[0] ?? null;
}

async function readPrecomputedItems(
  filters: ResolvedFilters,
  latestDay: string | undefined,
  timeoutMs: number = PRECOMPUTED_TIMEOUT_MS,
): Promise<{ fresh: ItemListRow[] | null; stale: ItemListRow[] | null; status: ItemPrecomputedStatus }> {
  const key = precomputedItemsKey(filters);
  if (!key) return { fresh: null, stale: null, status: 'uncovered' };
  try {
    const e = await fetchItemsEntry({ ...key, ...rpcWindowArgs(filters) }, timeoutMs);
    const rows = e && Array.isArray(e.item_rows) && e.item_rows.length > 0 ? e.item_rows : null;
    const status: ItemPrecomputedStatus = rows ? 'found' : 'missing';
    if (!precomputedEntryUsable(e, { latestDay, endDay: filters.endDay, requestedMinGames: 0, now: Date.now() })) return { fresh: null, stale: rows, status };
    return { fresh: rows, stale: rows, status };
  } catch (err) {
    console.error('[tft/items] precomputed read failed, live fallback:', (err as Error).message);
    return { fresh: null, stale: null, status: 'error' };
  }
}

/** Vortags-Netz der Item-Liste (12.12.2026): Vorrat E−1, dann E−2 (listNetWindows); nach Lesefehler Schluss. */
async function readPrecomputedItemsNet(filters: ResolvedFilters): Promise<{ rows: ItemListRow[]; window: DataWindow } | null> {
  const key = precomputedItemsKey(filters);
  if (!key) return null;
  const wins = listNetWindows({
    dataEnd: filters.dataEnd, endDay: filters.endDay, requestedDays: filters.requestedDays,
    patchFilter: filters.patchFilter, partialThrough: filters.partialThrough,
  });
  for (const w of wins) {
    let e: ItemListEntry | null;
    try {
      e = await fetchItemsEntry({ ...key, ...rpcWindowArgs(w) }, PRECOMPUTED_TIMEOUT_MS);
    } catch (err) {
      console.error('[tft/items] Vortags-Netz nicht lesbar:', (err as Error).message);
      return null;
    }
    const rows = e && Array.isArray(e.item_rows) && e.item_rows.length > 0 ? e.item_rows : null;
    if (rows) return { rows, window: w };
  }
  return null;
}

// Traeger einer Zeile von get_tft_item_stats_list fuer das Fenster der Items-Seite und
// das Delta der Detailseite (EINE Rechnung, sonst zeigten beide verschiedene Zahlen).
// Direkt aus der Zeile: der Merge der Liste verwirft das Delta und kappt vor den besten
// Units, die oft nicht zu den 12 haeufigsten gehoeren (0112).
// holdersCommon = Knopf „Häufigste Träger" (0114). Ohne Delta gibt es keinen Knopf,
// holders zeigt dann schon die meistgespielten. Weicht von topUsers nur ab, wenn unter
// dessen 12 drei oder mehr ausgeschlossene Units stehen (topUsers kappt vor dem
// Ausschluss, hier danach).
function listRowHolders(r: ItemListRow): { holders: ItemHolder[]; holdersCommon?: ItemHolder[] } {
  const holderRows = (r.top_users_merged || []).flat().filter(u => !isExcludedUnit(u.characterId));
  const holders = itemHolders(holderRows);
  return holderRows.some(u => u.delta != null) ? { holders, holdersCommon: itemHoldersCommon(holderRows) } : { holders };
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  // Detail view: Kernwerte wie die Liste, Traeger aus der Datenbank (0096).
  if (id) {
    if (isExcludedItem(id)) {
      return NextResponse.json({ region: 'euw1', bucket: 'all', hasData: true, item: null });
    }
    const region = (searchParams.get('region') || 'all').toLowerCase();
    const bucket = normalizeBucket(searchParams.get('bucket'));
    // Kernwerte aus derselben Quelle wie die Liste (Region, Zeitraum, Rang) —
    // Begruendung in /api/tft/units. Die Traeger (topUsers) seit 0096 aus der
    // Datenbank: Vorrat der Standardansicht, sonst live (tft-detail-builds.ts).
    let core: DetailCore | null = null;
    let coreKnown = false;
    let filterSet: number | null = null;
    let filterPatch: string | null = null;
    let carriers: Blocks<CarrierRow[]> = 'failed';
    // Delta je Traeger aus derselben Listenzeile wie die Kernwerte (User 02.11.2026).
    let deltas: Map<string, number> | null = null;
    // Kombinationen (0115) aus den Item-Sets der 10 meistgespielten Units der Listenzeile,
    // parallel zu den Traegern. ?combos=0 = nicht abfragen (Companion liest nur die Traeger).
    const wantCombos = searchParams.get('combos') !== '0';
    let combos: Blocks<BuildRow[]> | undefined = wantCombos ? 'failed' : undefined;
    let combosP: Promise<Blocks<BuildRow[]>> | null = null;
    const combosFailed = (e: Error) => {
      console.error('[items detail] combos', e.message);
      return 'failed' as const;
    };
    try {
      const publisher = isSnapshotPublisher(request);
      const filters = await resolveFilters(searchParams, { publisher });
      filterSet = filters.setNumber;
      filterPatch = filters.displayPatch;
      const carriersP = itemCarriersFor(filters, id).catch((e: Error) => {
        console.error('[items detail] carriers', e.message);
        return 'failed' as const;
      });
      const hit = await lookupSnapshot('items', { ...snapshotFilterOpts(filters), minGames: 0 });
      const snapItems = (hit?.payload as { items?: any[] } | undefined)?.items;
      if (Array.isArray(snapItems) && snapItems.length > 0) {
        const listRow = snapItems.find(x => x.apiName === id);
        core = coreFromListRow(listRow);
        deltas = holderDeltaMap(listRow);
        if (wantCombos) combosP = itemCombosFor(filters, id, comboUnitIds(listRow)).catch(combosFailed);
      } else {
        // Dieselbe Quelle wie die Liste: erst der Vorrat (0108), dann live.
        const pre = await readPrecomputedItems(filters, (await getAvailablePatches())[0]?.last_day,
          publisher ? PUBLISHER_RPC_TIMEOUT_MS : undefined);
        const rows = pre.fresh ?? await callRpc<ItemListRow[]>('get_tft_item_stats_list', {
          p_regions: filters.regions,
          p_buckets: filters.buckets,
          ...rpcWindowArgs(filters),
          p_patch: filters.patchFilter,
          p_set: filters.setNumber,
        }, publisher ? PUBLISHER_RPC_TIMEOUT_MS : undefined);
        const row = rows.find(r => r.api_name === id);
        const holders = row ? listRowHolders(row) : null;
        deltas = holderDeltaMap(holders);
        if (wantCombos) combosP = itemCombosFor(filters, id, comboUnitIds(holders)).catch(combosFailed);
        const games = row ? Number(row.games) : 0;
        const top1Raw = row ? Number(row.top1) : 0;
        core = row && games > 0
          ? {
              games,
              avgPlacement: Number(row.sum_placement) / games,
              top4Rate: Number(row.top4) / games,
              // wie in der Liste: 0 heisst hier „noch nicht erfasst", nicht 0 %
              top1Rate: top1Raw > 0 ? top1Raw / games : null,
            }
          : null;
      }
      coreKnown = true;
      carriers = await carriersP;
      if (combosP) combos = await combosP;
    } catch {
      // Datenbank nicht erreichbar → unten auf die Wochendatei zurueckfallen.
    }
    const { body, cacheable } = itemDetailBody({ id, region, bucket, core, coreKnown, filterSet, filterPatch }, carriers, deltas, combos);
    if (cacheable) return cachedJson(body);
    // Nur die Kombinationen fehlen: kurz zwischenspeichern, damit nicht jeder Aufruf die
    // Datenbank erneut trifft — der naechste Abruf nach 10 s versucht es wieder.
    if (combos === 'failed' && carriers !== 'failed' && core) {
      return cachedJson(body, { cache: DEGRADED_CACHE_CONTROL });
    }
    return NextResponse.json(body);
  }

  // Notreserve bei DB-Ausfall, siehe app/lib/snapshot-fallback.ts.
  let fallbackFilters: (FallbackFilters & ResolvedFilters) | null = null;
  try {
    // Plan E + B (siehe comps/route.ts).
    let patches = await getAvailablePatches();
    const redirect = maybeRedirectByPatchAlias(request, patches);
    if (redirect) return redirect;

    const publisher = isSnapshotPublisher(request);
    const filters = await resolveFilters(searchParams, { publisher });
    fallbackFilters = filters;
    // resolveFilters laedt die Liste neu, wenn das Manifest schon einen neueren
    // Patch kennt — dieselbe Liste in die Antwort.
    patches = await getAvailablePatches();
    const cacheControl = transitionCacheControl(cacheControlForPatches(patches), filters);
    // Snapshot-Pfad: gleiches Pattern wie /api/tft/comps. Den Δ-Vergleich
    // „vs Vorpatch" liefert seit 18.10.2026 /api/tft/patch-diff?full=1; ein
    // altes ?velocity= wird ignoriert.
    {
      const hit = await lookupSnapshot('items', {
        ...snapshotFilterOpts(filters),
        minGames: 0,
        skip: publisher,
      });
      // Guard 2026-06-21: kein leeres Snapshot-Bundle ausliefern.
      const payload = hit?.payload as { hasData?: boolean; items?: unknown[] } | undefined;
      if (hit && payload?.hasData && Array.isArray(payload.items) && payload.items.length > 0) {
        const resp = cachedJson(withDisplayPatch(hit.payload, filters, patches), { cache: cacheControl });
        resp.headers.set('x-snapshot', hit.tag);
        return resp;
      }
    }

    // Lean RPC (migration 0028, Kappe seit 0110: 12): merges top_users to the top carriers in SQL
    // instead of jsonb_agg-ing every per-day array. ~14x faster on the heavy
    // all-bucket/7d slice (76s→5.5s, no more 502) and ~126x on the diamond/3d
    // default (9s→72ms). Returns the same shape; the merged list is wrapped so
    // the mergeJsonbCountArrays call below still works unchanged.
    // Vorab gerechnete Zeilen (0108) zuerst, sonst live. Der Publisher bekommt
    // nie einen veralteten Vorrat, sonst schriebe er alte Zahlen als neuen Stand.
    const pre = await readPrecomputedItems(filters, patches[0]?.last_day,
      publisher ? PUBLISHER_RPC_TIMEOUT_MS : undefined);
    let servedStale = false;
    // Vortags-Netz (12.12.2026): Fenster, aus dem die Zeilen stammen. In einem
    // Objekt, weil es im Rueckruf gesetzt wird.
    const net: { window: DataWindow | null } = { window: null };
    const rows = pre.fresh ?? await callRpc<ItemListRow[]>('get_tft_item_stats_list', {
      p_regions: filters.regions,
      p_buckets: filters.buckets,
      ...rpcWindowArgs(filters),
      p_patch: filters.patchFilter,
      p_set: filters.setNumber,
    }, publisher ? PUBLISHER_RPC_TIMEOUT_MS : undefined).catch(async (err: unknown) => {
      if (publisher) throw err;
      if (pre.stale) {
        console.error('[api/tft/items] Live-Liste fehlgeschlagen, alte vorberechnete Liste:', (err as Error)?.message ?? err);
        servedStale = true;
        return pre.stale;
      }
      // Kein Eintrag fuer E (nach Lesefehler nicht): Stand von E−1/E−2.
      if (pre.status === 'missing') {
        const hit = await readPrecomputedItemsNet(filters);
        if (hit) {
          console.error('[api/tft/items] Live-Liste fehlgeschlagen, Vortags-Netz', hit.window.endDay, ':', (err as Error)?.message ?? err);
          net.window = hit.window;
          return hit.rows;
        }
      }
      throw err;
    });
    const servedNet = net.window;
    const totalSlots = rows[0]?.total_item_slots || 0;

    const items = rows
      .filter(r => !isExcludedItem(r.api_name))
      .map(r => {
        // top_users_merged is jsonb[] (an outer array of per-row arrays). Flatten
        // and re-group so the most-common carrier wins across the merged window.
        // 10 fuer das Fenster der Items-Seite: erst ausschliessen, dann kuerzen,
        // sonst fehlten die Ersatz-Units aus der SQL-Kappe (12, Migration 0110).
        // Staende von vor 0110 liefern hoechstens 8.
        const topUsers = mergeJsonbCountArrays(r.top_users_merged || [], 'characterId', 12)
          .map(u => u.characterId)
          .filter(cid => !isExcludedUnit(cid))
          .slice(0, 10);
        // topUsers bleibt die Namensliste nach Haeufigkeit (Companion-Apps). Das Fenster
        // liest holders (listRowHolders).
        const { holders, holdersCommon } = listRowHolders(r);
        const games = Number(r.games);
        const avgPlacement = games > 0 ? Number(r.sum_placement) / games : null;
        const top4Rate = games > 0 ? Number(r.top4) / games : null;
        // Top1 forward-fills only — historical rows have top1=NULL aggregated
        // as 0 in the RPC. data-skeptic: keep `top1Rate = null` when the
        // aggregated top1 is 0, so the UI shows "—" instead of 0% while the
        // first 7-10 daily-crawls bootstrap (feedback_no_fake_values).
        const top1Raw = Number(r.top1);
        const top1Rate = games > 0 && top1Raw > 0 ? top1Raw / games : null;
        const pickRate = totalSlots > 0 ? games / totalSlots : null;

        return {
          apiName: r.api_name,
          games,
          avgPlacement,
          top4Rate,
          top1Rate,
          pickRate,
          topUsers,
          holders,
          ...(holdersCommon ? { holdersCommon } : {}),
        };
      });
    items.sort((a, b) => (a.avgPlacement ?? 9) - (b.avgPlacement ?? 9));

    const listResp = cachedJson({
      hasData: items.length > 0,
      filters: {
        region: filters.regionLabel,
        bucket: filters.bucketLabel,
        days: filters.days,
        requestedDays: filters.requestedDays,
        patch: filters.displayPatch,
        patchFilter: filters.patchFilter,
        patchStartDay: filters.patchStartDay,
        set: filters.setNumber,
        anchorOffsetDays: filters.anchorOffsetDays,
        // Vortags-Netz: Fenster der Zahlen; dataEnd bleibt E (wie Comp-Liste).
        startDay: servedNet ? servedNet.startDay : filters.startDay,
        endDay: servedNet ? servedNet.endDay : filters.endDay,
        dataEnd: filters.dataEnd,
        ...partialFields(filters),
      },
      patches,
      items,
    }, { cache: servedStale ? DEGRADED_CACHE_CONTROL : servedNet ? STATS_CACHE_CONTROL_FRESH : cacheControl });
    if (pre.fresh) listResp.headers.set('x-precomputed', '1');
    if (servedStale) listResp.headers.set(FALLBACK_HEADER, 'precomputed-stale');
    else if (servedNet) listResp.headers.set(FALLBACK_HEADER, LIST_NET_TAG);
    return listResp;
  } catch (e: any) {
    // Trifft v. a. Anfragen, die am Bundle vorbei live laufen: dann lieber
    // der Vorrat als eine leere Seite. Nie fuer den Publisher.
    if (fallbackFilters && !isSnapshotPublisher(request)) {
      const fb = await lookupFallbackSnapshot('items', 'items', fallbackFilters);
      if (fb) {
        console.error('[api/tft/items] Live fehlgeschlagen, Rueckfall', fb.tag, ':', e?.message ?? e);
        const resp = cachedJson(withDisplayPatch(fb.payload, fallbackFilters, await getAvailablePatches()), { cache: DEGRADED_CACHE_CONTROL });
        resp.headers.set(FALLBACK_HEADER, fb.tag);
        return resp;
      }
    }
    return NextResponse.json({ hasData: false, items: [], error: publicError('tft/items', e, 'stats_unavailable') }, { status: 502 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { CURRENT_SET } from '../../../lib/current-set';
import {
  resolveFilters,
  callRpc,
  getAvailablePatches,
  mergeJsonbCountArrays,
  mergeJsonbCountDicts,
  partialFields,
  rpcWindowArgs,
  type ResolvedFilters,
} from '../../../lib/tft-supabase-reader';
import { cachedJson, cacheControlForPatches, maybeRedirectByPatchAlias, DEGRADED_CACHE_CONTROL, STATS_CACHE_CONTROL_FRESH } from '../../../lib/api-cache';
import { DETAIL_NET_TAG, FALLBACK_HEADER, LIST_NET_TAG, lookupDetailLastGood, lookupFallbackSnapshot, pickCompFallback } from '../../../lib/snapshot-fallback';
import { snapshotFilterOpts, transitionCacheControl, withDisplayPatch } from '../../../lib/stats-patch-display';
import { isExcludedUnit, isExcludedItem, setContainsExcludedItem } from '../../../lib/tft-excluded';
import { lookupSnapshot, isSnapshotPublisher } from '../../../lib/snapshot-lookup';
import { lookupCompDetailSnapshot } from '../../../lib/comp-detail-snapshot';
import { detailUsageLine, type DetailUsageDiag } from '../../../lib/comps-detail-usage';
import { compTraitFamilyKey, parseClusterKey, parseFamilyKey } from '../../../lib/tft-cluster';
import { COMP_ROW_FLOOR, minorCompRow, parseCompTotals, planCompTotals, type CompTotals, type CompTotalsRow } from '../../../lib/tft-comp-minor-rows';
import { isFragmentTraitName } from '../../../lib/tft-classify-comp';
import { computeShares } from '../../../lib/tft-shares';
import {
  selectMergedFamilyMembers,
  mergeFamilyRows,
  familyKeyForMerge,
  applyAnchorMultiplicity,
} from '../../../lib/tft-comp-family-merge';
import { buildLevelOutcome } from '../../../lib/tft-comp-level-outcome';
import { sumPerfect, type CompPerfect, type CompPerfectSums } from '../../../lib/tft-comp-perfect';
import { boardGroupMembers, boardGroups } from '../../../lib/tft-comp-build-group';
import { applyCooccurrenceFilter, listBoard, loadChampionCostLookup, loadComponentCheck, serverBoardOptions, UNIT_TOP_ITEMS } from '../../../lib/tft-comp-list-units';
import { buildCompOutcome, outcomeHasData, type CompOutcomeRaw, type CompEmblemsRaw } from '../../../lib/tft-comp-outcome';
import { opponentsOf, remapMatchupRows, splitOpponents, type MatchupEdge } from '../../../lib/tft-comp-matchups';
import { compRepresentatives, fetchCompMatchups } from '../../../lib/tft-comp-matchups-server';
import {
  applyCompCatalog,
  catalogFallbackReason,
  compCatalogStateForFilters,
  compKeyOf,
  compPartOf,
  detailCatalogOf,
  listPayloadForState,
  membersOfComps,
  traitsOfFamilies,
  type CatalogFallbackReason,
  type CatalogState,
  type CompCatalogView,
} from '../../../lib/tft-comp-catalog-resolver';
import {
  COMP_LIST_MIN_GAMES,
  COMP_PRECOMPUTE_BUCKETS,
  isHeavyCompWindow,
  listKey,
  listNetWindows,
  precomputeCovers,
  precomputedEntryUsable,
  type DataWindow,
} from '../../../lib/snapshot-matrix';
import { publicError } from '../../../lib/public-error';

// C3 (2026-07-04): the snapshot publisher fetches this route per permutation;
// a heavy detoast perm (diamond_plus kr/asia/7d, ~22s) exceeds the Vercel Node
// default (~15s) → 504 → the publisher silently skips those keys, leaving the
// snapshot gap. 60s covers it, paired with the publisher's own 60s AbortController.
export const maxDuration = 60;

// Set-Nummer aus dem Cluster-Key. Riot hat die Praefix-Konvention pro Set
// gewechselt: TFT14_ / Set17_ / DA_18_ — der alte reine TFT<N>_-Match lieferte
// fuer JEDE Set-18-Comp null, womit carryCost (und damit die Reroll-/Tempo-
// Klassifikation) still ausfiel. Faellt auf CURRENT_SET zurueck, wenn der Key
// gar keine Set-Nummer traegt (DA_Juggernaut18-Form ohne _<N>_-Segment).
function setNumberFromClusterKey(key: string): number | null {
  const m = /^(?:TFT(\d+)|Set(\d+)|DA)_(?:(\d+)_)?/.exec(key);
  if (!m) return null;
  // DA_Juggernaut18 / DA_OceanSong19: Set-Nummer am Ende der Synergie-Kennung. Ohne
  // das hielte nach dem Wechsel jeder Set-18-Key fuer das neue Set (CURRENT_SET).
  const tail = m[1] || m[2] || m[3] ? null : /^DA_(?:[A-Za-z]+_)*?[A-Za-z]+?(\d+)(?=[_@]|$)/.exec(key);
  const n = m[1] || m[2] || m[3] || tail?.[1];
  return n ? Number(n) : CURRENT_SET;
}

// /api/tft/comps
// List view: returns aggregated comp clusters that match the filter set.
// Detail view (slug=…): looks up that specific cluster + its counter edges
//   from the comp-pair table.
// `source` param kept for backwards compatibility — only "data" is supported
// today; "editorial" stays as an empty list until that table exists.

const VALID_SOURCES = new Set(['data', 'editorial', 'all']);

// Vorab gerechnete Comp-Liste (Migration 0070, scripts/precompute-comp-windows.mjs).
// Region „alle" x breite Raenge dauert live 7-21 s und reisst die 8-s-Grenze
// der Besucher und die 20-s-Grenze des Publishers. Liefert null, wenn es fuer
// die Anfrage keinen passenden, frischen Eintrag gibt — dann rechnet die Route
// live wie bisher. Abschalten ueber die Daten: Zeilen in der Vorrats-Tabelle
// loeschen (dann rechnet die Route live), oder Code-Revert. Den Env-Schalter
// TFT_COMP_PRECOMPUTED_DISABLED gibt es seit 10.12.2026 nicht mehr.
const PRECOMPUTED_TIMEOUT_MS = 5000;
// Vorgerechnete Zeilen tragen je Comp nur die COMP_LIST_UNIT_SLOTS Units, die
// listBoard liest (scripts/lib/comp-list-trim.mjs). Nur einzeln durch listBoard
// schicken — nie mehrere Zeilen zusammenlegen (Familien, Varianten): dafuer
// fehlen die hinteren Units.
// Lese-Zustand des Vorrats (12.12.2026, fuer das Vortags-Netz): 'uncovered' =
// die Box rechnet dieses Fenster nicht; 'error' = Lesen gescheitert (dann kein
// weiterer Vorrats-Versuch, er waere nur Last); 'missing' = kein Eintrag mit
// Zeilen fuer genau dieses Fenster; 'found' = Eintrag da (frisch oder alt).
type PrecomputedStatus = 'uncovered' | 'error' | 'missing' | 'found';
type ListEntry = { last_day: string; window_end?: string | null; min_games: number; computed_at: string; comp_rows: CompRow[]; totals?: unknown };

function precomputedListKey(filters: Awaited<ReturnType<typeof resolveFilters>>) {
  // Region alle immer, West/Asien nur in den schweren Fenstern (Plan 2026-10-29).
  if (filters.setNumber == null || !precomputeCovers({
    regionLabel: filters.regionLabel,
    bucketLabel: filters.bucketLabel,
    requestedDays: filters.requestedDays,
    patchKey: filters.patchFilter ?? '',
  })) return null;
  const tiers = COMP_PRECOMPUTE_BUCKETS[filters.bucketLabel];
  // Nur wenn die Gruppe hier dieselben Raenge meint wie in der Rang-Datei —
  // sonst gehoert der Eintrag zu einer anderen Abfrage.
  if (!tiers || listKey(tiers) !== listKey(filters.buckets)) return null;
  return {
    p_patch_key: filters.patchFilter ?? '',
    p_set: filters.setNumber,
    p_regions_key: listKey(filters.regions),
    p_buckets_key: listKey(filters.buckets),
  };
}

// Volle Tage (0095): mit Endtag sucht die Abfrage den Eintrag genau dieses
// Fensters (window_end = Endtag). v2 (0130) liefert die Summen aller Zeilen
// mit; ohne die Migration die alte Funktion, die Summen kommen dann aus
// loadCompTotals.
async function fetchListEntry(args: Record<string, unknown>, timeoutMs: number): Promise<ListEntry | null> {
  const found = await callRpc<ListEntry[]>('get_tft_comp_list_precomputed_v2', args, timeoutMs)
    .catch(err => {
      if (!isMissingRpc(err)) throw err;
      return callRpc<ListEntry[]>('get_tft_comp_list_precomputed', args, timeoutMs);
    });
  return found?.[0] ?? null;
}

async function readPrecomputedList(
  filters: Awaited<ReturnType<typeof resolveFilters>>,
  latestDay: string | undefined,
  requestedMinGames: number,
  timeoutMs: number = PRECOMPUTED_TIMEOUT_MS,
): Promise<{ fresh: CompRow[] | null; stale: CompRow[] | null; totals: CompTotals | null; status: PrecomputedStatus }> {
  const key = precomputedListKey(filters);
  if (!key) return { fresh: null, stale: null, totals: null, status: 'uncovered' };
  try {
    const e = await fetchListEntry({ ...key, ...rpcWindowArgs(filters) }, timeoutMs);
    const rows = e && Array.isArray(e.comp_rows) && e.comp_rows.length > 0 ? e.comp_rows : null;
    const status: PrecomputedStatus = rows ? 'found' : 'missing';
    // Nicht mehr frisch, aber vorhanden: bleibt als Notreserve, falls die
    // Live-Abfrage gleich scheitert (naechtliche Vollauslastung der DB).
    if (!precomputedEntryUsable(e, { latestDay, endDay: filters.endDay, requestedMinGames, now: Date.now() })) return { fresh: null, stale: rows, totals: null, status };
    return { fresh: rows, stale: rows, totals: parseCompTotals(e?.totals), status };
  } catch (err) {
    console.error('[tft/comps] precomputed read failed, live fallback:', (err as Error).message);
    return { fresh: null, stale: null, totals: null, status: 'error' };
  }
}

/**
 * Vortags-Netz der Liste (12.12.2026, User: Liste von gestern statt leerer
 * Seite): derselbe Vorrat mit Endtag E−1, dann E−2 (listNetWindows). Erster
 * Treffer mit Zeilen gewinnt; nach einem Lesefehler kein weiterer Versuch.
 * Mindestspiele wie precomputedEntryUsable, aber ohne 72-h-Grenze — die
 * Fenster sind schon auf NET_MAX_AGE_DAYS begrenzt (logic-flow-critic).
 */
async function readPrecomputedNet(
  filters: Awaited<ReturnType<typeof resolveFilters>>,
  requestedMinGames: number,
): Promise<{ rows: CompRow[]; totals: CompTotals | null; window: DataWindow } | null> {
  const key = precomputedListKey(filters);
  if (!key) return null;
  const wins = listNetWindows({
    dataEnd: filters.dataEnd, endDay: filters.endDay, requestedDays: filters.requestedDays,
    patchFilter: filters.patchFilter, partialThrough: filters.partialThrough,
  });
  for (const w of wins) {
    let e: ListEntry | null;
    try {
      e = await fetchListEntry({ ...key, ...rpcWindowArgs(w) }, PRECOMPUTED_TIMEOUT_MS);
    } catch (err) {
      console.error('[tft/comps] Vortags-Netz nicht lesbar:', (err as Error).message);
      return null;
    }
    const rows = e && Array.isArray(e.comp_rows) && e.comp_rows.length > 0 ? e.comp_rows : null;
    if (rows && Number(e!.min_games) <= requestedMinGames) return { rows, totals: parseCompTotals(e!.totals), window: w };
  }
  return null;
}

// PostgREST meldet eine fehlende Funktion mit 404 / PGRST202.
const isMissingRpc = (err: unknown) => /HTTP 404|PGRST202/.test(String((err as Error)?.message ?? err));

// Spiele und Platzierungen ALLER Zeilen des Fensters, ab dem ersten Spiel.
// get_tft_comp_totals (0130) liefert sie als ein jsonb. Ohne die Migration
// for_diff — dessen Antwort kappt PostgREST bei 1000 Zeilen; eine gekappte
// Antwort ist keine Summe (null → die Liste zaehlt wie vor 0130).
const RPC_ROW_CAP = 1000;
async function loadCompTotals(filters: ResolvedFilters, timeoutMs?: number): Promise<CompTotals | null> {
  const args = {
    p_regions: filters.regions,
    p_buckets: filters.buckets,
    ...rpcWindowArgs(filters),
    p_patch: filters.patchFilter,
    p_set: filters.setNumber,
  };
  try {
    return parseCompTotals(await callRpc<unknown>('get_tft_comp_totals', args, timeoutMs));
  } catch (err) {
    if (!isMissingRpc(err)) throw err;
  }
  const rows = await callRpc<Array<CompTotalsRow & { participants?: number }>>('get_tft_comp_stats_for_diff', { ...args, p_min_games: 1 }, timeoutMs);
  if (!Array.isArray(rows) || rows.length >= RPC_ROW_CAP) return null;
  return { participants: Number(rows[0]?.participants) || 0, rows };
}

// Die Paar-Abfrage kennt keinen Rang und keinen Slug: der naechtliche
// Publisher holt fuer 1440 Detail-Seiten nur 12 verschiedene Ergebnisse,
// rechnete sie aber jedes Mal neu. Ergebnis je Abfrage 10 Minuten im Speicher
// der Instanz; gleichzeitige Anfragen teilen sich einen Aufruf. Fehler werden
// nicht gemerkt.
const PAIRS_MEMO_TTL_MS = 10 * 60_000;
const PAIRS_MEMO_MAX = 64;
// Besucher warten auf die Paare nur bis zu dieser Gesamtzeit der Anfrage.
const VISITOR_PAIRS_DEADLINE_MS = 30_000;

// Nicht kanonische Antworten (10.12.2026): Grund in x-metastats-fallback, wie
// die Rueckfall-Staende der Liste. Brett und Companion lesen die Kopfzeile und
// halten ihre Antwort dann ebenfalls kurz. Haltezeit je Grund und Auswahl bei
// mehreren Gruenden: COMP_FALLBACK_REASONS / pickCompFallback
// (snapshot-fallback.ts, 12.12.2026).
type CompFallbackReason = CatalogFallbackReason | 'no-pairs' | 'no-outcome' | 'no-emblems';
type CompFallbackArg = CompFallbackReason | null | readonly (CompFallbackReason | null)[];

function pickFallback(reason: CompFallbackArg) {
  return pickCompFallback(typeof reason === 'string' || reason === null ? [reason] : reason);
}

function fallbackCache(reason: CompFallbackArg, normal: string): string {
  const { hold } = pickFallback(reason);
  return hold === 'short' ? STATS_CACHE_CONTROL_FRESH : hold === 'degraded' ? DEGRADED_CACHE_CONTROL : normal;
}

function fallbackJson(data: unknown, reason: CompFallbackArg, normal: string) {
  const { header } = pickFallback(reason);
  const resp = cachedJson(data, { cache: fallbackCache(reason, normal) });
  if (header) resp.headers.set(FALLBACK_HEADER, header);
  return resp;
}
const pairsMemo = new Map<string, { at: number; rows: Promise<CompPairRow[]> }>();
function compPairsMemo(args: Record<string, unknown>, timeoutMs = 20000): Promise<CompPairRow[]> {
  const key = JSON.stringify(args);
  const now = Date.now();
  const cached = pairsMemo.get(key);
  if (cached && now - cached.at < PAIRS_MEMO_TTL_MS) return cached.rows;
  const rows = callRpc<CompPairRow[]>('get_tft_comp_pairs', args, timeoutMs);
  rows.catch(() => { if (pairsMemo.get(key)?.rows === rows) pairsMemo.delete(key); });
  pairsMemo.set(key, { at: now, rows });
  if (pairsMemo.size > PAIRS_MEMO_MAX) {
    for (const [k, v] of pairsMemo) if (now - v.at >= PAIRS_MEMO_TTL_MS) pairsMemo.delete(k);
    while (pairsMemo.size > PAIRS_MEMO_MAX) pairsMemo.delete(pairsMemo.keys().next().value!);
  }
  return rows;
}

// perfect_* (Migration 0102): nur an Katalog-Tagen, sonst null (tft-comp-perfect.ts).
interface CompRow extends CompPerfectSums {
  cluster_key: string;
  games: number;
  sum_placement: number;
  top4: number;
  top1: number;
  sum_level: number;
  sum_last_round: number;
  sum_players_eliminated: number;
  sum_gold_left: number;
  participants: number;
  typical_units_merged: any[][];
  typical_augments_merged: any[][];
  carry_items_merged: any[][];
  last_round_dist_merged: any[] | null;
  top4_by_round_merged: any[] | null;
  level_dist_merged: any[] | null;
  level_sum_last_round_merged: any[] | null;
  // W3-A: jsonb-agg of per-day carry_star_dist objects. Each daily row ships
  // { "1": {games, sumPlacement, top4, top1}, "2": …, "3": … } — array-merge
  // sums per star key here in the API.
  carry_star_dist_merged: any[] | null;
  // W4-B: jsonb-agg of per-day contested_dist objects. Same shape as
  // carry_star_dist but keys are contested-level (1=solo, 2=one rival, 3=2+).
  contested_dist_merged: any[] | null;
  // { bucket: { games, sum_placement } } from migration 0017 — for Skill-Cap.
  bucket_breakdown: Record<string, { games: number; sum_placement: number }> | null;
}

interface CompPairRow {
  a_key: string;
  b_key: string;
  games: number;
  a_better: number;
}

interface CounterEdge {
  opponent: string;   // cluster_key of the other comp
  games: number;
  winRate: number;    // this comp's win-rate vs `opponent` (0–1)
}

// Varianten-Knopf, gleiche Form wie /api/tft/comps/variants.
interface CompVariant {
  clusterKey: string;
  slug: string;
  games: number;
  avgPlacement: number;
  top4Rate: number;
  top1Rate: number;
  carryStar: number;
  augmentSlug: string | null;
  secondary: string | null;
  belowThreshold: boolean;
  // Perfekt getroffen (nur Katalog-Comps, null ohne bewertete Spiele).
  perfect?: CompPerfect | null;
  // Zusammengelegte Comp: der Knopf steht fuer diese Teil-Comp.
  partKey?: string;
  // Alle Kennungen, die der Knopf zaehlt (alte Links auf eine davon).
  members?: string[];
}

// Zusammengelegte Comp (User 31.10.2026: „bei der Comp Detailansicht die Werte
// individuell"): ein Knopf je Teil-Comp ab 30 Spielen, ohne 5-%-Huerde — gerade
// die kleine Endstufe soll ihre eigenen Werte zeigen. Kennung = meistgespielte
// Zeile der Teil-Comp, die genaue Ansicht legt dann alle ihre Zeilen zusammen.
function compPartVariants(rows: CompRow[], partOf: (key: string) => string | null): CompVariant[] {
  const byPart = new Map<string, CompRow[]>();
  for (const r of rows) {
    const part = partOf(r.cluster_key);
    if (!part) continue;
    if (!byPart.has(part)) byPart.set(part, []);
    byPart.get(part)!.push(r);
  }
  const out: CompVariant[] = [];
  for (const [partKey, list] of byPart) {
    const sum = (k: 'games' | 'sum_placement' | 'top4' | 'top1') => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    const games = sum('games');
    if (games < 30) continue;
    const anchor = [...list].sort((a, b) => Number(b.games) - Number(a.games))[0];
    out.push({
      clusterKey: anchor.cluster_key,
      slug: anchor.cluster_key,
      games,
      avgPlacement: sum('sum_placement') / games,
      top4Rate: sum('top4') / games,
      top1Rate: sum('top1') / games,
      carryStar: 0,
      augmentSlug: null,
      secondary: null,
      belowThreshold: false,
      perfect: sumPerfect(list),
      partKey,
      members: list.map(r => r.cluster_key),
    });
  }
  return out.sort((a, b) => b.games - a.games);
}

// Optionen fuer boardGroups: dieselben Bretter und Grenzen wie die Liste.
function boardOptionsFor(set: number) {
  return serverBoardOptions<CompRow>({
    keyOf: r => r.cluster_key,
    gamesOf: r => Number(r.games) || 0,
    unitDaysOf: r => r.typical_units_merged,
    set,
  });
}

// Varianten einer Katalog-Comp: dieselben Gruppen wie die Unterzeilen der Liste
// (boardGroups, nur Zeilen, die auch die Liste mit Brett zeigt). Sichtbar ab 30
// Spielen und 5 % der Comp, hoechstens 6, meistgespielte zuerst. Die Knopf-Zahlen
// summieren sich so zur Comp (bis auf die weggelassenen kleinen Gruppen).
function compVariants(rows: CompRow[], set: number): CompVariant[] {
  const groups = boardGroups(rows, boardOptionsFor(set));
  const total = rows.reduce((s, r) => s + (Number(r.games) || 0), 0);
  const out: CompVariant[] = [];
  for (const { rows: g, boardRows } of groups) {
    const anchor = boardRows[0];
    const parts = parseClusterKey(anchor.cluster_key);
    if (!parts) continue;
    const sum = (k: 'games' | 'sum_placement' | 'top4' | 'top1') => g.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    const games = sum('games');
    if (games < 30 || games < 0.05 * total) continue;
    out.push({
      clusterKey: anchor.cluster_key,
      slug: anchor.cluster_key,
      games,
      avgPlacement: sum('sum_placement') / games,
      top4Rate: sum('top4') / games,
      top1Rate: sum('top1') / games,
      carryStar: parts.carryStar,
      augmentSlug: parts.augmentSlug,
      secondary: parts.secondary,
      belowThreshold: false,
      perfect: sumPerfect(g),
      members: g.map(r => r.cluster_key),
    });
  }
  return out.sort((a, b) => b.games - a.games).slice(0, 6);
}

// Duenne Huelle: misst den Detailpfad (comps-detail-usage.ts) und schreibt je
// Abruf eine Protokollzeile. route.ts darf nur HTTP-Methoden exportieren,
// darum bleibt handle() intern. Publisher nie (sein Lauf ist kein Besuch).
export async function GET(request: NextRequest) {
  const diag: DetailUsageDiag = {};
  const t0 = Date.now();
  const res = await handle(request, diag);
  const params = new URL(request.url).searchParams;
  // Jeder Detail-Abruf, auch wenn er vor dem Detailpfad scheitert oder
  // umgeleitet wird (dann snap/cat „-“).
  if (params.get('slug') && !isSnapshotPublisher(request)) {
    try {
      console.info(detailUsageLine({
        params,
        headers: request.headers,
        status: res.status,
        snapshotTag: res.headers.get('x-snapshot'),
        fallbackTag: res.headers.get(FALLBACK_HEADER),
        ms: Date.now() - t0,
        diag,
      }));
    } catch { /* eine Protokollzeile kostet nie die Antwort */ }
  }
  return res;
}

async function handle(request: NextRequest, diag: DetailUsageDiag) {
  const startedAt = Date.now();
  const { searchParams } = new URL(request.url);
  const sourceRaw = (searchParams.get('source') || 'data').toLowerCase();
  const source = VALID_SOURCES.has(sourceRaw) ? sourceRaw : 'data';
  const slug = searchParams.get('slug');
  // minGames-Default skaliert mit dem Tagesfenster: 70 Games/Tag, gecappt bei
  // 14 Tagen (max 980). Heißt: Last Day ≥70, 3 Days ≥210, 7 Days ≥490, 14 Days
  // ≥980. Filtert verrauschte Sub-Cluster mit nur 1-2 Spielen/Tag raus, ohne
  // dass etablierte Comps verschwinden. User-Override via ?minGames= bleibt
  // möglich (z.B. Debug-Views oder explorative Filter).
  const requestedDaysForMin = Math.max(1, Math.min(14, parseInt(searchParams.get('days') || '3', 10)));
  const defaultMinGames = 70 * requestedDaysForMin;
  const minGamesParam = searchParams.get('minGames');
  const minGames = minGamesParam != null
    ? Math.min(100000, Math.max(0, parseInt(minGamesParam, 10)))
    : defaultMinGames;
  // Ohne ?minGames passt sich die Schwelle an die Datenmenge an: bei kleinen
  // Stichproben (Challenger, eine Region) blieben mit 70/Tag sonst nur eine
  // Handvoll Comps uebrig. Wirksam = max(30, min(Default, 0,2 % der Spieler-
  // partien)). Der Publisher holt genau diese Antwort ohne ?minGames
  // (Snapshot-Key mg0); der alte Key mit fester Schwelle ist nur Rueckfall.
  const adaptiveMin = minGamesParam == null;
  const ADAPTIVE_FLOOR = COMP_ROW_FLOOR;
  const ADAPTIVE_SHARE = 0.002;
  const adaptiveMinFor = (participants: number) =>
    Math.max(ADAPTIVE_FLOOR, Math.min(defaultMinGames, Math.round(ADAPTIVE_SHARE * participants)));
  const effectiveMinFor = (participants: number) => adaptiveMin ? adaptiveMinFor(participants) : minGames;
  // Die angepasste Schwelle entscheidet nur, welche Zeile ihr eigenes Brett zeigt.
  // Gelistet wird eine Comp ab 100 Spielen (User 02.12.2026), gezaehlt ab dem ersten.
  const listMin = adaptiveMin ? COMP_LIST_MIN_GAMES : minGames;

  const publisher = isSnapshotPublisher(request);
  // Letzter gespeicherter Stand derselben Anfrage, falls die Live-Abfrage
  // gleich scheitert (gesetzt im Listen-Pfad).
  let fallback: { payload: unknown; tag: string } | null = null;
  // Netz der Liste (snapshot-fallback.ts), falls oben kein Stand passte.
  let netFilters: ResolvedFilters | null = null;
  let netCatalog: CatalogState = { view: null, failed: false };
  // Netz der Detailseite (snapshot-fallback.ts lookupDetailLastGood): parallel
  // zur Live-Rechnung gestartet, gelesen nur, wenn sie scheitert.
  let detailNet: Promise<{ payload: unknown; snapshotTag: string } | null> | null = null;

  try {
    // Plan E — Per-Patch-Cache-Key. Lade die patches einmalig vorne und
    // redirecte ?patch=current|previous auf den konkreten Patch-String, damit
    // der Edge-Cache patch-spezifisch buckets statt einen langen 6h-Eintrag
    // unter dem Alias zu halten der bei Patch-Wechsel stale wird. Der Aufruf
    // ist gratis: resolveFilters() unten ruft `getAvailablePatches()` eh auf
    // und die Funktion cached process-weit für 6h (siehe _patchCache).
    let patches = await getAvailablePatches();
    const redirect = maybeRedirectByPatchAlias(request, patches);
    if (redirect) return redirect;

    const filters = await resolveFilters(searchParams, { publisher });
    if (!slug && source === 'data') netFilters = filters;
    // resolveFilters laedt die Liste neu, wenn das Manifest schon einen neueren
    // Patch kennt — dieselbe Liste in die Antwort.
    patches = await getAvailablePatches();
    // Plan B — Patch-Changed-Boost: in den ersten 4h nach Patch-Drop liefere
    // ein 5min-TTL statt 6h, damit das thin Pre-Patch-Sample nicht 6h lang
    // den Cache prägt. Hilfsfunktion liest patches[0].first_day. Ebenso kurz
    // in der Uebergangszeit nach einem Patchwechsel (transitionCacheControl).
    const cacheControl = transitionCacheControl(cacheControlForPatches(patches), filters);

    // Detail view: full metrics (death-curve, comp-DNA, matchups) for the one
    // matched cluster only. These are heavy per row — entropy, variance and
    // several jsonb-dict merges — and the list never reads them, so we don't
    // compute them for every cluster (see baseComp vs enrichComp below).
    // The full RPC aggregates all 7 jsonb columns; only the detail path needs
    // the 4 detail-only ones, so the list path below uses the lean variant.
    if (slug) {
      // Detail-Snapshot-Fast-Path (Phase 2 2026-06-21): wenn der Slug zu den
      // Top-N-Family-Anchors gehoert + Default-Filter-Achsen, liefert ein
      // Vercel-Blob das Aggregat in ~150ms statt 8-20s RPC. variant=exact
      // skipt Snapshot (kein Pre-Render). Architect+perf-critic-Verdict siehe
      // reference_tft_comp_detail_snapshot.md.
      const detailVariantMode = searchParams.get('variant') === 'exact' ? 'exact' : 'family';
      // Comp-Katalog (null = klassisch): die Seite zaehlt dann alle Spiele der
      // Comp zusammen, mit derselben Zuordnung wie die Liste. Familien ohne
      // Comp erscheinen dort nicht, also auch hier keine Daten.
      const catT0 = Date.now();
      const catState = await compCatalogStateForFilters(filters, { fresh: publisher });
      const catalog = catState.view;
      diag.catMs = Date.now() - catT0;
      diag.cat = catalog
        ? (catalog.mergeFailed ? 'merge-failed' : catalog.lastGoodAgeMs != null ? 'last-good' : 'ok')
        : (catState.failed ? 'failed' : 'none');
      // Live gebaute Antworten: kurz am Rand, wenn der Katalog-Stand nicht
      // kanonisch ist (10.12.2026; vorher 6 h + 24 h fuer klassisch gerechnete
      // Zahlen waehrend einer DB-Stoerung).
      const detailReason = catalogFallbackReason(catState);
      const compKey = catalog ? compKeyOf(catalog, slug) : null;
      if (catalog && !compKey) {
        diag.noData = 'no-comp';
        return fallbackJson({ filters, hasData: false, comp: null }, detailReason, cacheControl);
      }
      const compCtx: { view: CompCatalogView; key: string } | null = catalog && compKey ? { view: catalog, key: compKey } : null;
      // Vorrat je Familie (E2) mit Rueckfall auf den Slug-Schluessel, dieselbe
      // Funktion wie OG-Bild und Startdaten der Seite (comp-detail-snapshot.ts).
      const snapSkip = detailVariantMode === 'exact' || source === 'editorial'
        || isSnapshotPublisher(request);
      const detailHit = await lookupCompDetailSnapshot({
        ...snapshotFilterOpts(filters),
        minGames,
        slug,
        skip: snapSkip,
        catalog: compCtx ? detailCatalogOf(compCtx.view, compCtx.key) : null,
      });
      diag.snap = snapSkip ? 'skip' : detailHit ? 'hit' : 'miss';
      if (detailHit) {
        const resp = cachedJson(withDisplayPatch(detailHit.payload, filters, patches), { cache: cacheControl });
        resp.headers.set('x-snapshot', detailHit.tag);
        return resp;
      }

      // Detail-RPC: aggregiert ALLE 7 jsonb-Spalten + sucht im Result auch
      // nach sameCore-Family-Members → cold easily 5-15 s. Per-RPC Timeout
      // 20 s (code-analyzer-Verdict 2026-06-21) — Default-8 s killt sonst
      // Detail-Pages mit AbortError → hasData:false.
      //
      // Gegner (counters) kommen seit 0092 aus get_tft_comp_matchups und
      // brauchen die Familien der Comp — die Abfrage laeuft deshalb nach
      // dieser hier, parallel zu outcome/emblems. Die alte Paar-Abfrage nur
      // noch als Rueckfall, solange das Fenster keine neuen Tage hat.
      // Trait-Prefix (Migration 0060): die RPC lieferte bis 2026-08-18 fuer
      // EINEN Slug alle Cluster mit allen sieben jsonb-Spalten — gemessen
      // 100,70 MB / 11,9 s fuer all/7d, live 16,7 s gegen einen 20-s-DB-Deckel,
      // und damit 92 von 240 Detail-Snapshots auf 502. Gebraucht werden nur die
      // Family-Geschwister (`<trait>__<carry>`) und der sameCore-Fallback
      // (gleicher Trait, gleicher Carry) — beide liegen unter demselben Trait.
      // Carry-genau ginge nicht als Prefix, weil das Level im Key davor steht.
      // Die exakte Family-Auswahl bleibt unten in JS; SQL filtert nur grob vor.
      //
      // Lesbare Adressen (L2) fragen mit der Familien-Kennung `<trait>__<carry>`
      // (tft-comp-path.ts). Ohne ableitbaren Trait keine Abfrage: ohne Praefix
      // laese die RPC alle Cluster mit allen Spalten (s. o.) und fande nichts.
      const familySlug = parseFamilyKey(slug);
      const detailTrait = (familySlug ?? parseClusterKey(slug))?.trait ?? null;
      if (!detailTrait && !compCtx) {
        diag.noData = 'no-trait';
        return fallbackJson({ filters, hasData: false, comp: null }, detailReason, cacheControl);
      }
      // Netz (Welle 1, 11.12.2026): letzter gespeicherter Stand derselben Comp,
      // ≤ 2 Tage aelter. Nur Besucher, Familien-Ansicht, Daten-Quelle; die
      // Antwort traegt schon die Patchliste dieser Anfrage.
      if (!publisher && detailVariantMode === 'family' && source === 'data') {
        detailNet = lookupDetailLastGood({
          ...snapshotFilterOpts(filters),
          minGames,
          slug,
          catalog: compCtx ? detailCatalogOf(compCtx.view, compCtx.key) : null,
          catalogFailed: catState.failed,
        }).then(hit => hit ? { payload: withDisplayPatch(hit.payload, filters, patches), snapshotTag: hit.snapshotTag } : null)
          .catch(() => null);
      }
      // Katalog-Modus: alle Familien der Comp, auch unter fremden Traits
      // (fest zugeordnete Familien). Traits als billiger Vorfilter, die
      // Familien als genaue Auswahl (Migration 0100) — Adaptor·Aphelios mit
      // 25 Familien gemessen 18,1 MB / 6,9 s statt 107 MB nur ueber Traits.
      // _v2 (0135) fasst jede Zeile schon in der Datenbank zusammen: die alte
      // Fassung lieferte die rohen Tageszeilen (Ø 17,7 MB je Aufruf, 13.12.)
      // und liess Supabase im Morgenlauf erstarren. Rueckweg: Name zurueck auf
      // 'get_tft_comp_stats' (bleibt bis mind. 21.12.2026 bestehen).
      const compFams = compCtx ? membersOfComps(compCtx.view, [compCtx.key]) : null;
      const rows = await callRpc<CompRow[]>('get_tft_comp_stats_v2', {
        p_regions: filters.regions,
        p_buckets: filters.buckets,
        ...rpcWindowArgs(filters),
        p_patch: filters.patchFilter,
        p_set: filters.setNumber,
        // Katalog-Modus: jedes Spiel der Comp zaehlt, die Schwelle gilt der Summe
        // (unten). Klassisch bleibt sie je Zeile — ein klassischer Tag hat ab dem
        // ersten Spiel bis zu 168 Schluessel je Comp.
        p_min_games: compCtx ? 1 : minGames,
        ...(compFams
          ? { p_cluster_traits: traitsOfFamilies(compFams), p_cluster_families: compFams }
          : { p_cluster_prefix: `${detailTrait}@` }),
      }, 20000);
      const participants = rows[0]?.participants || 0;
      const byGames = (a: CompRow, b: CompRow) => Number(b.games) - Number(a.games);
      // Zeilen der Comp; Anker = meistgespielte Zeile der namensgebenden
      // Familie (Seitentitel und Carry kommen aus seinem cluster_key), ohne
      // eigene Zeile die meistgespielte der Comp.
      const compRows = compCtx
        ? rows.filter(r => !isFragmentTraitClusterKey(r.cluster_key) && compKeyOf(compCtx.view, r.cluster_key) === compCtx.key).sort(byGames)
        : null;
      if (compRows && compRows.reduce((s, r) => s + Number(r.games), 0) < minGames) {
        diag.noData = 'too-few';
        return fallbackJson({ filters, hasData: false, comp: null }, detailReason, cacheControl);
      }
      const compAnchor = compRows
        ? compRows.find(r => familyKeyForMerge(r.cluster_key) === compCtx!.key) ?? compRows[0] ?? null
        : null;
      // Familien-Kennung: die meistgespielte Zeile der Familie ist der Anker
      // (dieselbe Wahl wie mergeFamilyRows), der Familien-Modus unten legt die
      // uebrigen dazu; ?variant=exact zeigt genau diese Zeile.
      let row = compRows
        ? compRows.find(r => r.cluster_key === slug) ?? compAnchor ?? undefined
        : familySlug
        ? rows
          .filter(r => familyKeyForMerge(r.cluster_key) === slug)
          .sort((a, b) => Number(b.games) - Number(a.games))[0]
        : rows.find(r => r.cluster_key === slug);
      let aliasedFrom: string | null = null;
      // Core-Comp Consolidation: 1-3 unit / activation-level Varianten einer
      // Comp sind keine eigenständigen Comps (User-Vorgabe). Wenn der exakte
      // slug im aktuellen Window keine Daten hat, suchen wir nach Geschwistern
      // mit identischem Trait-Root UND Carry — also `<trait>@<x>_<carry>` für
      // alle x — und nehmen den mit den meisten Games. Der Fallback gilt nur
      // wenn die ähnliche Variante ≥ 50 Spiele hat; sonst echt "noch keine
      // Daten" und nicht aufdrängen. Im Katalog-Modus nicht: dort gilt schon
      // die ganze Comp.
      if (!row && !compRows) {
        const m = /^(.+)@(\d+)_(.+)$/.exec(slug);
        if (m) {
          const sameCore = rows
            .filter(r => {
              const rm = /^(.+)@(\d+)_(.+)$/.exec(r.cluster_key);
              return rm && rm[1] === m[1] && rm[3] === m[3] && Number(r.games) >= 50;
            })
            .sort((a, b) => Number(b.games) - Number(a.games));
          if (sameCore.length > 0) {
            row = sameCore[0];
            aliasedFrom = slug;
          }
        }
      }
      if (!row) {
        diag.noData = 'no-row';
        return fallbackJson({ filters, hasData: false, comp: null }, detailReason, cacheControl);
      }
      // Stale Fragment-Trait-Mega-Cluster aus pre-Fix-Daten ausblenden — siehe
      // isFragmentTraitClusterKey-Kommentar unten.
      if (isFragmentTraitClusterKey(row.cluster_key)) {
        diag.noData = 'fragment';
        return fallbackJson({ filters, hasData: false, comp: null }, detailReason, cacheControl);
      }
      // Family-Mode (Default): mergt alle Sub-Cluster derselben Family-Identität
      // (= compFamilyKey + ~aug) zu einem Aggregat. Behebt das Listing↔Detail-
      // Mismatch wo Listing eine Family-Card mit Sum-Games zeigt, Detail aber
      // nur den meistgespielten Sub-Cluster (data-skeptic-Phase-1-Finding F4).
      // ?variant=exact = Opt-Out, zeigt die alte Single-Sub-Cluster-Sicht.
      const variantMode = searchParams.get('variant') === 'exact' ? 'exact' : 'family';
      let mergedRow = row;
      let aliasedFromFamily: { anchorSlug: string; mergedFrom: string[] } | null = null;
      let familySlugs: string[] = [row.cluster_key];
      let levelOutcome: ReturnType<typeof buildLevelOutcome> | null = null;
      // Anker-Row des Family-Merges (games-staerkster Sub-Cluster) — wird unten
      // fuer die Unit-Multiplizitaet gebraucht, siehe applyAnchorMultiplicity.
      let familyAnchor: CompRow | null = null;
      let mergedFamilyKeys: string[] = [familyKeyForMerge(row.cluster_key)];
      // Zwei-Carry-Familien wie in der Liste zusammenlegen; entschieden wird
      // nur ueber Zeilen, die auch die Liste zeigt (Mindest-Spiele, keine
      // Fragment-Traits).
      const minForList = effectiveMinFor(Number(participants));
      // Knoepfe und genaue Ansicht: die Zeilen, die die Liste einzeln zeigt. Die
      // Summen zaehlen dagegen jede Zeile der Comp, wie in der Liste — fuer die
      // Bretter gaebe es sonst Knoepfe, die die Liste nicht kennt (Lunar@2,
      // Master+, 1 Tag, 67 Spiele bei Schwelle 70).
      const shownRowMin = adaptiveMinFor(Number(participants));
      // Varianten-Knoepfe im Katalog-Modus (aus den Zeilen hier, ohne eigene Abfrage).
      let variants: CompVariant[] | null = null;
      // Familien fuer den Varianten-Umschalter — auch in der genauen Ansicht
      // alle zusammengelegten, sonst schrumpft die Knopfreihe nach dem Klick.
      // Konter und Seitentitel bleiben bei mergedFamilyKeys (genau: eigene).
      let switchFamilies: string[];
      if (compRows && compAnchor && compCtx) {
        // Katalog-Modus: eine Comp, kein Zwei-Carry-Zusammenlegen (die Comps
        // des Katalogs sind schon die zusammengelegte Einheit). mergedFamilies
        // = alle klassischen Familien der Comp, namensgebende zuerst, dann nach
        // Spielen — Duelle, Vergleich, Companion und Vorrat lesen daraus.
        const famGames = new Map<string, number>();
        for (const r of compRows) {
          const f = familyKeyForMerge(r.cluster_key);
          famGames.set(f, (famGames.get(f) ?? 0) + Number(r.games));
        }
        mergedFamilyKeys = [compCtx.key, ...(compFams ?? []).filter(f => f !== compCtx.key)
          .sort((a, b) => (famGames.get(b) ?? 0) - (famGames.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0))];
        switchFamilies = [compCtx.key];
        const isMerged = compCtx.view.parts.has(compCtx.key);
        const boardSet = filters.setNumber ?? setNumberFromClusterKey(row.cluster_key) ?? CURRENT_SET;
        variants = isMerged
          ? compPartVariants(compRows, k => compPartOf(compCtx.view, k))
          : compVariants(compRows.filter(r => Number(r.games) >= shownRowMin), boardSet);
        if (variantMode === 'family') {
          const members = [compAnchor, ...compRows.filter(r => r !== compAnchor)];
          familySlugs = members.map(m => m.cluster_key);
          mergedRow = members[0];
          if (members.length > 1) {
            familyAnchor = compAnchor;
            // mergeFamilyRows nimmt den cluster_key der meistgespielten Zeile;
            // die kann aus einer fest zugeordneten Familie stammen.
            mergedRow = { ...mergeFamilyRows(members), cluster_key: compAnchor.cluster_key };
            aliasedFromFamily = { anchorSlug: row.cluster_key, mergedFrom: familySlugs };
            // Stufen nur aus Zeilen des namensgebenden Traits — andere Traits
            // haben andere Stufen.
            const keyTrait = parseFamilyKey(compCtx.key)?.trait;
            levelOutcome = buildLevelOutcome(members.filter(m => parseClusterKey(m.cluster_key)?.trait === keyTrait));
          }
        } else {
          // Genaue Ansicht = Gruppe innerhalb der Comp, dieselben Zeilen und
          // dieselbe Regel wie die Knoepfe (compVariants).
          // Zusammengelegte Comp: die ganze Teil-Comp, wie der Knopf sie zaehlt.
          const part = isMerged ? compPartOf(compCtx.view, row.cluster_key) : null;
          const groupKeys = part
            ? compRows.filter(r => compPartOf(compCtx.view, r.cluster_key) === part).map(r => r.cluster_key)
            : boardGroupMembers(compRows.filter(r => Number(r.games) >= shownRowMin), row.cluster_key, boardOptionsFor(boardSet));
          const members = compRows.filter(r => groupKeys.includes(r.cluster_key));
          mergedRow = members[0] ?? row;
          familySlugs = members.length > 0 ? members.map(m => m.cluster_key) : [row.cluster_key];
          if (members.length > 1) {
            familyAnchor = members[0];
            mergedRow = mergeFamilyRows(members);
          }
        }
      } else {
        const roleSet = filters.setNumber ?? setNumberFromClusterKey(row.cluster_key) ?? CURRENT_SET;
        const selection = selectMergedFamilyMembers(
          rows,
          row.cluster_key,
          listUnits,
          r => Number(r.games) >= minForList && !isFragmentTraitClusterKey(r.cluster_key),
          { set: roleSet, isComponent: loadComponentCheck(roleSet) },
        );
        switchFamilies = selection.familyKeys;
        if (variantMode === 'family') {
          const { members, familyKeys } = selection;
          mergedFamilyKeys = familyKeys;
          familySlugs = members.map(m => m.cluster_key);
          if (members.length > 1) {
            familyAnchor = members[0];
            mergedRow = mergeFamilyRows(members);
            aliasedFromFamily = {
              anchorSlug: row.cluster_key,
              mergedFrom: familySlugs,
            };
            // levelOutcome aus Family-Member-Rows (User-Entscheid 2026-06-21):
            // rekonstruiert Aktivierungs-Level-Splits, die durch den C-Merge in
            // der Card-Aggregat-Avg verschwinden. data-skeptic F3 KRITISCH.
            levelOutcome = buildLevelOutcome(members);
          }
        } else {
          // Genaue Ansicht = die Gruppe der Kennung (tft-comp-build-group.ts).
          // Dieselbe Regel wie die Knopf-Zahlen (variants-Route), sonst springt
          // die Spielzahl nach dem Klick. Zeilen unter minGames fehlen hier
          // (RPC-Schwelle) — der Knopf zaehlt sie mit, Abstand klein.
          const own = familyKeyForMerge(row.cluster_key);
          const groupKeys = boardGroupMembers(
            rows.filter(r => familyKeyForMerge(r.cluster_key) === own && !isFragmentTraitClusterKey(r.cluster_key)),
            row.cluster_key,
            boardOptionsFor(roleSet),
          );
          if (groupKeys.length > 1) {
            const members = rows
              .filter(r => groupKeys.includes(r.cluster_key))
              .sort((a, b) => Number(b.games) - Number(a.games));
            familyAnchor = members[0];
            mergedRow = mergeFamilyRows(members);
            familySlugs = members.map(m => m.cluster_key);
          }
        }
      }
      // Neue Bloecke (Migration 0078): Platzverteilung, Endlevel, Unit- und
      // Item-Wirkung. Eigene Abfrage mit eigenem Zeitlimit; Fehler oder
      // Zeitueberschreitung lassen die Seite unberuehrt (outcome = null). Die
      // Bloecke erscheinen ab 30 Spielen mit Ergebnis-Zeilen, auch wenn noch
      // nicht jeder Tag im Fenster welche hat — sie nennen ihre eigene
      // Spielzahl. Kein Nachrechnen alter Tage (Einzelspiel-Speicher hat eine
      // andere Spielermenge und keinen Rang).
      // Embleme der Comp (0091) in eigener, parallel laufender Abfrage: reisst
      // sie ihr Zeitlimit, bleiben die anderen Bloecke stehen und die Seite
      // nimmt den Uebergang aus den Items je Unit. Die Brett-Route holt sie mit
      // (Pflanzen, compBoardPlants); ?emblems=0 schickt heute kein Aufrufer.
      let outcome: ReturnType<typeof buildCompOutcome> | null = null;
      const outcomeArgs = {
        p_cluster_keys: familySlugs,
        p_regions: filters.regions,
        p_buckets: filters.buckets,
        ...rpcWindowArgs(filters),
        p_patch: filters.patchFilter,
        p_set: filters.setNumber,
      };
      // Der Publisher wartet laenger (15 s statt 8 s): sein Stand bedient einen
      // Tag lang jede Variante der Familie, ein gerissenes Zeitlimit hiesse
      // „ohne Ergebnis-Block" fuer alle (gemessen 15.10.: 27 von 120 Staenden
      // all/3d). Die Reserve bis maxDuration 60 haelt der Paar-Rueckfall unten.
      const partMs = publisher ? 15000 : 8000;
      // Pro-Vergleich (lean=pro, 10.12.2026): die Seite liest daraus nur Spiele,
      // Ø, Top 4 und Sieg (CompDetailClient). Ohne Ergebnis-Bloecke, Embleme,
      // Gegner und Vertreter — der Abruf ist nie vorgerechnet und lief bisher
      // mit allen Nebenabfragen gegen die Datenbank. Alte Adressen ohne lean
      // bekommen weiter die volle Antwort.
      const leanPro = searchParams.get('lean') === 'pro' && searchParams.get('bucket') === 'pro_pool';
      const none = Promise.resolve(null);
      const [oc, em, mu, rp] = await Promise.allSettled([
        leanPro ? none : callRpc<CompOutcomeRaw>('get_tft_comp_outcome', outcomeArgs, partMs),
        leanPro || searchParams.get('emblems') === '0'
          ? none
          : callRpc<CompEmblemsRaw>('get_tft_comp_emblems', outcomeArgs, partMs),
        leanPro ? none : fetchCompMatchups(filters, mergedFamilyKeys, null, partMs),
        leanPro ? none : compRepresentatives(filters, (compRows ?? rows).map(r => ({ clusterKey: r.cluster_key, games: Number(r.games) }))),
      ]);
      if (em.status === 'rejected') console.warn('[tft/comps] comp_emblems skipped:', (em.reason as Error)?.message);
      if (mu.status === 'rejected') console.warn('[tft/comps] comp_matchups skipped, old pairs:', (mu.reason as Error)?.message);
      if (oc.status === 'fulfilled') {
        const emblems = em.status === 'fulfilled' && em.value ? em.value : {};
        if (oc.value && outcomeHasData(oc.value)) outcome = buildCompOutcome({ ...oc.value, ...emblems });
      } else {
        console.warn('[tft/comps] comp_outcome skipped:', (oc.reason as Error)?.message);
      }
      // Gescheiterte Abfrage = nicht kanonisch (12.12.2026): 5 min statt 6 h,
      // sonst fehlt der Block bis zum naechsten Tag. Nie fuer den Herausgeber
      // (er erkennt Luecken am Inhalt, comps-detail-stock.mjs), nie wenn die
      // Abfrage gar nicht lief (lean=pro, emblems=0) oder leer zurueckkam.
      let outcomeReason: 'no-outcome' | 'no-emblems' | null = null;
      if (!publisher) {
        if (oc.status === 'rejected') outcomeReason = 'no-outcome';
        else if (em.status === 'rejected' && outcome) outcomeReason = 'no-emblems';
      }
      const comp = {
        ...baseComp(mergedRow, participants),
        ...enrichComp(mergedRow),
        // aliasedFrom (Legacy sameCore-Fallback) ist redundant wenn Family-Merge
        // greift — die Geschwister-Suche passiert dort schon. Nur exact-Mode
        // behält den alten Marker.
        aliasedFrom: variantMode === 'exact' ? aliasedFrom : null,
        aliasedFromFamily,
        levelOutcome,
        outcome,
        // Perfekt getroffen ueber die Zeilen des Kopfs (nicht in baseComp —
        // das baut auch die Listenzeilen). null ohne bewertete Spiele.
        perfect: sumPerfect([mergedRow]),
        variantMode,
        // Alle Familien (<trait>__<carry>), die hier zusammengelegt sind —
        // Seitentitel und Konter lesen daraus. Anker zuerst.
        mergedFamilies: mergedFamilyKeys,
        // Familien des Varianten-Umschalters, in beiden Ansichten alle
        // zusammengelegten (genaue Ansicht: mergedFamilies = nur die eigene).
        switchFamilies,
        // Katalog-Modus: Comp, Stand des Katalogs (Vorrat prueft ihn) und die
        // Varianten-Knoepfe, die sonst die variants-Route liefert.
        ...(compCtx ? { compKey: compCtx.key, catalogId: compCtx.view.id, variants } : {}),
      };

      // `multiplicity` kommt vom Anker statt vom Family-Mittel — Begruendung in
      // applyAnchorMultiplicity. Der Anker-Merge laeuft ueber dieselbe Funktion
      // wie in baseComp/enrichComp (kein zweiter Merge-Pfad), aber ohne
      // Cooccurrence-Filter: sonst verlieren Units das Feld nur deshalb, weil
      // sie es im Anker-Row nicht in die Top-Liste geschafft haben.
      if (familyAnchor) {
        const anchorUnits = mergeJsonbCountArrays(familyAnchor.typical_units_merged || [], 'characterId', 18);
        applyAnchorMultiplicity(comp.typicalUnits as Array<Record<string, any>>, anchorUnits);
        if (Array.isArray((comp as any).flexUnits)) {
          applyAnchorMultiplicity((comp as any).flexUnits as Array<Record<string, any>>, anchorUnits);
        }
      }

      // Gegner. Neuer Weg (0092): Familien-Duelle je Rang, Schwellen und
      // Reihenfolge aus tft-comp-matchups.ts (ab 100 Vergleichen, Abstand
      // ueber der Unsicherheit). Link-Ziel je Gegner-Familie ist ihr
      // meistgespielter cluster_key; Familien ohne Link-Ziel fallen weg.
      const matchups = mu.status === 'fulfilled' && mu.value && mu.value.days > 0 ? mu.value : null;
      let counters: { beats: CounterEdge[]; losesTo: CounterEdge[]; even: CounterEdge[]; source: 'matchups' | 'pairs' };
      // Gegner fehlen, weil die Paare scheiterten oder keine Zeit mehr blieb:
      // Antwort nur kurz am Rand, damit der Block bald wieder erscheint.
      let countersMissing = false;
      if (matchups) {
        const reps = rp.status === 'fulfilled' && rp.value ? rp.value : new Map<string, { key: string; games: number }>();
        const toCounters = (list: MatchupEdge[]): CounterEdge[] => list.flatMap(e => {
          const rep = reps.get(e.fam);
          return rep && !isFragmentTraitClusterKey(rep.key) ? [{ opponent: rep.key, games: e.games, winRate: e.rate }] : [];
        }).slice(0, 5);
        // Katalog-Modus: Gegner ebenfalls als Comps (Familien umgelegt, Paare
        // innerhalb derselben Comp fallen weg). Link-Ziel ist die Zeile der
        // namensgebenden Familie, deren Name die Gegnerliste zeigt.
        const split = compCtx
          ? splitOpponents(opponentsOf(remapMatchupRows(matchups.rows, f => compCtx.view.lookup.get(f)), [compCtx.key]))
          : splitOpponents(opponentsOf(matchups.rows, mergedFamilyKeys));
        counters = { beats: toCounters(split.strong), losesTo: toCounters(split.weak), even: toCounters(split.even), source: 'matchups' };
      } else {
        // Alter Weg, solange das Fenster keine neuen Tage hat (oder die neue
        // Abfrage scheitert): Paare ab 55/45 je Sub-Cluster.
        // Publisher: Detail 20 s + Teile 15 s + Paare 20 s + kalte Patch-Liste
        // laeg ueber maxDuration 60 (perf-critic 15.10.2026) — dann kaeme ein
        // 504 und der Publisher rechnete alles neu. Paare bekommen deshalb nur
        // die Restzeit bis 55 s; reicht sie nicht, gibt es keine. Der Stand
        // gilt dann als lueckenhaft und bekommt den zweiten Versuch
        // (scripts/lib/comps-detail-stock.mjs).
        // Besucher (10.12.2026): Paare nur bis 30 s Gesamtzeit, ein Fehler der
        // Paare wird keine Fehlerseite mehr (gemessen 09./10.12.: 16 Fehlerseiten
        // in 24 h, obwohl die Hauptzahlen fertig waren). Ohne Gegner blendet die
        // Seite den Block aus. Der Herausgeber scheitert weiter laut und
        // bekommt den zweiten Versuch.
        const pairsMs = Math.min(20000, (publisher ? 55_000 : VISITOR_PAIRS_DEADLINE_MS) - (Date.now() - startedAt));
        let pairs: CompPairRow[] = [];
        if (!leanPro && pairsMs >= 3000) {
          try {
            pairs = await compPairsMemo({
              p_regions: filters.regions,
              ...rpcWindowArgs(filters),
              p_patch: filters.patchFilter,
              p_set: filters.setNumber,
              p_min_games: 10,
            }, pairsMs);
          } catch (err) {
            if (publisher) throw err;
            console.warn('[tft/comps] comp_pairs skipped, ohne Gegner:', (err as Error)?.message ?? err);
            countersMissing = true;
          }
        } else if (!leanPro && !publisher) {
          countersMissing = true;
        }
        // Set-Lookup statt Linear-Scan (perf-critic F6) — bei großen Familien
        // (10-15 Sub-Cluster) und 500-2000 Pairs deutlich günstiger.
        // Katalog-Modus: die ganze Comp ist „eigen", auch in der genauen Ansicht.
        const familySet = new Set(compRows ? compRows.map(r => r.cluster_key) : familySlugs);
        const beats: CounterEdge[] = [];
        const losesTo: CounterEdge[] = [];
        const even: CounterEdge[] = [];
        for (const p of pairs) {
          const aInFamily = familySet.has(p.a_key);
          const bInFamily = familySet.has(p.b_key);
          if (!aInFamily && !bInFamily) continue;
          // Intra-Family-Pairs ausschließen — Meeple-Gnar @3*2 vs @3*3 ist kein
          // sinnvolles Matchup (gleiche Comp, andere Variante).
          if (aInFamily && bInFamily) continue;
          const opponent = aInFamily ? p.b_key : p.a_key;
          if (isFragmentTraitClusterKey(opponent)) continue;
          if (compCtx) {
            const oppComp = compKeyOf(compCtx.view, opponent);
            if (!oppComp || oppComp === compCtx.key) continue;
          }
          const aWinRate = p.games > 0 ? Number(p.a_better) / Number(p.games) : 0.5;
          const edge: CounterEdge = {
            opponent,
            games: Number(p.games),
            winRate: aInFamily ? aWinRate : 1 - aWinRate,
          };
          if (edge.winRate >= 0.55) beats.push(edge);
          else if (edge.winRate <= 0.45) losesTo.push(edge);
          else even.push(edge);   // 45–55% band — the near-even matchups
        }
        // Im Family-Mode: Opponent-Edges nach Opponent-Family-Key konsolidieren —
        // sonst sieht User dreimal "Mecha Fiora" mit unterschiedlichen Sub-
        // Cluster-Suffixen. Gewichteter Win-Rate (games-weighted) + Sum-Games.
        // Katalog-Modus: immer nach Gegner-Comp, Anker bevorzugt aus deren
        // namensgebender Familie (Name in der Gegnerliste).
        const consolidateByOpponentFamily = (edges: CounterEdge[]): CounterEdge[] => {
          if (variantMode !== 'family' && !compCtx) return edges;
          const map = new Map<string, { games: number; weightedWin: number; sampleKey: string; sampleRank: number }>();
          for (const e of edges) {
            const k = compCtx ? compKeyOf(compCtx.view, e.opponent) ?? familyKeyForMerge(e.opponent) : familyKeyForMerge(e.opponent);
            const rank = (compCtx && familyKeyForMerge(e.opponent) === k ? 1e12 : 0) + e.games;
            const cur = map.get(k);
            if (!cur) {
              map.set(k, { games: e.games, weightedWin: e.games * e.winRate, sampleKey: e.opponent, sampleRank: rank });
            } else {
              // Anker bleibt der games-stärkste Sub-Cluster für UI-Label-Wahl.
              if (rank > cur.sampleRank) { cur.sampleKey = e.opponent; cur.sampleRank = rank; }
              cur.games += e.games;
              cur.weightedWin += e.games * e.winRate;
            }
          }
          return [...map.entries()].map(([_k, v]) => ({
            opponent: v.sampleKey,
            games: v.games,
            winRate: v.games > 0 ? v.weightedWin / v.games : 0.5,
          }));
        };
        const beatsOut = consolidateByOpponentFamily(beats);
        const losesToOut = consolidateByOpponentFamily(losesTo);
        const evenOut = consolidateByOpponentFamily(even);
        beatsOut.sort((a, b) => b.winRate - a.winRate);
        losesToOut.sort((a, b) => a.winRate - b.winRate);
        // Even matchups ranked by sample size — the most-played coin-flips are
        // the most decision-relevant.
        evenOut.sort((a, b) => b.games - a.games);
        counters = { beats: beatsOut.slice(0, 5), losesTo: losesToOut.slice(0, 5), even: evenOut.slice(0, 5), source: 'pairs' };
      }

      // Ohne Gegner 10 s; mehrere Gruende → pickCompFallback.
      return fallbackJson(withDisplayPatch({
        filters,
        hasData: true,
        comp: { ...comp, counters, ...(leanPro ? { lean: true } : {}) },
      }, filters, patches), [detailReason, outcomeReason, countersMissing ? 'no-pairs' : null], cacheControl);
    }

    // List view: lean RPC — aggregates only the 3 jsonb columns the list
    // renders (typical_units / augments / carry_items), skipping the 4
    // detail-only jsonb_agg merges. Measured ~12x faster cold (1847ms→152ms)
    // since the heavy detail jsonb is never detoasted or aggregated here.
    //
    // Den Δ-Vergleich „vs Vorpatch" liefert seit 18.10.2026
    // /api/tft/patch-diff?full=1 (eigene Abfrage, usePatchDelta); ein altes
    // ?velocity= wird hier ignoriert.

    // Snapshot-Pfad: wenn das vorgerenderte Manifest einen passenden Eintrag
    // hat, liefern wir den Blob direkt. Spart den Supabase-RPC-Roundtrip + die
    // jsonb-Merges (Vercel-Blob fetch ~30-80ms vs. 150-3000ms RPC). Wir
    // überspringen den Snapshot bei source=editorial — das ist nicht im Bundle.
    // Comp-Katalog des Fensters (null = klassisch). Gilt fuer Vorrat und
    // Live-Weg gleich: jede Zeile bekommt ihre Comp (compKey).
    const catState = await compCatalogStateForFilters(filters, { fresh: publisher });
    const catalog = catState.view;
    netCatalog = catState;
    if (source === 'data') {
      const lookup = (mg: number) => lookupSnapshot('comps', {
        ...snapshotFilterOpts(filters),
        minGames: mg,
        skip: isSnapshotPublisher(request),
      });
      // Seit 2026-10-02 publiziert der Publisher die Liste ohne ?minGames
      // (Schluessel mg0) — der Payload ist dann genau die Besucher-Antwort mit
      // angepasster Schwelle. Bis zum ersten Lauf danach liegt nur der alte
      // Schluessel mit fester Schwelle im Manifest; der greift weiter mit der
      // Vollstaendigkeits-Pruefung unten.
      const autoHit = adaptiveMin ? await lookup(0) : null;
      const hit = autoHit ?? await lookup(minGames);
      // Guard (Code-Analyzer-Verdict 2026-06-21): nie einen Snapshot mit
      // hasData:false oder leerem comps-Array ausliefern. Sonst zeigt die
      // Listing-Page „Noch keine Daten" obwohl die Live-RPC frische Comps
      // hätte. Snapshot mit `hasData:true && comps.length > 0` ist Pflicht
      // für den Fast-Path.
      const payload = hit?.payload as { hasData?: boolean; comps?: { games?: number; pickRate?: number | null }[] } | undefined;
      // Das Bundle ist mit dem alten Default gefiltert. Wuerde die angepasste
      // Schwelle niedriger liegen, fehlen darin Comps → live rechnen.
      const sample = payload?.comps?.find(c => (c.pickRate ?? 0) > 0 && (c.games ?? 0) > 0);
      const snapParticipants = sample ? Number(sample.games) / Number(sample.pickRate) : 0;
      const snapshotComplete = !adaptiveMin || autoHit != null || effectiveMinFor(snapParticipants) >= minGames;
      if (hit && snapshotComplete && payload?.hasData && Array.isArray(payload.comps) && payload.comps.length > 0) {
        // Vorrat von vor dem Katalog (oder mit anderem Stand): Comp je Zeile
        // hier nachtragen — billig, die Zeilen selbst bleiben gleich.
        const listed = listPayloadForState(hit.payload as { comps?: unknown; catalogId?: string | null }, catState);
        const resp = fallbackJson(withDisplayPatch(listed.payload, filters, patches), catalogFallbackReason(catState, listed.canonical), cacheControl);
        resp.headers.set('x-snapshot', hit.tag);
        // Die Comps-Liste laedt die volle Liste zu ihren Startdaten mit deren
        // Stand nach (?sv=, useTftCompsData). Eigene Adresse je Stand, damit
        // keine aeltere Edge-Kopie die Zahlen zurueckspringen laesst. Kennt
        // diese Instanz einen anderen Stand (Manifest-Abgleich ≤ 5 min), die
        // Antwort nicht unter der Stand-Adresse zwischenspeichern.
        const sv = searchParams.get('sv');
        if (sv && sv !== hit.builtAt) {
          resp.headers.set('Cache-Control', 'no-store');
          resp.headers.set('Vercel-CDN-Cache-Control', 'no-store');
        }
        return resp;
      }
      // Gleicher Zeitraum, aber mit fester statt angepasster Schwelle: als
      // Antwort zweite Wahl, als Notreserve bei DB-Ausfall besser als nichts.
      if (hit && payload?.hasData && Array.isArray(payload.comps) && payload.comps.length > 0) {
        fallback = { payload: withDisplayPatch(listPayloadForState(hit.payload as { comps?: unknown; catalogId?: string | null }, catState).payload, filters, patches), tag: `snapshot:${hit.tag}` };
      }
    }

    // Der Publisher hat maxDuration = 60 und darf laenger warten als ein
    // Besucher: die schwerste Permutation (all/all/9d) liegt nach 0058 warm
    // bei 7,3-7,5 s, also direkt am 8-s-Default von callRpc. Kalt reisst sie
    // ihn. Nutzer bleiben bewusst bei 8 s — C1/C3 (521-Schutz auf 1-Core-
    // Compute) haengt daran, dass Besucher-Requests die DB nicht lange halten.
    // 25 s liegt ueber dem DB-Deckel (statement_timeout 20 s auf service_role,
    // Migration 0020), damit im Zweifel der sprechende PG-Fehler ankommt und
    // nicht ein nackter Abort.
    const publisherRpcTimeoutMs = isSnapshotPublisher(request) ? 25_000 : undefined;

    const listMinGames = adaptiveMin ? ADAPTIVE_FLOOR : minGames;
    let staleRows: CompRow[] | null = null;
    let servedStale = false;
    // Vortags-Netz (12.12.2026): Stand desselben Fensters mit Endtag E−1/E−2.
    // In einem Objekt, weil die Werte in den Promise-Rueckrufen gesetzt werden.
    const net: { status: PrecomputedStatus; tried: boolean; hit: Awaited<ReturnType<typeof readPrecomputedNet>> } = {
      status: 'uncovered', tried: false, hit: null,
    };
    const tryNet = async () => {
      if (net.tried || publisher || source !== 'data') return null;
      net.tried = true;
      net.hit = await readPrecomputedNet(filters, listMinGames);
      return net.hit;
    };
    // Kleine Zeilen in der Comp-Summe (tft-comp-minor-rows): jedes Spiel zaehlt,
    // die Schwelle gilt fuer die Comp. Die Live-Liste kommt weiter mit Schwelle je
    // Zeile (0083, Tempo); Spiele und Platzierungen ALLER Zeilen holt parallel die
    // schlanke Summen-Abfrage (keine Units/Items). Notschalter
    // COMP_LIST_MINOR_ROWS=0 → Antwort wie vor 0103.
    const minorWanted = source === 'data' && process.env.COMP_LIST_MINOR_ROWS !== '0'
      && (adaptiveMin || minGames > 1);
    let totalsLoad: Promise<CompTotals | null> | null = null;
    const startTotals = () => {
      if (!minorWanted || totalsLoad) return;
      totalsLoad = loadCompTotals(filters, publisherRpcTimeoutMs).catch((err: unknown) => {
        // Publisher: lieber scheitern als den Vorrat mit den alten Summen fuellen.
        if (publisher) throw err;
        console.error('[api/tft/comps] Kleine Zeilen nicht geladen, Summen ohne sie:', (err as Error)?.message ?? err);
        return null;
      });
      // Sofort als behandelt markieren: gewartet wird erst nach der Hauptliste
      // (unten). Scheitert die Nebenabfrage beim Publisher vorher, meldete Node
      // sonst eine unbehandelte Ablehnung (Sentry 29.10.2026). Das await unten
      // wirft unveraendert, der Publisher scheitert weiter laut.
      totalsLoad.catch(() => {});
    };
    let rowsComplete = false;
    const liveList = () => {
      startTotals();
      return callRpc<CompRow[]>('get_tft_comp_stats_list_v2', {
        p_regions: filters.regions,
        p_buckets: filters.buckets,
        ...rpcWindowArgs(filters),
        p_patch: filters.patchFilter,
        p_set: filters.setNumber,
        p_min_games: listMinGames,
        // Angepasste Schwelle schon in der Abfrage (Migration 0083): die teure
        // Zerlegung der Einheiten- und Item-Daten laeuft nur noch fuer Comps,
        // die der Filter unten behaelt. euw1/7 Tage/Diamant+ 12,7 s → 2,4 s.
        ...(adaptiveMin ? { p_min_share: ADAPTIVE_SHARE, p_min_cap: defaultMinGames } : {}),
      }, publisherRpcTimeoutMs);
    };

    // Vorab gerechnete Liste (Migration 0070) zuerst, sonst live.
      // _v2 (Migration 0058) merged die drei jsonb-Spalten SQL-seitig statt
      // pro Tages-Row einzeln zu liefern. Payload all/9d/all: 144,67 → 4,48 MB,
      // Laufzeit 19,6 → ~7,4 s warm. Aequivalenz gegen die alte RPC ueber 18
      // Permutationen belegt (Skalare, Unit-Felder, topItems, carryItems).
    // Rollback ist genau dieser eine Bezeichner — 0027 bleibt deployed.
    const rows = await (source === 'data'
      ? readPrecomputedList(filters, patches[0]?.last_day, listMinGames, publisher ? 25_000 : PRECOMPUTED_TIMEOUT_MS)
          .then(async r => {
            staleRows = r.stale;
            net.status = r.status;
            if (!r.fresh) {
              // Schweres Fenster ohne Tagesstand: gleich der Vortag statt
              // eines Live-Versuchs, der auf Supabase praktisch nie in 8 s
              // durchkommt und die DB dabei bis 20 s belastet (perf-critic +
              // logic-flow-critic 12.12.2026). Ohne Vortag live wie bisher.
              if (r.status === 'missing' && isHeavyCompWindow(filters.bucketLabel, filters.requestedDays)) {
                const hit = await tryNet();
                if (hit) { rowsComplete = true; return hit.rows; }
              }
              return liveList();
            }
            // Vorgerechnet: alle Zeilen ab COMP_ROW_FLOOR mit Brett, dazu die
            // Summen aller Zeilen. Eintraege von vor 0130 tragen keine Summen.
            rowsComplete = true;
            if (r.totals && minorWanted) totalsLoad = Promise.resolve(r.totals);
            else startTotals();
            return r.fresh;
          })
      : liveList()
    ).catch(async (err: unknown) => {
      // Notreserve nur fuer Besucher. Der Publisher muss scheitern, sonst
      // schriebe er alte Zahlen als neuen Stand in die Snapshots.
      if (publisher) throw err;
      if (staleRows) {
        console.error('[api/tft/comps] Live-Liste fehlgeschlagen, alte vorberechnete Liste:', (err as Error)?.message ?? err);
        servedStale = true;
        rowsComplete = true;
        return staleRows;
      }
      // Vortags-Netz: nur ohne Eintrag fuer E (nach einem Lesefehler nicht)
      // und nur, wenn kein gespeicherter Stand desselben Fensters bereitliegt.
      if (net.status === 'missing' && !fallback) {
        const hit = await tryNet();
        if (hit) {
          console.error('[api/tft/comps] Live-Liste fehlgeschlagen, Vortags-Netz', hit.window.endDay, ':', (err as Error)?.message ?? err);
          rowsComplete = true;
          return hit.rows;
        }
      }
      throw err;
    });

    // Vortags-Netz geliefert: Zeilen UND Summen gehoeren zum verschobenen
    // Fenster; nichts aus dem Fenster E dazumischen (Summen, Nachladen).
    const servedNet = net.hit;
    if (servedNet) console.warn('[api/tft/comps] Liste aus dem Vortags-Netz', servedNet.window.startDay, '..', servedNet.window.endDay);

    // Ohne vollen Treffer kennt nur die schlanke Abfrage die Teilnahmen. Alte
    // Notreserve: ihre Zeilen sind die einzige Quelle — frische Summen gehoeren
    // zu einem anderen Stand.
    const pendingTotals = (servedStale ? null
      : servedNet ? (minorWanted && servedNet.totals ? Promise.resolve(servedNet.totals) : null)
      : totalsLoad) as Promise<CompTotals | null> | null;
    const totals = pendingTotals ? await pendingTotals : null;
    const participants = rows[0]?.participants || totals?.participants || 0;
    const effectiveMinGames = effectiveMinFor(Number(participants));

    const groupOf = (key: string) => (isFragmentTraitClusterKey(key) ? null
      : catalog ? compKeyOf(catalog, key) : compTraitFamilyKey(key));
    const light: CompTotalsRow[] | null = !minorWanted ? null : totals?.rows ?? (rowsComplete ? rows : null);
    const plan = light
      ? planCompTotals(light, groupOf, { rowMin: effectiveMinGames, listMin, familyOf: compTraitFamilyKey })
      : null;
    const fillSet = new Set(plan?.fillKeys ?? []);
    // Brett der Comps, deren Zeilen alle unter der Schwelle liegen: genau diese
    // Zeilen voll nachladen (0103 p_cluster_keys), soweit die vorgerechnete Liste
    // sie nicht schon hat. Die alte Notreserve laedt nichts nach.
    const haveRow = new Set(rows.map(r => r.cluster_key));
    const missingFill = servedStale || servedNet ? [] : (plan?.fillKeys ?? []).filter(k => !haveRow.has(k));
    let fillRows: CompRow[] = [];
    if (missingFill.length > 0) {
      fillRows = await callRpc<CompRow[]>('get_tft_comp_stats_list_v2', {
        p_regions: filters.regions,
        p_buckets: filters.buckets,
        ...rpcWindowArgs(filters),
        p_patch: filters.patchFilter,
        p_set: filters.setNumber,
        p_min_games: 1,
        p_cluster_keys: missingFill,
      }, publisherRpcTimeoutMs).catch((err: unknown) => {
        if (publisher) throw err;
        console.error('[api/tft/comps] Bretter kleiner Comps nicht geladen:', (err as Error)?.message ?? err);
        return [];
      });
    }
    // Katalog-Modus: Comps unter der Listen-Schwelle fallen hier weg (Zeilen ohne
    // Comp bleiben, die Seite blendet sie aus). Klassisch legt erst die Seite
    // Zwei-Carry-Familien zusammen — dort bleibt jede volle Zeile stehen.
    const listedRow = (key: string) => {
      if (!catalog || !plan) return true;
      const g = groupOf(key);
      return g == null || plan.listed.has(g);
    };
    const fullRows = [
      ...rows.filter(r => Number(r.games) >= effectiveMinGames || fillSet.has(r.cluster_key)),
      ...fillRows.filter(r => fillSet.has(r.cluster_key) && !haveRow.has(r.cluster_key)),
    ].filter(r => listedRow(r.cluster_key));
    const shownAnchors = new Set(fullRows.map(r => r.cluster_key));

    const dataComps = applyCompCatalog(fullRows
      .filter(r => !isFragmentTraitClusterKey(r.cluster_key))
      .map(r => {
        const comp = baseComp(r, participants);
        const minor = shownAnchors.has(r.cluster_key) ? plan?.minorByAnchor.get(r.cluster_key) : undefined;
        return {
          ...comp,
          ...(fillSet.has(r.cluster_key) ? { listFill: true } : {}),
          ...(minor ? { minorRows: minor.map(m => minorCompRow(m, Number(participants))) } : {}),
        };
      }), catalog);
    dataComps.sort((a, b) => (a.avgPlacement ?? 9) - (b.avgPlacement ?? 9));

    const listReason = servedStale || servedNet ? null : catalogFallbackReason(catState);
    const listResp = cachedJson({
      hasData: dataComps.length > 0,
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
        // Vortags-Netz: das Fenster, aus dem die Zahlen stammen. dataEnd bleibt
        // E — die Detail-Links (&end=) und der Δ-Vergleich lesen es, und ihre
        // Vorraete passen nur zu E (logic-flow-critic 12.12.2026).
        startDay: servedNet ? servedNet.window.startDay : filters.startDay,
        endDay: servedNet ? servedNet.window.endDay : filters.endDay,
        dataEnd: filters.dataEnd,
        ...partialFields(filters),
      },
      patches,
      // Schwelle der Comp (gelistet ab) bzw. ohne Summen die Schwelle je Zeile.
      minGames: plan ? listMin : effectiveMinGames,
      // Gesetzt = die Schwelle gilt je Comp; kleine Zeilen ab diesem Wert
      // stecken als minorRows in den Summen (fehlt in Staenden vor 0103, 30 in
      // Staenden vor 0130, 1 = jedes Spiel zaehlt).
      ...(plan ? { rowMinGames: totals ? 1 : COMP_ROW_FLOOR } : {}),
      // Stand des Comp-Katalogs (null = klassisch). Vorrat-Leser erkennen
      // daran, ob die Zeilen schon ihre Comp tragen.
      catalogId: catalog?.id ?? null,
      source,
      comps: source === 'editorial' ? [] : dataComps,
    }, { cache: servedStale ? DEGRADED_CACHE_CONTROL : servedNet ? STATS_CACHE_CONTROL_FRESH : fallbackCache(listReason, cacheControl) });
    if (servedStale) listResp.headers.set(FALLBACK_HEADER, 'precomputed-stale');
    else if (servedNet) listResp.headers.set(FALLBACK_HEADER, LIST_NET_TAG);
    else if (listReason) listResp.headers.set(FALLBACK_HEADER, listReason);
    return listResp;
  } catch (e: any) {
    // Bei ausgelasteter DB lieber den letzten gespeicherten Stand zeigen als
    // eine leere Seite. Kurz gecacht, damit nach Erholung sofort wieder
    // frische Zahlen kommen; nie fuer den Publisher (siehe oben).
    if (!fallback && netFilters && !publisher) {
      const fb = await lookupFallbackSnapshot('comps', 'comps', netFilters);
      if (fb) {
        fallback = {
          payload: withDisplayPatch(listPayloadForState(fb.payload as { comps?: unknown; catalogId?: string | null }, netCatalog).payload, netFilters, await getAvailablePatches()),
          tag: fb.tag,
        };
      }
    }
    if (fallback && !publisher) {
      console.error('[api/tft/comps] Live fehlgeschlagen, Rueckfall', fallback.tag, ':', e?.message ?? e);
      const resp = cachedJson(fallback.payload, { cache: DEGRADED_CACHE_CONTROL });
      resp.headers.set(FALLBACK_HEADER, fallback.tag);
      return resp;
    }
    // Detailseite: dieselben Zahlen wie gestern statt einer leeren Seite. Normal
    // lange am Rand (5 min + 1 h): ein ≤ 2 Tage alter Stand derselben Comp ist
    // eine gueltige Antwort, und kurz gehalten traefe jeder Besucher wieder die
    // ueberlastete DB (perf-critic 11.12.).
    const net = detailNet && !publisher ? await detailNet : null;
    if (net) {
      console.error('[api/tft/comps] Detail live fehlgeschlagen, Netz', net.snapshotTag, ':', e?.message ?? e);
      const resp = cachedJson(net.payload, { cache: STATS_CACHE_CONTROL_FRESH });
      resp.headers.set(FALLBACK_HEADER, DETAIL_NET_TAG);
      return resp;
    }
    return NextResponse.json({ hasData: false, comps: [], error: publicError('tft/comps', e, 'stats_unavailable') }, { status: 502 });
  }
}

// Cooccurrence-Threshold (≥40 %): Hybrid-Edge-Case-Units rausfiltern, die nur
// in einer Minderheit der Cluster-Spiele auftauchen. Beheben das Symptom, dass
// z.B. Gnar in 30 % der Meeple-Corki-Spiele die Top-9 + irreführende Items
// bringt. Der Carry aus dem clusterKey bleibt IMMER drin. Dieser Post-Filter
// greift auch auf ALTE Snapshots, bevor der nächste Aggregator-Lauf neue
// Daten mit demselben Threshold auf der Source-Seite schreibt.
// Cluster-key field accessors — descriptive wrappers around the shared
// parseClusterKey helper in app/lib/tft-cluster.ts. Single source of truth
// for the cluster-key regex.
function carryFromClusterKey(key: string): string | null {
  return parseClusterKey(key)?.carry ?? null;
}
// Fragment-Trait-Cluster ausblenden. Der Test selbst lebt in
// tft-classify-comp.ts (Bundle-Ground-Truth + UniqueTrait-Regex als Fail-Safe)
// — hier NUR die Cluster-Key-Huelle, damit Read- und Write-Pfad nicht wieder
// auseinanderlaufen.
//
// Die Set-Nummer kommt aus dem Trait-Prefix, nicht aus CURRENT_SET: alte
// Snapshots und der Patch-Filter koennen Cluster aus einem frueheren Set
// liefern, und deren Fragment-Traits stehen nur im Bundle ihres eigenen Sets.
function isFragmentTraitClusterKey(key: string): boolean {
  const trait = parseClusterKey(key)?.trait;
  if (!trait) return false;
  const setFromTrait = /^TFT(\d+)_/.exec(trait);
  return isFragmentTraitName(trait, setFromTrait ? Number(setFromTrait[1]) : undefined);
}
function secondaryFromClusterKey(key: string): string | null {
  return parseClusterKey(key)?.secondary ?? null;
}
function carryStarFromClusterKey(key: string): number {
  return parseClusterKey(key)?.carryStar ?? 2;
}
function augmentSlugFromClusterKey(key: string): string | null {
  return parseClusterKey(key)?.augmentSlug ?? null;
}
// Das gezeigte Brett einer Zeile, Regel in tft-comp-list-units.ts.
function listUnits(r: CompRow) {
  return listBoard(r.typical_units_merged, Number(r.games) || 0, r.cluster_key).units;
}

// Lean per-comp shape — base stats + the unit/augment/carry tiles that the
// comp LIST (CompRow) and landing CompCard render. No derived metrics.
function baseComp(r: CompRow, participants: number) {
  const carry = carryFromClusterKey(r.cluster_key);
  const secondary = secondaryFromClusterKey(r.cluster_key);
  const games = Number(r.games) || 0;
  const board = listBoard(r.typical_units_merged, games, r.cluster_key);
  // Win/Top4 Share — comps sum to ~100% across rows (each match has exactly
  // one winner). computeShares returns null when the sample is below the
  // 500-match gate or the per-comp 20/30 top1/top4 floor.
  const shares = computeShares({
    top1: Number(r.top1),
    top4: Number(r.top4),
    participants: Number(participants),
  });
  return {
    source: 'data' as const,
    slug: r.cluster_key,
    clusterKey: r.cluster_key,
    games,
    avgPlacement: r.games > 0 ? Number(r.sum_placement) / Number(r.games) : null,
    top4Rate: r.games > 0 ? Number(r.top4) / Number(r.games) : null,
    top1Rate: r.games > 0 ? Number(r.top1) / Number(r.games) : null,
    pickRate: participants > 0 ? Number(r.games) / Number(participants) : null,
    winShare: shares.winShare,
    top4Share: shares.top4Share,
    avgLevel: r.games > 0 && r.sum_level ? Number(r.sum_level) / Number(r.games) : null,
    avgLastRound: r.games > 0 && r.sum_last_round ? Number(r.sum_last_round) / Number(r.games) : null,
    typicalUnits: board.units,
    restUnits: board.rest,
    typicalAugments: mergeJsonbCountArrays(r.typical_augments_merged || [], 'apiName', 6),
    carryItems: mergeCarryItems(r.carry_items_merged || []),
  };
}

// Detail-only derived metrics: Comp-DNA (flex / aggro / leveling / skill-cap)
// + the death-round histogram and survival→top4 curve. Heavy enough that we
// only run it for the single cluster a detail request asks for.
function enrichComp(r: CompRow) {
  const carry = carryFromClusterKey(r.cluster_key);
  const secondary = secondaryFromClusterKey(r.cluster_key);
  const games = Number(r.games) || 0;
  // mergeJsonbCountArrays mit topN=18 — Aggregator schreibt seit Flex-Patch
  // bis zu 18 Slots (Core 9 + bis zu 9 Flex-Tail). Core wird via Cooccurrence-
  // Filter wie bisher auf max 9 reduziert; die 10-18-Slots wandern in
  // flexUnits (separater Block weiter unten, ohne applyCooccurrenceFilter).
  const allUnitsMerged = mergeJsonbCountArrays(r.typical_units_merged || [], 'characterId', 18, [
    { field: 'topItems', innerKey: 'apiName', topN: UNIT_TOP_ITEMS },
  ])
    .filter(u => !isExcludedUnit((u as any).characterId))
    .map(u => {
      const topItems = Array.isArray((u as any).topItems)
        ? (u as any).topItems.filter((it: any) => !isExcludedItem(it?.apiName))
        : (u as any).topItems;
      return { ...u, topItems };
    });
  const typicalUnits = applyCooccurrenceFilter(
    allUnitsMerged.slice(0, 9) as Array<{ characterId: string; count: number } & Record<string, unknown>>,
    games,
    carry,
    secondary,
  );
  // Flex-Units (Detail-Page): Tail-Units außerhalb der Core-Liste mit
  // Pickrate ≥ 10 % UND ≥ 20 Picks. Win-Rate (Top1) wird in der UI erst ab
  // n ≥ 50 angezeigt (Binomial-σ ≈ 4.7 pp), Avg-Placement ab n ≥ 20.
  // Win-Rate-Nenner ist `gamesWithOutcome` (NICHT `gamesWithUnit`) — alte
  // Snapshot-Rows ohne Outcome-Felder zählen so nicht in die Rate (Phase-1-
  // Backfill-Mitigation, sonst systematische 0-Verzerrung).
  const coreIds = new Set(typicalUnits.map(u => (u as any).characterId));
  const flexUnits = allUnitsMerged
    .filter(u => !coreIds.has((u as any).characterId))
    .map(u => {
      const u2 = u as any;
      const pickN = Number(u2.gamesWithUnit ?? u2.count ?? 0);
      const outcomeN = Number(u2.gamesWithOutcome ?? 0);
      const top1 = Number(u2.top1 ?? 0);
      const top4 = Number(u2.top4 ?? 0);
      const sumPl = Number(u2.sumPlacement ?? 0);
      return {
        characterId: u2.characterId as string,
        pickrate: games > 0 ? pickN / games : 0,
        n: pickN,
        nOutcome: outcomeN,
        avgPlacement: outcomeN >= 20 && sumPl > 0 ? sumPl / outcomeN : null,
        top1Rate: outcomeN >= 50 ? top1 / outcomeN : null,
        top4Rate: outcomeN >= 30 ? top4 / outcomeN : null,
        topItems: Array.isArray(u2.topItems) ? u2.topItems : [],
      };
    })
    .filter(u => u.pickrate >= 0.10 && u.n >= 20)
    .sort((a, b) => b.pickrate - a.pickrate)
    .slice(0, 10);
  // „Mit Lux“ (User 31.10.2026): Spiele mit der Unit, auch wenn sie zu den
  // meistgespielten zaehlt. Zaehlt je Brett einmal (gamesWithOutcome, nicht
  // count); welche Units die Seite zeigt, entscheidet sie an den Kosten.
  const unitOutcomes = allUnitsMerged
    .map(unit => {
      const u = unit as typeof unit & { gamesWithOutcome?: number; top4?: number; top1?: number };
      const n = Number(u.gamesWithOutcome ?? 0);
      return {
        characterId: u.characterId,
        games: n,
        share: games > 0 ? n / games : 0,
        avgPlacement: n > 0 ? Number(u.sumPlacement ?? 0) / n : null,
        top4Rate: n > 0 ? Number(u.top4 ?? 0) / n : null,
        top1Rate: n > 0 ? Number(u.top1 ?? 0) / n : null,
      };
    })
    .filter(u => u.games >= 30 && u.share >= 0.10 && u.share < 0.90);
  // Board-Composition: jeder Unit-Slot bekommt eine Kategorie aus seiner
  // Cooccurrence-Quote in dieser Comp:
  //   Core   ≥ 75 % — fast immer Pflicht
  //   Flex   50-75 % — situativ
  //   Tech   40-50 % — gezielter Konter / spätes Game
  // Ersetzt die alte Shannon-Entropy-Metrik, die durch den 40 %-Cooccurrence-
  // Pre-Filter eh fast immer 0.9-1.0 lag und damit keine sinnvolle Auflösung
  // mehr lieferte.
  // Achtung: zaehlt Kopien (count). Die Anzeige (Comp-DNA, Comp-Liste) rechnet
  // Core/Flex selbst aus typicalUnits per coreFlexMap in tft-comp-roles.
  const boardComposition = (() => {
    if (games <= 0 || typicalUnits.length === 0) return null;
    let core = 0, flex = 0, tech = 0;
    const slots = typicalUnits.map(u => {
      const co = (u.count || 0) / games;
      let kind: 'core' | 'flex' | 'tech';
      if (co >= 0.75) { core++; kind = 'core'; }
      else if (co >= 0.50) { flex++; kind = 'flex'; }
      else { tech++; kind = 'tech'; }
      return {
        characterId: (u as any).characterId,
        count: (u as any).count,
        cooccurrence: co,
        kind,
      };
    });
    return { core, flex, tech, slots };
  })();
  // Aggro-Index (Sprint 2.1): kills per game.
  const aggroIndex = r.games > 0 && r.sum_players_eliminated
    ? Number(r.sum_players_eliminated) / Number(r.games)
    : null;
  // Comp-Eco: avg gold left when the game ended. Low = spent out / all-in,
  // high = over-econ'd (or died early sitting on gold). Backfills from the
  // next crawl — null on pre-0024 rows so the UI just hides it.
  const avgGoldLeft = r.games > 0 && r.sum_gold_left
    ? Number(r.sum_gold_left) / Number(r.games)
    : null;
  // Leveling-Tempo-Curves (Sprint 2.2): per-final-level distribution +
  // avg death-round per level.
  const lvlGames = mergeJsonbCountDicts(r.level_dist_merged || []);
  const lvlSumRound = mergeJsonbCountDicts(r.level_sum_last_round_merged || []);
  const totalLevelGames = Object.values(lvlGames).reduce((s, n) => s + n, 0);
  const levelingTempo = Object.keys(lvlGames)
    .map(k => Number(k))
    .filter(n => Number.isFinite(n) && n >= 1 && n <= 11)
    .sort((a, b) => a - b)
    .map(level => {
      const g = lvlGames[String(level)] || 0;
      const sumRound = lvlSumRound[String(level)] || 0;
      return {
        level,
        games: g,
        share: totalLevelGames > 0 ? g / totalLevelGames : null,
        avgLastRound: g > 0 ? sumRound / g : null,
      };
    });
  // Tempo-Klassifikation — Peak-Level + Carry-Cost + 3-Star-Anteil in
  // Abhängigkeit zueinander setzen. tempoMeta wird VOLLSTÄNDIG erst nach
  // carryStarOutcome zusammengebaut (s.u.); hier nur die Level-Peak-Vorstufe.
  const tempoPeak = (() => {
    if (levelingTempo.length === 0) return null;
    const sorted = [...levelingTempo].sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
    const peak = sorted[0];
    if (!peak || peak.share == null) return null;
    return {
      peakLevel: peak.level,
      peakShare: peak.share,
      avgEndStage: peak.avgLastRound,
    };
  })();
  // Skill-Cap-Index (Sprint 2.3): spread of avgPlacement across rank-buckets
  // (only buckets with ≥ 30 games). Higher = execution-dependent.
  const buckets = r.bucket_breakdown || {};
  const bucketAvgs: { bucket: string; games: number; avgPlacement: number }[] = [];
  for (const [bk, v] of Object.entries(buckets)) {
    // ≥ 30 wie MIN_GAMES_PER_OUTCOME_CARD (2026-10-10, vorher 20: ±1 Platz Zufallsfehler).
    if (!v || (v as any).games < 30) continue;
    const games = Number((v as any).games);
    const sumP = Number((v as any).sum_placement);
    bucketAvgs.push({ bucket: bk, games, avgPlacement: sumP / games });
  }
  let skillCapIndex: number | null = null;
  let skillCapBuckets: typeof bucketAvgs = [];
  let skillCapCategory: 'consistent' | 'moderate' | 'high' | null = null;
  if (bucketAvgs.length >= 2) {
    const min = Math.min(...bucketAvgs.map(b => b.avgPlacement));
    const max = Math.max(...bucketAvgs.map(b => b.avgPlacement));
    skillCapIndex = max - min;
    skillCapCategory = skillCapIndex < 0.3 ? 'consistent'
      : skillCapIndex < 0.6 ? 'moderate'
      : 'high';
    skillCapBuckets = bucketAvgs.sort((a, b) => {
      const order = ['challenger','grandmaster','master','grandmaster_plus','master_plus','diamond','diamond_plus','emerald','emerald_plus','platinum','platinum_plus','gold','silver','bronze','iron','all','pro_pool'];
      return order.indexOf(a.bucket) - order.indexOf(b.bucket);
    });
  }
  // Death-round histogram + survival→top4 conditional.
  const roundGames = mergeJsonbCountDicts(r.last_round_dist_merged || []);
  const roundTop4 = mergeJsonbCountDicts(r.top4_by_round_merged || []);
  const totalGames = Number(r.games) || 0;
  const totalTop4 = Number(r.top4) || 0;
  const roundsSorted = Object.keys(roundGames)
    .map(k => Number(k))
    .filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  const roundHistogram = roundsSorted.map(round => ({
    round,
    games: roundGames[String(round)] || 0,
    top4: roundTop4[String(round)] || 0,
  }));
  // Survival curve: at each round r, P(top4 | last_round ≥ r).
  let cumGames = totalGames;
  let cumTop4 = totalTop4;
  const survivalToTop4 = roundsSorted.map(round => {
    const point = {
      round,
      atLeast: cumGames,
      top4Rate: cumGames > 0 ? cumTop4 / cumGames : null,
    } as { round: number; atLeast: number; top4Rate: number | null };
    cumGames -= (roundGames[String(round)] || 0);
    cumTop4 -= (roundTop4[String(round)] || 0);
    return point;
  });
  // Death-Story: Drei abgeleitete KPIs + 4-Phasen-Aggregation aus dem
  // 27-Round-Histogramm, damit die Detail-Page eine verständliche Story
  // statt einer dichten Composed-Chart zeigen kann.
  //
  // Stage-Round-Mapping (TFT-Konvention):
  //   Stage 1: rounds 1-3 (PvE) · Stage 2: 4-10 · Stage 3: 11-17
  //   Stage 4: 18-24 · Stage 5: 25-31 · Stage 6: 32-38 · Stage 7: 39-45
  //   Stage 8+: 46+
  //
  // Phase-Buckets:
  //   early = Stages 1-3 (round ≤ 17) — pre-level-7
  //   mid   = Stage 4   (18-24)       — Lvl 7-8 inflection
  //   late  = Stages 5-6 (25-38)       — Lvl 8-9 cap
  //   end   = Stage 7+ (≥ 39)          — top-2 fight
  const roundToPhase = (round: number): 'early' | 'mid' | 'late' | 'end' =>
    round <= 17 ? 'early' : round <= 24 ? 'mid' : round <= 38 ? 'late' : 'end';
  const phaseEndRound = { early: 17, mid: 24, late: 38, end: 99 } as const;
  type DeathPhase = 'early' | 'mid' | 'late' | 'end';
  const phaseAgg: Record<DeathPhase, { games: number; top4: number }> = {
    early: { games: 0, top4: 0 }, mid: { games: 0, top4: 0 },
    late: { games: 0, top4: 0 }, end: { games: 0, top4: 0 },
  };
  for (const h of roundHistogram) {
    const p = roundToPhase(h.round);
    phaseAgg[p].games += h.games;
    phaseAgg[p].top4 += h.top4;
  }
  // Cumulative survival at each round — re-derive separately from survivalToTop4
  // (which mutates cumGames in its build loop).
  const cumByRound = new Map<number, { atLeast: number; top4Rate: number | null }>();
  for (const s of survivalToTop4) {
    cumByRound.set(s.round, { atLeast: s.atLeast, top4Rate: s.top4Rate });
  }
  const survivalAt = (cutoff: number): { atLeast: number; top4Rate: number | null } | null => {
    // Größtes round ≤ cutoff aus den vorhandenen rounds nehmen.
    let best: { atLeast: number; top4Rate: number | null } | null = null;
    for (const round of roundsSorted) {
      if (round > cutoff) break;
      const v = cumByRound.get(round);
      if (v) best = v;
    }
    return best;
  };
  const phaseBreakdown = (['early', 'mid', 'late', 'end'] as DeathPhase[]).map(phase => {
    const pd = phaseAgg[phase];
    const survAfter = phase === 'end' ? null : survivalAt(phaseEndRound[phase] + 1);
    return {
      phase,
      games: pd.games,
      share: totalGames > 0 ? pd.games / totalGames : 0,
      top4InPhase: pd.games > 0 ? pd.top4 / pd.games : null,
      cumTop4AfterPhase: survAfter?.top4Rate ?? null,
      survivorsAfterPhase: survAfter?.atLeast ?? null,
    };
  });
  // Most-common death round = bin mit max games.
  const mostCommonEntry = roundHistogram.reduce<{ round: number; games: number; top4: number } | null>(
    (max, p) => p.games > (max?.games ?? 0) ? p : max, null,
  );
  const mostCommonRound = mostCommonEntry ? {
    round: mostCommonEntry.round,
    games: mostCommonEntry.games,
    share: totalGames > 0 ? mostCommonEntry.games / totalGames : 0,
    phase: roundToPhase(mostCommonEntry.round),
    top4Rate: mostCommonEntry.games > 0 ? mostCommonEntry.top4 / mostCommonEntry.games : null,
  } : null;
  // Top-4-Schwelle: erste round mit cum-Top-4-Rate ≥ 50 %.
  const top4ThresholdEntry = survivalToTop4.find(p => p.top4Rate != null && p.top4Rate >= 0.5) ?? null;
  // Stable: erste round mit cum-Top-4-Rate ≥ 90 %.
  const stableEntry = survivalToTop4.find(p => p.top4Rate != null && p.top4Rate >= 0.9) ?? null;
  const deathStory = {
    mostCommonRound,
    top4ThresholdRound: top4ThresholdEntry ? {
      round: top4ThresholdEntry.round,
      top4Rate: top4ThresholdEntry.top4Rate,
      atLeast: top4ThresholdEntry.atLeast,
      share: totalGames > 0 ? top4ThresholdEntry.atLeast / totalGames : 0,
    } : null,
    stableRound: stableEntry ? {
      round: stableEntry.round,
      top4Rate: stableEntry.top4Rate,
      atLeast: stableEntry.atLeast,
      share: totalGames > 0 ? stableEntry.atLeast / totalGames : 0,
    } : null,
    phaseBreakdown,
  };
  // W3-A: Carry-Star outcome — merge the per-day jsonb dicts into a per-star
  // summary (games, avgPlacement, top4Rate, top1Rate). Reroll comps show
  // dramatically better numbers at 3★ than at 2★; pros use the gap to decide
  // whether to slow-roll a level or push 8.
  const carryStarOutcome: { star: number; games: number; avgPlacement: number | null; top4Rate: number | null; top1Rate: number | null }[] = [];
  const csMerged: Record<string, { games: number; sumPlacement: number; top4: number; top1: number }> = {};
  for (const dayDict of (r.carry_star_dist_merged || [])) {
    if (!dayDict || typeof dayDict !== 'object' || Array.isArray(dayDict)) continue;
    for (const [star, e] of Object.entries(dayDict as Record<string, any>)) {
      if (!e || typeof e !== 'object') continue;
      const cur = csMerged[star] || { games: 0, sumPlacement: 0, top4: 0, top1: 0 };
      cur.games += Number(e.games ?? 0);
      cur.sumPlacement += Number(e.sumPlacement ?? e.sum_placement ?? 0);
      cur.top4 += Number(e.top4 ?? 0);
      cur.top1 += Number(e.top1 ?? 0);
      csMerged[star] = cur;
    }
  }
  for (const star of [1, 2, 3]) {
    const e = csMerged[String(star)];
    if (!e || e.games === 0) continue;
    carryStarOutcome.push({
      star,
      games: e.games,
      avgPlacement: e.sumPlacement / e.games,
      top4Rate: e.top4 / e.games,
      top1Rate: e.top1 / e.games,
    });
  }
  // Tempo-Vollkomposition: Peak-Level × Carry-Cost × 3-Star-Anteil. Die
  // ursprüngliche Heuristik "peak ≤ 7 = reroll" war zu naiv — ein 4-Cost-Push
  // mit Peak Lvl 7 wäre fälschlich Reroll geworden, ein 3-Cost-Reroll mit
  // Peak Lvl 6 (durch Pool-Kollision) auch.
  //
  // Riot Shop-Odds-Reroll-Tische:
  //   1-Cost  Reroll → Lvl 5  (75 % Pool)
  //   2-Cost  Reroll → Lvl 6  (50 % Pool)
  //   3-Cost  Reroll → Lvl 7  (40 % Pool)
  //   4-/5-Cost → kein Reroll (auf 9/10 cappen)
  //
  // Entscheidungsbaum:
  //   1. Wenn ≥40 % der Spiele 3-Star-Carry erreichen → klares Reroll-Signal,
  //      egal welcher Peak (Spieler hat genug investiert für die 3-Star).
  //   2. Sonst: Peak-Level mit Cost in Beziehung setzen.
  const tempoMeta = (() => {
    if (!tempoPeak) return null;
    const peakLevel = tempoPeak.peakLevel;
    const setNumber = setNumberFromClusterKey(r.cluster_key);
    const carryCost = setNumber != null
      ? loadChampionCostLookup(setNumber).get(carry || '') ?? null
      : null;
    const carryStar = carryStarFromClusterKey(r.cluster_key);
    const totalStarGames = carryStarOutcome.reduce((s, e) => s + e.games, 0);
    const threeStarShare = totalStarGames > 0
      ? (carryStarOutcome.find(e => e.star === 3)?.games ?? 0) / totalStarGames
      : 0;
    let category: 'reroll' | 'standard' | 'fast9' | 'capout';
    let rerollCost: number | null = null;
    // 3-Star-Sub-Cluster: per Definition Reroll-Variante, egal wie der Peak
    // aussieht — der Cluster trennt 3-Star-Boards explizit von 2-Star-Push.
    if (carryStar === 3 && carryCost != null && carryCost <= 3) {
      category = 'reroll';
      rerollCost = carryCost;
    } else if (threeStarShare >= 0.4 && carryCost != null && carryCost <= 3) {
      category = 'reroll';
      rerollCost = carryCost;
    } else if (peakLevel <= 5 && carryCost === 1) {
      category = 'reroll';
      rerollCost = 1;
    } else if (peakLevel === 6 && carryCost != null && carryCost <= 2) {
      category = 'reroll';
      rerollCost = carryCost;
    } else if (peakLevel === 7 && carryCost === 3) {
      category = 'reroll';
      rerollCost = 3;
    } else if (peakLevel <= 7) {
      category = 'standard';
    } else if (peakLevel === 8) {
      category = 'standard';
    } else if (peakLevel === 9) {
      category = 'fast9';
    } else {
      category = 'capout';
    }
    return {
      category,
      peakLevel,
      peakShare: tempoPeak.peakShare,
      avgEndStage: tempoPeak.avgEndStage,
      rerollCost,
      carryCost,
      carryStar,
      threeStarShare,
    };
  })();
  // W4-B: Contested-Distribution — per "how many lobby players forced this
  // comp" bucket {games, sumPlacement, top4, top1}. Solo = 1, one rival = 2,
  // 2+ rivals = 3 (capped to keep the UI from listing a long tail).
  const contestedOutcome: { contested: number; games: number; avgPlacement: number | null; top4Rate: number | null; top1Rate: number | null }[] = [];
  const cnMerged: Record<string, { games: number; sumPlacement: number; top4: number; top1: number }> = {};
  for (const dayDict of (r.contested_dist_merged || [])) {
    if (!dayDict || typeof dayDict !== 'object' || Array.isArray(dayDict)) continue;
    for (const [level, e] of Object.entries(dayDict as Record<string, any>)) {
      if (!e || typeof e !== 'object') continue;
      const cur = cnMerged[level] || { games: 0, sumPlacement: 0, top4: 0, top1: 0 };
      cur.games += Number(e.games ?? 0);
      cur.sumPlacement += Number(e.sumPlacement ?? e.sum_placement ?? 0);
      cur.top4 += Number(e.top4 ?? 0);
      cur.top1 += Number(e.top1 ?? 0);
      cnMerged[level] = cur;
    }
  }
  for (const lvl of [1, 2, 3]) {
    const e = cnMerged[String(lvl)];
    if (!e || e.games === 0) continue;
    contestedOutcome.push({
      contested: lvl,
      games: e.games,
      avgPlacement: e.sumPlacement / e.games,
      top4Rate: e.top4 / e.games,
      top1Rate: e.top1 / e.games,
    });
  }
  return {
    roundHistogram,
    survivalToTop4,
    aggroIndex,
    // Mathematischer Lobby-Durchschnitt für players_eliminated: 7 Mitspieler
    // verteilt auf 8 Plätze = 0.875 Eliminations pro Spieler im Schnitt.
    // Frontend zeigt das als Referenz, damit der 1.30-Wert nicht ohne Anker
    // dasteht.
    aggroLobbyAverage: 0.875,
    avgGoldLeft,
    deathStory,
    levelingTempo,
    tempoMeta,
    skillCapIndex,
    skillCapBuckets,
    skillCapCategory,
    boardComposition,
    flexUnits,
    unitOutcomes,
    carryStarOutcome,
    contestedOutcome,
  };
}

// Merge per-day carry-items lists ([{items:[…], count}, …]) into a single
// top-N by count. Key on the sorted-tuple representation of the items list.
// Sets, die ein excluded Item enthalten (z.B. Thief's Gloves), fliegen ganz
// raus — der Build ist dann mehr Zufalls-Snapshot als "Top-Build".
function mergeCarryItems(arrays: any[]): { items: string[]; count: number }[] {
  const map = new Map<string, { items: string[]; count: number }>();
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      const items = Array.isArray(e?.items) ? [...e.items].sort() : [];
      if (items.length === 0) continue;
      if (setContainsExcludedItem(items)) continue;
      const key = items.join('|');
      const cur = map.get(key) || { items, count: 0 };
      cur.count += Number(e.count ?? 0);
      map.set(key, cur);
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 3);
}

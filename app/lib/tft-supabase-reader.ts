// Server-side reader for the Supabase-backed TFT daily stats. Wraps the
// Postgres RPC functions in supabase/migrations/0002_tft_stats_rpcs.sql with
// the filter parameter expansion the API routes need (region groups, bucket
// groups, patch resolution from "current"/"previous" to the actual string).
//
// All RPC calls use the service role key — this code runs on the server only.

import { ACTIVE_REGIONS, ACTIVE_REGIONS_WEST, ACTIVE_REGIONS_ASIA } from './active-regions';
import { CURRENT_SET } from './current-set';
import { TFT_RANK_GROUPS, tftStatsBucket } from './rank-groups';
import { TFT_DEFAULT_BUCKET } from './tft-tier-bucket';
import {
  PATCH_MIN_GAMES, establishedPatches, listWindowDays,
  META_PULSE_COMPLETE_LOOKBACK_DAYS, META_PULSE_COMPLETE_SETTLE_MS, previousPatchOf, type CrawlMetaDayRow,
  fullDayComplete, dataWindow, addDays, transitionDataPatch, patchFilterCoversWindow, partialDayFor,
} from './snapshot-matrix';
import { loadManifestWindow, peekManifestCurrent, type ManifestWindow } from './snapshot-lookup';
import { parseBoundedInt, parsePatch } from './query-params';

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// Re-exports unter alten Namen — Konsumenten aus den Stats-APIs greifen
// historisch auf ALL_REGIONS/WEST_REGIONS/ASIA_REGIONS zu. Single-Source liegt
// in app/lib/active-regions.ts (synchron mit scripts/lib/active-regions.mjs).
export const ALL_REGIONS = [...ACTIVE_REGIONS];
export const WEST_REGIONS = [...ACTIVE_REGIONS_WEST];
export const ASIA_REGIONS = [...ACTIVE_REGIONS_ASIA];

export const REGION_GROUPS: Record<string, string[]> = {
  all: ALL_REGIONS,
  west: WEST_REGIONS,
  asia: ASIA_REGIONS,
};

export const ALL_BUCKETS = [
  'bronze', 'silver', 'gold', 'platinum', 'emerald',
  'diamond', 'master', 'grandmaster', 'challenger',
];
export const BUCKET_GROUPS: Record<string, string[]> = {
  all: ALL_BUCKETS,
  // Alle X+-Gruppen (Grandmaster+ … Platinum+) kommen aus der gemeinsamen
  // Rang-Datei (LoL + TFT gleich, app/lib/rank-groups.ts).
  ...TFT_RANK_GROUPS,
  // diamond_plus = diamond + master_plus tiers (steht jetzt in TFT_RANK_GROUPS). War vor 2026-06-25
  // ein BUG: snapshot-matrix.ts hatte `diamond_plus` in PRIMARY_BUCKETS, aber
  // BUCKET_GROUPS hatte keinen Eintrag → expandBuckets() fiel zu ['diamond_plus']
  // durch → matched 0 Rows in tft_daily_comp_stats (kein `bucket='diamond_plus'`-
  // Row existiert in der DB) → 36 Permutationen schrieben hasData:false und
  // wurden als skipped behandelt → 502-Symptom bei Live-API-Calls auf
  // diamond_plus-Filter. Multi-Review 2026-06-25 (perf-critic F8 + data-skeptic
  // F8) konvergent. DB-Probe verifiziert: aggregiert = 16410 rows, 1097 clusters,
  // 719k games über 7d Set 17 → substantielle Daten verfügbar.
  diamond_plus: ['diamond', 'master', 'grandmaster', 'challenger'],
  // pro_pool is a synthetic bucket: rows are written by the aggregator
  // alongside tier-bucket rows when a TFT pro participated in the match.
  // Exposed as an identity group so callers can pass bucket=pro_pool and
  // get the Pro-only slice without naming convention awareness.
  pro_pool: ['pro_pool'],
};

export interface ResolvedFilters {
  regions: string[];     // exact platform routings, expanded from groups
  buckets: string[];     // exact bucket names
  days: number;          // 1-7 — already bumped to cover stale-data lag
  requestedDays: number; // 1-7 — raw user choice, pre-bump (use for Δ-windows)
  // patch (Daten-Patch): der konkrete Patch-String, mit dem gerechnet wird —
  //   Cache-Key, Snapshot-Key und Patch-Zeile des Fensters. Bei ?patch=current
  //   sonst `patches[0].patch`; in der Uebergangszeit nach einem Patchwechsel
  //   der Patch des Manifests (transitionDataPatch), bis der Publisher den
  //   neuen Stand abgelegt hat.
  // displayPatch: der Patch, den die Seite nennt — immer der neueste der Liste
  //   bzw. der gewaehlte. Weicht nur in der Uebergangszeit von `patch` ab;
  //   Antworten setzen ihn dann als filters.patch (withDisplayPatch).
  // patchFilter (RPC-Filter): null = keine Filterung → patchübergreifende
  //   Aggregation. Explicit Patch-String filtert die RPC auf diesen Patch.
  //   Default-View (current) hat patchFilter=null — der Default-User sieht
  //   aggregierte Daten und wird durch den Patch-Frische-Hinweis informiert.
  patch: string | null;
  displayPatch: string | null;
  patchFilter: string | null;
  // Der Patch-Filter aendert im Fenster nichts (patchFilterCoversWindow) — ein
  // gespeicherter Stand ohne Filter zaehlt dieselben Zeilen.
  patchFilterNoop: boolean;
  patchStartDay: string | null;  // ISO-day des displayPatch first_day, für UI-Hint
  setNumber: number | null;
  regionLabel: string;   // raw filter value for display ('all','west','euw1',…)
  bucketLabel: string;   // raw filter value for display
  // Days between current_date and the latest available stats day. Velocity /
  // Δ-windows must anchor at (current_date - anchorOffsetDays), otherwise a
  // 1-day Δ-window over a 4-day-stale pipeline lands in an empty range.
  anchorOffsetDays: number;
  // Volle Tage (User 15.10.2026, Migration 0095): erster und letzter Tag des
  // Fensters, das am letzten vollstaendigen Tag endet (dataWindow). null =
  // altes Fenster (Notschalter FULL_DAY_WINDOW=0 oder keine Aussage moeglich).
  // RPC-Aufrufer nehmen das Fenster ueber rpcWindowArgs(). `days` und
  // `anchorOffsetDays` behalten die alten Werte fuer alles, was bewusst noch
  // ohne Endtag rechnet (Meta-Pulse).
  startDay: string | null;
  endDay: string | null;
  // Globaler Endtag E. Der Client haengt ihn als &end= an Folgeabfragen
  // derselben Seite (Varianten, genaue Ansicht, Brett, Tageskurve).
  dataEnd: string | null;
  // Teiltag (Plan Teil 3, Schalter TFT_PARTIAL_DAY=1): das Fenster endet am
  // laufenden Tag D = E + 1 (endDay = D), partialAt = Stand des juengsten
  // Stuecks. Fehlen ganz, wenn das Fenster keinen Teiltag enthaelt — so bleibt
  // jede Antwort ohne Schalter Byte fuer Byte wie bisher.
  partialThrough?: string;
  partialAt?: string;
}

/** Teiltag-Felder fuer `filters` einer Antwort; leer ohne Teiltag. */
export function partialFields(
  f: Pick<ResolvedFilters, 'partialThrough' | 'partialAt'>,
): { partialThrough?: string; partialAt?: string } {
  return f.partialThrough && f.partialAt ? { partialThrough: f.partialThrough, partialAt: f.partialAt } : {};
}

/**
 * p_days (+ p_end_day) fuer die Fenster-RPCs. Ohne Endtag fehlt der Schluessel
 * ganz — so funktionieren der Notschalter und ein Datenbank-Stand ohne
 * Migration 0095 unveraendert.
 */
export function rpcWindowArgs(
  f: Pick<ResolvedFilters, 'days' | 'startDay' | 'endDay'>,
): { p_days: number; p_end_day?: string } {
  if (f.startDay && f.endDay) {
    const span = Math.round((Date.parse(f.endDay + 'T00:00:00Z') - Date.parse(f.startDay + 'T00:00:00Z')) / 86_400_000) + 1;
    if (Number.isFinite(span) && span >= 1) return { p_days: span, p_end_day: f.endDay };
  }
  return { p_days: f.days };
}

// Erlaubte Einzelwerte. Frueher reichten beide Expander unbekannte Strings
// unveraendert an die RPCs durch. Das ist keine Injection (die Werte gehen
// parametrisiert raus), aber jeder erfundene Wert erzeugt eine eigene
// DB-Abfrage und einen eigenen Cache-Key — ein Angreifer kann damit beliebig
// viele Abfragen am Cache vorbei ausloesen, die garantiert nichts finden.
const ALLOWED_BUCKET_VALUES = new Set([...ALL_BUCKETS, 'pro_pool']);
const ALLOWED_REGION_VALUES = new Set(ALL_REGIONS.map(r => r.toLowerCase()));

// Expand a filter param like "all" or "euw1,kr" into a flat region list.
export function expandRegions(param: string | null): string[] {
  if (!param || param === 'all') return REGION_GROUPS.all;
  // hasOwn: ?region=constructor / __proto__ traf sonst Object.prototype.
  if (Object.hasOwn(REGION_GROUPS, param)) return REGION_GROUPS[param];
  const picked = param.split(',')
    .map(s => s.trim().toLowerCase())
    .filter(s => ALLOWED_REGION_VALUES.has(s));
  return picked.length > 0 ? picked : REGION_GROUPS.all;
}

export function expandBuckets(param: string | null): string[] {
  if (!param || param === 'all') return BUCKET_GROUPS.all;
  if (Object.hasOwn(BUCKET_GROUPS, param)) return BUCKET_GROUPS[param];
  const picked = param.split(',')
    .map(s => s.trim().toLowerCase())
    .filter(s => ALLOWED_BUCKET_VALUES.has(s));
  return picked.length > 0 ? picked : BUCKET_GROUPS[DEFAULT_BUCKET];
}

export interface PatchInfo {
  patch: string;
  set_number: number;
  first_day: string;
  last_day: string;
  total_matches: number;
}

// Je `days` ein eigener Eintrag: /api/tft/patch-diff fragt 180 Tage (volle
// Grenzen alter Patches), die Listen 30. Mit einem gemeinsamen Eintrag bekam
// patch-diff je nach Instanz die 30-Tage-Liste mit gekuerztem first_day.
const _patchCache = new Map<number, { ts: number; rows: PatchInfo[] }>();

// A freshly-released patch surfaces here on its first (usually partial) crawl
// day with only a few thousand games — far too thin for the comp view's
// per-cluster min-games threshold, so the page rendered "Noch keine Daten" for
// the ~1 partial day after every patch drop. Drop patches below this volume so
// "current"/"previous" + the patch dropdown resolve to the newest ESTABLISHED
// patch. total_matches = Spielerbretter aus get_tft_available_patches (0045:
// sum(participants), 8 je Spiel, pro_pool doppelt) — gemessen 11.12.2026 je
// vollem Sammeltag ~583.000 Bretter (19.1b: 3.498.072 in 6 Tagen) bei ~71.000
// Spielen. PATCH_MIN_GAMES ist in Brettern gemessen. Echte Spiele fuer die
// Anzeige: tft-patch-games.ts (0132), nie fuer diese Grenze.
// Wert + Filter liegen in snapshot-matrix.ts (das Box-Skript braucht dieselbe Liste).

// get_tft_available_patches scans the whole comp-stats day window (~148k rows)
// to derive ~3 patch rows: ~70ms warm but ~2.4s cold (after a crawl the fresh
// rows' visibility map isn't all-visible yet, so the index-only scan pays heap
// fetches). It runs before EVERY stats RPC and the result is identical for all
// callers and changes at most once a day, so we cache it module-wide for 6h —
// a warm instance pays the query at most once per window instead of every
// request. 6h staleness is harmless: a new patch is filtered by PATCH_MIN_GAMES
// until it has ~half a crawl day anyway, so it can't surface as "current" early.
const PATCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// Negative-Cache für Cold-Lambda + RPC-down: 60 s statt 6 h. Damit erholt sich
// die Listing-Page schnell sobald Supabase wieder antwortet (statt 6h Stale-
// EmptyData wenn der Cold-Path während eines Outages stirbt).
const PATCH_NEGATIVE_CACHE_TTL_MS = 60 * 1000;
let _patchCacheNegativeTs = 0;

// Laufende Abfrage je `days`: gleichzeitige Aufrufe (kalte Instanz, Ablauf der
// 6 h, haengende DB) teilen sich eine, statt je eine eigene zu stellen. Seit die
// Statistik-Listen Startdaten auf dem Server holen, steht kein Edge-Cache mehr
// davor (SEO-Plan Schritt 3).
const _patchInflight = new Map<number, Promise<PatchInfo[]>>();

// Kennt das zuletzt geladene Manifest einen Patch, der in der gemerkten Liste
// fehlt (Publisher hat abends auf den neuen Patch umgestellt, die Liste ist
// noch vom Vormittag), die Liste neu holen — sonst sucht die Instanz bis zu 6 h
// unter dem alten Schluessel. Hoechstens alle 5 min, falls der Patch dauerhaft
// fehlt (Umbenennung).
const PATCH_MANIFEST_RECHECK_MS = 5 * 60 * 1000;
const _patchManifestRecheck = new Map<number, number>();

function manifestAheadOf(days: number, rows: PatchInfo[]): boolean {
  const current = peekManifestCurrent();
  if (!current || rows.some(r => r.patch === current)) return false;
  const last = _patchManifestRecheck.get(days) ?? 0;
  if (Date.now() - last < PATCH_MANIFEST_RECHECK_MS) return false;
  _patchManifestRecheck.set(days, Date.now());
  return true;
}

// Seit 02.12.2026 nur Patches des laufenden Sets (establishedPatches mit
// CURRENT_SET, User: „Entferne die alten Patches + Set 18“). allSets: das
// Patch-Notes-Archiv (/tft/patch, Seitenleiste, Feed) zeigt dazu die Patches
// frueherer Sets — die des laufenden Sets nach derselben Regel, also 19.1 auch
// mit wenigen Spielen. Der Zwischenspeicher haelt die rohe Liste, gefiltert
// wird je Aufruf.
export function patchListView(raw: PatchInfo[], allSets = false): PatchInfo[] {
  const own = establishedPatches(raw, PATCH_MIN_GAMES, CURRENT_SET);
  if (!allSets) return own;
  // Kein Patch des laufenden Sets (Set-Wechsel vor dem ersten Sammeltag): alte Regel.
  if (!own.some(r => Number(r.set_number) === CURRENT_SET)) return establishedPatches(raw, PATCH_MIN_GAMES);
  const older = raw.filter(r => Number(r.set_number) !== CURRENT_SET);
  return [...own, ...establishedPatches(older, PATCH_MIN_GAMES)];
}

export async function getAvailablePatches(days = 30, opts: { allSets?: boolean } = {}): Promise<PatchInfo[]> {
  const view = (raw: PatchInfo[]) => patchListView(raw, !!opts.allSets);
  const hit = _patchCache.get(days);
  if (hit && Date.now() - hit.ts < PATCH_CACHE_TTL_MS && !manifestAheadOf(days, view(hit.rows))) {
    return view(hit.rows);
  }
  // Negative-Cache: wenn der letzte Call gerade fehlgeschlagen ist, NICHT
  // sofort wieder probieren — sonst blockiert jede Listing-Request 30-60s
  // bis zum nächsten Cloudflare-522. Für 60s leere Liste ausliefern, dann
  // Retry.
  if (_patchCacheNegativeTs && Date.now() - _patchCacheNegativeTs < PATCH_NEGATIVE_CACHE_TTL_MS) {
    return hit ? view(hit.rows) : [];
  }
  const running = _patchInflight.get(days);
  if (running) return running.then(view);
  const p = fetchAvailablePatches(days).finally(() => _patchInflight.delete(days));
  _patchInflight.set(days, p);
  return p.then(view);
}

async function fetchAvailablePatches(days: number): Promise<PatchInfo[]> {
  try {
    const rows = (await callRpc<PatchInfo[]>('get_tft_available_patches', { p_days: days })) || [];
    // Roh gemerkt; die Schwelle (und der Set-Filter) kommt in getAvailablePatches.
    // Never return empty: establishedPatches keeps the raw list if every patch
    // is below the floor.
    const entry = { ts: Date.now(), rows };
    _patchCache.set(days, entry);
    _patchCacheNegativeTs = 0;
    return entry.rows;
  } catch (e) {
    // Stale-serve: a cold-buffer statement timeout on this pre-flight query must
    // not blank the patch dropdown or 502 the whole stats page. Fall back to the
    // last good list (even if expired) when we have one.
    const stale = _patchCache.get(days);
    if (stale) return stale.rows;
    // Cold-Lambda + RPC-down: KEIN throw mehr (code-analyzer-Verdict
    // 2026-06-21 — würde sonst alle 4 Listing-Routes mit EmptyData killen
    // weil sie getAvailablePatches als Pre-Flight aufrufen). Stattdessen
    // leere Liste + Negative-Cache. resolveFilters läuft mit patchFilter=
    // null durch → Stats-RPCs aggregieren patchübergreifend → User sieht
    // Daten statt EmptyData.
    console.error(
      '[tft] getAvailablePatches failed without cache, returning empty for 60s:',
      (e as Error).message,
    );
    _patchCacheNegativeTs = Date.now();
    return [];
  }
}

// "current" → newest patch, "previous" → Vorpatch nach previousPatchOf
// (juengster frueherer Patch mit genug Datentagen), else literal string.
async function resolvePatch(param: string | null): Promise<string | null> {
  if (!param || param === 'any') return null;
  if (param === 'current') {
    const patches = await getAvailablePatches();
    return patches[0]?.patch ?? null;
  }
  if (param === 'previous') {
    const patches = await getAvailablePatches();
    return previousPatchOf(patches, patches[0]?.patch)?.patch ?? null;
  }
  return param;
}

// Platzhalter fuer patchFilter, wenn ?patch=previous keinen Vorpatch findet.
// patchFilter=null hiesse „ueber alle Patches aggregieren" — genau der
// Rueckfall, den es hier nicht geben darf. Kein echter Patch heisst so, die
// RPCs liefern damit eine leere Antwort.
export const NO_PREVIOUS_PATCH = '__kein_vorpatch__';

// Rang ohne Angabe: fest „alle" (User 02.12.2026). Vorher entschied die Datenlage
// des Sets (Diamond+ ab 20.000 Spielen); Listen und Detailseiten gingen dabei
// auseinander. Eine Quelle: tft-tier-bucket.ts.
export const DEFAULT_BUCKET: string = TFT_DEFAULT_BUCKET;

export async function resolveFilters(
  searchParams: URLSearchParams,
  // publisher: Anfrage des Snapshot-Publishers (isSnapshotPublisher) — darf den
  // Endtag per &end= frei setzen (resolveDataEnd).
  opts: { publisher?: boolean } = {},
): Promise<ResolvedFilters> {
  // Endtag parallel zu Rang-Default und Patch-Liste. Besucher lesen das Manifest
  // einmal — Endtag und Daten-Patch kommen aus demselben Stand.
  const publisher = !!opts.publisher;
  const manifestP = publisher ? null : loadManifestWindow().catch(() => null);
  const dataEndP = resolveDataEnd(searchParams.get('end'), publisher, manifestP ?? undefined).catch(() => null);
  const rawRegionLabel = searchParams.get('region') || 'all';
  // C3 (2026-07-04): single-tier `diamond` has no snapshot coverage and was the
  // highest-traffic 521-causer on the heavy detoast RPCs. diamond_plus is its
  // strict superset (diamond+master+GM+chall) and IS snapshot-covered. Coerce
  // centrally here so a direct ?bucket=diamond API hit — not just the removed
  // dropdown option — resolves onto the snapshot. Only the resolveFilters-fed
  // stats routes are affected; regions/patch parse bucket independently and keep
  // single-tier diamond.
  // bucketAuto=1 (Adressen von vor dem 02.12.2026): der Rang darin war nicht
  // gewaehlt, also der Standard — gleiche Regel wie filtersFromSearchParams.
  // Alte Links ?bucket=master / diamond / emerald … → die X+-Gruppe (2026-09-13).
  const rawBucketLabel = searchParams.get('bucketAuto') === '1'
    ? DEFAULT_BUCKET
    : tftStatsBucket(searchParams.get('bucket') || DEFAULT_BUCKET);
  const requestedDays = parseBoundedInt(searchParams.get('days'), { min: 1, max: 7, fallback: 3 });
  // Nur Aliase oder echte Patch-Form (query-params.ts); alles andere wie ohne
  // Angabe. Vorher erzeugte jeder erfundene Wert eine eigene Abfrage am Vorrat
  // vorbei (Sicherheitsdurchsicht 24.10.2026).
  const rawPatch = searchParams.get('patch');
  const patchParam = rawPatch === 'previous' || rawPatch === 'any' ? rawPatch : parsePatch(rawPatch, 'current')!;
  const setParam = searchParams.get('set');

  const regions = expandRegions(rawRegionLabel);
  const buckets = expandBuckets(rawBucketLabel);
  // Label nur zurueckspiegeln, wenn es gegriffen hat — ein erfundener Wert
  // (?region=constructor) faellt wie seine Liste auf den Standard zurueck und
  // trifft damit auch denselben Vorrat statt einer eigenen Live-Abfrage.
  const regionLabel = Object.hasOwn(REGION_GROUPS, rawRegionLabel)
    ? rawRegionLabel
    : (regions === REGION_GROUPS.all ? 'all' : regions.join(','));
  const bucketLabel = Object.hasOwn(BUCKET_GROUPS, rawBucketLabel)
    ? rawBucketLabel
    : (buckets === BUCKET_GROUPS[DEFAULT_BUCKET] ? DEFAULT_BUCKET : buckets.join(','));
  let patches = await getAvailablePatches();
  const manifest = manifestP ? await manifestP : null;
  // Das Manifest kennt schon einen Patch, den die gemerkte Liste nicht hat →
  // einmal neu laden (getAvailablePatches → manifestAheadOf, hoechstens alle 5 min).
  if (manifest?.current && !patches.some(p => p.patch === manifest.current)) {
    patches = await getAvailablePatches();
  }
  // Set-Pin (2026-08-27): ohne diesen Default lief `p_set` als null in JEDE
  // Stats-RPC — die Antworten mischten das laufende Set mit dem vorherigen
  // (gemessen: Units/Items/Traits/Comps lieferten reine Set-17-Listen, weil
  // Set 17 im Fenster noch das groessere Volumen hatte). `?set=any` bleibt als
  // bewusstes Opt-out fuer setuebergreifende Auswertung.
  // Andere Werte als `any` oder ein Set von 1 bis zum laufenden → laufendes Set.
  const setInt = setParam && /^\d{1,2}$/.test(setParam) ? Number(setParam) : NaN;
  const setNumber = setParam === 'any'
    ? null
    : (setInt >= 1 && setInt <= CURRENT_SET ? setInt : CURRENT_SET);
  // displayPatch = der konkrete Patch-String, den die Seite nennt.
  // patch (Daten-Patch) = displayPatch, ausser in der Uebergangszeit nach einem
  //   Patchwechsel (transitionDataPatch): dann der Patch des Manifests, bis der
  //   Publisher den neuen Stand abgelegt hat. Nur Besucher, nur ?patch=current,
  //   nur mit vollen Tagen und frischem Manifest (Endtag = dataThrough).
  // patchFilter (RPC) = null wenn ?patch=current (patchübergreifend aggregieren)
  //   oder ?patch=any, sonst der explizite Patch-String.
  //   Findet ?patch=previous keinen Vorpatch, steht im patchFilter der
  //   Platzhalter NO_PREVIOUS_PATCH: leere Antwort statt Aggregat ueber alles.
  const displayPatch = await resolvePatchFromList(patches, patchParam);
  const pinned = manifest && dataPinEnabled() && fullDayWindowEnabled() && manifestFresh(manifest)
    ? transitionDataPatch({ alias: patchParam, livePatches: patches, manifestPatch: manifest.current, setNumber })
    : null;
  const patch = pinned ?? displayPatch;
  const patchFilter = (patchParam === 'current' || patchParam === 'any')
    ? null
    : (patchParam === 'previous' ? (displayPatch ?? NO_PREVIOUS_PATCH) : displayPatch);
  const patchStartDay = patches.find(p => p.patch === displayPatch)?.first_day ?? null;

  // Stale-Data-Bump: während des Erstfills läuft der daily-Aggregator nicht,
  // also kann der letzte Stats-Tag mehrere Tage hinter `current_date` liegen.
  // Wenn der User „Letzter Tag" (days=1) wählt und die letzten Stats von vor
  // 2 Tagen sind, würde die RPC ein leeres Fenster sehen (day > today-1d
  // bei latest=today-2d). Wir expandieren das Fenster minimal so weit, dass
  // der letzte verfügbare Stats-Tag drin liegt. Keine Stille — die Page zeigt
  // weiter die User-gewählte Granularität, aber mit verschobener Range.
  // Die Rechnung steht in snapshot-matrix.ts, weil das Box-Skript
  // precompute-comp-windows.mjs dasselbe Fenster rechnen muss.
  // Patch-Zeile des Daten-Patches — in der Uebergangszeit die des Manifests,
  // damit das Fenster dem abgelegten Stand gleicht.
  const patchRow = patches.find(p => p.patch === patch) ?? null;
  const { days, anchorOffsetDays } = listWindowDays({
    requestedDays, patchFilter, patchStartDay: patchRow?.first_day ?? null,
    patchEndDay: patchRow?.last_day ?? null,
    latestDay: patches[0]?.last_day, today: new Date(),
  });
  // Volle Tage: ohne Patch-Filter zaehlt fuer die Patch-Tag-Ausnahme der
  // aktuelle Daten-Patch (patchRow = patches[0] bzw. der gepinnte).
  const dataEnd = await dataEndP;
  // Teiltag D: Besucher aus dem Manifest, der Publisher aus &pend=/&pat=.
  const partial = dataEnd ? partialDayOf({ dataEnd, publisher, searchParams, manifest }) : null;
  const win = dataEnd
    ? dataWindow({ dataEnd, requestedDays, patchFilter, patch: patchRow, partialEnd: partial?.partialThrough })
    : null;
  // Nur nennen, wenn das Fenster den Teiltag wirklich enthaelt (beendeter
  // Patch und Patch-Tag-Ausnahme enden frueher).
  const shown = partial && win?.endDay === partial.partialThrough ? partial : null;
  const patchFilterNoop = patchFilterCoversWindow({
    patchFilter, endDay: win?.endDay ?? null, requestedDays, patches,
  });

  return {
    regions, buckets, days, requestedDays,
    patch, displayPatch, patchFilter, patchFilterNoop, patchStartDay,
    setNumber, regionLabel, bucketLabel, anchorOffsetDays,
    startDay: win?.startDay ?? null,
    endDay: win?.endDay ?? null,
    dataEnd,
    ...(shown ? { partialThrough: shown.partialThrough, partialAt: shown.partialAt } : {}),
  };
}

// ---------------------------------------------------------------------------
// Teiltag (Plan Teil 3, 01.12.2026): „N Tage" = N volle Tage bis E plus der
// laufende Tag D, den die 3-Stunden-Stuecke in die Tagestabellen schreiben
// (tft_daily_slice_meta, nie crawl_meta). Schalter TFT_PARTIAL_DAY=1 auf
// Vercel UND auf der Box (Publisher, Vorab-Rechnung); ohne ihn bleibt alles
// wie bisher. Besucher nehmen D aus dem Manifest (wie E), damit Vorrat und
// Live-Abfragen dasselbe Fenster rechnen; der Publisher reicht D und den Stand
// als &pend=/&pat= an seine Abrufe (nur mit seiner Kopfzeile angenommen).
export function partialDayEnabled(): boolean {
  return process.env.TFT_PARTIAL_DAY === '1';
}

// Stand eines Stuecks: hoechstens 2 Tage alt, hoechstens 5 min in der Zukunft.
function validInstant(s: string | null | undefined): string | null {
  if (!s || s.length > 40) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const now = Date.now();
  if (t > now + 5 * 60_000 || t < now - 2 * 86_400_000) return null;
  return new Date(t).toISOString();
}

export function partialDayOf(o: {
  dataEnd: string;
  publisher: boolean;
  searchParams: URLSearchParams;
  manifest: ManifestWindow | null;
}): { partialThrough: string; partialAt: string } | null {
  if (!partialDayEnabled() || !fullDayWindowEnabled()) return null;
  if (o.publisher) {
    const d = partialDayFor(o.dataEnd, validDay(o.searchParams.get('pend')));
    const at = validInstant(o.searchParams.get('pat'));
    return d && at ? { partialThrough: d, partialAt: at } : null;
  }
  const m = o.manifest;
  if (!m || !manifestFresh(m)) return null;
  const d = partialDayFor(o.dataEnd, validDay(m.partialThrough));
  const at = validInstant(m.partialAt);
  return d && at ? { partialThrough: d, partialAt: at } : null;
}

// ---------------------------------------------------------------------------
// Volle Tage (User 15.10.2026, Weg A2) — Endtag E einer Anfrage
//
// Besucher: E = manifest.dataThrough (vom Publisher gepinnt; Manifest hoechstens
// 50 h alt). Live-Abfragen und Vorrat springen so einmal abends gemeinsam, wenn
// das neue Manifest erscheint. Fehlt das Feld (Manifest von vor der
// Umstellung): min(Bautag - 1, vollstaendiger Tag) — genau das Fenster der
// alten Vorrat-Eintraege. Sonst der vollstaendige Tag aus crawl_meta (10 min
// Wartezeit). Alles weg → null = altes Fenster.
//
// &end=<Tag> (M2): der Client haengt den Endtag der gezeigten Seite an
// Folgeabfragen, damit sie nicht gegen einen inzwischen weitergesprungenen
// Endtag rechnen. Angenommen in [E-2, E+1]. Der Publisher pinnt E selbst und
// darf jeden Tag der letzten 30 setzen; ohne &end= rechnet er den
// vollstaendigen Tag ohne Wartezeit (er startet erst nach dem Crawl-Lauf).
//
// Notschalter: FULL_DAY_WINDOW=0 → altes Fenster ueberall.
const MANIFEST_DATA_END_MAX_AGE_MS = 50 * 60 * 60 * 1000;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDay(s: string | null | undefined): string | null {
  if (!s || !ISO_DAY_RE.test(s)) return null;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? s : null;
}

export function fullDayWindowEnabled(): boolean {
  return process.env.FULL_DAY_WINDOW !== '0';
}

// Notschalter Daten-Pin (User 24.10.2026): DATA_PIN=0 → `current` rechnet auch
// in der Uebergangszeit mit dem neuesten Patch der DB (Stand vor dem Pin).
export function dataPinEnabled(): boolean {
  return process.env.DATA_PIN !== '0';
}

// Uebergangszeit: die Zahlen stammen vom Daten-Patch, die Seite nennt schon den
// neueren displayPatch.
export function inPatchTransition(f: Pick<ResolvedFilters, 'patch' | 'displayPatch'>): boolean {
  return f.displayPatch != null && f.displayPatch !== f.patch;
}

export async function resolveDataEnd(
  endParam: string | null,
  publisher = false,
  // Bereits geladenes Manifest (resolveFilters) — Endtag und Daten-Patch aus
  // demselben Stand.
  manifest?: Promise<ManifestWindow | null>,
): Promise<string | null> {
  if (!fullDayWindowEnabled()) return null;
  const today = new Date().toISOString().slice(0, 10);
  const param = validDay(endParam);
  if (publisher) {
    if (param && param <= today && param >= addDays(today, -30)) return param;
    return completeDayFromCrawlMeta(true);
  }
  const base = await visitorDataEnd(manifest);
  if (param) {
    const ok = base
      ? param >= addDays(base, -2) && param <= addDays(base, 1)
      : param >= addDays(today, -4) && param <= addDays(today, -1);
    if (ok) return param;
  }
  return base;
}

/** Manifest hoechstens 50 h alt (Bauzeit) — dann gelten seine Kopfwerte fuer die Besucher. */
export function manifestFresh(m: Pick<ManifestWindow, 'builtAt'> | null): boolean {
  const built = m?.builtAt ? Date.parse(m.builtAt) : NaN;
  return Number.isFinite(built) && Date.now() - built <= MANIFEST_DATA_END_MAX_AGE_MS;
}

async function visitorDataEnd(manifest?: Promise<ManifestWindow | null>): Promise<string | null> {
  const m = await (manifest ?? loadManifestWindow()).catch(() => null);
  const built = m?.builtAt ? Date.parse(m.builtAt) : NaN;
  const fresh = manifestFresh(m);
  const pinned = fresh ? validDay(m?.dataThrough) : null;
  if (pinned) return pinned;
  const complete = await completeDayFromCrawlMeta(false);
  if (fresh) {
    const builtEve = addDays(new Date(built).toISOString().slice(0, 10), -1);
    return complete && complete < builtEve ? complete : builtEve;
  }
  return complete;
}

async function completeDayFromCrawlMeta(publisher: boolean): Promise<string | null> {
  const rows = await crawlMetaRows(publisher);
  if (!rows) return null;
  return fullDayComplete(rows, REGION_GROUPS.all, Date.now(), publisher ? 0 : META_PULSE_COMPLETE_SETTLE_MS, CURRENT_SET);
}

// Variant of resolvePatch that takes the patch-list as input (avoids a second
// getAvailablePatches roundtrip when the caller already has them).
// Exportiert fuer /api/tft/patch-diff (Δ-Vergleich „vs Vorpatch", 18.10.2026).
export async function resolvePatchFromList(patches: PatchInfo[], param: string): Promise<string | null> {
  if (param === 'current') return patches[0]?.patch ?? null;
  if (param === 'previous') return previousPatchOf(patches, patches[0]?.patch)?.patch ?? null;
  return param;
}

// Default-Timeout für ALLE Supabase-RPC-Calls. Ohne AbortSignal hängt der
// fetch ggf. > 60s bis Vercel die Function killt → 502 für den User.
// 8 s ist großzügig genug für Cold-Buffer-Scans (typische Stats-RPCs laufen
// 200-1500ms warm) aber harmlos gegen Cloudflare-522 Edge-Hänger.
const RPC_TIMEOUT_MS = 8000;

export async function callRpc<T = any>(
  fn: string,
  args: Record<string, unknown>,
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<T> {
  if (!SUPA_URL || !SUPA_KEY) throw new Error('Supabase env vars missing');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPA_KEY,
        Authorization: `Bearer ${SUPA_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`RPC ${fn} failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
    // PostgREST kappt Tabellen-Antworten bei 1000 Zeilen und meldet das mit
    // 206 + Content-Range (gemessen an get_tft_comp_pairs: 0-999/10159). Die
    // Antwort bleibt gueltig, aber unvollstaendig — nur melden.
    if (res.status === 206) {
      console.warn(`[rpc] ${fn} truncated: content-range ${res.headers.get('content-range') ?? '?'}`);
    }
    return (await res.json()) as T;
  } catch (e) {
    if ((e as any)?.name === 'AbortError') {
      throw new Error(`RPC ${fn} timeout after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Tages-Eingang je Region (fuer metaPulseCompleteDay). Kurzes Zeitlimit:
// ein Fehler heisst nur „bisheriges Verhalten", nie ein Seitenfehler.
// Ohne Set-Filter: das Set steht erst nach der Patch-Liste fest, die
// parallel laedt — der Aufrufer filtert nach set_number.
export async function getCrawlMetaDays(
  regions: ReadonlyArray<string>,
  fromDay: string,
  timeoutMs = 2000,
): Promise<Array<CrawlMetaDayRow & { set_number: number }>> {
  if (!SUPA_URL || !SUPA_KEY) throw new Error('Supabase env vars missing');
  const qs = new URLSearchParams({
    select: 'region,day,finished_at,set_number',
    day: `gte.${fromDay}`,
    region: `in.(${regions.join(',')})`,
  });
  const res = await fetch(`${SUPA_URL}/rest/v1/tft_daily_crawl_meta?${qs}`, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`crawl_meta HTTP ${res.status}`);
  return (await res.json()) as Array<CrawlMetaDayRow & { set_number: number }>;
}

// Tages-Eingang fuer Rising auf Meta-Pulse (metaPulseRisingWindow): Zeilen
// eines Sets ab fromDay samt Katalog-Kennung. 17 Tage × 15 Regionen × ~7 Raenge
// liegen ueber dem 1.000-Zeilen-Deckel von PostgREST → seitenweise, stabil
// sortiert. Fehler wirft, der Aufrufer faellt auf „kein Vergleich" zurueck.
export interface CrawlMetaCatalogCols {
  set_number: number;
  catalog_id: string | number | null;
  /** Eingebettet ueber catalog_id; null an klassischen Tagen. */
  tft_comp_catalog?: { rules_version: number | null } | null;
}
export async function getCrawlMetaRisingRows(
  regions: ReadonlyArray<string>,
  setNumber: number,
  fromDay: string,
  timeoutMs = 3000,
): Promise<Array<CrawlMetaDayRow & CrawlMetaCatalogCols>> {
  if (!SUPA_URL || !SUPA_KEY) throw new Error('Supabase env vars missing');
  const PAGE = 1000;
  const page = async (i: number) => {
    const qs = new URLSearchParams({
      // Fassung des Katalogs je Zeile ueber den Fremdschluessel (0101): Rising
      // vergleicht nur Tage derselben Fassung (risingDayTypes, Plan P3).
      select: 'region,day,finished_at,set_number,catalog_id,tft_comp_catalog(rules_version)',
      day: `gte.${fromDay}`,
      set_number: `eq.${setNumber}`,
      region: `in.(${regions.join(',')})`,
      order: 'day.desc,region.asc,bucket.asc',
      limit: String(PAGE),
      offset: String(i * PAGE),
    });
    const res = await fetch(`${SUPA_URL}/rest/v1/tft_daily_crawl_meta?${qs}`, {
      headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`crawl_meta HTTP ${res.status}`);
    return (await res.json()) as Array<CrawlMetaDayRow & CrawlMetaCatalogCols>;
  };
  // Drei Seiten parallel reichen heute (~1.800 Zeilen); laeuft die letzte voll, weiter der Reihe nach.
  const pages = await Promise.all([0, 1, 2].map(page));
  for (let i = 3; pages[pages.length - 1].length === PAGE && i < 10; i++) pages.push(await page(i));
  if (pages[pages.length - 1].length === PAGE) throw new Error('crawl_meta: zu viele Zeilen');
  return pages.flat();
}

// Erster Tag je Region in einem Patch (fuer patchFirstFullDay, Rising auf
// Meta-Pulse). Nur die ersten 4 Tage ab Patch-Start: spaeter startet keine
// Region (am Set-19-Start lagen alle innerhalb von 2 Tagen), und die Antwort
// bleibt unter dem 1.000-Zeilen-Deckel (15 Regionen × ~11 Raenge × 4 Tage).
// 5 min im Modul; Fehler → null, der Aufrufer nimmt den Tag nach Patch-Start.
const patchStartCache = new Map<string, { at: number; v: Promise<Map<string, string> | null> }>();
export function getPatchRegionStarts(setNumber: number, patch: string, firstDay: string, timeoutMs = 2000): Promise<Map<string, string> | null> {
  const key = `${setNumber}|${patch}|${firstDay}`;
  const hit = patchStartCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.v;
  const v = (async () => {
    if (!SUPA_URL || !SUPA_KEY) return null;
    const until = new Date(Date.parse(String(firstDay).slice(0, 10) + 'T00:00:00Z') + 3 * 86_400_000).toISOString().slice(0, 10);
    const qs = new URLSearchParams({ select: 'region,day', set_number: `eq.${setNumber}`, patch: `eq.${patch}`, bucket: 'neq.pro_pool' });
    qs.append('day', `lte.${until}`);
    const res = await fetch(`${SUPA_URL}/rest/v1/tft_daily_crawl_meta?${qs}`, {
      headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`crawl_meta HTTP ${res.status}`);
    const out = new Map<string, string>();
    for (const r of (await res.json()) as Array<{ region: string; day: string }>) {
      const d = String(r.day).slice(0, 10);
      const cur = out.get(r.region);
      if (!cur || d < cur) out.set(r.region, d);
    }
    return out;
  })().catch(() => {
    patchStartCache.delete(key);
    return null;
  });
  patchStartCache.set(key, { at: Date.now(), v });
  return v;
}

// Trend-Anker fuer die Listen-Routen (Comps/Items/Units/Traits): das
// Jetzt-Fenster endet am letzten Tag, fuer den alle Regionen da sind
// (Regionen treffen ueber ~12 h verteilt ein). Zeilen aller Regionen 5 min im
// Modul (gemessen 569 Zeilen / 57 KB), Fehler 60 s negativ gecacht.
// degraded = Lesefehler → alter Anker; die Route cached dann nur kurz.
const CRAWL_META_TTL_MS = 5 * 60 * 1000;
const CRAWL_META_NEGATIVE_TTL_MS = 60 * 1000;
type CrawlMetaRows = Array<CrawlMetaDayRow & { set_number: number }>;
let _crawlMetaCache: { ts: number; from: string; rows: CrawlMetaRows } | null = null;
let _crawlMetaNegativeTs = 0;
// Laufende Abfrage, geteilt wie bei getAvailablePatches (Endtag + Trend-Anker
// fragen bei kalter Instanz gleichzeitig).
let _crawlMetaInflight: Promise<CrawlMetaRows | null> | null = null;

// Zeilen ab heute - 4 Tage. Publisher: immer frisch, laengeres Zeitlimit, kein
// Negativ-Cache. null = Lesefehler.
async function crawlMetaRows(publisher: boolean): Promise<CrawlMetaRows | null> {
  const now = Date.now();
  const todayNum = Math.floor(now / 86_400_000);
  const from = new Date((todayNum - (META_PULSE_COMPLETE_LOOKBACK_DAYS + 2)) * 86_400_000).toISOString().slice(0, 10);
  if (!publisher) {
    if (_crawlMetaCache && _crawlMetaCache.from === from && now - _crawlMetaCache.ts < CRAWL_META_TTL_MS) {
      return _crawlMetaCache.rows;
    }
    if (_crawlMetaNegativeTs && now - _crawlMetaNegativeTs < CRAWL_META_NEGATIVE_TTL_MS) return null;
    if (_crawlMetaInflight) return _crawlMetaInflight;
  }
  const p = (async () => {
    try {
      const rows = await getCrawlMetaDays(REGION_GROUPS.all, from, publisher ? 5000 : 2000);
      _crawlMetaCache = { ts: Date.now(), from, rows };
      _crawlMetaNegativeTs = 0;
      return rows;
    } catch (e) {
      console.error('[tft] crawl_meta (Endtag) fehlgeschlagen:', (e as Error).message);
      if (!publisher) _crawlMetaNegativeTs = Date.now();
      return null;
    }
  })();
  if (!publisher) {
    _crawlMetaInflight = p;
    void p.finally(() => { if (_crawlMetaInflight === p) _crawlMetaInflight = null; });
  }
  return p;
}

// Merge a list of jsonb dicts (key -> int) by summing values per key.
// Used for last_round_dist / top4_by_round which the RPC ships as
// jsonb_agg([{ "22": 14, ...}, { "22": 9, "23": 4, ...}]).
export function mergeJsonbCountDicts(dicts: any[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of dicts || []) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) continue;
    for (const [k, v] of Object.entries(d)) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      out[k] = (out[k] || 0) + n;
    }
  }
  return out;
}

// Merge a list of jsonb arrays (e.g. typical_units snippets from multiple
// daily rows of the same cluster) into a single sorted top-N by count.
// Each input array has the shape [{ <keyName>: …, count, … }, …].
// carryItemGames is summed when present — used by the comp UI to identify
// the actual DMG-carry among the typical units (highest carryItemGames/count
// ratio), which differs from the cluster_key carry (= unit with most items,
// often a tank).
//
// nestedArrays: optional list of nested-array fields to also merge per entry,
// e.g. { field: 'topItems', innerKey: 'apiName', topN: 3 } for items-per-unit
// inside a comp. Without this, the nested arrays are dropped during the merge.
export function mergeJsonbCountArrays<K extends string>(
  arrays: any[],
  keyName: K,
  topN: number,
  nestedArrays?: Array<{ field: string; innerKey: string; topN: number }>,
): Array<{ [k in K]: string } & { count: number; sumPlacement?: number; games?: number; carryItemGames?: number; [extra: string]: any }> {
  // Per-Element Outcome-Felder für Flex-Sektion (Detail-Page) — sowohl für
  // typical_units (gamesWithUnit) als auch typical_augments (count selbst ist
  // schon Pickrate-Nenner). gamesWithOutcome ist semantisch neutral und in
  // Lock-Step mit top1/top4 — alte JSONB-Rows ohne diese Felder addieren 0
  // zu Zähler UND Nenner → keine Verzerrung beim Merge.
  //
  // `multiplicity` ist als EINZIGES Feld hier ein Verhaeltnis, keine Summe:
  // der Aggregator schreibt 1 + dupGames/gamesWithUnit (tft-build-aggregator.mjs
  // :884). Aufsummieren waere sinnlos, ein ungewichtetes Mittel ueber die Tage
  // ebenso — ein Tag mit 6 Spielen wuerde so schwer wiegen wie einer mit 600.
  // Deshalb wird pro Eintrag dupGames = (multiplicity - 1) * gamesWithUnit
  // zurueckgerechnet, summiert und am Ende erneut geteilt. Das ist exakt die
  // Aggregator-Definition, nur ueber mehrere Tage statt ueber die Matches eines
  // Tages, und es ist idempotent: laeuft der Merge ueber eine bereits gemergte
  // Liste, kommt derselbe Wert wieder heraus.
  type Bucket = {
    count: number; sumPlacement: number; games: number; carryItemGames: number;
    gamesWithUnit: number; gamesWithOutcome: number; top1: number; top4: number;
    dupGames: number; star3Games: number;
    // Rollen-Felder (Sammler ab 2026-09-27). Nur ausgeben, wenn JEDE Tages-
    // Zeile sie traegt — eine Teilsumme ueber ein gemischtes Fenster wuerde
    // die Carry-Quote nach unten ziehen und echte Carries verlieren.
    rows: number; carryItemGamesAll: number; carryAllRows: number;
    tankItemGames: number; tankRows: number;
    nested: Map<string, Map<string, number>>;
  };
  const merged = new Map<string, Bucket>();
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      const key = e?.[keyName];
      if (!key) continue;
      const cur: Bucket = merged.get(key) || {
        count: 0, sumPlacement: 0, games: 0, carryItemGames: 0,
        gamesWithUnit: 0, gamesWithOutcome: 0, top1: 0, top4: 0,
        dupGames: 0, star3Games: 0,
        rows: 0, carryItemGamesAll: 0, carryAllRows: 0, tankItemGames: 0, tankRows: 0,
        nested: new Map(),
      };
      cur.rows++;
      if (e.carryItemGamesAll != null) { cur.carryItemGamesAll += Number(e.carryItemGamesAll); cur.carryAllRows++; }
      if (e.tankItemGames != null) { cur.tankItemGames += Number(e.tankItemGames); cur.tankRows++; }
      cur.count += Number(e.count ?? e.games ?? 0);
      cur.sumPlacement += Number(e.sumPlacement ?? e.sum_placement ?? 0);
      cur.games += Number(e.games ?? 0);
      cur.carryItemGames += Number(e.carryItemGames ?? e.carry_item_games ?? 0);
      cur.gamesWithUnit += Number(e.gamesWithUnit ?? e.games_with_unit ?? 0);
      // Lese-Alias `gamesWithUnitOutcome` für Backward-Compat mit pre-Phase-2-
      // Aggregator-Schreibseite (jetzt unified auf `gamesWithOutcome`).
      cur.gamesWithOutcome += Number(
        e.gamesWithOutcome ?? e.gamesWithUnitOutcome ?? e.games_with_outcome ?? e.games_with_unit_outcome ?? 0
      );
      cur.top1 += Number(e.top1 ?? 0);
      cur.top4 += Number(e.top4 ?? 0);
      // Alte JSONB-Rows kennen star3Games nicht → 0. Damit bleibt der Anteil
      // konservativ klein statt falsch gross, solange das Fenster noch alte
      // Tage enthaelt: lieber kein Stern als ein erfundener.
      cur.star3Games += Number(e.star3Games ?? e.star3_games ?? 0);
      const mult = Number(e.multiplicity ?? 1);
      if (mult > 1) {
        cur.dupGames += (mult - 1) * Number(e.gamesWithUnit ?? e.games_with_unit ?? 0);
      }
      if (nestedArrays) {
        for (const cfg of nestedArrays) {
          const inner = e[cfg.field];
          if (!Array.isArray(inner)) continue;
          const counter = cur.nested.get(cfg.field) || new Map<string, number>();
          for (const item of inner) {
            const ik = item?.[cfg.innerKey];
            if (!ik) continue;
            counter.set(ik, (counter.get(ik) || 0) + Number(item.count ?? item.games ?? 0));
          }
          cur.nested.set(cfg.field, counter);
        }
      }
      merged.set(key, cur);
    }
  }
  return [...merged.entries()]
    // Name bei Gleichstand: sonst faellt der Schnitt bei topN je Abfrage anders,
    // und dieselbe Zeile haette in Liste und Knopf ein anderes Brett.
    .sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, topN)
    .map(([key, v]) => {
      const out: any = {
        [keyName]: key, count: v.count, sumPlacement: v.sumPlacement, games: v.games, carryItemGames: v.carryItemGames,
        gamesWithUnit: v.gamesWithUnit, gamesWithOutcome: v.gamesWithOutcome, top1: v.top1, top4: v.top4,
        star3Games: v.star3Games,
      };
      // Nur setzen, wenn die Quelle ueberhaupt Doppel-Units gemeldet hat: bei
      // Augments/Items gibt es das Feld nicht, dort bliebe es ein konstantes
      // 1 in jedem Eintrag. Die Konsumenten lesen `multiplicity ?? 1`.
      // Mindestprobe 5 wie im Aggregator, hier aber auf der SUMME ueber alle
      // Tage — sonst faellt ein seltenes Doppel-Cluster dauerhaft auf 1,0.
      if (v.dupGames > 0 && v.gamesWithUnit >= 5) {
        out.multiplicity = 1 + v.dupGames / v.gamesWithUnit;
      }
      if (v.carryAllRows > 0 && v.carryAllRows === v.rows) out.carryItemGamesAll = v.carryItemGamesAll;
      if (v.tankRows > 0 && v.tankRows === v.rows) out.tankItemGames = v.tankItemGames;
      if (nestedArrays) {
        for (const cfg of nestedArrays) {
          const counter = v.nested.get(cfg.field);
          if (!counter || counter.size === 0) continue;
          out[cfg.field] = [...counter.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, cfg.topN)
            .map(([apiName, count]) => ({ [cfg.innerKey]: apiName, count }));
        }
      }
      return out;
    });
}

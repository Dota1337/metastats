import { NextRequest, NextResponse } from 'next/server';
import {
  resolveFilters,
  callRpc,
  getAvailablePatches,
  getCrawlMetaRisingRows,
  getPatchRegionStarts,
} from '../../../lib/tft-supabase-reader';
import { cachedJson, maybeRedirectByPatchAlias } from '../../../lib/api-cache';
import { CURRENT_SET } from '../../../lib/current-set';
import { loadMetaPulseDiff, loadMetaPulseVelocity } from '../../../lib/meta-pulse-diff-snapshot';
import { compAssignReadable, compMarkedDays, NO_COMP_DAYS } from '../../../lib/comp-assign-server';
import { PATCH_DELTA_MIN_GAMES } from '../../../lib/tft-patch-delta';
import {
  compDeltaSides,
  compMinRowGames,
  joinPatchDiffRows,
  META_PULSE_DIFF_MIN_GAMES,
  META_PULSE_RISING_LOOKBACK_DAYS,
  metaPulseCompleteDay,
  META_PULSE_VELOCITY_MIN_GAMES,
  metaPulseRisingWindow,
  patchFirstFullDay,
  risingDayTypes,
  patchDiffWindowArgs,
  previousPatchOf,
  type MetaPulseVelocityRow,
} from '../../../lib/snapshot-matrix';
import { publicError } from '../../../lib/public-error';

// Drei Datenbank-Abfragen parallel.
export const maxDuration = 60;

// W5: Meta-Pulse — die „ich öffne metastats vor jeder Ranked-Session"-Page.
// Aggregiert die wichtigsten Pro-Signale in einer Server-Action:
//   • Velocity-Trending — was bewegt sich am stärksten in den letzten 3 Tagen
//   • Patch-Movers      — was hat der aktuelle Patch bewegt
// Eine Roundtrip statt 4 — die UI rendert alles ohne weitere Cascade.
//
// 1h-TTL (statt 6h wie sonst), damit die Page tatsächlich „aktuell" wirkt.

type VelocityRow = MetaPulseVelocityRow;

interface CompStatsRow {
  cluster_key: string;
  games: number;
  sum_placement: number;
  top4: number;
  top1: number;
  participants: number;
}

interface PatchDiffRow {
  key: string;
  currentGames: number;
  previousGames: number;
  currentAvgPlacement: number;
  previousAvgPlacement: number;
  deltaAvgPlacement: number;
  currentPickRate: number;
  previousPickRate: number;
  deltaPickRate: number;
  currentTop4Rate: number;
  previousTop4Rate: number;
  deltaTop4Rate: number;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const filters = await resolveFilters(searchParams);
  const buckets = filters.buckets;

  // Rising vergleicht die letzten N Tage (Zeitfenster der Filterleiste) mit den
  // N Tagen davor; ein `velocity`-Parameter alter Tabs wird ignoriert (07.12.2026).

  try {
    // Tages-Eingang je Region parallel zur Patch-Liste (Rising-Fenster: Anker
    // und Zaehlart je Tag). Fehler → null → kein Rising-Vergleich, Antwort degraded.
    const crawlMetaFrom = new Date(Date.now() - META_PULSE_RISING_LOOKBACK_DAYS * 86_400_000)
      .toISOString().slice(0, 10);
    const [patches, crawlMeta] = await Promise.all([
      getAvailablePatches(),
      getCrawlMetaRisingRows(filters.regions, Number(CURRENT_SET), crawlMetaFrom).catch(() => null),
    ]);
    // Plan E: redirect ?patch=current|previous auf konkreten Patch.
    // Bei meta-pulse ignoriert der Backend-Code den patch-Param eh (rendert
    // immer latestPatch), aber HTTP-Cache-Key wird patch-spezifisch — bei
    // Patch-Wechsel kein stale Cache mehr. Kein Plan-B-Boost, weil die Route
    // schon explizit 1h-TTL gewählt hat (kürzer als alle anderen Stats-APIs).
    const redirect = maybeRedirectByPatchAlias(request, patches);
    if (redirect) return redirect;
    // Gewaehlter Patch (2026-09-13): ?patch=current → neuester, ein konkreter
    // Patch aus der Liste → dieser (?patch=previous kommt oben schon als
    // Redirect auf den konkreten Patch an). Unbekannte Werte → neuester.
    // Verglichen wird mit dem Vorpatch nach previousPatchOf (juengster
    // frueherer Patch mit genug Datentagen, ein Kurz-Patch wird
    // uebersprungen) — dieselbe Regel wie publish-meta-pulse-diffs.mjs.
    // currentPatch/previousPatch in der Antwort meinen genau dieses Paar.
    const patchParam = searchParams.get('patch') || 'current';
    const selIdx = Math.max(0, patchParam === 'current' || patchParam === 'any'
      ? 0 : patches.findIndex(p => p.patch === patchParam));
    const sel = patches[selIdx];
    const cmp = sel ? previousPatchOf(patches, sel.patch) ?? undefined : undefined;
    const currentPatch = sel?.patch ?? null;
    const setNumber = sel?.set_number ?? CURRENT_SET;
    // Vorpatch aus einem anderen Set: kein sinnvoller Vergleich → Patch-Kaesten leer.
    const previousPatch = cmp && cmp.set_number === setNumber ? cmp.patch : null;

    // Rising-Vergleichsfenster: gemeinsame Rechnung mit der Box
    // (metaPulseRisingWindow) — unabhaengig vom gewaehlten Patch, immer das
    // laufende Set bis zum letzten vollstaendigen Tag.
    const DAY_MS = 86_400_000;
    const dayNum = (d?: string | null) => (d ? Math.floor(Date.parse(d) / DAY_MS) : NaN);
    const todayNum = Math.floor(Date.now() / DAY_MS);
    const risingSet = Number(CURRENT_SET);
    const setRows = crawlMeta ? crawlMeta.filter(r => Number(r.set_number) === risingSet) : null;
    const completeDay = setRows ? metaPulseCompleteDay(setRows, filters.regions, Date.now()) : null;
    // Ohne Tages-Eingang keine Aussage zur Zaehlart → leere Map = kein Vergleich.
    // Notschalter Fassung 1 (compAssignReadable): Fassung-2-Tage gelten als
    // gemischt → kein Rising statt Zahlen nach den Comps der anderen Fassung.
    const dayTypes = setRows
      ? new Map([...risingDayTypes(setRows.map(r => ({
        region: r.region, day: r.day, marked: r.catalog_id != null, rules: r.tft_comp_catalog?.rules_version ?? null,
      })), filters.regions)].map(([d, t]) => [d, compAssignReadable(t) ? t : 'mixed' as const]))
      : new Map();
    // Erster voller Set-Tag: Tag nach dem spaetesten Starttag einer Region im
    // aeltesten Patch der Liste (am Set-19-Start 8 Regionen am 01.12., 7 am 02.12.).
    const oldest = patches[patches.length - 1];
    const regionStarts = oldest ? await getPatchRegionStarts(Number(oldest.set_number), oldest.patch, String(oldest.first_day)) : null;
    const firstFullDay = oldest ? patchFirstFullDay(regionStarts, filters.regions, oldest.first_day) : null;
    const risingArgs = { requestedDays: filters.requestedDays, firstFullDay, dayTypes, todayNum };
    const win = metaPulseRisingWindow({ ...risingArgs, anchorDay: completeDay ?? patches[0]?.last_day ?? null });
    let usedWin = win;
    // Diff-Fenster (RPC zaehlt ab current_date) je Patch ab dessen erstem Tag;
    // der Patch-Filter schneidet den Rest ab. Ein gemeinsames Fenster bis zum
    // Vorpatch-Start lieferte fuer den laufenden Patch dasselbe Ergebnis in
    // 17,5 statt 2,8 s (gemessen 2026-10-01, master_plus, alle Regionen).
    const windowFrom = (first: number) => (Number.isFinite(first) ? Math.min(90, Math.max(1, todayNum - first + 1)) : 30);

    // Patch-Vergleich: vorgerechnet von der Box (nur region=all), sonst live.
    // Ein fehlgeschlagener Aufruf setzt `degraded` — die leere Liste darf dann
    // nicht eine Stunde in der Edge stehen bleiben.
    let degraded = !crawlMeta;
    let snapshotHits = 0;
    let velocityHit = false;
    // Zaehlart der Comp-Zeilen (Comp-Katalog Phase 3): Patch-Beweger nur
    // zwischen gleich gezaehlten Patches (compDeltaSides, eine Seite kann mehrere
    // Patches lesen), sonst leer. Rising prueft die Zaehlart je Tag selbst
    // (risingDayTypes).
    const marked = sel ? await compMarkedDays(Number(setNumber), filters.regions) : null;
    if (sel && !marked) degraded = true;
    const daysOf = (patch: string | null | undefined) => (patch ? marked?.get(patch) ?? NO_COMP_DAYS : NO_COMP_DAYS);
    const sidesAll = marked && sel && previousPatch ? compDeltaSides(marked, sel.patch, previousPatch) : null;
    const compSides = sidesAll && compAssignReadable(sidesAll.assign) ? sidesAll : null;
    const compAssign = compSides?.assign ?? null;
    const diffRows = async (p: typeof sel | undefined): Promise<CompStatsRow[]> => {
      if (!p || !compAssign) return [];
      const days = windowFrom(dayNum(p.first_day));
      const pre = await loadMetaPulseDiff({
        patch: p,
        closed: p.patch !== patches[0]?.patch,
        regionLabel: filters.regionLabel,
        regions: filters.regions,
        bucketLabel: filters.bucketLabel,
        buckets,
        assign: compAssign,
        days: daysOf(p.patch),
      });
      if (pre) { snapshotHits++; return pre; }
      // Klassische Seite eines gemischten Patches: nur Zeilen ab 8 Spielen (0107).
      const minRow = compMinRowGames(compAssign, daysOf(p.patch));
      // Genau der Patch bis zu seinem letzten Tag aus crawl_meta, wie die Box
      // (publish-meta-pulse-diffs.mjs, patchDiffWindowArgs). Ohne p_end_day
      // zaehlte die Funktion bis heute und nahme den Teiltag der 3-Stunden-
      // Stuecke mit (Plan Teil 3).
      return callRpc<CompStatsRow[]>('get_tft_comp_stats_for_diff', {
        p_regions: filters.regions,
        p_buckets: buckets,
        ...(patchDiffWindowArgs(p) ?? { p_days: days }),
        p_patch: p.patch,
        p_set: setNumber,
        p_min_games: META_PULSE_DIFF_MIN_GAMES,
        p_assign: compAssign,
        ...(minRow != null ? { p_min_row_games: minRow } : {}),
      }, 20000).catch(() => { degraded = true; return [] as CompStatsRow[]; });
    };
    // Eine Vergleichs-Seite: eine Zeile je Comp, auch ueber mehrere Patches.
    const diffSide = async (names: string[] | undefined): Promise<CompStatsRow[]> => {
      const lists = await Promise.all((names ?? []).map(n => diffRows(patches.find(p => p.patch === n))));
      const byKey = new Map<string, CompStatsRow>();
      for (const r of joinPatchDiffRows(lists)) {
        const cur = byKey.get(r.cluster_key);
        if (!cur) { byKey.set(r.cluster_key, { ...r }); continue; }
        cur.games = Number(cur.games) + Number(r.games);
        cur.sum_placement = Number(cur.sum_placement) + Number(r.sum_placement);
        cur.top4 = Number(cur.top4) + Number(r.top4);
        cur.top1 = Number(cur.top1) + Number(r.top1);
      }
      return [...byKey.values()];
    };

    // Fan out: alle drei Abfragen parallel. „KR voraus" ist seit 2026-09-28
    // raus — der Regionsvergleich auf der Seite laeuft ueber /api/tft/units.
    const [velocityRows, currentTopComps, prevTopComps] = await Promise.all([
      (async (): Promise<VelocityRow[]> => {
        // Keine zwei vollen, gleich gezaehlten Tage: kein Vergleich, Rising „—".
        if (win.mode === 'none') return [];
        // Velocity: vorgerechnet von der Box (nur region=all), sonst live.
        const scope = {
          regionLabel: filters.regionLabel, regions: filters.regions,
          bucketLabel: filters.bucketLabel, buckets, set: risingSet,
        };
        const pre = await loadMetaPulseVelocity({ ...scope, window: win });
        if (pre) { velocityHit = true; return pre; }
        // Neuer Tag gerade vollstaendig, die Box (stuendlich um :25) hat ihn noch
        // nicht gerechnet: das Fenster vom Vortag zeigen statt live ueber alle
        // Regionen zu rechnen (bei 2 × 7 Tagen kalt bis ~30 s).
        const prevAnchor = new Date(Date.parse(win.anchorDay + 'T00:00:00Z') - DAY_MS).toISOString().slice(0, 10);
        const prevWin = metaPulseRisingWindow({ ...risingArgs, anchorDay: prevAnchor });
        const prevPre = prevWin.mode === 'window' ? await loadMetaPulseVelocity({ ...scope, window: prevWin }) : null;
        if (prevPre) { velocityHit = true; usedWin = prevWin; return prevPre; }
        return callRpc<VelocityRow[]>('get_tft_comp_velocity', {
          p_regions: filters.regions,
          p_buckets: buckets,
          p_set: risingSet,
          p_patch: null,
          p_days: win.effDays,
          p_shift_days: win.effShift,
          p_anchor_offset_days: win.anchorOffsetDays,
          p_min_games: META_PULSE_VELOCITY_MIN_GAMES,
        }, 20000).catch(() => { degraded = true; return [] as VelocityRow[]; });
      })(),
      // Super-lean diff RPC (migration 0035) — scalar-only, drops the 10 MB
      // jsonb_agg payload the previous list-RPC carried for nothing here.
      diffSide(compSides?.current),
      diffSide(compSides?.previous),
    ]);

    // Velocity → Top Rising (most-improved avg-place over the comparison
    // window, with both windows above sample-size threshold).
    const rising = velocityRows
      // Mindestspiele je Fenster (User 03.12.2026: 150), dieselbe Zahl wie die RPC.
      .filter(v => v.games_now >= META_PULSE_VELOCITY_MIN_GAMES && v.games_prev >= META_PULSE_VELOCITY_MIN_GAMES)
      .map(v => ({
        clusterKey: v.cluster_key,
        deltaAvgPlace: v.sum_placement_now / v.games_now - v.sum_placement_prev / v.games_prev,
        avgPlaceNow: v.sum_placement_now / v.games_now,
        gamesNow: v.games_now,
      }))
      .filter(v => v.deltaAvgPlace < 0)
      .sort((a, b) => a.deltaAvgPlace - b.deltaAvgPlace)
      .slice(0, 5);

    // Patch movers — compute simple comp diff inline from the two RPC outputs.
    // Mindestspiele je Seite wie die Δ-Spalte der Listen (User 29.10.2026: 150
    // statt 80 — bei 2 Starttagen gegen den Vorpatch lagen 7 von 10 Bewegern
    // unter 200 Spielen und rauschten).
    const prevMap = new Map(prevTopComps.map(r => [r.cluster_key, r]));
    const patchDiffs: PatchDiffRow[] = [];
    for (const c of currentTopComps) {
      const p = prevMap.get(c.cluster_key);
      if (!p || c.games < PATCH_DELTA_MIN_GAMES || p.games < PATCH_DELTA_MIN_GAMES) continue;
      const cParts = Number(c.participants) || 1;
      const pParts = Number(p.participants) || 1;
      patchDiffs.push({
        key: c.cluster_key,
        currentGames: Number(c.games),
        previousGames: Number(p.games),
        currentAvgPlacement: Number(c.sum_placement) / Number(c.games),
        previousAvgPlacement: Number(p.sum_placement) / Number(p.games),
        deltaAvgPlacement: Number(c.sum_placement) / Number(c.games) - Number(p.sum_placement) / Number(p.games),
        currentPickRate: Number(c.games) / cParts,
        previousPickRate: Number(p.games) / pParts,
        deltaPickRate: Number(c.games) / cParts - Number(p.games) / pParts,
        currentTop4Rate: Number(c.top4) / Number(c.games),
        previousTop4Rate: Number(p.top4) / Number(p.games),
        deltaTop4Rate: Number(c.top4) / Number(c.games) - Number(p.top4) / Number(p.games),
      });
    }
    const patchWinners = patchDiffs.filter(d => d.deltaAvgPlacement < 0)
      .sort((a, b) => a.deltaAvgPlacement - b.deltaAvgPlacement).slice(0, 5);
    const patchLosers = patchDiffs.filter(d => d.deltaAvgPlacement > 0)
      .sort((a, b) => b.deltaAvgPlacement - a.deltaAvgPlacement).slice(0, 5);

    const res = cachedJson({
      hasData: true,
      currentPatch,
      previousPatch,
      // Gewaehlter Patch und sein Vergleichspatch (gleich currentPatch/previousPatch).
      selectedPatch: currentPatch,
      comparePatch: previousPatch,
      bucket: filters.bucketLabel,
      region: filters.regionLabel,
      requestedDays: filters.requestedDays,
      // Tatsaechlich genutztes Fenster: N Tage gegen die N Tage davor (kann
      // kleiner sein als gewaehlt, solange das Set noch jung ist).
      velocityShift: usedWin.effShift,
      velocityDays: usedWin.effDays,
      velocityMode: usedWin.mode,
      velocityAnchor: usedWin.mode === 'window' ? usedWin.anchorDay : null,
      patches,
      rising,
      // Uebergang: noch offene alte Tabs lesen krAhead.length.
      krAhead: [],
      patchWinners,
      patchLosers,
      counts: {
        rising: rising.length,
        krAhead: 0,
        patchSampled: patchDiffs.length,
      },
    }, {
      // Shorter TTL than the rest of the stats APIs because Meta-Pulse is the
      // "what's hot right now" page — 6h staleness would defeat the purpose.
      cache: 'public, s-maxage=3600, stale-while-revalidate=21600',
      degraded,
    });
    // Welche Teile aus der Vorrechnung kamen (diff = Patch-Vergleiche, 0-2).
    res.headers.set('x-snapshot', `meta-pulse:diff=${snapshotHits},velocity=${velocityHit ? 1 : 0}`);
    return res;
  } catch (e: any) {
    return NextResponse.json({ hasData: false, error: publicError('tft/meta-pulse', e, 'stats_unavailable') }, { status: 502 });
  }
}

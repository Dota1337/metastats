import { NextRequest } from 'next/server';
import { expandRegions, expandBuckets, resolveDataEnd } from '../../../../lib/tft-supabase-reader';
import { cachedJson } from '../../../../lib/api-cache';
import { compCatalogStateForFilters, compKeyOf, type CompCatalogView } from '../../../../lib/tft-comp-catalog-resolver';
import { loadTrendFile } from '../../../../lib/comp-trend-server';
import { addDays, trendGroupFor } from '../../../../lib/comp-trend-files.mjs';
import { TFT_DEFAULT_BUCKET } from '../../../../lib/tft-tier-bucket';
import {
  buildDayDelta, catalogSwitches, comparableDays, dayTotals, sameCompAcross, sumByComp,
  DAY_DELTA_MAX, type DayDeltaResponse,
} from '../../../../lib/tft-comp-day-delta';

// /api/tft/comps/day-delta?region=&bucket=&end=<letzter voller Tag der Liste>
// Tages-Pfeile der Comp-Liste (Regeln: app/lib/tft-comp-day-delta.ts): je Comp
// die Summen des letzten vollen Tags und der sieben Tage davor, eine Antwort
// fuer alle Zeitfenster. Quelle sind nur die Verlaufsdateien der Box — kein
// Live-Weg: fehlt die Datei, zeigt die Liste keine Pfeile.
// Notschalter COMP_DAY_DELTA=0.

type State = { view: CompCatalogView | null; failed: boolean };
const broken = (s: State) => s.failed || !s.view || !!s.view.mergeFailed || s.view.lastGoodAgeMs != null;

export async function GET(request: NextRequest) {
  // Ohne Daten immer kurz gemerkt, sonst fehlten die Pfeile sechs Stunden.
  const none = (reason: string) => cachedJson({ hasData: false, reason } satisfies DayDeltaResponse, { degraded: true });
  if (process.env.COMP_DAY_DELTA === '0') return none('off');
  const { searchParams } = new URL(request.url);
  const regions = expandRegions(searchParams.get('region') || 'all');
  const buckets = expandBuckets(searchParams.get('bucket') || TFT_DEFAULT_BUCKET);
  const group = trendGroupFor(regions, buckets);
  if (!group) return none('group');

  try {
    const end = await resolveDataEnd(searchParams.get('end'));
    if (!end) return none('end');
    const file = await loadTrendFile(end, group.region, group.bucket, regions, buckets);
    if (!file?.dayInfo) return none('pending');

    const days = Array.from({ length: DAY_DELTA_MAX + 1 }, (_, n) => addDays(end, -n));
    const info = days.map(d => file.dayInfo?.[file.days.indexOf(d)] ?? null);
    const ok = comparableDays(info);
    const last = ok.lastIndexOf(true);
    if (last < 1) return none('days');
    const setNumber = info[0]!.s!;

    // Sicht ueber alle verglichenen Tage, ohne Patch-Filter: der neueste Katalog
    // gewinnt, seine Namen sind die der Liste; aeltere Tage behalten ihre Zeilen.
    const viewFor = (start: string, stop: string, span: number) => compCatalogStateForFilters(
      { patchFilter: null, setNumber, startDay: start, endDay: stop, days: span });
    const switches = catalogSwitches(info.slice(0, last + 1));
    const ends = [...new Set(switches.flatMap(s => [s.older, s.newer]))];
    const allRegions = expandRegions('all');
    const allBuckets = expandBuckets('all');
    const [main, shareFile, ...single] = await Promise.all([
      viewFor(days[last], end, last + 1),
      switches.length ? loadTrendFile(end, 'all', 'all', allRegions, allBuckets) : null,
      ...ends.map(n => viewFor(days[n], days[n], 1)),
    ]);
    if (broken(main) || single.some(broken) || (switches.length && !shareFile)) return none('catalog');

    const view = main.view!;
    const keyOf = (ck: string) => compKeyOf(view, ck);
    const catalogAt = new Map(ends.map((n, i) => [n, single[i].view!.comps]));
    const shares = shareFile ? sumByComp(shareFile, days, keyOf) : new Map<string, [number, number][]>();
    const totals = dayTotals(shares, days.length);
    const comps = buildDayDelta({
      days,
      info,
      sums: sumByComp(file, days, keyOf),
      switches: switches.map(sw => ({
        older: sw.older,
        same: (key: string) => sameCompAcross(key, sw, catalogAt.get(sw.older), catalogAt.get(sw.newer), shares, totals),
      })),
    });
    return cachedJson({ hasData: true, days, comps } satisfies DayDeltaResponse);
  } catch (e) {
    console.error('[comps/day-delta]', (e as Error)?.message ?? e);
    return none('error');
  }
}

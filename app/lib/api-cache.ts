import { NextRequest, NextResponse } from 'next/server';
import type { PatchInfo } from './tft-supabase-reader';
import { previousPatchOf } from './snapshot-matrix';

// Shared cache headers for TFT stats APIs. The underlying data only refreshes
// once a day (Hetzner daily-crawl: 00:00 UTC start, fresh by ~09:00 UTC), so a
// 5-min TTL meant every filter combo went cold every 5 min and paid the full
// Supabase RPC again. We now cache for 6h and serve-stale for 24h: once a combo
// is warmed it stays warm all day, and the first request after the daily crawl
// gets the stale (still-correct-for-most-of-the-day) copy instantly while the
// new data revalidates in the background — the user never waits on a cold RPC.
// The tft-stats-cache-warm workflow pre-warms the popular combos at 09:30 UTC
// so even the first morning visitor lands on a HIT.
export const STATS_CACHE_CONTROL = 'public, s-maxage=21600, stale-while-revalidate=86400';

// Plan B (Patch-Changed-Boost): in den ersten 4h nach einem Patch-Drop sind die
// Stats-Daten besonders volatil — der Crawler schreibt im 15-min-Takt neue
// Rows, Comp-Avg-Place und Pick-Rate-Sample sind dünn und ändern sich rapide.
// Wir cachen dann nur 5min, damit das Pre-Patch-Fenster nicht 6h lang den
// Eindruck "Comp X ist tot" festschreibt, obwohl gerade ein paar hundert
// frische Spiele reinkommen.
export const STATS_CACHE_CONTROL_FRESH = 'public, s-maxage=300, stale-while-revalidate=3600';

// Selten bewegte Bestaende: Pro-Roster, Turniere, Patch-Metadaten. Quelle ist
// ein Crawler-Lauf oder eine Datei im Repo, nicht der Tages-Aggregat-Zyklus —
// 1h frisch reicht, damit ein Patch-Drop binnen einer Stunde sichtbar ist, und
// der 24h-SWR traegt den Rest ohne Cold-Miss.
export const SLOW_CACHE_CONTROL = 'public, s-maxage=3600, stale-while-revalidate=86400';

// Ableitungen aus DDragon/Riot-Assets. Kuerzer als oben, weil ein Patch dort
// mitten am Tag durchschlagen kann.
export const ASSET_CACHE_CONTROL = 'public, s-maxage=1800, stale-while-revalidate=21600';

// Bild-Proxy (`app/api/img/[...p]`). Weicht bewusst von ASSET_CACHE_CONTROL ab:
// dort geht es um *Ableitungen* aus Asset-Daten (JSON, kann sich mit einem Patch
// inhaltlich aendern), hier um die Bilddatei selbst. Deren Pfad traegt bei
// set-spezifischen Assets die Set-Nummer im Namen (`..._square.tft_set17.png`) —
// ein neues Set liefert Geschwister, keine Ueberschreibungen.
//
// Kein `immutable`: der `latest/`-Kanal von CommunityDragon ist beweglich, die
// Quelle selbst verspricht nur `max-age=3600`. Ein set-neutrales Icon
// (assets/ux/traiticons/*) kann unter demselben Pfad neue Bytes bekommen.
//
// Zwei Header, weil Vercels CDN `s-maxage`/`stale-while-revalidate` aus dem
// Cache-Control streicht, bevor die Antwort den Browser erreicht. Ohne eigenes
// `max-age` holt jeder Reload alle Icons erneut von der Edge.
export const IMG_CACHE_CONTROL = 'public, max-age=86400';
// `stale-if-error`: liefert die Edge einen Fehler von uns, darf sie eine Woche
// lang die zuletzt gute Kopie zeigen statt eines kaputten Bildes.
export const IMG_CDN_CACHE_CONTROL = 'public, s-maxage=604800, stale-while-revalidate=86400, stale-if-error=604800';

// Degradierte Antwort: technisch 200, inhaltlich leer, weil eine Quelle
// gerade nicht liefert. Der Statuscode allein reicht als Erkennungsmerkmal
// nicht — genau daran haengt der teuerste Fehlerfall: eine leere Liste mit
// 6h-TTL schreibt einen kurzen Ausfall fuer den halben Tag fest. Deshalb
// entscheidet der Aufrufer anhand seines Payloads, nicht anhand des Codes.
export const DEGRADED_CACHE_CONTROL = 'public, s-maxage=10, stale-while-revalidate=60';

// Gemessen leer (Set-Start: niemand ist Master, Rising ohne Kandidaten): kein
// Ausfall, deshalb OHNE X-Degraded — die Route-Spiegel der Box zaehlen die
// Ansicht dann als „leer“ statt als Fehler (04.12.2026: Rising-Spiegel riss
// viermal das 20-Minuten-Limit). Trotzdem kurz, damit die erste gefuellte
// Liste nach Minuten statt Stunden erscheint.
export const EMPTY_CACHE_CONTROL = DEGRADED_CACHE_CONTROL;

// Wie lange der BROWSER eine Stats-Antwort behalten darf.
//
// Bis 2026-09-01 bekam er gar nichts: Vercels CDN streicht `s-maxage` und
// `stale-while-revalidate` aus dem Cache-Control, bevor die Antwort den Browser
// erreicht, `max-age` laesst es durch. Uebrig blieb ein nacktes `public` —
// gemessen an /api/tft/comps, und das sind 483 KB, die bei jedem Reiter-Wechsel
// und jedem Zurueck-Klick neu ueber die Leitung gingen, obwohl die Edge sie
// sofort liefern konnte.
//
// 60 Sekunden, nicht mehr. Ein einmal ausgelieferter `max-age` laesst sich
// nicht zurueckrufen — weder `revalidatePath` noch ein Deploy erreichen den
// Browser des Besuchers. Genau daran ist am 2026-08-24 der Vorschlag
// gescheitert, `/tft-assets.json` laenger zu halten: ein Set-Wechsel haette das
// alte Set fuer die Cache-Dauer festgeschrieben. Eine Minute deckt den
// Reiter-Wechsel ab und ist kurz genug, dass ein Fehler von selbst herausfaellt.
export const BROWSER_CACHE_CONTROL = 'public, max-age=60';

/**
 * Die drei Kopfzeilen als Objekt — fuer die Handvoll Routen, die ihre Antwort
 * selbst zusammenbauen und deshalb nicht durch `cachedJson` gehen (Varianten-
 * Auswahl der Comp-Detailseite, Match-Explorer, One-Tricks). Ohne sie haetten
 * ausgerechnet drei sichtbare Reiter weiter keinen Browser-Cache.
 */
export function cacheHeaders(cdnCacheControl: string, tag = 'tft-api'): Record<string, string> {
  return {
    'Cache-Control': BROWSER_CACHE_CONTROL,
    'Vercel-CDN-Cache-Control': cdnCacheControl,
    'Vercel-Cache-Tag': tag,
  };
}

export function cachedJson(
  data: unknown,
  opts: { cache?: string; degraded?: boolean } = {},
) {
  // Degradierte Antwort: inhaltlich leer, weil eine Quelle gerade nicht
  // liefert. Die darf der Browser NICHT eine Minute lang behalten — sonst
  // sieht der Besucher die leere Liste weiter, obwohl die Edge laengst wieder
  // echte Daten hat. Bleibt deshalb auf einer einzigen Kopfzeile wie bisher.
  if (opts.degraded) {
    return NextResponse.json(data, {
      // X-Degraded: Erkennungsmerkmal fuer die Route-Spiegel der Box
      // (scripts/publish-route-mirrors.mjs) — eine halbe Antwort darf nie als
      // Datei abgelegt werden. Die Edge streicht s-maxage aus Cache-Control,
      // die Kopfzeile oben taugt dafuer also nicht.
      headers: { 'Cache-Control': DEGRADED_CACHE_CONTROL, 'X-Degraded': '1' },
    });
  }
  // Zwei Kopfzeilen wie im Bild-Proxy (app/api/img/[...p]/route.ts:76-79):
  // `Cache-Control` gilt fuer den Browser, `Vercel-CDN-Cache-Control` fuer die
  // Edge und hat dort Vorrang. Die langen Zeiten (6h frisch, 24h stale) bleiben
  // damit unveraendert dort, wo sie hingehoeren.
  return NextResponse.json(data, {
    headers: {
      'Cache-Control': BROWSER_CACHE_CONTROL,
      'Vercel-CDN-Cache-Control': opts.cache || STATS_CACHE_CONTROL,
      // Purge-Knopf, analog zum Bild-Proxy. Kostet nichts, solange er nicht
      // benutzt wird, und ist der einzige Weg, die Edge gezielt zu leeren,
      // ohne neu zu deployen.
      'Vercel-Cache-Tag': 'tft-api',
    },
  });
}

// Plan B: Patch-Changed-Boost. Wenn der jüngste Patch-Eintrag in crawl_meta
// jünger ist als 4h (gemessen am `first_day`-Anker), liefere ein kürzeres TTL.
// Das wirkt am Tag nach Patch-Drop für die ersten ~4h: Cache-Warmer und
// erste User sehen alle 5min frische Daten, statt 6h auf der ersten thin-Sample
// festzukleben. Nach 4h zurück auf den normalen Tages-Rhythmus.
export function cacheControlForPatches(patches: PatchInfo[]): string {
  if (patches.length === 0) return STATS_CACHE_CONTROL;
  const latest = patches[0];
  if (!latest?.first_day) return STATS_CACHE_CONTROL;
  const firstDayMs = new Date(latest.first_day + 'T00:00:00Z').getTime();
  if (!Number.isFinite(firstDayMs)) return STATS_CACHE_CONTROL;
  const ageMs = Date.now() - firstDayMs;
  if (ageMs >= 0 && ageMs < 4 * 60 * 60 * 1000) {
    return STATS_CACHE_CONTROL_FRESH;
  }
  return STATS_CACHE_CONTROL;
}

// Plan E (Per-Patch-Cache-Key): redirect ?patch=current oder ?patch=previous
// auf den konkret resolved Patch (z.B. 17.5b) per HTTP 307. Damit ist der
// Edge-Cache-Key patch-spezifisch — alte Patches behalten ihren 6h-Cache
// dauerhaft (sie ändern sich nicht mehr), nur der "current"-Alias geht kurz
// cold wenn ein neuer Patch online geht. Der Redirect selbst hat ein kurzes
// TTL (5min), damit der Alias bei Patch-Wechsel innerhalb 5min auf den neuen
// konkreten Patch zeigt.
//
// Caller pattern in jeder Stats-Route:
//   const patches = await getAvailablePatches();
//   const redirect = maybeRedirectByPatchAlias(request, patches);
//   if (redirect) return redirect;
//   ... // rest mit await resolveFilters(...) (nutzt den cached patches)
//   return cachedJson(data, { cache: cacheControlForPatches(patches) });
export function maybeRedirectByPatchAlias(
  request: NextRequest,
  patches: PatchInfo[],
): NextResponse | null {
  const url = new URL(request.url);
  const requested = url.searchParams.get('patch');
  // ?patch=current ist seit der Patch-Aggregations-Umstellung KEINE Alias-Form
  // mehr, sondern eine eigene Semantik (patchübergreifende Aggregation +
  // Display-Patch = der jüngste). Daher nicht redirecten — der Aggregations-
  // Snapshot wird beim nächsten Crawl-Lauf regeneriert und kann unter dem
  // stabilen Key "current" gecached werden.
  if (requested !== 'previous') return null;
  // Dieselbe Vorpatch-Regel wie resolveFilters (previousPatchOf).
  const resolved = previousPatchOf(patches, patches[0]?.patch)?.patch ?? null;
  if (!resolved || resolved === requested) return null;
  url.searchParams.set('patch', resolved);
  return NextResponse.redirect(url, {
    status: 307,
    headers: {
      // 5min frisch + 1h SWR. Bei Patch-Wechsel ist der Alias nach max. 5min
      // auf den neuen konkreten Patch umgebogen. Der alte konkrete Patch
      // behält seinen langen Cache (er ändert sich nie wieder).
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
    },
  });
}

// Definition der Snapshot-Matrix für die Stats-Endpoints.
//
// Phase 1: für jeden Hot-Path-Endpoint definieren wir die Filter-Permutationen,
// die der nightly Crawler-Hook als statisches JSON nach Vercel-Blob schreibt.
// Die Liste hier ist die Single-Source-Of-Truth — Publisher iteriert darüber,
// API-Routes erzeugen ihren Lookup-Key nach derselben Logik, das Manifest
// markiert verfügbare Snapshots.
//
// Trade-off: ~80 % der gemessenen Traffic-Combos abdecken, nicht jede
// theoretisch mögliche. Was nicht abgedeckt ist, fällt graceful auf den
// existierenden Live-Calc-Pfad zurück.

export type SnapshotEndpoint = 'comps' | 'units' | 'items' | 'traits' | 'comps-detail' | 'detail-builds';

export interface SnapshotPermutation {
  patch: 'current' | 'previous';   // alias-Form, der Publisher resolved
  region: string;                  // 'all' | 'west' | 'asia' | platform-routing
  days: number;                    // 1..7
  bucket: string;                  // 'master_plus' | 'all' | 'diamond_plus' | ...
  minGames: number;                // RPC-Threshold, identisch zu Route-Default
  slug?: string;                   // nur fuer comps-detail: cluster_key
  // Zusatz-Permutation: Fehler zaehlen nicht in die 2-%-Quote des Publishers
  // (alter Eintrag wird weitergetragen, die Route rechnet sonst live).
  optional?: boolean;
}

interface SnapshotEndpointSpec {
  apiPath: string;                 // /api/tft/<endpoint>
  permutations: SnapshotPermutation[];
}

// Hot-Path Filter-Achsen: die UI-Defaults plus die häufigsten Switch-Operationen.
// patch=current ist immer dabei; patch=previous nur für Stats-Endpoints, weil
// die Velocity / Patch-Diff-Surfaces den Vergleich brauchen.
//
// Exported damit publish-snapshot-bundle.mjs sie via auto-generated
// snapshot-matrix.generated.mjs (siehe scripts/build-snapshot-matrix.mjs)
// importieren kann — Single-Source-of-Truth ohne Drift-Risiko zwischen
// TS-Konsumenten (Vercel-Routes) und MJS-Konsumenten (Hetzner-Publisher).
// Multi-Review-Verdict 2026-06-25: Option C (TS-SoT + tsc-Generate).
export const PRIMARY_REGIONS = ['all', 'west', 'asia', 'euw1', 'na1', 'kr'] as const;
export const SECONDARY_REGIONS = ['eun1', 'br1', 'sg2', 'jp1', 'tw2'] as const;
export const PRIMARY_DAYS = [1, 3, 7] as const;
// emerald_plus / platinum_plus seit 2026-09-13: live gerechnet liefen beide auf
// "alle Regionen × 7 Tage" nach 8,2 s in den Abbruch (502).
export const PRIMARY_BUCKETS = ['master_plus', 'all', 'diamond_plus', 'emerald_plus', 'platinum_plus'] as const;

// Detail-Permutationen-Achsen (publish-snapshot-bundle.mjs Detail-Welle).
// Vor 2026-06-25 lebten diese NUR im Publisher (echte Drift) — wandern jetzt
// in den SoT damit TS-Layer auch davon weiß und potentielle Detail-Lookup-
// Validation auf publizierte Achsen möglich wird (YAGNI: nicht jetzt einbauen).
//
// Achsen-Revision 2026-08-17 (perf-critic + data-skeptic, alles live gemessen):
//   - Regionen: `west`/`asia` sind aus dem Detail-Dropdown NICHT waehlbar
//     (page.tsx REGIONS) und belegten trotzdem die Haelfte der Blobs. Ersetzt
//     durch die erreichbaren Top-Regionen.
//   - Days: seit 2026-09-13 uebernimmt die Detail-Page das Zeitfenster der
//     Liste (1/3/7 Tage, Default 3) statt fix 14 → alle drei vorrendern.
//   - Patches: `previous` × 1d lieferte `hasData:false` (kein Key), und der
//     Vorgaenger-Patch faellt binnen Tagen komplett aus dem 7d-Fenster.
//   - Buckets: `diamond_plus` ist der API/UI-Default und hatte 0 von 523
//     Detail-Keys — genau der gemeldete „Keine Daten"-Fall.
//   - minGames: MUSS 30 sein (= was die Page fragt). Mit 490 publiziert
//     verschiebt sich die Family-Aggregation messbar (12.812 → 12.402 Spiele,
//     5 → 3 Member) und der Snapshot ankert teilweise auf einer ANDEREN Comp.
//   - Regionen seit 10.12.2026 nur noch `all` (User-Entscheid): 402 von 411
//     Detail-Abrufen kamen mit Region alle, euw1/na1 0, kr 1 (Protokollzeilen
//     [comps-detail-usage] 07:42–14:12 MEZ). euw1/na1/kr rechnet die Seite bei
//     Bedarf live wie alle anderen Regionen. Spart 1.800 von 2.400 Laeufen und
//     ~73 % des Manifests; Zeit nur ~20–40 %, weil `all` die schweren sind.
export const DETAIL_REGIONS = ['all'] as const;
export const DETAIL_DAYS = [1, 3, 7] as const;
export const DETAIL_PATCHES = ['current'] as const;
// `all` seit 02.12.2026 und zuerst: Standard-Rang jeder Seite (TFT_DEFAULT_BUCKET,
// tft-tier-bucket.ts). Fehlte er, stand auf jeder Comp-Seite ohne Rang in der
// Adresse nichts — auch fuer Google (40 von 40 Seiten der Sitemap leer).
export const DETAIL_BUCKETS = ['all', 'master_plus', 'diamond_plus', 'emerald_plus', 'platinum_plus'] as const;
export const DETAIL_MIN_GAMES = 30 as const;
export const DETAIL_TOP_N = 30 as const;

export function buildListMatrix(opts: {
  patches: Array<'current' | 'previous'>;
  regions: ReadonlyArray<string>;
  days: ReadonlyArray<number>;
  buckets: ReadonlyArray<string>;
  minGames: number | ((days: number) => number);
}): SnapshotPermutation[] {
  const out: SnapshotPermutation[] = [];
  for (const patch of opts.patches) {
    for (const region of opts.regions) {
      for (const days of opts.days) {
        for (const bucket of opts.buckets) {
          const minGames = typeof opts.minGames === 'function'
            ? opts.minGames(days)
            : opts.minGames;
          out.push({ patch, region, days, bucket, minGames });
        }
      }
    }
  }
  return out;
}

// Comp-Listing: minGames skaliert mit Tagesfenster (70 × days), gecappt bei
// 14 Tagen. Muss synchron bleiben mit dem Default in app/api/tft/comps/route.ts.
export const compsMinGames = (days: number) => 70 * Math.min(days, 14);

export const SNAPSHOT_MATRIX: Record<SnapshotEndpoint, SnapshotEndpointSpec> = {
  // /api/tft/comps default in der UI: bucket=diamond_plus, region=all, days=3.
  // Primary-Regionen + Primary-Buckets × 3 Days × 2 Patches = 180 Permutationen.
  comps: {
    apiPath: '/api/tft/comps',
    permutations: buildListMatrix({
      patches: ['current', 'previous'],
      regions: PRIMARY_REGIONS,
      days: PRIMARY_DAYS,
      buckets: PRIMARY_BUCKETS,
      // 0 = ohne ?minGames abrufen wie die Seite selbst: die Route waehlt dann
      // die angepasste Schwelle (seit 2026-10-02 in der Abfrage). Vorher war
      // der Payload fester gefiltert und Einzelregionen liefen live in die
      // 8-s-Grenze.
      minGames: 0,
    }).concat(
      // Region „alle" fuer die uebrigen Tagesfenster 2/4/5/6: live reisst die
      // Abfrage dort die 8-s-Grenze der Besucher (502 am 02./03.10.2026). Der
      // Publisher liest die Vorab-Liste (Migration 0070) mit 25 s Zeit.
      buildListMatrix({
        patches: ['current', 'previous'],
        regions: ['all'],
        days: [2, 4, 5, 6],
        buckets: PRIMARY_BUCKETS,
        minGames: 0,
      }).map(p => ({ ...p, optional: true })),
    ),
  },
  // /api/tft/units default: bucket=diamond_plus, region=all, days=3.
  // Units-Listing wird häufig pro Region angesehen → mehr Regionen rein.
  // 11 Regionen × 3 Days × 3 Buckets × 2 Patches = 198. Etwas reich, aber
  // /tft/units ist eine der meist-besuchten Pages.
  units: {
    apiPath: '/api/tft/units',
    permutations: buildListMatrix({
      patches: ['current', 'previous'],
      regions: [...PRIMARY_REGIONS, ...SECONDARY_REGIONS],
      days: PRIMARY_DAYS,
      buckets: PRIMARY_BUCKETS,
      minGames: 0,
    }),
  },
  // /api/tft/items: gleiche Filter-Achsen wie units.
  items: {
    apiPath: '/api/tft/items',
    permutations: buildListMatrix({
      patches: ['current', 'previous'],
      regions: [...PRIMARY_REGIONS, ...SECONDARY_REGIONS],
      days: PRIMARY_DAYS,
      buckets: PRIMARY_BUCKETS,
      minGames: 0,
    }),
  },
  // /api/tft/traits: kleinere Surfaces, nur Default-Achsen.
  traits: {
    apiPath: '/api/tft/traits',
    permutations: buildListMatrix({
      patches: ['current', 'previous'],
      regions: PRIMARY_REGIONS,
      days: PRIMARY_DAYS,
      buckets: PRIMARY_BUCKETS,
      minGames: 0,
    }),
  },
  // /api/tft/augments wird bewusst NICHT vorgerendert — die Route liefert
  // per Design `hasData:false` (Riot-Restriction auf Augment-Stats). Das
  // /tft/augments-Listing rendert aus dem statischen CDragon-Asset-Bundle.
  //
  // /api/tft/comps?slug=… (Detail-Pfad) ist in der Matrix mit leerer
  // permutations-Liste, weil Top-N-Slugs erst zur Laufzeit aus dem
  // Listing-Snapshot-Output extrahiert werden (perf-critic Phase 2). Der
  // Publisher iteriert in einer 2. Phase ueber listingPayload.comps[0..30]
  // und produziert pro slug × Default-Achse (region × days × patch ×
  // bucket=master_plus × variant=family) ~24 Permutationen.
  'comps-detail': {
    apiPath: '/api/tft/comps',
    permutations: [],
  },
  // Item-Bloecke der Unit- und Item-Detailseiten (0096, User 15.10.2026
  // „Standardansicht sofort"): EIN Stand mit allen Units und Items, nur fuer
  // die Standardansicht der Detailseiten (detailFiltersFrom: alle Regionen,
  // 3 Tage, alle Raenge). Andere Filter rechnen live je id
  // (app/lib/tft-detail-builds.ts). optional: ein Fehlschlag traegt den
  // Vorlauf weiter und kippt den Nachtlauf nicht.
  'detail-builds': {
    apiPath: '/api/tft/detail-builds',
    permutations: [{ patch: 'current', region: 'all', days: 3, bucket: 'all', minGames: 0, optional: true }],
  },
};

// Stabiler, dateisystem-sicherer Lookup-Key. ResolvedPatch (z.B. "17.5") statt
// 'current'/'previous'-Alias, damit ein neuer Patch automatisch einen neuen Key
// kriegt und stale Snapshots nicht versehentlich verwendet werden.
export function snapshotKey(endpoint: SnapshotEndpoint, p: {
  patch: string;
  region: string;
  days: number;
  bucket: string;
  minGames: number;
  slug?: string;
}): string {
  const patch = p.patch.replace(/[^A-Za-z0-9._-]/g, '_');
  const region = p.region.replace(/[^a-z0-9]/gi, '_');
  const bucket = p.bucket.replace(/[^a-z0-9_]/gi, '_');
  if (endpoint === 'comps-detail') {
    const slugSafe = (p.slug || '').replace(/[^A-Za-z0-9._-]/g, '_');
    return `${endpoint}/${patch}/${slugSafe}__${region}__${p.days}d__${bucket}.json`;
  }
  return `${endpoint}/${patch}/${region}__${p.days}d__${bucket}__mg${p.minGames}.json`;
}

// Detail-Vorrat je Comp-Familie (SEO-Plan Schritt 5b, E2): EIN Stand je
// Familie (`<trait>__<carry>`, familyKeyForMerge) statt je Slug — die
// Detail-Route antwortet fuer alle Mitglieds-Slugs gleich (bis auf
// aliasedFromFamily.anchorSlug), die Lese-Funktion app/lib/comp-detail-snapshot.ts
// prueft die Mitgliedschaft. Eigener Unterordner `family/`, damit Familien- und
// Slug-Schluessel nie zusammenfallen; `__` der Familie wird zu `.`, damit
// `__` weiter nur die Achsen trennt. Erstes Segment (Welle) bleibt
// `comps-detail` (Vertrag minPerWave). Bleibt import-frei: der Erzeuger
// uebersetzt nur diese Datei (build-snapshot-matrix.mjs).
export function compFamilySnapshotKey(p: {
  patch: string;
  region: string;
  days: number;
  bucket: string;
  family: string;
}): string {
  const patch = p.patch.replace(/[^A-Za-z0-9._-]/g, '_');
  const region = p.region.replace(/[^a-z0-9]/gi, '_');
  const bucket = p.bucket.replace(/[^a-z0-9_]/gi, '_');
  const family = p.family.replace(/__/g, '.').replace(/[^A-Za-z0-9._-]/g, '_');
  return `comps-detail/${patch}/family/${family}__${region}__${p.days}d__${bucket}.json`;
}

// Stable canonical form for matching incoming requests against the matrix.
export function normalizeSnapshotRequest(p: {
  patch: string | null;
  region: string;
  days: number;
  bucket: string;
  minGames: number;
  slug?: string;
}): { patch: string; region: string; days: number; bucket: string; minGames: number; slug?: string } | null {
  if (!p.patch) return null;
  return {
    patch: p.patch,
    region: p.region || 'all',
    days: p.days,
    bucket: p.bucket || 'all',
    minGames: p.minGames,
    slug: p.slug,
  };
}

// ---------------------------------------------------------------------------
// Tagesfenster der Listen-Abfragen
//
// Steht hier (und nicht im Reader), weil zwei Seiten dasselbe Fenster rechnen
// muessen: die Route (tft-supabase-reader.ts resolveFilters) und das Box-Skript
// scripts/precompute-comp-windows.mjs, das ueber die generierte .mjs liest.
// Rechnen beide verschieden, findet die Route ihre Vorab-Liste nie.
//
// Stale-Data-Bump: liegt der letzte Stats-Tag hinter `current_date`, wuerde
// „Letzter Tag" ein leeres Fenster sehen. Das Fenster wird so weit gedehnt, dass
// der letzte verfuegbare Tag drin liegt (RPC-Filter `day >= current_date - p_days`).
// Ohne Patch-Filter darf die Dehnung nicht vor den Start des Patches reichen —
// sonst mischt „Letzter Tag" nach einem Ausfall Tage des Vorpatches hinein.
const DAY_MS = 86_400_000;

function utcMidnight(d: Date): Date {
  const t = new Date(d.getTime());
  t.setUTCHours(0, 0, 0, 0);
  return t;
}

export function listWindowDays(o: {
  requestedDays: number;
  patchFilter: string | null;
  patchStartDay: string | null;
  // Letzter Datentag des gefilterten Patches. Endet er vor dem neuesten
  // Datentag, zaehlt das Fenster ab SEINEM letzten Tag — sonst laege
  // „3 Tage" fuer den Vorpatch ganz hinter dessen Ende (gemessen 2026-10-02:
  // 18.2 / 3 Tage → 0 Comps).
  patchEndDay?: string | null;
  latestDay: string | null | undefined;
  today: Date;
}): { days: number; anchorOffsetDays: number } {
  let days = o.requestedDays;
  let anchorOffsetDays = 0;
  if (o.latestDay) {
    const today = utcMidnight(o.today);
    const latest = new Date(o.latestDay + 'T00:00:00Z');
    const staleness = Math.max(0, Math.floor((today.getTime() - latest.getTime()) / DAY_MS));
    const ended = o.patchFilter != null && o.patchEndDay != null && o.patchEndDay < o.latestDay;
    const anchor = ended ? new Date(o.patchEndDay + 'T00:00:00Z') : latest;
    const anchorStale = Math.max(0, Math.floor((today.getTime() - anchor.getTime()) / DAY_MS));
    // `day >= current_date - days` schliesst den Ankertag schon ein: N Tage bis
    // zum Anker brauchen days = Rueckstand + N - 1 (bis 2026-10-02 stand hier
    // + N, „3 Tage" las 4 Tage).
    if (anchorStale >= 1) days = Math.max(days, anchorStale + o.requestedDays - 1);
    if (o.patchFilter == null && o.patchStartDay && days > o.requestedDays) {
      const start = new Date(o.patchStartDay + 'T00:00:00Z');
      const sinceStart = Math.floor((today.getTime() - start.getTime()) / DAY_MS);
      if (sinceStart >= 1) days = Math.max(o.requestedDays, Math.min(days, sinceStart));
    }
    anchorOffsetDays = staleness;
  }
  return { days, anchorOffsetDays };
}

// ---------------------------------------------------------------------------
// Volle Tage (User 15.10.2026, Weg A2): „N Tage" heisst ueberall „die letzten
// N vollstaendigen Tage". Bis dahin lief jede Abfrage `day >= current_date -
// p_days` ohne Obergrenze und nahm ab dem Eingang der ersten Region (~08:14
// CEST) den halb gefuellten neuen Tag mit, waehrend der Vorrat vom Vorabend
// das alte Fenster zeigte (Azir Meister+/3 Tage: 6612 Vorrat vs 5439 live).
//
// Endtag E = letzter Tag, den alle lebenden Regionen geliefert haben
// (fullDayComplete). Das Fenster einer Anfrage rechnet dataWindow; die RPCs
// bekommen es als p_end_day + p_days (Migration 0095). Beides steht hier, weil
// Route, Vorab-Rechnung und Publisher dasselbe Fenster rechnen muessen.

const dayNum = (d: string) => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / DAY_MS);
const numDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** ISO-Tag + n Tage (n darf negativ sein). */
export function addDays(day: string, n: number): string {
  return numDay(dayNum(day) + n);
}

/**
 * Letzter vollstaendiger Tag: der neueste Tag D, fuer den JEDE lebende Region
 * eine fertige Zeile genau fuer D hat. Anders als metaPulseCompleteDay (nimmt
 * das Minimum der neuesten Tage) zaehlt eine Region mit Luecke am Tag D nicht
 * als geliefert — am 24.09. haette der 22.09. ohne euw1 sonst als vollstaendig
 * gegolten (data-skeptic F1). Lebend = neuester Tag >= Gesamtstand - 1;
 * ausgefallene Regionen halten den Tag nicht fest. Eine Zeile zaehlt erst nach
 * settleMs (finished_at wird vor den Comp-Zeilen geschrieben,
 * tft-supabase-writer.mjs). null = keine Aussage → altes Fenster.
 *
 * currentSet (seit 02.12.2026): Hat das laufende Set schon Zeilen, zaehlen nur
 * diese — und nur Regionen, die es schon spielen. Riot startet ein Set nicht
 * ueberall am selben Tag (01.12.: 8 von 15 Regionen); ohne das blieb der erste
 * Set-19-Tag fuer immer „unvollstaendig“ und die Listen leer. Ohne Zeilen des
 * laufenden Sets (Set-Wechsel vor dem ersten Sammeltag) gilt die alte Regel.
 */
export function fullDayComplete(
  rows: ReadonlyArray<CrawlMetaDayRow>,
  regions: ReadonlyArray<string>,
  nowMs: number,
  settleMs: number = META_PULSE_COMPLETE_SETTLE_MS,
  currentSet: number | null = null,
): string | null {
  const wanted = new Set(regions);
  const daysBy = new Map<string, Set<number>>();
  const own = currentSet == null ? [] : rows.filter(r => r.set_number != null && Number(r.set_number) === currentSet);
  for (const r of own.length > 0 ? own : rows) {
    if (!wanted.has(r.region) || !r.finished_at) continue;
    const fin = Date.parse(r.finished_at);
    if (!Number.isFinite(fin) || nowMs - fin < settleMs) continue;
    const n = dayNum(r.day);
    if (!Number.isFinite(n)) continue;
    let s = daysBy.get(r.region);
    if (!s) daysBy.set(r.region, (s = new Set()));
    s.add(n);
  }
  if (daysBy.size === 0) return null;
  const newestBy = [...daysBy.values()].map(s => ({ s, newest: Math.max(...s) }));
  const newest = Math.max(...newestBy.map(x => x.newest));
  const alive = newestBy.filter(x => x.newest >= newest - 1);
  const floor = Math.min(...alive.map(x => Math.min(...x.s)));
  for (let d = Math.min(...alive.map(x => x.newest)); d >= floor; d--) {
    if (alive.every(x => x.s.has(d))) return numDay(d);
  }
  return null;
}

export interface DataWindow {
  startDay: string;
  endDay: string;
  days: number; // endDay - startDay + 1 = p_days fuer die RPCs (mit p_end_day)
}

/**
 * Fenster einer Anfrage, endet am globalen Endtag `dataEnd`:
 *  - beendeter Patch (Filter, letzter Tag vor E) → endet an seinem letzten Tag;
 *  - Patch-Tag-Ausnahme (User 15.10.): hat der angezeigte bzw. gefilterte Patch
 *    noch keinen vollen Tag (erster Tag > E), zeigt die Seite seine Teildaten
 *    wie bisher → Ende = sein letzter Tag;
 *  - Start = Ende - N + 1, mit Patch-Filter nie vor dem Patch-Start.
 * `patch` ist die Zeile des gefilterten Patches bzw. ohne Filter die des
 * angezeigten aktuellen Patches (nur fuer die Ausnahme).
 *
 * Teiltag (Plan Teil 3, 01.12.2026, Schalter TFT_PARTIAL_DAY): mit
 * `partialEnd` = E + 1 (Tag D der 3-Stunden-Stuecke, tft_daily_slice_meta)
 * heisst „N Tage" N volle Tage bis E plus den laufenden Tag D: Start bleibt
 * E - N + 1, das Ende rueckt auf D. Nur wenn das Fenster sonst genau an E
 * endet (beendeter Patch und Patch-Tag-Ausnahme bleiben, wie sie sind), und
 * nur fuer D = E + 1 — liegt eine Luecke dazwischen, gilt der Teiltag nicht.
 */
export function dataWindow(o: {
  dataEnd: string;
  requestedDays: number;
  patchFilter: string | null;
  patch: { first_day: string; last_day: string } | null | undefined;
  partialEnd?: string | null;
}): DataWindow {
  const n = Math.max(1, Math.floor(o.requestedDays) || 1);
  const e = dayNum(o.dataEnd);
  const first = o.patch ? dayNum(o.patch.first_day) : NaN;
  const last = o.patch ? dayNum(o.patch.last_day) : NaN;
  const known = Number.isFinite(first) && Number.isFinite(last) && first <= last;
  let end = e;
  if (known && first > e) end = last;
  else if (known && o.patchFilter != null && last < e) end = last;
  let start = end - n + 1;
  if (known && o.patchFilter != null && first > start) start = first;
  if (end === e && partialDayFor(o.dataEnd, o.partialEnd)) end = e + 1;
  return { startDay: numDay(start), endDay: numDay(end), days: end - start + 1 };
}

/**
 * Teiltag D zum Endtag E: D nur, wenn D genau E + 1 ist, sonst null. Eine
 * Quelle fuer Route, Vorab-Rechnung und Publisher.
 */
export function partialDayFor(dataEnd: string | null | undefined, partialEnd: string | null | undefined): string | null {
  if (!dataEnd || !partialEnd) return null;
  const e = dayNum(dataEnd);
  const d = dayNum(partialEnd);
  if (!Number.isFinite(e) || !Number.isFinite(d) || d !== e + 1) return null;
  return numDay(d);
}

/**
 * Teiltag aus den Zeilen von tft_daily_slice_meta (day, slice_at, region,
 * set_number): der neueste Tag D > E mit D = E + 1, dazu der juengste
 * slice_at dieses Tages („Stand HH:MM“). Nur Zeilen der gewuenschten Regionen
 * und des Sets. null = kein Teiltag.
 */
export function pickPartialDay(
  rows: ReadonlyArray<{ day: string; slice_at: string | null; region?: string; set_number?: number | string | null }>,
  o: { dataEnd: string | null | undefined; regions?: ReadonlyArray<string>; setNumber?: number | null },
): { partialThrough: string; partialAt: string } | null {
  if (!o.dataEnd || !Number.isFinite(dayNum(o.dataEnd))) return null;
  const want = addDays(o.dataEnd, 1);
  const wanted = o.regions ? new Set(o.regions) : null;
  let at = NaN;
  for (const r of rows) {
    if (String(r.day).slice(0, 10) !== want) continue;
    if (wanted && r.region != null && !wanted.has(r.region)) continue;
    if (o.setNumber != null && r.set_number != null && Number(r.set_number) !== Number(o.setNumber)) continue;
    const t = r.slice_at ? Date.parse(r.slice_at) : NaN;
    if (Number.isFinite(t) && (!Number.isFinite(at) || t > at)) at = t;
  }
  return Number.isFinite(at) ? { partialThrough: want, partialAt: new Date(at).toISOString() } : null;
}

/**
 * Daten-Patch in der Uebergangszeit (User 23./24.10.2026): kennt die DB schon
 * einen neueren Patch als das Manifest, rechnet `current` fuer Besucher weiter
 * mit dem Patch des Manifests — Vorrats-Schluessel und Fenster passen dann zum
 * letzten fertigen Stand, statt bis zum Abend leer zu laufen. Die Seite nennt
 * trotzdem den neuen Patch (Aufrufer: displayPatch). null = kein Pin.
 * Publisher, Notschalter und Manifest-Alter prueft der Aufrufer.
 */
export function transitionDataPatch(o: {
  alias: string;
  livePatches: ReadonlyArray<{ patch: string; set_number: number | string }>;
  manifestPatch: string | null | undefined;
  setNumber: number | null;
}): string | null {
  if (o.alias !== 'current' || !o.manifestPatch || o.setNumber == null) return null;
  const newest = o.livePatches[0]?.patch;
  if (!newest || newest === o.manifestPatch) return null;
  // Nur ein Patch derselben Liste und desselben Sets — nie Set-18-Zahlen unter
  // Set 19, nie ein Patch, den es nicht mehr gibt (Umbenennung).
  const row = o.livePatches.find(p => p.patch === o.manifestPatch);
  if (!row || Number(row.set_number) !== o.setNumber) return null;
  return o.manifestPatch;
}

/**
 * Darf ein gewaehlter Patch den Vorrat ohne Filter lesen? Nur wenn der Filter
 * dort nichts aendert: das Fenster DES VORRATS liegt ganz im gefilterten Patch
 * und kein anderer Patch der Liste hat einen Tag darin. Der Vorrat ohne Filter
 * rechnet ungekappt (Ende − N + 1 … Ende) und darf einen Tag weiter reichen (der
 * Fenster-Waechter nimmt Endtag + 1) — geprueft wird also Ende − N + 1 … Ende + 1,
 * nicht das gekappte Fenster der Anfrage (live 24.10.: `?patch=18.5b` mit Fenster
 * 22.10. nahm sonst den Stand 20.–22.10.).
 */
export function patchFilterCoversWindow(o: {
  patchFilter: string | null;
  endDay: string | null;
  requestedDays: number;
  patches: ReadonlyArray<{ patch: string; first_day: string; last_day: string }>;
}): boolean {
  if (o.patchFilter == null || !o.endDay) return false;
  const n = Math.max(1, Math.floor(o.requestedDays) || 1);
  const end = dayNum(o.endDay) + 1;
  const start = end - n;
  if (!Number.isFinite(end)) return false;
  const row = o.patches.find(p => p.patch === o.patchFilter);
  if (!row) return false;
  const first = dayNum(row.first_day);
  const last = dayNum(row.last_day);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > start || last < end) return false;
  // Unbekannte Grenzen eines anderen Patches zaehlen als Ueberschneidung.
  return o.patches.every(p => {
    if (p.patch === o.patchFilter) return true;
    const f = dayNum(p.first_day);
    const l = dayNum(p.last_day);
    return Number.isFinite(f) && Number.isFinite(l) && (l < start || f > end);
  });
}

// Ein frisch erschienener Patch taucht am ersten (Teil-)Tag mit wenigen tausend
// Spielen auf — viel zu duenn fuer die Comp-Liste. Darunter zaehlt er nicht als
// „current". Sind alle darunter (Set-Start), bleibt die rohe Liste.
export const PATCH_MIN_GAMES = 100_000;

// set (seit 02.12.2026, User: „Entferne die alten Patches + Set 18 … alle Daten
// zu Set 19 inklusive die ersten Daten“): Hat das laufende Set schon Patches,
// zeigt die Liste NUR diese, die Schwelle gilt innerhalb des Sets — der erste
// Patch eines Sets ist also sofort „current“, auch mit wenigen Spielen. Ohne
// Patch des laufenden Sets (Set-Wechsel vor dem ersten Sammeltag) gilt die alte
// Regel ueber alle Sets. Ohne set (Patch-Notes-Archiv) ebenfalls.
export function establishedPatches<T extends { total_matches: number | string; set_number?: number | string | null }>(
  rows: T[],
  min = PATCH_MIN_GAMES,
  set: number | null = null,
): T[] {
  const own = set == null ? [] : rows.filter(r => r.set_number != null && Number(r.set_number) === set);
  const pool = own.length > 0 ? own : rows;
  const established = pool.filter(r => Number(r.total_matches) >= min);
  return established.length > 0 ? established : pool;
}

// ---------------------------------------------------------------------------
// Vorpatch-Regel F7(c) (2026-10-05)
//
// „previous" = der juengste fruehere Patch mit mindestens
// PREVIOUS_PATCH_MIN_DAYS Datentagen. Ein Eintags-Patch (18.3: nur der 23.09.)
// taugt nicht als Vergleich und wird uebersprungen; direkt waehlbar bleibt er.
// Dieselbe Regel gilt im Leser (tft-supabase-reader.ts, api-cache.ts), in der
// Vorab-Rechnung (compPrecomputeJobs) und auf Meta-Pulse (Route und
// scripts/publish-meta-pulse-diffs.mjs) — sonst findet die Seite die
// vorgerechneten Eintraege nicht.
//
// Datentage = Kalenderspanne first_day..last_day aus get_tft_available_patches
// (Migration 0045, liest tft_daily_crawl_meta). Eine Zahl einzelner Tage
// liefert die RPC nicht; ein Ausfalltag mitten im Patch zaehlt also mit.
// Das Set prueft der Aufrufer — der Helfer kennt kein Set.
//
// 2 statt 3 Tage seit 07.12.2026 (User: „Es gab bereits einen b-Patch und wir
// zeigen nichts an“): Der Set-Start-Patch 19.1 lief nur 01.–02.12. (597.272
// Spiele) und fiel heraus — Patch-Gewinner, Patch Diff und das Δ der Listen
// blieben bis 19.2 leer. Eintags-Patches (18.3, 18.5) bleiben ausgeschlossen
// (F7(c), User-Entscheid „b“ 24.10.). Eine Spielzahl-Grenze wurde verworfen:
// die Patch-Liste ist schon auf PATCH_MIN_GAMES gefiltert, und 18.3 (511.616,
// ein Tag) laege zu nah an 19.1.
export const PREVIOUS_PATCH_MIN_DAYS = 2;
// Ausnahme Δ-Vergleich der Listen (tft-patch-delta.ts, User 24.10.2026): sein
// „vs Vorpatch" ueberspringt zusaetzlich die eigene Patch-Familie (18.2b
// vergleicht mit 18.1b, 18.2 ist dort die zweite Wahl „vs Haupt-Patch").

/** Patch-Familie: der Patch ohne Endbuchstaben (18.5b → 18.5). Gleiche Regel
 *  wie scripts/lib/comp-catalog-store.mjs (Gleichlauf-Test in
 *  snapshot-matrix-previous.test.mjs). */
export function patchFamily(patch: string | null | undefined): string {
  return String(patch || '').replace(/[a-z]$/, '');
}
export function patchDayCount(
  p: { first_day?: string | null; last_day?: string | null } | null | undefined,
): number {
  if (!p?.first_day || !p?.last_day) return 0;
  const first = Date.parse(String(p.first_day).slice(0, 10) + 'T00:00:00Z');
  const last = Date.parse(String(p.last_day).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return 0;
  return Math.round((last - first) / DAY_MS) + 1;
}

/**
 * Vorpatch von `refPatch` in einer Liste neuester-zuerst (wie
 * get_tft_available_patches sie liefert). null, wenn `refPatch` fehlt oder
 * kein frueherer Patch genug Tage hat — kein Rueckfall auf den Nachbarn.
 */
export function previousPatchOf<T extends { patch: string; first_day?: string | null; last_day?: string | null }>(
  patches: readonly T[],
  refPatch: string | null | undefined,
  minDays: number = PREVIOUS_PATCH_MIN_DAYS,
): T | null {
  if (!refPatch) return null;
  const idx = patches.findIndex(p => p.patch === refPatch);
  if (idx < 0) return null;
  for (let i = idx + 1; i < patches.length; i++) {
    if (patchDayCount(patches[i]) >= minDays) return patches[i];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Vorab berechnete Comp-Listen (Plan D, 2026-09-13, Migration 0070)
//
// Gemessen von der Box (Region „alle", Mindestspiele 30): alle 16-21 s,
// Platin+ bis 16 s, Smaragd+ bis 9,5 s, Diamant+ bis 7 s, Meister+ bis 4 s bei
// 7 Tagen. Besucher haben 8 s, der Publisher 20 s. Diese fuenf Gruppen rechnet
// scripts/precompute-comp-windows.mjs vor jedem Publisher-Lauf vor.
//
// Die Raenge stehen hier doppelt zu rank-groups.ts, weil diese Datei allein
// von tsc uebersetzt wird und nichts importieren darf. Drift ist ungefaehrlich:
// die Route vergleicht die sortierten Listen und rechnet bei Abweichung live.
const LADDER_UP = [
  'bronze', 'silver', 'gold', 'platinum', 'emerald',
  'diamond', 'master', 'grandmaster', 'challenger',
] as const;
const plusFrom = (floor: typeof LADDER_UP[number]) => LADDER_UP.slice(LADDER_UP.indexOf(floor));

export const COMP_PRECOMPUTE_BUCKETS: Record<string, readonly string[]> = {
  all: LADDER_UP,
  platinum_plus: plusFrom('platinum'),
  emerald_plus: plusFrom('emerald'),
  diamond_plus: plusFrom('diamond'),
  master_plus: plusFrom('master'),
};
export const COMP_PRECOMPUTE_REGION = 'all';
// Region-Gruppen West/Asien (Plan 2026-10-29): breite Raenge, aktueller Patch
// ohne Filter, alle Tagesstufen — 4-7 Tage liefen live in 502, 2 Tage lagen
// warm schon bei 6,1 s (Grenze 8 s). Die Regionslisten kommen von aussen (diese Datei importiert nichts):
// Skript aus scripts/lib/active-regions.mjs, Route aus filters.regions.
export const PRECOMPUTE_GROUP_TARGETS = {
  regionLabels: ['west', 'asia'] as readonly string[],
  buckets: ['all', 'platinum_plus', 'emerald_plus'] as readonly string[],
  minDays: 1,
  patchKeys: [''] as readonly string[],
};

/**
 * Rechnet die Box fuer diese Anfrage einen Vorrat (Comps und Items)? Route und
 * Skript fragen beide hier, damit sie nie auseinanderlaufen.
 */
export function precomputeCovers(o: {
  regionLabel: string;
  bucketLabel: string;
  requestedDays: number;
  patchKey: string;           // '' = aktuell ungefiltert
}): boolean {
  if (!COMP_PRECOMPUTE_BUCKETS[o.bucketLabel]) return false;
  if (o.regionLabel === COMP_PRECOMPUTE_REGION) return true;
  const t = PRECOMPUTE_GROUP_TARGETS;
  return t.regionLabels.includes(o.regionLabel)
    && t.buckets.includes(o.bucketLabel)
    && o.requestedDays >= t.minDays
    && t.patchKeys.includes(o.patchKey);
}
// = ADAPTIVE_FLOOR der Route: die Comps-Seite fragt ohne ?minGames und damit
// mit 30. Jede hoehere Schwelle bedient die Route durch Nachfiltern. Gilt nur
// fuer Zeilen MIT Brett — gezaehlt wird ab dem ersten Spiel (totals, 0130).
export const COMP_PRECOMPUTE_MIN_GAMES = 30;
// Jedes Spiel zaehlt in seiner Comp, gelistet wird sie ab so vielen Spielen im
// gewaehlten Filter (User 02.12.2026). Nie als Sieb auf einzelne Zeilen anwenden.
export const COMP_LIST_MIN_GAMES = 100;
// Ein Eintrag, der aelter ist, gilt als verwaist (Publisher laeuft nicht mehr).
export const COMP_PRECOMPUTE_MAX_AGE_MS = 72 * 60 * 60 * 1000;

// Schwere Comp-Fenster: breite Raenge ab 4 Tagen (Journal 10.12.: all 4d 109 s,
// 5d 151 s auf Supabase). EINE Quelle fuer die Reihenfolge der Vorab-Rechnung
// (scripts/lib/precompute-plan.mjs) und das Vortags-Netz der Route.
export const HEAVY_COMP_BUCKETS: readonly string[] = ['all', 'platinum_plus', 'emerald_plus'];
export const HEAVY_COMP_MIN_DAYS = 4;
export function isHeavyCompWindow(bucketLabel: string, days: number): boolean {
  return HEAVY_COMP_BUCKETS.includes(bucketLabel) && days >= HEAVY_COMP_MIN_DAYS;
}

// Netz mit aelteren Staenden (User 11.12.: Detailseite „bis 2 Tage", 12.12.:
// dasselbe fuer die Listen). EINE Zahl fuer Detail-Netz, Listen-Netz und die
// Aufbewahrung der Vorab-Rechnung (behaelt ab E − 1 − NET_MAX_AGE_DAYS, weil
// Besucher bis zum neuen Manifest noch mit E − 1 lesen).
export const NET_MAX_AGE_DAYS = 2;

/**
 * Fenster des Listen-Netzes (12.12.2026): dasselbe Fenster mit Endtag E−1,
 * dann E−2 — nur fuer Fenster, die heute genau an E enden, ohne Patch-Filter
 * (Schluessel '') und ohne Teiltag. Jedes verschobene Fenster endet genau auf
 * E−k, sonst entfaellt es (logic-flow-critic: dataWindow liefert am Patch-Start
 * ein anderes Ende). Leere Liste = kein Netz.
 */
export function listNetWindows(o: {
  dataEnd: string | null | undefined;
  endDay: string | null | undefined;
  requestedDays: number;
  patchFilter: string | null | undefined;
  partialThrough?: string | null;
}): DataWindow[] {
  if (!o.dataEnd || o.endDay !== o.dataEnd || o.patchFilter != null || o.partialThrough) return [];
  const out: DataWindow[] = [];
  for (let k = 1; k <= NET_MAX_AGE_DAYS; k++) {
    const e = addDays(o.dataEnd, -k);
    const w = dataWindow({ dataEnd: e, requestedDays: o.requestedDays, patchFilter: null, patch: null });
    if (w.endDay === e) out.push(w);
  }
  return out;
}

/** Sortiert + kommagetrennt — Schluessel fuer Regionen und Raenge. */
export function listKey(values: ReadonlyArray<string>): string {
  return [...values].sort().join(',');
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export interface CompPrecomputeJob {
  patchKey: string;             // '' = aktuell ungefiltert
  patchFilter: string | null;
  patchFirstDay: string | null; // nur bei festem Patch
  bucketLabel: string;
  tiers: readonly string[];
  requestedDays: number;        // Tagesstufe der Seite (1..7), erste bei gleichem Fenster
  days: number;                 // p_days fuer v2
  dataStart: string;            // Schluessel, siehe Migration 0070
  // Letzter Tag des Fensters (Migration 0095, Teil des Schluessels). Mit
  // dataEnd das Ende aus dataWindow, ohne den letzten Datentag wie bisher.
  windowEnd: string;
  // true = mit p_end_day rechnen (volles Fenster), false = altes Fenster.
  fullDay: boolean;
}

// Alle Kombinationen, die das Box-Skript rechnet: aktuell ungefiltert plus der
// neueste etablierte Patch und sein Vorpatch nach previousPatchOf, beide nur
// aus dem laufenden Set, je Gruppe und je Tagesstufe 1..7. Ein uebersprungener
// Kurz-Patch ist nur direkt waehlbar und wird live gerechnet. Stufen mit
// gleichem data_start liefern dasselbe Ergebnis und erscheinen nur einmal.
export function compPrecomputeJobs(o: {
  patches: Array<{ patch: string; set_number: number | string; first_day: string; last_day: string }>;
  setNumber: number;
  today: Date;
  // Globaler Endtag (vom Publisher gepinnt). null/fehlend = altes Fenster.
  dataEnd?: string | null;
  // Teiltag D = E + 1 (TFT_PARTIAL_DAY, dataWindow). null/fehlend = volle Tage.
  partialEnd?: string | null;
  // Nur diese Kombinationen (Region-Gruppen, precomputeCovers). Greift VOR dem
  // Zusammenlegen gleicher Fenster, damit keine Stufe durch eine ausgefilterte
  // kleinere verloren geht.
  include?: (c: { patchKey: string; bucketLabel: string; requestedDays: number }) => boolean;
}): CompPrecomputeJob[] {
  const p = o.patches;
  if (p.length === 0) return [];
  const today = utcMidnight(o.today);
  const latestDay = p[0].last_day;
  const cases: Array<{ patchKey: string; patchFilter: string | null; startDay: string; endDay: string | null }> = [
    { patchKey: '', patchFilter: null, startDay: p[0].first_day, endDay: null },
  ];
  const prev = previousPatchOf(p, p[0].patch);
  for (const x of prev ? [p[0], prev] : [p[0]]) {
    if (Number(x.set_number) === o.setNumber) {
      cases.push({ patchKey: x.patch, patchFilter: x.patch, startDay: x.first_day, endDay: x.last_day });
    }
  }
  const out: CompPrecomputeJob[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    for (const [bucketLabel, tiers] of Object.entries(COMP_PRECOMPUTE_BUCKETS)) {
      for (let requestedDays = 1; requestedDays <= 7; requestedDays++) {
        if (o.include && !o.include({ patchKey: c.patchKey, bucketLabel, requestedDays })) continue;
        let days: number;
        let dataStart: string;
        let windowEnd: string;
        if (o.dataEnd) {
          // Ohne Filter gilt fuer die Patch-Tag-Ausnahme der angezeigte Patch p[0].
          const row = c.patchFilter ? { first_day: c.startDay, last_day: c.endDay ?? latestDay } : p[0];
          const w = dataWindow({ dataEnd: o.dataEnd, requestedDays, patchFilter: c.patchFilter, patch: row, partialEnd: o.partialEnd });
          days = w.days;
          dataStart = w.startDay;
          windowEnd = w.endDay;
        } else {
          ({ days } = listWindowDays({
            requestedDays, patchFilter: c.patchFilter, patchStartDay: c.startDay, patchEndDay: c.endDay,
            latestDay, today,
          }));
          const windowStart = isoDay(new Date(today.getTime() - days * DAY_MS));
          dataStart = c.patchFilter && c.startDay > windowStart ? c.startDay : windowStart;
          windowEnd = c.endDay && c.endDay < latestDay ? c.endDay : latestDay;
        }
        const key = `${c.patchKey}|${bucketLabel}|${dataStart}|${windowEnd}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          patchKey: c.patchKey,
          patchFilter: c.patchFilter,
          patchFirstDay: c.patchFilter ? c.startDay : null,
          bucketLabel,
          tiers,
          requestedDays,
          days,
          dataStart,
          windowEnd,
          fullDay: !!o.dataEnd,
        });
      }
    }
  }
  return out;
}

// Darf die Route einen gefundenen Eintrag benutzen? Nur wenn er dasselbe
// Fenster-Ende hat wie die Route (mit endDay: window_end, Migration 0095;
// ohne: denselben letzten Datentag, sonst fehlt ein neuer Tag), nicht verwaist
// ist und mit hoechstens der angefragten Mindestspiele-Zahl gerechnet wurde
// (niedriger laesst sich nachfiltern, hoeher nicht).
export function precomputedEntryUsable(
  e: { last_day: string; window_end?: string | null; min_games: number | string; computed_at: string } | null | undefined,
  o: { latestDay: string | null | undefined; endDay?: string | null; requestedMinGames: number; now: number },
): boolean {
  if (!e) return false;
  if (o.endDay) {
    if (String(e.window_end ?? '').slice(0, 10) !== o.endDay.slice(0, 10)) return false;
  } else {
    if (!o.latestDay) return false;
    if (String(e.last_day).slice(0, 10) !== o.latestDay.slice(0, 10)) return false;
  }
  const age = o.now - Date.parse(e.computed_at);
  if (!Number.isFinite(age) || age > COMP_PRECOMPUTE_MAX_AGE_MS) return false;
  return Number(e.min_games) <= o.requestedMinGames;
}

// ---------------------------------------------------------------------------
// Zaehlart der Comp-Zeilen (Comp-Katalog Phase 3, Migration 0102)
// ---------------------------------------------------------------------------
// Ab dem ersten Katalog-Tag ordnet der Sammler jedes Brett seiner Comp zu
// (Marker crawl_meta.catalog_id je Region×Tag), davor zaehlten die Comp-Zeilen
// klassisch. Ein Vergleich ueber beide Arten waere Schein-Bewegung: gemessen
// 20.10.2026 an denselben 43.648 Brettern verschiebt allein der Wechsel einzelne
// Comps um −0,24…+0,34 Plaetze (10–90 %). Comp-Vergleiche nehmen deshalb beide
// Seiten in derselben Zaehlart; die Katalog-Tage je Patch liefert
// get_tft_comp_marked_days, die Funktionen filtern per p_assign.
// Katalog-Fassung 2 (MetaTFT-Verfahren, 12.12.2026) ist eine eigene Zaehlart
// 'catalog2': ihre Comps sind andere als die der Fassung 1, ein Vergleich
// ueber beide Fassungen waere ebenso Schein-Bewegung (Plan P3, Z1).
export type CompAssign = 'catalog' | 'catalog2' | 'classic';

/**
 * Tage eines Patches je Zaehlart (Region×Tage, get_tft_comp_marked_days):
 * marked = Katalog-Tage beider Fassungen, classic = region_days − marked_days
 * (Migration 0107), marked2 = davon Tage der Fassung 2 (0134; fehlt = 0).
 */
export interface CompPatchDays {
  marked: number;
  classic: number;
  marked2?: number;
}

/** Katalog-Tage der Fassung 2 bzw. 1 eines Patches. */
export function compV2Days(d: CompPatchDays): number {
  return Math.max(0, Number(d.marked2) || 0);
}
export function compV1Days(d: CompPatchDays): number {
  return Math.max(0, d.marked - compV2Days(d));
}

// Klassische Tage eines Patches, der spaeter Katalog-Tage bekam, liefen mit
// Mindestspielen 3 je Zeile statt 8 (crawl-allranks-all-regions.mjs
// --min-comp-games); ~10 % ihrer Spiele lagen in Zeilen unter 8 und verzerrten
// den Pickrate-Nenner. Ihre klassische Seite zaehlt deshalb nur Zeilen ab 8
// (p_min_row_games, Migration 0107) — so wie jeder rein klassische Patch.
export const COMP_CLASSIC_MIN_ROW_GAMES = 8;

// Ohne Eintrag (marked 0, classic 0) gilt ein Patch als klassisch wie vor 0107.
function compHasClassic(d: CompPatchDays): boolean {
  return d.classic > 0 || d.marked <= 0;
}

/**
 * Zaehlart eines Comp-Vergleichs aus den Tagen beider Seiten; null = kein
 * Vergleich. Haben beide Seiten Katalog-Tage, zaehlen beide nur diese. Sonst,
 * wenn beide klassische Tage haben, zaehlen beide nur die klassischen (Plan
 * 29.10.2026: ein gemischter Patch vergleicht so seine Starttage mit dem rein
 * klassischen Vorpatch). Sonst keiner. Katalog-Tage nur in derselben Fassung:
 * erst Fassung 2, dann Fassung 1 (Plan P3, Z1).
 */
export function compDeltaAssign(current: CompPatchDays, previous: CompPatchDays): CompAssign | null {
  if (compV2Days(current) > 0 && compV2Days(previous) > 0) return 'catalog2';
  if (compV1Days(current) > 0 && compV1Days(previous) > 0) return 'catalog';
  if (compHasClassic(current) && compHasClassic(previous)) return 'classic';
  return null;
}

/** Welche Patches ein Comp-Vergleich je Seite liest. */
export interface CompDeltaSides {
  assign: CompAssign;
  current: string[];
  previous: string[];
}

/**
 * Wie compDeltaAssign, aber kein Pfeil verschwindet, nur weil eine Seite aus
 * reinen Katalog-Tagen besteht: 18.5c (nur Katalog) gegen 18.4 (nur klassisch),
 * 18.6 in den Anlauf-Tagen (nur klassisch) gegen 18.5c. Dann zaehlt fuer diese
 * Seite die klassische Fassung ihrer Patch-Familie (18.5 + 18.5b). Null nur,
 * wenn es dort auch keine klassischen Tage gibt. `days` kennt alle Patches.
 */
export function compDeltaSides(
  days: ReadonlyMap<string, CompPatchDays>,
  current: string,
  previous: string,
): CompDeltaSides | null {
  const of = (p: string): CompPatchDays => days.get(p) ?? { marked: 0, classic: 0 };
  const direct = compDeltaAssign(of(current), of(previous));
  if (direct) return { assign: direct, current: [current], previous: [previous] };
  const classicSide = (p: string): string[] => (compHasClassic(of(p))
    ? [p]
    : [...days.keys()].filter(k => patchFamily(k) === patchFamily(p) && of(k).classic > 0).sort());
  const cur = classicSide(current);
  const prev = classicSide(previous);
  return cur.length > 0 && prev.length > 0 ? { assign: 'classic', current: cur, previous: prev } : null;
}

/**
 * Mehrere Dateien einer Vergleichs-Seite zu einer Liste. `participants` steht in
 * jeder Zeile einer Datei gleich und gilt je Datei — ueber mehrere Patches zaehlt
 * die Summe, sonst staenden die Anteile zu hoch.
 */
export function joinPatchDiffRows<T extends { participants: number }>(lists: ReadonlyArray<ReadonlyArray<T>>): T[] {
  if (lists.length === 1) return [...lists[0]];
  const participants = lists.reduce((sum, list) => sum + list.reduce((m, r) => Math.max(m, Number(r.participants) || 0), 0), 0);
  return lists.flatMap(list => list.map(r => ({ ...r, participants })));
}

/** Mindestspiele je Zeile fuer die Comp-Abfrage einer Seite; null = keine Grenze noetig. */
export function compMinRowGames(assign: CompAssign, days: CompPatchDays): number | null {
  return assign === 'classic' && days.marked > 0 ? COMP_CLASSIC_MIN_ROW_GAMES : null;
}

/**
 * Fassungen, die die Box fuer die Comp-Datei eines Patches rechnet: mit
 * Katalog-Tagen die Katalog-Fassung, bei gemischten Patches zusaetzlich die
 * klassische (Vergleich mit einem rein klassischen Vorpatch), sonst klassisch.
 * Je Katalog-Fassung mit Tagen eine eigene Datei (Fassung 2 zuerst).
 */
export function compFileAssigns(days: CompPatchDays): CompAssign[] {
  if (days.marked <= 0) return ['classic'];
  const out: CompAssign[] = [];
  if (compV2Days(days) > 0) out.push('catalog2');
  if (compV1Days(days) > 0) out.push('catalog');
  if (days.classic > 0) out.push('classic');
  return out;
}

/** Katalog-Tage, die eine Datei dieser Zaehlart kennen muss (compMarkedBehind). */
function compAssignDays(assign: CompAssign, days: CompPatchDays): number {
  return assign === 'catalog2' ? compV2Days(days) : assign === 'catalog' ? compV1Days(days) : days.marked;
}

/** Stand, den eine Comp-Datei dieser Zaehlart tragen muss (Felder der Pruefung unten). */
export function compFileWant(assign: CompAssign, days: CompPatchDays): {
  assign: CompAssign;
  markedDays: number;
  classicDays?: number;
  minRowGames?: number;
} {
  const minRowGames = compMinRowGames(assign, days);
  return {
    assign,
    markedDays: compAssignDays(assign, days),
    ...(minRowGames != null ? { classicDays: days.classic, minRowGames } : {}),
  };
}

// Gemeinsame Pruefung der Comp-Dateien: Zaehlart muss passen (Dateien von vor
// 0102 tragen keine und gelten als klassisch — fuer einen Patch ohne
// Katalog-Tage war „alle Tage“ genau das). Katalog-Dateien muessen mindestens
// so viele Katalog-Tage kennen wie die Anfrage, sonst sind sie hinter dem
// Stand (der Marker kommt nach den Spielzahlen).
// Unterordner der Comp-Dateien je Zaehlart: klassisch oben, Katalog-Fassung 1
// in catalog/, Fassung 2 in catalog2/ (eine Datei je Fassung, A3 architect).
function compAssignFolder(assign: CompAssign): string {
  return assign === 'catalog' ? 'catalog/' : assign === 'catalog2' ? 'catalog2/' : '';
}
function compAssignMatches(s: { assign?: unknown }, want: { assign?: CompAssign }): boolean {
  return (s.assign ?? 'classic') === (want.assign ?? 'classic');
}
function compMarkedBehind(s: { markedDays?: unknown }, want: { markedDays?: number }): boolean {
  return Number(s.markedDays ?? 0) < Number(want.markedDays ?? 0);
}
// Zeilen-Grenze muss passen: alte klassische Dateien (ohne minRowGames) gelten
// fuer Patches ohne Katalog-Tage weiter, die klassische Fassung eines gemischten
// Patches nur mit Grenze 8.
function compRowFloorMatches(s: { minRowGames?: unknown }, want: { minRowGames?: number | null }): boolean {
  return Number(s.minRowGames ?? 0) === Number(want.minRowGames ?? 0);
}
// Klassische Fassung eines gemischten Patches: ihre Tage liegen fest (neue
// Tage zaehlen als Katalog-Tage), deshalb gilt sie wie ein abgeschlossener
// Patch, solange die Zahl der klassischen Tage gleich ist — wachsende Spielzahl
// und neuer letzter Tag des Patches aendern an ihr nichts.
function compClassicOfMixed(want: { assign?: CompAssign; minRowGames?: number | null }): boolean {
  return want.assign === 'classic' && Number(want.minRowGames ?? 0) > 0;
}
function compClassicFileUsable(
  s: { classicDays?: unknown; generatedAt?: unknown },
  want: { classicDays?: number; now: number },
  maxAgeMs: number,
): boolean {
  if (Number(s.classicDays) !== Number(want.classicDays)) return false;
  const age = want.now - Date.parse(String(s.generatedAt));
  return Number.isFinite(age) && age >= -5 * 60 * 1000 && age <= maxAgeMs;
}

// ---------------------------------------------------------------------------
// Meta-Pulse: vorgerechnete Patch-Vergleiche (2026-10-01)
// ---------------------------------------------------------------------------
// Der Patch-Vergleich ueber alle Regionen braucht live 7-20 s und laeuft dabei
// an den 20-s-Deckel der Datenbank. Die Box rechnet ihn stuendlich ueber eine
// direkte Verbindung (ohne diesen Deckel) vor: scripts/publish-meta-pulse-diffs.mjs.
// Ein Blob je (Patch, Rang-Gruppe), nur fuer region=all — Einzelregionen sind
// live billig. Die Route nimmt den Blob nur, wenn er zur Anfrage passt und
// mindestens so viele Spiele kennt wie ihre eigene Patch-Liste.

export const META_PULSE_DIFF_MIN_GAMES = 80;
export const META_PULSE_DIFF_MAX_AGE_MS = 36 * 60 * 60 * 1000;
// Abgeschlossene Patches (nicht der neueste der Liste) bekommen keine Spiele
// mehr dazu. Ihr Vergleich liest von der Platte (18.2: 23-45 s, 2026-10-01 kippte
// die DB nach wiederholten Laeufen) — deshalb rechnet die Box sie nur woechentlich.
export const META_PULSE_DIFF_CLOSED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const META_PULSE_DIFF_BUCKETS = COMP_PRECOMPUTE_BUCKETS;

// Kulanz beim Lesen (2026-10-18). Die Box schreibt den laufenden Patch erst zur
// naechsten vollen Stunde neu, die Patch-Liste der Route kennt neue Spiele aber
// sofort (gemessen 18.10. 12:26 UTC: Datei 5.136.760, Liste 5.151.160) — tagsueber
// rechneten Patch-Gewinner und Meta Pulse deshalb fast immer live (10-20 s). Mit
// graceMs gilt eine junge Datei trotzdem, wenn sie hoechstens einen Kalendertag
// hinter der Liste liegt. NUR die Leser (meta-pulse-diff-snapshot.ts) uebergeben
// graceMs: die Box entscheidet mit denselben Pruefern, ob sie ueberspringen darf
// (publish-meta-pulse-diffs.mjs), und muss dabei streng bleiben.
export const RUNNING_PATCH_GRACE_MS = 2 * 60 * 60 * 1000;

function withinRunningGrace(
  s: { generatedAt?: unknown; lastDay?: unknown },
  wantLastDay: string,
  now: number,
  graceMs: number | undefined,
): boolean {
  if (!graceMs || !(graceMs > 0)) return false;
  const age = now - Date.parse(String(s.generatedAt));
  if (!Number.isFinite(age) || age < -5 * 60 * 1000 || age > graceMs) return false;
  const lag = dayNum(String(wantLastDay)) - dayNum(String(s.lastDay ?? ''));
  return Number.isFinite(lag) && lag <= 1;
}

export function metaPulseDiffPath(patch: string, bucketLabel: string, assign: CompAssign = 'classic'): string {
  return `tft/meta-pulse/diff/${patch}/${compAssignFolder(assign)}all__${bucketLabel}.json`;
}

export interface MetaPulseDiffRow {
  cluster_key: string;
  games: number;
  sum_placement: number;
  top4: number;
  top1: number;
  participants: number;
}

export interface MetaPulseDiffSnapshot {
  v: 1;
  generatedAt: string;
  set: number;
  patch: string;
  lastDay: string;
  totalMatches: number;
  regions: string[];
  buckets: string[];
  minGames: number;
  /** Zaehlart (seit 0102); fehlt = klassisch. */
  assign?: CompAssign;
  /** Katalog-Tage (Region×Tage) des Patches zum Rechenzeitpunkt. */
  markedDays?: number;
  /** Nur klassische Fassung eines gemischten Patches (0107): klassische Tage. */
  classicDays?: number;
  /** Nur klassische Fassung eines gemischten Patches (0107): Zeilen ab so vielen Spielen. */
  minRowGames?: number;
  rows: MetaPulseDiffRow[];
}

export function isValidMetaPulseDiff(snap: unknown, want: {
  set: number;
  patch: string;
  lastDay: string;
  totalMatches: number;
  regions: ReadonlyArray<string>;
  buckets: ReadonlyArray<string>;
  now: number;
  /** Patch ist nicht der neueste der Liste → laengere Gueltigkeit. */
  closed?: boolean;
  /** Nur Leser: Kulanz fuer den laufenden Patch (RUNNING_PATCH_GRACE_MS). */
  graceMs?: number;
  /** Zaehlart der Anfrage (compDeltaAssign); fehlt = klassisch. */
  assign?: CompAssign;
  /** Katalog-Tage des Patches laut get_tft_comp_marked_days. */
  markedDays?: number;
  /** Klassische Fassung eines gemischten Patches (compFileWant): klassische Tage. */
  classicDays?: number;
  /** Klassische Fassung eines gemischten Patches (compFileWant): Zeilen-Grenze. */
  minRowGames?: number | null;
}): snap is MetaPulseDiffSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as Partial<MetaPulseDiffSnapshot>;
  if (s.v !== 1 || !Array.isArray(s.rows) || !Array.isArray(s.regions) || !Array.isArray(s.buckets)) return false;
  if (Number(s.set) !== want.set || s.patch !== want.patch) return false;
  if (listKey(s.regions) !== listKey(want.regions) || listKey(s.buckets) !== listKey(want.buckets)) return false;
  if (Number(s.minGames) !== META_PULSE_DIFF_MIN_GAMES) return false;
  if (!compAssignMatches(s, want) || !compRowFloorMatches(s, want)) return false;
  if (compClassicOfMixed(want)) return compClassicFileUsable(s, want, META_PULSE_DIFF_CLOSED_MAX_AGE_MS);
  // Kennt der Blob weniger Tage oder Spiele als die Patch-Liste der Route,
  // sind seither Daten dazugekommen → live rechnen (ausser Kulanz, s. o.).
  if (String(s.lastDay ?? '').slice(0, 10) < String(want.lastDay).slice(0, 10)
    || !(Number(s.totalMatches) >= Number(want.totalMatches))
    || compMarkedBehind(s, want)) {
    return !want.closed && withinRunningGrace(s, want.lastDay, want.now, want.graceMs);
  }
  const age = want.now - Date.parse(String(s.generatedAt));
  const maxAge = want.closed ? META_PULSE_DIFF_CLOSED_MAX_AGE_MS : META_PULSE_DIFF_MAX_AGE_MS;
  return Number.isFinite(age) && age >= -5 * 60 * 1000 && age <= maxAge;
}

// ---------------------------------------------------------------------------
// Patch-Gewinner: vorgerechnete Rohzeilen (2026-10-08)
// ---------------------------------------------------------------------------
// /api/tft/patch-diff ueber alle Regionen braucht live 11-21 s; Items und Comps
// liefen am 07.10. in den 20-s-Deckel der Datenbank (HTTP 502). Die Box rechnet
// je Patch × Art × Rang-Gruppe die Rohzeilen vor (scripts/publish-meta-pulse-diffs.mjs,
// Teil „patchdiff"), Route und RSS-Feed rechnen den Vergleich aus zwei Blobs.
// Nur region=all — Einzelregionen sind live billig (1,8-2,5 s).

export type PatchDiffEntity = 'unit' | 'item' | 'trait' | 'comp';
// Reihenfolge = Rechenreihenfolge der Box: Items zuletzt (langsamste Abfrage).
export const PATCH_DIFF_ENTITIES: readonly PatchDiffEntity[] = ['unit', 'trait', 'comp', 'item'];
export const PATCH_DIFF_RPC: Record<PatchDiffEntity, string> = {
  unit: 'get_tft_unit_stats',
  // Schlanke Variante (Migration 0028): die volle get_tft_item_stats laeuft bei
  // 30 Tagen in den Deckel.
  item: 'get_tft_item_stats_list',
  trait: 'get_tft_trait_stats',
  comp: 'get_tft_comp_stats_for_diff',
};
// Nur diese Spalten holt die Box (die Item-Funktion liefert sonst jsonb mit).
export const PATCH_DIFF_COLUMNS: Record<PatchDiffEntity, readonly string[]> = {
  unit: ['character_id', 'games', 'sum_placement', 'top4', 'participants'],
  item: ['api_name', 'games', 'sum_placement', 'top4', 'total_item_slots'],
  // Stufe mit (seit 18.10.2026): der Δ-Vergleich der Traits-Liste gilt fuer
  // die gezeigte Stufe; Patch-Gewinner zaehlt sie per sumPatchDiffLevels zusammen.
  trait: ['name', 'activation', 'games', 'sum_placement', 'top4', 'participants'],
  comp: ['cluster_key', 'games', 'sum_placement', 'top4', 'participants'],
};
// Altes Fenster: die letzten 30 Tage ab heute. Schnitt still alles ab, was
// weiter zurueckliegt — ein abgeschlossener Patch schrumpfte so von Woche zu
// Woche (data-skeptic 18.10.2026: 18.2b noch mit 5 von 9 Tagen).
export const PATCH_DIFF_P_DAYS = 30;
// Neues Fenster (18.10.2026): genau der Patch, p_end_day = sein letzter Tag,
// p_days = seine Tage (Migration 0095). Blobs tragen dann window 'patch'.
// Alte Blobs (days 30, ohne window) gelten fuer Leser weiter, bis die Box sie
// ersetzt hat; die Box selbst verlangt das neue Fenster (requireWindow).
export const PATCH_DIFF_WINDOW = 'patch';

/** RPC-Fenster fuer genau einen Patch; null ohne brauchbare Tage. */
export function patchDiffWindowArgs(
  p: { first_day?: string | null; last_day?: string | null },
): { p_days: number; p_end_day: string } | null {
  const days = patchDayCount(p);
  return days >= 1 ? { p_days: days, p_end_day: String(p.last_day).slice(0, 10) } : null;
}
// Mindestspiele je Seite, damit ein Vergleich ANGEZEIGT wird.
export const PATCH_DIFF_MIN_GAMES = 50;
// Mindestspiele je Cluster in der Comp-Abfrage. Katalog-Tage ab dem ersten Spiel:
// die Liste summiert daraus ganze Comps (jedes Spiel zaehlt, 02.12.2026). Die
// klassische Zaehlart behaelt die Grenze — ab 1 waeren es ueber 4.600 Cluster je
// Tag, PostgREST liefert hoechstens 1000 Zeilen.
export function compDiffMinGames(assign: CompAssign | null | undefined): number {
  return assign === 'catalog' || assign === 'catalog2' ? 1 : PATCH_DIFF_MIN_GAMES;
}
export const PATCH_DIFF_MAX_AGE_MS = 36 * 60 * 60 * 1000;
export const PATCH_DIFF_CLOSED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// Die Rang-Auswahlen der Gewinner-Seite (all/diamond/master_plus/
// grandmaster_plus), der Patch-Seite (dazu challenger) und des Feeds
// (master_plus). Seit 18.10.2026 zusaetzlich jede Rang-Auswahl der
// Filterleiste (Δ-Vergleich „vs Vorpatch" auf Comps/Units/Items/Traits).
// Tests: muss expandBuckets() im Leser entsprechen, jede Option der
// Filterleiste muss hier stehen.
export const PATCH_DIFF_BUCKETS: Record<string, readonly string[]> = {
  all: LADDER_UP,
  diamond: ['diamond'],
  master_plus: plusFrom('master'),
  grandmaster_plus: plusFrom('grandmaster'),
  challenger: ['challenger'],
  diamond_plus: plusFrom('diamond'),
  emerald_plus: plusFrom('emerald'),
  platinum_plus: plusFrom('platinum'),
  gold: ['gold'],
  silver: ['silver'],
  bronze: ['bronze'],
};
// Die Box rechnet diese Gruppen zuerst (fuer alle Arten und Patches), die
// uebrigen danach — eine Notbremse in den neuen haelt die alten nicht auf.
export const PATCH_DIFF_CORE_BUCKETS: readonly string[] = ['all', 'diamond', 'master_plus', 'grandmaster_plus', 'challenger'];

// Comp-Dateien in Katalog-Zaehlart liegen eine Ebene tiefer: dieselbe Datei
// dient als „jetzt“ eines Vergleichs und als Vorpatch des naechsten.
export function patchDiffPath(patch: string, entity: PatchDiffEntity, bucketLabel: string, assign: CompAssign = 'classic'): string {
  return `tft/patch-diff/${patch}/${entity}/${entity === 'comp' ? compAssignFolder(assign) : ''}all__${bucketLabel}.json`;
}

export interface PatchDiffRow {
  key: string;
  /** Nur Traits: Aktivierungsstufe. Fehlt in alten Blobs (Stufen schon summiert). */
  level?: number;
  games: number;
  sum_placement: number;
  top4: number;
  participants: number;
}

export interface PatchDiffSnapshot {
  v: 1;
  generatedAt: string;
  set: number;
  patch: string;
  entity: PatchDiffEntity;
  lastDay: string;
  totalMatches: number;
  regions: string[];
  buckets: string[];
  days: number;
  minGames: number;
  /** 'patch' = genau der Patch (seit 18.10.2026); fehlt = letzte 30 Tage. */
  window?: typeof PATCH_DIFF_WINDOW;
  /** Nur Comps: Zaehlart (seit 0102); fehlt = klassisch. */
  assign?: CompAssign;
  /** Nur Comps: Katalog-Tage (Region×Tage) des Patches zum Rechenzeitpunkt. */
  markedDays?: number;
  /** Nur klassische Comp-Fassung eines gemischten Patches (0107): klassische Tage. */
  classicDays?: number;
  /** Nur klassische Comp-Fassung eines gemischten Patches (0107): Zeilen-Grenze. */
  minRowGames?: number;
  rows: PatchDiffRow[];
}

// RPC-Zeilen → eine Zeile je Schluessel, bei Traits je Schluessel und Stufe.
// Teilnehmer = Gesamtzahl der ersten Zeile.
export function normalizePatchDiffRows(
  entity: PatchDiffEntity,
  rows: ReadonlyArray<Record<string, unknown>>,
): PatchDiffRow[] {
  if (entity === 'trait') {
    const participants = Number(rows[0]?.participants || 0);
    const byLevel = new Map<string, PatchDiffRow>();
    for (const r of rows) {
      const name = String(r.name);
      const level = Number(r.activation);
      const id = `${name}|${level}`;
      const cur = byLevel.get(id) || { key: name, level, games: 0, sum_placement: 0, top4: 0, participants };
      cur.games += Number(r.games);
      cur.sum_placement += Number(r.sum_placement);
      cur.top4 += Number(r.top4);
      byLevel.set(id, cur);
    }
    return [...byLevel.values()];
  }
  const keyField = entity === 'unit' ? 'character_id' : entity === 'item' ? 'api_name' : 'cluster_key';
  const participants = Number(rows[0]?.[entity === 'item' ? 'total_item_slots' : 'participants'] || 0);
  return rows.map(r => ({
    key: String(r[keyField]),
    games: Number(r.games),
    sum_placement: Number(r.sum_placement),
    top4: Number(r.top4),
    participants,
  }));
}

// Eine Zeile je Schluessel: Trait-Stufen zusammengezaehlt. Patch-Gewinner
// fragt „wurde die Eigenschaft gebufft/generft?" — nicht nach der Stufe.
// Zeilen ohne Stufe (alte Blobs, andere Arten) bleiben unveraendert.
export function sumPatchDiffLevels(rows: ReadonlyArray<PatchDiffRow>): PatchDiffRow[] {
  const byKey = new Map<string, PatchDiffRow>();
  for (const r of rows) {
    const cur = byKey.get(r.key);
    if (!cur) {
      byKey.set(r.key, { key: r.key, games: r.games, sum_placement: r.sum_placement, top4: r.top4, participants: r.participants });
      continue;
    }
    cur.games += r.games;
    cur.sum_placement += r.sum_placement;
    cur.top4 += r.top4;
  }
  return [...byKey.values()];
}

// Laufender Patch: Blob muss mindestens den letzten Tag und die Spielzahl der
// Patch-Liste kennen und hoechstens 36 h alt sein. Abgeschlossener Patch: nur
// letzter Tag und 14 Tage — keine Spielzahl, weil Route (180-Tage-Liste) und
// Box (30-Tage-Liste) fuer alte Patches verschiedene Summen sehen (18.1b am
// 07.10.: 5.125.888 gegen 1.685.440). Set muss gleich sein → Vergleiche ueber
// eine Set-Grenze rechnet die Route live wie bisher.
export function isValidPatchDiff(snap: unknown, want: {
  set: number;
  patch: string;
  entity: PatchDiffEntity;
  lastDay: string;
  totalMatches: number;
  regions: ReadonlyArray<string>;
  buckets: ReadonlyArray<string>;
  now: number;
  closed: boolean;
  /** Nur Leser: Kulanz fuer den laufenden Patch (RUNNING_PATCH_GRACE_MS). */
  graceMs?: number;
  /** Box: nur Blobs mit Patch-Fenster gelten, alte werden neu gerechnet. */
  requireWindow?: boolean;
  /**
   * Box, abgeschlossener Patch: die Datei muss genau diese Tage und denselben
   * letzten Tag tragen. Sonst bleibt nach einem spaet eingetragenen Patch-Schnitt
   * eine zu lange Datei stehen (18.5b am 03.11.2026: 9 statt 6 Tage, die Tage ab
   * 28.10. doppelt mit 18.5c). Nur die Box prueft das: die Seite liest die alte
   * Datei weiter, bis die neue da ist (hoechstens eine Stunde), statt eine Luecke
   * zu zeigen.
   */
  exactDays?: number;
  /** Nur Leser, abgeschlossener Patch: andere Frist als PATCH_DIFF_CLOSED_MAX_AGE_MS. */
  closedMaxAgeMs?: number;
  /** Nur Comps: Zaehlart der Anfrage (compDeltaAssign); fehlt = klassisch. */
  assign?: CompAssign;
  /** Nur Comps: Katalog-Tage des Patches laut get_tft_comp_marked_days. */
  markedDays?: number;
  /** Nur Comps, klassische Fassung eines gemischten Patches (compFileWant). */
  classicDays?: number;
  minRowGames?: number | null;
}): snap is PatchDiffSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as Partial<PatchDiffSnapshot>;
  if (s.v !== 1 || !Array.isArray(s.rows) || !Array.isArray(s.regions) || !Array.isArray(s.buckets)) return false;
  if (s.entity !== want.entity || Number(s.set) !== want.set || s.patch !== want.patch) return false;
  if (listKey(s.regions) !== listKey(want.regions) || listKey(s.buckets) !== listKey(want.buckets)) return false;
  if (s.window === PATCH_DIFF_WINDOW) {
    if (!(Number(s.days) >= 1)) return false;
  } else if (want.requireWindow || Number(s.days) !== PATCH_DIFF_P_DAYS) {
    return false;
  }
  if (Number(s.minGames) !== (want.entity === 'comp' ? compDiffMinGames(want.assign) : PATCH_DIFF_MIN_GAMES)) return false;
  if (want.exactDays != null
    && (Number(s.days) !== want.exactDays || String(s.lastDay ?? '').slice(0, 10) !== String(want.lastDay).slice(0, 10))) {
    return false;
  }
  const comp = want.entity === 'comp';
  if (comp && (!compAssignMatches(s, want) || !compRowFloorMatches(s, want))) return false;
  if (comp && compClassicOfMixed(want)) return compClassicFileUsable(s, want, PATCH_DIFF_CLOSED_MAX_AGE_MS);
  // Katalog-Tage kommen auch bei abgeschlossenen Patches noch dazu (der Marker
  // eines Nachzueglers), deshalb hier nicht nur fuer den laufenden Patch.
  if (String(s.lastDay ?? '').slice(0, 10) < String(want.lastDay).slice(0, 10)
    || (!want.closed && !(Number(s.totalMatches) >= Number(want.totalMatches)))
    || (comp && compMarkedBehind(s, want))) {
    return !want.closed && withinRunningGrace(s, want.lastDay, want.now, want.graceMs);
  }
  const age = want.now - Date.parse(String(s.generatedAt));
  const maxAge = want.closed ? (want.closedMaxAgeMs ?? PATCH_DIFF_CLOSED_MAX_AGE_MS) : PATCH_DIFF_MAX_AGE_MS;
  return Number.isFinite(age) && age >= -5 * 60 * 1000 && age <= maxAge;
}

// ---------------------------------------------------------------------------
// Meta-Pulse: vorgerechnete Velocity („Aufsteiger", 2026-10-02)
// ---------------------------------------------------------------------------
// get_tft_comp_velocity ueber alle Regionen braucht kalt mehrere Sekunden. Die
// Box rechnet sie im selben Lauf wie die Patch-Vergleiche vor. Route und Box
// nutzen dieselbe Fensterrechnung (metaPulseRisingWindow) mit denselben
// Eingaben, damit beide genau dieselben Fenster meinen. Schluessel ist das
// tatsaechlich genutzte Fenster mit absolutem Ankertag — so verschiebt sich
// nichts ueber Mitternacht.

// Mindestspiele je Fenster und Comp (User 03.12.2026: 100 → 150, wie die
// Δ-Spalte der Listen; bei 100 lag der Zufallsfehler eines Δ noch bei ~0,3 Plaetzen).
export const META_PULSE_VELOCITY_MIN_GAMES = 150;
export const META_PULSE_VELOCITY_MAX_AGE_MS = 36 * 60 * 60 * 1000;
/** Groesstes Rising-Fenster (Zeitfenster der Filterleiste: 1–7 Tage). */
export const META_PULSE_RISING_MAX_DAYS = 7;
/** Tages-Eingang so weit zurueck lesen: 2 × 7 Tage ab Anker + Datenrueckstand. */
export const META_PULSE_RISING_LOOKBACK_DAYS = 2 * META_PULSE_RISING_MAX_DAYS + 3;

export interface MetaPulseVelocityWindow {
  /** 'none': keine zwei vollen, gleich gezaehlten Tage → kein Vergleich, Liste leer. */
  mode: 'window' | 'none';
  effShift: number;
  effDays: number;
  /** Immer null: das Fenster laeuft ueber Patchgrenzen im Set (p_patch der RPC). */
  velocityPatch: null;
  anchorOffsetDays: number;
  /** Absoluter Ankertag (YYYY-MM-DD) = heute − anchorOffsetDays. */
  anchorDay: string;
  /** Volle, gleich gezaehlte Tage bis einschliesslich Anker (hoechstens 2 × 7). */
  availableDays: number;
  /**
   * 2 = die Tage des Fensters sind mit Katalog-Fassung 2 gezaehlt (Plan P3).
   * Steckt im Pfad und in der Datei: nach dem Nachzaehlen derselben Tage in
   * der anderen Fassung gilt die alte Datei nicht mehr. Fehlt = Fassung 1 oder klassisch.
   */
  fassung?: 2;
}

/**
 * Erster VOLLER Tag eines Patches: der Tag nach dem spaetesten Starttag einer
 * Region. Der Starttag ist je Region ein Teil-Tag (Riot stellt die Regionen zu
 * verschiedenen Zeiten um); am Set-19-Start begannen 8 Regionen am 01.12., die
 * uebrigen 7 am 02.12. (la1 erst 22:07 MEZ) → erster voller Tag 03.12.
 * regionStarts: erster Tag je Region im Patch (tft_daily_crawl_meta); Regionen
 * ohne Eintrag zaehlen nicht. Ohne Angaben: Tag nach dem ersten Patch-Tag.
 */
export function patchFirstFullDay(
  regionStarts: ReadonlyMap<string, string> | null | undefined,
  regions: ReadonlyArray<string>,
  patchFirstDay: string | null | undefined,
): string | null {
  let latest: string | null = null;
  for (const r of regions) {
    const d = regionStarts?.get(r);
    if (d && (!latest || d > latest)) latest = String(d).slice(0, 10);
  }
  const start = latest ?? (patchFirstDay ? String(patchFirstDay).slice(0, 10) : null);
  if (!start) return null;
  const n = Date.parse(start + 'T00:00:00Z');
  return Number.isFinite(n) ? isoDay(new Date(n + DAY_MS)) : null;
}

/** Zaehlart eines Tages ueber die gewaehlten Regionen: 'catalog' = jede Region
 *  mit Katalog-Zeilen der Fassung 1, 'catalog2' = jede mit Fassung 2, 'classic'
 *  = keine, 'mixed' = sonst. Je Region und Tag ueber alle Raenge die hoechste
 *  Art (0 klassisch, 1, 2) — dieselbe Regel wie get_tft_comp_velocity (0134). */
export type RisingDayType = 'catalog' | 'catalog2' | 'classic' | 'mixed';

export function risingDayTypes(
  rows: ReadonlyArray<{
    region: string;
    day: string;
    marked: boolean | null | undefined;
    /** Fassung des Katalogs der Zeile (tft_comp_catalog.rules_version); fehlt = 1. */
    rules?: number | null;
  }>,
  regions: ReadonlyArray<string>,
): Map<string, RisingDayType> {
  const wanted = new Set(regions);
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!wanted.has(r.region)) continue;
    const day = String(r.day).slice(0, 10);
    let m = byDay.get(day);
    if (!m) byDay.set(day, (m = new Map()));
    const kind = r.marked ? (Number(r.rules) === 2 ? 2 : 1) : 0;
    m.set(r.region, Math.max(m.get(r.region) ?? 0, kind));
  }
  const out = new Map<string, RisingDayType>();
  for (const [day, m] of byDay) {
    const kinds = new Set(m.values());
    const only = kinds.size === 1 ? [...kinds][0] : null;
    out.set(day, only === 0 ? 'classic' : only === 1 ? 'catalog' : only === 2 ? 'catalog2' : 'mixed');
  }
  return out;
}

// Rising nach Zeitfenster (User 07.12.2026: „Entweder wir haben bei Rising die
// top units mit tagesauswahl entsprechend aufgelistet … oder es macht wenig
// Sinn"): die letzten N vollstaendigen Tage gegen die N Tage davor, ueber
// Patchgrenzen im Set (der Patch-Vergleich steckt in Patch-Gewinner/-Verlierer).
// Bis 07.12.2026 blieb Rising im neuesten Patch und schrumpfte bei einem
// jungen Patch auf „1 Tag gegen 1 Tag", egal welches Zeitfenster gewaehlt war.
//   • Anker: letzter Tag, fuer den alle Regionen da sind (metaPulseCompleteDay);
//     ohne Angabe der neueste Datentag.
//   • Nur volle Tage (User 03.12.2026): nicht vor dem ersten vollen Set-Tag
//     (patchFirstFullDay des aeltesten Patches der Liste) — am Set-19-Start
//     spielten am 01.12. erst 8 von 15 Regionen.
//   • Nur gleich gezaehlte Tage: hat das neuere Fenster Katalog-Tage, zaehlt die
//     RPC in BEIDEN Fenstern nur Katalog-Tage (0102). Ein klassischer Tag im
//     aelteren Fenster fiele still weg („2T vs 2T", gerechnet 2 gegen 1). Die
//     Tage werden deshalb vom Anker zurueck nur gezaehlt, solange sie dieselbe
//     Zaehlart haben; ein fehlender Tag beendet die Reihe ebenfalls.
//   • N = min(gewaehlt, verfuegbar / 2), beide Fenster gleich lang, ohne
//     Ueberlappung. Unter 1 → kein Vergleich, Rising „—".
export function metaPulseRisingWindow(o: {
  requestedDays: number;
  /** metaPulseCompleteDay; fehlt er, der neueste Datentag. */
  anchorDay: string | null | undefined;
  /** Erster voller Tag des Sets; null = keine Untergrenze. */
  firstFullDay: string | null | undefined;
  /** risingDayTypes ueber dieselben Regionen; null = keine Pruefung der Zaehlart. */
  dayTypes: ReadonlyMap<string, RisingDayType> | null | undefined;
  todayNum: number;
}): MetaPulseVelocityWindow {
  const dayNum = (d?: string | null) => (d ? Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / DAY_MS) : NaN);
  const dayIso = (n: number) => isoDay(new Date(n * DAY_MS));
  const anchorNum = dayNum(o.anchorDay);
  const none = (anchor: number, available = 0): MetaPulseVelocityWindow => {
    const n = Number.isFinite(anchor) ? anchor : o.todayNum;
    return {
      mode: 'none', effShift: 0, effDays: 0, velocityPatch: null,
      anchorOffsetDays: Math.max(0, o.todayNum - n), anchorDay: dayIso(n), availableDays: available,
    };
  };
  if (!Number.isFinite(anchorNum)) return none(NaN);
  const floorNum = dayNum(o.firstFullDay);
  const anchorType = o.dayTypes ? o.dayTypes.get(dayIso(anchorNum)) : undefined;
  if (o.dayTypes && anchorType !== 'catalog' && anchorType !== 'catalog2' && anchorType !== 'classic') return none(anchorNum);
  let available = 0;
  for (let d = anchorNum; available < 2 * META_PULSE_RISING_MAX_DAYS; d--) {
    if (Number.isFinite(floorNum) && d < floorNum) break;
    if (o.dayTypes && o.dayTypes.get(dayIso(d)) !== anchorType) break;
    available++;
  }
  const wanted = Math.min(META_PULSE_RISING_MAX_DAYS, Math.max(1, Math.floor(Number(o.requestedDays) || 1)));
  const n = Math.min(wanted, Math.floor(available / 2));
  if (n < 1) return none(anchorNum, available);
  return {
    mode: 'window', effShift: n, effDays: n, velocityPatch: null,
    anchorOffsetDays: Math.max(0, o.todayNum - anchorNum),
    anchorDay: dayIso(anchorNum),
    availableDays: available,
    ...(anchorType === 'catalog2' ? { fassung: 2 as const } : {}),
  };
}

// Letzter Tag, fuer den alle Regionen ihre Tageszahlen haben. Quelle:
// tft_daily_crawl_meta (region, day, finished_at) der letzten Tage, nur das
// gewaehlte Set, alle Buckets (die Bucket-Zahl je Region schwankt 8-10).
// Eine Zeile zaehlt erst nach META_PULSE_COMPLETE_SETTLE_MS — die Meta-Zeile
// wird vor den Comp-Zahlen geschrieben. Regionen, deren neuester Tag mehr als
// einen Tag hinter dem Gesamtstand liegt, gelten als ausgefallen und halten
// den Anker nicht fest. null = keine Aussage moeglich → bisheriges Verhalten.
export const META_PULSE_COMPLETE_SETTLE_MS = 10 * 60 * 1000;
/** Zeilen ab neuester Tag − 2 reichen (ausgefallen = neuester Tag < Gesamtstand − 1). */
export const META_PULSE_COMPLETE_LOOKBACK_DAYS = 2;

export interface CrawlMetaDayRow {
  region: string;
  day: string;
  finished_at: string | null;
  /** Set der Zeile; fullDayComplete(…, currentSet) zaehlt dann nur das laufende. */
  set_number?: number | string | null;
}

export function metaPulseCompleteDay(
  rows: ReadonlyArray<CrawlMetaDayRow>,
  regions: ReadonlyArray<string>,
  nowMs: number,
  // 0 fuer den Snapshot-Publisher: er startet erst nach dem kompletten
  // Crawl-Lauf, die Wartezeit wuerde die letzte Region (vn2) ausschliessen.
  settleMs: number = META_PULSE_COMPLETE_SETTLE_MS,
): string | null {
  const wanted = new Set(regions);
  const latest = new Map<string, string>();
  for (const r of rows) {
    if (!wanted.has(r.region) || !r.finished_at) continue;
    const fin = Date.parse(r.finished_at);
    if (!Number.isFinite(fin) || nowMs - fin < settleMs) continue;
    const day = String(r.day).slice(0, 10);
    const prev = latest.get(r.region);
    if (!prev || day > prev) latest.set(r.region, day);
  }
  if (latest.size === 0) return null;
  const toNum = (d: string) => Math.floor(Date.parse(d) / DAY_MS);
  const days = [...latest.values()];
  const newest = Math.max(...days.map(toNum));
  const alive = days.map(toNum).filter(n => n >= newest - 1);
  return isoDay(new Date(Math.min(...alive) * DAY_MS));
}

/** Je Set, nicht je Patch: das Fenster haengt nicht am gewaehlten Patch. */
export function metaPulseVelocityPath(setNumber: number, bucketLabel: string, w: MetaPulseVelocityWindow): string {
  return `tft/meta-pulse/velocity/set${setNumber}/all__${bucketLabel}__${w.mode}_a${w.anchorDay}_d${w.effDays}_s${w.effShift}${w.fassung === 2 ? '_f2' : ''}.json`;
}

export interface MetaPulseVelocityRow {
  cluster_key: string;
  games_now: number;
  games_prev: number;
  sum_placement_now: number;
  sum_placement_prev: number;
}

export interface MetaPulseVelocitySnapshot {
  v: 2;
  generatedAt: string;
  set: number;
  regions: string[];
  buckets: string[];
  minGames: number;
  mode: 'window';
  anchorDay: string;
  effDays: number;
  effShift: number;
  /** 2 = Tage mit Katalog-Fassung 2 gezaehlt (MetaPulseVelocityWindow.fassung); fehlt = 1 oder klassisch. */
  fassung?: 2;
  rows: MetaPulseVelocityRow[];
}

// Gueltig je Fenster: Anker, Laenge und Zaehlart stecken im Fenster (ein neuer
// Tag oder eine nachgezaehlte Zaehlart ergibt einen anderen Pfad). Keine
// Pruefung auf die Spielzahl des Patches mehr — sie stieg 4–5-mal am Tag und
// rechnete jedes Mal alle Fenster neu, obwohl der Anker nur einmal am Tag wechselt.
export function isValidMetaPulseVelocity(snap: unknown, want: {
  set: number;
  regions: ReadonlyArray<string>;
  buckets: ReadonlyArray<string>;
  window: MetaPulseVelocityWindow;
  now: number;
}): snap is MetaPulseVelocitySnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as Partial<MetaPulseVelocitySnapshot>;
  if (s.v !== 2 || !Array.isArray(s.rows) || !Array.isArray(s.regions) || !Array.isArray(s.buckets)) return false;
  if (Number(s.set) !== want.set) return false;
  if (listKey(s.regions) !== listKey(want.regions) || listKey(s.buckets) !== listKey(want.buckets)) return false;
  if (Number(s.minGames) !== META_PULSE_VELOCITY_MIN_GAMES) return false;
  const w = want.window;
  if (w.mode !== 'window' || s.mode !== w.mode || s.anchorDay !== w.anchorDay
    || Number(s.effDays) !== w.effDays || Number(s.effShift) !== w.effShift) return false;
  if ((s.fassung === 2) !== (w.fassung === 2)) return false;
  const age = want.now - Date.parse(String(s.generatedAt));
  return Number.isFinite(age) && age >= -5 * 60 * 1000 && age <= META_PULSE_VELOCITY_MAX_AGE_MS;
}

// Comp-Detail fuer die Overwolf-App: Aufstellung (ein Feld je Unit), Endstufe
// der Spieler mit Ergebnis, wann die Stufen erreicht werden und die
// meistgespielten fruehen Boards je Spielerstufe 4-7.
//
// Zahlen kommen aus denselben Routen wie die Detailseite (/api/tft/comps mit
// slug, /api/tft/positions/by-units) im selben Prozess; Stufen-Zeitpunkte und
// Early-Boards aus der MetaTFT-Datei des laufenden Sets. Das Brett rechnet
// buildCompBoards — dieselbe Funktion wie das Brett der Comp-Liste
// (/api/tft/comps/board).
import { NextRequest } from 'next/server';
import { GET as compsGET } from '../../../tft/comps/route';
import { GET as byUnitsGET } from '../../../tft/positions/by-units/route';
import { loadGuidesFromDisk } from '../../../../lib/tft-comp-guides-server';
import { guideStyleFromUnits } from '../../../../lib/tft-comp-guides';
import { parseClusterKey } from '../../../../lib/tft-cluster';
import { LOW_DATA_GAMES, type CompEmblems } from '../../../../lib/tft-comp-outcome';
import { plantBundleFor } from '../../../../lib/tft-classify-comp';
import { compBoardPlants } from '../../../../lib/tft-comp-board';
import {
  BOARD_UNIT_RE, COMPANION_API_VERSION, EARLY_MIN_GAMES, POSITIONING_MIN_GAMES,
  buildCompBoards, companionJson, companionListQuery, companionListV2, companionPreflight, companionStats, compPositioning, parseGuideParam, pickLevelBoards,
  type CellShares, type CompanionCompDetail,
} from '../../../../lib/companion-api';
import { TFT_DEFAULT_BUCKET } from '../../../../lib/tft-tier-bucket';
import { innerCatalogFallback } from '../../../../lib/snapshot-fallback';

export const maxDuration = 60;

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
const CACHE = { cdn: 'public, s-maxage=1800, stale-while-revalidate=21600' };
// Comp-Antwort aus der letzten guten Katalog-Sicht (innerCatalogFallback).
const CACHE_SHORT = { cdn: 'public, s-maxage=300, stale-while-revalidate=3600' };
// Ab 0.9 (Filter der Liste): Fehlschlag kurz zwischenspeichern, sonst trifft
// jeder neue Klick wieder die Datenbank (Rang ausserhalb des Vorrats).
const FAIL_SHORT = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };
const MISSING_SHORT = { cdn: 'public, s-maxage=60', browser: 'no-store' };

export function OPTIONS() {
  return companionPreflight();
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const slug = sp.get('slug') || '';
  if (!/^[\w@~*.-]{3,160}$/.test(slug)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'bad_slug' }, { status: 400, ...NO_STORE });
  }
  const region = /^[a-z0-9_]{2,20}$/.test(sp.get('region') || '') ? sp.get('region')! : 'all';
  const askedUnits = (sp.get('units') || '').split(',').map(u => u.trim()).filter(u => BOARD_UNIT_RE.test(u)).slice(0, 12);
  // Ab App 0.6: Carries + Item-Traeger fuer die Early-Game-Zuordnung.
  const askedCarries = (sp.get('carries') || '').split(',').map(u => u.trim()).filter(u => BOARD_UNIT_RE.test(u)).slice(0, 6);
  // Ab App 0.8.4: Elderwood-Pflanzen auf den Brettern. Aeltere Apps kennen sie
  // nicht (kein Name, kein Bild) und bekommen weiter Bretter ohne.
  const withPlants = sp.get('plants') === '1';

  // Ab App 0.9 (?list=2): Patch, Rang und Tage der Comp-Liste, damit Detail und
  // Liste dieselben Zahlen zeigen. Ohne den Schalter wie bis 0.8.5.
  const lq = companionListV2(sp) ? companionListQuery(sp) : null;

  const origin = request.nextUrl.origin;
  const inner = new URL('/api/tft/comps', origin);
  inner.search = new URLSearchParams({
    slug, patch: lq?.patch ?? 'current', bucket: lq?.bucket ?? TFT_DEFAULT_BUCKET, days: String(lq?.days ?? 3), region,
    // Wie die Detailseite — nur fuer diese Anfrage gibt es den vorberechneten
    // Stand (snapshot-matrix DETAIL_MIN_GAMES), sonst rechnet die DB live.
    minGames: '30', variant: 'family',
  }).toString();
  const res = await compsGET(new NextRequest(inner));
  if (!res.ok) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'comp_unavailable' }, { status: 503, ...(lq ? FAIL_SHORT : NO_STORE) });
  }
  const body = await res.json().catch(() => null) as {
    comp?: {
      clusterKey?: string;
      typicalUnits?: Array<{ characterId: string; gamesWithUnit?: unknown; star3Games?: unknown }>;
      mergedFamilies?: string[];
      outcome?: {
        levels?: Array<{ level: number; games: number; share: number; avgPlacement: number; top4Rate: number; top1Rate: number }>;
        units?: Array<{ characterId: string; levelGames?: Record<string, number> }>;
        emblems?: CompEmblems;
      } | null;
    } | null;
  } | null;
  const comp = body?.comp;
  if (!comp) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'not_found' }, { status: 404, ...(lq ? MISSING_SHORT : NO_STORE) });
  }

  // Feld-Anteile je Unit (by-units nimmt hoechstens 12 Units je Anfrage).
  // metatftOnly: Elderwood-Pflanzen, nur MetaTFT-Felder (by-units ?only=metatft).
  const fetchShares = async (ids: string[], { families, guide }: { families: string[]; guide: string | null }, metatftOnly = false) => {
    const pos = new URL('/api/tft/positions/by-units', origin);
    pos.search = new URLSearchParams({
      units: ids.join(','),
      ...(families.length ? { cluster: families.join(',') } : {}),
      ...(guide ? { guide } : {}),
      ...(metatftOnly ? { only: 'metatft' } : {}),
    }).toString();
    const pr = await byUnitsGET(new NextRequest(pos)).catch(() => null);
    const pj = pr && pr.ok ? await pr.json().catch(() => null) as {
      hasData?: boolean; source?: CompanionCompDetail['boardSource']; units?: CellShares;
    } | null : null;
    return pj?.hasData && pj.units ? { units: pj.units, source: pj.source ?? null } : null;
  };

  // Endbretter je Spielerstufe 5-9 ab 50 Spielen in EINEM Durchgang: daraus
  // das Positioning wie auf der Homepage (7-9 ab 50) und fuer Apps bis 0.8.0
  // das alte Feld (5-9 ab LOW_DATA_GAMES). Das Brett einer Stufe haengt nicht
  // von den anderen Stufen ab (tft-comp-board.test.mjs).
  // Ab 0.8.1 schickt die App die MetaTFT-Comp ihrer Comp-Zeile mit (?guide=).
  const guides = loadGuidesFromDisk();
  const boards = await buildCompBoards({
    comp,
    fetchShares,
    guides,
    levelRange: [5, 9],
    minLevelGames: POSITIONING_MIN_GAMES,
    earlyMinGames: EARLY_MIN_GAMES,
    boardUnits: askedUnits,
    extraCarries: askedCarries,
    guideId: parseGuideParam(sp.get('guide')),
    guideStyle: guideStyleFromUnits(parseClusterKey(comp.clusterKey || slug)?.carry, comp.typicalUnits),
    ...(withPlants ? {
      plants: compBoardPlants(plantBundleFor(), comp.outcome?.emblems, (ids, ctx) => fetchShares(ids, ctx, true).then(r => r?.units ?? null)),
    } : {}),
  });
  const legacyBoards = pickLevelBoards(boards.boardsByPlayerLevel, comp.outcome?.levels, [5, 9], LOW_DATA_GAMES);

  const out: CompanionCompDetail = {
    v: COMPANION_API_VERSION,
    slug,
    board: boards.board,
    boardSource: boards.boardSource,
    levels: (comp.outcome?.levels || []).map(l => ({
      level: l.level,
      share: Number(l.share.toFixed(3)),
      ...companionStats(l),
    })),
    levelTiming: boards.levelTiming,
    early: boards.early,
    ...(legacyBoards ? { boardsByPlayerLevel: legacyBoards } : {}),
    positioning: compPositioning(boards, comp.outcome?.levels, guides),
    guideId: boards.guideId,
  };
  // Ohne Ergebnis-Bloecke (Zeitlimit der Abfrage) nicht zwischenspeichern,
  // sonst fehlt der Umschalter eine halbe Stunde lang.
  const innerFb = innerCatalogFallback(res);
  return companionJson(out, comp.outcome && innerFb !== 'degraded' ? (innerFb === 'short' ? CACHE_SHORT : CACHE) : NO_STORE);
}

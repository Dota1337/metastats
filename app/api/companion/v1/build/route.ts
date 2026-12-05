// What to build fuer die Overwolf-App ab 0.10 (Plan Phase 2, S7): dieselbe
// Rechnung wie /tft/meta-pulse/what-to-build, je Box eine Anfrage.
//   ?unit=&combo=&fixed=&compare=&star=&trait=&kind=&region=&bucket=&lang=
//       eine Box: Stern-, Items- und bei Vergleich einzelner Items die zwei
//       Seiten-Abfragen an den Explorer, NACHEINANDER (eine Spur im Dienst),
//       immer neuester Patch, IP des Nutzers durchgereicht.
//   ?part=options&lang=          Auswahl fuer neue Boxen (Units, Items, Synergien)
//   ?part=question&text=&lang=   Satz der Suchleiste (&choice=<term>:<id>)
// Rechnung in companion-build.ts / tft-what-to-build-box.ts. Abschalter
// COMPANION_BUILD=0 oder TFT_WHAT_TO_BUILD_ENABLED = false → 404.
import { NextRequest } from 'next/server';
import { GET as explorerGET } from '../../../tft/explorer/route';
import { COMPANION_API_VERSION, companionJson, companionPreflight } from '../../../../lib/companion-api';
import { companionExplorerCall, companionExplorerFailure } from '../../../../lib/companion-explorer';
import { COMPANION_SHORT_CACHE, shortestCdnCache } from '../../../../lib/companion-unit-detail';
import {
  companionBuildBox, companionBuildChoices, companionBuildContext, companionBuildLang, companionBuildOptions, companionBuildQuery,
  companionBuildQuestion, companionBuildScope,
} from '../../../../lib/companion-build';
import { boxPlan, boxRowsOf, compareKindsDiffer, type BoxQueryResult } from '../../../../lib/tft-what-to-build-box';
import { itemListRules } from '../../../../lib/tft-what-to-build';
import { isBelowExplorerRanks } from '../../../../lib/tft-unit-basic-builds';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import type { ItemTexts } from '../../../../lib/tft-item-texts';
import { CURRENT_SET } from '../../../../lib/current-set';
import { TFT_WHAT_TO_BUILD_ENABLED } from '../../../../lib/feature-flags';

export const maxDuration = 60;

const SWITCH = () => TFT_WHAT_TO_BUILD_ENABLED && process.env.COMPANION_BUILD !== '0';
const NO_STORE = { cdn: 'no-store', browser: 'no-store' };
// Kurz zwischenspeichern statt no-store: sonst trifft jeder neue Versuch der App wieder alles.
const FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };
// Auswahl und Suchsatz aendern sich nur mit dem Bundle (wie lookups).
const ASSET_CACHE = { cdn: 'public, s-maxage=21600, stale-while-revalidate=86400', browser: 'public, max-age=3600' };
// Frist der ganzen Huelle (maxDuration 60 s): bis zu vier Abfragen nacheinander,
// innere Explorer-Frist 40 s je Abfrage.
const BUILD_BUDGET_MS = 50_000;

export function OPTIONS() {
  return companionPreflight();
}

const loadAssets = (request: NextRequest) =>
  fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-assets.json`)
    .then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null))
    .catch(() => null);

// Wie loadItemTexts der Seite (laufendes Set, Datei mit `items`).
const loadItemTexts = (request: NextRequest) =>
  fetch(`${trustedSelfOrigin(request.nextUrl)}/tft-item-texts-${CURRENT_SET}.json`)
    .then(r => (r.ok ? r.json() : null))
    .then(j => (j && typeof j === 'object' && j.items ? (j as ItemTexts) : null))
    .catch(() => null);

const assetsMissing = () => companionJson({ v: COMPANION_API_VERSION, error: 'assets_unavailable' }, { status: 503, ...FAIL });

async function optionsGET(request: NextRequest) {
  const assets = await loadAssets(request);
  if (!assets) return assetsMissing();
  const { options } = companionBuildContext(assets, companionBuildLang(request.nextUrl.searchParams));
  if (!options.units.length) return assetsMissing();
  return companionJson(companionBuildOptions(options, Number(assets.set) || null), ASSET_CACHE);
}

async function questionGET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const assets = await loadAssets(request);
  if (!assets) return assetsMissing();
  const lang = companionBuildLang(sp);
  const { options } = companionBuildContext(assets, lang);
  if (!options.units.length) return assetsMissing();
  return companionJson(companionBuildQuestion(sp.get('text') ?? '', lang, companionBuildChoices(sp), options, assets), ASSET_CACHE);
}

async function boxGET(request: NextRequest) {
  const q = companionBuildQuery(request.nextUrl.searchParams);
  const box = q.box;
  if (!box) return companionJson({ v: COMPANION_API_VERSION, error: 'bad_unit' }, { status: 400, ...NO_STORE });
  // Gold/Silber/Bronze kennt der Explorer nicht (seine Antwort waere die aller Raenge).
  if (isBelowExplorerRanks(q.bucket)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'no_explorer' }, { status: 400, cdn: COMPANION_SHORT_CACHE });
  }
  const [assets, texts] = await Promise.all([loadAssets(request), loadItemTexts(request)]);
  if (!assets) return assetsMissing();
  const { options, kindOf } = companionBuildContext(assets, q.lang);
  if (!options.units.length) return assetsMissing();
  // Unbekannte Unit (alter Stand, anderes Set): die Seite zeigt keine Box.
  if (!options.unitById.has(box.unit)) {
    return companionJson({ v: COMPANION_API_VERSION, error: 'unknown_unit' }, { status: 404, cdn: COMPANION_SHORT_CACHE });
  }
  const scope = companionBuildScope(q);
  const deadline = Date.now() + BUILD_BUDGET_MS;
  const cdns: string[] = [];

  // Erst der Standard-Stern (nur bei star=auto), dann Items, dann die zwei Seiten.
  let plan = boxPlan(box, scope, options, true, () => null);
  if (plan.starsQ) {
    const stars = await companionExplorerCall(explorerGET, request, plan.starsQ, deadline);
    if (!stars.ok) return companionExplorerFailure(stars);
    cdns.push(stars.cdn);
    plan = boxPlan(box, scope, options, true, () => ({ data: stars.body }));
  }
  const items = await companionExplorerCall(explorerGET, request, plan.items!, deadline);
  if (!items.ok) return companionExplorerFailure(items);
  cdns.push(items.cdn);
  const rules = itemListRules(texts);
  const rows = boxRowsOf(items.body, box, options, kindOf, rules);
  let split: [BoxQueryResult, BoxQueryResult] | null = null;
  // Verschiedene Sorten bekommen nie ein Urteil: die zwei Abfragen sparen.
  if (plan.split && !compareKindsDiffer(box, rows)) {
    const a = await companionExplorerCall(explorerGET, request, plan.split[0], deadline);
    if (!a.ok) return companionExplorerFailure(a);
    const b = await companionExplorerCall(explorerGET, request, plan.split[1], deadline);
    if (!b.ok) return companionExplorerFailure(b);
    cdns.push(a.cdn, b.cdn);
    split = [{ data: a.body }, { data: b.body }];
  }
  const out = companionBuildBox({ box, q, options, plan, items: items.body, rows, split });
  // Ohne Item-Texte fehlen Unique-/Einweg-Regeln: nur kurz zwischenspeichern.
  const cdn = shortestCdnCache([...cdns, ...(texts ? [] : [COMPANION_SHORT_CACHE])], COMPANION_SHORT_CACHE);
  return companionJson(out, { cdn });
}

export async function GET(request: NextRequest) {
  if (!SWITCH()) return companionJson({ v: COMPANION_API_VERSION, error: 'disabled' }, { status: 404, ...NO_STORE });
  const part = request.nextUrl.searchParams.get('part');
  if (part === 'options') return optionsGET(request);
  if (part === 'question') return questionGET(request);
  return boxGET(request);
}

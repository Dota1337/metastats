// What to build fuer die Overwolf-App ab 0.10 (build?…, Plan Phase 2, S7): eine
// Box, die Auswahl fuer neue Boxen und der Satz der Suchleiste.
//
// Reine Funktionen ohne Netz: die Route (app/api/companion/v1/build) holt die
// Explorer-Antworten nacheinander und reicht sie hier durch. Gerechnet wird mit
// denselben Funktionen wie /tft/meta-pulse/what-to-build (tft-what-to-build,
// tft-what-to-build-box) — die App zeigt nur an und filtert nach dem Reiter.
import { absoluteUrl, companionListQuery } from './companion-api';
import {
  COMPANION_API_VERSION,
  type CompanionBuildBox, type CompanionBuildBoxState, type CompanionBuildOptions, type CompanionBuildQuestion,
  type CompanionBuildRow, type CompanionBuildVerdict,
} from './companion-types';
import { buildExplorerOptions, type ExplorerOptions } from '../components/tft/explorer/explorer-options';
import { browseUnits } from '../components/tft/explorer/explorer-search';
import type { TftAssetsBundle } from './tft-cdragon';
import {
  LATEST_PATCH, isExplorerId, legacyBucketToRanks, parseExplorerParams, type ExplorerResponse,
} from './tft-explorer-query';
import { itemBucketOf, type ItemBucket } from './tft-item-bucket';
import { isLang, type Lang } from './lang-path';
import type { TierBucket } from './tft-tier-bucket';
import {
  MAX_BOXES, MAX_FIXED, boxFromQuestion, buildQuestionDict, emptyBox, minCombo, normalizeBox, parseBuildQuestion,
  type BoxRow, type BuildBox, type BuildKind, type BuildScope, type Combo, type ParsedQuestion, type StarChoice, type Verdict,
} from './tft-what-to-build';
import {
  boxCapped, boxRowView, boxTraitChoices, boxVerdict, type BoxPlan, type BoxQueryResult,
} from './tft-what-to-build-box';

const round2 = (v: number | null | undefined): number | null =>
  v == null || !Number.isFinite(v) ? null : Number(v.toFixed(2));
// Ganze Prozent wie die Karte (Math.round(v * 100)), als Anteil.
const pct = (v: number | null | undefined): number | null =>
  v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;

const KINDS: BuildKind[] = ['standard', 'artifact', 'emblem', 'radiant'];

/** Auswahllisten und Item-Sorte wie die Seite (buildExplorerOptions, itemBucketOf). */
export function companionBuildContext(assets: TftAssetsBundle, lang: Lang): { options: ExplorerOptions; kindOf: (id: string) => ItemBucket } {
  return { options: buildExplorerOptions(assets, lang), kindOf: (id: string) => itemBucketOf(id, assets) };
}

export const companionBuildLang = (sp: URLSearchParams): Lang => {
  const raw = sp.get('lang');
  return raw && isLang(raw) ? raw : 'en';
};

export interface CompanionBuildQuery {
  /** null = fehlende oder ungueltige Unit-Kennung. */
  box: BuildBox | null;
  /** Region in der Form des Explorers ('all' oder Kuerzel). */
  region: string;
  bucket: TierBucket;
  lang: Lang;
}

/**
 * Box aus der Adresse: unit, combo 1–3, fixed=a,b, compare=x,y (Trio-Zeilen mit |),
 * star auto|all|1|2|3, trait, kind. Gleiche Regeln wie die Box-Teile der
 * Seiten-Adresse (parseBoxToken): unbekannte Werte fallen still weg, danach normalizeBox.
 */
export function companionBuildQuery(sp: URLSearchParams): CompanionBuildQuery {
  const q = companionListQuery(sp);
  // Region nur, wenn der Explorer sie annimmt (seine eigene Regel), sonst alle.
  const region = parseExplorerParams(new URLSearchParams([['r', q.region]])).region;
  const unit = sp.get('unit') ?? '';
  let box: BuildBox | null = null;
  if (isExplorerId(unit)) {
    const c = sp.get('combo');
    const s = sp.get('star');
    const trait = sp.get('trait');
    const kind = sp.get('kind');
    const star: StarChoice = s === 'all' ? 'all' : s === '1' || s === '2' || s === '3' ? (Number(s) as 1 | 2 | 3) : 'auto';
    box = normalizeBox({
      unit,
      combo: (c === '2' || c === '3' ? Number(c) : 1) as Combo,
      fixed: (sp.get('fixed') ?? '').split(',').filter(isExplorerId),
      compare: (sp.get('compare') ?? '').split(',').filter(k => !!k && k.split('|').every(isExplorerId)),
      star,
      trait: trait && isExplorerId(trait) ? trait : null,
      kind: (KINDS as string[]).includes(kind ?? '') ? (kind as BuildKind) : 'standard',
    });
  }
  return { box, region, bucket: q.bucket, lang: companionBuildLang(sp) };
}

/** Filter der Seite: Rang wie die Unit-Huelle (legacyBucketToRanks), immer neuester Patch. */
export function companionBuildScope(q: Pick<CompanionBuildQuery, 'region' | 'bucket'>): BuildScope {
  return { region: q.region, ranks: legacyBucketToRanks(q.bucket), patches: [LATEST_PATCH] };
}

const stateOf = (b: BuildBox): CompanionBuildBoxState => ({
  unit: b.unit, combo: b.combo, fixed: [...b.fixed], compare: [...b.compare], star: b.star, trait: b.trait, kind: b.kind,
});

function rowOut(box: BuildBox, r: BoxRow): CompanionBuildRow {
  const view = boxRowView(box, r);
  const out: CompanionBuildRow = {
    key: r.restKey,
    items: [...r.rest],
    kind: r.kind,
    games: r.games,
    avg: round2(r.avg),
    half: view.showRange ? round2(r.half) : null,
    top4: pct(r.top4),
    top1: pct(r.top1),
  };
  if (view.faint) out.faint = true;
  if (r.noData) out.noData = true;
  if (view.copies > 1) out.copies = view.copies;
  if (view.fixable) out.canFix = true;
  if (view.comparable) out.canCompare = true;
  return out;
}

const verdictOut = (v: Verdict | null): CompanionBuildVerdict | null =>
  v == null ? null : v.state === 'better' ? { state: 'win', winner: v.winner, diff: v.diff } : { state: v.state };

/** Antwort einer Box aus den Explorer-Antworten (Items + bei Vergleich einzelner Items die zwei Seiten). */
export function companionBuildBox(p: {
  box: BuildBox;
  q: CompanionBuildQuery;
  options: ExplorerOptions;
  plan: BoxPlan;
  items: ExplorerResponse;
  /** boxRowsOf(items, …): Zeilen aller Reiter in der Reihenfolge der Seite. */
  rows: readonly BoxRow[];
  split: readonly [BoxQueryResult | null, BoxQueryResult | null] | null;
}): CompanionBuildBox {
  const { box, q, options, plan, items, rows } = p;
  return {
    v: COMPANION_API_VERSION,
    box: stateOf(box),
    filters: { region: q.region, bucket: q.bucket, patch: 'current' },
    patch: items.query?.patches?.[0] ?? null,
    star: plan.star,
    starAuto: box.star === 'auto',
    minCombo: minCombo(box.fixed.length),
    games: items.summary.games,
    capped: boxCapped(items),
    rows: rows.map(r => rowOut(box, r)),
    traits: boxTraitChoices(options, options.unitById.get(box.unit)?.traits)
      .map(x => ({ id: x.id, label: x.label, count: x.mins.length >= 2 ? x.mins[1] : null })),
    verdict: verdictOut(boxVerdict(box, rows, items, p.split)),
  };
}

/** Auswahl fuer neue Boxen: Units (Plus-Feld), Items und Synergien in `options.lang`. */
export function companionBuildOptions(options: ExplorerOptions, set: number | null): CompanionBuildOptions {
  return {
    v: COMPANION_API_VERSION,
    set,
    maxBoxes: MAX_BOXES,
    maxFixed: MAX_FIXED,
    units: options.units.map(u => ({
      id: u.id, label: u.label, cost: u.cost, img: absoluteUrl(u.img), ...(u.unlock ? { locked: true as const } : {}),
    })),
    unitRows: browseUnits(options.units, options.lang).map(row => ({ cost: row[0].cost, units: row.map(u => u.id) })),
    items: options.items.map(i => ({ id: i.id, label: i.label, img: absoluteUrl(i.img), kind: i.bucket })),
    traits: options.traits.map(t => ({ id: t.id, label: t.label, img: absoluteUrl(t.img), mins: [...t.mins] })),
  };
}

/** Laengster Satz, den die Huelle zerlegt (die Suchleiste hat keine Grenze; Schutz vor Riesen-Eingaben). */
export const COMPANION_QUESTION_MAX = 300;

/** Entschiedene mehrdeutige Begriffe: &choice=<term>:<id> (mehrfach). */
export function companionBuildChoices(sp: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of sp.getAll('choice')) {
    const at = raw.lastIndexOf(':');
    if (at <= 0) continue;
    const term = raw.slice(0, at);
    const id = raw.slice(at + 1);
    if (term.length <= 100 && isExplorerId(id)) out[term] = id;
  }
  return out;
}

/** Satz der Suchleiste wie auf der Seite (parseBuildQuestion), dazu die fertigen Boxen (applyQuestion/boxFromQuestion). */
export function companionBuildQuestion(
  text: string, lang: Lang, choices: Record<string, string>, options: ExplorerOptions, assets: TftAssetsBundle | null,
): CompanionBuildQuestion {
  // Namen je Sprache aus dem Bundle: dieselben, die die Seite zeigt.
  const dict = buildQuestionDict(options, {
    itemNames: id => assets?.items[id]?.names,
    unitNames: id => assets?.champions[id]?.names,
  });
  const parsed: ParsedQuestion = text.trim()
    ? parseBuildQuestion(text.slice(0, COMPANION_QUESTION_MAX), dict, lang, choices)
    : { units: [], fixed: [], compare: [], ambiguous: [] };
  const found = parsed.units.length + parsed.fixed.length + parsed.compare.length + parsed.ambiguous.length > 0;
  const open = parsed.ambiguous.length > 0;
  const kindOf = (id: string) => itemBucketOf(id, assets);
  const boxes = open ? [] : parsed.units.map((unit, i) => stateOf(i === 0 ? boxFromQuestion(unit, parsed, kindOf) : emptyBox(unit)));
  let pending: CompanionBuildQuestion['pending'] = null;
  if (!open && !parsed.units.length && (parsed.fixed.length || parsed.compare.length)) {
    const s = stateOf(boxFromQuestion('', parsed, kindOf));
    pending = { combo: s.combo, fixed: s.fixed, compare: s.compare, star: s.star, trait: s.trait, kind: s.kind };
  }
  return {
    v: COMPANION_API_VERSION,
    units: parsed.units, fixed: parsed.fixed, compare: parsed.compare,
    ambiguous: parsed.ambiguous.map(a => ({ term: a.term, ids: [...a.ids] })),
    found, boxes, pending,
  };
}

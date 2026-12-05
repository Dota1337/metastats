// Unit-Detail fuer die Overwolf-App ab 0.10 (units?list=2&id= und
// units?list=2&part=builds&id=), dazu „Comps mit dieser Unit" fuer comps?list=2.
//
// Reine Funktionen ohne Netz: die Route holt Seiten-Antworten im selben Prozess
// und reicht sie hier durch. Gerechnet wird mit denselben Funktionen wie
// /tft/units/[id] (tft-unit-builds-view, tft-unit-basic-builds,
// tft-unit-ability-view, tft-comp-families) — die App zeigt nur an, sortiert,
// filtert und blaettert die gelieferten Zeilen.
import type { CompFamily } from '../components/tft/CompFamilyRow';
import { absoluteUrl, companionListQuery, companionStats, SITE_ORIGIN, type CompanionListQuery } from './companion-api';
import type {
  CompanionAbilityForm, CompanionAbilitySeg, CompanionItemSlots, CompanionStarDistRow, CompanionUnitAbility,
  CompanionUnitBuildRow, CompanionUnitBuildSort, CompanionUnitBuilds, CompanionUnitBuildsTable, CompanionUnitDetailV2,
  CompanionUnitRefSummary, CompanionUnitTimelinePoint,
} from './companion-types';
import { COMPANION_API_VERSION } from './companion-types';
import { familyShowsUnit } from './tft-comp-families';
import type { TftAssetsBundle } from './tft-cdragon';
import type { ExplorerResponse } from './tft-explorer-query';
import { buildExplorerUrl } from './tft-explorer-url';
import { itemBucketOf } from './tft-item-bucket';
import type { Lang } from './lang-path';
import { tftPatchLabel } from './tft-patch-label';
import type { TierBucket } from './tft-tier-bucket';
import { tftStatLabel } from './i18n-tft-stats';
import { tftUnitCardLabel } from './i18n-tft-unit';
import { MIN_TIER_GAMES, type Scored } from './tft-unit-build-score';
import {
  explorerTooThin, isBelowExplorerRanks, unitBasicBuilds,
  type UnitBasicSource, type UnitBuildRow, type UnitRefSummary,
} from './tft-unit-basic-builds';
import {
  starShareLabel, unitBuildSortFor, unitBuildSorter, unitBuildsDerive, unitItemSlots, unitStarDistRows, unitStarOptions,
  UNIT_BUILD_SORTS, type UnitBuildsDerived, type UnitSlotData, type UnitStarDistRow,
} from './tft-unit-builds-view';
import { UNIT_DEFAULT_FILTERS, unitFilterOf } from './tft-unit-explorer-query';
import { parseAbilityDesc, pickLang, type UnitInfoFile } from './tft-unit-info';
import {
  abilityFormButton, abilityForms, abilityIconShort, abilityShownId, abilityStarCount, abilityStats, starValueText, unitStatCells,
} from './tft-unit-ability-view';

const round = (v: number | null | undefined, digits: number): number | null =>
  v == null || !Number.isFinite(v) ? null : Number(v.toFixed(digits));

/** Kurzer Edge-Cache, wenn eine innere Antwort nicht lange gecacht werden darf. */
export const COMPANION_SHORT_CACHE = 'public, s-maxage=60, stale-while-revalidate=300';
/** Fehler des Explorers (busy, nicht bereit, Zeitueberschreitung): kurz, damit der naechste Versuch neu fragt. */
export const COMPANION_EXPLORER_FAIL_CACHE = 'public, s-maxage=10, stale-while-revalidate=60';

const sMaxAge = (v: string): number => {
  const m = /s-maxage=(\d+)/.exec(v);
  return m ? Number(m[1]) : 0;
};

/** Edge-Cache der Huelle: der kuerzeste der inneren Antworten (ohne s-maxage zaehlt als 0). */
export function shortestCdnCache(values: readonly string[], fallback: string): string {
  if (!values.length) return fallback;
  return values.reduce((a, b) => (sMaxAge(b) < sMaxAge(a) ? b : a));
}

// ---------------------------------------------------------------------------
// Tabellen (Empfehlungen + Build-/Item-Tabelle)

const refSummary = (s: UnitRefSummary | { games: number; avg: number | null; top4: number | null; top1: number | null }): CompanionUnitRefSummary => ({
  games: s.games, avg: round(s.avg, 2), top4: round(s.top4, 3), top1: round(s.top1, 3),
});

function tableRow(s: Scored<UnitBuildRow>, kind?: CompanionUnitBuildRow['kind']): CompanionUnitBuildRow {
  const r = s.row;
  const out: CompanionUnitBuildRow = {
    items: r.key.split('|'),
    games: r.games,
    avg: round(r.avg, 2)!,
    top4: round(r.top4, 3)!,
    top1: round(r.top1, 3),
    pc: round(s.pc, 2),
    share: round(s.share, 3)!,
    tier: s.tier,
  };
  // Farbe am ungerundeten Wert wie pcClass in UnitBuilds.tsx.
  if (s.pc != null && s.pc <= -0.1) out.tone = 'b';
  else if (s.pc != null && s.pc >= 0.1) out.tone = 'w';
  // Blass wie die Seite: ohne Stufe (unter MIN_TIER_GAMES).
  if (r.games < MIN_TIER_GAMES) out.weak = true;
  if (kind) out.kind = kind;
  return out;
}

function sortOrders(list: Scored<UnitBuildRow>[], basic: boolean): Record<CompanionUnitBuildSort, number[]> {
  const out = {} as Record<CompanionUnitBuildSort, number[]>;
  for (const sort of UNIT_BUILD_SORTS) {
    const cmp = unitBuildSorter(unitBuildSortFor(basic, sort));
    // Stabil wie Array.sort der Seite: Gleichstand bleibt in Listen-Reihenfolge.
    out[sort] = list.map((_, i) => i).sort((a, b) => cmp(list[a], list[b]) || a - b);
  }
  return out;
}

/** Build- und Item-Bereich aus den Ableitungen der Seite (unitBuildsDerive). */
export function companionBuildsTable(
  d: UnitBuildsDerived,
  basic: boolean,
  summary: { builds: UnitRefSummary | null; items: UnitRefSummary | null },
  assets: TftAssetsBundle | null,
): CompanionUnitBuildsTable {
  const empty: CompanionUnitRefSummary = { games: 0, avg: null, top4: null, top1: null };
  const idx = (list: Scored<UnitBuildRow>[]) => {
    const m = new Map(list.map((s, i) => [s, i]));
    return (picked: Scored<UnitBuildRow>[]) => picked.map(s => m.get(s)!);
  };
  const inBuilds = idx(d.scoredBuilds);
  const inItems = idx(d.scoredItems);
  return {
    basic,
    tabs: d.tabs,
    sorts: basic ? ['games', 'avg', 'top4'] : [...UNIT_BUILD_SORTS],
    summary: {
      builds: summary.builds ? refSummary(summary.builds) : empty,
      items: summary.items ? refSummary(summary.items) : empty,
    },
    builds: d.scoredBuilds.map(s => tableRow(s)),
    items: d.scoredItems.map(s => tableRow(s, itemBucketOf(s.row.key, assets))),
    order: { builds: sortOrders(d.scoredBuilds, basic), items: sortOrders(d.scoredItems, basic) },
    kinds: d.kinds.filter((k): k is CompanionUnitBuildsTable['kinds'][number] => k !== 'other'),
    recommended: inBuilds(d.recommended),
    topItems: inItems(d.topItems),
    artifacts: inItems(d.artifacts),
    emblems: inItems(d.emblems),
  };
}

/** Sterne-Karte wie StarDistCard; null = Karte aus. */
export function companionStarDist(rows: UnitStarDistRow[]): CompanionStarDistRow[] | null {
  const total = rows.reduce((a, r) => a + r.games, 0);
  if (!rows.length || total <= 0) return null;
  return rows.map(r => {
    const share = r.games / total;
    return {
      star: r.sub,
      games: r.games,
      share: round(share, 3)!,
      label: starShareLabel(share),
      avg: r.avg != null && r.top4 != null ? round(r.avg, 2) : null,
      top4Pct: r.avg != null && r.top4 != null ? Number((r.top4 * 100).toFixed(0)) : null,
    };
  });
}

/** Item-Plaetze je gewaehltem Stern ("0" = keine Wahl), wie ItemSlotsCard; fehlt = Karte aus. */
export function companionItemSlots(
  slotsByTier: Record<string, Record<string, UnitSlotData>> | null | undefined,
  starGames: Record<string, number> | null | undefined,
): Record<string, CompanionItemSlots> {
  const out: Record<string, CompanionItemSlots> = {};
  for (const star of [null, 1, 2, 3, 4]) {
    const v = unitItemSlots(slotsByTier, starGames, star);
    if (!v) continue;
    out[String(star ?? 0)] = {
      star: Number(v.tier),
      slots: v.slots.map(s => ({
        slot: Number(s.si),
        items: s.entries.map(e => ({ id: e.item, pct: Number(((e.count / s.total) * 100).toFixed(0)), w: round(e.count / s.total, 3)! })),
      })),
    };
  }
  return out;
}

export interface UnitTimelineRaw { patch: string; avgPlacement: number; top4Rate: number; pickRate: number | null; games: number }

/** Verlauf wie TimelineCard: unter zwei Punkten keine Karte (leer). */
export function companionTimeline(points: readonly UnitTimelineRaw[] | null | undefined): CompanionUnitTimelinePoint[] {
  if (!points || points.length < 2) return [];
  return points.map(p => ({
    patch: p.patch,
    label: tftPatchLabel(p.patch),
    avg: round(p.avgPlacement, 2)!,
    top4: round(p.top4Rate, 3)!,
    pick: round(p.pickRate, 4),
    games: p.games,
  }));
}

// ---------------------------------------------------------------------------
// Faehigkeits-Karte

/** Karte „Fähigkeit | Werte" wie UnitAbilityCard, Texte in `lang`; null = Unit nicht in der Datei. */
export function companionAbility(info: UnitInfoFile | null, assets: TftAssetsBundle | null, unitId: string, lang: Lang): CompanionUnitAbility | null {
  if (!info || !info.units[unitId]) return null;
  const { baseId, forms } = abilityForms(info, unitId);
  const ids = forms.length > 0 ? [baseId, ...forms] : [unitId];
  const content = (id: string): CompanionAbilityForm => {
    const shownId = abilityShownId(info, unitId, id);
    const entry = info.units[shownId]!;
    const stats = abilityStats(info, baseId, shownId);
    const lines = parseAbilityDesc(pickLang(entry.ability.desc, lang));
    return {
      name: pickLang(entry.ability.name, lang) ?? null,
      mana: stats?.mana ?? null,
      starCount: abilityStarCount(lines),
      lines: lines.map(l => l.map((s): CompanionAbilitySeg => (s.k === 'icon' ? { ...s, short: abilityIconShort(s.icon) } : s))),
      stats: stats
        ? unitStatCells(stats).filter(c => c.values || c.text).map(c => ({
          key: c.key,
          label: c.key === 'range' ? tftUnitCardLabel('tft.unit.range', lang) : tftStatLabel(c.key, lang),
          ...(c.values ? { values: c.values.map(starValueText) } : { text: c.text! }),
        }))
        : null,
    };
  };
  const out: CompanionUnitAbility = { buttons: [], selected: abilityShownId(info, unitId, unitId), forms: {} };
  for (const id of ids) out.forms[id] = content(id);
  if (forms.length > 0) {
    out.buttons = ids.map(id => {
      const label = id === baseId ? tftUnitCardLabel('tft.unit.formDefault', lang) : (pickLang(info.units[id]?.form, lang) ?? id);
      const { icon, title } = abilityFormButton(assets, id, baseId, label, lang);
      return { id, label, title, icon: absoluteUrl(icon) };
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// units?list=2&id=

export interface UnitDetailRaw extends UnitBasicSource {
  characterId: string;
  itemSlotsByTier?: Record<string, Record<string, UnitSlotData>> | null;
  starGames?: Record<string, number> | null;
}

export interface UnitDetailRawBody {
  hasData?: boolean;
  set?: number | null;
  patch?: string | null;
  unit?: UnitDetailRaw | null;
}

/** Unit mit der Unlock-Bedingung wie die Seite: Formen (aliasOf) zeigen die ihrer Haupt-Kennung. */
export function companionUnlockOwner(assets: TftAssetsBundle | null, id: string): string | null {
  const ownerId = assets?.champions[id]?.aliasOf ?? id;
  return assets?.champions[ownerId]?.unlockInfo ? ownerId : null;
}

export function companionUnitDetailV2(p: {
  id: string;
  q: CompanionListQuery;
  body: UnitDetailRawBody;
  timeline: readonly UnitTimelineRaw[] | null;
  assets: TftAssetsBundle | null;
  info: UnitInfoFile | null;
  lang: Lang;
  generatedAt?: string;
}): CompanionUnitDetailV2 {
  const { id, q, body, assets } = p;
  const unit = body.unit ?? null;
  const bb = unit ? unitBasicBuilds(unit) : null;
  const basic = bb
    ? {
      table: companionBuildsTable(
        unitBuildsDerive({ basic: bb, items: null, builds: null, itemCount: null }, assets),
        true, { builds: bb.summary, items: bb.summary }, assets,
      ),
      starDist: companionStarDist(unitStarDistRows(id, null, bb.stars)),
    }
    : null;
  const out: CompanionUnitDetailV2 = {
    v: COMPANION_API_VERSION,
    id,
    set: body.set ?? assets?.set ?? null,
    patch: body.patch ?? null,
    filters: { region: q.region, bucket: q.bucket, days: q.days, patch: 'current' },
    generatedAt: p.generatedAt ?? new Date().toISOString(),
    hasData: !!body.hasData,
    stats: unit ? companionStats(unit) : null,
    explorer: !isBelowExplorerRanks(q.bucket),
    itemSlots: unit ? companionItemSlots(unit.itemSlotsByTier, unit.starGames) : {},
    basic,
    timeline: companionTimeline(p.timeline),
    ability: companionAbility(p.info, assets, id, p.lang),
  };
  const owner = companionUnlockOwner(assets, id);
  if (owner) out.unlockOwner = owner;
  return out;
}

// ---------------------------------------------------------------------------
// units?list=2&part=builds&id=

export interface CompanionUnitBuildsQuery {
  id: string;
  bucket: TierBucket;
  region: string;
  days: number;
  star: number | null;
  itemCount: number | null;
}

export const COMPANION_UNIT_ID = /^[A-Za-z0-9_]{2,60}$/;

/**
 * Filter des Explorer-Teils: Rang/Region/Tage wie die Liste (Tage nur fuer den
 * Vergleich mit der Tages-Statistik), Stern 1–4, Itemzahl 1–3. `n` fehlt = 3
 * wie die Standardansicht der Seite, `n=all` (oder sonstiger Wert) = alle.
 * null = ungueltige Kennung.
 */
export function companionUnitBuildsQuery(sp: URLSearchParams): CompanionUnitBuildsQuery | null {
  const id = sp.get('id');
  if (!id || !COMPANION_UNIT_ID.test(id)) return null;
  const q = companionListQuery(sp);
  const star = /^[1-4]$/.test(sp.get('star') || '') ? Number(sp.get('star')) : null;
  const n = sp.get('n');
  const itemCount = n == null ? UNIT_DEFAULT_FILTERS.itemCount : /^[1-3]$/.test(n) ? Number(n) : null;
  return { id, bucket: q.bucket, region: q.region, days: q.days, star, itemCount };
}

export type CompanionExplorerError = 'timeout' | 'busy' | 'notReady' | 'rateLimited' | 'unavailable' | 'failed';

/** Fehlerart wie fetchExplorer der Seite (useUnitExplorer.ts), dazu die Sperre je IP. */
export function explorerErrorCode(status: number, body: { error?: unknown } | null): CompanionExplorerError {
  return status === 504 ? 'timeout'
    : body?.error === 'busy' ? 'busy'
    : body?.error === 'not_ready' ? 'notReady'
    : status === 429 ? 'rateLimited'
    : status === 503 ? 'unavailable' : 'failed';
}

export function companionUnitBuilds(p: {
  q: CompanionUnitBuildsQuery;
  stars: ExplorerResponse;
  items: ExplorerResponse;
  builds: ExplorerResponse;
  /** Spiele der Unit in der Tages-Statistik (gleicher Filter); null = unbekannt (dann nie „duenn", wie die Seite). */
  dailyGames: number | null;
  assets: TftAssetsBundle | null;
}): CompanionUnitBuilds {
  const { q, stars, items, builds, assets } = p;
  const explorerGames = stars.summary.games;
  const filter = { star: q.star, itemCount: q.itemCount };
  const derived = unitBuildsDerive({ basic: null, items, builds, itemCount: q.itemCount }, assets);
  const url = (tab: 'builds' | 'items') => SITE_ORIGIN + buildExplorerUrl({
    units: [unitFilterOf(q.id, filter)], focus: q.id, tab, bucket: q.bucket, region: q.region,
  });
  return {
    v: COMPANION_API_VERSION,
    id: q.id,
    filters: { region: q.region, bucket: q.bucket, days: q.days, star: q.star, itemCount: q.itemCount, patch: 'current' },
    latestPatch: stars.query?.patches?.[0] ?? null,
    explorerGames,
    empty: explorerGames === 0,
    tooThin: p.dailyGames != null ? explorerTooThin(explorerGames, p.dailyGames) : false,
    starOptions: unitStarOptions(stars, q.id).filter((s): s is number => s != null),
    starDist: companionStarDist(unitStarDistRows(q.id, stars, null)),
    table: companionBuildsTable(derived, false, { builds: builds.summary, items: items.summary }, assets),
    explorerUrl: { builds: url('builds'), items: url('items') },
  };
}

// ---------------------------------------------------------------------------
// comps?list=2 → unitComps

/**
 * Comps je Unit wie „Comps mit dieser Unit" der Unit-Seite (unitListFamilies):
 * Familien der Standard-Liste, deren gezeigtes Brett die Unit traegt
 * (familyShowsUnit), in deren Reihenfolge. Nur Units mit mindestens einer Comp.
 */
export function companionUnitComps(standard: readonly CompFamily[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of standard) {
    const ids = new Set((f.mainComp.typicalUnits || []).map(u => u.characterId));
    for (const id of ids) {
      if (id && familyShowsUnit(f, id)) (out[id] ??= []).push(f.familyKey);
    }
  }
  return out;
}

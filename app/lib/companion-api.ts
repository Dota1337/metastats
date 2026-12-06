// Antworten fuer die Overwolf-App (apps/overwolf-app) unter /api/companion/v1/*.
//
// Die App rechnet nichts selbst: Familien, Namen, Item-Traeger und Tier-
// Buchstaben kommen fertig vom Server, berechnet mit denselben Funktionen wie
// /tft/comps (tft-comp-families, tft-comp-roles, tft-tier-letter). So kann die
// App nie andere Comps zeigen als die Seite.
//
// Reine Funktionen ohne Netz — die Routen holen die Daten und reichen sie hier
// durch, damit der Zuschnitt testbar bleibt (companion-api.test.mjs).
import { NextResponse } from 'next/server';
import type { CompFamily } from '../components/tft/CompFamilyRow';
import { isThreeStarUnit, parseClusterKey } from './tft-cluster';
import { showUnlockLock, tftChampionTileUrl, tftIconUrl, tftLabel, tftTraitDisplayName, tftUnlockTexts, type TftAssetsBundle } from './tft-cdragon';
import { sortUnlockRows, unlockLabels, unlockRowsOf } from './tft-unlock-rows';
import { itemTextFor, type ItemTexts } from './tft-item-texts';
import { formatTftDesc } from './tft-desc-format';
import { tftStatLabel } from './i18n-tft-stats';
import type { Lang } from './lang-path';
import {
  componentCheckFromItems, namedCarries, REROLL_LEVEL_BY_COST, rerollPlan, shownItems, sortUnitsByImportance,
  type CompRoles, type IsComponent, type RoleUnit,
} from './tft-comp-roles';
import { familyTierLetter, tierLetterOf } from './tft-tier-letter';
import { BAG_SIZE, SHOP_ODDS } from './tft-roll-odds';
import { plantIds, plantNames, plantRules } from './tft-elderwood-plants';
import { matchupVerdict, type MatchupRow } from './tft-comp-matchups';
import { DAYS_MAX, DAYS_MIN, FILTER_DEFAULTS, filtersToApiQueryString } from './tft-filters';
import { twinLabels } from './tft-twin-labels';
import {
  unitExtraOk, unitItemBase, unitItemShowsValue, unitItemTone, unitShownIds, unitsTieredFirst,
  type UnitItem, type UnitRow,
} from './tft-unit-list';
import { holdersOf, isListedItem, itemKindOf, itemTierLetter, type ItemRow } from './tft-item-tier-rows';
import { itemSortRanks } from './tft-item-tier-core';
import { tierBucketFromParam, type TierBucket } from './tft-tier-bucket';
import {
  COMPANION_API_VERSION,
  type CompanionComp, type CompanionCompUnit, type CompanionLobbyEntry, type CompanionLobbyPlayer,
  type CompanionFeatures, type CompanionLookups, type CompanionMatch, type CompanionStats, type CompanionItemListRow, type CompanionUnlockRow, type CompanionUnitItem, type CompanionUnitListRow, type CompanionVs,
} from './companion-types';

export * from './companion-types';
// Aufstellungsbrett (resolveBoard, unitsAtPlayerLevel, buildCompBoards) liegt
// in einer reinen Datei, weil die Comp-Liste es auch im Browser braucht.
export * from './tft-comp-board';

export const SITE_ORIGIN = 'https://www.metastats.gg';

// Die App laeuft unter overwolf-extension://<app-id>. Fester Stern statt
// gespiegeltem Origin: alle Routen sind lesend und ohne Cookies, und ein
// gespiegelter Origin wuerde die Edge-Kopie je Herkunft aufspalten.
export const COMPANION_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export function companionJson(
  data: unknown,
  opts: { cdn: string; browser?: string; status?: number },
): NextResponse {
  return NextResponse.json(data, {
    status: opts.status ?? 200,
    headers: {
      ...COMPANION_CORS_HEADERS,
      'Cache-Control': opts.browser ?? 'public, max-age=300',
      'Vercel-CDN-Cache-Control': opts.cdn,
      'Vercel-Cache-Tag': 'companion-api',
    },
  });
}

export function companionPreflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: COMPANION_CORS_HEADERS });
}

// ---------------------------------------------------------------------------
// Ab App 0.9 (?list=2): Comp-Liste mit den Filtern der Seite.

/** Filter der Comp-Liste ab App 0.9 — dieselben Grenzen wie /tft/comps (tft-filters.ts). */
export interface CompanionListQuery {
  patch: 'current'; // App zeigt nur den aktuellen Patch (User 05.12.2026)
  bucket: TierBucket;
  days: number;      // DAYS_MIN..DAYS_MAX
  region: string;
}

/** Schalter `list=2` (Abschalter COMPANION_LIST_V2=0: Antwort wie bis 0.8.5). */
export function companionListV2(sp: URLSearchParams, env: string | undefined = process.env.COMPANION_LIST_V2): boolean {
  return sp.get('list') === '2' && env !== '0';
}

// Unbekannte Werte fallen auf den Standard der Seite, nie auf einen Fehler: die
// App zeigt dann die Standardliste statt gar keiner.
// Patch immer `current` (User 05.12.2026: „In der App soll es keinen Vorpatch
// geben. Immer nur den aktuellen“) — auch wenn eine App 0.9.0 noch einen
// anderen Patch gespeichert hat und mitschickt.
export function companionListQuery(sp: URLSearchParams): CompanionListQuery {
  const patch = 'current' as const;
  const daysRaw = parseInt(sp.get('days') || String(FILTER_DEFAULTS.days), 10);
  const days = Number.isFinite(daysRaw) ? Math.max(DAYS_MIN, Math.min(DAYS_MAX, daysRaw)) : FILTER_DEFAULTS.days;
  const region = /^[a-z0-9_]{2,20}$/.test(sp.get('region') || '') ? sp.get('region')! : FILTER_DEFAULTS.region;
  return { patch, bucket: tierBucketFromParam(sp.get('bucket')), days, region };
}

/** Innere Abfrage an /api/tft/comps: dieselbe Adresse wie die Liste der Seite (useTftCompsData). */
export function companionListInnerQuery(q: CompanionListQuery): string {
  return `${filtersToApiQueryString({ patch: q.patch, bucket: q.bucket, days: q.days, region: q.region, velocity: 0 })}&source=data`;
}

// Bild-Pfade der Seite sind teils relativ (/api/img/...). In der App gibt es
// keinen gemeinsamen Ursprung, also immer absolut.
export function absoluteUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  if (u.startsWith('/')) return SITE_ORIGIN + u;
  return u;
}

const round = (v: number | null | undefined, digits: number): number | null =>
  v == null || !Number.isFinite(v) ? null : Number(v.toFixed(digits));

/** Spiele + Platz/Top 4/Sieg aus einer Zeile der Seiten-Routen. */
export function companionStats(r: {
  games?: number | null; avgPlacement?: number | null; top4Rate?: number | null; top1Rate?: number | null;
}): CompanionStats {
  return {
    games: Number(r.games) || 0,
    avg: round(r.avgPlacement, 2),
    top4: round(r.top4Rate, 3),
    win: round(r.top1Rate, 3),
  };
}

// Units wie auf /tft/comps: die 9 meistgespielten, nach Wichtigkeit
// (User 18.10.2026, sortUnitsByImportance), Gleichstand Kosten, dann Name.
function boardUnits<T extends RoleUnit>(
  units: readonly T[],
  roles: CompRoles,
  named: readonly string[],
  assets: TftAssetsBundle | null,
  isComponent: IsComponent,
): T[] {
  const top = [...units].sort((a, b) => countOf(b) - countOf(a)).slice(0, 9);
  return sortUnitsByImportance(top, roles, named, {
    set: assets?.set,
    isComponent,
    costOf: cid => assets?.champions[cid]?.cost ?? 1,
    nameOf: cid => (assets?.champions[cid]?.name || cid).toLowerCase(),
  });
}
const countOf = (u: RoleUnit) => (typeof u.count === 'number' && Number.isFinite(u.count) ? u.count : 0);

/** <trait>__<carry> eines cluster_key — dieselbe Regel wie familyKeyForMerge. */
export function memberKeyOf(clusterKey: string): string | null {
  const p = parseClusterKey(clusterKey);
  return p ? `${p.trait}__${p.carry}` : null;
}

export interface CompPairInput { a_key: string; b_key: string; games: number; a_better: number }

/**
 * Matchups zwischen den Comps der Liste aus den Paar-Zeilen der Datenbank
 * (zwei Comps im selben Spiel, wer landet weiter vorn). Sub-Cluster werden
 * ueber `members` ihrer Comp zugeordnet und nach Spielen gewichtet summiert,
 * wie die Detailseite es je Gegner-Familie tut. Paare innerhalb derselben
 * Comp fallen weg. Ab `minGames` Spielen, sonst kein Eintrag.
 */
export function buildCompanionVs(
  comps: Array<Pick<CompanionComp, 'key' | 'members'>>,
  pairs: CompPairInput[],
  minGames = 30,
): Record<string, Record<string, CompanionVs>> {
  const owner = new Map<string, string>();
  for (const c of comps) for (const m of c.members ?? [c.key]) if (!owner.has(m)) owner.set(m, c.key);
  const acc = new Map<string, { games: number; ahead: number }>();
  const add = (a: string, b: string, games: number, ahead: number) => {
    const k = `${a}\u0000${b}`;
    const cur = acc.get(k) ?? { games: 0, ahead: 0 };
    cur.games += games;
    cur.ahead += ahead;
    acc.set(k, cur);
  };
  for (const p of pairs) {
    const ak = memberKeyOf(p.a_key);
    const bk = memberKeyOf(p.b_key);
    const a = ak ? owner.get(ak) : undefined;
    const b = bk ? owner.get(bk) : undefined;
    const games = Number(p.games) || 0;
    if (!a || !b || a === b || games <= 0) continue;
    const aBetter = Number(p.a_better) || 0;
    add(a, b, games, aBetter);
    add(b, a, games, games - aBetter);
  }
  const out: Record<string, Record<string, CompanionVs>> = {};
  for (const [k, v] of acc) {
    if (v.games < minGames) continue;
    const [a, b] = k.split('\u0000');
    (out[a] ||= {})[b] = [v.games, Number((v.ahead / v.games).toFixed(3))];
  }
  return out;
}

/**
 * Matchups aus den Familien-Duellen (Migration 0092, je Rang gezaehlt). Die
 * Zeilen stehen in beiden Richtungen; jede Richtung wird fuer sich summiert.
 * Nur klare Matchups — dieselben Schwellen wie die Gegnerlisten der Seite
 * (tft-comp-matchups.ts): ab 100 Vergleichen, Abstand zu 50 % ueber der
 * Unsicherheit. Die App zeigt alles ueber 50 % als stark, darunter als schwach.
 */
export function buildCompanionVsFromMatchups(
  comps: Array<Pick<CompanionComp, 'key' | 'members'>>,
  rows: ReadonlyArray<MatchupRow>,
): Record<string, Record<string, CompanionVs>> {
  const owner = new Map<string, string>();
  for (const c of comps) for (const m of c.members ?? [c.key]) if (!owner.has(m)) owner.set(m, c.key);
  const acc = new Map<string, { games: number; ahead: number }>();
  for (const [comp, opp, g, b] of rows) {
    const a = owner.get(comp);
    const o = owner.get(opp);
    if (!a || !o || a === o) continue;
    const k = `${a}\u0000${o}`;
    const cur = acc.get(k) ?? { games: 0, ahead: 0 };
    cur.games += Number(g) || 0;
    cur.ahead += Number(b) || 0;
    acc.set(k, cur);
  }
  const out: Record<string, Record<string, CompanionVs>> = {};
  for (const [k, v] of acc) {
    const rate = v.games > 0 ? v.ahead / v.games : 0.5;
    const verdict = matchupVerdict(v.games, rate);
    if (verdict !== 'ahead' && verdict !== 'behind') continue;
    const [a, o] = k.split('\u0000');
    (out[a] ||= {})[o] = [v.games, Number(rate.toFixed(3))];
  }
  return out;
}

// Reroll-Regel liegt seit 22.10.2026 in tft-comp-roles.ts (die Comp-Liste im
// Browser nutzt sie auch); hier weiter exportiert fuer bestehende Aufrufer.
export { REROLL_LEVEL_BY_COST, rerollPlan };

export function toCompanionComp(
  family: CompFamily,
  assets: TftAssetsBundle | null,
): CompanionComp {
  const main = family.mainComp;
  const parts = parseClusterKey(main.slug || main.clusterKey);
  const roles = { carries: family.carries, tanks: family.tanks, itemCarriers: family.itemCarriers };
  const named = namedCarries(roles, parts?.carry ?? family.carry);
  const nameOf = (cid: string) => assets?.champions[cid]?.name || cid.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
  const traitName = tftTraitDisplayName(assets, family.trait);
  const isComponent = componentCheckFromItems(assets?.items);
  const units = boardUnits(main.typicalUnits || [], roles, named, assets, isComponent).map(u => {
    const items = shownItems(u, roles, isComponent, 3).map(it => it.apiName);
    const out: CompanionCompUnit = { id: u.characterId };
    if (items.length > 0) out.items = items;
    if (isThreeStarUnit(u as { gamesWithUnit?: unknown; star3Games?: unknown })) out.star3 = true;
    return out;
  });
  // Aus denselben Familienwerten wie `avg` und `games` unten.
  const tier = familyTierLetter(family);
  const reroll = rerollPlan(
    [...new Set([...named, ...(family.itemCarriers ?? [])])],
    (family.variants?.length ? family.variants : [main]) as Parameters<typeof rerollPlan>[1],
    cid => assets?.champions[cid]?.cost,
  );
  const members = [family.familyKey];
  for (const v of family.variants || []) {
    // Alle Zeilen der Variante: _clusterKeys kennt auch zusammengelegte Bretter.
    for (const s of [v.slug, v.clusterKey, ...((v._clusterKeys as string[] | undefined) ?? (v._mergedFrom as string[] | undefined) ?? [])]) {
      const k = typeof s === 'string' ? memberKeyOf(s) : null;
      if (k && !members.includes(k)) members.push(k);
    }
  }
  return {
    key: family.familyKey,
    members,
    slug: main.slug || main.clusterKey,
    // Key-Carry in Klammern wie in der Liste, wenn eine andere Familie gleich heisst.
    name: named.length > 0
      ? `${traitName} · ${named.map(nameOf).join(' & ')}${family.nameSuffix ? ` (${nameOf(family.nameSuffix)})` : ''}`
      : traitName,
    trait: family.trait,
    carries: named,
    itemCarriers: family.itemCarriers ?? [],
    tier,
    avg: round(family.weightedAvgPlacement, 2),
    top4: round(family.weightedTop4Rate, 3),
    win: round(family.weightedTop1Rate, 3),
    pick: round(family.familyPickRate, 4),
    games: family.totalGames,
    traitLevel: parts?.level ?? family.level,
    avgLevel: round(main.avgLevel ?? null, 2),
    units,
    ...(reroll ? { reroll } : {}),
  };
}

// ---------------------------------------------------------------------------
// Namen + Bilder + Rezepte, einmal je Set in der App zwischengespeichert.

// Nur, was im laufenden Set wirklich vorkommt: Champions mit Kosten 1-5 und
// mindestens einem Trait (das Bundle fuehrt auch Monster wie „Murk Wolf"),
// alle Items aus active.items ausser Augmenten. Augmente stehen im Bundle mit
// unter items, erkennbar am Icon-Ordner hud/zaps/ (2026-10-02: 343 von 537;
// von 322 auf Units gespielten Items ueber 15 Regionen liegt keins dort).
// Artefakte, strahlende Items und Embleme muessen mit, sonst zeigt die App
// in Partien Buchstaben statt Icons.
// Nicht am Namen: DA_18_EmblemFloraFatalisAugment ist ein getragenes Emblem.
function isAugmentEntry(icon: string | null | undefined): boolean {
  return /\/hud\/zaps\//i.test(icon ?? '');
}

// `plants` (ab App 0.8.4, ?plants=1): Elderwood-Pflanzen mit Namen in allen 6
// Sprachen und Bild — sie sind keine Champions (Kosten 0, keine Synergie) und
// stehen deshalb nicht unter `champions`. Leeres Objekt, wenn das Set keine hat,
// damit die App den Stand nicht fuer veraltet haelt.
export function toCompanionLookups(assets: TftAssetsBundle, opts: { plants?: boolean } = {}): CompanionLookups {
  const champions: CompanionLookups['champions'] = {};
  for (const [id, c] of Object.entries(assets.champions)) {
    // Kosten 7: Unlock-Units in Set 19. Die App zeigt sie ohne Kostenfarbe (COST_CLASS).
    if (!c || !((c.cost >= 1 && c.cost <= 5) || c.cost === 7) || !c.traits?.length) continue;
    champions[id] = {
      name: c.name,
      cost: c.cost,
      icon: absoluteUrl(tftChampionTileUrl(assets, c)),
      traits: c.traits,
    };
  }
  const items: CompanionLookups['items'] = {};
  for (const id of assets.active?.items ?? []) {
    const it = assets.items[id];
    if (!it || isAugmentEntry(it.icon)) continue;
    const isComp = !!it.tags?.includes('component');
    const recipe = it.composition?.length === 2 ? [it.composition[0], it.composition[1]] as [string, string] : undefined;
    items[id] = {
      name: it.name,
      icon: absoluteUrl(tftIconUrl(assets, it.icon)),
      ...(recipe ? { recipe } : {}),
      ...(isComp ? { component: true as const } : {}),
    };
  }
  const traits: CompanionLookups['traits'] = {};
  for (const [id, t] of Object.entries(assets.traits)) {
    if (!t) continue;
    traits[id] = { name: tftTraitDisplayName(assets, id), icon: absoluteUrl(tftIconUrl(assets, t.icon)) };
  }
  let plants: CompanionLookups['plants'];
  if (opts.plants) {
    plants = {};
    const rules = plantRules(assets);
    for (const id of rules ? plantIds(rules) : []) {
      const c = assets.champions[id];
      const names = plantNames(id);
      if (!c || !names) continue;
      plants[id] = { names: { ...names }, icon: absoluteUrl(tftChampionTileUrl(assets, c)) };
    }
  }
  return {
    v: COMPANION_API_VERSION, set: assets.set, champions, items, traits, shopOdds: SHOP_ODDS, bagSize: BAG_SIZE,
    ...(plants ? { plants } : {}),
  };
}

// ---------------------------------------------------------------------------
// Eigener Verlauf: nur die eigene Zeile je Spiel, ohne Mitspieler. Augments
// werden bewusst nicht durchgereicht (Overwolf-Regel, siehe README der App).

interface RawParticipant {
  puuid?: string;
  riotIdName?: string | null;
  placement?: number;
  level?: number;
  traits?: Array<{ name?: string; numUnits?: number; style?: number; tierCurrent?: number }>;
  units?: Array<{ characterId?: string; tier?: number; itemNames?: string[]; items?: string[] }>;
}
interface RawMatch {
  matchId?: string;
  gameDatetime?: number;
  queueId?: number;
  participants?: RawParticipant[];
}

const traitsOf = (p: RawParticipant) => (p.traits || [])
  .filter(t => t?.name && (t.style ?? 0) > 0)
  .sort((a, b) => (b.style ?? 0) - (a.style ?? 0) || (b.numUnits ?? 0) - (a.numUnits ?? 0))
  .map(t => ({ id: t.name as string, units: t.numUnits ?? 0, style: t.style ?? 0 }));
const unitsOf = (p: RawParticipant) => (p.units || [])
  .filter(u => u?.characterId)
  .map(u => ({ id: u.characterId as string, star: u.tier ?? 1, items: u.itemNames ?? u.items ?? [] }));

/**
 * Eigene Zeile je Spiel. Mit `lobby` zusaetzlich alle Spieler der Partie
 * (Riot-ID, Platz, Traits, Units) — Augments bleiben in beiden Faellen weg.
 */
export function toCompanionMatch(m: RawMatch, puuid: string, opts: { lobby?: boolean } = {}): CompanionMatch | null {
  const me = m.participants?.find(p => p.puuid === puuid);
  if (!m.matchId || !me || typeof me.placement !== 'number') return null;
  const out: CompanionMatch = {
    id: m.matchId,
    at: Number(m.gameDatetime) || 0,
    queue: typeof m.queueId === 'number' ? m.queueId : null,
    placement: me.placement,
    level: typeof me.level === 'number' ? me.level : null,
    traits: traitsOf(me),
    units: unitsOf(me),
  };
  if (opts.lobby) {
    out.lobby = (m.participants || [])
      .filter(p => p?.puuid && typeof p.placement === 'number')
      .sort((a, b) => (a.placement as number) - (b.placement as number))
      .map((p): CompanionLobbyPlayer => ({
        name: typeof p.riotIdName === 'string' && p.riotIdName ? p.riotIdName : null,
        puuid: p.puuid as string,
        placement: p.placement as number,
        level: typeof p.level === 'number' ? p.level : null,
        traits: traitsOf(p),
        units: unitsOf(p),
      }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Mitspieler der laufenden Partie (/api/companion/v1/lobby, ab 0.8).

export interface LobbyAccount {
  puuid: string; tagLine: string; region: string | null;
  tier: string | null; division: string | null; lp: number | null;
}

/**
 * Konto zu Name#Tag aus den Treffern der exakten Namenssuche. Riot-IDs sind
 * weltweit eindeutig; mehrere Treffer mit gleichem Tag sind alte Eintraege.
 * Vorrang hat die Region der Partie, sonst die Reihenfolge der Suche.
 */
export function pickLobbyAccount<T extends LobbyAccount>(hits: T[], tag: string, region: string | null): T | null {
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  const same = hits.filter(h => norm(h.tagLine) === norm(tag));
  const r = region ? region.toLowerCase() : null;
  return same.find(h => r != null && h.region === r) ?? same[0] ?? null;
}

/** Eintrag je Mitspieler: Rang, Platzierungen (neueste zuerst) und die haeufigsten Carries. */
export function toLobbyEntry(
  name: string,
  a: LobbyAccount | null,
  games: Array<{ placement: number; carry: string | null }>,
  maxCarries = 3,
): CompanionLobbyEntry {
  const counts = new Map<string, number>();
  for (const g of games) if (g.carry) counts.set(g.carry, (counts.get(g.carry) ?? 0) + 1);
  // Gleichstand: zuerst gespielt = zuletzt gespielt (games ist neueste zuerst).
  const carries = [...counts.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, maxCarries)
    .map(([unit, n]) => ({ unit, games: n }));
  return {
    name,
    found: a != null,
    tier: a?.tier ?? null,
    division: a?.division ?? null,
    lp: a?.lp ?? null,
    recent: games.map(g => g.placement),
    carries,
  };
}

// ---------------------------------------------------------------------------
// Ab App 0.10 (units?list=2): Units-Liste wie /tft/units.

const prettyUnitId = (id: string) => id.replace(/^(?:TFTd*|Setd+|DA)_(?:d+_)?/, '');

function companionUnitItem(it: UnitItem, base?: number | null): CompanionUnitItem {
  const out: CompanionUnitItem = { id: it.item, games: Number(it.games) || 0 };
  if (unitItemShowsValue(it)) {
    out.avg = round(it.avgPlacement, 2);
    out.top4 = round(it.top4Rate, 3);
  }
  if (base !== undefined) {
    const tone = unitItemTone(base, it);
    if (tone) out.tone = tone === 'better' ? 'b' : 'w';
  }
  return out;
}

/**
 * Zeilen der Units-Seite: je Bild nur die meistgespielte Form (unitShownIds),
 * mit Buchstaben zuerst (unitsTieredFirst), Items mit Farbe, Artefakte und
 * Embleme gefiltert (unitExtraOk), Zwillings-Synergie (twinLabels, englisch).
 * `rows` in der Reihenfolge der Seiten-Route, Set-Start-Zeilen schon dabei.
 */
export function companionUnitList(rows: readonly UnitRow[], assets: TftAssetsBundle | null): CompanionUnitListRow[] {
  const shown = unitShownIds(rows, assets);
  const shownRows = rows.filter(u => shown.has(u.characterId));
  const nameOf = (u: UnitRow) => assets?.champions[u.characterId]?.name || prettyUnitId(u.characterId);
  // Englische Namen, Synergie als Rohname: die App setzt beides in ihre Sprache.
  const labels = twinLabels(shownRows, {
    idOf: u => u.characterId,
    nameOf,
    traitsOf: u => assets?.champions[u.characterId]?.traits ?? [],
    traitLabel: tr => tr,
  });
  return unitsTieredFirst(shownRows).map(u => {
    const items = u.topItems || [];
    const base = unitItemBase(items);
    const row: CompanionUnitListRow = {
      id: u.characterId,
      ...companionStats(u),
      // 3 Stellen = die Anzeige der Seite ((pickRate*100).toFixed(1)); 4 Stellen + App-Rundung
      // wichen bei 5/94 Units um 0,1 ab (Garen 19,4 statt 19,5).
      pick: round(u.pickRate, 3),
      tier: tierLetterOf({ avgPlacement: u.avgPlacement, games: u.games }, 'units'),
      items: items.map(it => companionUnitItem(it, base)),
    };
    const artifacts = (u.artifacts || []).filter(it => unitExtraOk(it, u.games));
    const emblems = (u.emblems || []).filter(it => unitExtraOk(it, u.games));
    if (artifacts.length) row.artifacts = artifacts.map(it => companionUnitItem(it));
    if (emblems.length) row.emblems = emblems.map(it => companionUnitItem(it));
    const name = nameOf(u);
    const label = labels.get(u.characterId);
    if (label && label !== name && label.startsWith(`${name} (`)) row.twin = label.slice(name.length + 2, -1);
    return row;
  });
}

// ---------------------------------------------------------------------------
// Ab App 0.10 (items?list=2): Items-Liste wie /tft/items.

/**
 * Zeilen der Items-Seite: nur gelistete Items (isListedItem), mit Art
 * (itemKindOf) und Buchstaben (itemTierLetter, eigene Item-Grenzen) — die App
 * ordnet sie mit groupItemTierRows wie die Seite. Traeger unveraendert (bis 10,
 * [Unit, Ø, Delta], schon auf 2 Stellen), dazu die Auswahl „Haeufigste Traeger".
 */
export function companionItemList(rows: readonly ItemRow[], assets: TftAssetsBundle | null): CompanionItemListRow[] {
  const listed = rows.filter(it => isListedItem(it.apiName, assets));
  const ranks = itemSortRanks(listed.map(r => ({ id: r.apiName, games: r.games, avg: r.avgPlacement, top4: r.top4Rate, win: r.top1Rate, pick: r.pickRate })));
  return listed.map(it => {
    const row: CompanionItemListRow = {
      id: it.apiName,
      ...companionStats(it),
      pick: round(it.pickRate, 4),
      kind: itemKindOf(it.apiName, assets),
      tier: itemTierLetter(it, assets),
      holders: holdersOf(it),
      ord: ranks.get(it.apiName)!,
    };
    if (it.holdersCommon?.length) row.holdersCommon = it.holdersCommon;
    return row;
  });
}

// ---------------------------------------------------------------------------
// Ab App 0.10: Unlock-Units (units?list=2 → unlocks) und Nachschlagewerte je
// Sprache (lookups?v=2&lang=).

/**
 * Unlock-Units wie /tft/unlocks: Werte ueber alle Formen aus den UNGERUNDETEN
 * Zeilen (unlockRowsOf), Reihenfolge der Seite (sortUnlockRows, englische Namen
 * als letzter Gleichstand). Bedingungen und Stufe kommen je Sprache aus lookups.
 */
export function companionUnlockList(rows: readonly UnitRow[], assets: TftAssetsBundle | null): CompanionUnlockRow[] {
  const unlockRows = unlockRowsOf(assets, rows as UnitRow[]);
  const labels = unlockLabels(unlockRows, r => r.ch.name || r.id, tr => tr);
  return sortUnlockRows(unlockRows, r => labels.get(r.id) ?? r.id, 'en').map(r => {
    const row: CompanionUnlockRow = {
      id: r.id,
      cost: r.ch.cost,
      games: r.games,
      avg: round(r.avgPlacement, 2),
      top4: round(r.top4Rate, 3),
      pick: round(r.pickRate, 3), // wie die Unlocks-Seite: eine Nachkommastelle in Prozent
    };
    const label = labels.get(r.id);
    const name = r.ch.name || r.id;
    if (label && label !== name && label.startsWith(`${name} (`) && label.endsWith(')')) row.twin = label.slice(name.length + 2, -1);
    return row;
  });
}

export interface CompanionLookupsV2Opts {
  plants?: boolean;
  lang: Lang;
  texts: ItemTexts | null;
  features: CompanionFeatures;
}

/**
 * lookups?v=2&lang=: wie bisher, dazu je Unit das Schloss (showUnlockLock), je
 * Item die Art (itemKindOf) und der Text des Item-Fensters in der Sprache (wie
 * ItemDetailPanel: Item-Texte, sonst die Beschreibung aus dem Bundle; Werte mit
 * fertiger Bezeichnung), die Bedingungen der Unlock-Units und die Reiter-Schalter.
 */
export function toCompanionLookupsV2(assets: TftAssetsBundle, o: CompanionLookupsV2Opts): CompanionLookups {
  const base = toCompanionLookups(assets, { plants: o.plants });
  // Anzeigenamen in der Sprache wie die Seite (tftLabel); `name` bleibt Englisch fuer die Logik.
  const labelOf = (name: string, label: string | undefined) => (label && label !== name ? label : undefined);
  for (const id of Object.keys(base.champions)) {
    if (showUnlockLock(assets, id)) base.champions[id].lock = true;
    const label = labelOf(base.champions[id].name, tftLabel(assets.champions[id], o.lang));
    if (label) base.champions[id].label = label;
  }
  for (const id of Object.keys(base.traits)) {
    const label = labelOf(base.traits[id].name, tftTraitDisplayName(assets, id, o.lang));
    if (label) base.traits[id].label = label;
  }
  const itemTexts: NonNullable<CompanionLookups['itemTexts']> = {};
  for (const id of Object.keys(base.items)) {
    base.items[id].kind = itemKindOf(id, assets);
    const label = labelOf(base.items[id].name, tftLabel(assets.items[id], o.lang));
    if (label) base.items[id].label = label;
    const text = itemTextFor(o.texts, id, o.lang);
    const meta = assets.items[id];
    const desc = text?.desc || (meta?.desc ? formatTftDesc(meta.desc) : '');
    const stats = (text?.stats ?? []).map(s => ({ value: s.value, label: tftStatLabel(s.key, o.lang) }));
    if (desc || stats.length) itemTexts[id] = { desc, stats };
  }
  const unlocks: NonNullable<CompanionLookups['unlocks']> = {};
  for (const [id, ch] of Object.entries(assets.champions)) {
    if (ch?.unlock !== true || ch.aliasOf || !ch.unlockInfo) continue;
    unlocks[id] = { level: ch.unlockInfo.level ?? null, keys: ch.unlockInfo.keys ?? [], texts: tftUnlockTexts(ch, o.lang) };
  }
  return { ...base, lang: o.lang, features: o.features, itemTexts, unlocks };
}

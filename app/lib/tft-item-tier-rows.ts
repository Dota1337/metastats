// Reihen der Items-Seite (User 01.11.2026, Aufbau wie die Tier-Ansicht der Comps,
// app/tft/comps/atlas/AtlasClient.tsx): S+ bis C, darunter eine Reihe ohne
// Buchstaben, nur wenn belegt. Reine Funktionen, damit die Regeln ohne Browser
// testbar sind. Grenzen stehen in tft-tier-letter.ts, nicht hier.
import { itemBucketOf } from './tft-item-bucket';
import { itemTakesTier, tierLetterOf, type TierLetter } from './tft-tier-letter';
import { groupItemTierRows, ITEM_KINDS, ITEM_SORTS, parseItemSort, type ItemKind, type ItemSortBy } from './tft-item-tier-core';

// Arten, Sortierungen und das Ordnen in Reihen stehen importfrei in
// tft-item-tier-core.ts (die Overwolf-App nutzt sie auch).
export { ITEM_KINDS, ITEM_SORTS, parseItemSort, type ItemKind, type ItemSortBy };
import { tftLabel, type TftAssetsBundle } from './tft-cdragon';
import type { Lang } from './lang-path';
import type { ItemHolder } from './tft-detail-payload';

export interface ItemRow {
  apiName: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  pickRate: number | null;
  topUsers: string[];
  /** Traeger fuer das Fenster, beste nach Delta zuerst. Fehlt in Staenden von vor
   *  Migration 0112. */
  holders?: ItemHolder[];
  /** Traeger fuer den Knopf „Häufigste Träger": die 10 meistgespielten nach Kopien
   *  (Migration 0114). Nur bei Items mit Delta, sonst zeigt holders sie schon. */
  holdersCommon?: ItemHolder[];
  /** Nur noch in Staenden von Migration 0111: Ø-Platz, gleiche Reihenfolge wie topUsers. */
  topUserAvgs?: (number | null)[];
}

/** Traeger einer Zeile, bei alten Staenden aus den Feldern davor. */
export function holdersOf(it: Pick<ItemRow, 'holders' | 'topUsers' | 'topUserAvgs'>): ItemHolder[] {
  return it.holders ?? it.topUsers.map((id, i): ItemHolder => [id, it.topUserAvgs?.[i] ?? null, null]);
}

export type HolderSort = 'delta' | 'common';

/** Was das Fenster zeigt (User 02.11.2026): Umschalter „Delta | Häufigste Träger" nur, wenn
 *  die Zeile die eigene Auswahl holdersCommon hat. Staende von vor 0114 haben sie nicht, dann
 *  wie vorher ohne Knopf (kein Nachbau: dort fehlt fuer viele haeufige Units das Ø).
 *  `best` = Ueberschrift „Beste Träger", sonst „Häufigste Träger". */
export function holderView(
  it: Pick<ItemRow, 'holders' | 'holdersCommon' | 'topUsers' | 'topUserAvgs'>,
  by: HolderSort,
): { holders: ItemHolder[]; toggle: boolean; best: boolean } {
  const toggle = (it.holdersCommon?.length ?? 0) > 0;
  if (toggle && by === 'common') return { holders: it.holdersCommon as ItemHolder[], toggle, best: false };
  const holders = holdersOf(it);
  return { holders, toggle, best: holders.some(h => h[2] != null) };
}

/** Delta eines Traegers als Text und Farbe, gleich im Fenster der Items-Seite und in
 *  der Traeger-Tabelle der Item-Detailseite: negativ = besser = gruen, echtes Minus. */
export function holderDeltaText(delta: number): string {
  return delta < 0 ? `−${Math.abs(delta).toFixed(2)}` : delta > 0 ? `+${delta.toFixed(2)}` : '0.00';
}
export function holderDeltaColor(delta: number): string {
  return delta < 0 ? '#3ecf8e' : delta > 0 ? 'var(--pos-loss-text)' : 'var(--fg-secondary)';
}

export function itemKindOf(apiName: string, assets: TftAssetsBundle | null): ItemKind {
  if (/Potion/i.test(apiName)) return 'potion';
  const bucket = itemBucketOf(apiName, assets);
  return bucket === 'other' ? 'standard' : bucket;
}

// Mehrere Arten zugleich (User 01.11.2026). Leer heisst „Alle", alle fuenf auch:
// feste Reihenfolge und eine einzige Schreibweise, damit die Adresse nicht von der
// Klickfolge abhaengt.
function normalizeKinds(isOn: (k: ItemKind) => boolean): ItemKind[] {
  const kinds = ITEM_KINDS.filter(isOn);
  return kinds.length === ITEM_KINDS.length ? [] : kinds;
}

export function parseItemTypes(v: string | null | undefined): ItemKind[] {
  const wanted = (v ?? '').split(',');
  return normalizeKinds(k => wanted.includes(k));
}

export function toggleItemKind(selected: readonly ItemKind[], kind: ItemKind): ItemKind[] {
  return normalizeKinds(k => (k === kind ? !selected.includes(k) : selected.includes(k)));
}

/** Augment-Embleme tragen Namen und Bild des echten Emblems, ihre Werte waeren
 *  eine Augment-Statistik (feedback_no_augment_stats). Gleiche Regel wie
 *  isCompEmblem in tft-comp-outcome.ts. Komponenten sowie Tactician's Crown, Shield
 *  und Cape stehen nicht auf der Seite (User 01.11.2026), ihre Detailseiten bleiben
 *  erreichbar. Die TFT_Item_-Namen sind dieselben Items unter alter Kennung. */
const HIDDEN_ITEMS = new Set([
  'DA_TacticiansCrown', 'DA_TacticiansShield', 'DA_TacticiansCape',
  'TFT_Item_ForceOfNature', 'TFT_Item_TacticiansScepter', 'TFT_Item_TacticiansRing',
]);

export function isListedItem(apiName: string, assets?: TftAssetsBundle | null): boolean {
  if (/Emblem.*Augment/i.test(apiName) || /_Component_/i.test(apiName) || HIDDEN_ITEMS.has(apiName)) return false;
  return !assets?.items[apiName]?.tags?.includes('component');
}

/** Item-Art und Suche, wie vorher in der Tabelle. */
export function filterItems(
  items: readonly ItemRow[],
  { type, search, assets, lang }: { type: readonly ItemKind[]; search: string; assets: TftAssetsBundle | null; lang: Lang },
): ItemRow[] {
  const q = search.trim().toLowerCase();
  return items.filter(it => {
    if (!isListedItem(it.apiName, assets)) return false;
    if (type.length > 0 && !type.includes(itemKindOf(it.apiName, assets))) return false;
    if (!q) return true;
    const meta = assets?.items[it.apiName];
    return (meta?.name || '').toLowerCase().includes(q)
      || (tftLabel(meta, lang) || '').toLowerCase().includes(q)
      || it.apiName.toLowerCase().includes(q);
  });
}

export function itemTierLetter(it: ItemRow, assets: TftAssetsBundle | null): TierLetter | null {
  if (!itemTakesTier(it.apiName, assets?.items[it.apiName]?.tags)) return null;
  return tierLetterOf({ avgPlacement: it.avgPlacement, games: it.games }, 'items');
}

export interface ItemTierRow {
  tier: TierLetter | null;
  items: ItemRow[];
}

/** Reihen S+ … C plus „—" (groupItemTierRows, gleiche Regel wie die App). */
export function groupItemsByTier(
  items: readonly ItemRow[],
  { assets, sort, deltaOf }: { assets: TftAssetsBundle | null; sort: ItemSortBy; deltaOf?: (apiName: string) => number | null },
): ItemTierRow[] {
  return groupItemTierRows(items, {
    stats: r => ({ id: r.apiName, games: r.games, avg: r.avgPlacement, top4: r.top4Rate, win: r.top1Rate, pick: r.pickRate }),
    tierOf: it => itemTierLetter(it, assets),
    kindOf: it => itemKindOf(it.apiName, assets),
    sort,
    deltaOf,
  });
}

/** Platzverteilung aus den vorhandenen Werten. null, wenn ein Wert fehlt: dann
 *  keine Balken statt eines vorgetaeuschten 0 %. */
export function placementBlocks(it: Pick<ItemRow, 'top4Rate' | 'top1Rate'>): { first: number; second: number; third: number } | null {
  if (it.top1Rate == null || it.top4Rate == null) return null;
  return { first: it.top1Rate, second: Math.max(0, it.top4Rate - it.top1Rate), third: Math.max(0, 1 - it.top4Rate) };
}

/** Weitere Adress-Parameter der Seite, nur bei Abweichung vom Standard. */
export function itemExtraQuery({ item, sort, type }: { item: string | null; sort: ItemSortBy; type: readonly ItemKind[] }): string {
  return `${item ? `&item=${encodeURIComponent(item)}` : ''}${sort !== 'avg' ? `&sort=${sort}` : ''}${type.length > 0 ? `&type=${type.join(',')}` : ''}`;
}

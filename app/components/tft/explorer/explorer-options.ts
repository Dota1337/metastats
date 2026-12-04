import {
  showUnlockLock, traitTierSuffix,
  tftChampionTileUrl, tftIconUrl, tftLabel, tftPlayableChampions, tftTraitDisplayName, tftTraitIdPrefix,
  type TftAssetsBundle,
} from '../../../lib/tft-cdragon';
import { itemBucketOf, type ItemBucket } from '../../../lib/tft-item-bucket';
import type { Lang } from '../../../lib/lang-path';

// Auswahllisten und Anzeigenamen des Data Explorers, aus dem Asset-Bundle
// abgeleitet (dieselben Regeln wie die Unit-/Item-/Trait-Seiten).
//
// `name` ist immer Englisch und nur fuer Logik da (Emblem-Regel, Dubletten,
// Lux-Formen, Item-Kuerzel). Angezeigt und sortiert wird `label`.

export interface UnitOption { id: string; name: string; label: string; cost: number; img: string | null; traits: string[]; /** Unlock-Unit (Schloss auf Ergebnis-Kacheln). */ unlock?: boolean }
export interface ItemOption { id: string; name: string; label: string; bucket: ItemBucket; img: string | null }
// tags: Zusatz je Stufe, wenn die Zahl allein nicht eindeutig ist („ · A“, „ · Prismatisch“);
// pick: Stufe aus einer Unit-Zahl waehlbar (keine Quest-Stufe, erste Seite) — tft-cdragon.ts.
export interface TraitOption { id: string; name: string; label: string; img: string | null; mins: number[]; tags: string[]; pick: boolean[] }
type TierWordKey = 'tft.trait.side' | 'tft.trait.tier.prismatic';

export interface ExplorerOptions {
  lang: Lang;
  units: UnitOption[];
  items: ItemOption[];
  traits: TraitOption[];
  unitById: Map<string, UnitOption>;
  itemById: Map<string, ItemOption>;
  traitById: Map<string, TraitOption>;
}

// Platzhalter-Namen aus dem Bundle (nicht lokalisierte Rohschluessel).
const JUNK_NAME = /^@|^tft_item_name_|@[A-Za-z]+@/i;
const BUCKET_ORDER: ItemBucket[] = ['standard', 'emblem', 'artifact', 'radiant', 'other'];

export function buildExplorerOptions(assets: TftAssetsBundle | null, lang: Lang = 'en', tr?: (key: TierWordKey) => string): ExplorerOptions {
  // Sprache ausdruecklich: ohne sie sortieren Server und Browser verschieden.
  const units: UnitOption[] = tftPlayableChampions(assets).map(({ id, champion }) => ({
    id, name: champion.name, label: tftLabel(champion, lang), cost: champion.cost, img: tftChampionTileUrl(assets, champion), traits: champion.traits ?? [],
    unlock: showUnlockLock(assets, id),
  })).sort((a, b) => a.cost - b.cost || a.label.localeCompare(b.label, lang));

  const items: ItemOption[] = [];
  if (assets) {
    const active = new Set(assets.active?.items || []);
    for (const [id, meta] of Object.entries(assets.items)) {
      if (!active.has(id) || !meta?.name || JUNK_NAME.test(meta.name) || notWearable(meta)) continue;
      const bucket = itemBucketOf(id, assets);
      // Komponenten (keine Rezeptur) sind kein fertiges Item.
      if (bucket === 'other' && !(meta.composition?.length)) continue;
      items.push({ id, name: meta.name, label: tftLabel(meta, lang), bucket, img: tftIconUrl(assets, meta.icon) });
    }
    // Erst nach dem englischen Namen, dann erst Dubletten raus: sonst bliebe je
    // Sprache eine andere Kennung stehen und Teilen-Links liefen auseinander.
    const byBucket = (a: ItemOption, b: ItemOption) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket);
    items.sort((a, b) => byBucket(a, b) || a.name.localeCompare(b.name, 'en'));
    dedupeItems(items, Number(assets.set) || 0);
    items.sort((a, b) => byBucket(a, b) || a.label.localeCompare(b.label, lang));
  }

  const traits: TraitOption[] = [];
  if (assets) {
    const prefix = tftTraitIdPrefix(assets);
    for (const [id, meta] of Object.entries(assets.traits)) {
      if (!meta?.name || (prefix && !id.startsWith(prefix))) continue;
      const lv = (meta.tiers || []).map((x, i) => ({ x, i })).filter(({ x }) => Number.isFinite(Number(x.minUnits)));
      traits.push({
        id, name: tftTraitDisplayName(assets, id), label: tftTraitDisplayName(assets, id, lang), img: tftIconUrl(assets, meta.icon),
        mins: lv.map(({ x }) => Number(x.minUnits)),
        tags: lv.map(({ i }) => (tr ? traitTierSuffix(tr, assets, id, i + 1, true) : '')),
        pick: lv.map(({ x }) => !x.quest && (x.section ?? 1) === 1),
      });
    }
    traits.sort((a, b) => a.label.localeCompare(b.label, lang));
  }

  return {
    lang, units, items, traits,
    unitById: new Map(units.map(u => [u.id, u])),
    itemById: new Map(items.map(i => [i.id, i])),
    traitById: new Map(traits.map(t => [t.id, t])),
  };
}

// Kein Item, das eine Unit im Set traegt (Plan 24.10.2026): Verbrauchsgegenstaende
// (Lucky Item Chest stand sonst unter Radiant, der Dienst zaehlt sie dort nicht)
// und Support-Items alter Sets (Zz'Rot Portal, auf keinem Set-18-Brett).
// Beides aus dem Bundle, nicht aus Kennungs-Mustern.
const notWearable = (meta: { tags?: string[]; desc?: string }) =>
  (meta.tags ?? []).includes('Consumable') || /\[Support item\]/i.test(meta.desc ?? '');

/**
 * Kann die Unit das Item zusaetzlich tragen? Nur sichere Spielregeln: ein
 * Emblem nicht zweimal und nicht das Emblem eines eigenen Traits (gemessen
 * 24.10.2026: beides 0 Bretter). Emblem und Trait ueber den Namen verbunden,
 * die Kennungen passen bei 3 von 20 nicht.
 */
export function itemFitsUnit(o: ExplorerOptions, unitId: string, itemId: string, carried: readonly string[]): boolean {
  const it = o.itemById.get(itemId);
  if (it?.bucket !== 'emblem') return true;
  if (carried.includes(itemId)) return false;
  // Ohne Gross/Klein und Leerzeichen: „IllBeats Emblem“ gehoert zu „Illbeats“ (Set 19).
  const key = (s: string) => s.toLowerCase().replace(/\s+/g, '');
  const trait = key(it.name.replace(/ Emblem$/, ''));
  return !(o.unitById.get(unitId)?.traits ?? []).some(t => key(t) === trait);
}

// Doppelte Namen in der Auswahl (gemessen 19.10.2026: 38 von 169): Strahlende
// Items alter Sets (TFT5_*Radiant) neben denen des Sets, Embleme aus Augmenten
// und Phantom-Gegenstaende. Augment-/Phantom-Embleme fallen ganz weg (Augment-
// Statistik, gleiche Regel wie isCompEmblem); sonst bleibt je Name und Art die
// Kennung des laufenden Sets. Aeltere Links mit der anderen Kennung zeigen
// weiter Namen und Bild (itemName/itemImg greifen aufs Bundle zurueck).
const SKIP_ITEM = /Augment|Phantom/i;
const setOfId = (id: string) => { const m = /^TFT(\d+)_/.exec(id); return m ? Number(m[1]) : null; };
function dedupeItems(items: ItemOption[], set: number): void {
  const keep = new Map<string, ItemOption>();
  const older = (x: ItemOption) => { const n = setOfId(x.id); return n != null && n < set; };
  for (const it of items) {
    if (SKIP_ITEM.test(it.id)) continue;
    const k = `${it.bucket}|${it.name.toLowerCase()}`;
    const prev = keep.get(k);
    if (!prev || (older(prev) && !older(it))) keep.set(k, it);
  }
  const ids = new Set([...keep.values()].map(x => x.id));
  for (let i = items.length - 1; i >= 0; i--) if (!ids.has(items[i].id)) items.splice(i, 1);
}

// Namen auch fuer Kennungen, die nicht in den Auswahllisten stehen
// (z. B. Items aus einem aelteren Patch).
export function unitName(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string {
  return o.unitById.get(id)?.label || tftLabel(assets?.champions[id], o.lang) || id;
}
export function itemName(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string {
  return o.itemById.get(id)?.label || tftLabel(assets?.items[id], o.lang) || id;
}
export function traitName(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string {
  return o.traitById.get(id)?.label || (assets ? tftTraitDisplayName(assets, id, o.lang) : id);
}
export function unitImg(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string | null {
  return o.unitById.get(id)?.img ?? (assets ? tftChampionTileUrl(assets, assets.champions[id]) : null);
}
export function itemImg(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string | null {
  return o.itemById.get(id)?.img ?? (assets ? tftIconUrl(assets, assets.items[id]?.icon) : null);
}
export function traitImg(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string): string | null {
  return o.traitById.get(id)?.img ?? (assets ? tftIconUrl(assets, assets.traits[id]?.icon) : null);
}
// Stufe (1-basiert) → benoetigte Units, z. B. Stufe 2 von [2,4,6] → 4.
export function traitMin(o: ExplorerOptions, assets: TftAssetsBundle | null, id: string, lvl: number): number | null {
  const mins = o.traitById.get(id)?.mins
    ?? (assets?.traits[id]?.tiers || []).map(x => Number(x.minUnits));
  const v = mins[lvl - 1];
  return Number.isFinite(v) ? v : null;
}

// Zahlen fuer Anzeige und CSV.
export const fmtAvg = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));
export const fmtPct = (v: number | null | undefined) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
export const fmtDelta = (v: number | null | undefined) =>
  v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(2)}`;

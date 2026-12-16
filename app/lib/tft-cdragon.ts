// Frontend loader for the CommunityDragon-sourced TFT asset bundle.
// Replaces the old loaders that pulled tft-champion.json / tft-item.json
// from Data Dragon — DD's TFT data is set-13-era and uses internal item
// IDs that don't match Match-V1's apiName scheme. The bundle is built
// by scripts/fetch-tft-assets.mjs and lives at public/tft-assets.json.
//
// Lookup keys come straight from Match-V1:
//   item apiName  e.g. "TFT_Item_BlueBuff", "TFT17_Item_StargazerEmblem"
//   champion id   e.g. "TFT17_Aatrox", "TFT17_Vex"
//   trait apiName e.g. "TFT17_APTrait"
//   augment apiName e.g. "TFT17_Augment_Stuff"

import { renderTraitDesc } from './tft-trait-desc';
import { CDRAGON_GAME_BASE } from './cdragon-base';
import { formatTftDesc } from './tft-desc-format';
import type { Lang } from './lang-path';

export { formatTftDesc };

// Name je Sprache (scripts/lib/tft-localized-names.mjs). Fehlt, wo er dem
// englischen gleicht oder nicht ausgeliefert wird: `tftLabel` faellt auf `name`.
export type LocalizedNames = Partial<Record<Lang, string>>;

/**
 * Anzeigename eines Items, einer Unit oder einer Synergie in der Sprache des
 * Besuchers. `name` bleibt Englisch und ist nur fuer Logik da (Emblem-Regel,
 * Synergien einer Unit, Adressen) — jede ANZEIGE geht hier durch. Verhaelt sich
 * bei fehlendem Eintrag wie `eintrag?.name`.
 */
export function tftLabel(entry: { name: string; names?: LocalizedNames }, lang: Lang): string;
export function tftLabel(entry: { name: string; names?: LocalizedNames } | null | undefined, lang: Lang): string | undefined;
export function tftLabel(entry: { name: string; names?: LocalizedNames } | null | undefined, lang: Lang): string | undefined {
  if (!entry) return undefined;
  if (lang === 'en' || process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES === '0') return entry.name;
  return entry.names?.[lang] || entry.name;
}

/** Synergie-Text in der Sprache des Besuchers, sonst der englische. */
export function tftTraitDescText(trait: { desc?: string; descs?: LocalizedNames } | null | undefined, lang: Lang): string | undefined {
  if (!trait) return undefined;
  if (lang === 'en' || process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES === '0') return trait.desc;
  return trait.descs?.[lang] || trait.desc;
}

const traitByNameCache = new WeakMap<object, Map<string, { name: string; names?: LocalizedNames }>>();

/**
 * Anzeigename einer Synergie, von der nur der englische Name bekannt ist
 * (`champion.traits` fuehrt Namen, keine Kennungen). Unbekannt: der Name selbst.
 */
export function tftTraitLabelByName(
  bundle: { traits?: Record<string, { name: string; names?: LocalizedNames }> } | null | undefined,
  name: string,
  lang: Lang,
): string {
  if (!bundle?.traits) return name;
  let byName = traitByNameCache.get(bundle);
  if (!byName) {
    byName = new Map();
    for (const t of Object.values(bundle.traits)) if (t?.name && !byName.has(t.name)) byName.set(t.name, t);
    traitByNameCache.set(bundle, byName);
  }
  return tftLabel(byName.get(name), lang) || name;
}

/**
 * Synergie fuer die ANZEIGE ueber renderTraitDesc: Name und Text in der Sprache
 * des Besuchers, Stufen und Werte unveraendert. Nie fuer Vergleiche benutzen,
 * dort zaehlt `name` auf Englisch.
 */
export function tftLocalTrait<T extends { name: string; names?: LocalizedNames; desc?: string; descs?: LocalizedNames }>(trait: T, lang: Lang): T {
  return { ...trait, name: tftLabel(trait, lang), desc: tftTraitDescText(trait, lang) };
}

export interface TftItem {
  name: string;
  names?: LocalizedNames;
  icon: string | null;
  desc?: string;
  composition?: string[];
  tags?: string[];
  /** Synergie-Kennungen eines Emblems (Set 19, fetch-tft-assets.mjs); sonst fehlt das Feld. */
  traits?: string[];
}
export interface TftChampion {
  name: string;
  names?: LocalizedNames;
  icon: string | null;
  tile?: string | null;   // Riot's square HUD tile (CD `tileIcon`); icon is the wide splash
  cost: number;
  traits: string[];
  ability?: { name: string; desc: string };
  // Kopie einer anderen Einheit fuer abweichende Riot-Kennungen
  // (scripts/fetch-tft-assets.mjs, CHAMPION_ALIASES).
  aliasOf?: string;
  // false = steht nie im Laden (Brett-Objekte, Beschwoerungen, Helden-Varianten).
  shop?: boolean;
  // Set 19: steht erst nach einer Aufgabe im eigenen Laden (tactics.tools).
  // tft-shop-pool.ts und verify-classifications pruefen `=== true`.
  unlock?: boolean;
  // Freischalt-Bedingung aus MetaTFT, nur an der Haupt-Kennung (fetch-tft-assets.mjs).
  unlockInfo?: TftUnlockInfo;
}
export interface TftUnlockInfo {
  // Mindeststufe (zweite Voraussetzung), nur aus MetaTFTs Feld; sonst null.
  level: number | null;
  // Eine Zeile je Bedingung; ohne Bindewort zeigen (Baron = alle, Rakan ungeklaert).
  texts: Partial<Record<Lang, string[]>>;
  // Synergien, die eine Bedingung nennt (Trait-Kennungen).
  keys: string[];
}

/**
 * Schloss-Symbol auf einer Unit-Kachel zeigen? (User 03.12.2026: „das selbe
 * Schlosszeichen, welches Riot ingame verwendet … auf dem Bild der Unit rechts
 * oben"). Eine Regel fuer das Schloss UND fuer das Verschieben anderer
 * Abzeichen (×2, 3★ %), damit beides zusammen an- und ausgeht. Kopien
 * (Sona-Formen) tragen `unlock` selbst. Immer das Bundle des Sets der Kachel.
 * Notschalter NEXT_PUBLIC_TFT_UNLOCK_LOCK=0.
 */
export function showUnlockLock(bundle: TftAssetsBundle | null | undefined, id: string | null | undefined): boolean {
  if (process.env.NEXT_PUBLIC_TFT_UNLOCK_LOCK === '0' || !bundle || !id) return false;
  return tftUnlockBaseId(bundle, id) != null;
}

// Helden-Augment-Variante / Verlaufs-Kennung → Grund-Unit (wie die Infokarte).
const OVERRIDE_BASE = /^(.+?)(?:_?HeroAugment_?Override|_UniqueTraitHistoryOverride)$/i;
const unlockBaseCache = new WeakMap<TftAssetsBundle, Map<string, string | null>>();

/**
 * Kennung der freischaltbaren Unit hinter einer Kachel, sonst null. Dieselbe
 * Aufloesung fuer Schloss (Kachel) und Freischalt-Block (Infokarte), damit beide
 * nie widersprechen (TFT-Review 03.12.2026):
 * - Unit mit `unlock` (Kopie → ihre Grund-Unit, die traegt unlockInfo),
 * - Kopie/Helden-Variante/Verlaufs-Kennung (DA_Sona19_UniqueTraitHistoryOverride),
 * - Form ohne Laden mit gleichem Namen und gleichen Kosten wie GENAU eine
 *   Unlock-Unit (Seraphine Rising Star/Superstar → Seraphine Indie; gemessen:
 *   sonst trifft die Regel in Set 19 nichts, Baron-Instrumente heissen anders).
 */
export function tftUnlockBaseId(bundle: TftAssetsBundle | null | undefined, id: string | null | undefined): string | null {
  if (!bundle || !id) return null;
  let cache = unlockBaseCache.get(bundle);
  if (!cache) { cache = new Map(); unlockBaseCache.set(bundle, cache); }
  if (cache.has(id)) return cache.get(id)!;
  const isUnlock = (k: string | null | undefined) => !!k && findChampion(bundle, k)?.unlock === true;
  const ch = findChampion(bundle, id);
  let out: string | null = null;
  if (ch?.unlock === true) {
    out = ch.aliasOf && isUnlock(ch.aliasOf) ? ch.aliasOf : id;
  } else {
    const viaAlias = ch?.aliasOf;
    const viaOverride = OVERRIDE_BASE.exec(id)?.[1];
    out = isUnlock(viaAlias) ? viaAlias! : isUnlock(viaOverride) ? viaOverride! : null;
    if (!out && ch && ch.shop === false && ch.cost > 0) {
      const hits = Object.entries(bundle.champions)
        .filter(([, c]) => c.unlock === true && !c.aliasOf && c.name === ch.name && c.cost === ch.cost);
      if (hits.length === 1) out = hits[0][0];
    }
  }
  cache.set(id, out);
  return out;
}

/** Riots Schloss-Symbol (CommunityDragon unlockableindicator_unlocked_v3.png, 64×64), eigene Kopie. */
export const TFT_UNLOCK_ICON = '/tft-extra/unlock.png';

/** Bedingungen in der Sprache der Seite, sonst Englisch. */
export function tftUnlockTexts(ch: TftChampion | null | undefined, lang: Lang): string[] {
  const t = ch?.unlockInfo?.texts;
  return t?.[lang] ?? t?.en ?? [];
}
export interface TftTraitTier {
  minUnits: number;
  maxUnits: number | null;
  style: number;                              // Bundle-Zaehlung 1/3/4/5/6 — Stufe nur ueber traitTierFromBundle (tft-trait-style.ts)
  variables: Record<string, number>;
  // Riots Doppel-Stufen (04.12.2026, scripts/lib/tft-trait-tiers.mjs): Abschnitt
  // (True Damage A-/B-Seite, nur bei >= 2 Abschnitten) und Quest-Stufe (nur ueber
  // ein Quest-Augment erreichbar). Fehlen beide, gilt das alte Verhalten.
  section?: number;
  quest?: boolean;
}
export interface TftTrait {
  name: string;
  names?: LocalizedNames;
  icon: string | null;
  desc?: string;
  descs?: LocalizedNames;
  innate?: string;
  tiers?: TftTraitTier[];
  /** Werte einer Synergie ohne Stufen (Eclipse). */
  variables?: Record<string, number>;
}
export interface TftAugment {
  name: string;
  icon: string | null;
  desc?: string;
  tier: number;
  // Traits, an die Riot das Augment bindet (CDragon associatedTraits), nur bei
  // Trait-Augments gesetzt. Fehlt in Bundles vor dem 15.10.2026.
  traits?: string[];
  // Per-locale name + desc from CDragon's localised TFT bundles.
  // Built by scripts/fetch-tft-assets.mjs from {de,en,ko,zh,es,fr}_<region>.json.
  i18n?: Partial<Record<'de' | 'en' | 'ko' | 'zh' | 'es' | 'fr', { name: string; desc: string }>>;
  // Alte Kennung, die eine DA_-Kennung kopiert (scripts/fetch-tft-assets.mjs,
  // markAugmentAliases). Bleibt fuer alte Links im Bundle, zaehlt nicht doppelt.
  aliasOf?: string;
  // Name und Texte aus Riot Data Dragon (scripts/lib/tft-riot-augments.mjs, ab 17.12.2026).
  riotText?: boolean;
  // Von Riot abgeschaltet (Notes „Disabled“), nicht in active.augments; bleibt fuer alte Links.
  disabled?: { patch: string; mid?: boolean; line: string };
}

/**
 * Name und Text eines Augments fuer die ANZEIGE, Text schon aufbereitet. `name` und
 * `desc` am Eintrag bleiben Englisch fuer die Logik (tft-comp-guides.ts).
 * Rueckfall auf Englisch; ohne Eintrag leer.
 */
export function tftAugmentLocalised(
  a: TftAugment | null | undefined,
  lang: 'de' | 'en' | 'ko' | 'zh' | 'es' | 'fr',
): { name: string; desc: string } {
  if (!a) return { name: '', desc: '' };
  const loc = a.i18n?.[process.env.NEXT_PUBLIC_TFT_LOCAL_NAMES === '0' ? 'en' : lang];
  if (loc && (loc.name || loc.desc)) return { name: loc.name || a.name, desc: formatTftDesc(loc.desc || a.desc) };
  const en = a.i18n?.en;
  if (en) return { name: en.name || a.name, desc: formatTftDesc(en.desc || a.desc) };
  return { name: a.name, desc: formatTftDesc(a.desc) };
}

// Chibi-Champions (TFT-only premium companions) and Tacticians (Little Legends).
// Built from CommunityDragon's companions.json — see scripts/fetch-tft-assets.mjs.
// Icons resolve via companionsIconBase (different namespace than item/champ icons).
export type TftRarity = 'kMythic' | 'kLegendary' | 'kPrestige' | 'kStandard';
export interface TftCompanion {
  name: string;
  icon: string | null;
  species: string;
  rarity: TftRarity;
  itemId: number;
}

export interface TftAssetsBundle {
  set: number;
  setName: string;
  mutator: string;
  fetchedAt: string;
  iconBase: string;
  companionsIconBase?: string;
  items: Record<string, TftItem>;
  champions: Record<string, TftChampion>;
  traits: Record<string, TftTrait>;
  augments: Record<string, TftAugment>;
  chibis?: Record<string, TftCompanion>;
  tacticians?: Record<string, TftCompanion>;
  active?: {
    items?: string[];
    // setData[N].augments minus God-Augments — the source of truth for the
    // /tft/augments wiki catalog. God-Augments waren eine Set-17-Mechanik und
    // sind dort bewusst ausgeschlossen; ab Set 18 laeuft der Filter ins Leere.
    augments?: string[];
  };
  // apiName -> 3-stellige Hex-Ziffer fuer den in-game Team-Planner-Code.
  // Kommt aus CDragons tftchampions-teamplanner.json, siehe
  // scripts/fetch-tft-assets.mjs. Optional, weil aeltere committete Bundles
  // (Set 17 und davor) den Key noch nicht fuehren.
  plannerCodes?: Record<string, string>;
}

/**
 * Namen und Synergie-Texte nur noch in einer Sprache. Das Original bleibt
 * unberuehrt. Auf Englisch bleibt nichts uebrig, `tftLabel` nimmt dort `name`.
 */
export function tftAssetsForLang(bundle: TftAssetsBundle, lang: Lang): TftAssetsBundle {
  const trim = <T extends { names?: LocalizedNames; descs?: LocalizedNames }>(map: Record<string, T> | undefined) => {
    const out: Record<string, T> = {};
    for (const [id, entry] of Object.entries(map ?? {})) {
      if (!entry.names && !entry.descs) { out[id] = entry; continue; }
      const { names, descs, ...rest } = entry;
      const name = names?.[lang];
      const desc = descs?.[lang];
      out[id] = { ...rest, ...(name ? { names: { [lang]: name } } : {}), ...(desc ? { descs: { [lang]: desc } } : {}) } as T;
    }
    return out;
  };
  const champions = trim(bundle.champions);
  // Freischalt-Bedingungen: Sprache der Seite + Englisch als Rueckfall.
  for (const [id, c] of Object.entries(champions)) {
    const ui = c.unlockInfo;
    if (!ui?.texts) continue;
    const texts: Partial<Record<Lang, string[]>> = {};
    if (ui.texts[lang]) texts[lang] = ui.texts[lang];
    if (ui.texts.en) texts.en = ui.texts.en;
    champions[id] = { ...c, unlockInfo: { ...ui, texts } };
  }
  // Augmente (Startdaten: nur Helden-Augmente der Kacheln): Sprache der Seite
  // + Englisch als Rueckfall, wie tftAugmentLocalised.
  const augments: Record<string, TftAugment> = {};
  for (const [id, a] of Object.entries(bundle.augments ?? {})) {
    if (!a.i18n) { augments[id] = a; continue; }
    const i18n: NonNullable<TftAugment['i18n']> = {};
    if (a.i18n[lang]) i18n[lang] = a.i18n[lang];
    if (a.i18n.en) i18n.en = a.i18n.en;
    augments[id] = { ...a, i18n };
  }
  return { ...bundle, items: trim(bundle.items), champions, traits: trim(bundle.traits), augments };
}

let cached: Promise<TftAssetsBundle | null> | null = null;

export function loadTftAssets(): Promise<TftAssetsBundle | null> {
  if (!cached) {
    cached = fetch('/tft-assets.json')
      .then(r => r.ok ? r.json() : null)
      .catch(() => null);
  }
  return cached;
}

// Bundles beendeter Sets (public/tft-assets-<n>.json, nie loeschen) fuer Spiele
// aus diesem Set — Infokarte, Match-Historie. Ein Abruf je Set und Seitenaufruf.
const cachedBySet = new Map<number, Promise<TftAssetsBundle | null>>();

/** Bundle eines Sets; ohne Set oder fuer das laufende Set = loadTftAssets(). */
export function loadTftAssetsForSet(set: number | null | undefined, currentSet: number): Promise<TftAssetsBundle | null> {
  if (set == null || !Number.isInteger(set) || set === currentSet) return loadTftAssets();
  let p = cachedBySet.get(set);
  if (!p) {
    p = fetch(`/tft-assets-${set}.json`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && Number(j.set) === set ? (j as TftAssetsBundle) : null))
      .catch(() => null);
    cachedBySet.set(set, p);
  }
  return p;
}

// Case-insensitive Asset-Lookups. Die Match-Cache + DB-Tabellen tragen
// teils Lowercase-Varianten von IDs (z.B. `tft17_bardfollower`, von Riot
// gemixt in tiefer api), während das Asset-Bundle alle Keys in der
// kanonischen CamelCase-Form (`TFT17_BardFollower`) hat. Wer raw `assets.
// champions[id]` aufruft, kriegt undefined → leere Icons + leere Namen.
//
// Diese Helper memoize'n eine Lowercase→Original Map pro Bundle (eine
// einmalige WeakMap-Allocation), damit der Lookup O(1) bleibt.

const champByLowerCache = new WeakMap<TftAssetsBundle, Map<string, TftChampion>>();
const itemByLowerCache  = new WeakMap<TftAssetsBundle, Map<string, TftItem>>();
const traitByLowerCache = new WeakMap<TftAssetsBundle, Map<string, TftTrait>>();

function getOrBuildLowerMap<V>(
  bundle: TftAssetsBundle,
  cache: WeakMap<TftAssetsBundle, Map<string, V>>,
  source: Record<string, V>,
): Map<string, V> {
  let m = cache.get(bundle);
  if (!m) {
    m = new Map();
    for (const [key, val] of Object.entries(source)) m.set(key.toLowerCase(), val);
    cache.set(bundle, m);
  }
  return m;
}

/** Case-insensitive Champion-Lookup. Returnt null wenn nicht vorhanden. */
export function findChampion(bundle: TftAssetsBundle | null, id: string | null | undefined): TftChampion | null {
  if (!bundle || !id) return null;
  const direct = bundle.champions[id];
  if (direct) return direct;
  return getOrBuildLowerMap(bundle, champByLowerCache, bundle.champions).get(id.toLowerCase()) ?? null;
}

/** Case-insensitive Item-Lookup. */
export function findItem(bundle: TftAssetsBundle | null, id: string | null | undefined): TftItem | null {
  if (!bundle || !id) return null;
  const direct = bundle.items[id];
  if (direct) return direct;
  return getOrBuildLowerMap(bundle, itemByLowerCache, bundle.items).get(id.toLowerCase()) ?? null;
}

/** Case-insensitive Trait-Lookup. */
export function findTrait(bundle: TftAssetsBundle | null, id: string | null | undefined): TftTrait | null {
  if (!bundle || !id) return null;
  const direct = bundle.traits[id];
  if (direct) return direct;
  return getOrBuildLowerMap(bundle, traitByLowerCache, bundle.traits).get(id.toLowerCase()) ?? null;
}

/** Zaehlt der Trait die Sternsumme seiner Units statt der Units? Set 19: K/DA
 *  ("release new songs based on their total star level", Stufen 3/5/7/10/13/
 *  15/21). Erkannt am Bundle-Text, keine Namensliste; "based on their star
 *  level" (Hyperpop: Hype je Unit) zaehlt nicht dazu. */
const STAR_LEVEL_TRAIT_RE = /based on their total star level/i;
export function isStarLevelTrait(trait: { desc?: string | null } | null | undefined): boolean {
  return STAR_LEVEL_TRAIT_RE.test(String(trait?.desc || ''));
}

/** Riots `tier_current` (und der `@n` im Cluster-Key) ist die STUFE, 1-basiert,
 *  nicht die Unit-Zahl: Riftbeast 3/5/7/10 → Stufe 3 = 7 Riftbeasts. Lookup nach
 *  Position, gegen echte Bretter geprueft (18.10.2026: 90 von 91 Trait-Stufen,
 *  Ausnahme Eclipse ohne Stufen). null statt geratener Zahl: Trait fehlt im
 *  Bundle (anderes Set), keine Stufen, Stufe ausserhalb oder Schwelle nicht
 *  groesser als die davor im selben Abschnitt (Rival 1/1/2 → Stufe 2) — ausser
 *  die Stufe ist eine Quest-Stufe (Heartsteel 7 Gold + 7 Prismatisch) oder
 *  beginnt einen neuen Abschnitt (True Damage B-Seite 3). Gleiche Regel ohne den
 *  Doppel-Check: explorer-options.ts `traitMin`, build-explorer-store.mjs. */
export function traitTierMinUnits(bundle: TftAssetsBundle | null, traitId: string | null | undefined, tier: number): number | null {
  if (!Number.isInteger(tier) || tier < 1) return null;
  const tiers = findTrait(bundle, traitId)?.tiers;
  const cur = tiers?.[tier - 1]?.minUnits;
  if (typeof cur !== 'number' || !Number.isFinite(cur)) return null;
  const t = tiers![tier - 1];
  const p = tier > 1 ? tiers?.[tier - 2] : undefined;
  if (p && typeof p.minUnits === 'number' && (p.section ?? 1) === (t.section ?? 1)) {
    if (p.minUnits > cur) return null;
    if (p.minUnits === cur && !(t.quest && !p.quest)) return null;
  }
  return cur;
}

/** Aktive Stufe (Index) aus einer Unit-Zahl, -1 wenn keine. Quest-Stufen nie
 *  (nur ueber ein Augment erreichbar, im Spiel sonst Gold: Heartsteel 7–10,
 *  Pentakill 7–10, True Damage 5–8), nur im ersten Abschnitt (die Seite ist
 *  aus der Unit-Zahl nicht ablesbar). Fuer Leser ohne Riots Stufe — kennt man
 *  `tier_current`, gilt die Position. */
export function activeTierByCount(tiers: readonly TftTraitTier[] | null | undefined, count: number): number {
  // Wie bisher: hoechste Farbe unter den erfuellten Stufen, bei Gleichstand die
  // spaetere — nur ohne Quest-Stufen und andere Abschnitte (alte Sets bitgleich).
  let best = -1;
  (tiers || []).forEach((t, i) => {
    if (t.quest || (t.section ?? 1) !== 1 || !(count >= t.minUnits)) return;
    if (best < 0 || t.style >= tiers![best].style) best = i;
  });
  return best;
}

/** Stufe im Builder-Streifen (Unit-Zahlen, die man stellen kann): erste Seite,
 *  ohne Quest-Stufen mit derselben Zahl wie eine Stufe davor (Heartsteel 7
 *  Prismatisch). Eigene Quest-Zahlen bleiben (K/DA 21, Ionic Spark 10). */
export function countTier(tiers: readonly TftTraitTier[] | null | undefined, i: number): boolean {
  const t = tiers?.[i];
  if (!t || (t.section ?? 1) !== 1) return false;
  return !(t.quest && tiers!.slice(0, i).some(p => (p.section ?? 1) === 1 && p.minUnits === t.minUnits));
}

/** Zusatz einer Stufe, wenn ihre Zahl allein nicht eindeutig ist: „ · A-Seite“
 *  (Synergie mit Abschnitten) und/oder „ · Prismatisch“ (Quest-Stufe). Leer
 *  sonst. `short`: nur der Buchstabe der Seite (Knoepfe). */
export function traitTierSuffix(
  tr: (key: 'tft.trait.side' | 'tft.trait.tier.prismatic') => string,
  bundle: TftAssetsBundle | null, traitId: string | null | undefined, tier: number, short = false,
): string {
  const t = Number.isInteger(tier) && tier >= 1 ? findTrait(bundle, traitId)?.tiers?.[tier - 1] : undefined;
  if (!t) return '';
  const parts: string[] = [];
  if (t.section) {
    const s = String.fromCharCode(64 + t.section);
    parts.push(short ? s : tr('tft.trait.side').replace('{s}', s));
  }
  if (t.quest) parts.push(tr('tft.trait.tier.prismatic'));
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

/** „7 Riftbeast“ aus der Vorlage `{n} {trait}` (i18n `tft.trait.breakpoint`),
 *  null wenn `traitTierMinUnits` keine Zahl kennt — dann bleibt die alte
 *  Stufen-Beschriftung. */
export function traitTierLabel(
  pattern: string, bundle: TftAssetsBundle | null, traitId: string | null | undefined, tier: number, lang: Lang = 'en',
  tr?: (key: 'tft.trait.side' | 'tft.trait.tier.prismatic') => string,
): string | null {
  const n = traitTierMinUnits(bundle, traitId, tier);
  const name = tftLabel(findTrait(bundle, traitId), lang);
  if (n == null || !name) return null;
  return pattern.replace('{n}', String(n)).replace('{trait}', name) + (tr ? traitTierSuffix(tr, bundle, traitId, tier) : '');
}

// Riots interne apiName-Suffixe weichen für manche Sets vom in-Game Display
// ab. Beispiel Stargazer-Constellations: TFT17_Stargazer_Wolf zeigt im Spiel
// als "The Boar", _Shield als "The Altar". Der ECHTE Variant-Name steht im
// trait.desc als "This game: The <Variant>." Patterne den raus statt blind
// den apiName-Suffix zu nehmen.
function variantFromDesc(desc: string | undefined | null): string | null {
  if (!desc) return null;
  // Riot schreibt "This game: The Mountain" (Punkt-frei, direkt anschließender
  // Effekt-Text) oder "This game: The Boar." (mit Punkt). Pattern matched 1-2
  // Title-Case-Wörter — egal ob mit/ohne Satzzeichen davor.
  const m = /This game:\s*The\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/.exec(desc);
  if (!m) return null;
  return m[1].trim();
}

// Set-Praefix vor dem eigentlichen Trait-Token. Riot hat die Konvention pro
// Set mehrfach gewechselt: TFT17_Stargazer_Wolf, Set17_CarouselMarket_...,
// und ab Set 18 DA_18_Blossom bzw. DA_Juggernaut18. Ohne den DA_-Zweig lief
// der Fallback unten in den eigenen Namen: DA_18_Blossom → "Blossom · 18 Blossom".
const TRAIT_API_PREFIX_RE = /^(?:TFT\d+|Set\d+|DA)_(?:\d+_)?/;

// Zieht den Varianten-Teil aus dem apiName — oder null, wenn es gar keine
// Variante ist. `null` heisst: nur den Basisnamen anzeigen.
function variantFromApiName(apiName: string, base: string): string | null {
  const stripped = apiName.replace(TRAIT_API_PREFIX_RE, '');
  if (!stripped.includes('_')) return null;
  // Nachgestellte Set-Nummer (DA_Juggernaut18) gehoert nicht in die Anzeige.
  const variant = stripped.split('_').slice(1).join(' ').replace(/\d+$/, '').trim();
  if (!variant) return null;
  if (variant.toLowerCase() === base.toLowerCase()) return null;
  // "UniqueTrait" ist ein Riot-Marker fuer Champion-eigene Traits, kein Name.
  if (/^UniqueTrait$/i.test(variant)) return null;
  return variant;
}

// Wie viele Traits des Bundles tragen diesen (englischen) Namen? Nur eine echte
// Varianten-Familie (Riot modelliert sie als mehrere Traits mit demselben
// `name`) bekommt den apiName-Suffix. Sonst ist der Suffix Riots interner
// Bezeichner, kein Name: Set 19 zeigte "Freestyle · TrueDamage19 UniqueTrait",
// "Indie · IndieTrait", "Rising Star · RisingStarTrait", "Superstar ·
// SuperstarTrait", Set 17 "God-Blessed · EmpoweredHexTrait" (03.12.2026: in den
// Bundles 17–19 haben alle 5 Suffix-Faelle einen Namen fuer sich allein).
const traitNameCountCache = new WeakMap<TftAssetsBundle, Map<string, number>>();
function traitNameCount(bundle: TftAssetsBundle, name: string): number {
  let counts = traitNameCountCache.get(bundle);
  if (!counts) {
    counts = new Map();
    for (const t of Object.values(bundle.traits)) {
      const n = (t?.name || '').toLowerCase();
      if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    traitNameCountCache.set(bundle, counts);
  }
  return counts.get(name.toLowerCase()) ?? 0;
}

// Returnt den Display-Name eines Traits inkl. Variante. Beispiele:
//   TFT17_Stargazer_Wolf      →  "Stargazer · Boar"     (aus desc)
//   TFT17_Stargazer_Shield    →  "Stargazer · Altar"    (aus desc)
//   TFT17_Stargazer_Mountain  →  "Stargazer · Mountain" (auch aus desc)
//   TFT17_Stargazer           →  "Stargazer"            (Base, kein Variant)
// Riot modelliert Multi-Variant-Familien als separate Traits mit demselben
// `name`-Feld; die Variante steht im trait.desc ("This game: The X."). Fällt
// die desc-Erkennung aus (alte Set-Bundles ohne diese Konvention), greift der
// apiName-Suffix als Fallback.
export function tftTraitDisplayName(
  bundle: TftAssetsBundle | null,
  apiName: string | null | undefined,
  lang: Lang = 'en',
): string {
  if (!apiName) return '';
  const trait = findTrait(bundle, apiName);
  // Varianten-Vergleich am englischen Namen: die Texte, aus denen sie kommen,
  // sind Englisch. Angezeigt wird der Name in der Sprache des Besuchers.
  const base = trait?.name || apiName.replace(TRAIT_API_PREFIX_RE, '');
  const shown = tftLabel(trait, lang) || base;
  // 1) Variante aus desc (authoritativ — matched In-Game-Anzeige)
  const descVariant = variantFromDesc(trait?.desc);
  if (descVariant && descVariant.toLowerCase() !== base.toLowerCase()) {
    return `${shown} · ${descVariant}`;
  }
  // 2) Fallback: apiName-Suffix — nur bei echter Familie (>= 2 Traits gleichen
  //    Namens). Fehlt der Trait im Bundle, bleibt die alte Regel.
  if (bundle && trait && traitNameCount(bundle, trait.name || '') < 2) return shown;
  const variant = variantFromApiName(apiName, base);
  return variant ? `${shown} · ${variant}` : shown;
}

// Returnt den Tooltip-Text für einen Trait — nimmt die variant-spezifische
// Beschreibung aus trait.desc, ohne den generischen "Stargazers chart a
// different constellation"-Boilerplate. Template-Variablen wie @MinUnits@,
// @VarName@, %i:icon%, @TFTUnitProperty.trait:X@ werden via renderTraitDesc()
// substituiert — sonst sieht der User Roh-Tokens im Tooltip statt sauberen
// Text (Bug-Report 2026-06-20).
export function tftTraitDescription(
  bundle: TftAssetsBundle | null,
  apiName: string | null | undefined,
  lang: Lang = 'en',
): string {
  const r = tftTraitRendered(bundle, apiName, lang);
  if (!r) return '';
  const { rendered, stripped } = r;

  // Tooltip-Format: General-Desc + Tier-Breakpoints zeilenweise. Falls keine
  // Tier-Texte (rare, z.B. Innate-only Traits), fällt auf General zurück.
  const parts: string[] = [];
  if (rendered.generalDesc) parts.push(rendered.generalDesc);
  for (const tier of rendered.tiers) {
    parts.push(`(${tier.minUnits}) ${tier.text}`);
  }
  return parts.join('\n') || stripped;
}

/** Synergie-Text strukturiert (Infokarte): allgemeiner Teil + Stufen. null ohne Text. */
export function tftTraitRendered(
  bundle: TftAssetsBundle | null,
  apiName: string | null | undefined,
  lang: Lang = 'en',
): { rendered: ReturnType<typeof renderTraitDesc>; stripped: string } | null {
  if (!apiName) return null;
  const trait = findTrait(bundle, apiName);
  if (!trait?.desc) return null;

  // Stargazer-Preamble + "This game: The X." raus, BEVOR HTML strippt — damit
  // die Regex auf dem Original-Format matcht. Setzt einen variant-spezifischen
  // Body, sonst den vollen desc.
  let raw = tftTraitDescText(trait, lang) || trait.desc;
  const m = /This game:\s*The\s+[A-Za-z][A-Za-z\s]*?[.!]\s*([\s\S]+)$/i.exec(raw);
  if (m) raw = m[1].trim();

  // HTML-Tags strippen, damit renderTraitDesc nicht durch <b>/<br>/etc. irritiert
  // wird (es operiert auf Klartext + Riot-Tokens).
  const stripped = raw.replace(/<[^>]+>/g, '');

  // renderTraitDesc nutzt das volle traitMeta um die Tier-Variablen zu binden.
  // Wir übergeben ein "synthetisches" desc-only-Meta mit gestrippter Variante,
  // aber den ORIGINAL-Tier-Variablen aus dem Bundle, damit @VarName@-Lookups
  // funktionieren.
  const rendered = renderTraitDesc({
    name: tftLabel(trait, lang) || '',
    apiName,
    desc: stripped,
    tiers: trait.tiers as any,
    variables: trait.variables,
  }, lang);
  return { rendered, stripped };
}

// Set-aware Emblem-Detection.
//
// Frueher galt das Muster ^TFT<set>_Item_...EmblemItem. Die Annahme, der
// Bundle-set-Wert ziehe es beim Set-Wechsel transparent nach, ist mit Set 18
// gefallen: gemessen am Bundle 2026-08-27 traf das alte Muster 0 Eintraege,
// der neue Test 157.
export function tftIsEmblem(
  bundle: TftAssetsBundle | null,
  apiName: string | null | undefined,
): boolean {
  if (!bundle || !apiName) return false;
  // Set-agnostisch, gleiche Logik wie app/lib/tft-item-bucket.ts:18-26 —
  // damit Filterleiste und Comp-Ansicht nicht auseinanderlaufen.
  const meta = bundle.items?.[apiName];
  const name = meta?.name || '';
  return (
    /EmblemItem$/.test(apiName) ||
    / Emblem$/.test(name) ||
    (Array.isArray(meta?.tags) && meta!.tags!.some(t => String(t).toLowerCase() === 'emblem'))
  );
}

// Returnt einen Mouse-Over-Tooltip-Text für einen Champion. Format:
// "<Ability-Name> — <gestrippte Desc>". Strippt @VarName@ / %i:icon% /
// {{TFT_*_*}} / HTML-Tags analog zur Trait-Tooltip-Logik. Returnt leeren
// String wenn kein Champion / keine Ability.
export function tftChampionTooltip(
  bundle: TftAssetsBundle | null,
  characterId: string | null | undefined,
): string {
  if (!bundle || !characterId) return '';
  const ch = bundle.champions[characterId];
  const ability = (ch as any)?.ability;
  if (!ability) return '';
  const abilityName: string = ability.name || ch?.name || '';
  // Platzhalter und geleerte Werte raus (tft-desc-format.ts), einzeilig fuer den Tooltip.
  const body = formatTftDesc(ability.desc).replace(/\s*\n\s*/g, ' ');
  if (!body) return abilityName;
  return abilityName ? `${abilityName} — ${body}` : body;
}

// Resolve a CommunityDragon icon path to a full URL. The bundle stores
// paths like "assets/maps/tft/icons/items/hexcore/tft_item_bluebuff.tft_set13.png"
// which combine with the bundle's iconBase to a working raw.communitydragon.org URL.
// Full https URLs pass through verbatim (safety net in case any future override
// pipeline writes them directly).
export function tftIconUrl(bundle: TftAssetsBundle | null, iconPath: string | null | undefined): string | null {
  if (!bundle || !iconPath) return null;
  if (isNonPath(iconPath)) return null;
  if (iconPath.startsWith('http://') || iconPath.startsWith('https://')) return iconPath;
  // Eigene Bilder unter /public (z. B. /tft-extra/…) direkt ausliefern.
  if (iconPath.startsWith('/')) return iconPath;
  return proxied(bundle.iconBase, iconPath);
}

// 10 Bundle-Eintraege tragen woertlich den String "none" statt eines Pfades
// (TFT_ArmoryKeyCompleted, TFT17_PVE_Krug, …). Dasselbe gilt fuer `{hash}`: das
// Abruf-Skript rechnet `{16-hex}` zwar in einen Pfad um (cdragonHashToPath), ein
// anderes Format bliebe aber stehen. Beides waere nur ein sicherer 404 im Browser,
// deshalb gar nicht erst abrufen. Hier abfangen, nicht in der Route.
function isNonPath(iconPath: string): boolean {
  return iconPath.toLowerCase() === 'none' || iconPath.startsWith('{');
}

// Einzige Stelle, an der aus Base + Pfad eine Bild-URL wird — bewusst EIN
// Helper fuer beide oeffentlichen Funktionen, damit die Umschreibung nicht
// an zwei Orten driften kann.
//
// Die Umschreibung passiert hier zur Laufzeit und NICHT in `iconBase` selbst
// (scripts/fetch-tft-assets.mjs): dasselbe payload-Objekt landet auch im
// Set-Archiv `public/tft-assets-{set}.json`, das beim Set-Bump einfriert. Eine
// dort eingebackene `/api/img/`-Base waere origin-abhaengig und nicht mehr
// zurueckzunehmen; so bleibt das Bundle eine reine Datenquelle mit absoluten
// URLs, die auch ein Nicht-Browser-Leser aufloesen kann.
//
// Ohne Schalter (bis 10.12.2026 NEXT_PUBLIC_TFT_IMG_PROXY=off): AUS schickte
// die Browser direkt zu CommunityDragon, an der eigenen Bildkopie vorbei — genau
// das, was am 06.10. stundenlang 522 lieferte. Rueckweg: Code-Revert (der
// Schalter kostete ohnehin einen Deploy, er wurde in die Bundles eingebacken).
function proxied(base: string, path: string): string {
  if (base !== CDRAGON_GAME_BASE) return base + path;
  return '/api/img/' + path;
}

// Fuer handgebaute Game-Pfade, die nicht aus dem Bundle stammen. Es gibt genau
// einen Leser: den Fallback-Square auf /tft/compare, der greift solange das
// Bundle noch laedt. Ohne diesen Helper baut die Seite die absolute URL selbst
// und laeuft am Proxy vorbei -- und zwar ausgerechnet beim ersten Render, weil
// `assets` dort noch null ist. Wer einen Game-Pfad von Hand baut, nimmt das
// hier statt CDRAGON_GAME_BASE direkt. Eigene Bilder unter /public (z. B.
// /tft-extra/…, aus den Loot-Tabellen) gehen unveraendert durch.
export function tftGameAssetUrl(path: string): string {
  if (path.startsWith('/')) return path;
  return proxied(CDRAGON_GAME_BASE, path);
}

// The bundle's `champion.icon` is the wide splash-centered art used on
// big surfaces (match-card units, player profile). For tight UI like the
// items-page carrier strip we want the square hud tile that metatft and
// the in-game client show.
//
// Prefer the bundle's `tile` field — Riot's authoritative `tileIcon`, correct
// even for units whose splash path breaks the `_splash_centered_N` convention
// (Jax, Diana, Galio, Blitzcrank, Summon) or whose tile lives under a different
// name entirely (Rhaast → tft17_kayn_slay_square). The old regex derivation
// could only guess the first family and silently fell back to a stretched
// splash for the rest. The regex is kept as a fallback for per-set archives
// built before `tile` was captured; `tftIconUrl(icon)` is the last resort so
// special units (TFT_BlueGolem, PVE minions) still render the wide art.
export function tftChampionTileUrl(
  bundle: TftAssetsBundle | null,
  champion: TftChampion | null | undefined,
): string | null {
  if (!bundle || !champion) return null;
  if (champion.tile && champion.tile.startsWith('/')) return champion.tile;
  if (champion.tile && !isNonPath(champion.tile)) return proxied(bundle.iconBase, champion.tile);
  if (!champion.icon) return null;
  const m = /^assets\/characters\/([^/]+)\/skins\/base\/images\/[^/]+_splash_centered_\d+\.([^/.]+)\.png$/i.exec(champion.icon);
  if (!m) return tftIconUrl(bundle, champion.icon);
  return proxied(bundle.iconBase, `assets/characters/${m[1]}/hud/${m[1]}_square.${m[2]}.png`);
}

// Companion-Icons (Chibis + Tacticians) lagen in einem eigenen CD-Namespace.
// Der einzige Konsument war die alte TFT-Kopfzone; seit sie Set-Splashes zeigt,
// liest niemand mehr companionsIconBase. Die Felder chibis/tacticians bleiben im
// Bundle stehen (fetch-tft-assets.mjs liefert sie weiter aus) -- wer sie wieder
// braucht, baut die URL-Ableitung mit ihrem Konsumenten zusammen neu auf, statt
// eine Funktion ohne Leser zu pflegen.

// --- Set-Zugehoerigkeit ohne Praefix-Raten ---------------------------------
//
// Bis Set 17 hiessen alle Kennungen eines Sets `TFT<Nummer>_...`. Set 18 bricht
// das: die Einheiten heissen `DA_Amumu18`, die Merkmale `DA_18_Flora`, und das
// Segment `_Item_` faellt bei Gegenstaenden ganz weg. Jede Seite, die auf
// `TFT${set}_` gefiltert hat, zeigte damit eine leere Liste (gemessen am
// 2026-09-08 in public/tft-assets-18.json: 0 von 91 Einheiten, 0 von 36
// Merkmalen tragen `TFT18_`).
//
// Zwei Auswege, je nachdem ob die Sache ein Formmerkmal hat:

/**
 * Spielbare Einheiten des aktuellen Sets — ohne jede Praefix-Annahme.
 *
 * Erkennungsmerkmal ist die Form statt des Namens: Kosten 1-5 und mindestens
 * ein Merkmal hat nur eine echte Einheit. Kampf-Attrappen ("Mini Black Hole"),
 * FakeUnits und beschworene Gegner fallen an einer der beiden Bedingungen
 * durch. Kopien fuer abweichende Riot-Kennungen (`aliasOf`, z. B.
 * TFT18_Akali = DA_18_Akali_AD) fallen weg, sonst stuende die Einheit doppelt
 * in der Liste. Nachzaehlen: dieselbe Filterregel per `node -e` gegen
 * public/tft-assets-<set>.json laufen lassen.
 *
 * Ergebnis ist nach Kosten, dann Name sortiert.
 */
export function tftPlayableChampions(
  bundle: TftAssetsBundle | null,
): Array<{ id: string; champion: TftChampion }> {
  if (!bundle) return [];
  return Object.entries(bundle.champions)
    .filter(([id, c]) => {
      if (!c?.name || c.aliasOf) return false;
      const cost = c.cost ?? 0;
      // 7: Unlock-Units mit eigener Kostenstufe (Set 19: Baron Nashor, Rakan, Smeech, Sona).
      if ((cost < 1 || cost > 5) && cost !== 7) return false;
      if (!Array.isArray(c.traits) || c.traits.length === 0) return false;
      // Guertel und Hosentraeger: benannte Nicht-Einheiten, die in aelteren
      // Sets trotz Kosten und Merkmal im Verzeichnis standen.
      if (/Enemy_|FakeUnit|Minion|Summon/i.test(id)) return false;
      return true;
    })
    .map(([id, champion]) => ({ id, champion }))
    .sort((a, b) => a.champion.cost - b.champion.cost || a.champion.name.localeCompare(b.champion.name));
}

/**
 * Namensanfang der Merkmale des aktuellen Sets, aus dem Bundle abgeleitet.
 *
 * Merkmale haben kein Formmerkmal, an dem man sie ohne Namen erkennen koennte —
 * hier bleibt nur der Namensanfang. Statt ihn aus der Set-Nummer zu bauen,
 * zaehlen wir ihn aus: der Anfang bis zum ersten Unterstrich, der bei mindestens
 * der Haelfte aller Merkmale vorkommt. Set 17 ergibt `TFT17_`, Set 18 `DA_`.
 *
 * Rueckgabe `null` heisst ausdruecklich „nicht filtern". Das ist die richtige
 * Fehlerrichtung: eine zu lange Liste ist ein Schoenheitsfehler, eine leere
 * Liste macht die Seite unbrauchbar — genau das ist mit Set 18 passiert.
 */
export function tftTraitIdPrefix(bundle: TftAssetsBundle | null): string | null {
  if (!bundle) return null;
  const ids = Object.keys(bundle.traits || {});
  if (ids.length === 0) return null;
  const counts = new Map<string, number>();
  for (const id of ids) {
    const cut = id.indexOf('_');
    if (cut <= 0) continue;
    const prefix = id.slice(0, cut + 1);
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [prefix, n] of counts) {
    if (n > bestCount) { best = prefix; bestCount = n; }
  }
  return bestCount * 2 >= ids.length ? best : null;
}

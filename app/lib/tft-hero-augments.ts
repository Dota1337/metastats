// Helden-Augment auf dem Bild der Helden-Unit (User 06.12.2026: „bilde es dann
// auch ähnlich wie MetaTFT ab, damit man direkt bei Annie das Hero Augment auf
// dem Bild sieht").
//
// Riot liefert keine Augments (0 von 26.178 Set-19-Cache-Zeilen), und die
// Helden-Varianten (…_HeroAugment_Override) tauchen in Riots Brettern nicht auf.
// Erkennbar ist das Augment nur am Build: es macht aus einer 1-2-Kosten-Unit,
// die sonst Tank ist (Frontman/Bodyguard/Juggernaut), einen Carry. Regel wie
// MetaTFT (main-*.js, isHeroAugmentBuild) am GEZEIGTEN Build: genau 3 gezeigte
// Items, davon mindestens 2 Carry-Items (unsere Klasse: Schadens-Items plus
// HoJ/EoN, roleItemSets). Enger als MetaTFT: die Unit traegt auf mindestens der
// Haelfte ihrer Bretter dieser Zeile ein Carry-Item — sonst stuende das
// Abzeichen an einem Build, den nur eine Minderheit spielt.
// Gemessen 06.12.2026 an /api/tft/comps (alle Raenge, Diamond, Master; 3 Tage):
// markiert genau dieselben Zeilen wie MetaTFTs Itemlisten je Held (14 von 14,
// 3 von 3, 0 von 0). Tibbers ist KEIN Beleg: er wird auch mit einer
// 2-Sterne-Annie mit 1 Item freigeschaltet (unlockInfo im Bundle).
//
// Kennung: Bundle-Augment `<UnitId>_HeroAugment` (Set 19). Andere Formate (Set 17
// `*Carry`/`GodAugment`, Set 18 keine) → kein Abzeichen statt Raten. Keine Zahl
// zum Augment (feedback_no_augment_stats): nur Ja/Nein am gezeigten Build.
// Rein, ohne process.env — der Schalter NEXT_PUBLIC_TFT_HERO_BADGE=0 sitzt in
// der Kachel (UnitHeroBadge), damit Companion-Route und Tests dasselbe rechnen.
import type { TftAssetsBundle } from './tft-cdragon';
import { roleItemSets } from './tft-comp-roles';

export const HERO_BADGE_SHOWN_ITEMS = 3;
export const HERO_BADGE_MIN_CARRY_ITEMS = 2;
export const HERO_BADGE_MIN_CARRY_SHARE = 0.5;

export interface HeroBadgeUnit {
  characterId: string;
  gamesWithUnit?: unknown;
  count?: unknown;
  carryItemGamesAll?: unknown;
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};

/** Kennung des Helden-Augments dieser Unit im Bundle, sonst null. */
export function heroAugmentIdOf(bundle: TftAssetsBundle | null | undefined, unitId: string | null | undefined): string | null {
  if (!bundle || !unitId) return null;
  const id = `${unitId}_HeroAugment`;
  return bundle.augments?.[id] ? id : null;
}

/** Helden-Augmente zu diesen Units (fuer Startdaten-Auszuege). */
export function heroAugmentIdsFor(bundle: TftAssetsBundle, unitIds: Iterable<string>): string[] {
  const out: string[] = [];
  for (const cid of unitIds) {
    const id = heroAugmentIdOf(bundle, cid);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Kennung des Helden-Augments fuer die Kachel, wenn der gezeigte Build ihn
 * verlangt (Regel oben), sonst null. `shownItems` = die Items unter der Kachel.
 */
export function heroBadgeAugment(
  bundle: TftAssetsBundle | null | undefined,
  unit: HeroBadgeUnit | null | undefined,
  shownItems: readonly string[],
): string | null {
  if (!unit) return null;
  const id = heroAugmentIdOf(bundle, unit.characterId);
  if (!id || shownItems.length !== HERO_BADGE_SHOWN_ITEMS) return null;
  const carry = roleItemSets(bundle?.set).carry;
  if (shownItems.filter(it => carry.has(it)).length < HERO_BADGE_MIN_CARRY_ITEMS) return null;
  const games = num(unit.gamesWithUnit) || num(unit.count);
  if (games <= 0 || num(unit.carryItemGamesAll) / games < HERO_BADGE_MIN_CARRY_SHARE) return null;
  return id;
}

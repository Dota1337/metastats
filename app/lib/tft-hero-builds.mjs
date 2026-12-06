// Helden-Builds je Brett (User 06.12.2026: „Sollen wir Comps mit Hero Augment
// nicht grundsätzlich auch als eigene Comps abbilden?" → „ja").
//
// Riot liefert in Match-V1 keine Augments, und der Held mit Augment hat in den
// Rohspielen keine eigene Kennung (05.12.2026, 1.500 EUW-Spiele: nur
// DA_Annie19, DA_Olaf19 …, nie …_HeroAugment_Override). Ohne Augment sind alle
// sieben Set-19-Helden Tanks, mit Augment Schadenstraeger — erkennbar nur an
// den Items.
//
// Regel wie MetaTFT (isHeroAugmentBuild im Seiten-Code, gelesen 06.12.2026):
// der Held traegt mindestens 2 Items aus SEINER Liste; Radiant-Fassungen zaehlen
// wie das Grund-Item. Listen von dort abgeschrieben — Rueckfall-Quelle, weil
// Riot keine liefert (feedback_riot_api_first). Abweichung: ein Held mit
// Diebeshandschuhen zaehlt nie, seine zwei Items sind Zufall.
//
// Gemessen 05.12.2026, alle Regionen (101.430 Spiele, Rohspiele der Box): die
// Regel trifft je Held 2,5–21 % der Bretter mit dem Helden; Bretter mit Treffer
// landen im Schnitt 0,25–0,92 Plaetze besser (Olaf gleich, er traegt auch ohne
// Augment). Eine allgemeine Carry-Item-Regel haette 7–48 % mehr Bretter
// markiert, meist Diebeshandschuhe und Items, die der Held nicht nutzt.
//
// Reines Modul ohne IO: Sammler (je Brett) und Katalog (welche Units Helden
// sind) rechnen mit denselben Listen.

/** Mindestzahl Listen-Items am Helden. */
export const HERO_MIN_LIST_ITEMS = 2;

const AP_CASTER = ['DA_JeweledGauntlet', 'DA_HandOfJustice', 'DA_EdgeOfNight', 'DA_Bloodthirster', 'DA_TitansResolve',
  'DA_ArchangelsStaff', 'DA_StrikersFlail', 'DA_RabadonsDeathcap', 'DA_NashorsTooth', 'DA_GiantSlayer',
  'DA_HextechGunblade', 'DA_GuinsoosRageblade', 'DA_Quicksilver', 'DA_VoidStaff'];
const AD_FIGHTER = ['DA_Bloodthirster', 'DA_TitansResolve', 'DA_SteraksGage', 'DA_HandOfJustice', 'DA_InfinityEdge',
  'DA_EdgeOfNight', 'DA_Quicksilver', 'DA_GuinsoosRageblade', 'DA_Deathblade', 'DA_GiantSlayer', 'DA_LastWhisper',
  'DA_StrikersFlail'];

/** Held (Unit-Kennung) → Items seines Builds, je Set. */
export const HERO_BUILD_ITEMS = Object.freeze({
  19: Object.freeze({
    DA_Annie19: ['DA_JeweledGauntlet', 'DA_BlueBuff', 'DA_SpearOfShojin', 'DA_NashorsTooth', 'DA_HextechGunblade',
      'DA_ArchangelsStaff', 'DA_StrikersFlail', 'DA_RabadonsDeathcap', 'DA_VoidStaff', 'DA_GiantSlayer', 'DA_Morellonomicon'],
    DA_Elise19: AP_CASTER,
    DA_Kennen19: AP_CASTER,
    DA_Lillia19: ['DA_JeweledGauntlet', 'DA_TitansResolve', 'DA_Bloodthirster', 'DA_HandOfJustice', 'DA_ArchangelsStaff',
      'DA_EdgeOfNight', 'DA_RabadonsDeathcap', 'DA_Morellonomicon', 'DA_HextechGunblade', 'DA_StrikersFlail', 'DA_VoidStaff',
      'DA_NashorsTooth'],
    DA_Olaf19: ['DA_GuinsoosRageblade', 'DA_InfinityEdge', 'DA_KrakensFury', 'DA_Deathblade', 'DA_GiantSlayer',
      'DA_LastWhisper', 'DA_Bloodthirster', 'DA_HextechGunblade', 'DA_StrikersFlail', 'DA_SpearOfShojin', 'DA_RedBuff',
      'DA_HandOfJustice', 'DA_Quicksilver'],
    DA_Renekton19: AD_FIGHTER,
    DA_Sett19: AD_FIGHTER,
  }),
});

const THIEFS_GLOVES = /(?:^|_)ThiefsGloves$/;

/** Grund-Item einer Radiant-Fassung (DA_GiantSlayer_Radiant, DA_GuinsoosRagebladeRadiant). */
export function baseItemId(id) {
  return String(id || '').replace(/_?Radiant$/, '');
}

const cache = new Map();

/**
 * Held → Menge seiner Build-Items fuer ein Set; leere Map ohne Listen.
 * @param {number | null | undefined} set
 * @returns {Map<string, Set<string>>}
 */
export function heroBuildItemsFor(set) {
  const key = Number(set);
  let m = cache.get(key);
  if (!m) {
    m = new Map(Object.entries(HERO_BUILD_ITEMS[key] || {}).map(([id, list]) => [id, new Set(list)]));
    cache.set(key, m);
  }
  return m;
}

/** Helden eines Sets (Unit-Kennungen), sortiert. */
export function heroIdsFor(set) {
  return [...heroBuildItemsFor(set).keys()].sort();
}

/**
 * Held mit Augment-Build auf diesem Brett, sonst null. Mehrere Kopien: die mit
 * den meisten Listen-Items. Zwei Helden mit Build: mehr Listen-Items, dann die
 * kleinere Kennung (fest, damit ein Lauf wiederholbar ist).
 * @param {Array<{ character_id?: string, itemNames?: string[], items?: string[] }>} units
 * @param {Map<string, Set<string>>} lists heroBuildItemsFor(set)
 * @returns {string | null}
 */
export function heroOfBoard(units, lists) {
  if (!lists || lists.size === 0) return null;
  let best = null;
  let bestN = 0;
  for (const u of units || []) {
    const id = u?.character_id;
    const list = id ? lists.get(id) : null;
    if (!list) continue;
    const items = (u.itemNames || u.items || []).filter(Boolean);
    if (items.some(it => THIEFS_GLOVES.test(baseItemId(it)))) continue;
    let n = 0;
    for (const it of items) if (list.has(baseItemId(it))) n++;
    if (n < HERO_MIN_LIST_ITEMS) continue;
    if (n > bestN || (n === bestN && id < best)) { best = id; bestN = n; }
  }
  return best;
}

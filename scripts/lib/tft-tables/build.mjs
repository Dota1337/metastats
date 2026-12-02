// Bausteine fuer die Loot-Tabellen-Dateien (public/tft-loot-tables-<Set>.json).
// Je Set eine Abschrift (set18.mjs, set19.mjs), die mit diesen Bausteinen Zeilen
// baut; Name und Bild jeder Kennung kommen aus dem Asset-Bundle des Sets.
// Netzwerk gibt es hier nicht — die Pruefung der Symbol-Pfade macht das Skript
// scripts/import-tft-tables.mjs, damit der Golden-Test offline laeuft.

// Nicht im Bundle, aber als CDragon-Datei vorhanden (files.exported.txt, 2026-09-27).
const COMMON_OVERRIDES = {
  TFT_ArmoryKeyComponent: { name: 'Component Anvil', icon: 'assets/characters/tft_armorykeycomponent/hud/icons2d/tft_armorykeycomponent_square.png' },
};

/**
 * @param {object} bundle  public/tft-assets-<Set>.json
 * @param {{ overrides?: Record<string, {name: string, icon: string}> }} [opts]
 *   overrides: Kennungen ohne brauchbaren Bundle-Eintrag (eigenes Bild je Set).
 */
export function createBuilders(bundle, { overrides = {} } = {}) {
  const OVERRIDES = { ...COMMON_OVERRIDES, ...overrides };
  const missing = [];
  const usable = icon => typeof icon === 'string'
    && (icon.startsWith('assets/') || icon.startsWith('/tft-extra/'))
    && !/missing-t\d/.test(icon);

  // Belohnungen: Item vor Champion vor Augment (so seit Set 18).
  function resolve(api) {
    const o = OVERRIDES[api];
    if (o) return o;
    const e = bundle.items?.[api] ?? bundle.champions?.[api] ?? bundle.augments?.[api];
    if (!e) { missing.push(api); return { name: api, icon: null }; }
    const icon = e.tile || e.icon;
    return { name: e.name, icon: usable(icon) ? icon : null };
  }

  // Tabellen-Ueberschrift ab Set 19: Augment vor Synergie vor Champion vor Item —
  // viele Augments stehen auch als Item im Bundle, dort teils mit Platzhalter-Bild.
  function resolveHeader(api) {
    const o = OVERRIDES[api];
    if (o) return o;
    const e = bundle.augments?.[api] ?? bundle.traits?.[api] ?? bundle.champions?.[api] ?? bundle.items?.[api];
    if (!e) { missing.push(api); return { name: api, icon: null }; }
    const icon = e.tile || e.icon;
    return { name: e.name, icon: usable(icon) ? icon : null };
  }

  const R = (k, n = 1, more = {}) => ({ k, ...(n !== 1 ? { n } : {}), ...more });
  const withApi = (k, api, n = 1, more = {}) => {
    const { name, icon } = resolve(api);
    return R(k, n, { api, name, ...(icon ? { icon } : {}), ...more });
  };
  const gold = n => R('gold', n);
  const xp = n => R('xp', n);
  const reroll = n => R('reroll', n);
  const orb = (cost, n = 1, stars = null) => R('randomUnit', n, { cost, ...(stars ? { stars } : {}) });
  const champ = (api, n = 1, stars = null) => {
    const c = bundle.champions?.[api];
    return withApi('champion', api, n, { cost: c?.cost ?? null, ...(stars ? { stars } : {}) });
  };
  const item = (api, n = 1) => withApi('item', api, n);
  const anvil = (kind, n = 1) => withApi('item', {
    component: 'TFT_ArmoryKeyComponent', full: 'TFT_Item_GrantCompletedAnvil', artifact: 'TFT_Item_GrantOrnnAnvil',
  }[kind], n);
  const comp = (n = 1) => R('component', n);
  const fullItem = (n = 1) => R('fullItem', n);
  const radiant = (n = 1) => R('radiant', n);
  const emblem = (n = 1) => R('emblem', n);
  const remover = (n = 1) => item('DA_Consumable_ItemRemover', n);
  const gremover = (n = 1) => item('DA_Consumable_GoldenItemRemover', n);
  const reforger = (n = 1) => item('DA_Reforger', n);
  const lucky = (n = 1) => item('DA_LuckyItemChest', n);
  const rlucky = (n = 1) => item('DA_RadiantLuckyItemChest', n);
  const thief = (n = 1) => item('DA_ThiefsGloves', n);
  const rthief = (n = 1) => item('DA_ThiefsGlovesRadiant', n);
  const crown = (n = 1) => item('DA_TacticiansCrown', n);
  const cape = (n = 1) => item('DA_TacticiansCape', n);
  const shield = (n = 1) => item('DA_TacticiansShield', n);
  const lesserDup = (n = 1) => item('DA_Consumable_LesserChampionDuplicator', n);
  const dup = (n = 1) => item('DA_Consumable_ChampionDuplicator', n);

  const row = (chance, rewards, cond = null) => ({ chance, ...(cond ? { cond } : {}), rewards });
  const sub = (label, rows) => ({ ...(label ? { label } : {}), rows });
  // Eine Box je Bedingung (User 02.12.2026: „die cashouts für eine Stufe in einer Box“). Ueberschrift =
  // Stage ohne Zusatz bzw. die ganze Bedingung; die Zeile behaelt nur den Zusatz (stage.and). Gruppen mit
  // einer einzigen Zeile bekommen keine eigene Box, sie stehen am Ende gemeinsam, mit ihrer Bedingung.
  // Reihenfolge wie in der Quelle. Ohne Gruppe mit zwei Zeilen bleibt es ein Block.
  const boxLabel = c => (!c ? null : c.t === 'stage' ? { t: 'stage', n: c.n, ...(c.plus ? { plus: true } : {}) } : c);
  const boxes = rows => {
    const groups = [];
    for (const r of rows) {
      const label = boxLabel(r.cond);
      const key = JSON.stringify(label);
      let g = groups.find(x => x.key === key);
      if (!g) groups.push(g = { key, label, rows: [] });
      g.rows.push(r);
    }
    const out = [];
    const rest = [];
    for (const g of groups) {
      if (!g.label || g.rows.length < 2) { rest.push(...g.rows); continue; }
      out.push(sub(g.label, g.rows.map(r => (r.cond.t === 'stage' && r.cond.and
        ? { chance: r.chance, cond: r.cond.and, rewards: r.rewards }
        : { chance: r.chance, rewards: r.rewards }))));
    }
    if (out.length === 0) return [sub(null, rows)];
    if (rest.length) out.push(sub(null, rest));
    return out;
  };
  const table = (key, api, patch, stage, subs) => {
    const { name, icon } = resolve(api);
    return { key, api, name, ...(icon ? { icon } : {}), patch, stage, subs };
  };
  const B = (...xs) => xs.map(([cost, n = 1, stars = null]) => orb(cost, n, stars));
  const T = (n, rows) => rows.map(([c, r]) => row(c, r, { t: 'traits', n }));

  return {
    bundle, missing, resolve, resolveHeader, R, withApi, gold, xp, reroll, orb, champ, item, anvil, comp,
    fullItem, radiant, emblem, remover, gremover, reforger, lucky, rlucky, thief, rthief, crown, cape,
    shield, lesserDup, dup, row, sub, boxes, table, B, T,
  };
}

// Allgemeine Belohnungen ohne eigenes Item bekommen feste CDragon-Symbole, wie
// die LBB-Bilder sie zeigen. Fertiges Item (gruen) und Emblem (grau) nutzen den
// blauen Komponenten-„?" und werden in der Oberflaeche eingefaerbt — ein
// gruenes/graues „?" gibt es auf CDragon nicht. Jeder Pfad wird im Import-Skript geprueft.
const PAIRS = 'assets/maps/particles/tft/item_icons/pairs/';
const HEXCORE = 'assets/maps/tft/icons/items/hexcore/';
export const GENERIC_ICONS = {
  gold: PAIRS + 'assistgivegold.png',
  goldRange: PAIRS + 'assistgivegold.png',
  component: PAIRS + 'assistrandomcomponent.png',
  sameComponent: PAIRS + 'assistrandomcomponent.png',
  uniqueComponents: PAIRS + 'assistrandomcomponent.png',
  fullItem: PAIRS + 'assistrandomcomponent.png',
  emblem: PAIRS + 'assistrandomcomponent.png',
  radiant: PAIRS + 'doubleup_assistarmory_randomitem_radiant.png',
  artifact: PAIRS + 'doubleup_assistarmory_randomitem_ornn.png',
  xp: HEXCORE + 'tft17_carouselmarket_xp.png',
  reroll: HEXCORE + 'tft17_carouselmarket_rerolls.png',
};
export const unitIcon = cost => `${PAIRS}doubleup_assistarmory_champ_${cost}c.png`;

function addIcons(rewards) {
  for (const r of rewards) {
    if (r.contents) addIcons(r.contents);
    if (r.options) addIcons(r.options);
    if (r.icon) continue;
    const icon = r.k === 'randomUnit' ? unitIcon(r.cost) : GENERIC_ICONS[r.k];
    if (icon) r.icon = icon;
  }
}

/** Haengt die festen Symbole an alle Belohnungen der Tabellen (aendert in place). */
export function addGenericIcons(tables) {
  for (const t of tables) for (const s of t.subs) for (const row of s.rows) addIcons(row.rewards);
  return tables;
}

export function genericIconPaths() {
  return [...new Set([...Object.values(GENERIC_ICONS), ...[1, 2, 3, 4, 5].map(unitIcon)])];
}

/** Summe der Chancen je Block (Kontrollausgabe des Import-Skripts). */
export function chanceSums(tables) {
  return tables.flatMap(t => t.subs.map((s, i) => {
    const sum = s.rows.reduce((a, r) => a + (r.chance ?? 0), 0);
    return `${t.key}${t.subs.length > 1 ? '/' + (i + 1) : ''}=${Math.round(sum * 10) / 10}`;
  }));
}

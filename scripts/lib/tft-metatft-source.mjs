// Set-Daten aus MetaTFT + tactics.tools fuer Sets, die CommunityDragon nicht fuehrt.
//
// Anlass (30.11.2026): Set 19 startet am 02.12., CommunityDragon (latest und pbe)
// zeigt nur Set 18 — TFT hat seit Set 19 einen eigenen Client. Ohne Ersatz gaebe es
// kein tft-assets-19.json, der Tagestreiber wartete ewig.
//
// Was hier entsteht, hat dieselbe Form wie CommunityDragons `setData[]`-Eintrag und
// `items[]` (apiName, name, cost, traits, effects, composition, tags …), damit
// scripts/fetch-tft-assets.mjs denselben Bau-Weg nimmt: Sprachen, Aktiv-Listen,
// Augment-Pool, Schreiben. Rein (keine Netz- oder Dateizugriffe ausser ueber die
// uebergebenen Funktionen), damit es mit kleinen Beispieldaten testbar ist.
//
// Quellen und warum:
// - MetaTFT `data.metatft.com/lookups/TFTSet<N>_latest_<sprache>.json`: Units,
//   Traits, Items, Augments in 6 Sprachen, mit Match-Ids und Planner-Codes. Set-18-
//   Gegenprobe gegen das CommunityDragon-Bundle: 76/76 Planner-Codes gleich,
//   Stufen-Grenzen 35/36 gleich. Der Stand folgt MetaTFTs Testserver-Build
//   (`_metadata.release`), eine `live`-Datei gibt es nicht (403).
// - tactics.tools `ap.tft.tools/static/s<N>/*.js`: Texte mit aufgeloesten Zahlen
//   (MetaTFT liefert `<TFTCurveTable row=…/>` statt Zahlen) und die Unlock-Units.
//
// Fallen, gemessen am 30.11.2026 (Rohdaten scratchpad/s19):
// - Stufen-Farben zaehlt MetaTFT anders als CommunityDragon: 4 ist Gold, 6 ist
//   Unique (Set 18, 90 Stufen, 0 Ausnahmen) → STYLE_FROM_METATFT.
// - Match-Ids sind meist der `apiName` (Set 19: 47,8 Mio Platzierungen ueber
//   apiName, 0,96 Mio ueber assetNames), in Set 18 dagegen die assetNames
//   (`TFT18_X` kam nie vor). Regel: die Kennung mit dem Set-Praefix der Traits.
// - Kaputte Stufen: maxUnits < minUnits und doppelte minUnits (Heartsteel,
//   Pentakill, True Damage), Platzhalter minUnits 0 (Beach Pop).
// - tactics.tools schreibt Kennungen teils anders gross (`DA_Kda19` statt `DA_KDA19`).

import { newAugmentIds, ttEvidence } from './tft-tt-whitelist.mjs';
import { TRAIT_TIERS_RIOT, riotOrderTiers } from './tft-trait-tiers.mjs';

export const MT_LOCALES = Object.freeze({ en: 'en_us', de: 'de_de', ko: 'ko_kr', zh: 'zh_cn', es: 'es_es', fr: 'fr_fr' });
export const SOURCE_LANGS = Object.freeze(Object.keys(MT_LOCALES));

export const metatftLookupUrl = (set, lang, channel = 'latest') =>
  `https://data.metatft.com/lookups/TFTSet${set}_${channel}_${MT_LOCALES[lang]}.json`;
export const tacticsToolsUrl = (set, file) => `https://ap.tft.tools/static/s${set}/${file}.js`;

const MT_CDN = 'https://cdn.metatft.com/file/metatft';
// augments: nur fuer Augments ohne CommunityDragon-Bild (Set 19: 165 von 367, MetaTFT
// hatte am 30.11.2026 alle). Neben den tactics.tools-Bildern (<ApiName>.webp,
// tft-augment-icons.mjs) im selben Ordner, aber klein geschrieben und als .png.
const CDN_DIR = Object.freeze({ units: 'champions', traits: 'traits', items: 'items', augments: 'augments' });
export const EXTRA_ICON_KINDS = Object.freeze(Object.keys(CDN_DIR));

/** MetaTFT-Stufenfarbe → Bundle-Zaehlung (tft-trait-style.ts: 1 Bronze, 3 Silber, 5 Gold, 6 Prismatisch, 4 Unique). */
export const STYLE_FROM_METATFT = Object.freeze({ 1: 1, 3: 3, 4: 5, 5: 6, 6: 4 });
/** Stufen aus Textzeilen (Platzhalter bei MetaTFT): Bronze, Silber, Gold, Prismatisch. */
const STYLE_LADDER = [1, 3, 5, 6];
export const TIER_FROM_RARITY = Object.freeze({ Silver: 1, Gold: 2, Prismatic: 3 });
export const SHOP_COSTS = Object.freeze([1, 2, 3, 4, 5, 7]);
export const MIN_SHOP_UNITS = 40;

/** Pfad des eigenen Bildes, so wie er im Bundle steht. Kleinschreibung: Vercel unterscheidet. */
export function extraIconPath(kind, set, id) {
  return `/tft-extra/${kind}/${set}/${String(id).toLowerCase()}.png`;
}

/** Moegliche Adressen bei MetaTFT, in dieser Reihenfolge probieren. */
export function extraIconUrls(kind, ids) {
  return [...new Set((ids || []).filter(Boolean).map(id => `${MT_CDN}/${CDN_DIR[kind]}/${String(id).toLowerCase()}.png`))];
}

/** Liest ein `window.<name> = {...}` / `JSON.parse(\`...\`)` aus einer tactics.tools-Datei, ohne sie auszufuehren. */
export function readAssigned(src, name) {
  const text = String(src || '');
  const at = text.indexOf(`window.${name}`);
  if (at < 0) return null;
  const parse = text.indexOf('JSON.parse(`', at);
  const brace = text.indexOf('{', at);
  if (parse >= 0 && parse < brace) {
    const start = parse + 'JSON.parse(`'.length;
    const end = text.indexOf('`)', start);
    return end < 0 ? null : JSON.parse(text.slice(start, end));
  }
  let depth = 0, inStr = false, esc = false;
  for (let i = brace; i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(brace, i + 1));
  }
  return null;
}

/** Haeufigstes Praefix der Trait-Kennungen: `DA_` (Set 18/19), `TFT17_` (Set 17). */
export function setPrefixOf(traits) {
  const count = new Map();
  for (const t of traits || []) {
    const m = /^([A-Za-z]+\d*_)/.exec(t?.apiName || '');
    if (m) count.set(m[1], (count.get(m[1]) || 0) + 1);
  }
  let best = '', n = 0;
  for (const [p, c] of count) if (c > n) { best = p; n = c; }
  return best;
}

const word = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = s => String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/**
 * Stufen einer Synergie: nur minUnits ≥ 1, ohne maxUnits < minUnits, je minUnits
 * die letzte Angabe, Farben auf Bundle-Zaehlung. `unknownStyles` fuer das Protokoll.
 */
export function cleanTiers(effects) {
  const byMin = new Map();
  const unknownStyles = [];
  for (const e of effects || []) {
    if (!Number.isInteger(e?.minUnits) || e.minUnits < 1) continue;
    if (typeof e.maxUnits === 'number' && e.maxUnits < e.minUnits) continue;
    byMin.set(e.minUnits, e);
  }
  const tiers = [...byMin.values()].sort((a, b) => a.minUnits - b.minUnits).map(e => {
    const style = STYLE_FROM_METATFT[e.style];
    if (style == null) unknownStyles.push(e.style);
    return { minUnits: e.minUnits, maxUnits: e.maxUnits ?? null, style: style ?? e.style ?? 0, variables: {} };
  });
  return { tiers, unknownStyles };
}

/**
 * Zerlegt einen tactics.tools-Synergietext in Vorspann und Stufen-Zeilen.
 * Zeilen beginnen mit „(n)“, „n)“ oder „(n★)“ direkt hinter einem Tag
 * (`<row>`, `</row>`, `</bright>` …) — so faellt Fliesstext wie „(at 2)“ nicht darunter.
 */
export function parseTierRows(html) {
  const s = String(html || '').replace(/<br\s*\/?>/gi, ' ');
  const re = /(^|>)\s*\(?(\d{1,2})(?:\s*<img[^>]*>)?\)\s+/g;
  const tokens = [];
  for (const m of s.matchAll(re)) tokens.push({ start: m.index + m[1].length, end: m.index + m[0].length, n: Number(m[2]) });
  const general = clean(s.slice(0, tokens[0]?.start ?? s.length));
  const rows = tokens.map((t, i) => ({ n: t.n, text: clean(s.slice(t.end, tokens[i + 1]?.start ?? s.length)) }));
  return { general, rows };
}

/**
 * Text in CommunityDragon-Form: Vorspann, dann je Stufe „(@MinUnits@) …“ — so teilt
 * app/lib/tft-trait-desc.ts (renderTraitDesc) ihn auf. Zeilen werden ueber ihre
 * Zahl zugeordnet, nicht ueber die Reihenfolge (Heartsteel fuehrt (7) doppelt).
 * Findet eine Stufe keine Zeile, bleibt der ganze Text als Vorspann stehen.
 */
export function traitDescTemplate(html, tiers) {
  const { general, rows } = parseTierRows(html);
  // Ohne Stufen-Zeilen (Unique-Synergien) ist der ganze Text der Vorspann — kein Befund.
  if (!rows.length || !tiers?.length) return { desc: clean(html), matched: !rows.length, unused: rows.length };
  const used = new Set();
  const parts = [];
  for (const tier of tiers) {
    const i = rows.findIndex((r, j) => !used.has(j) && r.n === tier.minUnits);
    if (i < 0) return { desc: clean(html), matched: false, unused: rows.length };
    used.add(i);
    parts.push(rows[i].text);
  }
  const desc = [general, ...parts.map(p => `(@MinUnits@) ${p}`)].filter(Boolean).join(' ');
  return { desc, matched: true, unused: rows.length - used.size };
}

const fmtNum = v => String(Math.round(v * 100) / 100);

/**
 * Loest `<TFTCurveTable row="X" [column="n"] [format="percent|percentMinusOne"]/>`
 * ueber MetaTFTs `curveValues` auf. Nur Notbehelf, wenn tactics.tools keinen Text hat.
 * Bleibt ein Platzhalter offen (oder steht ein `<TFTAttribute>` drin), gibt es null:
 * lieber kein Text als einer mit Luecken („regenerate   Health every   seconds“).
 */
export function resolveCurveTags(desc, curve) {
  if (typeof desc !== 'string' || !desc.trim()) return null;
  if (/<TFTAttribute\b/i.test(desc)) return null;
  let open = false;
  const out = desc.replace(/<TFTCurveTable\b([^>]*?)\/?>/gi, (_, attrs) => {
    const attr = k => (new RegExp(`\\b${k}="([^"]*)"`).exec(attrs) || [])[1];
    const rows = curve?.[attr('row')];
    if (!Array.isArray(rows) || !rows.length) { open = true; return ''; }
    const column = attr('column');
    const picked = column != null ? rows.filter(r => String(r?.[0]) === column) : rows;
    const format = attr('format');
    const vals = [...new Set(picked.map(r => r?.[1]).filter(v => typeof v === 'number').map(v => {
      if (format === 'percent') return `${fmtNum(v * 100)}%`;
      if (format === 'percentMinusOne') return `${fmtNum((v - 1) * 100)}%`;
      return fmtNum(v);
    }))];
    if (!vals.length) { open = true; return ''; }
    return vals.join('/');
  }).replace(/\{[A-Za-z0-9_.]+\}/g, '');
  return open ? null : clean(out);
}

/** MetaTFT-Tags in CommunityDragons Woerter, die unsere Leser pruefen ('component', 'Consumable'). */
export function normalizeItemTags(tags) {
  const out = new Set((tags || []).filter(t => typeof t === 'string'));
  if (out.has('Component') || out.has('Item.Equippable.Item.Component')) out.add('component');
  if ([...out].some(t => /Consumable/.test(t))) out.add('Consumable');
  return [...out];
}

/** Kleinschreibungs-Index ueber ein tactics.tools-Sprachobjekt. */
function lowerIndex(obj) {
  const m = new Map();
  for (const [k, v] of Object.entries(obj || {})) if (typeof v === 'string') m.set(k.toLowerCase(), v);
  return m;
}
/** Unlock-Units laut tactics.tools (`unlocks` und `units[].unlock`), klein geschrieben. */
export function unlockIdsOf(ttData) {
  return new Set([
    ...Object.keys(ttData?.unlocks || {}),
    ...Object.entries(ttData?.units || {}).filter(([, v]) => v?.unlock != null).map(([k]) => k),
  ].map(k => k.toLowerCase()));
}

/**
 * Setzt `unlock: true` an Bundle-Units (auch an Kopien mit aliasOf, ueber die
 * Haupt-Kennung). Gilt fuer beide Quellen, damit das Merkmal nach der Rueckkehr
 * zu CommunityDragon nicht wegfaellt. Gibt die Zahl der markierten Haupt-Units zurueck.
 */
export function markUnlocks(champions, ids) {
  let n = 0;
  for (const [id, c] of Object.entries(champions || {})) {
    if (!c) continue;
    const hit = ids.has(id.toLowerCase()) || (c.aliasOf && ids.has(String(c.aliasOf).toLowerCase()));
    if (hit) { c.unlock = true; if (!c.aliasOf) n++; }
  }
  return n;
}

/**
 * Freischalt-Bedingungen je Haupt-Unit (Set 19: 32 Unlock-Units) aus den
 * MetaTFT-Lookups. Riot liefert in Match-V1 nichts dazu; das hier ist Spielinhalt
 * (Text + Mindeststufe), keine Statistik.
 *
 * - `level`: `unlock.levelRequired` (zweite Voraussetzung neben der Bedingung),
 *   sonst null — nie aus dem Text geraten (Rakan nennt „Level 8+“ nur im Text).
 * - `texts[lang]`: eine Zeile je Bedingung; eine Sprache mit anderer Zeilenzahl
 *   als Englisch faellt weg (die Seite nimmt dann Englisch).
 * - `keys`: Synergien, die eine Bedingung per `<img id="Icon.X"/>` nennt, als
 *   Trait-Kennung — erst ueber den Namen der Kennung, sonst ueber das Bild
 *   (Classical = DA_Virtuosos19, Bild ..._Virtuoso). Ohne eindeutigen Treffer keine.
 * - `ttUnits`: tactics.tools-Texte (en), nur zum Gegenpruefen der Zahlen
 *   (01.12.2026: Thresh 275 s bei MetaTFT, 250 s bei tactics.tools) → Warnung.
 */
export function unlockInfoOf(mt, { ttUnits = null } = {}) {
  const warnings = [];
  const info = {};
  const en = mt?.en;
  if (!en || !Array.isArray(en.units) || !Array.isArray(en.traits)) return { info, warnings: ['MetaTFT en fehlt'] };
  const prefix = setPrefixOf(en.traits);
  const mainOf = u => (u.apiName?.startsWith(prefix) ? u.apiName : (u.assetNames || []).find(n => n.startsWith(prefix)) ?? u.apiName);
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const shared = en.traits.filter(t => t?.apiName && !/Trait$/.test(t.apiName));
  const core = t => norm(t.apiName.replace(/^[A-Za-z]+_/, '').replace(/\d+.*$/, ''));
  const fileCore = t => norm(String(t.icon ?? '').split('/').pop().replace(/\.[a-z]+$/i, '').replace(/^T_TraitIcon_\d+_/i, ''));
  const keyOf = (iconId) => {
    const x = norm(iconId);
    let hits = shared.filter(t => core(t) === x);
    if (hits.length !== 1) hits = shared.filter(t => fileCore(t) === x);
    return hits.length === 1 ? hits[0].apiName : null;
  };
  const clean = s => String(s ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const byLang = {};
  for (const lang of SOURCE_LANGS) {
    const list = mt?.[lang]?.units;
    if (Array.isArray(list)) byLang[lang] = new Map(list.filter(u => u?.apiName).map(u => [u.apiName, u]));
  }
  const tt = ttUnits ? lowerIndex(ttUnits) : null;
  const numbers = s => (s.match(/\d+(?:[.,]\d+)?/g) || []).join(',');

  for (const u of en.units) {
    const conds = u?.unlock?.conditions;
    if (!Array.isArray(conds) || !conds.length) continue;
    const main = mainOf(u);
    const enTexts = conds.map(c => clean(c?.text ?? c?.description));
    if (enTexts.some(t => !t)) { warnings.push(`Unlock ${main}: Bedingung ohne Text`); continue; }
    if (conds.some(c => /<|\{/.test(String(c?.text ?? '')))) warnings.push(`Unlock ${main}: Platzhalter im Text entfernt`);
    const texts = { en: enTexts };
    for (const lang of SOURCE_LANGS) {
      if (lang === 'en') continue;
      const lc = byLang[lang]?.get(u.apiName)?.unlock?.conditions;
      const lt = Array.isArray(lc) ? lc.map(c => clean(c?.text)) : [];
      if (lt.length === enTexts.length && lt.every(Boolean)) texts[lang] = lt;
      else warnings.push(`Unlock ${main}: ${lang} fehlt oder passt nicht (${lt.length}/${enTexts.length} Zeilen)`);
    }
    const keys = [];
    for (const c of conds) {
      for (const m of String(c?.description ?? '').matchAll(/<img id="Icon\.([^"]+)"/g)) {
        const k = keyOf(m[1]);
        if (!k) warnings.push(`Unlock ${main}: Synergie-Bild ${m[1]} ohne eindeutige Synergie`);
        else if (!keys.includes(k)) keys.push(k);
      }
    }
    if (tt) {
      enTexts.forEach((t, i) => {
        const other = [u.apiName, main].map(id => tt.get(`${String(id).toLowerCase()}_unlock_${i}`)).find(Boolean);
        if (other && numbers(clean(other)) !== numbers(t)) warnings.push(`Unlock ${main}: Zahlen weichen ab — MetaTFT „${t}“, tactics.tools „${clean(other)}“`);
      });
    }
    const lvl = Number(u.unlock.levelRequired);
    info[main] = { level: Number.isInteger(lvl) && lvl > 0 ? lvl : null, texts, keys };
  }
  return { info, warnings };
}

const textOf = (index, key) => {
  const v = index?.get(String(key).toLowerCase());
  return typeof v === 'string' && v.trim() ? v : null;
};

/**
 * Baut aus den Rohdateien den CommunityDragon-foermigen Stand eines Sets.
 *
 * @param {object} p
 * @param {number} p.set
 * @param {Record<string, any>} p.mt     MetaTFT-Lookups je Sprache (en Pflicht)
 * @param {{ data: any, texts: Record<string, Record<string, any>> }} p.tt  tactics.tools
 *        data = window.data<N>, texts[lang] = { units, traits, items, augments }
 * @param {Map<string, any>} [p.cdItemsById]  CommunityDragons Items (fuer vorhandene Bilder)
 * @param {(path: string) => boolean} [p.exists]  liegt public<path> schon da?
 */
export function buildMetatftSet({ set, mt, tt, cdItemsById = new Map(), exists = () => false, addTtOnly = false, previousTraits = null }) {
  const errors = [];
  const warnings = [];
  const en = mt?.en;
  if (!en || !Array.isArray(en.units)) return { errors: ['MetaTFT en fehlt'], warnings };
  if (en._metadata?.set && en._metadata.set !== `TFTSet${set}`) errors.push(`MetaTFT-Datei ist ${en._metadata.set}, erwartet TFTSet${set}`);

  const texts = {};
  for (const lang of SOURCE_LANGS) {
    const t = tt?.texts?.[lang];
    texts[lang] = t ? { units: lowerIndex(t.units), traits: lowerIndex(t.traits), items: lowerIndex(t.items), augments: lowerIndex(t.augments) } : null;
  }
  if (!texts.en) errors.push('tactics.tools-Texte (en) fehlen');
  const ttUnits = new Map(Object.entries(tt?.data?.units || {}).map(([k, v]) => [k.toLowerCase(), { id: k, v }]));
  const ttUnlockIds = unlockIdsOf(tt?.data);

  const prefix = setPrefixOf(en.traits);
  const localName = (lang, kind, apiName, enName) => {
    const list = mt?.[lang]?.[kind];
    const hit = Array.isArray(list) ? list.find(x => x?.apiName === apiName) : null;
    return typeof hit?.name === 'string' && hit.name.trim() ? hit.name.trim() : (lang === 'en' ? enName : null);
  };

  // --- Units ----------------------------------------------------------------
  const traitsByWord = new Map(en.traits.map(t => [word(t.name), t]));
  const mainOf = u => (u.apiName?.startsWith(prefix) ? u.apiName : (u.assetNames || []).find(n => n.startsWith(prefix)) ?? u.apiName);
  const ordered = [...en.units.filter(u => u.shopUnit), ...en.units.filter(u => !u.shopUnit)];
  const taken = new Set();
  const champions = [];
  const plannerCodes = {};
  const unitIdsOf = new Map(); // Haupt-Kennung → alle Kennungen (fuer Sprachen und Bilder)
  const unitNames = {};        // Kennung → MetaTFT-apiName (Sprachdateien sind nach apiName sortiert)
  for (const u of ordered) {
    const main = mainOf(u);
    if (!main || taken.has(main)) { if (main) warnings.push(`Unit ${main} doppelt — uebersprungen`); continue; }
    taken.add(main);
    const ids = [main, ...[u.apiName, ...(u.assetNames || [])].filter(id => id && id !== main && !taken.has(id))];
    for (const id of ids) taken.add(id);
    unitIdsOf.set(main, ids);
    const ttHit = ids.map(id => ttUnits.get(id.toLowerCase())).find(Boolean)
      ?? ids.map(id => (textOf(texts.en?.units, `${id}_desc`) ? { id } : null)).find(Boolean);
    const ttId = ttHit?.id ?? main;
    const ability = {
      name: textOf(texts.en?.units, `${ttId}_ability`) ?? u.ability?.name ?? '',
      desc: textOf(texts.en?.units, `${ttId}_desc`) ?? resolveCurveTags(u.ability?.desc, u.curveValues) ?? '',
    };
    const iconPath = extraIconPath('units', set, main);
    const icon = exists(iconPath) ? iconPath : '';
    const unlock = ids.some(id => ttUnlockIds.has(id.toLowerCase()));
    const entry = {
      apiName: main, name: u.name || main, cost: u.cost ?? 0, traits: Array.isArray(u.traits) ? [...u.traits] : [],
      icon, tileIcon: icon, ability, shop: !!u.shopUnit, ...(unlock ? { unlock: true } : {}),
    };
    champions.push(entry);
    unitNames[main] = u.apiName;
    const code = typeof u.code === 'string' && /^[0-9a-f]+$/i.test(u.code) ? u.code.toLowerCase() : null;
    if (code) plannerCodes[main] = code;
    for (const alias of ids.slice(1)) {
      // Form `<Unit>_<Trait>` (Sona waehlt eine Band und bekommt deren Synergie).
      const suffix = alias.startsWith(`${u.apiName}_`) ? alias.slice(u.apiName.length + 1)
        : alias.startsWith(`${main}_`) ? alias.slice(main.length + 1) : null;
      const t = suffix ? traitsByWord.get(word(suffix)) : null;
      const member = t && (t.units || []).some(x => ids.includes(x?.unit));
      const traits = member && !entry.traits.includes(t.name) ? [...entry.traits, t.name] : entry.traits;
      champions.push({ ...entry, apiName: alias, aliasOf: main, traits });
      unitNames[alias] = u.apiName;
      if (code) plannerCodes[alias] = code;
    }
  }

  const shopUnits = champions.filter(c => c.shop && !c.aliasOf);
  if (shopUnits.length < MIN_SHOP_UNITS) errors.push(`nur ${shopUnits.length} Shop-Units (< ${MIN_SHOP_UNITS})`);
  for (const c of shopUnits) {
    if (!SHOP_COSTS.includes(c.cost)) errors.push(`Shop-Unit ${c.apiName}: Kosten ${c.cost}`);
    if (!c.traits.length) errors.push(`Shop-Unit ${c.apiName}: keine Synergie`);
    if (!plannerCodes[c.apiName]) errors.push(`Shop-Unit ${c.apiName}: kein Planner-Code`);
    if (!c.ability.desc) warnings.push(`Shop-Unit ${c.apiName}: kein Faehigkeitstext`);
  }
  // Jede Unlock-Kennung von tactics.tools muss eine Shop-Unit treffen.
  const shopIdsLower = new Set(shopUnits.flatMap(c => unitIdsOf.get(c.apiName) || []).map(id => id.toLowerCase()));
  const strayUnlocks = [...ttUnlockIds].filter(id => !shopIdsLower.has(id));
  if (strayUnlocks.length) errors.push(`Unlocks ohne Shop-Unit: ${strayUnlocks.join(', ')}`);

  // --- Traits ---------------------------------------------------------------
  const traits = [];
  const traitTemplates = {}; // apiName → tiers (fuer die Sprachfassungen)
  for (const t of en.traits) {
    const html = textOf(texts.en?.traits, `${t.apiName}_desc`);
    // Doppelte Zahlen = echte Riot-Stufen (tft-trait-tiers.mjs): Reihenfolge aus den
    // tactics.tools-Zeilen. Passen die nicht, die Stufen des letzten Bundles
    // desselben Sets (kein Flattern, kein Explorer-Vollaufbau), sonst der alte Weg.
    const ro = TRAIT_TIERS_RIOT ? riotOrderTiers(t.effects, parseTierRows(html).rows.map(r => r.n), STYLE_FROM_METATFT) : { dup: false };
    const prevTiers = previousTraits?.[t.apiName]?.tiers;
    let { tiers, unknownStyles } = ro.tiers ? ro : cleanTiers(t.effects);
    if (ro.dup && !ro.tiers) {
      if (Array.isArray(prevTiers) && prevTiers.length > tiers.length) {
        tiers = prevTiers.map(({ quest, ...x }) => ({ ...x, variables: { ...(x.variables || {}) } }));
        warnings.push(`Synergie ${t.apiName}: doppelte Stufen ohne passende tactics.tools-Zeilen — Stufen des letzten Bundles`);
      } else {
        warnings.push(`Synergie ${t.apiName}: doppelte Stufen ohne passende tactics.tools-Zeilen — nur eine Stufe je Zahl`);
      }
    }
    if (unknownStyles.length) warnings.push(`Synergie ${t.apiName}: unbekannte Stufenfarbe ${unknownStyles.join('/')}`);
    if (!tiers.length && (t.units || []).length) {
      const nums = [...new Set(parseTierRows(html).rows.map(r => r.n))].sort((a, b) => a - b);
      if (nums.length) {
        tiers = nums.map((n, i) => ({ minUnits: n, maxUnits: null, style: STYLE_LADDER[Math.min(i, STYLE_LADDER.length - 1)], variables: {} }));
        warnings.push(`Synergie ${t.apiName}: Stufen ${nums.join('/')} aus dem tactics.tools-Text (MetaTFT ohne Stufen)`);
      } else {
        errors.push(`Synergie ${t.apiName} hat Units, aber keine Stufen`);
      }
    }
    traitTemplates[t.apiName] = tiers;
    let desc;
    if (html) {
      const r = traitDescTemplate(html, tiers);
      if (!r.matched) warnings.push(`Synergie ${t.apiName}: Textzeilen passen nicht zu den Stufen ${tiers.map(x => x.minUnits).join('/')} — Text ohne Stufen`);
      desc = r.desc;
    } else {
      desc = resolveCurveTags(t.desc, t.curveValues) ?? '';
    }
    const iconPath = extraIconPath('traits', set, t.apiName);
    traits.push({ apiName: t.apiName, name: t.name || t.apiName, icon: exists(iconPath) ? iconPath : '', desc, effects: tiers });
  }

  // --- Items + Augments -----------------------------------------------------
  const isPlaceholder = icon => !icon || /missing-t\d/i.test(icon);
  const cdIcon = id => { const c = cdItemsById.get(id); return c && !isPlaceholder(c.icon) ? c.icon : null; };
  const items = [];
  const itemIds = [];
  const seenItems = new Set();
  for (const it of en.items || []) {
    if (!it?.apiName || seenItems.has(it.apiName)) continue;
    seenItems.add(it.apiName);
    const iconPath = extraIconPath('items', set, it.apiName);
    const desc = textOf(texts.en?.items, `${it.apiName}_desc`) ?? resolveCurveTags(it.desc, it.curveValues) ?? '';
    items.push({
      apiName: it.apiName, name: it.name || it.apiName, desc: clean(desc), effects: {},
      icon: exists(iconPath) ? iconPath : (cdIcon(it.apiName) ?? ''),
      composition: Array.isArray(it.composition) ? it.composition.filter(x => typeof x === 'string') : [],
      tags: normalizeItemTags(it.tags),
      associatedTraits: (it.associatedTraits || []).filter(x => typeof x === 'string'),
    });
    itemIds.push(it.apiName);
  }
  // Items, die nur tactics.tools fuehrt (Set 19: Item Remover, Reforger, Champion
  // Duplicator … — MetaTFT fuehrt sie nicht). Name und Text aus tactics.tools, Bild,
  // Bauteile und Merkmale aus CDragons Eintrag gleicher Kennung.
  if (addTtOnly) {
    const have = new Set([...seenItems].map(x => x.toLowerCase()));
    for (const id of Object.keys(tt?.data?.items || {})) {
      if (have.has(id.toLowerCase())) continue;
      const name = textOf(texts.en?.items, id);
      if (!name) continue;
      const cd = cdItemsById.get(id);
      const iconPath = extraIconPath('items', set, id);
      items.push({
        apiName: id, name, desc: clean(textOf(texts.en?.items, `${id}_desc`) ?? ''), effects: {},
        icon: exists(iconPath) ? iconPath : (cdIcon(id) ?? ''),
        composition: Array.isArray(cd?.composition) ? cd.composition.filter(x => typeof x === 'string') : [],
        tags: normalizeItemTags(cd?.tags),
        associatedTraits: (cd?.associatedTraits || []).filter(x => typeof x === 'string'),
      });
      itemIds.push(id);
      seenItems.add(id);
    }
  }
  for (const it of items) {
    const unknown = it.composition.filter(c => !seenItems.has(c) && !cdItemsById.has(c));
    if (unknown.length) warnings.push(`Item ${it.apiName}: unbekannte Bauteile ${unknown.join(', ')}`);
  }
  const augments = new Map();
  const augmentTiers = {};
  for (const a of en.augments || []) {
    if (!a?.apiName || augments.has(a.apiName)) continue;
    const name = textOf(texts.en?.augments, a.apiName) ?? a.name ?? a.apiName;
    const desc = textOf(texts.en?.augments, `${a.apiName}_desc`) ?? resolveCurveTags(a.desc, a.curveValues) ?? '';
    const ownAug = extraIconPath('augments', set, a.apiName);
    augments.set(a.apiName, {
      apiName: a.apiName, name, desc: clean(desc), effects: {},
      icon: cdIcon(a.apiName) ?? (exists(ownAug) ? ownAug : ''),
      associatedTraits: (a.associatedTraits || []).filter(x => typeof x === 'string'),
    });
    const tier = TIER_FROM_RARITY[a.rarity];
    if (tier) augmentTiers[a.apiName] = tier;
  }
  // Augments, die nur tactics.tools fuehrt (tft-tt-whitelist.mjs). Set 19: MetaTFT fuehrt
  // mehrere Augments unter einer Kennung (DA_GainGold = 3 Augments) und noch die
  // Testserver-Kennungen (DA_VIPAccess statt DA_BlindBox). Name, Text und Stufe aus
  // tactics.tools; das Bild setzt fetch-tft-assets.mjs aus der Familie.
  let ttOnlyAugments = 0;
  if (addTtOnly) {
    const ev = ttEvidence(tt?.data);
    if (ev.augmentsOk) {
      const { ids, unknownCase } = newAugmentIds(ev, augments.keys());
      if (unknownCase.length) warnings.push(`Augments nur bei tactics.tools, Schreibweise geraten (AUGMENT_ID_CASE ergaenzen): ${unknownCase.join(', ')}`);
      for (const id of ids) {
        const name = textOf(texts.en?.augments, id);
        if (!name) { warnings.push(`Augment ${id}: tactics.tools ohne Namen — uebergangen`); continue; }
        const ownAug = extraIconPath('augments', set, id);
        augments.set(id, {
          apiName: id, name, desc: clean(textOf(texts.en?.augments, `${id}_desc`) ?? ''), effects: {},
          icon: exists(ownAug) ? ownAug : '',
          associatedTraits: [],
          ttOnly: true,
        });
        const rank = ev.augments.get(id.toLowerCase())?.rank;
        if (rank) augmentTiers[id] = rank;
        ttOnlyAugments++;
      }
    }
  }
  if (items.length < 50) errors.push(`nur ${items.length} Items`);
  if (augments.size < 100) errors.push(`nur ${augments.size} Augments`);

  // --- Sprachen (Form wie CommunityDragon: localeItems je Sprache, setData je Sprache)
  const localeItems = {};
  const localeSets = {};
  for (const lang of SOURCE_LANGS) {
    const tx = texts[lang];
    const m = new Map();
    for (const it of items) {
      // MetaTFT traegt teils den englischen Namen in anderen Sprachen (Set 19: Hullcrusher).
      const mtName = localName(lang, 'items', it.apiName, it.name);
      const ttName = lang === 'en' ? null : textOf(tx?.items, it.apiName);
      const name = ttName && (!mtName || mtName === it.name) ? ttName : (mtName ?? ttName);
      const d = textOf(tx?.items, `${it.apiName}_desc`);
      m.set(it.apiName, { apiName: it.apiName, name: name ?? '', desc: d ? clean(d) : (lang === 'en' ? it.desc : ''), effects: {} });
    }
    for (const a of augments.values()) {
      // tactics.tools setzt bei einzelnen Namen einen Schlusspunkt (Set 19 de: „Du erhältst 28 Gold.“);
      // mit Punkt hielte buildAugmentI18n den Namen fuer einen Satz und setzte die Kennung ein.
      const ttName = textOf(tx?.augments, a.apiName);
      const name = (typeof ttName === 'string' && /^[^.]*\.$/.test(ttName.trim()) ? ttName.trim().slice(0, -1) : ttName) ?? localName(lang, 'augments', a.apiName, a.name);
      const d = textOf(tx?.augments, `${a.apiName}_desc`);
      m.set(a.apiName, { apiName: a.apiName, name: name ?? '', desc: d ? clean(d) : (lang === 'en' ? a.desc : ''), effects: {} });
    }
    localeItems[lang] = m;
    localeSets[lang] = [{
      number: set,
      mutator: `TFTSet${set}`,
      champions: champions.map(c => ({ apiName: c.apiName, name: localName(lang, 'units', unitNames[c.apiName], c.name) ?? '' })),
      traits: en.traits.map(t => {
        const html = textOf(tx?.traits, `${t.apiName}_desc`);
        const r = html ? traitDescTemplate(html, traitTemplates[t.apiName]) : null;
        return { apiName: t.apiName, name: localName(lang, 'traits', t.apiName, t.name) ?? '', desc: r?.desc ?? '' };
      }),
    }];
  }

  // --- Bilder, die noch fehlen ----------------------------------------------
  const iconFiles = [];
  for (const c of champions) {
    if (c.aliasOf) continue;
    const path = extraIconPath('units', set, c.apiName);
    if (!exists(path)) iconFiles.push({ kind: 'units', id: c.apiName, path, urls: extraIconUrls('units', unitIdsOf.get(c.apiName)) });
  }
  for (const t of traits) {
    const path = extraIconPath('traits', set, t.apiName);
    if (!exists(path)) iconFiles.push({ kind: 'traits', id: t.apiName, path, urls: extraIconUrls('traits', [t.apiName]) });
  }
  for (const it of items) {
    if (cdIcon(it.apiName)) continue;
    const path = extraIconPath('items', set, it.apiName);
    if (!exists(path)) iconFiles.push({ kind: 'items', id: it.apiName, path, urls: extraIconUrls('items', [it.apiName]) });
  }
  for (const a of augments.values()) {
    if (a.ttOnly || cdIcon(a.apiName)) continue;
    const path = extraIconPath('augments', set, a.apiName);
    if (!exists(path)) iconFiles.push({ kind: 'augments', id: a.apiName, path, urls: extraIconUrls('augments', [a.apiName]) });
  }

  const active = {
    number: set,
    mutator: `TFTSet${set}`,
    name: en._metadata?.setName || `Set ${set}`,
    champions,
    traits,
    items: itemIds,
    augments: [...augments.keys()],
  };
  return {
    active, items, augments, augmentTiers, localeItems, localeSets, plannerCodes, iconFiles,
    release: en._metadata?.release ?? null,
    generated: en._metadata?.generated ?? null,
    counts: {
      units: champions.filter(c => !c.aliasOf).length, aliases: champions.filter(c => c.aliasOf).length,
      shop: shopUnits.length, unlocks: shopUnits.filter(c => c.unlock).length,
      traits: traits.length, items: items.length, augments: augments.size, ttOnlyAugments,
    },
    errors, warnings,
  };
}

/**
 * Laedt die Rohdateien. `fetchJson`/`fetchText` werfen bei Fehlern.
 * en ist Pflicht (MetaTFT und tactics.tools); fehlt eine andere Sprache, steht sie
 * in `missing` — der Aufrufer entscheidet (STRICT_LOCALES).
 */
export async function loadMetatftSource(set, { fetchJson, fetchText, channel = 'latest' }) {
  const mt = {};
  const missing = [];
  const texts = {};
  await Promise.all(SOURCE_LANGS.map(async (lang) => {
    try { mt[lang] = await fetchJson(metatftLookupUrl(set, lang, channel)); }
    catch (e) { if (lang === 'en') throw e; missing.push(`MetaTFT ${lang}: ${e.message}`); }
    try {
      const src = await fetchText(tacticsToolsUrl(set, lang));
      texts[lang] = {
        units: readAssigned(src, `s${set}Unitsi18n`),
        traits: readAssigned(src, `s${set}Traitsi18n`),
        items: readAssigned(src, `s${set}Itemsi18n`),
        augments: readAssigned(src, `s${set}Augmentsi18n`),
      };
      if (!texts[lang].units || !texts[lang].traits) throw new Error('Format unbekannt');
    } catch (e) {
      if (lang === 'en') throw e;
      delete texts[lang];
      missing.push(`tactics.tools ${lang}: ${e.message}`);
    }
  }));
  const data = readAssigned(await fetchText(tacticsToolsUrl(set, 'data')), `data${set}`);
  if (!data?.units) throw new Error(`tactics.tools data${set} ohne Units`);
  return { mt, tt: { data, texts }, missing };
}

/**
 * Laedt fehlende Bilder (MetaTFT-CDN) nach public<path>. Wirft nicht; was fehlt,
 * steht in `failed` und bleibt ohne Bild.
 */
export async function fetchMissingExtraIcons(iconFiles, { fetchImpl = fetch, root = 'public', write, minBytes = 512, log = console.log } = {}) {
  const result = { written: [], failed: [] };
  for (const f of iconFiles || []) {
    let buf = null;
    for (const url of f.urls) {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
        if (!res.ok || !/^image\//.test(res.headers.get('content-type') || '')) continue;
        const b = Buffer.from(await res.arrayBuffer());
        if (b.length >= minBytes && b[0] === 0x89 && b[1] === 0x50) { buf = b; break; } // PNG-Signatur
      } catch { /* naechste Adresse */ }
    }
    if (buf) { write(`${root}${f.path}`, buf); result.written.push(f.path); }
    else result.failed.push(`${f.kind}:${f.id}`);
  }
  log(`       eigene Bilder: ${result.written.length} geladen, ${result.failed.length} nicht gefunden${result.failed.length ? ` (${result.failed.slice(0, 12).join(', ')}${result.failed.length > 12 ? ' …' : ''})` : ''}`);
  return result;
}

const ROUND = /^\d-\d$/;

/**
 * Runden fuer aktive Augments, die tactics.tools (noch) nicht fuehrt — neu im Patch, z. B.
 * „100% Chance of Slay“ in 19.2 (MetaTFT `rounds: ["3-2"]`). Nur Lueckenfueller: schon
 * belegte Kennungen und Kopien (aliasOf) bleiben unberuehrt. Rueckgabe: gefuellte Kennungen.
 */
export function fillStagesFromMetatft(stages, mtAugments, bundle) {
  const byId = new Map((mtAugments || []).filter(a => a?.apiName).map(a => [a.apiName, a]));
  const filled = [];
  for (const id of bundle?.active?.augments || []) {
    if (stages[id] || bundle.augments?.[id]?.aliasOf) continue;
    const rounds = [...new Set((byId.get(id)?.rounds || []).filter(r => ROUND.test(r)))].sort();
    if (!rounds.length) continue;
    stages[id] = rounds;
    filled.push(id);
  }
  return filled;
}

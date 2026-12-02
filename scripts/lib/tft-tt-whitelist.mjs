// Was es im laufenden Set wirklich gibt: tactics.tools (`ap.tft.tools/static/s<N>/data.js`)
// als Beleg fuer die Aktiv-Listen von Augments und Items.
//
// Anlass (02.12.2026, Set 19): Unsere Quelle MetaTFT lieferte zum Start den Stand des
// Testservers (`rls-19.1…pbe`). Folge im Bundle: 15 Set-18-Augments, die nicht mehr
// angeboten werden (Bronze For Life, Loaded Dice …), 5 neue fehlten, 11 trugen eine
// andere Kennung als bei tactics.tools/lolchess (DA_VIPAccess statt DA_BlindBox),
// Sniper's Focus stand in der Item-Liste, 5 Verbrauchsgegenstaende fehlten.
// tactics.tools fuehrte 357 Augments / 154 Items; in 40 KR-Spielen mit Set 19 kamen
// 120 Items vor, alle bei tactics.tools.
//
// Die 5 fehlenden Augments: MetaTFT fuehrt mehrere Augments unter einer Kennung
// (DA_GainGold = „Gain 21 Gold“, „Gain 28 Gold“, „Knowledge Download II“), der Bau
// behaelt je Kennung nur einen.
//
// Bisheriger Filter (fetch-tft-assets.mjs) liess alles durch, was eine Stufe hatte ODER
// das Set-Praefix trug: Set 18 und 19 heissen beide `DA_`, und MetaTFTs Seltenheit gab
// jedem Augment eine Stufe. Hier sind Beleg (gibt es) und Stufe (Silber/Gold/Prisma)
// getrennt.
//
// Rein: keine Netz- oder Dateizugriffe, damit es mit kleinen Beispieldaten testbar ist.
// Notschalter: TFT_TT_WHITELIST=0 (fetch-tft-assets.mjs) — dann gilt der alte Filter.

/** Unter dieser Zahl gilt die tactics.tools-Datei als kaputt oder fremd: kein Filter. */
export const TT_MIN_AUGMENTS = 150;
export const TT_MIN_ITEMS = 100;
/** Anteil der letzten aktiven Liste desselben Sets, den tactics.tools belegen muss. */
export const TT_MIN_COVERAGE = 0.9;

/** tactics.tools `picks` = [2-1, 3-2, 4-2]. */
export const STAGE_ROUNDS = Object.freeze(['2-1', '3-2', '4-2']);

/**
 * Schreibweise fuer Kennungen, die nur tactics.tools kennt (dort alles klein).
 * Quelle: lolchess und op.gg-Tierliste 19.1, beide gleich (geprueft 02.12.2026).
 * Fuehrt MetaTFT oder CommunityDragon die Kennung selbst, gewinnt deren Schreibweise
 * (newAugmentIds legt dann nichts an).
 */
export const AUGMENT_ID_CASE = Object.freeze(Object.fromEntries([
  'DA_BlindBox', 'DA_BlindBoxPlus', 'DA_BlindBoxPlusPlus', 'DA_BlindBoxII', 'DA_BlindBoxIIPlus',
  'DA_StrangeDuet', 'DA_StrangeDuetII', 'DA_StrangeDuetIII', 'DA_KeepingTempo',
  'DA_KnowledgeDownloadI', 'DA_KnowledgeDownloadII', 'DA_BundleOShroomsGold', 'DA_BundleOShroomsSilver',
  'DA_CritQuintessencePlus', 'DA_FeelingLuckyPlus', 'DA_GainGoldPlus',
].map(id => [id.toLowerCase(), id])));

/**
 * Items, die Spieler im Spiel halten, die tactics.tools aber nicht auflistet
 * (Belohnungen von Synergien und Augments). Je Set.
 */
export const MECHANIC_ITEMS_BY_SET = Object.freeze({
  19: Object.freeze([
    'DA_ScissorSalvager',                       // Gwen-Belohnung (lolchess)
    'TFT_Consumable_ChampionDuplicator_I',      // Tiny Duplicator (K/DA, Hyperpop; tftflow + tftips)
    'DA_Heartsteel19_PrismaticQuestItem',       // Prisma-Aufgaben (Notes 19.1), liegen auf der Unit
    'DA_IonicSpark19_PrismaticQuestItem',
    'DA_KDA19_PrismaticQuestItem',
    'DA_Pentakill19_PrismaticQuestItem',
    'DA_TrueDamage19_PrismaticQuestItem',
    'TFT19_Heartsteel19_Selector1',             // Heartsteel-Auswahl; Kennung nur MetaTFT
    'TFT19_Heartsteel19_Selector2',
    'TFT19_MundoUnique_Contract',               // Record Contract; Kennung nur MetaTFT
  ]),
});

/**
 * Namen fuer Mechanik-Items, die weder MetaTFT noch tactics.tools fuehrt. Quelle:
 * CommunityDragon latest `cdragon/tft/<sprache>.json`, abgerufen 02.12.2026 (im
 * Ersatzquellen-Lauf werden diese Dateien nicht geladen, je ~24 MB).
 */
export const MECHANIC_ITEM_NAMES = Object.freeze({
  TFT_Consumable_ChampionDuplicator_I: Object.freeze({
    de: 'Winziger Champion-Duplikator', ko: '소형 챔피언 복제기', zh: '微型英雄复制器',
    es: 'Duplicador de campeón chiquitín', fr: 'Duplicateur de champion riquiqui',
  }),
});

const lower = s => String(s).toLowerCase();

/**
 * Beleg aus tactics.tools-data<N>. Augments zaehlen nur mit mindestens einer Runde
 * (Set 19: DA_19_PyramidScheme_Level2–8 sind interne Stufen, nie angeboten).
 * `augmentsOk`/`itemsOk` = gross genug, um zu filtern.
 */
export function ttEvidence(ttData) {
  const augments = new Map();
  for (const [id, a] of Object.entries(ttData?.augments || {})) {
    const picks = Array.isArray(a?.picks) ? a.picks : [];
    if (!picks.some(Boolean)) continue;
    augments.set(lower(id), {
      rank: [1, 2, 3].includes(a?.rank) ? a.rank : null,
      stages: STAGE_ROUNDS.filter((_, i) => picks[i]),
    });
  }
  const items = new Set(Object.keys(ttData?.items || {}).map(lower));
  return {
    augments,
    items,
    augmentsOk: augments.size >= TT_MIN_AUGMENTS,
    itemsOk: items.size >= TT_MIN_ITEMS,
  };
}

/**
 * Deckt tactics.tools die letzte aktive Liste desselben Sets genug ab? Schutz gegen eine
 * halb gelieferte Datei: der Tageslauf committet das Bundle ohne Schrumpf-Riegel.
 * Ohne letzte Liste (neues Set) gilt nur die Mindestzahl.
 */
export function coversPrevious(evidenceSet, previousIds, min = TT_MIN_COVERAGE) {
  const prev = [...(previousIds || [])];
  if (!prev.length) return { ok: true, share: 1 };
  const hit = prev.filter(id => evidenceSet.has(lower(id))).length;
  const share = hit / prev.length;
  return { ok: share >= min, share };
}

/**
 * Kennungen, die tactics.tools belegt, die es unter keiner Schreibweise schon gibt.
 * Rueckgabe in Original-Schreibweise (AUGMENT_ID_CASE); unbekannte bekommen
 * `DA_` + Rest klein und landen in `unknownCase` (laute Warnung beim Bau).
 */
export function newAugmentIds(evidence, existingIds) {
  const have = new Set([...existingIds].map(lower));
  const ids = [];
  const unknownCase = [];
  for (const low of evidence.augments.keys()) {
    if (have.has(low)) continue;
    const known = AUGMENT_ID_CASE[low];
    if (known) { ids.push(known); continue; }
    const guess = low.startsWith('da_') ? `DA_${low.slice(3)}` : low;
    ids.push(guess);
    unknownCase.push(guess);
  }
  return { ids: ids.sort(), unknownCase };
}

/** Kleinschreibung → Kennung, wie sie im Bundle steht. */
export function caseIndex(ids) {
  const m = new Map();
  for (const id of ids) if (!m.has(lower(id))) m.set(lower(id), id);
  return m;
}

/** Stufe aus tactics.tools je Bundle-Kennung (nur belegte). */
export function ttTiers(evidence, bundleIds) {
  const out = {};
  for (const id of bundleIds) {
    const e = evidence.augments.get(lower(id));
    if (e?.rank) out[id] = e.rank;
  }
  return out;
}

/**
 * Aktive Augments: belegt, oder Kopie (aliasOf) eines belegten — Kopien bleiben aktiv
 * wie in Set 18, die Liste ueberspringt sie ohnehin.
 */
export function filterAugmentsByEvidence(activeIds, augments, evidence) {
  return activeIds.filter(id => {
    if (evidence.augments.has(lower(id))) return true;
    const src = augments?.[id]?.aliasOf;
    return !!src && evidence.augments.has(lower(src));
  });
}

/**
 * Aktive Items: belegt bei tactics.tools, in Spieldaten gesehen, Ausnahme des Sets
 * oder Item-Kopie. Belegte Items, die die Rohliste nicht nennt, kommen dazu, wenn es
 * fuer sie einen Eintrag gibt (Set 19: die 5 Verbrauchsgegenstaende).
 */
export function activeItemsByEvidence({ rawActive, items, evidence, played = new Set(), exceptions = [], aliases = [] }) {
  const byLower = caseIndex(Object.keys(items || {}));
  const candidates = new Set(rawActive);
  for (const low of evidence.items) {
    const id = byLower.get(low);
    if (id) candidates.add(id);
  }
  for (const id of [...exceptions, ...aliases]) if (items?.[id]) candidates.add(id);
  const keep = new Set([...exceptions, ...aliases]);
  return [...candidates]
    .filter(id => evidence.items.has(lower(id)) || played.has(id) || keep.has(id))
    .sort();
}

// Alte Augment-Kennungen als Kopie markieren (bis 02.12.2026 in fetch-tft-assets.mjs).
// Riot fuehrte in Set 18 viele Augments doppelt: unter der alten Kennung (TFT_Augment_*,
// TFT9_Augment_* …) und unter der neuen mit Set-Praefix (DA_*), gleicher Name, gleiche
// Stufe. Gemessen 2026-10-07: 435 aktive Eintraege, aber nur 253 Namen.
// Regel: Gruppe = gleicher englischer Name (ohne Gross/Klein). Gibt es darin GENAU EINEN
// aktuellen Eintrag, bekommt jeder andere mit gleicher Stufe `aliasOf: <aktuelle Kennung>`.
// Zwei aktuelle Eintraege mit gleichem Namen (Beast Within Nidalee/Sivir, Nesting Dolls
// Plus/PlusPlus) sind verschiedene Augments und werden nie zusammengelegt.
// Der Eintrag selbst bleibt im Bundle, damit alte Links und alte Matches weiter einen
// Namen finden; Listen ueberspringen `aliasOf`.
//
// `isCurrent`: Set-Praefix (String, Set 18: `DA_`) oder Funktion (Set 19: tactics.tools-
// Beleg — Set 18 und 19 tragen beide `DA_`). Leerer String: nichts passiert.
// `pairBySuffix` (Set 19): bei mehreren aktuellen Eintraegen gleichen Namens paart die
// Endung — DA_VIPAccessPlus → DA_BlindBoxPlus, DA_VIPAccessIIPlus → DA_BlindBoxIIPlus
// (MetaTFT fuehrt die Testserver-Kennung, tactics.tools/lolchess die neue). Nur bei genau
// einem Partner mit gleicher Endung und Stufe.
// Gibt die Zahl der markierten Eintraege zurueck.
const ID_SUFFIX = /((?:III|II|I)?(?:PlusPlus|Plus)?)$/;

export function markAugmentAliases(augments, isCurrent, { pairBySuffix = false } = {}) {
  if (!isCurrent || !augments) return 0;
  const current = typeof isCurrent === 'function' ? isCurrent : id => id.startsWith(isCurrent);
  const groups = new Map();
  for (const [id, a] of Object.entries(augments)) {
    // Schreibweise weicht ab: „Patience Is A Virtue“ (DA_*), „Patience is a Virtue“ (alt).
    const name = String(a?.i18n?.en?.name || a?.name || '').trim().toLowerCase();
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(id);
  }
  const suffixOf = id => id.match(ID_SUFFIX)?.[1] ?? '';
  let marked = 0;
  for (const ids of groups.values()) {
    const cur = ids.filter(id => current(id));
    if (cur.length === 0) continue;
    for (const id of ids) {
      if (current(id)) continue;
      let target = null;
      if (cur.length === 1) target = cur[0];
      else if (pairBySuffix) {
        const same = cur.filter(c => suffixOf(c) === suffixOf(id));
        if (same.length === 1) target = same[0];
      }
      if (!target || augments[id].tier !== augments[target].tier) continue;
      augments[id].aliasOf = target;
      marked++;
    }
  }
  return marked;
}

const FAMILY_SUFFIX = /(PlusPlus|Plus|III|II|I|Silver|Gold|Prismatic)$/;

/**
 * Bild fuer belegte Augments ohne eigenes Bild (Set 19: der MetaTFT-Bildserver kennt
 * die 16 neuen Kennungen nicht). Erst die Kopie derselben Augments (aliasOf auf die
 * neue Kennung), dann die Familien-Basis ohne Endung (DA_GainGoldPlus → DA_GainGold).
 * Gibt die Zahl der gesetzten Bilder zurueck.
 */
export function fillAugmentIconsFromFamily(augments, ids, hasIcon) {
  const byLower = caseIndex(Object.keys(augments || {}));
  let filled = 0;
  for (const id of ids) {
    const a = augments[id];
    if (!a || a.aliasOf || hasIcon(a.icon)) continue;
    let icon = null;
    for (const b of Object.values(augments)) {
      if (b?.aliasOf === id && hasIcon(b.icon)) { icon = b.icon; break; }
    }
    let stem = id;
    while (!icon && FAMILY_SUFFIX.test(stem)) {
      stem = stem.replace(FAMILY_SUFFIX, '');
      const base = augments[byLower.get(lower(stem))];
      if (base && base !== a && hasIcon(base.icon)) icon = base.icon;
    }
    if (icon) { a.icon = icon; filled++; }
  }
  return filled;
}

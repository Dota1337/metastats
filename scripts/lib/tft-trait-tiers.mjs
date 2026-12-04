// Trait-Stufen wie im Spiel (04.12.2026, Plan .claude/plan-archive/…-trait-stufen-riot.md).
//
// Riot fuehrt Stufen mit derselben Unit-Zahl (Set 19: Heartsteel 7 Gold + 7
// Prismatisch, Pentakill 7/7, True Damage A-Seite 3/5/5 + B-Seite 3/5/5).
// Die Prismatisch-Stufe dieser Synergien gibt es nur ueber ein Quest-Augment.
// Leser nach POSITION (Riots tier_current) brauchen die volle Liste in Riots
// Reihenfolge; Leser nach UNIT-ZAHL duerfen Quest-Stufen nie waehlen und
// bleiben im ersten Abschnitt (app/lib/tft-cdragon.ts activeTierByCount).
//
// Felder je Stufe (optional, fehlen sie, gilt das alte Verhalten):
//   section  1-basiert, nur wenn die Synergie mindestens zwei Abschnitte hat
//   quest    true = nur ueber ein Quest-Augment erreichbar
// Notschalter: TFT_TRAIT_TIERS_RIOT=0 (Bau wie vor dem 04.12.2026).

export const TRAIT_TIERS_RIOT = process.env.TFT_TRAIT_TIERS_RIOT !== '0';

// Quest-Augment: Riot Data Dragon `description`, Rueckfall Bundle-Text.
export const QUEST_RE = /Prismatic Quest/i;
// Bundle-Farbe Prismatisch (1/3/4/5/6-Zaehlung, app/lib/tft-trait-style.ts).
export const STYLE_PRISMATIC = 6;

/** Abschnitt je Stufe: neu, wenn die Unit-Zahl sinkt. Setzt `section` nur bei
 *  mindestens zwei Abschnitten, sonst bleiben die Stufen unveraendert. */
export function withSections(tiers) {
  let section = 1;
  const secs = tiers.map((t, i) => {
    if (i > 0 && t.minUnits < tiers[i - 1].minUnits) section++;
    return section;
  });
  if (section < 2) return tiers;
  return tiers.map((t, i) => ({ ...t, section: secs[i] }));
}

const hasDup = (nums) => new Set(nums).size !== nums.length;
const multiset = (nums) => [...nums].sort((a, b) => a - b).join(',');

/**
 * MetaTFT-Stufen in Riots Reihenfolge. MetaTFT liefert alle Stufen, aber stabil
 * nach minUnits sortiert und mit kaputten maxUnits (Heartsteel [7,6,Gold]).
 * Nur fuer Synergien mit doppelten Zahlen: die Reihenfolge kommt aus den
 * tactics.tools-Zeilen (`rowNums`, gleiche Zahlen-Multimenge Pflicht), je Zahl
 * werden die MetaTFT-Eintraege in ihrer Reihenfolge verbraucht — so bekommt
 * jede Stelle Riots Farbe. maxUnits < minUnits → null.
 *
 * Rueckgabe: { dup:false } ohne Doppel (Aufrufer bleibt beim alten Weg),
 * { dup:true, tiers:null } wenn die Zeilen nicht passen, sonst
 * { dup:true, tiers, unknownStyles }.
 */
export function riotOrderTiers(effects, rowNums, styleMap) {
  const valid = (effects || []).filter(e => Number.isInteger(e?.minUnits) && e.minUnits >= 1);
  const nums = valid.map(e => e.minUnits);
  if (!hasDup(nums)) return { dup: false };
  if (!rowNums?.length || multiset(nums) !== multiset(rowNums)) return { dup: true, tiers: null };
  const queues = new Map();
  for (const e of valid) {
    if (!queues.has(e.minUnits)) queues.set(e.minUnits, []);
    queues.get(e.minUnits).push(e);
  }
  const unknownStyles = [];
  const tiers = rowNums.map(n => {
    const e = queues.get(n).shift();
    const style = styleMap[e.style];
    if (style == null) unknownStyles.push(e.style);
    return {
      minUnits: n,
      maxUnits: typeof e.maxUnits === 'number' && e.maxUnits >= n ? e.maxUnits : null,
      style: style ?? e.style ?? 0,
      variables: {},
    };
  });
  return { dup: true, tiers: withSections(tiers), unknownStyles };
}

/**
 * Synergien mit Quest-Augment. Ein Augment zaehlt, wenn es genau eine Synergie
 * bindet (`augments[id].traits`) und sein Text „Prismatic Quest" nennt — Riot
 * Data Dragon (`ddAugments`, Schluessel = Augment-Kennung) zuerst, sonst der
 * Bundle-Text. Rueckgabe Map traitId → 'riot' | 'bundle-text'.
 */
export function questTraitIds(augments, ddAugments = null) {
  const dd = new Map(Object.entries(ddAugments || {}).map(([id, a]) => [id.toLowerCase(), a]));
  const out = new Map();
  for (const [id, a] of Object.entries(augments || {})) {
    const tr = Array.isArray(a?.traits) ? a.traits : [];
    if (tr.length !== 1) continue;
    const riot = dd.get(id.toLowerCase());
    const src = riot ? (QUEST_RE.test(String(riot.description || '')) ? 'riot' : null)
      : (QUEST_RE.test(String(a.desc || '')) ? 'bundle-text' : null);
    if (!src) continue;
    if (out.get(tr[0]) !== 'riot') out.set(tr[0], src);
  }
  return out;
}

/** Setzt `quest: true` an den Prismatisch-Stufen der Quest-Synergien (vorher
 *  alle quest-Felder weg). Rueckgabe: markierte Stufen und Quest-Synergien
 *  ohne Prismatisch-Stufe (Warnung). */
export function markQuestTiers(traits, questIds) {
  let marked = 0;
  const withoutTier = [];
  for (const [id, tr] of Object.entries(traits || {})) {
    const tiers = tr?.tiers;
    if (!Array.isArray(tiers)) continue;
    for (const t of tiers) delete t.quest;
    if (!questIds.has(id)) continue;
    let n = 0;
    for (const t of tiers) if (t.style === STYLE_PRISMATIC) { t.quest = true; n++; }
    if (n) marked += n; else withoutTier.push(id);
  }
  return { marked, withoutTier };
}

/** Letzte Stufe desselben Abschnitts je Stufe (1-basiert), nur fuer
 *  Synergien mit Abschnitten: { DA_TrueDamage19: [3,3,3,6,6,6] }. Der
 *  Explorer-Filter „ab Stufe l" endet dort (explorer-query.mjs traitCond). */
export function sectionEnds(traits) {
  const out = {};
  for (const [id, tr] of Object.entries(traits || {})) {
    const tiers = tr?.tiers || [];
    if (!tiers.some(t => (t.section ?? 1) > 1)) continue;
    out[id] = tiers.map((t, i) => {
      let j = i;
      while (j + 1 < tiers.length && (tiers[j + 1].section ?? 1) === (t.section ?? 1)) j++;
      return j + 1;
    });
  }
  return out;
}

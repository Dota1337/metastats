// Texte der Loot-Tabellen (/tft/tools/tables): Bedingungen, Box-Ueberschriften,
// Beschriftung einer Zeile und Volltext einer Belohnung. Reine Funktionen ohne
// React, damit die Seite (TablesView.tsx) und die Companion-Huelle
// (/api/companion/v1/tables, Texte fertig je Sprache) dieselben Saetze bauen.
// `t` liefert den Text eines Schluessels aus i18n-tables.ts in der Sprache des
// Aufrufers, `nameOf` den uebersetzten Item-/Unit-/Synergie-Namen zur Kennung.
import type { TablesKey } from './i18n-tables';
import type { LootCond, LootReward, LootSub } from './tft-loot-tables';

export type LootT = (key: TablesKey) => string;
export type LootNamer = (api: string | undefined, fallback: string) => string;

const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

function subLabel(sub: LootSub, t: LootT, nameOf: LootNamer): string | null {
  const l = sub.label;
  if (!l) return null;
  if (l.t === 'booster') return `${nameOf(l.api, l.name)} · ${t('tft.tables.stage')} ${l.stage}`;
  return condText(l, t);
}

function condText(c: LootCond, t: LootT): string {
  switch (c.t) {
    case 'traits': return fill(t('tft.tables.traits'), { n: c.n });
    case 'face': return fill(t('tft.tables.face'), { n: c.n });
    case 'sum': return fill(t('tft.tables.sum'), { v: c.v });
    case 'combo': return c.v;
    case 'stage': {
      const stage = `${t('tft.tables.stage')} ${c.n}${c.plus ? '+' : ''}`;
      return c.and ? `${stage} · ${condText(c.and, t)}` : stage;
    }
    case 'value': return fill(t(c.crit ? 'tft.tables.valueCrit' : 'tft.tables.value'), { v: c.v });
    case 'term': return fill(t(`tft.tables.term.${c.term}` as TablesKey), { n: c.n ?? '', v: c.v ?? '' });
  }
}

// Leben und Taktiker-Item haben kein passendes Symbol; sie stehen nur in der Beschriftung.
const hasTile = (r: LootReward) => r.k === 'specialEgg' || r.k === 'unknown' || r.k === 'choice' || !!r.icon;

// Kurze Beschriftung wie bei LBB: gleiche Belohnungen zusammengezaehlt,
// zufaellige Einheiten nur mit Kosten („3× 1-Kosten").
function rowLabel(rewards: LootReward[], t: LootT, nameOf: LootNamer): string {
  const groups = new Map<string, LootReward>();
  rewards.forEach((r, i) => {
    const key = r.k === 'specialEgg' || r.k === 'choice' || r.k === 'note' ? `${r.k}${i}` : [r.k, r.cost, r.stars, r.api, r.v, r.trait, r.unique].join('|');
    const g = groups.get(key);
    if (g) g.n = (g.n ?? 1) + (r.n ?? 1);
    else groups.set(key, { ...r });
  });
  return [...groups.values()].map(r => r.k === 'randomUnit'
    ? distinct(r, withN(r.n, (r.stars && r.stars > 1 ? '★'.repeat(r.stars) + ' ' : '') + fill(t('tft.tables.costShort'), { c: r.cost ?? 1 }) + traitSuffix(r, nameOf)), t)
    : r.k === 'specialEgg' ? `${rewardText(r, t, nameOf)}: ${rowLabel(r.contents ?? [], t, nameOf)}`
    : rewardText(r, t, nameOf)).join(' + ');
}

const withN = (n: number | undefined, s: string) => (n && n > 1 ? `${n}× ${s}` : s);
// „(verschiedene)“ nur, wenn es mehrere sind — bei einem ist es ohne Bedeutung.
const distinct = (r: LootReward, s: string, t: LootT) => (r.unique && (r.n ?? 1) > 1 ? `${s} (${t('tft.tables.distinct')})` : s);
const traitSuffix = (r: LootReward, nameOf: LootNamer) => (r.trait ? ` · ${nameOf(r.trait, r.name ?? r.trait)}` : '');

// Volltext einer Belohnung: Beschriftung neben den Symbolen und Tooltip am Symbol.
function rewardText(r: LootReward, t: LootT, nameOf: LootNamer): string {
  switch (r.k) {
    case 'gold': return `${r.n ?? 1} ${t('tft.tables.gold')}`;
    case 'goldRange': return `${r.v} ${t('tft.tables.gold')}`;
    case 'xp': return `${r.n ?? 1} XP`;
    case 'reroll': return `${r.n ?? 1} ${t('tft.tables.rerolls')}`;
    case 'hp': return fill(t('tft.tables.hp'), { v: r.v ?? '' });
    case 'randomUnit': return distinct(r, withN(r.n, fill(t('tft.tables.randomUnit'), { c: r.cost ?? 1 }) + traitSuffix(r, nameOf)), t);
    case 'lootOrb': return withN(r.n, t(`tft.tables.orb.${r.v}` as TablesKey));
    case 'champion':
    case 'item': return withN(r.n, nameOf(r.api, r.name ?? ''));
    case 'specialEgg': return fill(t('tft.tables.specialEgg'), { n: r.turns ?? 0 });
    case 'unknown': return withN(r.n, '?');
    case 'choice': return (r.options ?? [])
      .map(o => (o.chance != null ? `${o.chance} %: ` : '') + rewardText(o, t, nameOf))
      .join(` ${t('tft.tables.or')} `);
    case 'note': return fill(t(`tft.tables.note.${r.note}` as TablesKey), r.vars ?? {});
    default: return distinct(r, withN(r.n, t(`tft.tables.r.${r.k}` as TablesKey)), t);
  }
}

/** Rand einer Belohnungs-Kachel: Kosten bei Champions, Gold bei Radiant-Items. */
export function lootTileBorder(r: LootReward): { cost: number } | 'gold' | null {
  if (r.k === 'champion') return { cost: r.cost ?? 1 };
  return r.k === 'item' && /Radiant/.test(r.api ?? '') ? 'gold' : null;
}

/** Zahl unten rechts auf der Kachel („×?" bei Gold-Spannen, sonst ×n ab 2). */
export function lootTileCount(r: LootReward): string | null {
  return r.k === 'goldRange' ? '×?' : r.n && r.n > 1 ? `×${r.n}` : null;
}

export {
  fill as lootFill, condText as lootCondText, subLabel as lootSubLabel, hasTile as lootHasTile,
  rowLabel as lootRowLabel, rewardText as lootRewardText,
};

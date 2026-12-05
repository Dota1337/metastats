// Inhalt der Karte „Fähigkeit | Werte" der Unit-Seite ohne React: Formen,
// gezeigte Form, Sternknoepfe, Werte je Zelle (fertig formatiert) und Kuerzel
// der Symbole im Text. Aus UnitAbilityCard.tsx / ability-parts.tsx
// herausgezogen, Regeln unveraendert — die Companion-Huelle (units?list=2&id=)
// liefert damit dieselbe Karte.
import { tftIconUrl, tftTraitDisplayName, tftTraitLabelByName, type TftAssetsBundle } from './tft-cdragon';
import type { Lang } from './lang-path';
import { unitDisplayStats, type AbilitySeg, type UnitDisplayStats, type UnitInfoFile } from './tft-unit-info';

/** Basis und Formen einer Unit (Lux): Knoepfe = [baseId, ...forms], leer = keine Formen. */
export function abilityForms(info: UnitInfoFile, unitId: string): { baseId: string; forms: string[] } {
  const base = info.units[unitId];
  const baseId = base?.formOf ?? unitId;
  return { baseId, forms: info.units[baseId]?.forms ?? [] };
}

/** Gezeigte Form: die gewaehlte, wenn es sie in der Datei gibt, sonst die Unit selbst. */
export function abilityShownId(info: UnitInfoFile, unitId: string, form: string): string {
  return info.units[form] ? form : unitId;
}

/** Werte ohne falsche Zahlen: 0 = fehlt, Mana nur bei Mana-Rolle, Angriffsschaden
 *  je Stern aus Riots Kurve (unitDisplayStats, tft-unit-info.ts). Form ohne eigene
 *  Werte nimmt die der Basis. */
export function abilityStats(info: UnitInfoFile, baseId: string, shownId: string): UnitDisplayStats | null {
  const entry = info.units[shownId]!;
  return unitDisplayStats(entry.stats ? entry : (info.units[baseId] ?? entry), info);
}

/** 4★ nur, wenn der Text Werte fuer vier Stufen hat (z. B. Veigar 175/265/395/670). */
export function abilityStarCount(lines: AbilitySeg[][]): number {
  return Math.max(3, ...lines.flat().map(s => (s.k === 'stars' ? s.values.length : 0)));
}

/** Synergie-Symbol eines Form-Knopfs (nicht die Basis): erste Synergie ohne UniqueTrait. */
export function abilityFormTrait(assets: TftAssetsBundle | null, id: string, baseId: string): string | null {
  return id === baseId ? null : (assets?.champions[id]?.traits || []).find(tr => !/UniqueTrait/i.test(tr)) ?? null;
}

/** Knopf einer Form: Symbol und Titel (Synergie-Name, sonst die Beschriftung). */
export function abilityFormButton(assets: TftAssetsBundle | null, id: string, baseId: string, label: string, lang: Lang): { icon: string | null; title: string } {
  const trait = abilityFormTrait(assets, id, baseId);
  const icon = trait ? tftIconUrl(assets, assets?.traits[trait]?.icon) : null;
  const title = trait ? (tftTraitLabelByName(assets, tftTraitDisplayName(assets, trait, lang), lang) || label) : label;
  return { icon, title };
}

// ─── Werte-Reiter ───────────────────────────────────────────────────────────

/** Schluessel einer Werte-Zelle: tft.stat.<key>, `range` = tft.unit.range. */
export type UnitStatKey = 'scaleHealth' | 'scaleMana' | 'scaleAD' | 'scaleAS' | 'scaleArmor' | 'scaleMR' | 'scaleCrit' | 'scaleCritMult' | 'range';

/** Werte je Stern (`values`) oder ein fester Text; fehlt beides, zeigt die Karte die Zelle nicht. */
export interface UnitStatCell { key: UnitStatKey; values: number[] | null; text: string | null }

/** Die neun Zellen in der Reihenfolge der Karte. */
export function unitStatCells(stats: UnitDisplayStats): UnitStatCell[] {
  return [
    { key: 'scaleHealth', values: stats.hp, text: null },
    { key: 'scaleMana', values: null, text: stats.mana ? `${stats.mana.start}/${stats.mana.max}` : null },
    { key: 'scaleAD', values: stats.ad, text: null },
    { key: 'scaleAS', values: null, text: stats.attackSpeed != null ? stats.attackSpeed.toFixed(2).replace(/0$/, '') : null },
    { key: 'scaleArmor', values: null, text: stats.armor != null ? String(stats.armor) : null },
    { key: 'scaleMR', values: null, text: stats.magicResist != null ? String(stats.magicResist) : null },
    { key: 'scaleCrit', values: null, text: stats.critChance != null ? `${Math.round(stats.critChance * 100)}%` : null },
    { key: 'scaleCritMult', values: null, text: stats.critMultiplier != null ? `${Math.round(stats.critMultiplier * 100)}%` : null },
    { key: 'range', values: null, text: stats.range != null ? String(stats.range) : null },
  ];
}

/** Wert je Stern wie auf der Karte: Zahlen mit deutschem Tausenderpunkt. */
export function starValueText(v: string | number): string {
  return typeof v === 'number' ? v.toLocaleString('de-DE') : v;
}

// Symbole im Text (%i:scaleAP%): kurzes Kürzel.
const ICON_SHORT: Record<string, string> = {
  scaleAP: 'AP', scaleAD: 'AD', scaleHealth: 'HP', scaleAS: 'AS', scaleDA: 'DA', scaleArmor: 'AR', scaleMR: 'MR',
};

export function abilityIconShort(icon: string): string {
  return ICON_SHORT[icon] ?? icon.replace(/^scale/, '');
}

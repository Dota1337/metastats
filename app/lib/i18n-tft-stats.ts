// Werte-Namen der Items (tft.stat.<Symbol>), Schluessel = Symbol %i:<key>.
//
// Reine Datei ohne React: i18n-dict.ts bindet sie ein, die Companion-Huelle
// lookups?v=2 schreibt damit die Werte-Zeile eines Items fertig je Sprache.

const t6 = (de: string, en: string, ko: string, zh: string, es: string, fr: string) => ({ de, en, ko, zh, es, fr });

export const TFT_STAT_TRANSLATIONS = {
  // Werte-Namen der Item-Infokarte (Comp-Builder), Schluessel = Symbol %i:<key>%
  'tft.stat.scaleAD': t6('AD', 'AD', 'AD', 'AD', 'AD', 'AD'),
  'tft.stat.scaleAP': t6('AP', 'AP', 'AP', 'AP', 'AP', 'AP'),
  'tft.stat.scaleAS': t6('Angriffstempo', 'Attack Speed', '공격 속도', '攻击速度', 'Velocidad de ataque', 'Vitesse d’attaque'),
  'tft.stat.scaleArmor': t6('Rüstung', 'Armor', '방어력', '护甲', 'Armadura', 'Armure'),
  'tft.stat.scaleMR': t6('Magieresistenz', 'Magic Resist', '마법 저항력', '魔法抗性', 'Resistencia mágica', 'Résistance magique'),
  'tft.stat.scaleHealth': t6('Leben', 'Health', '체력', '生命值', 'Vida', 'PV'),
  'tft.stat.scaleMana': t6('Mana', 'Mana', '마나', '法力值', 'Maná', 'Mana'),
  'tft.stat.TFTManaRegen': t6('Mana-Regeneration', 'Mana Regen', '마나 재생', '法力回复', 'Regeneración de maná', 'Régénération de mana'),
  'tft.stat.scaleCrit': t6('Kritische Trefferchance', 'Crit Chance', '치명타 확률', '暴击几率', 'Prob. de crítico', 'Chances de coup critique'),
  'tft.stat.scaleCritMult': t6('Kritischer Schaden', 'Crit Damage', '치명타 피해', '暴击伤害', 'Daño crítico', 'Dégâts critiques'),
  'tft.stat.scaleDA': t6('Schadensverstärkung', 'Damage Amp', '피해 증폭', '伤害增幅', 'Amplificación de daño', 'Amplification des dégâts'),
  'tft.stat.scaleDR': t6('Haltbarkeit', 'Durability', '내구력', '耐久', 'Durabilidad', 'Durabilité'),
  'tft.stat.scaleSV': t6('Omnivampirismus', 'Omnivamp', '모든 피해 흡혈', '全能吸血', 'Omnivampirismo', 'Omnivampirisme'),
};

/** Bezeichnung wie ItemStatLine: tft.stat.<key>, unbekannt → Schluessel ohne „scale". */
export function tftStatLabel(key: string, lang: 'de' | 'en' | 'ko' | 'zh' | 'es' | 'fr'): string {
  const e = (TFT_STAT_TRANSLATIONS as Record<string, Record<string, string>>)[`tft.stat.${key}`];
  return e?.[lang] || e?.en || key.replace(/^scale/, '');
}

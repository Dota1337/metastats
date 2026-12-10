// Texte der Faehigkeits-Karte der Unit-Seite (UnitAbilityCard), die auch die
// Companion-Huelle units?list=2&id= fertig je Sprache liefert.
//
// Reine Datei ohne React: i18n-dict.ts bindet sie ein (wie i18n-tft-stats.ts).

const t6 = (de: string, en: string, ko: string, zh: string, es: string, fr: string) => ({ de, en, ko, zh, es, fr });

export const TFT_UNIT_CARD_TRANSLATIONS = {
  'tft.unit.formDefault': t6('Standard', 'Default', '기본', '默认', 'Predeterminada', 'Par défaut'),
  'tft.unit.range': t6('Reichweite', 'Range', '사거리', '射程', 'Alcance', 'Portée'),
};

/** Text in der Sprache, sonst Englisch. */
export function tftUnitCardLabel(key: keyof typeof TFT_UNIT_CARD_TRANSLATIONS, lang: 'de' | 'en' | 'ko' | 'zh' | 'es' | 'fr'): string {
  const e = TFT_UNIT_CARD_TRANSLATIONS[key];
  return e[lang] || e.en;
}

import { LANGS } from './lang-path';
import { findChampion, findItem, type LocalizedNames, type TftAssetsBundle } from './tft-cdragon';

export interface LootTableNames {
  byApi: Record<string, LocalizedNames>;
}

// Die Tabellen-Ueberschriften sind Augments: deren Uebersetzung liegt in i18n, nicht in names.
function augmentNames(bundle: TftAssetsBundle, api: string): LocalizedNames | undefined {
  const augment = bundle.augments?.[api];
  if (!augment?.i18n) return undefined;
  const names: LocalizedNames = {};
  for (const lang of LANGS) {
    const name = augment.i18n[lang]?.name;
    if (lang !== 'en' && name && name !== augment.name) names[lang] = name;
  }
  return Object.keys(names).length ? names : undefined;
}

/**
 * Uebersetzungen nur fuer die Kennungen, die in den Tabellen wirklich vorkommen
 * (`api` an Tabellen und Belohnungen, `trait` an zufaelligen Champions einer Synergie).
 * Die Seite bekommt damit die Namen im ersten HTML und laedt kein ganzes Bundle.
 * Alle Sprachen, weil der Sprachwechsel im Browser ohne neue Serverantwort geht.
 */
export function lootTableNames(loot: unknown, bundle: TftAssetsBundle | null): LootTableNames {
  const byApi: Record<string, LocalizedNames> = {};
  if (!bundle) return { byApi };
  const add = (api: unknown) => {
    if (typeof api !== 'string' || byApi[api]) return;
    const names = (findItem(bundle, api) ?? findChampion(bundle, api))?.names
      ?? augmentNames(bundle, api)
      ?? bundle.traits?.[api]?.names;
    if (names) byApi[api] = names;
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== 'object') return;
    add((value as { api?: unknown }).api);
    add((value as { trait?: unknown }).trait);
    Object.values(value).forEach(walk);
  };
  walk(loot);
  return { byApi };
}

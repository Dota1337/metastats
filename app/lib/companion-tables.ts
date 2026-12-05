// Loot-Tabellen fuer die Overwolf-App (/api/companion/v1/tables): dieselben
// Tabellen wie /tft/tools/tables, Texte am Server fertig in einer Sprache
// (tft-loot-text.ts, gleiche Funktionen wie die Seite). Die App zeigt nur an.
// Augment-Reiter faellt weg (Plan Phase 2: keine Augment-Flaechen in der App).
import { TABLES_TRANSLATIONS, type TablesKey } from './i18n-tables';
import type { Lang } from './lang-path';
import { tftGameAssetUrl, tftLabel } from './tft-cdragon';
import type { LootTableNames } from './tft-loot-names';
import type { LootReward, LootTablesData } from './tft-loot-tables';
import {
  lootCondText, lootHasTile, lootRewardText, lootRowLabel, lootSubLabel, lootTileBorder, lootTileCount,
  type LootNamer, type LootT,
} from './tft-loot-text';
import { absoluteUrl, COMPANION_API_VERSION } from './companion-api';
import type { CompanionLootTile, CompanionTablesResponse } from './companion-types';

/** Wie t() der Seite (i18n.tsx): Sprache, sonst Englisch, sonst der Schluessel. */
export function tablesT(lang: Lang): LootT {
  return (key: TablesKey) => {
    const e = TABLES_TRANSLATIONS[key] as Record<Lang, string> | undefined;
    return e?.[lang] || e?.en || key;
  };
}

const TINT: Partial<Record<LootReward['k'], 'full' | 'emblem'>> = { fullItem: 'full', emblem: 'emblem' };

function tileOf(r: LootReward, t: LootT, nameOf: LootNamer): CompanionLootTile | null {
  const text = lootRewardText(r, t, nameOf);
  if (r.k === 'specialEgg') {
    return { kind: 'egg', text, tiles: (r.contents ?? []).map(x => tileOf(x, t, nameOf)).filter(x => x != null) };
  }
  if (r.k === 'choice') {
    return { kind: 'choice', text, tiles: (r.options ?? []).filter(lootHasTile).map(x => tileOf(x, t, nameOf)).filter(x => x != null) };
  }
  if (!lootHasTile(r)) return null;
  const tile: CompanionLootTile = { kind: 'icon', text, icon: r.icon ? absoluteUrl(tftGameAssetUrl(r.icon)) : null };
  const edge = lootTileBorder(r);
  if (edge === 'gold') tile.gold = true;
  else if (edge) tile.cost = edge.cost;
  if (r.icon && TINT[r.k]) tile.tint = TINT[r.k];
  if (r.stars && r.stars > 1) tile.stars = r.stars;
  const count = lootTileCount(r);
  if (count) tile.count = count;
  return tile;
}

export function companionTables(loot: LootTablesData, names: LootTableNames, lang: Lang): CompanionTablesResponse {
  const t = tablesT(lang);
  const nameOf: LootNamer = (api, fallback) => tftLabel({ name: fallback, names: api ? names.byApi[api] : undefined }, lang);
  return {
    v: COMPANION_API_VERSION,
    set: loot.set,
    lang,
    fetchedAt: loot.fetchedAt,
    sourceLabel: t('tft.tables.source'),
    sources: loot.sources,
    sections: loot.sections.filter(s => s.key !== 'augments').map(s => ({
      key: s.key,
      label: t(`tft.tables.section.${s.key}` as TablesKey),
      tables: s.tables.map(tb => ({
        key: tb.key,
        name: tb.nameKey ? t(`tft.tables.${tb.nameKey}` as TablesKey) : nameOf(tb.api, tb.name),
        icon: tb.icon ? absoluteUrl(tftGameAssetUrl(tb.icon)) : null,
        badges: [
          ...(tb.stage ? [`${t('tft.tables.stage')} ${tb.stage}`] : []),
          `${t('tft.tables.patch')} ${tb.patch}`,
        ],
        subs: tb.subs.map(sub => ({
          label: lootSubLabel(sub, t, nameOf),
          rows: sub.rows.map(row => ({
            cond: row.cond ? lootCondText(row.cond, t) : null,
            chance: row.chance,
            label: lootRowLabel(row.rewards, t, nameOf),
            tiles: row.rewards.map(r => tileOf(r, t, nameOf)).filter(x => x != null),
          })),
        })),
      })),
    })),
  };
}

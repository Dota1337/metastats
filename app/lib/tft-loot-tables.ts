// Loot-Tabellen fuer /tft/tools/tables.
//
// Die Daten stehen als statische Dateien in public/ (erzeugt von
// scripts/import-tft-tables.mjs) und aendern sich hoechstens einmal pro Patch —
// deshalb keine Datenbank. Quelle Set 18: Little Buddy Bot; Set 19: tftflow und
// tftips, nur Tabellen, die zwei Quellen gleich angeben.
//
// Diese Datei liest mit `fs` und gehoert ausschliesslich in Server-Components.
// Ob die Seite fuer das laufende Set erscheint, entscheidet der Merker in
// tft-tables-gate.ts (Menue + 404); fehlt die Datei trotzdem, kommt null zurueck.
//
// Coven und Wisps (Set 18) sind seit 02.12.2026 weg: Set 19 kennt beide nicht.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CURRENT_SET } from './current-set';

export type LootRewardKind =
  | 'gold' | 'xp' | 'reroll' | 'randomUnit' | 'champion' | 'item'
  | 'component' | 'fullItem' | 'radiant' | 'emblem' | 'artifact' | 'tacticianItem'
  | 'sameComponent' | 'uniqueComponents' | 'hp' | 'goldRange' | 'specialEgg' | 'unknown'
  | 'choice' | 'note' | 'lootOrb';

export interface LootReward {
  k: LootRewardKind;
  n?: number;
  api?: string;
  name?: string;
  icon?: string;          // CDragon-Spielpfad oder eigener /public-Pfad, Aufloesung ueber tftGameAssetUrl
  cost?: number | null;
  stars?: number;
  v?: number | string;
  turns?: number;
  contents?: LootReward[];
  // Zufaelliger Champion dieser Synergie (Kennung, Set 19 Collab / True Damage).
  trait?: string;
  // Mehrere ohne Doppelte ("3 verschiedene fertige Items").
  unique?: boolean;
  // choice: genau eine der Belohnungen, je mit `chance` (fehlt sie: Auswahl).
  options?: LootReward[];
  chance?: number;
  // note: Text aus i18n `tft.tables.note.<note>`, Platzhalter aus `vars`.
  note?: string;
  vars?: Record<string, string | number>;
}

// `term`: Spielbegriff aus i18n `tft.tables.term.<term>` mit Platzhaltern {n} / {v}
// (Set 19: Bling-Schwellen, Twisted-Fate-Haende, Seraphines Stufen).
export type LootCond =
  | { t: 'traits'; n: number }
  | { t: 'face'; n: number }
  | { t: 'sum'; v: string }
  | { t: 'combo'; v: string }
  | { t: 'stage'; n: number; plus?: boolean; and?: LootCond }
  | { t: 'value'; v: number; crit?: boolean }
  | { t: 'term'; term: string; n?: number; v?: number | string };

export interface LootRow {
  chance: number | null;
  cond?: LootCond;
  rewards: LootReward[];
}

// Box-Ueberschrift: Booster-Pack (Set 18) oder eine Bedingung wie in der Zeile
// (Set 19: „Stage 2“, „30–59 Bling“, Twisted-Fate-Haende …), Text ueber condText.
export type LootSubLabel =
  | { t: 'booster'; api: string; name: string; stage: number }
  | LootCond;

export interface LootSub {
  label?: LootSubLabel;
  rows: LootRow[];
}

export interface LootTable {
  key: string;
  // Augment oder Synergie, nach der die Tabelle heisst (Name + Bild aus dem Bundle).
  api?: string;
  name: string;
  // Ohne Kennung (Beutekugeln, Monster): Name aus i18n `tft.tables.<nameKey>`.
  nameKey?: string;
  icon?: string;
  patch: string;
  stage?: string;
  subs: LootSub[];
}

export type LootSectionKey = 'augments' | 'traits' | 'orbs' | 'encounters';

export interface LootSection {
  key: LootSectionKey;
  tables: LootTable[];
}

export interface LootSource {
  name: string;
  url: string;
}

/** Was die Seite bekommt — gleich fuer beide Dateiformate. */
export interface LootTablesData {
  set: number;
  sources: LootSource[];
  fetchedAt: string;
  sections: LootSection[];
}

// Format 1 (Set 18): eine Liste plus Coven. Coven zeigt die Seite nicht mehr.
interface LootTablesFileV1 {
  set: number;
  source: LootSource;
  fetchedAt: string;
  tables: LootTable[];
  coven?: unknown;
}

// Format 2 (ab Set 19): Abschnitte = Reiter der Seite, mehrere Quellen.
interface LootTablesFileV2 {
  version: 2;
  set: number;
  sources: LootSource[];
  fetchedAt: string;
  sections: LootSection[];
}

export function normalizeLootTables(f: LootTablesFileV1 | LootTablesFileV2): LootTablesData {
  if ('sections' in f && Array.isArray(f.sections)) {
    return { set: f.set, sources: f.sources ?? [], fetchedAt: f.fetchedAt, sections: f.sections.filter(s => s.tables?.length) };
  }
  if ('tables' in f && Array.isArray(f.tables)) {
    return { set: f.set, sources: f.source ? [f.source] : [], fetchedAt: f.fetchedAt, sections: f.tables.length ? [{ key: 'augments', tables: f.tables }] : [] };
  }
  throw new Error('Loot-Tabellen: unbekanntes Dateiformat');
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(resolve(process.cwd(), 'public', file), 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw e; // kaputte Datei soll laut scheitern, nicht still leer bleiben
  }
}

export function readLootTables(): LootTablesData | null {
  const f = readJson<LootTablesFileV1 | LootTablesFileV2>(`tft-loot-tables-${CURRENT_SET}.json`);
  return f ? normalizeLootTables(f) : null;
}

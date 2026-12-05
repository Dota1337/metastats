// Antwort-Formen von /api/companion/v1/*, ohne Abhaengigkeiten.
//
// Eigene Datei, weil die Overwolf-App (apps/overwolf-app) sie direkt
// einbindet: companion-api.ts zieht next/server nach, das es in der App nicht
// gibt. Beide Seiten lesen so dieselbe Definition.

export const COMPANION_API_VERSION = 1;

export interface CompanionCompUnit {
  id: string;
  items?: string[];    // nur an Item-Traegern, wie auf /tft/comps; fehlt = keine
  star3?: true;
}

/** Reihenfolge der Tier-Buchstaben in der App, beste zuerst. D bleibt fuer
 *  einen Rueckweg der Seite auf die alte Skala. */
export const COMPANION_TIER_ORDER: readonly string[] = ['S+', 'S', 'A', 'B', 'C', 'D'];

export interface CompanionComp {
  key: string;         // Familien-Schluessel <trait>__<carry>
  slug: string;        // Detailseite auf metastats.gg
  name: string;        // „Trait · Carry & Carry"
  trait: string;
  carries: string[];
  itemCarriers: string[];
  tier: string | null; // S+/S/A/B/C (mit ?tiers=2, sonst S+ als S), null unter der Mindest-Spielzahl
  avg: number | null;
  top4: number | null;
  win: number | null;
  pick: number | null;
  games: number;
  traitLevel: number;  // Trait-Stufe der gezeigten Variante (Zahl im Key, nicht Spieler-Stufe)
  avgLevel: number | null; // Spieler-Stufe am Spielende im Schnitt
  units: CompanionCompUnit[];
  /** Alle <trait>__<carry>, die in dieser Comp zusammengelegt sind (Anker zuerst). */
  members?: string[];
  /** Matchups gegen andere Comps der Liste (Schluessel = deren key): nur klare (ab 100
   *  Vergleichen, Abstand zu 50 % ueber der Unsicherheit); alter Rueckweg ab 30 Spielen. */
  vs?: Record<string, CompanionVs>;
  /** Reroll-Comp: auf `level` bleiben, bis `targets` 3 Sterne haben (ab 0.6). */
  reroll?: { level: number; targets: string[] };
  /** Early-Game-Boards vorhanden (MetaTFT-Comp mit passendem Brett, ab 0.6). */
  hasEarly?: true;
  /** MetaTFT-Comp mit Anleitung, dieselbe Zuordnung wie die Comp-Seite; fehlt = keine. */
  guideId?: string;
  /** Ab 0.9 (?list=2): Kosten der Comp wie die Kosten-Knoepfe der Seite (familyCost), null = unbekannt. */
  cost?: number | null;
  /**
   * Ab 0.9 (?list=2): gezeigte Variante je Sortierung, nur die Felder, die von der
   * Standard-Variante (Ø) abweichen. Die Seite zeigt bei „Top 4" die Variante mit
   * der besten Top-4-Rate (buildCompFamilies); die App sortiert selbst.
   */
  bySort?: Partial<Record<CompanionListSort, { [K in CompanionVariantField]?: CompanionComp[K] | null } & {
    /** Ab 0.10: Doppel je Sortierung (Brett + Item-Traeger der gezeigten Variante entscheiden); [] = keins. */
    dupOf?: string[] | null;
  }>>;
  /** Ab 0.9 (?list=2): Comps mit besserem Ø, als deren Doppel diese gilt (Uebersicht, dedupeByCarry). */
  dupOf?: string[];
  /** Ab 0.10 (?list=2): Reihenfolge, in der die Uebersicht Doppel behaelt (Ø, dann Spiele; dedupeRank). */
  dupRank?: number;
  /**
   * Ab 0.10 (?list=2): Familien-Schluessel fuer das Δ zum Vorpatch (compDeltaKeysOf),
   * nur wenn ungleich [key]: `dk` klassisch gezaehlt, `dkc` je Katalog-Comp.
   */
  dk?: string[];
  dkc?: string[];
}

/** Felder, die von der gezeigten Variante abhaengen (alles andere sind Familienwerte). */
export const COMPANION_VARIANT_FIELDS = ['units', 'slug', 'name', 'carries', 'itemCarriers', 'traitLevel', 'avgLevel', 'reroll', 'guideId', 'hasEarly'] as const;
export type CompanionVariantField = typeof COMPANION_VARIANT_FIELDS[number];

/**
 * Ab 0.10: Δ zum Vorpatch (/api/companion/v1/delta?entity=&bucket=&region=), getrennt von
 * den Listen geladen. Patch immer `current`. `pair` null = kein Vergleich (Set-Start, zu
 * junger Patch, Items in west/asia); `pending` = Zahlen der Box fehlen noch.
 */
export interface CompanionDeltaPair { patch: string; prev: string }
export interface CompanionDeltaSide {
  pair: CompanionDeltaPair | null;
  pending?: true;
  /** Units/Items: je Schluessel [Δ Ø-Platz (jetzt − vorher, roh) oder null unter 150 Spielen, 1 = NEU]. */
  rows?: Record<string, [number | null, 0 | 1]>;
  /** Comps: Seiten je Familien-Schluessel (familyDeltaFromSums ueber dk/dkc der Comp). */
  assign?: 'classic' | 'catalog';
  sums?: Record<string, [number, number, number, number]>;
}
export interface CompanionDeltaResponse {
  v: number;
  entity: 'unit' | 'item' | 'comp';
  /** Units/Items: das eine Paar der Seite. Comps: die Liste (Vorpatch, sonst Haupt-Patch). */
  list: CompanionDeltaSide;
  /** Nur Comps: Kacheln der Uebersicht, immer gegen den Vorpatch; fehlt = wie `list`. */
  tiles?: CompanionDeltaSide;
}

/** Sortierungen der Comp-Liste wie /tft/comps (ohne Trend). Die Sortierung waehlt auch die gezeigte Variante. */
export const COMPANION_LIST_SORTS = ['avg', 'top4', 'win', 'pick', 'games'] as const;
export type CompanionListSort = typeof COMPANION_LIST_SORTS[number];

export interface CompanionCompsResponse {
  v: number;
  set: number | null;
  patch: string | null;
  /** `patch` = gewaehlter Patch (current/previous/„19.1b“), nur mit ?list=2. */
  filters: { region: string; bucket: string; days: number; patch?: string };
  generatedAt: string;
  comps: CompanionComp[];
  /** 2 = Tier-Skala S+–C nach Ø (Abruf mit ?tiers=2, seit 20.10.2026). */
  tierScale?: 2;
  /** Geladene MetaTFT-Datei; null = keine fuer das laufende Set. */
  guides?: { set: number; clusterId: number | null; fetchedAt: string } | null;
  /** Ab 0.9 (?list=2): ALLE Comps des Filters statt der Top 40, sortiert nach Ø wie die Seite. */
  full?: true;
  /** Ab 0.9 (?list=2): Patch-Auswahl wie die Seite (aktuell, uebersprungene Kurz-Patches, Vorpatch). */
  patchOptions?: Array<{ value: string; patch: string }>;
  /** Ab 0.9 (?list=2): Raenge und Regionen der Filterleiste, dieselben Listen wie die Seite. */
  filterOptions?: { buckets: string[]; regions: Array<{ value: string; label?: string }> };
  /** Ab 0.10 (?list=2): je Unlock-Unit bis 3 Comps (Schluessel aus `comps`) wie /tft/unlocks; fehlt = keine. */
  unlockComps?: Record<string, string[]>;
}

/** Ab 0.9: Matchups der 40 meistgespielten Comps eines Filters (?list=2&part=vs), erst beim Oeffnen einer Comp. */
export interface CompanionCompsVsResponse {
  v: number;
  vs: Record<string, Record<string, CompanionVs>>;
}

export interface CompanionLookups {
  v: number;
  set: number;
  /** `lock` ab v=2: Schloss auf der Kachel wie die Seite (showUnlockLock). */
  champions: Record<string, { name: string; cost: number; icon: string | null; traits: string[]; lock?: true }>;
  /** `kind` ab v=2: Art wie die Items-Seite (itemKindOf). */
  items: Record<string, { name: string; icon: string | null; recipe?: [string, string]; component?: true; kind?: CompanionItemListRow['kind'] }>;
  traits: Record<string, { name: string; icon: string | null }>;
  shopOdds: Record<number, [number, number, number, number, number]>;
  bagSize: Record<number, number>;
  /** Elderwood-Pflanzen, nur mit ?plants=1 (ab App 0.8.4). Namen je Sprache. */
  plants?: Record<string, { names: Record<'de' | 'en' | 'ko' | 'zh' | 'es' | 'fr', string>; icon: string | null }>;
  /** Ab v=2 (App 0.10): Sprache der Texte unten. */
  lang?: string;
  /** Ab v=2: welche Reiter der Server gerade bedient. */
  features?: CompanionFeatures;
  /** Ab v=2: Text des Item-Fensters in `lang` (Beschreibung + Werte mit fertiger Bezeichnung). */
  itemTexts?: Record<string, { desc: string; stats: Array<{ value: string; label: string }> }>;
  /** Ab v=2: Unlock-Units — Mindeststufe, genannte Synergien (Filter), Bedingungen in `lang` (eine Zeile je Bedingung). */
  unlocks?: Record<string, { level: number | null; keys: string[]; texts: string[] }>;
}

/** Ab lookups?v=2: Reiter an/aus (Schalter auf dem Server). */
export interface CompanionFeatures {
  units: boolean;
  items: boolean;
  unlocks: boolean;
  tables: boolean;
  build: boolean;
  unitBuilds: boolean;
}

/** Ab 0.10 (units?list=2 → unlocks): Unlock-Unit wie /tft/unlocks, Werte ueber alle Formen. */
export interface CompanionUnlockRow {
  id: string;
  cost: number;
  games: number;
  avg: number | null;
  top4: number | null;
  pick: number | null;
  /** Gleicher Name zweimal (Akali): englischer Synergie-Name. */
  twin?: string;
}

export interface CompanionMatch {
  id: string;
  at: number;          // Spielende, ms
  queue: number | null;
  placement: number;
  level: number | null;
  /** `style` in Riots Match-Zaehlung (nicht Bundle), siehe app/lib/tft-trait-style.ts. */
  traits: Array<{ id: string; units: number; style: number }>;
  units: Array<{ id: string; star: number; items: string[] }>;
  /** Alle 8 Spieler der Lobby, nach Platz (ab 0.5). */
  lobby?: CompanionLobbyPlayer[];
}

export interface CompanionPlayerResponse {
  v: number;
  region: string;
  player: { name: string; puuid: string; icon: number | null; level: number | null }; // icon = Riot-Profilbild-Nummer
  ranked: { tier: string | null; rank: string | null; lp: number | null; wins: number; losses: number } | null;
  matches: CompanionMatch[];
  /** Startwert fuer die naechste Seite, null = keine weiteren Spiele (ab 0.5). */
  nextStart?: number | null;
}

// ---------------------------------------------------------------------------
// Ab Companion 0.5: Units, Items, Comp-Detail, Lobby im Spielverlauf.

/** Matchup gegen eine andere Comp: [Spiele, Anteil „landet vor ihr"]. */
export type CompanionVs = [number, number];

export interface CompanionStats {
  games: number;
  avg: number | null;
  top4: number | null;
  win: number | null;
}

export interface CompanionUnitRow extends CompanionStats {
  id: string;
  pick: number | null;
  items: string[];     // meistgebaute Items, bis 6
}

export interface CompanionUnitsResponse {
  v: number;
  set: number | null;
  patch: string | null;
  units: CompanionUnitRow[];
}

/** Ab 0.10 (units?list=2): Item einer Unit-Zeile wie auf /tft/units. */
export interface CompanionUnitItem {
  id: string;
  games: number;          // Kopien der Unit mit dem Item
  avg?: number | null;    // nur ab 30 Kopien (darunter zeigt die Seite keinen Wert)
  top4?: number | null;
  /** Farbe wie die Seite: b = besser, w = schlechter als der Schnitt der gezeigten Items. */
  tone?: 'b' | 'w';
}

/** Ab 0.10 (units?list=2): Zeile wie /tft/units — nur gezeigte Formen, Reihenfolge der Seite. */
export interface CompanionUnitListRow extends CompanionStats {
  id: string;
  pick: number | null;
  tier: string | null;     // S+…C, null unter der Mindest-Spielzahl (Units 200)
  items: CompanionUnitItem[];
  artifacts?: CompanionUnitItem[];
  emblems?: CompanionUnitItem[];
  /** Gleicher Name zweimal (Akali): englischer Synergie-Name fuer „Name (Synergie)". */
  twin?: string;
}

export interface CompanionUnitListResponse {
  v: number;
  set: number | null;
  patch: string | null;
  filters: { region: string; bucket: string; days: number; patch: 'current' };
  generatedAt: string;
  /** Set-Start: Units des Ladens ohne Zahlen stehen mit drin (Werte null). */
  setStart: boolean;
  units: CompanionUnitListRow[];
  /** Ab 0.10: Unlock-Units wie /tft/unlocks, in deren Reihenfolge. */
  unlocks: CompanionUnlockRow[];
}

export interface CompanionUnitDetail extends CompanionStats {
  v: number;
  id: string;
  items: Array<CompanionStats & { id: string }>;
  itemSets: Array<CompanionStats & { items: string[] }>;
}

/**
 * Ab 0.10 (tables?lang=): Kachel einer Belohnung. `icon` absolut oder null („?"-Feld);
 * `cost` = Rand in Kostenfarbe (Champion), `gold` = goldener Rand (Radiant-Item),
 * `tint` = eingefaerbtes „?" (fertiges Item gruen, Emblem grau). egg/choice: Gruppe.
 */
export type CompanionLootTile =
  | { kind: 'icon'; text: string; icon: string | null; cost?: number; gold?: true; tint?: 'full' | 'emblem'; stars?: number; count?: string }
  | { kind: 'egg' | 'choice'; text: string; tiles: CompanionLootTile[] };

export interface CompanionLootRow {
  cond: string | null;      // Bedingung links („Stage 2+", „30–59 Bling")
  chance: number | null;    // Prozent
  label: string;            // Beschriftung neben den Kacheln
  tiles: CompanionLootTile[];
}

export interface CompanionLootTable {
  key: string;
  name: string;
  icon: string | null;
  badges: string[];         // „Stage 3-2", „Patch 19.1" — fertig uebersetzt
  subs: { label: string | null; rows: CompanionLootRow[] }[];
}

/** Ab 0.10: Loot-Tabellen wie /tft/tools/tables, Texte fertig in `lang` (ohne Augment-Reiter). */
export interface CompanionTablesResponse {
  v: number;
  set: number;
  lang: string;
  fetchedAt: string;
  sourceLabel: string;
  sources: { name: string; url: string }[];
  sections: { key: string; label: string; tables: CompanionLootTable[] }[];
}

/** Ab 0.10 (items?list=2): Traeger [Unit, Ø-Platz mit dem Item, Delta zum Ø der Unit ohne Item]. */
export type CompanionItemHolder = [string, number | null, number | null];

/** Ab 0.10 (items?list=2): Zeile wie /tft/items — nur gelistete Items, Reihen ordnet die App (groupItemTierRows). */
export interface CompanionItemListRow extends CompanionStats {
  id: string;
  pick: number | null;
  kind: 'standard' | 'radiant' | 'artifact' | 'emblem' | 'potion';
  tier: string | null;      // S+…C (Item-Grenzen), null = Reihe „—"
  holders: CompanionItemHolder[];
  /** Nur wenn die Seite den Knopf „Haeufigste Traeger" zeigt. */
  holdersCommon?: CompanionItemHolder[];
  /** Platz je Sortierung aus ungerundeten Werten (itemSortRanks) — Gleichstaende wie die Seite. */
  ord: { avg: number; top4: number; win: number; pick: number; games: number };
}

export interface CompanionItemListResponse {
  v: number;
  set: number | null;
  patch: string | null;
  filters: { region: string; bucket: string; days: number; patch: 'current' };
  generatedAt: string;
  setStart: boolean;
  items: CompanionItemListRow[];
}

export interface CompanionItemRow extends CompanionStats {
  id: string;
  pick: number | null;
  users: string[];     // haeufigste Traeger, bis 8
}

export interface CompanionItemsResponse {
  v: number;
  set: number | null;
  patch: string | null;
  items: CompanionItemRow[];
}

export interface CompanionItemDetail extends CompanionStats {
  v: number;
  id: string;
  users: Array<CompanionStats & { id: string }>;
}

/** Feld = Reihe * 7 + Spalte, Reihe 0 = hinterste Reihe. */
export interface CompanionBoardCell {
  unit: string;
  cell: number;
}

export interface CompanionEarlyBoard {
  units: string[];
  games: number;
  avg: number | null;
}

export interface CompanionCompDetail {
  v: number;
  slug: string;
  board: CompanionBoardCell[];
  boardSource: 'companion' | 'metatft' | 'global' | 'mixed' | null;
  /** Endstufe der Spieler: Anteil und Ergebnis je Stufe. */
  levels: Array<CompanionStats & { level: number; share: number }>;
  /** Wann die Stufe typischerweise erreicht wird (Stage-Runde). */
  levelTiming: Array<{ level: number; stage: string }>;
  /** Spielerstufe 4..7 -> meistgespielte fruehe Boards (ab 50 Spielen). */
  early: Record<string, CompanionEarlyBoard[]>;
  /**
   * Spielerstufe -> Aufstellung des Endbretts auf dieser Stufe (Reroll-Stufe
   * und 7/8/9, je ab 200 Spielen; ab 0.6). Fehlt = nur `board`.
   */
  boardsByPlayerLevel?: Record<string, CompanionBoardCell[]>;
  /** Positioning wie auf der Homepage (ab 0.8.1, fehlt in alten CDN-Antworten). */
  positioning?: CompanionPositioning;
  /** Zugeordnete MetaTFT-Comp, null = keine (ab 0.8.1). */
  guideId?: string | null;
}

/** Levelplan der MetaTFT-Comp ("lvl 7" = reroll 7, "Fast 8", "Standard"). */
export type CompanionLevelling =
  | { kind: 'reroll'; level: number }
  | { kind: 'fast'; level: number }
  | { kind: 'standard' };

/**
 * Positioning einer Comp wie auf der Homepage (compPositioning in
 * app/lib/tft-comp-board.ts) — Comp-Liste der Seite und App.
 */
export interface CompanionPositioning {
  /** Stufen 7-9 mit eigenem Brett (ab 50 Spielen), aufsteigend; share = Anteil der Spiele, die auf der Stufe enden. */
  levels: Array<{ level: number; share: number; games: number; top4Rate: number }>;
  boardsByPlayerLevel: Record<string, CompanionBoardCell[]>;
  /** Startreiter: Stufe mit den meisten Top-4-Spielen. */
  defaultLevel: number | null;
  /** MetaTFT-Kuerzel der Strategie, roh. */
  levelling: string | null;
  /** Dasselbe zerlegt (parseLevelling). */
  plan: CompanionLevelling | null;
  /** Bedeutende Levelschritte (significantLevelSteps), leer unter zwei Schritten. */
  levelTiming: Array<{ level: number; stage: string }>;
}

export interface CompanionLobbyPlayer {
  name: string | null; // Riot-ID, null wenn nicht aufloesbar
  puuid: string;
  placement: number;
  level: number | null;
  /** `style` in Riots Match-Zaehlung (nicht Bundle), siehe app/lib/tft-trait-style.ts. */
  traits: Array<{ id: string; units: number; style: number }>;
  units: Array<{ id: string; star: number; items: string[] }>;
}

// ---------------------------------------------------------------------------
// Ab Companion 0.8: Mitspieler der laufenden Partie und Namenssuche.

/** Ein Mitspieler aus unserer Datenbank (keine Riot-Abrufe). */
export interface CompanionLobbyEntry {
  name: string;            // "Name#Tag" wie angefragt
  found: boolean;          // im Namensverzeichnis gefunden
  tier: string | null;     // Rang, nur wenn in den letzten 14 Tagen gesehen
  division: string | null;
  lp: number | null;
  /** Letzte Platzierungen, neueste zuerst (bis 10). */
  recent: number[];
  /** Seit App 0.8.3 immer leer (keine Mitspieler-Comps im Spiel); bleibt fuer 0.8.2, die das Feld liest. */
  carries: Array<{ unit: string; games: number }>;
}

export interface CompanionLobbyResponse {
  v: number;
  set: number | null;
  players: CompanionLobbyEntry[];
}

export interface CompanionSearchHit {
  name: string;            // "Name#Tag"
  region: string;          // Plattform, z. B. euw1
  tier: string | null;
  division: string | null;
  lp: number | null;
}

export interface CompanionSearchResponse {
  v: number;
  hits: CompanionSearchHit[];
}

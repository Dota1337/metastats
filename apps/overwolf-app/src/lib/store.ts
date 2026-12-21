// Gemeinsamer Zustand aller Fenster ueber localStorage.
//
// Alle Fenster der App laufen unter derselben Herkunft
// (overwolf-extension://<id>), teilen also localStorage und bekommen
// Aenderungen anderer Fenster als 'storage'-Ereignis. Overlays laden nie aus
// dem Netz.
//
// Wer schreibt welchen Schluessel (ab 0.8 verbindlich — patchSettings liest,
// aendert und schreibt ohne Sperre; zwei Schreiber koennen sich ueberholen):
//   ms.settings  nur Fenster: main (Einstellungen), pinned (Zuklappen),
//                matchup (Lage). Das Hintergrundfenster schreibt es NIE.
//   ms.pin       main (Anheften), pinned (Loesen, Auswahl im Spiel),
//                background (frische Zahlen derselben Comp)
//   ms.comps     bis 0.8.5 (Top 40). 0.9 liest und schreibt ihn nicht mehr —
//                er bleibt fuer den Rueckweg auf 0.8.5 stehen.
//   ms.lookups, ms.itemStats   background und das Desktop-main (api.ts);
//                main_overlay laedt nicht selbst
//   ms.compFilter  ab 0.9: Filter der Comp-Liste — Fenster main und pinned;
//                background nur einmal beim App-Start (Rang zurueck auf „Alle")
//   ms.compList  ab 0.9: Comp-Liste zum Filter — nur background
//   ms.live, ms.me, ms.pinDetail, ms.resume, ms.lobby, ms.profile, ms.winpos,
//   ms.item      nur background
//   ms.view      ab 0.10: sichtbarer Reiter des Hauptfensters (+ offene Unit,
//                Sterne-/Itemzahl-Wahl der Builds) — nur main/main_overlay;
//                der Hintergrund laedt danach
//   ms.unitList, ms.itemList, ms.tables, ms.delta, ms.unitDetail, ms.unitBuilds,
//   ms.loadState ab 0.10: nur background (lib/api.ts loadList)
//   ms.buildBoxes, ms.buildAsk  ab 0.10: Einstellungen der What-to-build-Boxen
//                und der Satz der Suchleiste — nur main/main_overlay
//   ms.buildOptions, ms.buildAnswer, ms.buildData, ms.buildState  ab 0.10:
//                Antworten zu build?… — nur background (eine Box nach der anderen)
//   ms.subs      ab 0.11: Abo „Werbefrei“ (Overwolf-Kennung, Bestaetigung,
//                Preise) — nur background; Hauptfenster und Werbekasten lesen
// Bestehende Schluessel und Felder nie umbenennen oder umdeuten: 0.7 muss
// den Speicher von 0.8 noch lesen koennen (Rueckweg).
import type {
  CompanionBuildBoxState, CompanionBuildOptions, CompanionBuildQuestion, CompanionComp, CompanionCompDetail, CompanionCompsResponse,
  CompanionDeltaResponse, CompanionItemListResponse, CompanionItemsResponse, CompanionLobbyEntry, CompanionLookups, CompanionPlayerResponse,
  CompanionTablesResponse, CompanionUnitBuilds, CompanionUnitDetailV2, CompanionUnitListResponse,
} from '../../../../app/lib/companion-types.ts';
import { normalizeBoxes, type BuildAsk, type BuildBoxEntry } from './build-view.ts';
import type { Lang } from './i18n.ts';
import type { RoundKind } from './gep.ts';
import type { OverlayName } from './windows.ts';
import type { MatchSnapshot } from './match-state.ts';
import type { ProfileWait } from './profile-wait.ts';
import type { Nudge } from './placement.ts';
import { normalizeSubs, SUBS_DEFAULT, type SubsState } from './subs.ts';
import { FILTER_DEFAULT, normalizeFilter, type CompFilter, type PinnedComp } from './comp-list.ts';

// Anzeige des Hauptfensters waehrend einer Partie (wie MetaTFT „Main App Display“):
// auto = zweiter Bildschirm, wenn vorhanden, sonst ueber dem Spiel; overlay =
// immer ueber dem Spiel; desktop = immer als Desktop-Fenster.
export type DisplayMode = 'auto' | 'overlay' | 'desktop';

export interface Settings {
  pinned: boolean;     // Comp-Overlay im Spiel
  shop: boolean;       // Shop-Markierung
  opponent: boolean;   // Gegner-Overlay (Leben, letzter Kampf, Scout), auch ohne angeheftete Comp (ab 0.6)
  share: boolean;      // Brett-Daten senden
  region: string;
  lang: Lang | null;   // null = Englisch (Standard seit 0.8.1)
  collapsed: boolean;  // Comp-Overlay zugeklappt
  // Lage des Gegner-Overlays als Anteil des Spielfensters (linke obere Ecke,
  // 0..1). null = Standardlage. Gesetzt im Verschiebe-Modus (ab 0.7).
  matchupPos: { x: number; y: number } | null;
  // Ab 0.8.
  mode: DisplayMode;
  startWithClient: boolean; // Hauptfenster zeigen, wenn der League-Client startet
  popupOnEnd: boolean;      // Hauptfenster nach einer TFT-Partie nach vorn (ohne Fokus)
  autoMove: boolean;        // Hauptfenster bei Spielstart auf einen Bildschirm ohne Spiel
  compPicker: boolean;      // Comp-Auswahl bei Spielstart zeigen, auch ohne angeheftete Comp
  items: boolean;           // Hinweise bei der Item-Auswahl
  scout: boolean;           // Lobby-Spieler (Rang, letzte Spiele) im Gegner-Overlay bis Stufe 2-1
  // Ab 0.9.
  matchupNudge: Nudge;      // Feinregler der Markierung auf Riots Spielerliste
  v09: boolean;             // Umstellung auf 0.9 erledigt (Gegner-Overlay einmal wieder an)
}

// index = Sitzplatz (ab 0.9, fehlt in alten Staenden).
export interface RosterRow { name: string; health: number | null; rank: number | null; index?: number | null }

export interface Live {
  inTft: boolean;      // laeuft gerade eine TFT-Partie (nicht Kluft)
  level: number | null;
  shop: Array<string | null>; // 5 Plaetze, Unit-Kennung oder leer
  shopVisible: boolean;
  opponent: string | null;
  stage: string | null;
  roster: RosterRow[];  // alle acht Spieler mit Leben und Platz (leer bis zur ersten Meldung)
  lobby: string | null; // Kennung der laufenden Partie (Neustart mitten im Spiel)
  startedAt: number | null; // Beginn dieser Partie (Neustart mitten im Spiel: Spielverlauf bleibt eine Partie)
  moving: boolean;      // Verschiebe-Modus des Gegner-Overlays (nie ueber einen Neustart gerettet)
  updatedAt: number;
  // Ab 0.8.
  roundKind: RoundKind | null;      // Art der laufenden Runde
  pvp: Record<string, string>;      // Stufe ("3-2") -> Gegner dieser Kampfrunde, nur Spielerkaempfe
  queueId: number | null;           // Warteschlange laut League-Client, null = unbekannt
  dismissed: OverlayName[];         // in dieser Partie vom Spieler geschlossene Overlays
  myUnits: Array<{ id: string; star: number }>; // eigenes Brett (Comp-Auswahl im Spiel)
  wasTft: boolean;                  // diese Partie war sicher TFT (Popup und Umzug am Ende)
  // Ab 0.11: Hauptfenster liegt nachweislich auf einem anderen Bildschirm als
  // das Spiel (Werbung und Kaufknopf waehrend der Partie nur dann).
  mainOffGame: boolean;
}

export interface Cached<T> { fetchedAt: number; data: T }

// Comp-Liste zum Filter (sig = filterSig). loading/failed = Signatur des
// laufenden bzw. gescheiterten Abrufs; die alte Liste bleibt so lange stehen.
// Ab 0.10 bleiben loading/failed hier immer null (Rueckweg 0.9 liest sie noch);
// der Ladezustand steht in ms.loadState.compList.
export interface CompList { sig: string; fetchedAt: number; data: CompanionCompsResponse | null; loading: string | null; failed: string | null }

// Ab 0.10: geladene Antwort zu einer Signatur (Filter, Sprache, Unit …).
export interface ListEntry<T> { sig: string; fetchedAt: number; data: T }

// Ab 0.10: Ladezustand je Liste, eigener kleiner Schluessel — die Listen selbst
// werden nur mit neuen Daten geschrieben. loading/failed = Signatur des
// laufenden bzw. gescheiterten Abrufs; code = Fehlerart des Servers
// (no_explorer, rateLimited, busy …); retryAt = naechster Versuch (Retry-After).
export interface LoadState { loading: string | null; failed: string | null; code?: string | null; retryAt?: number | null }
export type LoadName = 'compList' | 'unitList' | 'itemList' | 'tables' | 'delta.unit' | 'delta.item' | 'delta.comp' | 'unitDetail' | 'unitBuilds'
  | 'buildOptions' | 'buildAnswer';

// Ab 0.10: was das Hauptfenster zeigt; danach laedt der Hintergrund.
export interface MainView {
  tab: string;
  unitId: string | null;
  star: number | null;  // Builds: Sterne-Wahl, null = alle
  n: number | null;     // Builds: Itemzahl, null = alle (Standard 3 wie die Seite)
}
export type DeltaEntity = 'unit' | 'item' | 'comp';

interface Schema {
  'ms.settings': Settings;
  'ms.pin': PinnedComp | null;  // ab 0.9 mit `set`
  'ms.comps': Cached<CompanionCompsResponse> | null;
  'ms.lookups': Cached<CompanionLookups> | null;
  'ms.live': Live;
  'ms.me': string | null; // eigener Riot-Name aus dem Spiel, fuer das Profil
  'ms.pinDetail': (Cached<CompanionCompDetail> & { key: string }) | null; // Detail der angehefteten Comp, laedt das Hintergrundfenster
  // Ab 0.8.
  'ms.resume': MatchSnapshot | null; // Stand der laufenden Partie fuer einen Neustart; nur ein echtes Spielende loescht ihn
  'ms.lobby': { names: string; at: number; players: Record<string, CompanionLobbyEntry> } | null; // Mitspieler aus unserer Datenbank
  'ms.profile': (Cached<CompanionPlayerResponse> & { name: string }) | null; // eigenes Profil fuer die Live-Spalte
  'ms.winpos': { monitorId: string } | null; // Bildschirm, auf den der Nutzer das Hauptfenster im Spiel gelegt hat
  'ms.item': { offer: string[]; stage: string | null; at: number } | null; // offene Item-Auswahl, Karten von links nach rechts
  'ms.itemStats': Cached<CompanionItemsResponse> | null; // Item-Ergebnisse fuer die Item-Leiste im Spiel
  // Ab 0.9.
  'ms.compFilter': CompFilter;
  'ms.compList': CompList | null;
  // Ab 0.10.
  'ms.view': MainView;
  'ms.unitList': ListEntry<CompanionUnitListResponse> | null;
  'ms.itemList': ListEntry<CompanionItemListResponse> | null;
  'ms.tables': ListEntry<CompanionTablesResponse> | null;   // sig = Sprache
  'ms.delta': Partial<Record<DeltaEntity, ListEntry<CompanionDeltaResponse>>>;
  'ms.unitDetail': ListEntry<CompanionUnitDetailV2> | null;
  'ms.unitBuilds': ListEntry<CompanionUnitBuilds> | null;
  'ms.loadState': Partial<Record<LoadName, LoadState>>;
  'ms.buildBoxes': CompanionBuildBoxState[];
  'ms.buildAsk': BuildAsk | null;
  'ms.buildOptions': ListEntry<CompanionBuildOptions> | null;        // sig = Sprache
  'ms.buildAnswer': ListEntry<CompanionBuildQuestion> | null;        // sig = buildAskSig
  'ms.buildData': Record<string, BuildBoxEntry>;                     // je Unit der Box
  'ms.buildState': Record<string, LoadState>;                        // je Unit der Box
  // Ab 0.11.
  'ms.subs': SubsState;
  // Ab 0.11.1: Nachfrage nach dem Spiel, bis Riot es im Verlauf hat (nur Hintergrund schreibt).
  'ms.profileWait': ProfileWait | null;
}
export type StoreKey = keyof Schema;

// Altes Pausen-Flag der 0.1-App, damit ein Abschalten erhalten bleibt.
const LEGACY_PAUSED = 'metastats.companion.paused';

const DEFAULTS: { [K in StoreKey]: Schema[K] } = {
  'ms.settings': {
    pinned: true, shop: true, opponent: true, share: true, region: 'all', lang: null, collapsed: false, matchupPos: null,
    mode: 'auto', startWithClient: true, popupOnEnd: true, autoMove: true, compPicker: true, items: true, scout: true,
    matchupNudge: { dx: 0, dy: 0, scale: 1 }, v09: false,
  },
  'ms.pin': null,
  'ms.comps': null,
  'ms.lookups': null,
  'ms.live': {
    inTft: false, level: null, shop: [], shopVisible: false, opponent: null, stage: null, roster: [], lobby: null, startedAt: null, moving: false, updatedAt: 0,
    roundKind: null, pvp: {}, queueId: null, dismissed: [], myUnits: [], wasTft: false, mainOffGame: false,
  },
  'ms.me': null,
  'ms.pinDetail': null,
  'ms.resume': null,
  'ms.lobby': null,
  'ms.profile': null,
  'ms.winpos': null,
  'ms.item': null,
  'ms.itemStats': null,
  'ms.compFilter': FILTER_DEFAULT,
  'ms.compList': null,
  'ms.view': { tab: 'comps', unitId: null, star: null, n: 3 },
  'ms.unitList': null,
  'ms.itemList': null,
  'ms.tables': null,
  'ms.delta': {},
  'ms.unitDetail': null,
  'ms.unitBuilds': null,
  'ms.loadState': {},
  'ms.buildBoxes': [],
  'ms.buildAsk': null,
  'ms.buildOptions': null,
  'ms.buildAnswer': null,
  'ms.buildData': {},
  'ms.buildState': {},
  'ms.subs': SUBS_DEFAULT,
  'ms.profileWait': null,
};

export function read<K extends StoreKey>(key: K): Schema[K] {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) {
      if (key === 'ms.settings') {
        const paused = window.localStorage.getItem(LEGACY_PAUSED) === '1';
        return { ...DEFAULTS['ms.settings'], share: !paused } as Schema[K];
      }
      // Erste Filterwahl: Region aus den Einstellungen bis 0.8.5.
      if (key === 'ms.compFilter') return normalizeFilter(null, read('ms.settings').region) as Schema[K];
      return DEFAULTS[key];
    }
    const parsed = JSON.parse(raw) as Schema[K];
    if (key === 'ms.compFilter') return normalizeFilter(parsed) as Schema[K];
    if (key === 'ms.buildBoxes') return normalizeBoxes(parsed) as Schema[K];
    if (key === 'ms.subs') return normalizeSubs(parsed) as Schema[K];
    if (key === 'ms.settings') return { ...DEFAULTS['ms.settings'], ...(parsed as Settings) } as Schema[K];
    if (key === 'ms.live') {
      // Bis 0.8.2 stand hier je Gegnername sein Brett (Comp-Erkennung). Das
      // faellt ausdruecklich weg, sonst schriebe jedes Update es zurueck.
      const { oppBoards: _dropped, ...rest } = parsed as Live & { oppBoards?: unknown };
      const live = { ...DEFAULTS['ms.live'], ...rest };
      return {
        ...live, roster: Array.isArray(live.roster) ? live.roster : [],
        pvp: live.pvp && typeof live.pvp === 'object' && !Array.isArray(live.pvp) ? live.pvp : {},
        dismissed: Array.isArray(live.dismissed) ? live.dismissed : [],
        myUnits: Array.isArray(live.myUnits) ? live.myUnits : [],
      } as Schema[K];
    }
    return parsed;
  } catch {
    return DEFAULTS[key];
  }
}

const LOCAL_EVENT = 'ms-store';

export function write<K extends StoreKey>(key: K, value: Schema[K]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Speicher voll oder gesperrt: Fenster arbeiten dann mit dem alten Stand.
  }
  // 'storage' feuert nur in ANDEREN Fenstern; das eigene bekommt ein eigenes Ereignis.
  window.dispatchEvent(new CustomEvent(LOCAL_EVENT, { detail: key }));
}

export function patchSettings(p: Partial<Settings>): Settings {
  const next = { ...read('ms.settings'), ...p };
  write('ms.settings', next);
  return next;
}

export function subscribe(keys: StoreKey[], fn: (key: StoreKey) => void): () => void {
  const want = new Set<string>(keys);
  const onStorage = (e: StorageEvent) => { if (e.key && want.has(e.key)) fn(e.key as StoreKey); };
  const onLocal = (e: Event) => {
    const k = (e as CustomEvent<string>).detail;
    if (want.has(k)) fn(k as StoreKey);
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(LOCAL_EVENT, onLocal);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(LOCAL_EVENT, onLocal);
  };
}

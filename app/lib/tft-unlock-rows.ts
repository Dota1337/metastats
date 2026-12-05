import type { TftAssetsBundle, TftChampion } from './tft-cdragon';
import { twinLabels } from './tft-twin-labels';
import { tierLetterOf } from './tft-tier-letter';
import { SHOWN_BOARD_UNITS } from './tft-comp-families';
import type { CompFamily } from '../components/tft/CompFamilyRow';

// Zeilen der Seite /tft/unlocks: je Unlock-Unit (Haupt-Kennung mit Bedingung) die
// Werte aus der Units-Liste, ueber alle Formen zusammengezaehlt (Sona: 5 Formen,
// Akali True Damage: 3-Sterne-Kopie) — alle Kennungen mit `aliasOf` auf die
// Haupt-Kennung, ohne Gross/Klein-Unterschied. Ø-Platz und Top 4 nach Spielen
// gewichtet, Pickrate addiert (eine Form je Brett).

export interface UnlockStatRow {
  characterId: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  pickRate: number | null;
}

export interface UnlockRow {
  id: string;
  ch: TftChampion;
  members: string[];   // klein geschrieben, Haupt-Kennung zuerst
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  pickRate: number | null;
}

export function unlockRowsOf(assets: TftAssetsBundle | null, units: UnlockStatRow[]): UnlockRow[] {
  if (!assets) return [];
  const champs = Object.entries(assets.champions);
  const byId = new Map<string, UnlockStatRow>();
  for (const u of units) byId.set(u.characterId.toLowerCase(), u);
  return champs
    .filter(([, c]) => c?.unlock === true && !c.aliasOf && c.unlockInfo)
    .map(([id, ch]) => {
      const main = id.toLowerCase();
      const members = [main, ...champs.filter(([, c]) => c?.aliasOf?.toLowerCase() === main).map(([aid]) => aid.toLowerCase())];
      let games = 0, placeSum = 0, placeN = 0, top4Sum = 0, top4N = 0, pick = 0, pickSeen = false;
      for (const m of new Set(members)) {
        const u = byId.get(m);
        if (!u) continue;
        games += u.games;
        if (u.avgPlacement != null) { placeSum += u.avgPlacement * u.games; placeN += u.games; }
        if (u.top4Rate != null) { top4Sum += u.top4Rate * u.games; top4N += u.games; }
        if (u.pickRate != null) { pick += u.pickRate; pickSeen = true; }
      }
      return {
        id, ch, members, games,
        avgPlacement: placeN > 0 ? placeSum / placeN : null,
        top4Rate: top4N > 0 ? top4Sum / top4N : null,
        pickRate: pickSeen ? pick : null,
      };
    });
}

/**
 * Anzeigenamen; steht ein Name zweimal da (Akali K/DA und Akali True Damage),
 * kommt die eigene Synergie dazu (die der Zwilling nicht hat).
 */
export function unlockLabels(
  rows: UnlockRow[],
  nameOf: (r: UnlockRow) => string,
  traitLabel: (englishTraitName: string) => string,
): Map<string, string> {
  return twinLabels(rows, { idOf: r => r.id, nameOf, traitsOf: r => r.ch.traits || [], traitLabel });
}

/** Reihenfolge der Seite: Units mit Tier-Buchstaben-Mindestspielen zuerst, dann Ø, Spiele, Kosten, Name. */
export function sortUnlockRows<T extends UnlockRow>(rows: T[], labelOf: (r: T) => string, lang: string): T[] {
  // Wie /tft/units: Units unter der Spiele-Grenze der Tier-Buchstaben nach unten.
  const enough = (r: UnlockRow) => tierLetterOf({ avgPlacement: r.avgPlacement, games: r.games }, 'units') != null;
  return rows.sort((a, b) =>
    Number(enough(b)) - Number(enough(a))
    || (a.avgPlacement ?? 9) - (b.avgPlacement ?? 9)
    || b.games - a.games
    || a.ch.cost - b.ch.cost
    || labelOf(a).localeCompare(labelOf(b), lang));
}

/**
 * Comps je Unlock-Unit wie auf der Unit-Detailseite: Familien der Standard-Liste
 * (standardListFamilies), in deren gezeigtem Brett (die SHOWN_BOARD_UNITS
 * meistgespielten Units der Hauptzeile) eine Form der Unit steht, meistgespielte
 * zuerst. Seite und Companion-Huelle (comps?list=2, unlockComps) nutzen sie.
 */
export function unlockCompsOf(families: CompFamily[], rows: UnlockRow[], perUnit: number): Map<string, CompFamily[]> {
  const out = new Map<string, CompFamily[]>();
  // Brett der Hauptzeile wie familyShowsUnit, aber ueber alle Formen und ohne
  // Gross/Klein-Unterschied.
  const boards = families.map(f => new Set([...(f.mainComp.typicalUnits || [])]
    .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
    .slice(0, SHOWN_BOARD_UNITS)
    .map(u => String(u.characterId).toLowerCase())));
  for (const r of rows) {
    const hits = families.filter((_, i) => r.members.some(m => boards[i].has(m)));
    hits.sort((a, b) => b.totalGames - a.totalGames);
    out.set(r.id, hits.slice(0, perUnit));
  }
  return out;
}

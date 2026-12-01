import type { TftAssetsBundle, TftChampion } from './tft-cdragon';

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
  const base = new Map(rows.map(r => [r.id, nameOf(r)]));
  const out = new Map<string, string>();
  for (const r of rows) {
    const name = base.get(r.id)!;
    const twins = rows.filter(o => o.id !== r.id && base.get(o.id) === name);
    const own = twins.length ? (r.ch.traits || []).find(tr => twins.every(o => !(o.ch.traits || []).includes(tr))) : undefined;
    out.set(r.id, own ? `${name} (${traitLabel(own)})` : name);
  }
  return out;
}

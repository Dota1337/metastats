// Aus welchem Set stammen die Marktwerte, die eine Region gerade als aktuell
// zeigt? (03.12.2026)
//
// Riot setzt die Ranglisten je Region zu verschiedenen Zeiten zurueck, beim
// Wechsel auf Set 19 ueber 18 Stunden verteilt. Mit der festen Set-Nummer aus
// public/tft-set.json zeigte eine Region, die schon zurueckgesetzt war, noch
// alte Werte bzw. eine Region, die noch das alte Set spielt, gar keine.
//
// Regel = Zustand der Region (tft_set_region_state, Migration 0126), dieselbe
// Quelle wie der Schreiber (scripts/lib/tft-set-state.mjs writableSet):
//   open           → dieses Set
//   reset_pending  → noch das alte Set (der Schreiber pausiert, die Region
//                    spielt bis zur Bestaetigung das alte)
//   kein Zustand   → Set aus public/tft-set.json
// Notschalter MV_SET_PER_REGION=0 (Vercel): ueberall die feste Set-Nummer.

import { CURRENT_SET } from './current-set';
import { loadSetStates } from './tft-set-state-server';
import { runningSet } from './tft-set-state.mjs';

type StateRow = { set_number: number | string; region: string; state: string };

/** Reine Regel, ohne Datenbank. */
export function mvSetFromStates(rows: readonly StateRow[], region: string, fileSet: number, enabled = true): number {
  if (!enabled) return fileSet;
  return Number(runningSet(rows as StateRow[], String(region).toLowerCase(), fileSet));
}

function enabled(): boolean {
  return process.env.MV_SET_PER_REGION !== '0';
}

/** Set der aktuellen Marktwerte dieser Region. Wirft nie (ohne Zustand: feste Set-Nummer). */
export async function mvSetForRegion(region: string): Promise<number> {
  if (!enabled()) return CURRENT_SET;
  return mvSetFromStates(await loadSetStates(), region, CURRENT_SET);
}

/** Dasselbe fuer mehrere Regionen mit EINEM Zustandsabruf. */
export async function mvSetsForRegions(regions: readonly string[]): Promise<Map<string, number>> {
  const rows = enabled() ? await loadSetStates() : [];
  return new Map(regions.map(r => [r, mvSetFromStates(rows, r, CURRENT_SET, enabled())]));
}

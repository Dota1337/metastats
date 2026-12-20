// Platz eines Spielers in der Rangliste seiner Region, fuer den Spielerkopf.
// Liest nur die Zaehlwerte (tft_ladder_counts, Migration 0137); Rechnung:
// tft-ladder-place.mjs. Wie beim Banner darf ein Fehler oder Haenger der
// Datenbank nie ein Profil aufhalten: Abbruch nach 1 s, keine Wiederholung.
import 'server-only';
import { supabaseAdmin } from './supabase';
import { CURRENT_SET } from './current-set';
import { ladderStep, placeOf } from './tft-ladder-place.mjs';
import { loadSetStates } from './tft-set-state-server';
import { setEndedAt } from './tft-set-state.mjs';

export interface LadderPlace { place: number; total: number | null }
interface LiveRank { tier?: string; rank?: string; leaguePoints?: number }

const READ_TIMEOUT_MS = 1000;

/**
 * undefined = unbekannt (Fehler, Zeitlimit, Zaehlung fehlt oder zu alt, Set gerade erst
 * begonnen), null = kein Rang.
 * rankedSet: Set des Live-Rangs; null = Rangliste gerade zurueckgesetzt.
 * Notschalter LADDER_COUNTS=0 (Vercel, danach neu deployen): kein Platz.
 */
export async function readLadderPlace(
  region: string, ranked: LiveRank | null, rankedSet: Promise<number | null | undefined>,
): Promise<LadderPlace | null | undefined> {
  if (process.env.LADDER_COUNTS === '0') return undefined;
  if (!ranked?.tier) return null;
  const step = ladderStep(ranked.tier, ranked.rank);
  if (!step) return undefined;
  try {
    // Nur die Verteilung der eigenen Stufe holen, nicht alle 31 (bis ~30 KB je Zeile).
    const { data, error } = await supabaseAdmin
      .from('tft_ladder_counts')
      .select(`part,set_number,players,counted_at,step:counts->${step}`)
      .eq('region', region)
      .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS))
      .retry(false);
    if (error || !data) return undefined;
    const set = await rankedSet;
    if (set === null) return undefined;
    const setNumber = set ?? CURRENT_SET;
    // Ein Set beginnt je Region, wenn das davor endet (01.12. 22:25 bis 02.12. 22:07 MEZ) —
    // nicht am Datum aus tft-set.json, das dem Regionszustand auch hinterherhinken kann.
    const setStartMs = setEndedAt(await loadSetStates(), setNumber - 1, region);
    return placeOf({
      parts: data as unknown as Parameters<typeof placeOf>[0]['parts'],
      tier: ranked.tier, rank: ranked.rank, lp: ranked.leaguePoints, setNumber, setStartMs,
    }) ?? undefined;
  } catch {
    return undefined;
  }
}

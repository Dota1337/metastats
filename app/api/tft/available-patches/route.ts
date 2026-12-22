import { NextRequest, NextResponse } from 'next/server';
import { getAvailablePatches } from '../../../lib/tft-supabase-reader';
import { cachedJson } from '../../../lib/api-cache';
import { publicError } from '../../../lib/public-error';
import { getPatchGames, withPatchGames } from '../../../lib/tft-patch-games';

// Returns the (patch, set) pairs that have rows in the Supabase tables in
// the last N days. Frontend uses this to populate the patch dropdown.
//   /api/tft/available-patches?days=30
// &sets=all: auch Patches frueherer Sets (Patch-Notes-Archiv /tft/patch).
// &games=1: echte Spiele je Patch als `games` (0132, null = unbekannt) — nur auf
// Wunsch, damit die Patch-Auswahl anderer Seiten nie auf diese Abfrage wartet.

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const days = Math.max(1, Math.min(180, parseInt(searchParams.get('days') || '30', 10)));
  try {
    const wantGames = searchParams.get('games') === '1';
    const [patches, games] = await Promise.all([
      getAvailablePatches(days, { allSets: searchParams.get('sets') === 'all' }),
      wantGames ? getPatchGames(days) : null,
    ]);
    return cachedJson({ hasData: patches.length > 0, patches: games ? withPatchGames(patches, games) : patches }, {
      // Leere Liste = Datenbank gerade nicht erreichbar: nicht 6 h festschreiben.
      degraded: patches.length === 0,
    });
  } catch (e: any) {
    return NextResponse.json({ hasData: false, patches: [], error: publicError('tft/available-patches', e, 'stats_unavailable') }, { status: 502 });
  }
}

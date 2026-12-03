import { mvSetForRegion } from '../../../../lib/tft-mv-set';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { cachedJson } from '../../../../lib/api-cache';
import { expandLolTier } from '../../../../lib/rank-groups';
import { publicError } from '../../../../lib/public-error';
import { readRouteMirror, withSnapshotHeader } from '../../../../lib/route-mirror-read';

// /api/tft/marktwert/leaderboard?region=euw1&limit=100&tier=CHALLENGER
//
// Returns the latest snapshot per player in a region, ordered by final_value
// desc. Calls the get_tft_latest_marketvalues RPC (sub-100ms typical).
//
// Optional tier filter does a single-table-scan post-filter on the RPC
// output. Cheap because the result set is at most 100 rows.
//
// Der Filter greift fuer JEDES uebergebene Tier, nicht nur fuer eine
// Whitelist. Vorher stand hier ein VALID_TIERS-Set aus Master/GM/Challenger;
// ein Aufruf mit z.B. tier=BRONZE fiel dadurch ungefiltert durch und lieferte
// die Master-Top-500 zurueck — die Rangliste haette unter Diamant fremde
// Marktwerte angezeigt. Snapshots existieren ohnehin nur ab Diamant
// aufwaerts (gemessen 2026-08-27), darunter ist die leere Liste die richtige
// Antwort.

export async function GET(request: NextRequest) {
  // Top 100 je Region ohne Rang-Filter: fertige Datei der Box (route-mirror.mjs
  // tftMarktwert), sonst live. Die Datei gilt nur, solange ihr Set das der
  // Region ist (route-mirror-read.ts).
  const mirrored = await readRouteMirror('tftMarktwert', request);
  if (mirrored) return withSnapshotHeader(cachedJson(mirrored), 'tftMarktwert', true);

  const { searchParams } = new URL(request.url);
  const region = (searchParams.get('region') || 'euw1').toLowerCase();
  const limit = Math.max(1, Math.min(500, parseInt(searchParams.get('limit') || '100', 10)));
  const tier = (searchParams.get('tier') || '').toUpperCase();

  // Over-fetch when filtering by tier so we still return ~`limit` rows after
  // the post-filter trims the non-matching tiers.
  const fetchLimit = tier ? limit * 4 : limit;

  const set = await mvSetForRegion(region);
  const { data, error } = await supabaseAdmin.rpc('get_tft_latest_marketvalues', {
    p_region: region,
    p_limit: fetchLimit,
    // Nur das laufende Set DIESER Region (app/lib/tft-mv-set.ts): die Snapshots
    // reichen ueber Set-Grenzen hinweg, und Riot setzt die Regionen zu
    // verschiedenen Zeiten zurueck.
    p_set: set,
  });

  if (error) {
    return NextResponse.json({ error: publicError('tft/marktwert/leaderboard', error, 'db_error') }, { status: 500 });
  }

  let players = (data || []).map((row: any) => ({
    puuid: row.puuid,
    gameName: row.game_name,
    tagLine: row.tag_line,
    tier: row.tier,
    rank: row.rank,
    lp: row.lp,
    ladderRank: row.ladder_rank,
    baseValue: row.base_value,
    multiplier: Number(row.multiplier),
    finalValue: row.final_value,
    sampleSize: row.sample_size,
    snapshotDate: row.snapshot_date,
  }));

  if (tier) {
    // Master+ / Grandmaster+ → alle Einzelraenge der Gruppe (app/lib/rank-groups.ts).
    const tiers = expandLolTier(tier);
    players = players.filter((p: any) => tiers.includes(p.tier));
  }
  players = players.slice(0, limit);

  // hasData: leere Antwort am Set-Start wird nicht als Datei abgelegt (emptyOk).
  return withSnapshotHeader(cachedJson({ region, set, hasData: players.length > 0, limit, count: players.length, players }), 'tftMarktwert', false);
}

import { mvSetForRegion } from '../../../../lib/tft-mv-set';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { cachedJson } from '../../../../lib/api-cache';
import { publicError } from '../../../../lib/public-error';
import { readRouteMirror, withSnapshotHeader } from '../../../../lib/route-mirror-read';

// /api/tft/marktwert/sparklines?region=euw1&limit=100&days=14
//
// Per-player final_value series for the leaderboard's top-N players (by latest
// value) in a region. The Top tab fetches this once per region and renders a
// small sparkline per row. Backed by get_tft_marketvalue_sparklines (0026) —
// snapshot data already exists, so it shows immediately.

export async function GET(request: NextRequest) {
  // Top 100 / 14 Tage je Region: fertige Datei der Box (tftMarktwertSparks);
  // die Datei gilt nur, solange ihr Set das der Region ist (route-mirror-read.ts).
  const mirrored = await readRouteMirror('tftMarktwertSparks', request);
  if (mirrored) return withSnapshotHeader(cachedJson(mirrored), 'tftMarktwertSparks', true);

  const { searchParams } = new URL(request.url);
  const region = (searchParams.get('region') || 'euw1').toLowerCase();
  const limit = Math.max(1, Math.min(200, parseInt(searchParams.get('limit') || '100', 10)));
  const days = Math.max(2, Math.min(60, parseInt(searchParams.get('days') || '14', 10)));

  const set = await mvSetForRegion(region);
  const { data, error } = await supabaseAdmin.rpc('get_tft_marketvalue_sparklines', {
    p_region: region,
    p_limit: limit,
    p_days: days,
    // Nur das laufende Set DIESER Region (app/lib/tft-mv-set.ts).
    p_set: set,
  });
  if (error) {
    return NextResponse.json({ error: publicError('tft/marktwert/sparklines', error, 'db_error') }, { status: 500 });
  }

  // Flat rows (ordered puuid, date) → per-puuid series, oldest→newest.
  const series: Record<string, { date: string; value: number }[]> = {};
  for (const row of (data || []) as { puuid: string; snapshot_date: string; final_value: number }[]) {
    (series[row.puuid] ??= []).push({ date: row.snapshot_date, value: row.final_value });
  }

  const count = Object.keys(series).length;
  // hasData: leere Antwort am Set-Start wird nicht als Datei abgelegt (emptyOk).
  return withSnapshotHeader(cachedJson({ region, set, hasData: count > 0, count, series }), 'tftMarktwertSparks', false);
}

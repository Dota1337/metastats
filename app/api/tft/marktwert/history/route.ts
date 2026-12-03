import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { cachedJson } from '../../../../lib/api-cache';
import { publicError } from '../../../../lib/public-error';
import { mvSetForRegion } from '../../../../lib/tft-mv-set';

// /api/tft/marktwert/history?puuid=...&region=euw1&days=30
// /api/tft/marktwert/history?puuid=...&region=euw1&from=2026-04-15
//
// Returns the daily-snapshot time-series for one player, newest first in the
// DB, oldest→newest in the answer. Used by the line-chart on the player page.
//
// `from` (ISO YYYY-MM-DD) wins over `days` when both are present. The
// player-page hero uses it to scope the sparkline to the current TFT set.
//
// Nur Zeilen des Sets, das in der Region gerade laeuft (app/lib/tft-mv-set.ts),
// und nur bewertete. Bis 03.12.2026 schnitt die Route per Datum am Set-Start
// (public/tft-set.json): Riot setzt die Regionen aber ueber 18 Stunden verteilt
// zurueck, und am 01.12. lagen 139.272 Set-18-Zeilen nach dem Stichtag — die
// Linie begann im neuen Set mit alten Werten. Der Multiplikator kommt aus der
// Vergleichsgruppe EINES Sets; eine Linie ueber den Wechsel zeigte einen Sprung,
// der keine Leistungsaenderung ist. Gilt fuer jeden Aufrufer (der
// Spielervergleich fragt pauschal 30 Tage). Index
// idx_tft_mv_region_set_puuid_date_rated (Migration 0089).

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const puuid = searchParams.get('puuid') || '';
  const region = (searchParams.get('region') || 'euw1').toLowerCase();
  const from = searchParams.get('from') || '';

  let days: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    const fromMs = new Date(from + 'T00:00:00Z').getTime();
    const todayMs = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime();
    const computed = Math.ceil((todayMs - fromMs) / 86_400_000) + 1;
    days = Math.max(1, Math.min(365, computed));
  } else {
    days = Math.max(1, Math.min(365, parseInt(searchParams.get('days') || '30', 10)));
  }

  if (!puuid) return NextResponse.json({ error: 'puuid fehlt' }, { status: 400 });

  // Gleiches Fenster wie die fruehere RPC: snapshot_date >= heute - days.
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const set = await mvSetForRegion(region);
  const { data, error } = await supabaseAdmin
    .from('tft_player_marketvalue_snapshots')
    .select('snapshot_date, tier, rank, lp, ladder_rank, base_value, multiplier, final_value, sample_size')
    .eq('region', region)
    .eq('set_number', set)
    .eq('puuid', puuid)
    .eq('rated', true)
    .gte('snapshot_date', since)
    .order('snapshot_date', { ascending: false })
    .limit(400);

  if (error) {
    return NextResponse.json({ error: publicError('tft/marktwert/history', error, 'db_error') }, { status: 500 });
  }

  // Newest first from the DB; the chart wants oldest→newest for left→right.
  const series = (data || [])
    .map((row: any) => ({
      date: row.snapshot_date,
      tier: row.tier,
      rank: row.rank,
      lp: row.lp,
      ladderRank: row.ladder_rank,
      baseValue: row.base_value,
      multiplier: Number(row.multiplier),
      finalValue: row.final_value,
      sampleSize: row.sample_size,
    }))
    .reverse();

  return cachedJson({ region, puuid, set, days, series });
}

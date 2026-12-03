import { NextRequest, NextResponse } from 'next/server';
import { fetchHetznerRising } from '../../../lib/tft-hetzner-matches';
import type { RisingPlayer } from '../../../lib/tft-hetzner-matches';
import { cachedJson, EMPTY_CACHE_CONTROL, SLOW_CACHE_CONTROL } from '../../../lib/api-cache';
import { ACTIVE_REGIONS } from '../../../lib/active-regions';
import { supabaseAdmin } from '../../../lib/supabase';
import { readRouteMirror, withSnapshotHeader } from '../../../lib/route-mirror-read';

// /api/tft/rising?days=1|3|5&region=all|euw1|…
//
// Aufsteiger nach MetaTFT-Logik. Rechnet komplett auf der Hetzner-Box
// (/rising, scripts/lib/tft-rising.mjs); hier kommen nur die Namen dazu —
// das Namensverzeichnis liegt allein auf Supabase.
//
// Die Rangliste wird einmal am Tag gesammelt, eine Stunde Edge-Frische reicht.
// Alle 48 Ansichten legt die Box nach dem Sammeln als Datei ab (Route-Spiegel,
// app/lib/route-mirror.mjs) — live dauert „alle Regionen" 7-9 s.
export const maxDuration = 60;

const DAYS = new Set([1, 3, 5]);

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const days = Number(searchParams.get('days') || '1');
  const region = (searchParams.get('region') || 'all').toLowerCase();
  if (!DAYS.has(days)) return NextResponse.json({ error: 'invalid_days' }, { status: 400 });
  if (region !== 'all' && !ACTIVE_REGIONS.includes(region)) {
    return NextResponse.json({ error: 'invalid_region' }, { status: 400 });
  }

  const mirrored = await readRouteMirror('rising', request);
  if (mirrored) return withSnapshotHeader(cachedJson(mirrored, { cache: SLOW_CACHE_CONTROL }), 'rising', true);

  let data;
  try {
    data = await fetchHetznerRising({ days, region });
  } catch {
    return cachedJson({ hasData: false, days, region, endDay: null, players: [] }, { degraded: true });
  }
  // Gemessen leer (Box antwortet, keine Kandidaten — Set-Start) ist kein
  // Ausfall: kurz cachen, aber ohne X-Degraded, damit der Spiegel die Ansicht
  // als leer zaehlt. Box ohne Endpunkt (404) bleibt degraded.
  if (!data.hasData) {
    const { unavailable, ...body } = data;
    return cachedJson(body, unavailable ? { degraded: true } : { cache: EMPTY_CACHE_CONTROL });
  }

  const names = new Map<string, { gameName: string; tagLine: string }>();
  try {
    const { data: rows } = await supabaseAdmin
      .from('tft_player_names')
      .select('puuid, game_name, tag_line')
      .in('puuid', data.players.map(p => p.puuid));
    for (const r of rows ?? []) {
      if (r.game_name && r.tag_line) names.set(r.puuid, { gameName: r.game_name, tagLine: r.tag_line });
    }
  } catch {
    // Ohne Namen bleibt die Liste brauchbar; die Karte zeigt dann "—".
  }
  const players: RisingPlayer[] = data.players.map(p => ({
    ...p,
    gameName: names.get(p.puuid)?.gameName ?? null,
    tagLine: names.get(p.puuid)?.tagLine ?? null,
  }));
  return withSnapshotHeader(cachedJson({ ...data, players }, { cache: SLOW_CACHE_CONTROL }), 'rising', false);
}

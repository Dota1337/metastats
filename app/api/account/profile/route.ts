import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServer } from '../../../lib/supabase-server';
import { findLinkByUser } from '../../../lib/riot-rso-server';
import { sameOriginRequest } from '../../../lib/same-origin-request';
import { checkRateLimit } from '../../../lib/rate-limit';
import { parseBannerUpdate } from '../../../lib/profile-banners';
import { profileBannersEnabled } from '../../../lib/profile-banner-read';
import { readProfileSettings, resolveLolPuuid, saveBanner } from '../../../lib/profile-account-server';

// Profil bearbeiten: Banner des eigenen Spielerkopfs. PUT { game, banner } mit
// genau einem Spiel — so ueberschreibt ein zweiter Tab nie das andere Spiel.
// Geschrieben wird nur die eigene Zeile (Nutzer aus der Sitzung), und nur
// Kennungen aus der festen Liste.

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

export async function PUT(req: NextRequest) {
  if (!sameOriginRequest(req)) return fail('forbidden', 403);
  if (!profileBannersEnabled()) return fail('off', 404);
  const limited = checkRateLimit(req, { key: 'account-profile', max: 30, windowMs: 60_000 });
  if (limited) return limited;
  const update = parseBannerUpdate(await req.json().catch(() => null));
  if (!update) return fail('bad_request', 400);

  const supabase = await getSupabaseServer();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return fail('unauthorized', 401);
  const userId = data.user.id;

  try {
    const link = await findLinkByUser(userId);
    if (!link) return fail('no_link', 409);
    // Ohne die Kennung des Spiels faende kein Besucher das Banner: dann nie
    // „gespeichert“ melden. Entfernen geht immer.
    if (update.banner) {
      if (!link.tft_puuid) return fail('relink', 409);
      if (update.game === 'lol') {
        const known = (await readProfileSettings(userId))?.lolPuuid;
        if (!known && !(await resolveLolPuuid(userId, link.tft_puuid))) return fail('unavailable', 503);
      }
    }
    const saved = await saveBanner(userId, link.rso_puuid, update.game, update.banner);
    if (saved === 'gone') return fail('no_link', 409);
    if (saved === 'error') return fail('unavailable', 503);
    return NextResponse.json({ ok: true, game: update.game, banner: update.banner }, { headers: NO_STORE });
  } catch {
    return fail('unavailable', 503);
  }
}

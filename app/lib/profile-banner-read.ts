// Banner eines Spielers fuer die oeffentlichen Profil-Routen. Nur Lesen — das
// Schreiben liegt in profile-account-server.ts, sonst zaehlten die Profil-Routen
// als schreibend (scripts/check-write-routes.mjs).
//
// Ein Fehler oder ein Haenger der Datenbank darf nie ein Profil aufhalten:
// Abbruch nach 1 s, keine Wiederholung (supabase-js wiederholt Leseabfragen
// sonst bis zu dreimal, genau im Ausfall).
import 'server-only';
import { supabaseAdmin } from './supabase';
import { bannerIdFor, type BannerGame, type BannerId } from './profile-banners';

/** Notschalter PROFILE_BANNERS=0 (Vercel, danach neu deployen): kein Banner,
 *  kein Knopf, Speichern antwortet 404. */
export function profileBannersEnabled(): boolean {
  return process.env.PROFILE_BANNERS !== '0';
}

/** undefined = unbekannt (Fehler, Zeitlimit), null = keins gewaehlt. */
export type BannerAnswer = BannerId | null | undefined;

const READ_TIMEOUT_MS = 1000;
/** Restwartezeit, wenn das Profil schon fertig ist. */
const SETTLE_MS = 300;

/** puuid: die des jeweiligen Spiels (TFT- bzw. LoL-Schluessel). */
export async function readPlayerBanner(game: BannerGame, puuid: string): Promise<BannerAnswer> {
  if (!profileBannersEnabled() || !puuid) return undefined;
  const column = game === 'tft' ? 'banner_tft' : 'banner_lol';
  try {
    const { data, error } = await supabaseAdmin
      .from('user_riot_links')
      .select(column)
      .eq(game === 'tft' ? 'tft_puuid' : 'lol_puuid', puuid)
      .abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS))
      .maybeSingle()
      .retry(false);
    if (error) return undefined;
    return bannerIdFor(game, (data as Record<string, unknown> | null)?.[column]);
  } catch {
    return undefined;
  }
}

/** Antwort-Feld `banner`; fehlt, solange nichts Sicheres bekannt ist. */
export async function settleBanner(job: Promise<BannerAnswer> | null, ms = SETTLE_MS): Promise<{ banner?: BannerId | null }> {
  if (!job) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); });
  const banner = await Promise.race([job, late]);
  clearTimeout(timer);
  return banner === undefined ? {} : { banner };
}

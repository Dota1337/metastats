// Profil-Einstellungen des angemeldeten Nutzers: Banner lesen und speichern,
// Verknuepfung auffrischen. Immer nur die eigene Zeile in user_riot_links;
// user_id kommt ausschliesslich aus der Sitzung.
//
// Getrennt von riot-rso-server.ts: die Spalten aus 0136 stehen bewusst nicht in
// dessen COLS. Fehlen sie einmal, gibt es kein Banner — die Riot-Anmeldung
// laeuft weiter.
import 'server-only';
import { supabaseAdmin } from './supabase';
import { riotFetch } from './riot-fetch';
import { bannerIdFor, type BannerGame, type BannerId } from './profile-banners';
import { fetchLinkRefresh, type LinkRefresh, type RefreshDeps } from './riot-link-refresh';

const RIOT_TIMEOUT_MS = 3000;
const REFRESH_EVERY_MS = 24 * 3_600_000;
const RETRY_AFTER_FAIL_MS = 3_600_000;

export type ProfileSettings = { banners: Record<BannerGame, BannerId | null>; lolPuuid: string | null };

/** null = nicht lesbar (Fehler); die Kontoseite zeigt dann keine Banner-Auswahl. */
export async function readProfileSettings(userId: string): Promise<ProfileSettings | null> {
  const { data, error } = await supabaseAdmin.from('user_riot_links')
    .select('banner_tft, banner_lol, lol_puuid').eq('user_id', userId).maybeSingle();
  if (error || !data) return null;
  return {
    banners: { tft: bannerIdFor('tft', data.banner_tft), lol: bannerIdFor('lol', data.banner_lol) },
    lolPuuid: data.lol_puuid ?? null,
  };
}

/** 'gone' = keine Zeile getroffen (Verknuepfung inzwischen getrennt). Nie upsert:
 *  das legte eine geloeschte Verknuepfung wieder an. */
export async function saveBanner(userId: string, rsoPuuid: string, game: BannerGame, banner: BannerId | null): Promise<'ok' | 'gone' | 'error'> {
  const { data, error } = await supabaseAdmin.from('user_riot_links')
    .update({ [game === 'tft' ? 'banner_tft' : 'banner_lol']: banner })
    .eq('user_id', userId).eq('rso_puuid', rsoPuuid)
    .select('user_id');
  if (error) return 'error';
  return data?.length ? 'ok' : 'gone';
}

const riotDeps: RefreshDeps = {
  get: async (url, key) => {
    const apiKey = key === 'tft' ? process.env.RIOT_API_KEY_TFT : process.env.RIOT_API_KEY;
    if (!apiKey) return { status: 0, body: null };
    try {
      const r = await riotFetch(url, apiKey, { signal: AbortSignal.timeout(RIOT_TIMEOUT_MS), cache: 'no-store' }, 0);
      return { status: r.status, body: r.ok ? await r.json().catch(() => null) : null };
    } catch {
      return { status: 0, body: null };
    }
  },
};

/** Nur solange noch dasselbe Riot-Konto verknuepft ist: wer waehrend der Abfrage trennt und ein
 *  anderes verknuepft, bekaeme sonst den Namen des alten. false = nicht (ganz) geschrieben. */
async function writeRefresh(userId: string, tftPuuid: string, fresh: LinkRefresh): Promise<boolean> {
  const now = new Date().toISOString();
  const write = (patch: Partial<LinkRefresh>) => supabaseAdmin.from('user_riot_links')
    .update({ ...patch, updated_at: now, names_checked_at: now })
    .eq('user_id', userId).eq('tft_puuid', tftPuuid)
    .select('user_id');
  const { data, error } = await write(fresh);
  if (!error) return data.length > 0;
  // lol_puuid ist eindeutig; haengt sie an einer anderen Zeile, ohne sie.
  const rest = { ...fresh };
  delete rest.lol_puuid;
  await write(rest);
  return false;
}

/** Sofort auffrischen (Speichern eines LoL-Banners ohne bekannte LoL-Kennung). */
export async function resolveLolPuuid(userId: string, tftPuuid: string): Promise<boolean> {
  const fresh = await fetchLinkRefresh(tftPuuid, riotDeps);
  if (!fresh) return false;
  return (await writeRefresh(userId, tftPuuid, fresh)) && !!fresh.lol_puuid;
}

/** Hoechstens einmal je 24 h, im Hintergrund (after()). Erst die Zeile belegen,
 *  dann Riot fragen: mehrere offene Tabs loesen so nur einen Lauf aus. Klappt es
 *  nicht ganz, naechster Versuch nach einer Stunde. */
export async function refreshLinkIfDue(userId: string, tftPuuid: string): Promise<void> {
  const now = Date.now();
  const due = new Date(now - REFRESH_EVERY_MS).toISOString();
  const { data, error } = await supabaseAdmin.from('user_riot_links')
    .update({ names_checked_at: new Date(now).toISOString() })
    .eq('user_id', userId).eq('tft_puuid', tftPuuid)
    .or(`names_checked_at.is.null,names_checked_at.lt."${due}"`)
    .select('lol_puuid');
  if (error || !data?.length) return;
  const fresh = await fetchLinkRefresh(tftPuuid, riotDeps);
  const complete = !!fresh && (await writeRefresh(userId, tftPuuid, fresh)) && (!!fresh.lol_puuid || fresh.lol_region === null);
  if (complete) return;
  await supabaseAdmin.from('user_riot_links')
    .update({ names_checked_at: new Date(now - REFRESH_EVERY_MS + RETRY_AFTER_FAIL_MS).toISOString() })
    .eq('user_id', userId).eq('tft_puuid', tftPuuid);
}

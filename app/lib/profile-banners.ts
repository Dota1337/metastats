// Banner im Spielerkopf (Profil bearbeiten): die feste Liste. Ohne Bilder und
// ohne Server-Importe — Routen, Browser und Tests lesen dieselbe Liste. Die
// Bilder haengen in app/components/profile/banner-images.ts, gebaut von
// scripts/build-profile-banners.mjs.
//
// Kennungen stehen in der Datenbank (user_riot_links.banner_tft/_lol): nie
// umbenennen, nie neu vergeben. Wird ein Motiv ausgemustert, bleibt die Kennung
// hier stehen, sonst verschwindet es bei allen, die es gewaehlt haben.

export type BannerGame = 'tft' | 'lol';

export const PROFILE_BANNERS = [
  { id: 'tft-nunu', name: 'Nunu' },
  { id: 'tft-karma', name: 'Karma' },
  { id: 'tft-shen', name: 'Shen' },
  { id: 'tft-zed', name: 'Zed' },
  { id: 'tft-zoe', name: 'Zoe' },
  { id: 'tft-ekko', name: 'Ekko' },
  { id: 'tft-tahm-kench', name: 'Tahm Kench' },
  { id: 'tft-amumu', name: 'Amumu' },
  { id: 'lol-aurelion-sol', name: 'Aurelion Sol' },
  { id: 'lol-ashe', name: 'Ashe' },
  { id: 'lol-viego', name: 'Viego' },
  { id: 'lol-aatrox', name: 'Aatrox' },
  { id: 'lol-azir', name: 'Azir' },
  { id: 'lol-yone', name: 'Yone' },
  { id: 'lol-thresh', name: 'Thresh' },
  { id: 'lol-jinx', name: 'Jinx' },
] as const;

export type BannerId = (typeof PROFILE_BANNERS)[number]['id'];

export function bannersFor(game: BannerGame) {
  return PROFILE_BANNERS.filter(b => b.id.startsWith(`${game}-`));
}

/** Kennung aus Datenbank oder Anfrage; unbekannt oder vom anderen Spiel = null. */
export function bannerIdFor(game: BannerGame, value: unknown): BannerId | null {
  return bannersFor(game).find(b => b.id === value)?.id ?? null;
}

export type BannerUpdate = { game: BannerGame; banner: BannerId | null };

/** Rumpf von PUT /api/account/profile: genau ein Spiel, banner null = entfernen.
 *  Alles andere ist ungueltig (null) — nie still „kein Banner“. */
export function parseBannerUpdate(body: unknown): BannerUpdate | null {
  if (!body || typeof body !== 'object') return null;
  const { game, banner } = body as { game?: unknown; banner?: unknown };
  if (game !== 'tft' && game !== 'lol') return null;
  if (banner === null) return { game, banner: null };
  const id = bannerIdFor(game, banner);
  return id ? { game, banner: id } : null;
}

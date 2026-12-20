// Frischer Stand einer Riot-Verknuepfung: aktueller Name, LoL-Server und die
// LoL-Kennung (lol_puuid, 0136). Reine Logik mit hereingereichtem Netz, damit
// ohne Riot testbar; Datenbank-Seite in profile-account-server.ts.
//
// tft_puuid und lol_puuid gehoeren zu verschiedenen Riot-Apps. Der Weg von der
// einen zur anderen geht nur ueber den Namen — deshalb zuerst der Name frisch
// ueber die Kennung, dann sofort by-riot-id mit dem LoL-Schluessel, und nur bei
// gleichem Namen gilt das Ergebnis.
import { RIOT_ACCOUNT_V1 } from './riot-rso';
import { isValidRegion } from './regions';

export type LinkRefresh = { game_name: string; tag_line: string; lol_region?: string | null; lol_puuid?: string };

export type RefreshDeps = {
  /** GET bei Riot, ohne Wiederholung und mit Zeitlimit; status 0 = Netzfehler. */
  get: (url: string, key: 'tft' | 'lol') => Promise<{ status: number; body: Record<string, unknown> | null }>;
};

const same = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/** null = Riot nicht erreichbar oder Konto unbekannt; dann nichts schreiben. */
export async function fetchLinkRefresh(tftPuuid: string, d: RefreshDeps): Promise<LinkRefresh | null> {
  const enc = encodeURIComponent(tftPuuid);
  const account = await d.get(`${RIOT_ACCOUNT_V1}/accounts/by-puuid/${enc}`, 'tft');
  const gameName = account.body?.gameName, tagLine = account.body?.tagLine;
  if (account.status !== 200 || typeof gameName !== 'string' || typeof tagLine !== 'string' || !gameName || !tagLine) return null;

  const [region, lol] = await Promise.all([
    d.get(`${RIOT_ACCOUNT_V1}/region/by-game/lol/by-puuid/${enc}`, 'tft'),
    d.get(`${RIOT_ACCOUNT_V1}/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`, 'lol'),
  ]);
  const out: LinkRefresh = { game_name: gameName, tag_line: tagLine };
  if (region.status === 200) {
    const raw = String(region.body?.region ?? '').toLowerCase();
    if (isValidRegion(raw)) out.lol_region = raw;
  } else if (region.status === 404) {
    out.lol_region = null;  // kein LoL-Konto
  }
  if (lol.status === 200 && same(lol.body?.gameName, gameName) && same(lol.body?.tagLine, tagLine)
    && typeof lol.body?.puuid === 'string' && lol.body.puuid) {
    out.lol_puuid = lol.body.puuid;
  }
  return out;
}

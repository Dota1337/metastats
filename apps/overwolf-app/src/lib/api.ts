// Abruf von /api/companion/v1/* mit Zwischenspeicher in localStorage.
// Fenster lesen zuerst den gespeicherten Stand und laden nur nach, wenn er
// aelter als die Frist ist — im Spiel wird so nie auf das Netz gewartet.
import type {
  CompanionCompDetail, CompanionCompsResponse, CompanionCompsVsResponse, CompanionItemDetail, CompanionItemsResponse,
  CompanionLobbyResponse, CompanionLookups, CompanionPlayerResponse, CompanionSearchResponse, CompanionUnitDetail,
  CompanionUnitsResponse,
} from '../../../../app/lib/companion-types.ts';
import { API_BASE } from './config.ts';
import { read, write } from './store.ts';
import { filterSig, listPath, vsPath, detailFilterQuery, type CompFilter } from './comp-list.ts';

const COMPS_TTL = 30 * 60 * 1000;
const LOOKUPS_TTL = 6 * 60 * 60 * 1000;

async function getJson<T>(path: string, timeoutMs = 20000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API_BASE + path, { signal: ctrl.signal });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status, code: body?.error });
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

// Comp-Liste zum Filter (ab 0.9, nur das Hintergrundfenster). Die alte Liste
// bleibt stehen, bis die neue da ist; loading/failed sagen den Fenstern, was
// gerade passiert. Eine Antwort zu einem inzwischen gewechselten Filter wird
// verworfen (der neue Filter hat seinen eigenen Abruf).
// Laufender Abruf im Speicher, nicht aus ms.compList: ein dort stehen
// gebliebenes `loading` (App mitten im Abruf beendet) wuerde sonst jeden
// weiteren Abruf sperren.
let listInflight: string | null = null;

export async function loadCompList(force = false): Promise<CompanionCompsResponse | null> {
  const filter = read('ms.compFilter');
  const sig = filterSig(filter);
  const cur = read('ms.compList');
  const fresh = cur?.data && cur.sig === sig && cur.data.full === true && Date.now() - cur.fetchedAt < COMPS_TTL;
  if (fresh && !force) return cur.data;
  if (listInflight === sig) return null;
  listInflight = sig;
  write('ms.compList', { sig: cur?.sig ?? sig, fetchedAt: cur?.fetchedAt ?? 0, data: cur?.data ?? null, loading: sig, failed: null });
  try {
    const data = await getJson<CompanionCompsResponse>(listPath(filter), 60000);
    if (filterSig(read('ms.compFilter')) !== sig) return null;
    write('ms.compList', { sig, fetchedAt: Date.now(), data, loading: null, failed: null });
    return data;
  } catch {
    const now = read('ms.compList');
    if (filterSig(read('ms.compFilter')) === sig) write('ms.compList', { sig: now?.sig ?? sig, fetchedAt: now?.fetchedAt ?? 0, data: now?.data ?? null, loading: null, failed: sig });
    return null;
  } finally {
    if (listInflight === sig) listInflight = null;
  }
}

// Matchups (wer gegen wen vorne liegt) zur Liste: erst beim Oeffnen einer Comp.
export function loadCompVs(filter: CompFilter): Promise<CompanionCompsVsResponse> {
  return cached<CompanionCompsVsResponse>(vsPath(filter), 60000);
}

// Ab 0.8.4 mit Elderwood-Pflanzen (?plants=1). Ein gespeicherter Stand ohne
// `plants` stammt aus einer aelteren App — dann sofort neu laden, sonst zeigen
// die Bretter bis zu 6 h Pflanzen ohne Namen und Bild.
export async function loadLookups(force = false): Promise<CompanionLookups | null> {
  const cached = read('ms.lookups');
  if (cached && !force && cached.data.plants && Date.now() - cached.fetchedAt < LOOKUPS_TTL) return cached.data;
  try {
    const data = await getJson<CompanionLookups>('/api/companion/v1/lookups?plants=1');
    write('ms.lookups', { fetchedAt: Date.now(), data });
    return data;
  } catch {
    return cached?.data ?? null;
  }
}

// lobby: false = ohne Mitspieler-Namen (Live-Spalte; spart Riot-Abrufe).
// Item-Ergebnisse fuer die Item-Leiste im Spiel (Overlays laden nie selbst).
export async function loadItemStats(force = false): Promise<CompanionItemsResponse | null> {
  const cached = read('ms.itemStats');
  if (cached && !force && Date.now() - cached.fetchedAt < COMPS_TTL) return cached.data;
  try {
    const data = await getJson<CompanionItemsResponse>('/api/companion/v1/items', 30000);
    write('ms.itemStats', { fetchedAt: Date.now(), data });
    return data;
  } catch {
    return cached?.data ?? null;
  }
}

export function loadPlayer(name: string, start = 0, opts: { lobby?: boolean; region?: string | null } = {}): Promise<CompanionPlayerResponse> {
  const q = `name=${encodeURIComponent(name)}${start > 0 ? `&start=${start}` : ''}`
    + (opts.lobby === false ? '&lobby=0' : '') + (opts.region ? `&region=${encodeURIComponent(opts.region)}` : '');
  return getJson<CompanionPlayerResponse>(`/api/companion/v1/player?${q}`, 30000);
}

// Units, Items und Comp-Details: nur im Speicher des Fensters, 30 Minuten.
// Laufende Abrufe werden geteilt, damit schnelles Klicken nicht doppelt laedt.
// Ein Fehler wird nicht gemerkt — der naechste Versuch fragt neu.
const memo = new Map<string, { at: number; p: Promise<unknown> }>();

function cached<T>(path: string, timeoutMs = 30000): Promise<T> {
  const hit = memo.get(path);
  if (hit && Date.now() - hit.at < COMPS_TTL) return hit.p as Promise<T>;
  const p = getJson<T>(path, timeoutMs);
  memo.set(path, { at: Date.now(), p });
  p.catch(() => { if (memo.get(path)?.p === p) memo.delete(path); });
  return p;
}

export function loadUnits(): Promise<CompanionUnitsResponse> {
  return cached('/api/companion/v1/units');
}

export function loadUnit(id: string): Promise<CompanionUnitDetail> {
  return cached(`/api/companion/v1/units?id=${encodeURIComponent(id)}`);
}

export function loadItems(): Promise<CompanionItemsResponse> {
  return cached('/api/companion/v1/items');
}

export function loadItem(id: string): Promise<CompanionItemDetail> {
  return cached(`/api/companion/v1/items?id=${encodeURIComponent(id)}`);
}

// Der Server rechnet ein Comp-Detail beim ersten Abruf manchmal laenger als
// sein Zeitlimit (Antwort 503) — dann einmal nach kurzer Pause neu fragen.
// carries (Carries + Item-Traeger) braucht der Server fuer die Early-Game-Zuordnung.
// guide = MetaTFT-Comp aus der Comp-Liste (null = keine): Early Game, Levelplan
// und Positionen kommen dann aus derselben Anleitung wie `hasEarly` (ab 0.8.1).
// Ab 0.9 mit den Filtern der Liste (Patch, Rang, Tage, Region).
export async function loadCompDetail(slug: string, units: string[], carries: string[], guide: string | null, filter: CompFilter): Promise<CompanionCompDetail> {
  const path = `/api/companion/v1/comp?slug=${encodeURIComponent(slug)}&units=${encodeURIComponent(units.join(','))}&${detailFilterQuery(filter)}`
    + (carries.length ? `&carries=${encodeURIComponent(carries.join(','))}` : '')
    + `&guide=${encodeURIComponent(guide ?? 'none')}`
    // Ab 0.8.4: Elderwood-Pflanzen auf den Brettern (Namen/Bilder aus lookups.plants).
    + '&plants=1';
  try {
    return await cached<CompanionCompDetail>(path, 60000);
  } catch (e) {
    if ((e as { status?: number }).status !== 503) throw e;
    await new Promise(r => setTimeout(r, 3000));
    return cached<CompanionCompDetail>(path, 60000);
  }
}

// Mitspieler der laufenden Partie: Rang und letzte Spiele aus unserer Datenbank.
export function loadLobby(names: string[], region: string | null): Promise<CompanionLobbyResponse> {
  const q = `names=${encodeURIComponent(names.join(','))}` + (region ? `&region=${encodeURIComponent(region)}` : '');
  return getJson<CompanionLobbyResponse>(`/api/companion/v1/lobby?${q}`, 20000);
}

// Spielersuche ohne #Tag: alle Spieler mit genau diesem Namen, mit Region.
export function searchPlayers(name: string): Promise<CompanionSearchResponse> {
  return getJson<CompanionSearchResponse>(`/api/companion/v1/search?q=${encodeURIComponent(name)}`, 15000);
}

export function siteUrl(path: string): string {
  return API_BASE + path;
}

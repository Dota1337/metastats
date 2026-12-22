// Abruf von /api/companion/v1/* mit Zwischenspeicher in localStorage.
// Fenster lesen zuerst den gespeicherten Stand und laden nur nach, wenn er
// aelter als die Frist ist — im Spiel wird so nie auf das Netz gewartet.
import type {
  CompanionBuildBox, CompanionBuildOptions, CompanionBuildQuestion, CompanionCompDetail, CompanionCompsResponse, CompanionCompsVsResponse,
  CompanionDeltaResponse, CompanionItemListResponse, CompanionItemsResponse, CompanionLobbyResponse, CompanionLookups, CompanionPlayerResponse,
  CompanionSearchResponse, CompanionSinceResponse, CompanionTablesResponse, CompanionUnitBuilds, CompanionUnitDetailV2, CompanionUnitListResponse,
} from '../../../../app/lib/companion-types.ts';
import { boxEntryFits, buildAskSig, buildBoxPath, buildBoxSig, buildBucketOf, buildOptionsPath, buildQuestionPath, type BuildScope } from './build-view.ts';
import { API_BASE } from './config.ts';
import { read, write, type DeltaEntity, type LoadName, type LoadState } from './store.ts';
import { filterSig, listPath, vsPath, detailFilterQuery, type CompFilter } from './comp-list.ts';
import {
  buildsSig, deltaPath, deltaSig, detailSig, isFresh, itemListPath, lookupsPath, retryAfterMs, statsSig, tablesPath, unitBuildsPath, unitDetailPath,
  unitListPath, type StatsFilter,
} from './stats-view.ts';

const COMPS_TTL = 30 * 60 * 1000;
const LOOKUPS_TTL = 6 * 60 * 60 * 1000;
const TABLES_TTL = 6 * 60 * 60 * 1000;

/** Fehler eines Abrufs: HTTP-Status, Fehlerart des Servers, Retry-After. */
export interface ApiError extends Error { status?: number; code?: string | null; retryAfter?: string | null }

async function getJson<T>(path: string, timeoutMs = 20000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API_BASE + path, { signal: ctrl.signal });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), {
        status: res.status, code: body?.error ?? null, retryAfter: res.headers.get('Retry-After'),
      });
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Gemeinsamer Listen-Lader (ab 0.10, nur das Hintergrundfenster) --------
//
// Die alte Antwort bleibt stehen, bis die neue da ist; der Ladezustand steht in
// einem eigenen kleinen Schluessel (ms.loadState), die Liste selbst wird nur
// mit neuen Daten geschrieben. Eine Antwort zu einer inzwischen gewechselten
// Signatur wird verworfen (die neue hat ihren eigenen Abruf). Laufende Abrufe
// stehen im Speicher, nicht im Store: ein dort stehen gebliebenes `loading`
// (App mitten im Abruf beendet) wuerde sonst jeden weiteren Abruf sperren.

export function setLoad(name: LoadName, s: LoadState | null): void {
  const cur = read('ms.loadState');
  if (JSON.stringify(cur[name] ?? null) === JSON.stringify(s)) return;
  const next = { ...cur };
  if (s) next[name] = s;
  else delete next[name];
  write('ms.loadState', next);
}

const inflight = new Map<LoadName, string>();

interface ListSpec<T> {
  name: LoadName;
  sig: string;
  path: string;
  ttl: number;
  force?: boolean;
  timeoutMs?: number;
  get: () => { sig: string; fetchedAt: number; data: T | null } | null;
  put: (sig: string, data: T) => void;
  /** Signatur, die jetzt gewollt ist (Filter, Sprache, offene Unit). */
  wanted: () => string;
  /** Gespeicherter Stand taugt (z. B. ganze Liste statt Top 40). */
  usable?: (data: T) => boolean;
  /** Antworten im Speicher je Signatur (Unit-Detail, Builds): Zurueck ohne neuen Abruf. */
  memo?: Map<string, { at: number; data: T }>;
  /** Zusaetzliche Felder des Fehlerzustands (Retry-After). */
  onFail?: (e: ApiError) => Partial<LoadState>;
}

const MEMO_MAX = 24;

export async function loadList<T>(s: ListSpec<T>): Promise<T | null> {
  const cur = s.get();
  if (!s.force && cur?.data != null && isFresh(cur, s.sig, s.ttl) && (s.usable?.(cur.data) ?? true)) return cur.data;
  const hit = s.memo?.get(s.sig);
  if (!s.force && hit && Date.now() - hit.at < s.ttl) {
    s.put(s.sig, hit.data);
    setLoad(s.name, null);
    return hit.data;
  }
  if (inflight.get(s.name) === s.sig) return null;
  inflight.set(s.name, s.sig);
  setLoad(s.name, { loading: s.sig, failed: null });
  try {
    const data = await getJson<T>(s.path, s.timeoutMs ?? 30000);
    if (s.memo) {
      s.memo.set(s.sig, { at: Date.now(), data });
      while (s.memo.size > MEMO_MAX) s.memo.delete(s.memo.keys().next().value as string);
    }
    if (s.wanted() !== s.sig) {
      if (read('ms.loadState')[s.name]?.loading === s.sig) setLoad(s.name, null);
      return null;
    }
    s.put(s.sig, data);
    setLoad(s.name, null);
    return data;
  } catch (err) {
    const e = err as ApiError;
    if (s.wanted() === s.sig) setLoad(s.name, { loading: null, failed: s.sig, code: e.code ?? (e.status ? `http${e.status}` : 'offline'), ...s.onFail?.(e) });
    else if (read('ms.loadState')[s.name]?.loading === s.sig) setLoad(s.name, null);
    return null;
  } finally {
    if (inflight.get(s.name) === s.sig) inflight.delete(s.name);
  }
}

/** Rang, Tage, Region des gemeinsamen Filters (gilt fuer alle Reiter wie ms.compFilter). */
export function statsFilter(): StatsFilter {
  const f = read('ms.compFilter');
  return { bucket: f.bucket, days: f.days, region: f.region };
}

/** Sprache der Texte vom Server (Unit-Faehigkeit, Tabellen, Nachschlagewerte). */
export function apiLang(): string {
  return read('ms.settings').lang ?? 'en';
}

// Comp-Liste zum Filter (ab 0.9). Ab 0.10 ueber loadList; ms.compList traegt
// loading/failed nur noch als null (Rueckweg 0.9 liest die Felder).
export function loadCompList(force = false): Promise<CompanionCompsResponse | null> {
  const filter = read('ms.compFilter');
  return loadList<CompanionCompsResponse>({
    name: 'compList', sig: filterSig(filter), path: listPath(filter), ttl: COMPS_TTL, force, timeoutMs: 60000,
    get: () => read('ms.compList'),
    usable: d => d.full === true,
    put: (sig, data) => write('ms.compList', { sig, fetchedAt: Date.now(), data, loading: null, failed: null }),
    wanted: () => filterSig(read('ms.compFilter')),
  });
}

export function loadUnitList(force = false): Promise<CompanionUnitListResponse | null> {
  const f = statsFilter();
  return loadList<CompanionUnitListResponse>({
    name: 'unitList', sig: statsSig(f), path: unitListPath(f), ttl: COMPS_TTL, force,
    get: () => read('ms.unitList'),
    put: (sig, data) => write('ms.unitList', { sig, fetchedAt: Date.now(), data }),
    wanted: () => statsSig(statsFilter()),
  });
}

export function loadItemList(force = false): Promise<CompanionItemListResponse | null> {
  const f = statsFilter();
  return loadList<CompanionItemListResponse>({
    name: 'itemList', sig: statsSig(f), path: itemListPath(f), ttl: COMPS_TTL, force,
    get: () => read('ms.itemList'),
    put: (sig, data) => write('ms.itemList', { sig, fetchedAt: Date.now(), data }),
    wanted: () => statsSig(statsFilter()),
  });
}

export function loadTables(force = false): Promise<CompanionTablesResponse | null> {
  const lang = apiLang();
  return loadList<CompanionTablesResponse>({
    name: 'tables', sig: lang, path: tablesPath(lang), ttl: TABLES_TTL, force,
    get: () => read('ms.tables'),
    put: (sig, data) => write('ms.tables', { sig, fetchedAt: Date.now(), data }),
    wanted: apiLang,
  });
}

// Δ getrennt von den Listen (eigener Cache, Fehler erbt keine Liste).
export function loadDelta(entity: DeltaEntity, force = false): Promise<CompanionDeltaResponse | null> {
  const f = statsFilter();
  return loadList<CompanionDeltaResponse>({
    name: `delta.${entity}`, sig: deltaSig(entity, f), path: deltaPath(entity, f), ttl: COMPS_TTL, force,
    get: () => read('ms.delta')[entity] ?? null,
    put: (sig, data) => write('ms.delta', { ...read('ms.delta'), [entity]: { sig, fetchedAt: Date.now(), data } }),
    wanted: () => deltaSig(entity, statsFilter()),
  });
}

const detailMemo = new Map<string, { at: number; data: CompanionUnitDetailV2 }>();
const buildsMemo = new Map<string, { at: number; data: CompanionUnitBuilds }>();

/** Unit-Detail der offenen Unit (ms.view.unitId). */
export function loadUnitDetail(id: string, force = false): Promise<CompanionUnitDetailV2 | null> {
  const f = statsFilter();
  const lang = apiLang();
  const now = () => { const v = read('ms.view'); return v.unitId ? detailSig(v.unitId, statsFilter(), apiLang()) : ''; };
  return loadList<CompanionUnitDetailV2>({
    name: 'unitDetail', sig: detailSig(id, f, lang), path: unitDetailPath(id, f, lang), ttl: COMPS_TTL, force,
    get: () => read('ms.unitDetail'), memo: detailMemo,
    put: (sig, data) => write('ms.unitDetail', { sig, fetchedAt: Date.now(), data }),
    wanted: now,
  });
}

/**
 * Explorer-Teil der offenen Unit (teuer): nur auf Anforderung des Hintergrunds,
 * eine Abfrage nach der anderen, Antworten im Speicher je Unit/Stern/Itemzahl.
 * onFail meldet Retry-After (503 belegt, 429 Grenze je IP).
 */
export function loadUnitBuilds(id: string, star: number | null, n: number | null, onFail: (e: ApiError) => Partial<LoadState>): Promise<CompanionUnitBuilds | null> {
  const f = statsFilter();
  const now = () => { const v = read('ms.view'); return v.unitId ? buildsSig(v.unitId, statsFilter(), v.star, v.n) : ''; };
  return loadList<CompanionUnitBuilds>({
    name: 'unitBuilds', sig: buildsSig(id, f, star, n), path: unitBuildsPath(id, f, star, n), ttl: COMPS_TTL, timeoutMs: 60000,
    get: () => read('ms.unitBuilds'), memo: buildsMemo,
    put: (sig, data) => write('ms.unitBuilds', { sig, fetchedAt: Date.now(), data }),
    wanted: now, onFail,
  });
}

// ---- What to build (ab 0.10) ------------------------------------------------

/** Auswahl fuer neue Boxen (Units, Items, Synergien) in der App-Sprache; wie lookups 6 h. */
export function loadBuildOptions(force = false): Promise<CompanionBuildOptions | null> {
  const lang = apiLang();
  return loadList<CompanionBuildOptions>({
    name: 'buildOptions', sig: lang, path: buildOptionsPath(lang), ttl: LOOKUPS_TTL, force,
    get: () => read('ms.buildOptions'),
    put: (sig, data) => write('ms.buildOptions', { sig, fetchedAt: Date.now(), data }),
    wanted: apiLang,
  });
}

const askSigNow = (): string => {
  const a = read('ms.buildAsk');
  return a && a.text.trim() ? buildAskSig(a, apiLang()) : '';
};
const answerMemo = new Map<string, { at: number; data: CompanionBuildQuestion }>();

/** Satz der Suchleiste (ms.buildAsk), erkannt vom Server wie auf der Seite. */
export function loadBuildAnswer(): Promise<CompanionBuildQuestion | null> {
  const ask = read('ms.buildAsk');
  if (!ask || !ask.text.trim()) return Promise.resolve(null);
  const lang = apiLang();
  return loadList<CompanionBuildQuestion>({
    name: 'buildAnswer', sig: buildAskSig(ask, lang), path: buildQuestionPath(ask, lang), ttl: LOOKUPS_TTL, memo: answerMemo,
    get: () => read('ms.buildAnswer'),
    put: (sig, data) => write('ms.buildAnswer', { sig, fetchedAt: Date.now(), data }),
    wanted: askSigNow,
  });
}

export const buildScopeNow = (): BuildScope => {
  const f = read('ms.compFilter');
  return { bucket: buildBucketOf(f.bucket), region: f.region, lang: apiLang() };
};

function setBuildState(unit: string, s: LoadState | null): void {
  const cur = read('ms.buildState');
  if (JSON.stringify(cur[unit] ?? null) === JSON.stringify(s)) return;
  const next = { ...cur };
  if (s) next[unit] = s;
  else delete next[unit];
  write('ms.buildState', next);
}

// Fehler, nach denen ein neuer Versuch mit derselben Box nichts aendert.
const BUILD_FINAL = new Set(['no_explorer', 'bad_unit', 'unknown_unit', 'disabled']);
const boxMemo = new Map<string, { at: number; data: CompanionBuildBox }>();
const boxTries = new Map<string, number>();
let boxesRunning = false;
let boxesAgain = false;

/**
 * Boxen nacheinander laden (der Explorer hat eine Spur): nur fehlende oder
 * veraltete, in der Reihenfolge der Boxen. Bei „belegt" oder der Sperre je IP
 * bricht die Runde ab; onRetry bekommt die Wartezeit aus Retry-After.
 * Antworten werden unter der bereinigten Box gespeichert (box der Antwort),
 * die gefragte Einstellung steht daneben (asked).
 */
export async function loadBuildBoxes(onRetry: (ms: number) => void, force = false): Promise<void> {
  if (boxesRunning) { boxesAgain = true; return; }
  boxesRunning = true;
  try {
    do {
      boxesAgain = false;
      const boxes = read('ms.buildBoxes');
      const units = new Set(boxes.map(b => b.unit));
      // Antworten und Zustaende entfernter Boxen weg.
      const data = read('ms.buildData');
      if (Object.keys(data).some(u => !units.has(u))) write('ms.buildData', Object.fromEntries(Object.entries(data).filter(([u]) => units.has(u))));
      const st = read('ms.buildState');
      if (Object.keys(st).some(u => !units.has(u))) write('ms.buildState', Object.fromEntries(Object.entries(st).filter(([u]) => units.has(u))));
      for (const box of boxes) {
        const scope = buildScopeNow();
        const sig = buildBoxSig(box, scope);
        const e = read('ms.buildData')[box.unit];
        // force (Erneut versuchen) gilt nur gescheiterten Boxen; frische Antworten bleiben.
        if (boxEntryFits(e, sig) && Date.now() - e.fetchedAt < COMPS_TTL) { setBuildState(box.unit, null); continue; }
        const hit = boxMemo.get(sig);
        if (hit && Date.now() - hit.at < COMPS_TTL) {
          write('ms.buildData', { ...read('ms.buildData'), [box.unit]: { sig: buildBoxSig(hit.data.box, scope), asked: sig, fetchedAt: hit.at, data: hit.data } });
          setBuildState(box.unit, null);
          continue;
        }
        const s = read('ms.buildState')[box.unit];
        if (!force && s?.failed === sig && (BUILD_FINAL.has(s.code ?? '') || (s.retryAt && s.retryAt > Date.now()))) continue;
        if (force) boxTries.delete(sig);
        setBuildState(box.unit, { loading: sig, failed: null });
        try {
          const out = await getJson<CompanionBuildBox>(buildBoxPath(box, scope), 60000);
          boxMemo.set(sig, { at: Date.now(), data: out });
          while (boxMemo.size > MEMO_MAX) boxMemo.delete(boxMemo.keys().next().value as string);
          const still = read('ms.buildBoxes').find(b => b.unit === box.unit);
          if (still && buildBoxSig(still, buildScopeNow()) === sig) {
            write('ms.buildData', { ...read('ms.buildData'), [box.unit]: { sig: buildBoxSig(out.box, scope), asked: sig, fetchedAt: Date.now(), data: out } });
          }
          setBuildState(box.unit, null);
        } catch (err) {
          const ex = err as ApiError;
          const code = ex.code ?? (ex.status ? `http${ex.status}` : 'offline');
          // Von selbst neu nur bei „belegt" und der Sperre je IP (wie die Seite), hoechstens 3-mal je Box.
          const tries = (boxTries.get(sig) ?? 0) + 1;
          boxTries.set(sig, tries);
          const auto = (code === 'busy' || ex.status === 429) && tries <= 3;
          const wait = auto ? retryAfterMs(ex.retryAfter, ex.status === 429 ? 30_000 : 5_000) : null;
          setBuildState(box.unit, { loading: null, failed: sig, code: code === 'rateLimited' ? 'busy' : code, retryAt: wait ? Date.now() + wait : null });
          // Belegt / Sperre / Netz weg: die naechste Box traefe dasselbe — Runde beenden.
          if (wait) { onRetry(wait); break; }
          if (code === 'busy' || ex.status === 429 || !ex.status) break;
        }
      }
    } while (boxesAgain);
  } finally {
    boxesRunning = false;
  }
}

// Matchups (wer gegen wen vorne liegt) zur Liste: erst beim Oeffnen einer Comp.
export function loadCompVs(filter: CompFilter): Promise<CompanionCompsVsResponse> {
  return cached<CompanionCompsVsResponse>(vsPath(filter), 60000);
}

// Ab 0.8.4 mit Elderwood-Pflanzen (?plants=1), ab 0.10 v=2 in der App-Sprache
// (features, Item-Arten und -Texte, Unlock-Bedingungen). Ein gespeicherter
// Stand ohne diese Felder oder in einer anderen Sprache wird sofort ersetzt.
export async function loadLookups(force = false): Promise<CompanionLookups | null> {
  const cached = read('ms.lookups');
  const lang = apiLang();
  const fits = !!cached && !!cached.data.plants && !!cached.data.features && cached.data.lang === lang;
  if (cached && fits && !force && Date.now() - cached.fetchedAt < LOOKUPS_TTL) return cached.data;
  try {
    const data = await getJson<CompanionLookups>(lookupsPath(lang));
    if (apiLang() === lang) write('ms.lookups', { fetchedAt: Date.now(), data });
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

// after = neueste Spiel-ID (ab 0.11.1): eigene Adresse, damit der
// Zwischenspeicher nach einem neuen Spiel nicht den alten Stand liefert.
export function loadPlayer(name: string, start = 0, opts: { lobby?: boolean; region?: string | null; after?: string | null } = {}): Promise<CompanionPlayerResponse> {
  const q = `name=${encodeURIComponent(name)}${start > 0 ? `&start=${start}` : ''}`
    + (opts.lobby === false ? '&lobby=0' : '') + (opts.region ? `&region=${encodeURIComponent(opts.region)}` : '')
    + (opts.after ? `&after=${encodeURIComponent(opts.after)}` : '');
  return getJson<CompanionPlayerResponse>(`/api/companion/v1/player?${q}`, 30000);
}

// Ab 0.11.1: nur Riots Spiel-IDs seit `since` (Sekunden, Lobby-Ende) — ein
// Riot-Abruf, fuer die Nachfrage nach dem Spiel.
export function loadSinceIds(puuid: string, region: string, since: number): Promise<CompanionSinceResponse> {
  const q = `part=since&puuid=${encodeURIComponent(puuid)}&region=${encodeURIComponent(region)}&since=${since}`;
  return getJson<CompanionSinceResponse>(`/api/companion/v1/player?${q}`, 15000);
}

// Comp-Details und Matchups: nur im Speicher des Fensters, 30 Minuten (wie 0.9).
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

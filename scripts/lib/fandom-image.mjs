/**
 * Bild-Adressen auf Leaguepedia (lol.fandom.com) — ein Helfer statt drei Kopien.
 *
 * MediaWiki legt jede Datei in einem Unterordner ab, der aus dem md5 des
 * Dateinamens folgt: `images/<h[0]>/<h[0..1]>/<Name>`. Fehlt der Unterordner,
 * antwortet Fandom mit HTTP 404 — aber MIT einem grauen Platzhalter-JPEG im
 * Body. Ein <img onError> im Browser greift deshalb nie; die Seite zeigt ein
 * graues Rechteck statt des Kuerzel-Felds. Darum: Adresse immer hier bauen und
 * vor dem Speichern per Statuscode pruefen (der Status ist ehrlich, das Bild nicht).
 *
 * Fandom-Abfragen brauchen einen Browser-User-Agent UND einen Referer —
 * ohne Referer antwortet static.wikia.nocookie.net mit 403.
 */
import { createHash } from 'node:crypto';

export const FANDOM_IMAGE_BASE = 'https://static.wikia.nocookie.net/lolesports_gamepedia_en/images/';

export const FANDOM_HEADERS = Object.freeze({
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Referer: 'https://www.metastats.gg/',
});

/** MediaWiki-Normalform: Leerzeichen → Unterstrich, erster Buchstabe gross. */
export function normalizeFileName(name) {
  const s = String(name ?? '').trim().replace(/^File:/i, '').replace(/ /g, '_');
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Wie PHPs rawurlencode — so schreibt MediaWiki die Adressen (' ( ) ! werden kodiert). */
function rawUrlEncode(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** `a/a2/T1logo_square.png` fuer `T1logo square.png`. Leerer String bei leerem Namen. */
export function fandomImagePath(fileName) {
  const name = normalizeFileName(fileName);
  if (!name) return '';
  const h = createHash('md5').update(name, 'utf8').digest('hex');
  return `${h[0]}/${h.slice(0, 2)}/${rawUrlEncode(name)}`;
}

/** Volle Bild-Adresse inkl. `/revision/latest` (Form der bestehenden, funktionierenden Logos). */
export function fandomImageUrl(fileName) {
  const p = fandomImagePath(fileName);
  return p ? `${FANDOM_IMAGE_BASE}${p}/revision/latest` : null;
}

/**
 * Leaguepedia-Adresse OHNE md5-Unterordner (`…/images/Name.png`)? Liefert den
 * Dateinamen (dekodiert), sonst null. Genau diese Adressen sind kaputt.
 */
export function flatFandomFileName(url) {
  if (typeof url !== 'string' || !url.startsWith(FANDOM_IMAGE_BASE)) return null;
  const rest = url.slice(FANDOM_IMAGE_BASE.length).split('?')[0].replace(/\/revision\/latest.*$/, '');
  if (!rest || rest.includes('/')) return null;
  try { return decodeURIComponent(rest); } catch { return rest; }
}

/** HEAD auf den Bildserver: { result, status } — status ist der HTTP-Code oder 'netz'. */
async function headProbe(url, fetchImpl, timeoutMs) {
  try {
    const r = await fetchImpl(url, { method: 'HEAD', headers: FANDOM_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 200 && String(r.headers.get('content-type') || '').startsWith('image/')) return { result: 'ok', status: 200 };
    if (r.status === 404) return { result: 'missing', status: 404 };
    return { result: 'error', status: r.status };
  } catch {
    return { result: 'error', status: 'netz' };
  }
}

export const FANDOM_API = 'https://lol.fandom.com/api.php';
// Bot-Kennung wie enrich-roster-images.mjs: mit ihr antwortet api.php auch dem
// GitHub-Rechner (Wochenlauf 10.12.2026: +7 Kaderbilder aus Leaguepedia).
const FANDOM_API_HEADERS = Object.freeze({ 'User-Agent': 'metastats.gg' });
const withoutQuery = u => String(u ?? '').split('?')[0];

/**
 * Dateiname (dekodiert) einer Adresse MIT md5-Unterordner
 * (`…/images/a/a2/T1logo_square.png/revision/latest?cb=…`), sonst null.
 */
export function fandomFileNameOf(url) {
  if (typeof url !== 'string' || !url.startsWith(FANDOM_IMAGE_BASE)) return null;
  const m = withoutQuery(url).slice(FANDOM_IMAGE_BASE.length)
    .match(/^[0-9a-f]\/[0-9a-f]{2}\/([^/]+)(?:\/revision\/latest)?$/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/**
 * Zweiter Weg ueber die Wiki-Schnittstelle (imageinfo). Streng, weil Fandom
 * Weiterleitungen still aufloest (Kiwoom DRX Academy → Logo von Kiwoom DRX)
 * und manche Dateien auf ein graues Bild eines fremden Wikis zeigen:
 * 'ok' nur bei lokaler Datei, image/*-Typ und GENAU unserer Adresse;
 * 'missing' nur, wenn die Schnittstelle die Datei ausdruecklich nicht kennt;
 * alles andere (Fehlerantwort, 429, HTML, Weiterleitung) 'error'.
 */
export async function checkFandomImageViaApi(url, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const name = fandomFileNameOf(url);
  if (!name) return 'error';
  try {
    const p = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2',
      prop: 'imageinfo', iiprop: 'url|mime', titles: `File:${name}`,
    });
    const r = await fetchImpl(`${FANDOM_API}?${p}`, { headers: FANDOM_API_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status !== 200 || !String(r.headers.get('content-type') || '').includes('json')) return 'error';
    const d = await r.json();
    if (d?.error) return 'error';
    const pages = d?.query?.pages;
    if (!Array.isArray(pages) || pages.length !== 1) return 'error';
    const page = pages[0];
    if (page.missing === true && page.imagerepository === '' && !page.imageinfo) return 'missing';
    const info = page.imageinfo?.[0];
    if (page.imagerepository === 'local' && String(info?.mime || '').startsWith('image/')
      && withoutQuery(info?.url) === withoutQuery(url)) return 'ok';
    return 'error';
  } catch {
    return 'error';
  }
}

/**
 * Pruefer mit Gedaechtnis fuer Schleifen ueber viele Dateien (crawl-pro-teams,
 * enrich-team-logos). Erst HEAD auf den Bildserver: nur „200 + Bild" gilt
 * sofort. Sonst entscheidet fuer Leaguepedia-Adressen die Wiki-Schnittstelle —
 * gemessen im Wochenlauf 48661496925 (10.12.2026): der Bildserver antwortet dem
 * GitHub-Rechner mit 404 auch fuer vorhandene Dateien (39× 404, lokal 21 davon
 * 200). Ein 404 ist dort also kein Beleg fuer „fehlt".
 * Nach `maxHeadMisses` HEAD-Antworten ohne Bild in Folge wird HEAD
 * uebersprungen, nach `budgetMs` gibt es sofort 'error' (Logo-Schritt: 15 Min).
 * check.summary() fuer das Protokoll: so bleibt die Ursache im Lauf messbar.
 */
export function createFandomImageCheck({
  fetchImpl = fetch, headTimeoutMs = 15000, apiTimeoutMs = 10000,
  maxHeadMisses = 3, budgetMs = Infinity, now = Date.now,
} = {}) {
  const stats = { head: {}, headSkipped: 0, api: { ok: 0, missing: 0, error: 0 }, overBudget: 0 };
  const started = now();
  let headMissesInRow = 0;
  const check = async (url) => {
    if (now() - started > budgetMs) { stats.overBudget++; return 'error'; }
    let headResult = 'error';
    if (headMissesInRow < maxHeadMisses) {
      const { result, status } = await headProbe(url, fetchImpl, headTimeoutMs);
      stats.head[status] = (stats.head[status] || 0) + 1;
      if (result === 'ok') { headMissesInRow = 0; return 'ok'; }
      headMissesInRow++;
      headResult = result;
    } else {
      stats.headSkipped++;
    }
    // Andere Bildserver: HEAD-Ergebnis wie bisher (404 = fehlt).
    if (typeof url !== 'string' || !url.startsWith(FANDOM_IMAGE_BASE)) return headResult;
    const res = await checkFandomImageViaApi(url, { fetchImpl, timeoutMs: apiTimeoutMs });
    stats.api[res]++;
    return res;
  };
  check.stats = stats;
  check.summary = () => {
    const head = Object.entries(stats.head).map(([s, n]) => `${s}×${n}`).join(' ') || '–';
    return `HEAD ${head}, uebersprungen ${stats.headSkipped}; Schnittstelle ok ${stats.api.ok}, fehlt ${stats.api.missing}, Fehler ${stats.api.error}`
      + (stats.overBudget ? `; ${stats.overBudget} nach Zeitgrenze nicht geprueft` : '');
  };
  return check;
}

/**
 * Prueft, ob Fandom unter der Adresse ein echtes Bild hat (einzeln, ohne Gedaechtnis).
 * Ergebnis: 'ok' (200 + image/*), 'missing' (404 — Platzhalter), 'error' (alles andere,
 * z. B. Netzfehler, 403, 429, 5xx — vorlaeufig, nicht als „Datei fehlt" werten).
 * Ohne „200 + Bild" entscheidet fuer Leaguepedia-Adressen die Wiki-Schnittstelle
 * (createFandomImageCheck: dem GitHub-Rechner antwortet der Bildserver mit 404).
 */
export async function checkFandomImage(url, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  return createFandomImageCheck({ fetchImpl, headTimeoutMs: timeoutMs })(url);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Repariert Logos ohne Unterordner in-place: Adresse per md5 neu bauen und
 * pruefen; nur bei 'ok' uebernehmen, sonst logo = null (die Seite zeigt dann
 * das Kuerzel-Feld). Nacheinander, mit Pause — Fandom hoeflich abfragen.
 * Gibt { checked, repaired, nulled, nulledNames } zurueck.
 */
export async function repairFlatFandomLogos(teams, { fetchImpl = fetch, pauseMs = 200, log = () => {} } = {}) {
  const stats = { checked: 0, repaired: 0, nulled: 0, nulledNames: [] };
  for (const t of teams) {
    const file = flatFandomFileName(t.logo);
    if (!file) continue;
    stats.checked++;
    const url = fandomImageUrl(file);
    const res = url ? await checkFandomImage(url, { fetchImpl }) : 'missing';
    if (res === 'ok') {
      t.logo = url;
      stats.repaired++;
    } else {
      // Auch bei 'error': die alte Adresse ist ohne Unterordner in jedem Fall
      // kaputt. null heisst „Kuerzel zeigen"; der naechste Lauf versucht es neu.
      log(`  [Logo] ${t.name}: ${file} -> ${res}, Logo entfernt`);
      t.logo = null;
      stats.nulled++;
      stats.nulledNames.push(t.name);
    }
    if (pauseMs) await sleep(pauseMs);
  }
  return stats;
}

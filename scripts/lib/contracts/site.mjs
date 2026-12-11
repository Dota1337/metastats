// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten endpoint und http-status (inkl. canonical-Proben).
// Importiert nie contracts.mjs (kein Ring).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPO_ROOT } from './core.mjs';
import { inSetStartWindow, quietPathsFor } from './set-start.mjs';

/**
 * Endpoint-Vertrag: veröffentlichte Artefakte, die weder in einer DB noch im
 * Repo liegen. Das Snapshot-Manifest im Vercel-Blob ist beides — Perf-Schicht
 * und Ausfallpuffer, wenn Supabase klemmt. Veraltet es unbemerkt, liefert die
 * Seite im Ernstfall alte Daten aus und niemand weiß, seit wann.
 */
export async function checkEndpoint(c, r, ctx = {}) {
  // Env hat Vorrang: zieht der Blob-Store um, wird die Umgebung angepasst,
  // nicht das Vertragsregister. `url` ist nur der Fallback für Umgebungen,
  // in denen die Variable nicht gesetzt ist (Workstation, CI).
  const url = process.env[c.urlEnv || ''] || c.url;
  if (!url) return r('error', `keine URL (weder url noch ${c.urlEnv})`);

  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return r('broken', `${url} antwortet HTTP ${res.status}`);

  const body = await res.json();
  const stamp = body[c.dateField];
  if (!stamp) return r('broken', `Antwort hat kein Feld ${c.dateField}`);

  const ageDays = (Date.now() - Date.parse(stamp)) / 86_400_000;
  if (Number.isNaN(ageDays)) return r('broken', `${c.dateField}=${stamp} ist kein Datum`);

  let emptyNote = '';
  if (c.minEntries || c.minPerWave) {
    const raw = body[c.entriesField];
    const n = Array.isArray(raw) ? raw.length : (raw && typeof raw === 'object' ? Object.keys(raw).length : null);
    if (n == null) return r('broken', `Feld ${c.entriesField} fehlt oder ist kein Container`);
    // Set-Start: gemessen leere Ansichten der Route-Spiegel zaehlen mit.
    const emptyRaw = c.emptyField && inSetStartWindow(ctx.day ?? null, c.emptyCountsDays) ? body[c.emptyField] : null;
    const emptyN = Array.isArray(emptyRaw) ? emptyRaw.length : (emptyRaw && typeof emptyRaw === 'object' ? Object.keys(emptyRaw).length : 0);
    if (emptyN > 0) emptyNote = `, ${n} abgelegt + ${emptyN} gemessen leer (Set-Start Tag ${ctx.day})`;
    if (c.minEntries && n + emptyN < c.minEntries) {
      return r('broken', `nur ${n} Einträge${emptyN ? ` + ${emptyN} leer` : ''} (min ${c.minEntries})`);
    }

    // Wellen-Prüfung: die Gesamtsumme ist ein schlechter Wächter, sobald sich
    // die Matrix-Obergrenze verschiebt (Set-Wechsel, Achsen-Revision) — dann
    // wandert die Schwelle mit und niemand merkt, dass eine ganze Welle fehlt.
    // Pro Welle geprüft bleibt die Aussage stabil: der Schlüssel-Präfix vor dem
    // ersten "/" ist der Wellenname (comps, units, items, traits, comps-detail).
    if (c.minPerWave) {
      const keys = Array.isArray(raw) ? raw : Object.keys(raw);
      const seen = {};
      for (const k of keys) {
        const wave = String(k).split('/')[0];
        seen[wave] = (seen[wave] || 0) + 1;
      }
      const short = Object.entries(c.minPerWave)
        .filter(([wave, min]) => (seen[wave] || 0) < min)
        .map(([wave, min]) => `${wave} ${seen[wave] || 0}/${min}`);
      if (short.length) return r('broken', `Welle(n) unter Soll: ${short.join(', ')} (gesamt ${n})`);
    }
  }

  // Feste Werte einzelner Felder. Fehlt das Feld, ist das ok — so laufen
  // Staende durch, die vor dem Feld gebaut wurden. Ein anderer Wert heisst: der
  // Publisher ist auf einen Rueckfall ausgewichen (z.B. compsDetailSource
  // 'fallback' = Detail-Vorrat nach alter Auswahl statt je Listen-Familie).
  for (const [field, want] of Object.entries(c.expectFields || {})) {
    if (body[field] == null) continue;
    if (body[field] !== want) return r('broken', `${field}=${JSON.stringify(body[field])}, erwartet ${JSON.stringify(want)}`);
  }

  return ageDays <= c.maxAgeDays
    ? r('ok', `${ageDays.toFixed(1)}d alt (max ${c.maxAgeDays}d)${emptyNote}`)
    : r('broken', `${ageDays.toFixed(1)}d alt, erlaubt sind ${c.maxAgeDays}d — Veröffentlichung ausgefallen`);
}

/**
 * Status-Vertrag: echte Seiten antworten 200, erfundene 404, Umleitungen
 * (`expectRedirect`: Pfad → Zielpfad) 307/308 mit genau diesem Ziel.
 *
 * Gebaut fuer die 404-Pruefung der Middleware (app/lib/seo/not-found-gate.ts,
 * LoL-Champions: champion-gate.ts mit Umleitung bei falscher Gross/Klein-Schreibung).
 * Der teure Fehler dort ist nicht die durchgelassene Muell-Adresse, sondern
 * die echte Seite, die ploetzlich 404 antwortet — Google wirft sie aus dem
 * Index, und niemand sieht es, weil Besucher von der Liste aus klicken und
 * die Liste weiter funktioniert. Die echten Adressen kommen deshalb aus der
 * Live-Sitemap (je Praefix die ersten `perPrefix`), nicht aus festen
 * Kennungen, die mit dem Set-Wechsel veralten.
 *
 * `expectLangLinks` (Pfad → Sprache, SEO Weg C): die Seite antwortet 200 mit
 * <html lang> der Sprache, und KEIN interner Seiten-Link im HTML verliert den
 * Sprach-Vorsatz. Seiten-Link = erster Pfadteil in `pageRoots` (gleich
 * PAGE_ROOTS in app/lib/lang-path.ts, lang-path.test.mjs prueft das) oder die
 * Startseite. Der ESLint-Waechter faengt feste Texte; das hier faengt Links,
 * die als Variable durchgereicht werden.
 *
 * `expectCompRedirect` (lesbare Comp-Adressen, SEO Weg C L2): die erste
 * Kennung mit `@` aus `source` (Familien-Ziele der Liste) muss je Vorsatz per
 * 307/308 auf `<Vorsatz>/tft/comps/<lesbarer-name>` umleiten, und das Ziel muss
 * 200 antworten. Aus Live-Daten statt einer festen Kennung, die mit dem
 * Set-Wechsel veraltet.
 *
 * `expectStartLinks` (Pfad → Mindestzahl, Startdaten der Comp-Seiten): das
 * erste HTML ohne Cookie enthaelt mindestens so viele verschiedene
 * Comp-Detail-Links. Faellt der Lader still aus (Zwischenstand fehlt,
 * Zeitlimit, Pruefung der Teilmenge schlaegt an), laedt die Seite im Browser
 * weiter und sieht fuer Besucher normal aus — nur Google sieht eine leere
 * Liste. Das hier ist das einzige Signal dafuer.
 *
 * `expectStartText` (Pfad → [Muster, Mindestzahl], Startdaten der
 * Uebersichtsseiten, Soft-404-Plan 26.10.2026): das erste HTML ohne <script>
 * und <style> enthaelt mindestens so viele VERSCHIEDENE Treffer des Musters
 * (meist Detail-Links, sonst Bilder). Gleicher Grund wie bei den Comp-Seiten:
 * ohne Startdaten laedt die Seite im Browser nach, nur Google sieht ein Geruest.
 *
 * `expectLocalNames` (Pfad → [Sprache, erlaubte Zahl], Plan 01.11.2026): im
 * gezeichneten HTML stehen hoechstens so viele englische Item-, Unit- und
 * Synergie-Namen, die in dieser Sprache laut Bundle anders heissen.
 */
export function englishNamesIn(html, lang, bundle = JSON.parse(readFileSync(resolve(REPO_ROOT, 'public', 'tft-assets.json'), 'utf8'))) {
  const seen = new Set();
  for (const map of [bundle.items, bundle.champions, bundle.traits]) {
    for (const e of Object.values(map ?? {})) {
      const local = e?.names?.[lang];
      if (!local || seen.has(e.name)) continue;
      // React schreibt Apostrophe und & im HTML als Entitaet.
      const text = e.name.replace(/&/g, '&amp;').replace(/'/g, '&#x27;');
      if (html.includes(`>${text}<`) || html.includes(`alt="${text}"`) || html.includes(`title="${text}"`)) seen.add(e.name);
    }
  }
  return [...seen];
}

/**
 * `expectCanonical` (Search Console 09.11.2026, „Google hat eine andere Seite
 * als der Nutzer als kanonische Seite bestimmt"): fuer Googlebot steht
 * <title> und <link rel="canonical"> im <head>, und das canonical nennt die
 * Seite selbst. Comp-Seiten kommen aus der Sitemap und aus den Comp-Links im
 * ersten HTML der Listen — genau die Adressen, die Google findet. Bis zum Fix
 * nannten 4 von 40 Sitemap-Comps eine andere Comp, 89 Listen-Links ebenso, und
 * Googlebot bekam auf /champions/… Titel + canonical im <body>.
 */
export function canonicalOf(html) {
  const headEnd = html.indexOf('</head>');
  const link = /<link\b[^>]*\brel="canonical"[^>]*>/i.exec(html);
  const title = /<title\b[^>]*>/i.exec(html);
  return {
    href: link ? (/\bhref="([^"]*)"/.exec(link[0])?.[1] ?? null) : null,
    inHead: !!link && headEnd >= 0 && link.index < headEnd,
    titleInHead: !!title && headEnd >= 0 && title.index < headEnd,
  };
}

const decodedPath = p => {
  let s = p.replace(/\/+$/, '') || '/';
  try { s = decodeURIComponent(s); } catch { /* bleibt kodiert */ }
  return s;
};

/** Trait-Links mit Kennung statt Anzeigename (die Seite nennt den Namen als canonical). */
export function traitIdLinks(html) {
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  return [...new Set([...visible.matchAll(/\shref="(?:\/[a-z]{2})?\/tft\/traits\/((?:DA|TFT\d*|Set\d+)_[^"?#]*)/g)].map(m => m[1]))];
}

/** Spieler-Links im sichtbaren HTML einer Liste: volle Adresse MIT Query
 *  (?region=, &puuid=), so wie Google sie findet; &amp; aufgeloest. */
export function playerLinks(html) {
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  return [...new Set([...visible.matchAll(/\shref="((?:\/[a-z]{2})?\/(?:tft\/)?player\/[^"#]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')))];
}

/**
 * Auswertung der abgerufenen Seiten: [{ path, fetchPath?, kind: 'comp'|'player'|'page', status, html, error }].
 * `path` ist der Pfad ohne Query, gegen den das canonical verglichen wird;
 * `fetchPath` die abgerufene Adresse (Spieler-Links tragen ?region=).
 * Hart (sofort rot): kein 200, canonical/Titel fehlt oder steht im <body>,
 * Trait-Kennungs-Links, eine feste Seite mit fremdem canonical. Weich: Comp-
 * Seiten mit fremdem canonical — bis `maxMismatch` gruen (Katalog-Wechsel am
 * Tag kann einzelne Links kurz verschieben); Spieler-Links, deren canonical
 * eine andere Schreibweise nennt — bis `maxPlayerMismatch` (Liste und
 * Namensverzeichnis koennen nach einer Umbenennung kurz auseinanderliegen).
 */
export function evaluateCanonical(results, { maxMismatch = 0, maxPlayerMismatch = 0 } = {}) {
  const hard = [];
  const soft = [];
  const playerSoft = [];
  const traitIds = new Set();
  for (const p of results) {
    if (p.error || p.status !== 200) { hard.push(`${p.fetchPath || p.path} → ${p.error || `HTTP ${p.status}`}`); continue; }
    const got = canonicalOf(p.html);
    if (!got.href) { hard.push(`${p.path}: kein canonical`); continue; }
    if (!got.inHead) hard.push(`${p.path}: canonical im <body>`);
    if (!got.titleInHead) hard.push(`${p.path}: <title> nicht im <head>`);
    let target;
    try { target = new URL(got.href, 'https://x').pathname; } catch { target = got.href; }
    if (decodedPath(target) !== decodedPath(p.path)) {
      (p.kind === 'comp' ? soft : p.kind === 'player' ? playerSoft : hard).push(`${p.path} → canonical ${decodedPath(target)}`);
    }
    if (p.kind === 'comp') for (const id of traitIdLinks(p.html)) traitIds.add(id);
  }
  if (traitIds.size) hard.push(`${traitIds.size} Trait-Links mit Kennung (z.B. ${[...traitIds].slice(0, 3).join(', ')})`);
  if (soft.length > maxMismatch) hard.push(`${soft.length} Comp-Seiten mit fremdem canonical (erlaubt ${maxMismatch}, z.B. ${soft.slice(0, 3).join('; ')})`);
  if (playerSoft.length > maxPlayerMismatch) hard.push(`${playerSoft.length} Spieler-Links mit fremdem canonical (erlaubt ${maxPlayerMismatch}, z.B. ${playerSoft.slice(0, 3).join('; ')})`);
  return { wrong: hard, mismatches: soft.length, playerMismatches: playerSoft.length };
}

// Comp-Pfade (ohne Sprach-Vorsatz) aus Sitemap und Listen-HTML, ohne die
// Uebersichten unter /tft/comps/.
const COMP_NON_DETAIL = new Set(['atlas', 'community', 'compare']);
export function compDetailPaths(paths) {
  return [...new Set(paths.filter(p => {
    const m = /^\/tft\/comps\/([^/?#]+)$/.exec(p);
    return m && !COMP_NON_DETAIL.has(m[1]);
  }))];
}

async function canonicalProbes(base, spec, quiet = new Set(), quieted = []) {
  const headers = { 'User-Agent': spec.userAgent };
  const res = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return { error: `sitemap.xml antwortet HTTP ${res.status}` };
  const sitemap = [...(await res.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => new URL(m[1]).pathname);
  const linked = [];
  // Feste Listen plus die ersten N Detailseiten je Sitemap-Praefix (Trait-
  // Seiten verlinken Comps aus eigenen Startdaten, detail-data.ts).
  const sources = [...(spec.compLinkSources || [])];
  for (const [prefix, n] of Object.entries(spec.compLinkSitemap || {})) {
    sources.push(...sitemap.filter(p => p.startsWith(prefix) && p.length > prefix.length).slice(0, n));
  }
  for (const src of sources) {
    const page = await fetch(base + src, { headers, signal: AbortSignal.timeout(20_000) });
    if (!page.ok) return { error: `${src} antwortet HTTP ${page.status}` };
    const html = (await page.text()).replace(/<script[\s\S]*?<\/script>/g, ' ');
    for (const m of html.matchAll(/\shref="(\/tft\/comps\/[^"?#]+)/g)) linked.push(m[1]);
  }
  const comps = compDetailPaths([...sitemap, ...linked]).slice(0, spec.maxComps || 150);
  if (comps.length === 0) return { error: 'keine Comp-Seiten in Sitemap und Listen' };
  // Spieler: die ersten N Links je Liste, MIT ?region= abgerufen, verglichen
  // wird nur der Pfad (canonical ohne Query, app/tft/player/[slug]/layout.tsx).
  const players = [];
  for (const [src, n] of Object.entries(spec.playerLinkSources || {})) {
    const page = await fetch(base + src, { headers, signal: AbortSignal.timeout(20_000) });
    if (!page.ok) return { error: `${src} antwortet HTTP ${page.status}` };
    const found = playerLinks(await page.text()).slice(0, n);
    if (found.length < n && quiet.has(src)) { quieted.push(`${src}: ${found.length} Spieler-Links`); continue; }
    if (found.length < n) return { error: `${src}: ${found.length} Spieler-Links im ersten HTML (soll ${n})` };
    players.push(...found);
  }
  const firsts = (spec.sitemapFirst || []).map(prefix => sitemap.find(p => p.startsWith(prefix) && p.length > prefix.length));
  const missing = (spec.sitemapFirst || []).filter((_, i) => !firsts[i]);
  if (missing.length) return { error: `Sitemap ohne Eintraege fuer ${missing.join(', ')}` };
  const todo = [
    ...comps.map(path => ({ path, kind: 'comp' })),
    ...[...new Set(players)].map(href => ({ path: href.split('?')[0], fetchPath: href, kind: 'player' })),
    ...[...firsts, ...(spec.pages || [])].map(path => ({ path, kind: 'page' })),
  ];
  // 4 gleichzeitig: Googlebot wartet auf den Kopf, eine Comp-Seite braucht live ~0,5–2 s.
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < todo.length) {
      const p = todo[next++];
      try {
        const page = await fetch(base + (p.fetchPath || p.path), { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        results.push({ ...p, status: page.status, html: await page.text() });
      } catch (e) {
        results.push({ ...p, error: e?.name === 'TimeoutError' ? 'Zeitlimit' : String(e?.message || e) });
      }
    }
  }));
  return { results, comps: comps.length, players: players.length };
}

export async function checkHttpStatus(c, r, ctx = {}) {
  const base = (process.env[c.baseUrlEnv || ''] || c.baseUrl || '').replace(/\/$/, '');
  if (!base) return r('error', `keine Basis-URL (weder baseUrl noch ${c.baseUrlEnv})`);
  const status = async path => {
    const res = await fetch(base + path, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const location = res.headers.get('location');
    return { code: res.status, target: location ? new URL(location, base).pathname : null };
  };

  const probes = [
    ...(c.expect404 || []).map(path => ({ path, want: 404 })),
    ...Object.entries(c.expectRedirect || {}).map(([path, target]) => ({ path, want: 'redirect', target })),
  ];
  if (c.expectCompRedirect) {
    const res = await fetch(base + c.expectCompRedirect.source, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return r('broken', `${c.expectCompRedirect.source} antwortet HTTP ${res.status}`);
    const slug = ((await res.json())?.targets || []).map(t => t?.slug).find(s => typeof s === 'string' && s.includes('@'));
    if (!slug) return r('broken', `${c.expectCompRedirect.source} liefert keine Kennung mit @`);
    for (const prefix of c.expectCompRedirect.prefixes || ['']) {
      probes.push({ path: `${prefix}/tft/comps/${encodeURIComponent(slug)}`, want: 'readable', prefix });
    }
  }
  if (c.sitemapPrefixes?.length) {
    const res = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return r('broken', `sitemap.xml antwortet HTTP ${res.status}`);
    const paths = [...(await res.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => new URL(m[1]).pathname);
    const empty = [];
    for (const prefix of c.sitemapPrefixes) {
      const hits = paths.filter(p => p.startsWith(prefix) && p.length > prefix.length).slice(0, c.perPrefix || 3);
      if (hits.length === 0) empty.push(prefix);
      for (const path of hits) probes.push({ path, want: 200 });
    }
    if (empty.length) return r('broken', `Sitemap ohne Eintraege fuer ${empty.join(', ')}`);
  }
  const langRedirects = c.expectLangRedirect || [];
  const images = c.expectImages || [];
  const langLinks = Object.entries(c.expectLangLinks || {});
  const startLinks = Object.entries(c.expectStartLinks || {});
  const startText = Object.entries(c.expectStartText || {});
  const localNames = Object.entries(c.expectLocalNames || {});
  for (const [path, spec] of localNames) {
    if (!Array.isArray(spec) || typeof spec[0] !== 'string' || !(spec[1] >= 0)) {
      return r('error', `expectLocalNames ${path}: erwartet [Sprache, erlaubte Zahl]`);
    }
  }
  for (const [path, spec] of startText) {
    if (!Array.isArray(spec) || typeof spec[0] !== 'string' || !(spec[1] > 0)) {
      return r('error', `expectStartText ${path}: erwartet [Muster, Mindestzahl]`);
    }
  }
  if (probes.length === 0 && langLinks.length === 0 && startLinks.length === 0 && startText.length === 0 && langRedirects.length === 0 && images.length === 0 && !c.expectCanonical) {
    return r('error', 'keine Proben (expect404, expectRedirect, sitemapPrefixes, expectLangLinks, expectLangRedirect, expectImages, expectStartLinks, expectStartText und expectCanonical leer)');
  }
  if (c.expectCanonical && !c.expectCanonical.userAgent) return r('error', 'expectCanonical ohne userAgent');

  const wrong = [];
  // Set-Start-Ruhe je Seite: Befunde dieser Pfade stehen im Text, zaehlen nicht.
  const quiet = quietPathsFor(c, ctx.day ?? null);
  const quieted = [];
  let canonical = null;
  if (c.expectCanonical) {
    const got = await canonicalProbes(base, c.expectCanonical, quiet, quieted);
    if (got.error) return r('broken', got.error);
    const ev = evaluateCanonical(got.results, { maxMismatch: c.expectCanonical.maxMismatch ?? 0, maxPlayerMismatch: c.expectCanonical.maxPlayerMismatch ?? 0 });
    wrong.push(...ev.wrong);
    canonical = { pages: got.results.length, comps: got.comps, players: got.players, mismatches: ev.mismatches, playerMismatches: ev.playerMismatches };
  }
  // Adresse folgt der Sprache: Besucher wird umgeleitet, Bots und deutsche Wahl nicht.
  for (const p of langRedirects) {
    const headers = {};
    if (p.cookie) headers.Cookie = `metastats-lang=${p.cookie}`;
    if (p.acceptLanguage) headers['Accept-Language'] = p.acceptLanguage;
    if (p.userAgent) headers['User-Agent'] = p.userAgent;
    if (p.browser) Object.assign(headers, { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' });
    const res = await fetch(base + p.path, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const label = `${p.path} (${JSON.stringify({ cookie: p.cookie, acceptLanguage: p.acceptLanguage, browser: p.browser, userAgent: p.userAgent })})`;
    if (p.to) {
      const target = res.headers.get('location') ? new URL(res.headers.get('location'), base).pathname : null;
      if (res.status !== 307 || target !== p.to) wrong.push(`${label} → ${res.status} ${target} (soll 307 ${p.to})`);
      else if (!/no-store/.test(res.headers.get('cache-control') || '')) wrong.push(`${label}: Weiterleitung ohne no-store`);
    } else {
      const html = await res.text();
      if (res.status !== 200) wrong.push(`${label} → ${res.status} (soll 200)`);
      else if (!new RegExp('<html[^>]*\\slang="' + p.lang + '"').test(html)) wrong.push(`${label}: <html lang> ist nicht ${p.lang}`);
    }
  }
  // Vorschaubilder je Sprache: ohne Set-Cookie, sonst nicht zwischenspeicherbar.
  for (const path of images) {
    const res = await fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    await res.arrayBuffer();
    if (res.status !== 200) wrong.push(`${path} → ${res.status} (soll 200)`);
    else if (res.headers.get('content-type') !== 'image/png') wrong.push(`${path}: Typ ${res.headers.get('content-type')}`);
    else if (res.headers.has('set-cookie')) wrong.push(`${path}: traegt Set-Cookie`);
  }
  const roots = new Set(c.pageRoots || []);
  for (const [path, lang] of langLinks) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { wrong.push(`${path} → ${res.status} (soll 200)`); continue; }
    const html = await res.text();
    // Vercel setzt live data-dpl-id VOR lang, deshalb nicht auf die Reihenfolge verlassen.
    if (!new RegExp('<html[^>]*\\slang="' + lang + '"').test(html)) wrong.push(`${path}: <html lang> ist nicht ${lang}`);
    const own = h => h === `/${lang}` || ['/', '?', '#'].some(sep => h.startsWith(`/${lang}${sep}`));
    const bad = [...html.matchAll(/\shref="([^"]*)"/g)].map(m => m[1]).filter(h => {
      if (!h.startsWith('/') || h.startsWith('//')) return false;
      const first = h.slice(1).split(/[/?#]/, 1)[0];
      return (first === '' || roots.has(first)) && !own(h);
    });
    if (bad.length) wrong.push(`${path}: ${bad.length} Links ohne /${lang} (z.B. ${bad.slice(0, 3).join(', ')})`);
  }
  // Startdaten: ohne Cookie und ohne Filter in der Adresse steht die Comp-Liste
  // schon im ersten HTML. Gezaehlt werden verschiedene Comp-Detail-Links.
  // Bis zu 3 Abrufe, der beste zaehlt: das Zeitlimit von 1,5 s
  // (initial-data.ts) laesst einen kalten Abruf auch mal ohne Startdaten.
  const bestCount = async (path, min, count) => {
    let best = 0;
    let lastCode = 200;
    for (let i = 0; i < 3 && best < min; i++) {
      if (i > 0) await new Promise(res => setTimeout(res, 2000));
      const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
      lastCode = res.status;
      if (!res.ok) continue;
      best = Math.max(best, count(await res.text()));
    }
    return { best, httpNote: lastCode !== 200 ? `, zuletzt HTTP ${lastCode}` : '' };
  };
  for (const [path, min] of startLinks) {
    const { best, httpNote } = await bestCount(path, min, html => new Set([...html.matchAll(/\shref="(?:\/[a-z]{2})?\/tft\/comps\/([^/?#"]+)/g)]
      .map(m => m[1])
      .filter(s => !['atlas', 'community', 'compare'].includes(s))).size);
    if (best < min) wrong.push(`${path}: ${best} Comp-Links im ersten HTML (soll ≥${min}${httpNote})`);
  }
  // Nur Gezeichnetes zaehlt: die Startdaten stehen auch im Flight-Teil der
  // <script>-Bloecke, die Google nicht als Inhalt liest.
  for (const [path, [pattern, min]] of startText) {
    const re = new RegExp(pattern, 'g');
    const { best, httpNote } = await bestCount(path, min, html => new Set(
      [...html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').matchAll(re)].map(m => m[0]),
    ).size);
    if (best < min) (quiet.has(path) ? quieted : wrong).push(`${path}: ${best} Treffer im ersten HTML (soll ≥${min}${httpNote})`);
  }
  // Uebersetzte Namen: gezeichnete englische Namen zaehlen, die in dieser Sprache
  // anders heissen. Faengt die Stelle, die `name` statt `tftLabel` anzeigt.
  for (const [path, [lang, max]] of localNames) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { wrong.push(`${path} → ${res.status} (soll 200)`); continue; }
    const html = (await res.text()).replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ');
    const left = englishNamesIn(html, lang);
    if (left.length > max) wrong.push(`${path}: ${left.length} englische Namen (erlaubt ${max}, z.B. ${left.slice(0, 5).join(', ')})`);
  }
  for (const p of probes) {
    const got = await status(p.path);
    if (p.want === 'redirect') {
      if ((got.code !== 307 && got.code !== 308) || got.target !== p.target) {
        wrong.push(`${p.path} → ${got.code} ${got.target ?? ''} (soll 307/308 → ${p.target})`);
      }
    } else if (p.want === 'readable') {
      const ok = (got.code === 307 || got.code === 308)
        && new RegExp(`^${p.prefix}/tft/comps/[a-z0-9]+(?:-[a-z0-9]+)+$`).test(got.target ?? '');
      if (!ok) {
        wrong.push(`${p.path} → ${got.code} ${got.target ?? ''} (soll 307/308 → ${p.prefix}/tft/comps/<name>)`);
        continue;
      }
      const page = await status(got.target);
      if (page.code !== 200) wrong.push(`${got.target} → ${page.code} (soll 200)`);
    } else if (got.code !== p.want) {
      wrong.push(`${p.path} → ${got.code} (soll ${p.want})`);
    }
  }
  const count = want => probes.filter(p => p.want === want).length;
  const total = probes.length + langLinks.length + startLinks.length + startText.length + localNames.length + (canonical?.pages ?? 0);
  const quietNote = quieted.length ? `; Set-Start-Ruhe (Tag ${ctx.day}): ${quieted.join('; ')}` : '';
  if (canonical && probes.length + langLinks.length + startLinks.length + startText.length + localNames.length === 0) {
    return wrong.length
      ? r('broken', `${wrong.length} Fehler auf ${canonical.pages} Seiten: ${wrong.slice(0, 4).join('; ')}${quietNote}`)
      : r('ok', `${canonical.pages} Seiten mit canonical im Kopf (${canonical.comps} Comps, ${canonical.mismatches} mit fremdem canonical; ${canonical.players} Spieler-Links, ${canonical.playerMismatches} mit anderer Schreibweise)${quietNote}`);
  }
  return wrong.length
    ? r('broken', `${wrong.length}/${total} falsch: ${wrong.slice(0, 4).join('; ')}${quietNote}`)
    : r('ok', `${total} Proben richtig (${count(200)}× 200, ${count(404)}× 404, ${count('redirect')}× Umleitung, ${count('readable')}× lesbare Comp-Adresse, ${langLinks.length}× Sprach-Links, ${startLinks.length + startText.length}× Startdaten${canonical ? `, ${canonical.pages}× canonical` : ''})${quietNote}`);
}

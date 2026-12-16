#!/usr/bin/env node
/**
 * Baut public/tft-patch-notes-{set}.json fuer das laufende Set.
 *
 * Quellen (User 16.12.2026, feedback_riot_api_first):
 *   1. Riots offizielle Notes-Seite (fetchNotes/notesFromHtml aus
 *      detect-tft-bpatches.mjs — derselbe Leser wie fuer die Zahlen-Korrekturen).
 *      Eintraege = Riots Text, Links nur bei eindeutigem Namen
 *      (lib/tft-patch-note-links.mjs). Mid-Patch-Updates als eigene Abschnitte
 *      mit Tag und B-Patch (19.1b …).
 *   2. Nur wenn Riot keine Seite hat (404) oder nicht erreichbar ist:
 *      tactics.tools/info/patch-notes. Ein gespeicherter Riot-Stand wird nie
 *      durch tactics.tools ersetzt.
 *
 * Fehler (Exit 1, Regeln in lib/patch-notes-rules.mjs):
 *   - Riot-Seite da, aber nicht lesbar oder weniger als MIN_PATCH_ENTRIES Eintraege.
 *   - Patch laenger als PENDING_GRACE_DAYS nach Start bei keiner Quelle.
 * Kein Fehler: Patch frisch gestartet und noch ohne Notes (Riot veroeffentlicht
 * am Abend des Patchtags); Riot kurz nicht erreichbar bei gespeichertem Stand.
 *
 * Format:
 *   { set, source, fetchedAt, patches: { "19.2": { source: "riot" | "tactics.tools",
 *     url, scrapedAt, sections: [{ category, day?, patch?, entries: [{ apiName|null,
 *     kind?, displayName, change }] }], counts: { totalEntries, withApiName } } } }
 * Beendete Sets: nur die Datei des laufenden Sets wird geschrieben (17/18 sind
 * eingefroren, lib/patch-notes-rules.test.mjs prueft das).
 */
import { request } from 'node:https';
import { lookup } from 'node:dns';
import { readFileSync, existsSync } from 'node:fs';
import { fetchNotes, headingDay, NOTES_STRUCTURE } from './detect-tft-bpatches.mjs';
import { noteSections } from './lib/tft-riot-notes.mjs';
import { buildLinkIndex, linkSections } from './lib/tft-patch-note-links.mjs';
import { writeJsonIfChanged } from './lib/write-if-changed.mjs';
import { loadCurrentSet } from './lib/current-set.mjs';
import { bundleSetMismatch } from './lib/augment-source-guard.mjs';
import { patchVerdict, pendingVerdict, pendingUntil, basePatchesOf, cutOfDay, keepsRiot, MIN_PATCH_ENTRIES } from './lib/patch-notes-rules.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function lookupIPv4(host) {
  return new Promise((res, rej) => lookup(host, { family: 4 }, (e, a) => e ? rej(e) : res(a)));
}
function get(url) {
  const u = new URL(url);
  return lookupIPv4(u.hostname).then(ip => new Promise((res, rej) => {
    const req = request({
      host: ip, servername: u.hostname, port: 443,
      path: u.pathname + u.search, method: 'GET',
      headers: {
        Host: u.hostname,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        'Accept': 'text/html,application/json,*/*',
      },
    }, r => {
      const c = [];
      r.on('data', x => c.push(x));
      r.on('end', () => {
        if (r.statusCode !== 200) return rej(new Error('HTTP ' + r.statusCode + ' for ' + url));
        res(Buffer.concat(c).toString('utf8'));
      });
    });
    req.on('error', rej);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
    req.end();
  }));
}

function decodeHtml(s) {
  return s
    .replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function stripTags(s) {
  return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

// Extrahiert die apiName aus einem tactics.tools img-src. Pattern:
//   /img/face/tft17_caitlyn.jpg   → TFT17_Caitlyn
//   /img/augments/17NasusCarry1.png → TFT17_Augment_NasusCarry1
//   /static/trait-icons/.../tft17_admin_w.svg → TFT17_Admin_W (Stargazer-Constellations)
// Bei nicht-Set-17 oder unbekanntem Pattern: null (UI zeigt dann plain
// displayName ohne Link).
function apiNameFromImgSrc(src, setNumber) {
  if (!src) return null;
  // Champion face
  let m = /\/img\/face\/tft(\d+)_([a-z0-9]+)\.(jpg|png|webp)/i.exec(src);
  if (m) {
    if (parseInt(m[1], 10) !== setNumber) return null;
    const champ = m[2].charAt(0).toUpperCase() + m[2].slice(1);
    return `TFT${setNumber}_${champ}`;
  }
  // Augment
  m = /\/img\/augments\/(\d+)([A-Za-z0-9]+)\.(png|jpg|svg)/i.exec(src);
  if (m) {
    if (parseInt(m[1], 10) !== setNumber) return null;
    return `TFT${setNumber}_Augment_${m[2]}`;
  }
  // Trait icon (oft mit „new"-prefix bei Constellation-Varianten)
  m = /\/trait-icons\/[^/]*tft(\d+)_([a-z0-9_]+?)(?:_w)?\.svg/i.exec(src);
  if (m) {
    if (parseInt(m[1], 10) !== setNumber) return null;
    // Snake-Case zu PascalCase
    const trait = m[2].split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('_');
    return `TFT${setNumber}_${trait}`;
  }
  return null;
}

// Parsing pro Patch-Notes-Page. tactics.tools rendert pro Section (h2)
// einzelne Entries als `<div class="flex items-center pt-2">` Container
// mit `<img alt="EntityName" src="…tft17_…"/>` + nachfolgendem `<div>`
// mit dem Change-Text. Plus h3-Sub-Sections (z.B. „UNITS: TIER 1") als
// Themen-Untergruppen innerhalb einer h2.
//
// Strategie:
//   1. h2-Sections finden (top-level)
//   2. Pro Section: alle img-Tags mit tactics.tools-src + alt finden
//   3. Pro img: nachfolgenden Change-Text bis zum nächsten img extrahieren
//   4. apiName aus img-src, displayName aus img-alt
function parsePatchNotes(html, setNumber) {
  const sections = [];

  const h2Re = /<h2[^>]*>([\s\S]*?)<\/h2>/g;
  const h2Matches = [];
  let m;
  while ((m = h2Re.exec(html)) !== null) {
    h2Matches.push({ index: m.index, end: m.index + m[0].length, name: stripTags(m[1]) });
  }
  if (h2Matches.length === 0) return [];

  for (let i = 0; i < h2Matches.length; i++) {
    const h2 = h2Matches[i];
    const sectionEnd = i + 1 < h2Matches.length ? h2Matches[i + 1].index : html.length;
    const sectionHtml = html.slice(h2.end, sectionEnd);

    // Pro Section: img-Tags mit tactics.tools-src (= Entity-Marker)
    // Plus die Change-Text-Div direkt danach
    const entries = [];
    const imgRe = /<img[^>]+alt="([^"]*)"[^>]+src="([^"]+tft\.tools[^"]+)"[^>]*\/>/g;
    const imgMatches = [];
    let mi;
    while ((mi = imgRe.exec(sectionHtml)) !== null) {
      imgMatches.push({
        index: mi.index,
        end: mi.index + mi[0].length,
        alt: decodeHtml(mi[1]),
        src: mi[2],
      });
    }

    for (let j = 0; j < imgMatches.length; j++) {
      const img = imgMatches[j];
      const entryEnd = j + 1 < imgMatches.length ? imgMatches[j + 1].index : sectionHtml.length;
      // Change-Text steht im nächsten div oder p nach dem img.
      // Pragmatischer Greedy-Match: erstes `<div ...>TEXT</div>` nach dem img
      // (mit text-Inhalt, nicht nested-img).
      const after = sectionHtml.slice(img.end, entryEnd);
      // Erstes div mit reinem Text-Inhalt (kein img drin)
      const textDivRe = /<div[^>]*>([^<]+?)<\/div>/;
      const dm = textDivRe.exec(after);
      let change = dm ? decodeHtml(stripTags(dm[1])).trim() : '';
      // Fallback: erstes p oder span mit text
      if (!change || change.length < 5) {
        const pm = /<(?:p|span)[^>]*>([^<]+?)<\/(?:p|span)>/.exec(after);
        change = pm ? decodeHtml(stripTags(pm[1])).trim() : '';
      }
      // Fallback 2: nimm den ganzen text nach img bis zum nächsten img
      if (!change || change.length < 5) {
        change = decodeHtml(stripTags(after.slice(0, 500))).trim();
      }
      const apiName = apiNameFromImgSrc(img.src, setNumber);
      if (!change || change.length < 5) continue;
      // Filter: Developer-Notes sind oft sehr lang und gehören eigentlich zur
      // Section, nicht zum Entry. Aber wir akzeptieren das als Best-Effort.
      const displayName = img.alt || '';
      if (!displayName) continue;
      entries.push({ apiName, displayName, change });
    }

    if (entries.length > 0) {
      sections.push({ category: h2.name, entries });
    }
  }
  return sections;
}

const countOf = sections => ({
  totalEntries: sections.reduce((n, x) => n + x.entries.length, 0),
  withApiName: sections.reduce((n, x) => n + x.entries.filter(e => e.apiName).length, 0),
});

async function scrapeTactics(patch, setNumber) {
  const url = `https://tactics.tools/info/patch-notes/${patch}`;
  console.log(`       tactics.tools ${url}`);
  const html = await get(url);
  const sections = parsePatchNotes(html, setNumber);
  return { url, sections, ...countOf(sections) };
}

// Riots Seite eines Basis-Patches → Abschnitte mit Links und B-Patch je Mid-Patch-Tag.
function riotSections(notes, base, cuts, linkIndex) {
  const raw = noteSections(notes.body, { dayOf: label => headingDay(label.toUpperCase(), notes.publishIso) });
  return linkSections(raw, linkIndex).map(sec => {
    const cut = sec.day ? cutOfDay(cuts, base, sec.day) : null;
    return cut ? { ...sec, patch: cut } : sec;
  });
}

async function main() {
  // Patch-Liste aus Argument („19.2,19.1“), --bootstrap = alle gestarteten
  // Patches des Sets, ohne Argument nur der neueste.
  const arg = process.argv[2];
  const live = JSON.parse(readFileSync('public/tft-assets.json', 'utf8'));
  const notThisBundle = bundleSetMismatch(live.set, loadCurrentSet());
  if (notThisBundle) { console.log(`UEBERGANGEN: ${notThisBundle}`); return; }
  const setNumber = live.set;
  const setMeta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const bases = basePatchesOf(setMeta, setNumber, today);
  let todo;
  if (arg === '--bootstrap') todo = bases;
  else if (arg) todo = arg.split(',').map(s => s.trim()).filter(Boolean).map(p => bases.find(b => b.patch === p) ?? { patch: p, from_day: null });
  else todo = bases.slice(-1);
  if (!todo.length) { console.log(`       Set ${setNumber}: noch kein gestarteter Patch im Terminplan — nichts zu tun`); return; }
  const cuts = (setMeta.patchCuts ?? []).filter(c => Number(c?.set) === Number(setNumber));
  const linkIndex = buildLinkIndex(live);

  console.log(`[1/2] Patch-Notes fuer ${todo.map(t => t.patch).join(', ')} (Riot zuerst, tactics.tools als Ersatz)`);
  const out = { set: setNumber, source: 'riot+tactics.tools', fetchedAt: new Date().toISOString(), patches: {} };
  const existingPath = `public/tft-patch-notes-${setNumber}.json`;
  if (existsSync(existingPath)) {
    try { out.patches = JSON.parse(readFileSync(existingPath, 'utf8')).patches || {}; } catch { /* neu aufbauen */ }
  }

  const errors = [];
  for (const { patch, from_day } of todo) {
    const stored = out.patches[patch];
    let riot = null;
    let riotDown = null;
    try {
      riot = await fetchNotes(patch);
    } catch (e) {
      if (e.code === NOTES_STRUCTURE) { errors.push(`${patch}: Riot-Seite nicht lesbar — ${e.message}`); continue; }
      riotDown = e.message;
    }
    if (riot) {
      const sections = riotSections(riot, patch, cuts, linkIndex);
      const counts = countOf(sections);
      console.log(`       Riot ${patch}: ${sections.length} Abschnitte, ${counts.totalEntries} Eintraege, ${counts.withApiName} verlinkt`);
      if (patchVerdict(counts) === 'too-few') {
        errors.push(`${patch}: Riot-Seite da, aber nur ${counts.totalEntries} Eintraege (< ${MIN_PATCH_ENTRIES}) — Seitenaufbau geaendert?`);
        continue;
      }
      out.patches[patch] = { source: 'riot', url: riot.url, scrapedAt: new Date().toISOString(), sections, counts };
      continue;
    }
    console.log(`       Riot ${patch}: ${riotDown ? `nicht erreichbar (${riotDown})` : 'noch keine Seite (404)'}`);
    if (keepsRiot(stored)) { console.log(`       ${patch}: gespeicherter Riot-Stand bleibt`); continue; }
    try {
      const t = await scrapeTactics(patch, setNumber);
      console.log(`       tactics.tools ${patch}: ${t.sections.length} Abschnitte, ${t.totalEntries} Eintraege`);
      if (patchVerdict(t) === 'ok') {
        out.patches[patch] = { source: 'tactics.tools', url: t.url, scrapedAt: new Date().toISOString(), sections: t.sections, counts: { totalEntries: t.totalEntries, withApiName: t.withApiName } };
        continue;
      }
    } catch (e) {
      console.log(`       tactics.tools ${patch}: ${e.message}`);
    }
    if (stored) { console.log(`       ${patch}: gespeicherter Stand (${stored.source ?? 'tactics.tools'}) bleibt`); continue; }
    if (pendingVerdict({ fromDay: from_day, today }) === 'pending') {
      console.log(`       WARTET ${patch}: Start ${from_day}, noch keine Notes — kein Fehler bis einschliesslich ${pendingUntil(from_day)}`);
      continue;
    }
    errors.push(`${patch}: ${from_day ? `seit ${from_day}` : 'ohne Patchstart im Terminplan'} weder bei Riot noch bei tactics.tools`);
  }

  console.log(`[2/2] Write ${existingPath}`);
  writeJsonIfChanged(existingPath, out, d => JSON.stringify(d, null, 2));
  if (errors.length) {
    for (const e of errors) console.error(`FAIL: ${e}`);
    process.exit(1);
  }
  console.log('       done.');
}

// Nur als Skript starten: ein import (z. B. aus einem Test) wuerde sonst
// tactics.tools abrufen und public/tft-patch-notes-<set>.json schreiben.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch(err => { console.error('FAIL:', err.message); process.exit(1); });
}

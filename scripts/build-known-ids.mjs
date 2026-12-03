#!/usr/bin/env node
/**
 * Erzeugt app/lib/seo/known-ids.generated.json: alle Kennungen, zu denen es
 * eine Detailseite gibt (Units, Items, Traits aus jedem public/tft-assets-N.json,
 * Teams aus public/pro-teams.json), dazu die festen Unterseiten neben den
 * dynamischen Segmenten (app/tft/comps/atlas …). Die Middleware beantwortet
 * damit erfundene Adressen mit einer echten 404 (app/lib/seo/not-found-gate.ts,
 * SEO-Plan Schritt 2).
 *
 * Nicht eingecheckt (.gitignore), wie die pro-teams-Derivate: die Datei
 * entsteht im selben Lauf wie die Quellen, die sie liest — in `postinstall`,
 * `build`, `dev` und `pretest`. Damit gibt es keine Kopie, die hinter den
 * Bundles herlaufen kann, und keinen Bot, der sie mitschreiben muss.
 *
 * Bricht NIE ab: fehlt eine Quelle (z. B. tft-set.json steht schon auf dem
 * naechsten Set, dessen Bundle aber noch nicht da ist), wird mit dem
 * gerechnet, was da ist; geht gar nichts, entsteht eine leere Liste, und die
 * Pruefung laesst alles durch. Ein Build darf an dieser Datei nie scheitern.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DST = resolve(ROOT, 'app/lib/seo/known-ids.generated.json');
// Namenstabelle der lesbaren Comp-Adressen (app/lib/tft-comp-path.ts, SEO Weg
// C, L2). Eigene Datei, weil sie auch in den Browser geht (Links) — known-ids
// ist dafuer zu gross. Nur Rohdaten (Kennung → Anzeigename); Schreibweise,
// Zwillinge und Rundlauf regelt allein das TS-Modul.
const DST_NAMES = resolve(ROOT, 'app/lib/tft-comp-names.generated.json');
// Merker fuer /tft/unlocks (app/lib/tft-unlocks.ts): Unlock-Units des laufenden Sets
// mit Freischalt-Bedingung. 0 = Menue-Eintrag weg, Seite 404, nicht in der Sitemap.
const DST_UNLOCKS = resolve(ROOT, 'app/lib/tft-unlocks.generated.json');
// Merker fuer /tft/tools/tables (app/lib/tft-tables-gate.ts): Zahl der Loot-Tabellen des
// laufenden Sets. 0 = Menue-Eintrag weg, Seite 404 (Set 19 startete ohne Tabellen-Datei,
// die Seite zeigte drei leere Reiter).
const DST_TABLES = resolve(ROOT, 'app/lib/tft-tables.generated.json');
// Erstes Set mit lesbaren Adressen. Aeltere Sets bekamen nie welche — Set 17
// haette 8 Traits namens „Stargazer".
export const FIRST_READABLE_SET = 18;
const readJson = p => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

// Routen, deren letztes Segment die Pruefung kennt (not-found-gate.ts).
const GATED_ROUTES = ['tft/units', 'tft/items', 'tft/traits', 'tft/comps', 'teams', 'champions'];

const EMPTY = {
  currentSet: null, sets: [], plausiblePrefixes: [], units: [], items: [], traits: [], teams: [], lolChampions: [],
  staticSegments: {}, itemRedirects: {},
};

// Feste Ordner neben dem dynamischen Segment: app/tft/comps/atlas usw. Kommt
// eine neue Unterseite dazu, steht sie beim naechsten Lauf automatisch hier.
// Routengruppen ((name)/) tauchen in der Adresse nicht auf — ihre Kinder
// zaehlen wie direkte Unterordner.
function staticSegments() {
  const isDir = p => statSync(p).isDirectory();
  const children = dir => readdirSync(dir).filter(name => isDir(join(dir, name)));
  const out = {};
  for (const route of GATED_ROUTES) {
    const dir = join(ROOT, 'app', route);
    if (!existsSync(dir)) continue;
    const names = new Set();
    for (const name of children(dir)) {
      if (/^\(.+\)$/.test(name)) {
        for (const inner of children(join(dir, name))) if (!/^[[(_@]/.test(inner)) names.add(inner);
      } else if (!/^[[(_@]/.test(name)) {
        names.add(name);
      }
    }
    out[route] = [...names].sort();
  }
  return out;
}

// Tabellen-Datei des laufenden Sets: v2 `sections[].tables`, v1 `tables` (Set 18).
export function lootTablesMarker(currentSet, warnings = []) {
  if (!Number.isInteger(currentSet)) return { set: null, count: 0 };
  const file = `public/tft-loot-tables-${currentSet}.json`;
  if (!existsSync(resolve(ROOT, file))) return { set: currentSet, count: 0 };
  try {
    const f = readJson(file);
    const count = Array.isArray(f.sections)
      ? f.sections.reduce((n, s) => n + (Array.isArray(s?.tables) ? s.tables.length : 0), 0)
      : (Array.isArray(f.tables) ? f.tables.length : 0);
    return { set: currentSet, count };
  } catch (e) {
    warnings.push(`${file}: ${e.message}`);
    return { set: currentSet, count: 0 };
  }
}

export function buildKnownIds() {
  const warnings = [];
  let currentSet = null;
  try {
    currentSet = readJson('public/tft-set.json').setNumber;
  } catch (e) {
    warnings.push(`tft-set.json: ${e.message}`);
  }

  const sets = readdirSync(resolve(ROOT, 'public'))
    .map(f => /^tft-assets-(\d+)\.json$/.exec(f)?.[1])
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => a - b);

  const units = new Set(), items = new Set(), traits = new Set();
  const bundles = {};
  for (const set of sets) {
    try {
      const bundle = readJson(`public/tft-assets-${set}.json`);
      bundles[set] = bundle;
      for (const id of Object.keys(bundle.champions || {})) units.add(id);
      for (const id of Object.keys(bundle.items || {})) items.add(id);
      for (const [id, trait] of Object.entries(bundle.traits || {})) {
        traits.add(id);
        // Trait-Liste und Unit-Seiten verlinken den Anzeigenamen; die Seite
        // zeigt unter beiden Adressen dasselbe (E4 im SEO-Plan).
        if (typeof trait?.name === 'string' && trait.name) traits.add(trait.name);
      }
    } catch (e) {
      warnings.push(`tft-assets-${set}.json: ${e.message}`);
    }
  }

  // Kennungen, die im laufenden Set neu auftauchen koennen, bevor das Bundle
  // sie kennt (B-Patch, neues Item): TFT<Set>_ plus die Praefixe ohne
  // Set-Nummer (DA_, TFT_) aus dem juengsten Bundle. Alte Sets (TFT17_ …)
  // zaehlen nicht dazu — dort kommt nichts mehr dazu. Fehlt das Bundle des
  // laufenden Sets noch, nimmt das juengste vorhandene dessen Platz ein.
  const prefixes = new Set();
  if (Number.isInteger(currentSet)) prefixes.add(`TFT${currentSet}_`);
  else warnings.push('tft-set.json ohne setNumber');
  const newest = bundles[currentSet] || bundles[Math.max(...Object.keys(bundles).map(Number))];
  for (const id of [...Object.keys(newest?.champions || {}), ...Object.keys(newest?.traits || {})]) {
    const m = /^([A-Za-z]+)_/.exec(id);
    if (m) prefixes.add(`${m[1]}_`);
  }

  const teams = new Set();
  try {
    const raw = readJson('public/pro-teams.json');
    for (const t of Array.isArray(raw) ? raw : raw.teams || []) {
      if (typeof t?.id === 'string' && t.id) teams.add(t.id);
    }
  } catch (e) {
    warnings.push(`pro-teams.json: ${e.message}`);
  }

  // Steht tft-set.json schon auf dem naechsten Set, das Bundle aber noch
  // nicht da (der Set-Wechsel kommt taeglich automatisch, das Bundle erst mit
  // dem Samstagslauf): dann ist die Liste fuer das neue Set wertlos und wuerde
  // dessen echte Seiten tagelang 404 antworten lassen. Leere Listen = die
  // Pruefung laesst alle TFT-Detailadressen durch, bis das Bundle da ist.
  if (Number.isInteger(currentSet) && !bundles[currentSet]) {
    units.clear();
    items.clear();
    traits.clear();
    warnings.push(`tft-assets-${currentSet}.json fehlt — TFT-Detailadressen ungeprueft, bis es da ist`);
  }

  const sorted = s => [...s].sort();
  const current = Number.isInteger(currentSet) ? bundles[currentSet] : null;
  const redirects = itemRedirectMap(bundles, currentSet);
  return {
    names: compNames(currentSet, bundles, warnings),
    unlocks: {
      set: current ? currentSet : null,
      count: Object.values(current?.champions || {}).filter(c => c?.unlock === true && !c.aliasOf && c.unlockInfo).length,
    },
    tables: lootTablesMarker(currentSet, warnings),
    data: {
      currentSet: Number.isInteger(currentSet) ? currentSet : null,
      sets: Object.keys(bundles).map(Number),
      plausiblePrefixes: sorted(prefixes),
      units: sorted(units),
      items: sorted(items),
      traits: sorted(traits),
      teams: sorted(teams),
      staticSegments: staticSegments(),
      itemRedirects: redirects,
    },
    warnings,
  };
}

// Gleiche Regel wie itemCanonicalId (app/lib/tft-item-path.ts): Augment-/
// Upgrade-/Prismatic-Variante mit gleichnamigem Grund-Item → Grund-Item.
const ITEM_VARIANT = /^(.+?)(?:Augment|_?Upgrade|_Prismatic)$/;
// Unter dieser Laenge gilt die aktive Liste als unfertig (Set-Start, Rueckfall-
// Quelle) — dann keine Weiterleitung. Dieselbe Grenze nutzt itemInCurrentSet.
export const MIN_ACTIVE_ITEMS = 50;

/**
 * Alte Item-Seiten → gleichnamiges Item des laufenden Sets (Google-Duplikate,
 * 03.12.2026). Quelle: Items, die ein aelteres Set aktiv anbot und das laufende
 * nicht. Ziel: das EINE aktive Item des laufenden Sets mit demselben englischen
 * Namen, ueber die canonical-Regel. Mehrdeutige Namen fallen weg. Leer, wenn das
 * Bundle des laufenden Sets fehlt oder seine aktive Liste unfertig ist — sonst
 * zeigten Weiterleitungen auf Kennungen des Vorsets.
 */
export function itemRedirectMap(bundles, currentSet) {
  const current = Number.isInteger(currentSet) ? bundles[currentSet] : null;
  const active = Array.isArray(current?.active?.items) ? current.active.items : [];
  if (active.length < MIN_ACTIVE_ITEMS) return {};
  const items = current.items || {};
  const canonical = id => {
    const base = ITEM_VARIANT.exec(id)?.[1];
    return base && items[id] && items[base] && items[base].name === items[id].name ? base : id;
  };
  const byName = new Map();
  for (const id of active) {
    const name = items[id]?.name;
    if (!name) continue;
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(canonical(id));
  }
  const activeSet = new Set(active);
  const out = {};
  // Juengstes aelteres Set zuerst: dessen Name gilt, wenn eine Kennung in
  // mehreren Sets aktiv war.
  const older = Object.keys(bundles).map(Number).filter(s => s < currentSet).sort((a, b) => b - a);
  for (const set of older) {
    const b = bundles[set];
    for (const id of b?.active?.items || []) {
      if (activeSet.has(id) || id in out) continue;
      const targets = byName.get(b.items?.[id]?.name);
      if (!targets || targets.size !== 1) continue;
      const [target] = targets;
      if (target !== id) out[id] = target;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Anzeigenamen je Set ab FIRST_READABLE_SET: alle Traits, Units nur mit Traits
 * (Monster wie Krug tragen denselben Namen wie die spielbare Form, sind aber
 * nie Carry). Gleiche Rohnamen werden gemeldet — wer gewinnt, entscheidet
 * tft-comp-path.ts.
 */
export function compNames(currentSet, bundles, warnings = []) {
  const sets = {};
  for (const [set, bundle] of Object.entries(bundles)) {
    if (Number(set) < FIRST_READABLE_SET) continue;
    const traits = {}, units = {};
    for (const [id, t] of Object.entries(bundle.traits || {})) {
      if (typeof t?.name === 'string' && t.name) traits[id] = t.name;
    }
    for (const [id, c] of Object.entries(bundle.champions || {})) {
      // Kopien (aliasOf: weitere Match-Kennung derselben Unit, Set 18 TFT18_Akali,
      // Set 19 44 Stueck) bewerben sich nicht um den Namen — sonst gewaenne bei
      // gleichem Praefix die alphabetisch fruehere, nicht die Haupt-Kennung.
      if (c?.aliasOf) continue;
      if (typeof c?.name === 'string' && c.name && Array.isArray(c.traits) && c.traits.length > 0) units[id] = c.name;
    }
    for (const [kind, map] of [['Traits', traits], ['Units', units]]) {
      const byName = {};
      for (const [id, name] of Object.entries(map)) (byName[name] ??= []).push(id);
      for (const [name, ids] of Object.entries(byName)) {
        if (ids.length > 1) warnings.push(`Set ${set}: ${kind} mit gleichem Namen „${name}": ${ids.sort().join(', ')}`);
      }
    }
    sets[set] = { traits, units };
  }
  return { currentSet: Number.isInteger(currentSet) ? currentSet : null, sets };
}

// LoL-Champions (/champions/<id>, SEO-Plan Schritt 6): Kennungen aus Data
// Dragon — lokal gibt es keine Liste (die Sammel-Dateien fuehren Zahlen-Keys).
// Netz nur in build und dev; mit --offline (postinstall, pretest: kein
// Netz-Abhaengigkeit im Test, kein Warten beim Push) bleibt die vorige Liste.
// Scheitert der Abruf, ebenfalls die vorige, sonst leer — dann gleicht die
// Middleware jede Champion-Adresse zur Laufzeit ab (champion-gate.ts). Die
// Liste spart nur diesen Abgleich; eine veraltete Liste fuehrt nie zu einer
// falschen 404, weil Unbekannte immer erst zur Laufzeit geprueft werden.
const LOL_FETCH_MS = 5000; // fuer beide Abrufe zusammen
const DDRAGON = 'https://ddragon.leagueoflegends.com';

function previousLolChampions() {
  try {
    const prev = JSON.parse(readFileSync(DST, 'utf8')).lolChampions;
    return Array.isArray(prev) ? prev.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export async function lolChampionIds({ offline = false } = {}) {
  const previous = previousLolChampions();
  if (offline) return { ids: previous, warning: null };
  const signal = AbortSignal.timeout(LOL_FETCH_MS);
  try {
    const vres = await fetch(`${DDRAGON}/api/versions.json`, { signal });
    if (!vres.ok) throw new Error(`versions.json HTTP ${vres.status}`);
    const version = (await vres.json())?.[0];
    if (typeof version !== 'string') throw new Error('keine Version');
    const res = await fetch(`${DDRAGON}/cdn/${version}/data/en_US/champion.json`, { signal });
    if (!res.ok) throw new Error(`champion.json HTTP ${res.status}`);
    const ids = Object.keys((await res.json())?.data || {}).sort();
    if (ids.length < 100) throw new Error(`nur ${ids.length} Champions`);
    return { ids, warning: null };
  } catch (e) {
    return { ids: previous, warning: `Data Dragon: ${e.message} — vorige LoL-Liste (${previous.length} Champions)` };
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let data = EMPTY;
  let names = { currentSet: null, sets: {} };
  let unlocks = { set: null, count: 0 };
  let tables = { set: null, count: 0 };
  try {
    const built = buildKnownIds();
    data = built.data;
    names = built.names;
    unlocks = built.unlocks;
    tables = built.tables;
    for (const w of built.warnings) console.warn(`[build-known-ids] Warnung: ${w}`);
  } catch (e) {
    console.warn(`[build-known-ids] Warnung: ${e.message} — leere Liste, die 404-Pruefung laesst alles durch`);
  }
  try {
    const lol = await lolChampionIds({ offline: process.argv.includes('--offline') });
    data = { ...data, lolChampions: lol.ids };
    if (lol.warning) console.warn(`[build-known-ids] Warnung: ${lol.warning}`);
  } catch (e) {
    data = { ...data, lolChampions: [] };
    console.warn(`[build-known-ids] Warnung: LoL-Champions: ${e.message}`);
  }
  try {
    mkdirSync(dirname(DST), { recursive: true });
    writeFileSync(DST, JSON.stringify(data) + '\n');
    const seg = Object.entries(data.staticSegments).filter(([, v]) => v.length).map(([k, v]) => `${k}: ${v.join('/')}`).join(', ');
    console.log(`[build-known-ids] Set ${data.currentSet}, Bundles ${data.sets.join('/')}: ${data.units.length} Units, ${data.items.length} Items, ${data.traits.length} Traits, ${data.teams.length} Teams, ${data.lolChampions.length} LoL-Champions, Praefixe ${data.plausiblePrefixes.join(' ')}; feste Unterseiten ${seg || '–'}; Item-Weiterleitungen ${Object.keys(data.itemRedirects || {}).length}`);
  } catch (e) {
    // Auch das darf den aufrufenden Build/Install nicht kippen.
    console.warn(`[build-known-ids] Warnung: ${DST} nicht schreibbar: ${e.message}`);
  }
  // Leere Tabelle = keine lesbaren Links, alles wird durchgelassen.
  try {
    writeFileSync(DST_NAMES, JSON.stringify(names) + '\n');
    const counts = Object.entries(names.sets).map(([s, v]) => `Set ${s}: ${Object.keys(v.traits).length} Traits, ${Object.keys(v.units).length} Units`).join('; ');
    console.log(`[build-known-ids] Comp-Namen: ${counts || 'leer'}`);
  } catch (e) {
    console.warn(`[build-known-ids] Warnung: ${DST_NAMES} nicht schreibbar: ${e.message}`);
  }
  try {
    writeFileSync(DST_UNLOCKS, JSON.stringify(unlocks) + '\n');
    console.log(`[build-known-ids] Unlock-Units: ${unlocks.count} (Set ${unlocks.set ?? '–'})`);
  } catch (e) {
    console.warn(`[build-known-ids] Warnung: ${DST_UNLOCKS} nicht schreibbar: ${e.message}`);
  }
  try {
    writeFileSync(DST_TABLES, JSON.stringify(tables) + '\n');
    console.log(`[build-known-ids] Loot-Tabellen: ${tables.count} (Set ${tables.set ?? '–'})`);
  } catch (e) {
    console.warn(`[build-known-ids] Warnung: ${DST_TABLES} nicht schreibbar: ${e.message}`);
  }
}

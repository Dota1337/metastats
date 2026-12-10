// Gleichlauf-Waechter fuer den Bildpool der TFT-Kopfzone (10.12.2026).
//
// scripts/check-tft-hero-pool.mjs kopiert sechs Werte und die Filterschleife
// aus app/lib/ddragon-splash.ts — bewusst als Kopie: das Skript liegt im
// Box-Ordner, und wuerde es die .ts laden, loeste jede Seiten-Aenderung daran
// einen Box-Deploy samt Dienst-Neustart aus, obwohl die Box das Skript nie
// ausfuehrt (TS/MJS-Plan, Welle 1 → Variante d). Bisher hielt nichts die Kopie
// gleich; eine Skin-Nummer, die nur in einer der beiden KNOWN_MISSING-Listen
// steht, faellt erst im Browser als Loch auf.
//
// Geprueft wird zweierlei:
//   1. die sechs Werte selbst (Muster mit Flags, Namens-Abweichungen, Liste
//      der toten Skins, Form der Splash-Schluessel) — ausgewertet, nicht als Text verglichen, damit
//      Zeilenumbrueche und Kommentare keine Rolle spielen;
//   2. die fertige Pool-Groesse an jedem Bundle in public/ (Set 17, 18, 19 …):
//      Skript ohne Netz gegen tftHeroUnitPool() der Seite. Ob der Pool gross
//      genug ist, prueft das Skript selbst (npm run check:tft-hero-pool) — hier
//      geht es nur um Gleichlauf, sonst wuerde ein leerer Pool (Set 19 seit
//      02.12.2026: eigene Bilder ohne Skin-Nummer → 0) jeden Push sperren.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tftHeroUnitPool } from '../app/lib/ddragon-splash.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NAMES = ['API_PREFIX_RE', 'DDRAGON_ID_ALIAS', 'SKIN_NUM_RE', 'NON_PLAYABLE_RE', 'KNOWN_MISSING', 'SPLASH_KEY_RE'];

/** Wertet die Initialisierung von `const NAME[: Typ] = …;` aus. */
export function extractConstants(src) {
  const out = {};
  for (const name of NAMES) {
    const m = src.replace(/\r\n/g, '\n').match(new RegExp(`\\bconst ${name}(?:\\s*:[^=\\n]+)?\\s*=\\s*([\\s\\S]*?);\\n`));
    if (!m) throw new Error(`${name} nicht gefunden`);
    out[name] = new Function(`return (${m[1]});`)();
  }
  return out;
}

/** Normalform zum Vergleich: Muster als Quelle+Flags, Mengen sortiert. */
function normal(c) {
  return {
    API_PREFIX_RE: [c.API_PREFIX_RE.source, c.API_PREFIX_RE.flags],
    DDRAGON_ID_ALIAS: c.DDRAGON_ID_ALIAS,
    SKIN_NUM_RE: [c.SKIN_NUM_RE.source, c.SKIN_NUM_RE.flags],
    NON_PLAYABLE_RE: [c.NON_PLAYABLE_RE.source, c.NON_PLAYABLE_RE.flags],
    KNOWN_MISSING: [...c.KNOWN_MISSING].sort(),
    SPLASH_KEY_RE: [c.SPLASH_KEY_RE.source, c.SPLASH_KEY_RE.flags],
  };
}

const tsSrc = readFileSync(join(ROOT, 'app/lib/ddragon-splash.ts'), 'utf8');
const mjsSrc = readFileSync(join(ROOT, 'scripts/check-tft-hero-pool.mjs'), 'utf8');

test('Skript und Seite nutzen dieselben sechs Werte', () => {
  assert.deepEqual(normal(extractConstants(mjsSrc)), normal(extractConstants(tsSrc)));
});

test('Gegenprobe: eine tote Skin-Nummer nur auf einer Seite faellt auf', () => {
  const changed = mjsSrc.replace("'Alune_15'", "'Alune_16'");
  assert.notEqual(changed, mjsSrc);
  assert.notDeepEqual(normal(extractConstants(changed)), normal(extractConstants(tsSrc)));
});

test('Gegenprobe: geaendertes Muster faellt auf', () => {
  const changed = mjsSrc.replace('(enemy|pve|minion|npc)', '(enemy|pve|minion)');
  assert.notEqual(changed, mjsSrc);
  assert.notDeepEqual(normal(extractConstants(changed)), normal(extractConstants(tsSrc)));
});

const BUNDLES = readdirSync(join(ROOT, 'public')).filter((f) => /^tft-assets(-\d+)?\.json$/.test(f)).sort();

test('Pool-Groesse je Bundle: Skript = Seite', () => {
  assert.ok(BUNDLES.length >= 2, BUNDLES.join(','));
  const env = { ...process.env, SKIP_NET: '1' };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  let nonEmpty = 0;
  for (const f of BUNDLES) {
    const path = join(ROOT, 'public', f);
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-tft-hero-pool.mjs'), path], { env, encoding: 'utf8' });
    const m = r.stdout.match(/\[tft-hero-pool\] (\d+) Einheiten/);
    assert.ok(m, `${f}: ${r.stdout}${r.stderr}`);
    const pool = tftHeroUnitPool(JSON.parse(readFileSync(path, 'utf8')));
    assert.equal(Number(m[1]), pool.length, f);
    if (pool.length > 0) nonEmpty++;
  }
  // Mindestens ein Set mit echtem Pool, sonst vergleicht der Test nur 0 = 0.
  assert.ok(nonEmpty >= 1, 'kein Bundle mit Bildpool');
});

// ── Feste Zuordnung app/lib/tft-hero-splash.json (Set 19 seit 10.12.2026) ──
// Geprueft wird nur, was kein Datenlauf kaputt machen kann: die Form der Datei,
// dass jede Zuordnung im Pool landet, Skript = Seite als Adressliste und ein
// Bildpool in eingefrorenen Sets. Den Pool des LAUFENDEN Sets prueft der
// Datenlauf als Befund (tft-data-refresh.yml, --befund) — ein harter Test hier
// wuerde beim Set-Wechsel den Daten-Commit sperren (npm test laeuft davor).
const heroSplash = JSON.parse(readFileSync(join(ROOT, 'app/lib/tft-hero-splash.json'), 'utf8'));
const KEY_RE = /^[A-Z][A-Za-z]*_[1-9]\d*$/;

/** Fehler in der Zuordnung; leer = in Ordnung. */
export function splashMapProblems(doc) {
  const out = [];
  for (const [set, map] of Object.entries(doc.sets ?? {})) {
    const seenVal = new Map();
    for (const [api, key] of Object.entries(map)) {
      if (!KEY_RE.test(key)) out.push(`Set ${set} ${api}: Schluessel ${key} ungueltig (Skin 0 oder falsche Form)`);
      if (seenVal.has(key)) out.push(`Set ${set}: ${key} doppelt (${seenVal.get(key)}, ${api})`);
      seenVal.set(key, api);
      if (doc.ausgeschlossen?.[set]?.[api]) out.push(`Set ${set} ${api}: zugeordnet UND ausgeschlossen`);
    }
  }
  return out;
}

test('Zuordnung: gueltige Schluessel, kein Bild doppelt, nichts zugleich ausgeschlossen', () => {
  assert.deepEqual(splashMapProblems(heroSplash), []);
  assert.ok(Object.keys(heroSplash.sets['19']).length >= 2, 'Set 19 ohne Zuordnung');
});

test('Gegenprobe Zuordnung: Grundskin, Doppel und Widerspruch fallen auf', () => {
  assert.equal(splashMapProblems({ sets: { 19: { A: 'Ahri_0' } } }).length, 1);
  assert.equal(splashMapProblems({ sets: { 19: { A: 'ahri_3' } } }).length, 1);
  assert.equal(splashMapProblems({ sets: { 19: { A: 'Ahri_3', B: 'Ahri_3' } } }).length, 1);
  assert.equal(splashMapProblems({ sets: { 19: { A: 'Ahri_3' } }, ausgeschlossen: { 19: { A: 'x' } } }).length, 1);
});

function scriptUrls(path) {
  const env = { ...process.env, SKIP_NET: '1' };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-tft-hero-pool.mjs'), path, '--list'], { env, encoding: 'utf8' });
  return r.stdout.split('\n').filter(l => l.startsWith('URL ')).map(l => l.slice(4).trim());
}

test('Skript = Seite als Adressliste, jedes Bild nur einmal, Zuordnung landet im Pool', () => {
  for (const f of BUNDLES) {
    const path = join(ROOT, 'public', f);
    const bundle = JSON.parse(readFileSync(path, 'utf8'));
    const page = tftHeroUnitPool(bundle).map(u => u.splash.url);
    assert.deepEqual(scriptUrls(path), page, f);
    assert.equal(new Set(page).size, page.length, `${f}: Bild doppelt im Pool`);
    for (const [api, key] of Object.entries(heroSplash.sets[String(bundle.set)] ?? {})) {
      const c = bundle.champions?.[api];
      if (!c || !c.traits?.length) continue; // umbenannt: Befund im Datenlauf, kein Riegel
      assert.ok(page.includes(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${key}.jpg`), `${f}: ${api} → ${key} fehlt`);
    }
  }
});

test('Zuordnung gilt nur im eigenen Set und nur fuer die exakte Kennung', () => {
  const b19 = JSON.parse(readFileSync(join(ROOT, 'public/tft-assets-19.json'), 'utf8'));
  assert.ok(tftHeroUnitPool(b19).length >= 2);
  assert.equal(tftHeroUnitPool({ ...b19, set: 20 }).length, 0, 'Set-19-Zuordnung darf in Set 20 nicht greifen');
  const onlyAlias = { set: 19, champions: { DA_Ahri19: { ...b19.champions.DA_Ahri19 } } };
  assert.equal(tftHeroUnitPool(onlyAlias).length, 0, 'Kopie ohne eigenen Eintrag bekommt kein Bild');
});

test('eingefrorene Sets (aelter als das laufende) haben einen Bildpool', () => {
  const current = JSON.parse(readFileSync(join(ROOT, 'public/tft-set.json'), 'utf8')).setNumber;
  let frozen = 0;
  for (const f of BUNDLES) {
    const bundle = JSON.parse(readFileSync(join(ROOT, 'public', f), 'utf8'));
    if (!(bundle.set < current)) continue;
    frozen++;
    assert.ok(tftHeroUnitPool(bundle).length >= 2, `${f} (Set ${bundle.set}): Kopfzone ohne Bild`);
  }
  assert.ok(frozen >= 1, 'kein eingefrorenes Bundle gefunden');
});

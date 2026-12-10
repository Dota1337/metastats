// Gleichlauf-Waechter fuer den Bildpool der TFT-Kopfzone (10.12.2026).
//
// scripts/check-tft-hero-pool.mjs kopiert fuenf Werte und die Filterschleife
// aus app/lib/ddragon-splash.ts — bewusst als Kopie: das Skript liegt im
// Box-Ordner, und wuerde es die .ts laden, loeste jede Seiten-Aenderung daran
// einen Box-Deploy samt Dienst-Neustart aus, obwohl die Box das Skript nie
// ausfuehrt (TS/MJS-Plan, Welle 1 → Variante d). Bisher hielt nichts die Kopie
// gleich; eine Skin-Nummer, die nur in einer der beiden KNOWN_MISSING-Listen
// steht, faellt erst im Browser als Loch auf.
//
// Geprueft wird zweierlei:
//   1. die fuenf Werte selbst (Muster mit Flags, Namens-Abweichungen, Liste
//      der toten Skins) — ausgewertet, nicht als Text verglichen, damit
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
const NAMES = ['API_PREFIX_RE', 'DDRAGON_ID_ALIAS', 'SKIN_NUM_RE', 'NON_PLAYABLE_RE', 'KNOWN_MISSING'];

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
  };
}

const tsSrc = readFileSync(join(ROOT, 'app/lib/ddragon-splash.ts'), 'utf8');
const mjsSrc = readFileSync(join(ROOT, 'scripts/check-tft-hero-pool.mjs'), 'utf8');

test('Skript und Seite nutzen dieselben fuenf Werte', () => {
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

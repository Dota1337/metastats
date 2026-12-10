// Gleichlauf-Waechter fuer die Shop-Zaehlregel (10.12.2026).
//
// Die Regel „verschiedene Shop-Einheiten je Kostenstufe" steht zweimal:
// app/lib/tft-shop-pool.ts (Odds-Rechner der Seite) und
// scripts/verify-classifications.mjs (pre-push + CI). Bewusst als Kopie: das
// Pruefskript liegt im Box-Ordner, und wuerde es die .ts laden, loeste jede
// Seiten-Aenderung daran einen Box-Deploy samt Dienst-Neustart aus, obwohl
// die Box es nie ausfuehrt (TS/MJS-Plan, Welle 1 → Variante d).
// Bisher pruefte nur der Marker POOL_RULE_V2, dass die TS-Seite existiert —
// nicht, dass beide gleich zaehlen. Das tut dieser Test am ausgelieferten
// Bundle (Set 19 nutzt alle Sonderfaelle: aliasOf, shop:false, unlock).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { deriveUniqueChampsPerCost } from '../app/lib/tft-shop-pool.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('Shop-Einheiten je Kostenstufe: Pruefskript = Seite', () => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/verify-classifications.mjs')], { cwd: ROOT, env, encoding: 'utf8' });
  const m = r.stdout.match(/shop-pool units: (\d+) \/ (\d+) \/ (\d+) \/ (\d+) \/ (\d+)/);
  assert.ok(m, `${r.stdout}${r.stderr}`);
  const script = m.slice(1, 6).map(Number);
  const bundle = JSON.parse(readFileSync(join(ROOT, 'public/tft-assets.json'), 'utf8'));
  const counts = deriveUniqueChampsPerCost(bundle.champions);
  const site = [1, 2, 3, 4, 5].map((c) => counts[c]);
  assert.deepEqual(script, site);
  assert.ok(site.every((n) => n > 0), site.join('/'));
});

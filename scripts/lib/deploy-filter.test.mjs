// Jede app/-Datei, die ein Box-Skript (scripts/**) laedt, muss im
// Pfad-Filter von .github/workflows/deploy-hetzner.yml stehen. Sonst loest eine
// Aenderung nur an dieser Datei keinen Box-Deploy aus, und die Box laeuft still
// mit der alten Fassung weiter (reference_dual_module_patterns). Auch
// mittelbare Importe zaehlen (app/lib/a.mjs importiert ./b.mjs), seit
// 10.12.2026 auch .ts-Dateien und deren Importe (Weiterleitungen .mjs → .ts).
// Die Suche ist dieselbe wie im Lade-Waechter (scripts/lib/import-graph.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseImports, reach, relPath, scriptEntries } from './import-graph.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function filterPaths() {
  const yml = readFileSync(join(ROOT, '.github/workflows/deploy-hetzner.yml'), 'utf8');
  return new Set([...yml.matchAll(/^\s*-\s*'([^']+)'\s*$/gm)].map((m) => m[1]));
}

test('alle von Box-Skripten geladenen app/-Dateien stehen im Deploy-Filter', () => {
  const filter = filterPaths();
  const needed = [...reach(scriptEntries(ROOT))]
    .map(([abs, { by }]) => [relPath(ROOT, abs), relPath(ROOT, by)])
    .filter(([p]) => p.startsWith('app/'));

  assert.ok(needed.length >= 5, `nur ${needed.length} app/-Importe gefunden — Suche kaputt?`);
  const missing = needed.filter(([p]) => !filter.has(p)).map(([p, by]) => `${p} (geladen von ${by})`);
  assert.deepEqual(missing, [], 'fehlen im Pfad-Filter von deploy-hetzner.yml');
});

test('Suche folgt .ts-Weiterleitungen und ueberspringt Typ-Importe (Selbsttest)', () => {
  const files = {
    '/r/scripts/lib/w.mjs': "export * from '../../app/lib/w.ts';",
    '/r/app/lib/w.ts': "import type { T } from './nur-typ.ts';\nimport { k } from './k.mjs';\nexport const w = k;",
    '/r/app/lib/k.mjs': 'export const k = 1;',
    '/r/app/lib/nur-typ.ts': 'export type T = number;',
  };
  // reach liest ueber die Callback-Funktion; resolveSpec prueft die Platte —
  // deshalb hier nur parseImports + Typ-Filter, die Aufloesung deckt der Repo-Test.
  const specs = parseImports(files['/r/app/lib/w.ts']).filter((i) => !i.typeOnly).map((i) => i.spec);
  assert.deepEqual(specs, ['./k.mjs']);
  assert.deepEqual(parseImports(files['/r/scripts/lib/w.mjs']).map((i) => i.spec), ['../../app/lib/w.ts']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isServableIcon, keepServableIcons } from './tft-keep-icons.mjs';
import { mirrorKeyFor } from './tft-image-paths.mjs';

const PUBLIC_DIR = resolve(fileURLToPath(import.meta.url), '../../../public');
const NEW = 'tft/plugins/gamefeatures/set_19/content/augments/x/t_augmenticon_x.png';
const OLD = 'assets/maps/tft/icons/augments/hexcore/x.png';
const norm = s => (s ? s.toLowerCase().replace(/\.tex$/, '.png') : null);

test('nicht auslieferbarer Pfad: Bild des letzten Bundles, sonst leer', () => {
  const items = [
    { apiName: 'A', icon: NEW }, { apiName: 'B', icon: NEW }, { apiName: 'C', icon: NEW }, { apiName: 'D', icon: NEW },
    { apiName: 'E', icon: 'ASSETS/Maps/TFT/Neu.tex' }, { apiName: 'F', icon: 'none' }, { apiName: 'G' },
  ];
  const last = {
    items: { A: { icon: OLD }, D: { icon: NEW }, E: { icon: OLD } },
    augments: { B: { icon: '/tft-extra/augments/19/b.png' } },
  };
  assert.deepEqual(keepServableIcons(items, last, norm), { kept: 2, emptied: ['C', 'D'] });
  // Ein erlaubtes neues Bild (E) gewinnt weiter gegen das alte.
  assert.deepEqual(items.map(i => i.icon), [OLD, '/tft-extra/augments/19/b.png', '', '', 'ASSETS/Maps/TFT/Neu.tex', 'none', undefined]);
  assert.deepEqual(keepServableIcons([{ apiName: 'A', icon: NEW }], null, norm), { kept: 0, emptied: ['A'] });
});

test('auslieferbar: eigene Datei und erlaubte Ordner, sonst nichts', () => {
  for (const ok of [OLD, '/tft-extra/items/19/a.png', 'unknown/8dc562676f27747d.png']) assert.ok(isServableIcon(ok), ok);
  for (const bad of [NEW, '', 'none', null, undefined, 'plugins/x.png']) assert.ok(!isServableIcon(bad), String(bad));
});

// Waechter: laeuft im Datenlauf vor dem Commit. Wechselt die Quelle wieder die
// Pfade, bleiben die alten Daten stehen, statt dass Bilder auf der Seite fehlen.
// Chibis und Tacticians haben eine eigene Basis (companionsIconBase).
test('jeder Bildpfad in den Asset-Bundles ist auf der Seite ladbar', () => {
  const bad = [];
  let checked = 0;
  for (const f of readdirSync(PUBLIC_DIR).filter(n => /^tft-assets.*\.json$/.test(n))) {
    const b = JSON.parse(readFileSync(resolve(PUBLIC_DIR, f), 'utf8'));
    for (const kind of ['items', 'champions', 'traits', 'augments']) {
      for (const [id, e] of Object.entries(b[kind] || {})) {
        for (const field of ['icon', 'tile']) {
          const p = e?.[field];
          if (!p || p === 'none') continue;
          checked++;
          const ok = p.startsWith('/tft-extra/') ? existsSync(PUBLIC_DIR + p) : mirrorKeyFor(p) !== null;
          if (!ok) bad.push(`${f} ${kind} ${id}.${field}: ${p}`);
        }
      }
    }
  }
  assert.ok(checked > 5000, `nur ${checked} Bilder geprueft`);
  assert.deepEqual(bad.slice(0, 20), [], `${bad.length} nicht ladbare Bilder`);
});

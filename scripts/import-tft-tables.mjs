#!/usr/bin/env node
/**
 * Baut public/tft-loot-tables-{set}.json fuer /tft/tools/tables.
 *
 * Die Tabellen stehen je Set als Abschrift in scripts/lib/tft-tables/set<N>.mjs
 * (Set 18: Little Buddy Bot, Set 19: tftflow + tftips, bei Abweichung lolchess.gg).
 * Riot liefert fuer keine dieser Tabellen Wahrscheinlichkeiten. Name und Bild jeder
 * Kennung kommen aus dem Asset-Bundle des Sets; fehlt eine Kennung dort → Exit 1,
 * damit kein Eintrag still ohne Bild und Namen live geht.
 *
 * Aufruf:  node scripts/import-tft-tables.mjs [--set 19] [--offline]
 *   --offline  ohne Pruefung der festen CDragon-Symbole (Netz)
 *
 * Datei-Format: Set 18 Format 1 ({ tables }), ab Set 19 Format 2 ({ version: 2, sections }).
 * Der Leser (app/lib/tft-loot-tables.ts) versteht beide. Coven und Wisps (nur Set 18)
 * sind seit 02.12.2026 entfernt. Aendern sich die Tabellen im Patch: Abschrift anpassen,
 * neu laufen lassen.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createBuilders, addGenericIcons, genericIconPaths, chanceSums } from './lib/tft-tables/build.mjs';
import { set18Tables, SET18_OVERRIDES, SET18_SOURCE } from './lib/tft-tables/set18.mjs';
import { set19Sections, SET19_SOURCES } from './lib/tft-tables/set19.mjs';

const arg = name => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const SET = Number(arg('--set') ?? JSON.parse(readFileSync('public/tft-set.json', 'utf8')).setNumber);
if (!Number.isInteger(SET)) throw new Error('Set-Nummer nicht lesbar');
const OFFLINE = process.argv.includes('--offline');
const bundle = JSON.parse(readFileSync(`public/tft-assets-${SET}.json`, 'utf8'));

let out;
let allTables;
const now = new Date().toISOString();
if (SET === 18) {
  const b = createBuilders(bundle, { overrides: SET18_OVERRIDES });
  allTables = addGenericIcons(set18Tables(b));
  if (b.missing.length) fail(b.missing);
  out = { set: SET, source: SET18_SOURCE, fetchedAt: now, tables: allTables };
} else if (SET === 19) {
  const b = createBuilders(bundle);
  const sections = set19Sections(b);
  allTables = addGenericIcons(sections.flatMap(s => s.tables));
  if (b.missing.length) fail(b.missing);
  out = { version: 2, set: SET, sources: SET19_SOURCES, fetchedAt: now, sections };
} else {
  console.error(`✗ Keine Abschrift fuer Set ${SET} (scripts/lib/tft-tables/set${SET}.mjs anlegen)`);
  process.exit(1);
}

function fail(missing) {
  console.error(`✗ ${missing.length} Kennung(en) nicht im Bundle von Set ${SET}: ${[...new Set(missing)].join(', ')}`);
  process.exit(1);
}

if (!OFFLINE) {
  const dead = [];
  for (const p of genericIconPaths()) {
    const res = await fetch('https://raw.communitydragon.org/latest/game/' + p, { method: 'HEAD' });
    if (!res.ok) dead.push(`${p} (${res.status})`);
  }
  if (dead.length) {
    console.error(`✗ ${dead.length} Symbol(e) fehlen auf CDragon: ${dead.join(', ')}`);
    process.exit(1);
  }
}

writeFileSync(`public/tft-loot-tables-${SET}.json`, JSON.stringify(out, null, 1) + '\n');
console.log(`✓ Set ${SET}: ${allTables.length} Loot-Tabellen${out.sections ? ` in ${out.sections.length} Abschnitten` : ''}`);
console.log('  Summen:', chanceSums(allTables).join(' '));

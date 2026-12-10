#!/usr/bin/env node
// Waechter gegen neue Sicherheitswarnungen in den Abhaengigkeiten.
//
// Warum ueberhaupt: `npm audit` lief bis 19.09.2026 nirgends automatisch. Beim
// ersten Durchgang standen 10 Warnungen offen, zwei davon kritisch. Nach dem
// Aufraeumen (Commit 0077abf, next 16.3.1 -> 16.3.5; 2026-09-30 next 16.3.8 + undici/brace-expansion) ist der Auslieferungsbaum
// nachweislich sauber. 2026-10-24: next 16.4.3, @sentry/nextjs 10.76.2, zod
// 4.6.7; die letzte Ausnahme (braces) wurde am 23.10. zurueckgezogen.
//
// Warum der Ausnahme-Block eine Konstante ist und keine Datei, die sich selbst
// schreibt: eine Ausnahme-Liste erlaubt etwas, und erlauben darf nur ein
// Mensch. Die Zaehl-Deckel (ESLint, Roh-Hex, scripts/lib/cap-ratchet.mjs)
// senken sich seit 10.12.2026 selbst — senken ja, erlauben nie. Jede Ausnahme
// steht hier mit Begruendung im Klartext und muss von Hand entfernt werden.
//
// Zwei Haerten, bewusst unterschiedlich:
//   * Auslieferungs-Baum (`--omit=dev`): harte Null ab "hoch". Heute erreicht,
//     also festgenagelt. Kein Ausnahme-Block, der greift hier nicht.
//   * Werkzeug-Baum (alles inkl. dev): nur die unten gelisteten Kennungen sind
//     erlaubt, alles Unbekannte ab "hoch" ist rot.
//
// Drei Projekte mit eigenem Lockfile, seit 10.12.2026 alle geprueft: bis dahin
// nur der Root, und 22 hohe Warnungen (tar) in scripts/agentdb blieben
// unbemerkt. Die Unterprojekte laufen mit --package-lock-only (braucht keine
// Installation) und harter Null ab "hoch" — keine Ausnahmen.
//   * scripts/agentdb      — lokale Gedaechtnis-Suche (nur Workstations)
//   * apps/overwolf-app    — Companion-Paket
// Dazu: jeder Override in den drei package.json muss noch gebraucht werden
// (scripts/lib/npm-overrides.mjs) — sonst zwingt er nach dem naechsten
// Update still auf einen alten Stand zurueck.
//
// npm wird ueber process.execPath + npm-cli.js gestartet, nicht ueber `npx`
// oder `npm.cmd`: spawn ohne Shell kann .cmd auf Windows nicht starten (EINVAL),
// mit Shell frisst ein Zeitlimit nur die cmd.exe. Siehe der gleiche Trick in
// check-eslint-budget.mjs (Absatz „Nicht ueber npx“).

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findNpmCli, npmCliCandidates } from './lib/npm-cli.mjs';
import { staleOverrides } from './lib/npm-overrides.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNTERPROJEKTE = ['scripts/agentdb', 'apps/overwolf-app'];

// Bekannte, bewusst offene Warnungen. Neue Ausnahmen nur mit Begruendung im
// Klartext eintragen.
const BEKANNT = {};

const ROT_AB = new Set(['high', 'critical']);

function npmCli() {
  const treffer = findNpmCli();
  if (!treffer) {
    console.error('npm-cli.js nicht gefunden neben', process.execPath);
    console.error('Gesucht in:\n  ' + npmCliCandidates().join('\n  '));
    process.exit(1);
  }
  return treffer;
}

const CLI = npmCli();

// Gibt die Befunde als Map GHSA-Kennung -> { paket, schwere, titel } zurueck.
// Bricht hart ab, wenn die Ausgabe leer oder unlesbar ist: `npm audit` endet
// IMMER mit Code 1, sobald irgendetwas offen ist — der Exit-Code taugt also
// nicht als Signal, nur der geparste Inhalt zaehlt. Eine kaputte Ausgabe darf
// nicht als "nichts gefunden" durchgehen.
function audit(extraArgs, label, cwd = REPO) {
  const r = spawnSync(process.execPath, [CLI, 'audit', '--json', ...extraArgs], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });

  if (r.error) {
    console.error(`npm audit (${label}) liess sich nicht starten: ${r.error.message}`);
    process.exit(1);
  }
  const raw = (r.stdout || '').trim();
  if (!raw) {
    console.error(`npm audit (${label}) hat nichts ausgegeben.`);
    if (r.stderr) console.error(r.stderr.trim().split('\n').slice(0, 10).join('\n'));
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    console.error(`npm audit (${label}) hat kein lesbares JSON geliefert: ${e.message}`);
    console.error(raw.slice(0, 400));
    process.exit(1);
  }
  if (!data || typeof data.vulnerabilities !== 'object' || data.vulnerabilities === null) {
    console.error(`npm audit (${label}): unerwartetes Format, kein vulnerabilities-Block.`);
    process.exit(1);
  }

  const befunde = new Map();
  for (const [paket, eintrag] of Object.entries(data.vulnerabilities)) {
    for (const via of eintrag.via || []) {
      if (typeof via !== 'object' || !via.url) continue; // String = nur Weiterleitung auf ein anderes Paket
      const m = /GHSA-[0-9a-z-]+/i.exec(via.url);
      if (!m) continue;
      befunde.set(m[0], {
        paket: via.name || paket,
        schwere: via.severity || eintrag.severity || 'unknown',
        titel: via.title || '',
      });
    }
  }
  return befunde;
}

const prod = audit(['--omit=dev'], 'Auslieferung');
const alle = audit([], 'inkl. Werkzeuge');

const prodRot = [...prod].filter(([, v]) => ROT_AB.has(v.schwere));
const neu = [...alle].filter(([id, v]) => ROT_AB.has(v.schwere) && !BEKANNT[id]);
const verschwunden = Object.keys(BEKANNT).filter((id) => !alle.has(id));

const unterRot = [];
for (const dir of UNTERPROJEKTE) {
  const befunde = audit(['--package-lock-only'], dir, join(REPO, dir));
  for (const [id, v] of befunde) if (ROT_AB.has(v.schwere)) unterRot.push([dir, id, v]);
}

const overrideAlt = [];
for (const dir of ['.', ...UNTERPROJEKTE]) {
  const lies = (f) => JSON.parse(readFileSync(join(REPO, dir, f), 'utf8'));
  for (const o of staleOverrides(lies('package.json'), lies('package-lock.json'))) overrideAlt.push([dir, o]);
}

let fehler = false;

if (prodRot.length) {
  fehler = true;
  console.error(`\nFEHLER: ${prodRot.length} Warnung(en) im ausgelieferten Code — hier gilt harte Null.`);
  for (const [id, v] of prodRot) {
    console.error(`  ${v.schwere.padEnd(8)} ${v.paket} — ${id}${v.titel ? ' — ' + v.titel : ''}`);
  }
  console.error('  Behebung: `npm audit fix`. Haengt es an einer festgeschriebenen');
  console.error('  Version in package.json, dort die Version anheben und `npm install`.');
}

if (neu.length) {
  fehler = true;
  console.error(`\nFEHLER: ${neu.length} neue Warnung(en) ab "hoch", die hier nicht gelistet sind.`);
  for (const [id, v] of neu) {
    console.error(`  ${v.schwere.padEnd(8)} ${v.paket} — ${id}${v.titel ? ' — ' + v.titel : ''}`);
  }
  console.error('  Entweder beheben (`npm audit fix`) oder — mit schriftlicher');
  console.error('  Begruendung — in BEKANNT in scripts/check-npm-audit.mjs aufnehmen.');
}

if (verschwunden.length) {
  fehler = true;
  console.error(`\nFEHLER: ${verschwunden.length} Eintrag/Eintraege in BEKANNT sind erledigt.`);
  for (const id of verschwunden) console.error(`  ${id} — ${BEKANNT[id]}`);
  console.error('  Aus BEKANNT in scripts/check-npm-audit.mjs streichen, damit der');
  console.error('  Deckel nicht heimlich wieder Luft bekommt.');
}

if (unterRot.length) {
  fehler = true;
  console.error(`
FEHLER: ${unterRot.length} Warnung(en) ab "hoch" in den Unterprojekten — hier gilt harte Null.`);
  for (const [dir, id, v] of unterRot) {
    console.error(`  ${dir}: ${v.schwere.padEnd(8)} ${v.paket} — ${id}${v.titel ? ' — ' + v.titel : ''}`);
  }
  console.error('  Behebung im Unterordner: Elternpaket anheben, sonst ein schmaler Override');
  console.error('  { Elternpaket: { Paket: Version } } und npm install --package-lock-only.');
  console.error('  scripts/agentdb danach: Daemon stoppen, install-deps.mjs --force.');
}

if (overrideAlt.length) {
  fehler = true;
  console.error(`
FEHLER: ${overrideAlt.length} Override(s) nicht mehr noetig oder nicht pruefbar.`);
  for (const [dir, o] of overrideAlt) console.error(`  ${dir}/package.json: ${o.eltern} > ${o.paket} — ${o.grund}`);
  console.error('  Override aus package.json streichen und npm install --package-lock-only.');
}

if (fehler) process.exit(1);

console.log(
  `✓ Abhaengigkeiten: Auslieferung sauber (${prod.size} Befund(e), davon 0 ab "hoch"), ` +
    `${Object.keys(BEKANNT).length} bekannte Ausnahme(n) im Werkzeug-Baum, ` +
    `${UNTERPROJEKTE.length} Unterprojekte ohne Warnung ab "hoch", Overrides alle noch noetig.`
);

#!/usr/bin/env node
/**
 * Prüft die Laufzeit-Verträge aus infra/contracts.json gegen die echten DBs.
 *
 * Der zentrale Lauf fängt den Fall ab, den ein Watchdog strukturell nicht
 * sehen kann: eine Pipeline, die gar nicht erst gestartet ist. Ein Watchdog
 * beobachtet Läufe — dieser Check beobachtet Ergebnisse.
 *
 * Usage:
 *   node scripts/check-contracts.mjs                 # alle
 *   node scripts/check-contracts.mjs --id marketvalue/supabase-mirror
 *   node scripts/check-contracts.mjs --owner metastats-daily-crawl.service
 *   node scripts/check-contracts.mjs --json
 *
 * Exit-Codes:
 *   0  alle geprüften Verträge erfüllt (Skips und Warnungen sind ok)
 *   1  mindestens ein Vertrag verletzt oder nicht prüfbar (Fehler)
 *
 * Warnung (`warn`, gelb) = Abweichung ohne Ausfall. Kein Exit-Code, die Unit
 * bleibt gruen; contracts-alert.mjs legt dafuer trotzdem eine Aufgabe an.
 */

import { writeFileSync, mkdirSync, renameSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  loadEnv, loadContracts, checkContract, closePools,
  setStartDay, nextQuietState, quietStateSet,
} from './lib/contracts.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const JSON_OUT = args.includes('--json');
const ONLY_ID = arg('--id');
const ONLY_OWNER = arg('--owner');
const OUT_PATH = arg('--out');

loadEnv();

let contracts = loadContracts();
if (ONLY_ID) contracts = contracts.filter(c => c.id === ONLY_ID);
if (ONLY_OWNER) contracts = contracts.filter(c => c.owner === ONLY_OWNER);

if (contracts.length === 0) {
  console.error('Kein Vertrag passt zum Filter.');
  process.exit(1);
}

// Set-Start-Ruhe (contracts/set-start.mjs): „im neuen Set einmal erfuellt“ je Vertrag,
// gemerkt neben der Status-Datei. Ohne --out (Handlauf) nichts merken.
const QUIET_PATH = OUT_PATH ? join(dirname(OUT_PATH), 'contracts-quiet.json') : null;
const day = setStartDay();
const quietSet = quietStateSet();
let quietPrev = null;
try {
  if (QUIET_PATH && existsSync(QUIET_PATH)) quietPrev = JSON.parse(readFileSync(QUIET_PATH, 'utf8'));
} catch (err) {
  console.error(`[warn] ${QUIET_PATH} nicht lesbar: ${err.message}`);
}
const metOnce = quietPrev && quietPrev.set === quietSet ? (quietPrev.met || {}) : {};

// Laufzeit je Vertrag (ms) steht im Ergebnis. Im Dienstlauf (--out) kommt je
// Vertrag sofort eine Zeile ins Journal: reisst der Lauf die Frist, sieht man
// dort, welcher Vertrag haengt — die Status-Datei entsteht erst am Ende
// (10.12.2026, Lauf 9:09 min bei 10 min Frist). stderr, damit --json sauber bleibt.
const results = [];
for (const c of contracts) {
  const t0 = Date.now();
  // writeState: Vertraege mit eigener Merk-Datei (unit-drift) schreiben nur im Dienstlauf.
  const res = { ...(await checkContract(c, { day, metOnce: Boolean(metOnce[c.id]), writeState: Boolean(OUT_PATH) })), ms: Date.now() - t0 };
  results.push(res);
  if (OUT_PATH) console.error(`[vertrag] ${res.id} ${res.status} ${res.ms} ms`);
}
await closePools();

if (QUIET_PATH && quietSet != null) {
  try {
    const next = nextQuietState(quietPrev, quietSet, contracts, results, new Date().toISOString());
    mkdirSync(dirname(QUIET_PATH), { recursive: true });
    writeFileSync(`${QUIET_PATH}.tmp`, JSON.stringify(next, null, 2));
    renameSync(`${QUIET_PATH}.tmp`, QUIET_PATH);
  } catch (err) {
    console.error(`[warn] ${QUIET_PATH} nicht schreibbar: ${err.message}`);
  }
}

const broken = results.filter(r => r.status === 'broken');
const errored = results.filter(r => r.status === 'error');
const skipped = results.filter(r => r.status === 'skipped');
const warned = results.filter(r => r.status === 'warn');
const ok = results.filter(r => r.status === 'ok');

const report = {
  checkedAt: new Date().toISOString(),
  summary: { ok: ok.length, warn: warned.length, broken: broken.length, error: errored.length, skipped: skipped.length },
  results,
};

if (OUT_PATH) {
  // Best-effort: ein nicht schreibbarer Statuspfad darf den Check nicht kippen.
  try {
    mkdirSync(dirname(OUT_PATH), { recursive: true });
    // tmp + rename: refresh-api liest die Datei (/contracts-status) nie halb.
    writeFileSync(`${OUT_PATH}.tmp`, JSON.stringify(report, null, 2));
    renameSync(`${OUT_PATH}.tmp`, OUT_PATH);
  } catch (err) {
    console.error(`[warn] Status-Datei ${OUT_PATH} nicht schreibbar: ${err.message}`);
  }
}

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const mark = { ok: 'OK    ', warn: 'WARN  ', broken: 'BRUCH ', error: 'FEHLER', skipped: 'skip  ' };
  const width = Math.max(...results.map(r => r.id.length));
  for (const r of results) {
    console.log(`${mark[r.status] ?? r.status} ${r.id.padEnd(width)}  ${r.detail}`);
  }
  console.log(
    `\n${ok.length} erfüllt · ${warned.length} Warnung(en) · ${broken.length} verletzt · ` +
    `${errored.length} nicht prüfbar · ${skipped.length} übersprungen`,
  );
  if (warned.length) {
    console.log('\nWarnungen:');
    for (const r of warned) {
      console.log(`  ${r.id}  (${r.owner})\n    ${r.detail}`);
    }
  }
  if (broken.length || errored.length) {
    console.log('\nVerletzt:');
    for (const r of [...broken, ...errored]) {
      console.log(`  ${r.id}  (${r.owner})\n    ${r.detail}`);
    }
  }
}

process.exit(broken.length || errored.length ? 1 : 0);

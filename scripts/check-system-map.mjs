#!/usr/bin/env node
/**
 * Prüft die generierte Systemkarte gegen den Code.
 *
 * Fängt die Fehlerklasse, die weder tsc noch ein Review sieht: eine Kette, die
 * ins Leere zeigt. Der Marktwert-Sync verschwand genau so — das aufrufende
 * Script lief nicht mehr, und niemand bemerkte, dass der Aufruf dadurch tot
 * war. Diese Prüfung ist statisch und offline, damit sie in pre-push und CI
 * laufen kann.
 *
 * Fehler (Exit 1):
 *   • ExecStart zeigt auf ein Script, das es im Repo nicht gibt
 *   • Unit-Referenz (OnSuccess/Conflicts/After/…) auf eine unbekannte Unit
 *   • ein Timer aktiviert einen Service, den es nicht gibt
 *   • Code startet eine Unit, die es nicht gibt
 *
 * Hinweise (Exit 0):
 *   • Scripts, die von nichts aufgerufen werden
 *   • Services ohne Laufzeit-Vertrag (Abdeckungslücke von infra/contracts.json)
 *
 * Usage: node scripts/check-system-map.mjs [--strict]
 *   --strict  lässt auch Hinweise fehlschlagen
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reach } from './lib/import-graph.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const STRICT = process.argv.includes('--strict');

// Units, die das Betriebssystem stellt — nicht im Repo und das ist korrekt.
const EXTERNAL_UNITS = new Set([
  'postgresql.service',
  'docker.service', // eigene Rechenplaetze (metastats-gh-runner-*)
  'network-online.target',
  'systemd-networkd-wait-online.service',
]);

// Scripts, die bewusst nur manuell laufen (Ops-Werkzeuge, einmalige Migrationen).
// Bewusst kurz halten: jeder Eintrag hier ist eine Ausnahme von der Regel
// "jedes Script hat einen Aufrufer".
const MANUAL_ONLY = new Set([
  'scripts/db-exec.mjs',
  'scripts/build-system-map.mjs',
  'scripts/check-system-map.mjs',
  // Secret-/Env-Rotation — laufen bewusst von Hand, nie automatisch.
  'scripts/deploy-revalidate-secret.mjs',
  'scripts/refresh-supabase-key.mjs',
  'scripts/rotate-refresh-token.mjs',
  'scripts/sync-github-secrets.mjs',
  'scripts/sync-vercel-blob-env.mjs',
  // Ops-Eingriffe und Diagnose.
  'scripts/supabase-restart.mjs',      // Schritt im Supabase-Outage-Runbook
  'scripts/check-companion-data.mjs',
  'scripts/refresh-pros-marketvalue.mjs',
  'scripts/reclassify-match-cache.mjs', // Backlog: 16M Full-Table-Re-Classify
]);

/**
 * Scripts, die pro-teams.json pflegen. Nicht verwaist: /teams, /ligen,
 * homepage-stats und die Transfer-Predictions lesen diese Datei live.
 * crawl-pro-teams laeuft woechentlich (pro-teams-weekly.yml); die uebrigen
 * bewusst NIE automatisch: crawl-rosters-validated ueberschriebe echte Kader
 * mit festen Maerz-Kadern, link-team-rosters nahm im Probelauf 08.11.2026 233
 * Konten das #Tag (pro-players.json traegt keine gepruefte mainAccount mehr).
 */
const TEAM_DATA_MAINTAINERS = new Set([
  'scripts/crawl-pro-teams.mjs',
  'scripts/crawl-rosters-validated.mjs',
  'scripts/link-team-rosters.mjs',
]);

const map = JSON.parse(readFileSync(resolve(ROOT, 'infra', 'system-map.json'), 'utf8'));

const errors = [];
const notes = [];

const unitNames = new Set(map.units.map(u => u.name));
const knownUnit = (n) => unitNames.has(n) || EXTERNAL_UNITS.has(n);

// --- 1. ExecStart-Scripts existieren? ---------------------------------------
for (const u of map.units) {
  for (const s of u.scripts) {
    if (!existsSync(resolve(ROOT, s))) {
      errors.push(`${u.name}: ExecStart zeigt auf ${s} — Datei existiert nicht`);
    }
  }
}

// --- 2. Unit-Referenzen auflösbar? ------------------------------------------
for (const u of map.units) {
  for (const key of ['OnSuccess', 'OnFailure', 'Conflicts', 'Wants', 'After', 'Requires', 'Before']) {
    for (const target of u[key] || []) {
      if (!knownUnit(target)) {
        errors.push(`${u.name}: ${key}=${target} — Unit unbekannt (weder im Repo noch System-Unit)`);
      }
    }
  }
}

// --- 3. Timer aktiviert existierenden Service? ------------------------------
for (const t of map.units.filter(u => u.kind === 'timer')) {
  if (!knownUnit(t.activates)) {
    errors.push(`${t.name}: aktiviert ${t.activates} — Service existiert nicht`);
  }
  const planned = (t.onCalendar?.length || 0) + (t.interval?.length || 0);
  if (planned === 0) {
    errors.push(`${t.name}: weder OnCalendar noch Intervall — der Timer feuert nie`);
  }
}

// --- 4. Code startet existierende Units? ------------------------------------
for (const e of map.scriptEdges.filter(x => x.via === 'systemctl-start')) {
  if (!knownUnit(e.to)) {
    errors.push(`${e.from}: startet ${e.to} — Unit existiert nicht im Repo`);
  }
}

// --- 5. Scripts ohne Aufrufer ------------------------------------------------
const called = new Set();
for (const u of map.units) for (const s of u.scripts) called.add(s);
for (const w of map.workflows) for (const s of w.scripts) called.add(s);
for (const n of map.npmScripts) for (const s of n.scripts) called.add(s);
for (const e of map.scriptEdges) if (e.via === 'spawn') called.add(e.to);

const allScripts = readdirSync(resolve(ROOT, 'scripts'))
  .filter(f => f.endsWith('.mjs'))
  .map(f => `scripts/${f}`);
// Drei Aufrufer, die die Karte nicht kennt (seit 10.12.2026; vorher bestand der
// Hinweis zu ~2/3 aus solchen Dateien): npm test sammelt *.test.mjs per Muster
// (package.json), die Git-Hooks starten Waechter direkt, und was ein Test oder
// ein aufgerufenes Skript importiert, laeuft mit. Nur fuer diesen Hinweis —
// `called` bleibt fuer die Anreicherungs-Pruefung unten unveraendert.
const reached = new Set(called);
for (const s of allScripts) if (s.endsWith('.test.mjs')) reached.add(s);
const hookFiles = [
  ...readdirSync(resolve(ROOT, 'infra/git-hooks')).map(f => `infra/git-hooks/${f}`),
  ...readdirSync(resolve(ROOT, 'scripts/hooks')).filter(f => f.endsWith('.mjs')).map(f => `scripts/hooks/${f}`),
];
for (const h of hookFiles) {
  for (const m of readFileSync(resolve(ROOT, h), 'utf8').matchAll(/scripts\/[A-Za-z0-9_.-]+\.mjs/g)) reached.add(m[0]);
}
const imported = reach([...reached].filter(s => existsSync(resolve(ROOT, s))).map(s => resolve(ROOT, s)));
for (const abs of imported.keys()) {
  const rel = abs.slice(ROOT.length + 1).split('\\').join('/');
  if (/^scripts\/[^/]+\.mjs$/.test(rel)) reached.add(rel);
}
const orphans = allScripts.filter(s => !reached.has(s) && !MANUAL_ONLY.has(s) && !TEAM_DATA_MAINTAINERS.has(s));

// Eingefrorene Live-Daten sind ein echter Befund, kein Aufraeum-Hinweis.
// Den Grundbestand hält pro-teams-weekly.yml aktuell; die hier gelisteten
// Schritte reichern zusätzlich an (Turnierhistorie, Roster-Validierung,
// Account-Verknüpfung) und laufen bisher nur von Hand.
const stranded = [...TEAM_DATA_MAINTAINERS].filter(s => !called.has(s) && existsSync(resolve(ROOT, s)));
if (stranded.length) {
  notes.push(`${stranded.length} Anreicherungs-Schritte für public/pro-teams.json ohne Scheduler (Grundbestand deckt pro-teams-weekly.yml ab):`);
  for (const s of stranded) notes.push(`    ${s}`);
}

// Eine Liste aus 45 Zeilen liest niemand. Werkzeuge, die schon am Namen als
// Einmal-/Diagnose-Skript erkennbar sind, werden nur gezählt; übrig bleibt,
// was tatsächlich verwaist aussieht. Das Muster dient allein der Sortierung
// des Hinweises — es trifft keine Aussage über Korrektheit.
const TOOL_PREFIXES = /^scripts\/(test-|validate-|apply-|enrich-|fix-|import-|restore-|add-historical-|measure-|smoke-|verify-inflight)/;
const tools = orphans.filter(s => TOOL_PREFIXES.test(s));
const suspicious = orphans.filter(s => !TOOL_PREFIXES.test(s));

if (suspicious.length) {
  notes.push(`${suspicious.length} Scripts ohne Aufrufer (Unit/Workflow/npm/spawn):`);
  for (const o of suspicious) notes.push(`    ${o}`);
}
if (tools.length) {
  notes.push(`dazu ${tools.length} offensichtliche Ops-/Testwerkzeuge ohne Aufrufer (erwartbar)`);
}

// --- 6. Services ohne Laufzeit-Vertrag --------------------------------------
// Nicht jeder Service produziert Daten. Überwachung, Hilfsjobs und Dauerdienste
// haben nichts, was man vertraglich zusichern könnte — sie hier zu listen,
// würde den Hinweis dauerhaft verrauschen und damit wertlos machen.
const NO_CONTRACT_NEEDED = new Set([
  'metastats-contracts.service',              // prüft die Verträge selbst
  'metastats-health.service',                 // Überwachung
  'metastats-daily-crawl-watchdog.service',   // Überwachung
  'metastats-marketvalue-watchdog.service',   // Überwachung
  'metastats-build-check.service',            // prüft den Vercel-Build
  'metastats-gh-dispatch.service',            // stößt Workflows an; Fehlschlag meldet box/fehlgeschlagene-dienste
  'metastats-patch-watch.service',            // stößt bei neuem Patch an; Vertrag patch-watch/takt + fehlgeschlagene-dienste
  'metastats-supa-oldset-prune.service',      // Aufräumen; Fehlschlag meldet box/fehlgeschlagene-dienste
  'metastats-phase1-probe.service',           // Diagnose-Sonde
  'metastats-daily-crawl-catchup.service',    // Hilfsjob, startet nur den Crawl neu
  'metastats-daily-crawl-resume.service',     // Hilfsjob, deckt derselbe Vertrag ab
  'metastats-refresh-api.service',            // Dauerdienst, kein Batch-Ergebnis
  'metastats-crawler.service',                // Legacy-Pfad, ruht seit 2026-08-01
  // Companion-Pipeline: die Overwolf-App ist nicht veröffentlicht, es gibt
  // also keine Beobachtungen. Der Aggregator läuft alle 15 Min sauber und
  // meldet "0 observations" — ein Vertrag stünde dauerhaft auf Rot und wäre
  // nach drei Tagen Rauschen. Vor der App-Store-Submission nachziehen.
  'metastats-companion-backfill.service',
  'metastats-position-aggregator.service',
  // Pro-Spieler-Pipeline, STILLGELEGT 2026-09-01. Die Seite /tft/pros ist seit
  // 2026-08-27 aus, der User hat daraufhin auch die Sammlung abgeschaltet:
  // alle vier Units sind auf der Box disabled, der Sonntags-Workflow hat seinen
  // Zeitplan verloren. Die beiden Verträge pro-crawl/roster und
  // pro-crawl/validation-freshness sind im selben Zug entfernt worden — ein
  // Vertrag auf einer Pipeline, die nie wieder läuft, ist entweder ewig grün
  // (Zeilenbestand ändert sich nicht mehr) oder ewig rot (Frische), beides
  // wertloses Rauschen. Die Unit-Dateien bleiben im Repo, weil
  // metastats-marketvalue-snapshot.service Conflicts= auf die Fullsync-Unit
  // trägt und Regel 2 oben sonst mit Abbruch anschlägt.
  'metastats-tft-pro-classify.service',
  'metastats-tft-pro-tpc-roster.service',
  'metastats-tft-pro-fullsync.service',
  'metastats-tft-pro-validator.service',
  // metastats-marketvalue-peaks.service stand bis 10.12.2026 hier („ein
  // minRows-Vertrag stuende dauerhaft rot“). Er hat inzwischen zwei Vertraege,
  // die nicht an der Zeilenzahl haengen: lol-marketvalue/peaks und
  // marketvalue/rekorde (jeder Spieler hat seinen Rekord).
]);

const owners = new Set(Object.keys(map.contractsByOwner));
// Ein Vertrag kann auf die Unit ODER auf das Script hinter ExecStart lauten —
// der Marktwert-Spiegel etwa gehört dem Script, weil ihn zwei Pfade aufrufen.
const covered = (u) => owners.has(u.name) || u.scripts.some(s => owners.has(s));

const uncovered = map.units
  .filter(u => u.kind === 'service' && u.scripts.length
    && !covered(u) && !NO_CONTRACT_NEEDED.has(u.name))
  .map(u => u.name);
if (uncovered.length) {
  notes.push(`${uncovered.length} datenschreibende Services ohne Laufzeit-Vertrag:`);
  for (const s of uncovered) notes.push(`    ${s}`);
}

// --- Ausgabe ----------------------------------------------------------------
if (errors.length) {
  console.log('FEHLER — kaputte Referenzen in der Systemkarte:');
  for (const e of errors) console.log(`  ${e}`);
  console.log('');
}
if (notes.length) {
  console.log('Hinweise:');
  for (const n of notes) console.log(`  ${n}`);
  console.log('');
}
if (!errors.length && !notes.length) console.log('Systemkarte konsistent.');
else console.log(`${errors.length} Fehler, ${notes.filter(n => !n.startsWith('    ')).length} Hinweis-Gruppen.`);

process.exit(errors.length || (STRICT && notes.length) ? 1 : 0);

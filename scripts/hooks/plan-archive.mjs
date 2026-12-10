#!/usr/bin/env node
// Plan-Datei von Hand archivieren oder zurueckholen (Runde 12, 10.12.2026).
//
//   node scripts/hooks/plan-archive.mjs [--reason "neues Thema X"]
//       legt .claude/plan-current.md byte-gleich in .claude/plan-archive/ ab und
//       laesst nur die Zeigerzeile stehen. Fuer Themen, die der Agent selbst
//       beginnt (die Hooks erkennen nur `Code:`-Auftraege und Sitzungsstarts).
//       Danach den neuen Plan UNTER die Zeigerzeile schreiben.
//   node scripts/hooks/plan-archive.mjs --restore [name.md]
//       holt das Archiv aus der Zeigerzeile (oder das genannte) zurueck — fuer
//       Fortsetzungen nach einem Sitzungsstart. Ueberschreibt nie einen
//       laufenden Plan.
//
// Alle Dateizugriffe stehen in lib/plan-archive.mjs: das Schreib-Gate liest
// Skripte, die per `node` gestartet werden, und sperrt eigene Schreibbefehle
// ohne Freigabe (gate-policy pathsWrittenByShell).
import { archivePlan, restorePlan } from './lib/plan-archive.mjs';
import { PLAN_FILE } from './lib/state.mjs';

const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

if (args.includes('--restore')) {
  const name = at('--restore');
  const r = restorePlan(PLAN_FILE, { name: name && !name.startsWith('--') ? name : undefined });
  console.log(r.restored ? `zurueckgeholt: ${r.file}` : `nicht zurueckgeholt: ${r.error}`);
  process.exitCode = r.restored ? 0 : 1;
} else {
  const r = archivePlan(PLAN_FILE, { reason: at('--reason') || 'von Hand' });
  if (r.archived) console.log(`archiviert: ${r.file}`);
  else if (r.skipped) console.log(`nichts zu tun: ${r.skipped}`);
  else console.error(`nicht archiviert: ${r.error}`);
  process.exitCode = r.error ? 1 : 0;
}

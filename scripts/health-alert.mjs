#!/usr/bin/env node
// Gleicht die GitHub-Aufgaben (Label health-alert) mit dem Endzustand ab, den
// die Box gesendet hat. Laeuft in .github/workflows/health-alert.yml, angestossen
// von scripts/health-monitor.mjs, scripts/vercel-build-check.mjs und
// scripts/lol-key-check.mjs. Logik und
// Arten: scripts/lib/health-alert.mjs.
//
// Env: ALERT_SOURCE (health|build|riot), ALERT_ACTIVE (Arten, Komma-getrennt),
//      ALERT_AT (ISO), ALERT_DRY (true = nur ausgeben), GITHUB_TOKEN,
//      GITHUB_REPOSITORY.
// Lokal: node scripts/health-alert.mjs --dry-run (mit den Env-Werten oben).

import { ALERT_LABEL, parseInputs, planOps, isStale } from './lib/health-alert.mjs';
import { makeGh, ownerOf, listIssues, ensureLabel, createIssue, closeIssue, assignOwner } from './lib/gh-issues.mjs';

const DRY = process.argv.includes('--dry-run') || process.env.ALERT_DRY === 'true';
const REPO = process.env.GITHUB_REPOSITORY || 'Dota1337/metastats';
const OWNER = ownerOf(REPO);
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

const input = parseInputs({
  source: process.env.ALERT_SOURCE,
  active: process.env.ALERT_ACTIVE || '',
  at: process.env.ALERT_AT || '',
});
const at = input.at ?? Date.now();
if (isStale(input.at, Date.now())) {
  console.log(`Zustand von ${new Date(input.at).toISOString()} ist aelter als eine Stunde — nicht angewendet.`);
  process.exit(0);
}
if (!TOKEN) throw new Error('GITHUB_TOKEN fehlt');
const gh = makeGh({ repo: REPO, token: TOKEN });

const issues = await listIssues(gh, { label: ALERT_LABEL, state: 'all' });
const ops = planOps({ source: input.source, active: input.active, issues, at, owner: OWNER });

console.log(`Quelle ${input.source}: aktiv ${[...input.active].join(', ') || '(nichts)'}`);
for (const op of ops) console.log(`- ${op.op} ${op.kind}${op.number ? ` #${op.number}` : ''}`);
if (ops.length === 0) console.log('- nichts zu tun');

// Erst die Zuweisung loest die Mail aus; scheitert sie, endet der Lauf rot
// (der Fehler-Melder sieht das), die uebrigen Schritte laufen weiter.
async function assign(number) {
  const why = await assignOwner(gh, number, OWNER);
  if (!why) return;
  console.error(`::error::Aufgabe #${number} ohne Zustaendigen, es geht keine Mail raus: ${why}`);
  process.exitCode = 1;
}

if (!DRY) {
  if (ops.some((o) => o.op === 'create')) {
    await ensureLabel(gh, { name: ALERT_LABEL, color: 'D93F0B', description: 'Meldung der Box-Waechter (automatisch)' });
  }
  for (const op of ops) {
    if (op.op === 'create') {
      const issue = await createIssue(gh, { title: op.title, body: op.body, labels: [ALERT_LABEL] });
      await assign(issue.number);
    } else if (op.op === 'reopen') {
      await gh('PATCH', `/issues/${op.number}`, { state: 'open' });
      const open = issues.find((i) => i.number === op.number);
      if (!open?.assignees?.some((a) => a.toLowerCase() === OWNER.toLowerCase())) await assign(op.number);
      await gh('POST', `/issues/${op.number}/comments`, { body: op.comment });
    } else if (op.op === 'assign') {
      await assign(op.number);
    } else if (op.op === 'close') {
      await closeIssue(gh, op.number);
    }
  }
} else {
  console.log('(trocken — nichts geaendert)');
}

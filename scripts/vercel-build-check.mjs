#!/usr/bin/env node
// Vercel-Build-Health-Check: alle 10 min (systemd-Timer). Liest den letzten
// GitHub-Commit + dessen Vercel-Status (Commit-Status, Kontext „Vercel"). Wenn
// der Status "failure"/"error" ist UND der Commit jünger als 30 min, wird per
// empty-commit + push ein Redeploy getriggert.
//
// Bis 10.12.2026 las die Pruefung die Check-Suite der Vercel-App — die bleibt
// dauerhaft „queued" (Box-Journal 60 Tage: 4.016x queued, 9x unknown, nie ein
// Ergebnis), die Pruefung war also blind. Vercel meldet das Ergebnis als
// Commit-Status (gemessen: 76 von 100 Commits „Vercel=SUCCESS", 24 ohne).
//
// Anti-Loop:
//   - max 1 re-trigger pro 30 min (gate über state.json)
//   - max 3 re-triggers pro 24 h (danach nur Meldung)
//   - Nur re-trigger wenn der jüngste Commit der gefailte ist (=> kein
//     Eingriff bei Builds die der User gerade explizit angestoßen hat)
//
// Config (.env.local oder Hetzner-env):
//   GH_TOKEN                       (Pflicht — Fine-grained PAT mit repo write)
//   HEALTH_ALERT=0                 (Notschalter: nichts melden)
//
// Meldung (seit 10.12.2026, vorher ein nie gesetzter Webhook): nur ein
// gescheiterter Bau, der nicht selbst geheilt wird (Commit zu alt, Tageslimit,
// Neustart gescheitert) → Workflow health-alert.yml, Quelle build, Art
// build-failed (Aufgabe + Mail). Ein angestossener Neustart meldet nichts.
// Gleiche Verzoegerung beim Ausschalten wie die Gesundheitspruefung
// (scripts/lib/health-decide.mjs).
//   VERCEL_CHECK_REPO              (default: Dota1337/metastats)
//   VERCEL_CHECK_BRANCH            (default: main)
//
// Exit: 0 ok · 1 GH_TOKEN fehlt (Unit: SuccessExitStatus=0 1) · 2 GitHub
// nicht lesbar · 3 Meldung nicht zustellbar.
//
// Usage:
//   node scripts/vercel-build-check.mjs              # check + ggf. retrigger
//   node scripts/vercel-build-check.mjs --check      # nur status, kein push

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { applyHysteresis, activeKinds, dispatchPlan, afterDispatch } from './lib/health-decide.mjs';
import { dispatchWorkflow, loadToken } from './lib/gh-workflow-dispatch.mjs';

const STATE_FILE = process.env.BUILD_CHECK_STATE_PATH
  || (existsSync('/var/lib/metastats-health') ? '/var/lib/metastats-health/build-check.json' : 'build-check-state.json');

const REPO_DEFAULT = 'Dota1337/metastats';
const BRANCH_DEFAULT = 'main';
const COOL_DOWN_MS = 30 * 60 * 1000;
const MAX_RETRIGGERS_PER_DAY = 3;
const COMMIT_MAX_AGE_MS = 30 * 60 * 1000;

function loadDotEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/i.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); }
  catch { return { lastRetriggerAt: 0, retriggersLast24h: [], lastSeenSha: '', lastSeenState: 'unknown' }; }
}

function saveState(s) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    console.error(`[state] write failed: ${e.message}`);
  }
}

async function ghApi(method, path, token, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'metastats-build-check',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`GH ${method} ${path} → ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

// Meldung: gewuenschter Endzustand (build-failed an oder aus), Zustellung erst
// nach 204 gemerkt. Aendert state.alerts/state.dispatch.
async function report(state, failing, now, env) {
  state.alerts = applyHysteresis(state.alerts || {}, new Set(failing ? ['build-failed'] : []), now);
  const prev = { sent: '', sentAt: 0, failedAt: 0, failedFp: null, ...(state.dispatch || {}) };
  const fp = dispatchPlan(prev, activeKinds(state.alerts), now);
  if (fp == null || env.HEALTH_ALERT === '0') return;
  const d = await dispatchWorkflow({
    file: 'health-alert.yml',
    token: loadToken(env),
    inputs: { source: 'build', active: fp, at: new Date(now).toISOString() },
  });
  state.dispatch = afterDispatch(prev, fp, d.ok, now);
  console.log(`[meldung] ${fp || 'Bau in Ordnung'} → ${d.ok ? 'angestossen' : `nicht zugestellt (${d.status || d.error})`}`);
  if (!d.ok) process.exitCode = 3;
}

/**
 * Vercel-Ergebnis aus den Commit-Status-Eintraegen (Kontext „Vercel" bzw.
 * „Vercel – <Projekt>"). Mehrere: der schlechteste gewinnt. Ohne Eintrag
 * (Bau uebersprungen oder noch nicht gemeldet): none.
 * @returns {{conclusion: 'failure'|'pending'|'success'|'none', state: string, found: number}}
 */
export function vercelConclusion(statuses) {
  const mine = (statuses || []).filter((x) => x?.context === 'Vercel' || String(x?.context || '').startsWith('Vercel – '));
  const states = mine.map((x) => x.state);
  if (states.some((st) => st === 'failure' || st === 'error')) return { conclusion: 'failure', state: states.find((st) => st === 'failure' || st === 'error'), found: mine.length };
  if (states.includes('pending')) return { conclusion: 'pending', state: 'pending', found: mine.length };
  if (states.includes('success')) return { conclusion: 'success', state: 'success', found: mine.length };
  return { conclusion: 'none', state: 'none', found: mine.length };
}

async function fetchLatestBuildStatus(token, repo, branch) {
  const commit = await ghApi('GET', `/repos/${repo}/commits/${branch}`, token);
  const sha = commit.sha;
  const commitDate = new Date(commit.commit.committer.date).getTime();
  const combined = await ghApi('GET', `/repos/${repo}/commits/${sha}/status?per_page=100`, token);
  const v = vercelConclusion(combined?.statuses);
  return { sha, commitDate, conclusion: v.conclusion, status: v.state, suitesFound: v.found };
}

async function triggerRetrigger(token, repo, branch) {
  // Empty-commit via GH-API ist umständlich (braucht parent SHA + tree).
  // Pragmatischer: workflow-dispatch oder repository-dispatch. Aber unsere
  // production hängt am push-to-main; ein leerer Commit ist der direkte Weg.
  //
  // Schritte:
  //   1. Hol HEAD-Commit
  //   2. Erstelle neuen Commit mit gleichem Tree + Parent = HEAD-SHA + Auto-Message
  //   3. Update branch ref auf neuen Commit
  const head = await ghApi('GET', `/repos/${repo}/branches/${branch}`, token);
  const headSha = head.commit.sha;
  const tree = head.commit.commit.tree.sha;
  const newCommit = await ghApi('POST', `/repos/${repo}/git/commits`, token, {
    message: 'chore: auto-retrigger Vercel deploy (build failure detected)\n\n[skip ci]',
    tree,
    parents: [headSha],
  });
  await ghApi('PATCH', `/repos/${repo}/git/refs/heads/${branch}`, token, {
    sha: newCommit.sha,
    force: false,
  });
  return newCommit.sha;
}

async function main() {
  const env = { ...process.env, ...loadDotEnv('.env.local'), ...loadDotEnv('/etc/metastats-crawler/env') };
  const token = env.GH_TOKEN;
  if (!token) { console.error('FAIL: GH_TOKEN missing'); process.exit(1); }
  const repo = env.VERCEL_CHECK_REPO || REPO_DEFAULT;
  const branch = env.VERCEL_CHECK_BRANCH || BRANCH_DEFAULT;
  const checkOnly = process.argv.includes('--check');

  const state = loadState();
  const now = Date.now();

  let status;
  try { status = await fetchLatestBuildStatus(token, repo, branch); }
  catch (e) {
    console.error(`[ERR] ${e.message}`);
    process.exit(2);
  }

  const ageMin = Math.floor((now - status.commitDate) / 60_000);
  console.log(`[check] HEAD=${status.sha.slice(0, 7)} (${ageMin}m ago) · vercel-status=${status.suitesFound} · status=${status.status} · conclusion=${status.conclusion}`);

  if (checkOnly) return;

  const isFailure = status.conclusion === 'failure';

  if (!isFailure) {
    await report(state, false, now, env);
    state.lastSeenSha = status.sha;
    state.lastSeenState = status.conclusion;
    saveState(state);
    return;
  }

  // Commit muss frisch sein
  if (now - status.commitDate > COMMIT_MAX_AGE_MS) {
    console.log(`[skip] commit ${ageMin}m alt — kein retrigger für ältere Commits`);
    await report(state, true, now, env);
    state.lastSeenSha = status.sha;
    state.lastSeenState = status.conclusion;
    saveState(state);
    return;
  }

  // Rate-Limits prüfen
  state.retriggersLast24h = (state.retriggersLast24h || []).filter(t => now - t < 86_400_000);
  const inCoolDown = now - (state.lastRetriggerAt || 0) < COOL_DOWN_MS;
  const rateLimited = state.retriggersLast24h.length >= MAX_RETRIGGERS_PER_DAY;

  if (inCoolDown) {
    // Ein Neustart des Baus laeuft noch — Meldestand unveraendert lassen.
    console.log('[skip] in cool-down');
    saveState(state);
    return;
  }
  if (rateLimited) {
    console.log(`[skip] Retrigger-Limit (${MAX_RETRIGGERS_PER_DAY}/24h) erreicht`);
    await report(state, true, now, env);
    state.lastSeenSha = status.sha;
    state.lastSeenState = status.conclusion;
    saveState(state);
    return;
  }

  console.log(`[action] triggering empty-commit retrigger for ${status.sha.slice(0, 7)}`);
  try {
    const newSha = await triggerRetrigger(token, repo, branch);
    state.lastRetriggerAt = now;
    state.retriggersLast24h.push(now);
    console.log(`[action] Retrigger ${newSha.slice(0, 7)} · #${state.retriggersLast24h.length}/24h`);
    await report(state, false, now, env);
  } catch (e) {
    console.error(`[action] Retrigger fehlgeschlagen: ${e.message}`);
    await report(state, true, now, env);
  }
  state.lastSeenSha = status.sha;
  state.lastSeenState = status.conclusion;
  saveState(state);
}

// Nur als Skript starten, nicht beim Import (Test von vercelConclusion).
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('vercel-build-check.mjs')) {
  main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
}

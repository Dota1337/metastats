// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart gh-workflow-fresh.
// Importiert nie contracts.mjs (kein Ring).

import { loadToken } from '../gh-workflow-dispatch.mjs';

/**
 * Vertrag gh-workflow-fresh: laeuft ein GitHub-Workflow noch? Totmann fuer den
 * Fehler-Melder (failure-watch.yml): meldet er selbst nichts mehr, faellt das
 * sonst niemandem auf, weil die GitHub-Mails abgeschaltet sind.
 *
 * Gezaehlt wird der juengste abgeschlossene Lauf auf dem Zweig, der nicht
 * abgebrochen wurde (concurrency ersetzt wartende Laeufe durch cancelled).
 * Rot: kein Lauf, letzter Lauf nicht erfolgreich, oder aelter als maxAgeHours.
 * Der Text steht im oeffentlichen Issue: nur Stunden, keine Namen; immer „h“,
 * weil reasonKey nur Ziffern ausblendet.
 */
const GH_RUN_IGNORED = new Set(['cancelled', 'skipped', 'neutral', 'stale']);

export function evaluateGhWorkflowFresh({ runs, now = Date.now(), maxAgeHours }) {
  if (!(maxAgeHours > 0)) return { status: 'error', detail: 'Vertrag ohne gueltige maxAgeHours' };
  const done = (runs ?? [])
    .filter((x) => x?.status === 'completed' && !GH_RUN_IGNORED.has(x.conclusion))
    .sort((a, b) => Date.parse(b.updated_at ?? b.created_at) - Date.parse(a.updated_at ?? a.created_at));
  if (!done.length) return { status: 'broken', detail: 'Kein abgeschlossener Lauf gefunden' };
  const last = done[0];
  const ageH = (now - Date.parse(last.updated_at ?? last.created_at)) / 3_600_000;
  const age = Number.isFinite(ageH) ? `${Math.round(ageH)} h` : 'unbekannt';
  if (last.conclusion !== 'success') return { status: 'broken', detail: `Letzter Lauf endete mit ${last.conclusion} (vor ${age})` };
  if (!(ageH <= maxAgeHours)) return { status: 'broken', detail: `Letzter Lauf vor ${age} (max ${maxAgeHours} h)` };
  return { status: 'ok', detail: `Letzter Lauf erfolgreich, vor ${Math.round(ageH * 60)} min` };
}

/**
 * Antwort ohne Daten → [Stufe, Text]. Ein privates Projekt antwortet ohne
 * gueltigen Schluessel mit 404, ein abgelaufener mit 401: beides muss sichtbar
 * sein, sonst waere die Pruefung still abgeschaltet. Nur Stoerungen bei GitHub
 * (5xx, Abruf-Grenze) bleiben „unbekannt“.
 */
export function ghHttpProblem(res, level = 'broken') {
  if (res.status === 429 || (res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0')) return ['skipped', 'GitHub-Abrufgrenze erreicht — Stand unbekannt'];
  if ([401, 403].includes(res.status)) return [level, `GitHub-Schluessel abgelehnt (HTTP ${res.status}) — abgelaufen oder ohne Leserecht`];
  if (res.status === 404) return [level, 'GitHub findet nichts (HTTP 404) — umbenannt, oder der Schluessel sieht das private Projekt nicht'];
  return ['skipped', `GitHub antwortet HTTP ${res.status} — Stand unbekannt`];
}

// Mit dem Schluessel der Box (GH_TOKEN), wie box-main: das Projekt kann privat sein.
// GitHub nicht erreichbar = unbekannt (skipped); alles andere ohne Daten = rot.
export async function checkGhWorkflowFresh(c, r, ctx = {}) {
  if (!c.repo || !c.workflow) return r('error', 'Vertrag ohne repo oder workflow');
  const token = ctx.token ?? loadToken();
  if (!token) return r('broken', 'GitHub-Schluessel fehlt (GH_TOKEN)');
  let res;
  try {
    res = await (ctx.fetchImpl ?? fetch)(`https://api.github.com/repos/${c.repo}/actions/workflows/${encodeURIComponent(c.workflow)}/runs?branch=${encodeURIComponent(c.branch ?? 'main')}&status=completed&per_page=20`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'metastats-contracts', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return r('skipped', `GitHub nicht erreichbar (${e.name}) — Stand unbekannt`);
  }
  if (!res.ok) return r(...ghHttpProblem(res));
  const body = await res.json();
  const v = evaluateGhWorkflowFresh({ runs: body.workflow_runs, now: Date.now(), maxAgeHours: c.maxAgeHours });
  return r(v.status, v.detail);
}

#!/usr/bin/env node
// Gesundheitspruefung: alle 5 min (systemd-Timer metastats-health). Misst
// Seite, Datenbank und Supabase-Verwaltung und startet die Datenbank nur bei
// einem echten Ausfall neu. Regel und Begruendung: scripts/lib/health-decide.mjs.
//
// Messung je Lauf (parallel):
//   Seite       HEALTH_PROBE_URL (Standard /api/tft/available-patches) — sieht
//               einen DB-Ausfall NICHT (Zwischenspeicher), zaehlt nur fuer „Seite"
//   Datenbank   kleine Abfrage per PostgREST mit dem Server-Schluessel
//   Verwaltung  api.supabase.com …/health (bestaetigt, loest nie allein aus)
//
// Meldungen: Liste aktiver Arten → Workflow health-alert.yml (Aufgabe + Mail),
// nur Faelle, die sich nicht selbst geloest haben. Notschalter:
//   HEALTH_AUTO_RESTART=0   nie neu starten, Meldungen laufen weiter
//   HEALTH_ALERT=0          nichts melden
//
// Zustand: /var/lib/metastats-health/state.json (HEALTH_STATE_PATH fuer Tests).
// Exit 1 heisst „der Waechter selbst ist kaputt" (Zustand nicht schreibbar,
// Schluessel fehlt/abgelehnt, Neustart abgelehnt, Meldung nicht zustellbar),
// nicht „die Datenbank ist krank".
//
//   node scripts/health-monitor.mjs           # ein Lauf
//   node scripts/health-monitor.mjs --check   # nur messen und einordnen

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  classifyDb, classifyMgmt, classifyWeb, normalizeState, toFileState, step, recordAttempt, recordOutcome,
  rawAlerts, applyHysteresis, activeKinds, dispatchPlan, afterDispatch, UNREADABLE,
} from './lib/health-decide.mjs';
import { dispatchWorkflow, loadToken, REPO } from './lib/gh-workflow-dispatch.mjs';
import { fetchOpenJobs, stuckLanes } from './lib/runner-lanes.mjs';
import { BOX_ENV_FILE, readEnvObject } from './lib/env-file.mjs';

const STATE_DIR = '/var/lib/metastats-health';
const STATE_FILE = process.env.HEALTH_STATE_PATH
  || (existsSync(STATE_DIR) || canMkdir(STATE_DIR) ? `${STATE_DIR}/state.json` : 'health-state.json');

const WEB_TIMEOUT_MS = 15_000;
// Deutlich ueber der 20-s-Grenze der Server-Rolle plus Wartezeit auf eine
// freie Verbindung: eine nur langsame DB antwortet dann mit 57014/PGRST003
// (= langsam), erst echtes Schweigen wird zur Zeitueberschreitung (Review
// 10.12.: 25 s waren zu knapp). Laufzeit hoechstens 40 + 15 + 20 s < 180 s.
const DB_TIMEOUT_MS = 40_000;
const MGMT_TIMEOUT_MS = 10_000;
const DB_PROBE_PATH = 'tft_daily_crawl_meta?select=day&limit=1';

function canMkdir(path) {
  try { mkdirSync(path, { recursive: true }); return true; }
  catch { return false; }
}

// Fehlt die Datei: null (erster Lauf). Ist sie da, aber unlesbar: UNREADABLE
// → Tageslimit gilt als erreicht, und es kommt eine Meldung.
function loadStateRaw() {
  let text;
  try { text = readFileSync(STATE_FILE, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? null : UNREADABLE; }
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : UNREADABLE;
  } catch { return UNREADABLE; }
}

// Atomar (tmp + rename): ein halb geschriebener Zustand liest sich als leer
// und hebelte das Tageslimit aus (Audit M4, 2026-06-28). false = nicht
// geschrieben → Exit 1.
function saveState(s) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(toFileState(s), null, 2));
    renameSync(tmp, STATE_FILE);
    return true;
  } catch (e) {
    console.error(`[zustand] nicht geschrieben: ${e.code || e.name}`);
    return false;
  }
}

const transport = (r) => Boolean(r.error);
const netError = (e) => (e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'net');
const netCode = (e) => e?.cause?.code || e?.name || 'Fehler';

async function probeWeb(url) {
  const start = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(WEB_TIMEOUT_MS), cache: 'no-store' });
    await res.arrayBuffer().catch(() => {});
    return { status: res.status, ms: Date.now() - start, error: null };
  } catch (e) {
    return { status: 0, ms: Date.now() - start, error: netError(e), why: netCode(e) };
  }
}

async function probeDb(base, key) {
  if (!base || !key) return { status: 0, ms: 0, code: null, error: null, missing: true };
  const start = Date.now();
  try {
    const res = await fetch(`${base}/rest/v1/${DB_PROBE_PATH}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(DB_TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    let code = null;
    if (!res.ok) {
      try { code = String(JSON.parse(text)?.code ?? '') || null; } catch { /* kein JSON (Gateway) */ }
    }
    return { status: res.status, ms: Date.now() - start, code, error: null };
  } catch (e) {
    return { status: 0, ms: Date.now() - start, code: null, error: netError(e), why: netCode(e) };
  }
}

async function probeMgmt(token, ref) {
  if (!token || !ref) return { off: true };
  const start = Date.now();
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/health?services=db`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(MGMT_TIMEOUT_MS),
    });
    let dbStatus = null;
    if (res.ok) {
      const data = await res.json().catch(() => null);
      dbStatus = Array.isArray(data) ? (data.find((x) => x.name === 'db')?.status || 'unknown') : 'unknown';
    } else {
      await res.arrayBuffer().catch(() => {});
    }
    return { status: res.status, dbStatus, ms: Date.now() - start, error: null };
  } catch (e) {
    return { status: 0, dbStatus: null, ms: Date.now() - start, error: netError(e) };
  }
}

function deriveProjectRef(url) {
  if (!url) return null;
  const m = /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(url);
  return m ? m[1] : null;
}

// POST /restart ohne Rumpf (das alte /restart-services liefert 404, Ausfall
// 2026-06-28). Synchron halten mit scripts/supabase-restart.mjs. Wirft nie.
async function triggerRestart(token, ref) {
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    await res.arrayBuffer().catch(() => {});
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, why: netError(e) };
  }
}

// Warten GitHub-Jobs zu lange auf einen eigenen Rechenplatz? null = nicht lesbar
// (kein Alarm: der Totmann github/fehler-melder meldet einen toten Schluessel).
async function probeRunner(token) {
  if (!token) return null;
  try { return stuckLanes(await fetchOpenJobs({ repo: REPO, token }), Date.now()); }
  catch (e) { console.error(`[rechenplatz] nicht lesbar: ${e?.name === 'TimeoutError' ? 'Zeitueberschreitung' : e?.message}`); return null; }
}

const fmtWeb = (w) => (w.error ? `${w.error}(${w.why})/${w.ms}ms` : `${w.status}/${w.ms}ms`);
const fmtDb = (d) => (d.missing ? 'ohne-schluessel' : d.error ? `${d.error}(${d.why})/${d.ms}ms` : `${d.status}${d.code ? `:${d.code}` : ''}/${d.ms}ms`);
const fmtMgmt = (m) => (m.off ? 'aus' : m.error ? `${m.error}/${m.ms}ms` : `${m.status}:${m.dbStatus || '-'}/${m.ms}ms`);

async function main() {
  const env = { ...process.env, ...readEnvObject('.env.local', { dialect: 'dotenv' }), ...readEnvObject(BOX_ENV_FILE, { dialect: 'dotenv' }) };
  const probeUrl = env.HEALTH_PROBE_URL || 'https://www.metastats.gg/api/tft/available-patches';
  const supaUrl = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const supaRef = deriveProjectRef(supaUrl);
  const mgmtToken = env.SUPABASE_MANAGEMENT_TOKEN;
  const cfg = { autoRestart: env.HEALTH_AUTO_RESTART !== '0', canRestart: Boolean(mgmtToken && supaRef) };
  const checkOnly = process.argv.includes('--check');
  const now = Date.now();

  const [webR, dbR, mgmtR, lanes] = await Promise.all([
    probeWeb(probeUrl),
    probeDb(supaUrl, env.SUPABASE_SERVICE_ROLE_KEY),
    probeMgmt(mgmtToken, supaRef),
    probeRunner(loadToken(env)),
  ]);
  const probes = {
    web: classifyWeb(webR),
    db: dbR.missing ? 'config' : classifyDb(dbR),
    mgmt: classifyMgmt(mgmtR),
  };
  console.log(`[probe] web=${fmtWeb(webR)}→${probes.web} · db=${fmtDb(dbR)}→${probes.db} · verwaltung=${fmtMgmt(mgmtR)}→${probes.mgmt}`);

  if (lanes?.length) console.log(`[rechenplatz] wartet: ${lanes.map((l) => `${l.label} seit ${l.minutes} min`).join(', ')}`);

  // Box-Netz: Seite und DB ohne Transport (Verbindungsfehler ODER eigene
  // Frist) und die Verwaltung ebenso (oder aus) — dann liegt es an der Box.
  // Zwei schnelle Verbindungsfehler (Seite + DB) reichen allein.
  const boxNet = (transport(webR) && transport(dbR) && (mgmtR.off || transport(mgmtR)))
    || (webR.error === 'net' && dbR.error === 'net');
  const raw0 = loadStateRaw();
  if (raw0 === UNREADABLE) console.error('[zustand] Datei unlesbar — Tageslimit gilt als erreicht');
  const prev = normalizeState(raw0, now);
  const st = step(prev, { ...probes, boxNet }, now, cfg);
  if (st.boxNet) console.log('[netz] Seite und Datenbank ohne Verbindung — Box-Netz gestoert, nichts gezaehlt');
  if (st.why) console.log(`[kein Neustart] ${st.why} (keine Antwort ${st.state.dbDownStreak}x in Folge)`);
  if (checkOnly) return;

  // Erst den Zaehlerstand sichern: ist der Zustand nicht schreibbar, gibt es
  // keinen Neustart (das Tageslimit waere nicht gesichert), aber eine Meldung.
  let state = st.state;
  let saveFailed = !saveState(state);
  let restartFailed = false;
  if (st.action === 'restart') {
    const attempt = recordAttempt(state, now);
    if (saveFailed || !saveState(attempt)) {
      saveFailed = true;
      console.error('[aktion] Versuch nicht speicherbar — kein Neustart');
    } else {
      state = attempt;
      console.log(`[aktion] Datenbank-Neustart (keine Antwort ${state.dbDownStreak}x, Verwaltung ${probes.mgmt}, Versuch ${state.restarts.length}/24h)`);
      const rr = await triggerRestart(mgmtToken, supaRef);
      state = recordOutcome(state, rr.ok);
      console.log(`[aktion] Verwaltung: ${rr.ok ? 'angenommen' : `abgelehnt (${rr.status || rr.why})`} HTTP ${rr.status}`);
      restartFailed = !rr.ok;
    }
  }

  const raw = rawAlerts({ state, probes, stepResult: st, now, cfg, saveFailed, runnerStuck: Boolean(lanes?.length) });
  state.alerts = applyHysteresis(state.alerts, raw, now);
  const active = activeKinds(state.alerts);
  let fp = dispatchPlan(state.dispatch, active, now);
  // Ohne schreibbaren Zustand merkt sich der Waechter keine Zustellung: dann
  // hoechstens einmal je Stunde anstossen statt alle 5 min.
  if (saveFailed && new Date(now).getUTCMinutes() >= 5) fp = null;
  let dispatchFailed = false;
  if (fp != null && env.HEALTH_ALERT !== '0') {
    const d = await dispatchWorkflow({
      file: 'health-alert.yml',
      token: loadToken(env),
      inputs: { source: 'health', active: fp, at: new Date(now).toISOString() },
    });
    state.dispatch = afterDispatch(state.dispatch, fp, d.ok, now);
    console.log(`[meldung] ${fp || 'alles in Ordnung'} → ${d.ok ? 'angestossen' : `nicht zugestellt (${d.status || d.error})`}`);
    dispatchFailed = !d.ok;
  }

  if (!saveState(state)) saveFailed = true;
  if (saveFailed || restartFailed || dispatchFailed) process.exitCode = 1;
  if (probes.db === 'config' || probes.mgmt === 'config' || !cfg.canRestart) process.exitCode = 1;
}

main().catch((e) => { console.error('FEHLER:', e?.message || e?.name || 'Error'); process.exitCode = 1; });

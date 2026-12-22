// Gesundheitspruefung (metastats-health, alle 5 min): reine Entscheidungslogik,
// damit sie ohne Netz testbar ist. Das Skript scripts/health-monitor.mjs misst
// nur und fuehrt aus.
//
// Anlass 10.12.2026: in 30 Tagen 16 Datenbank-Neustarts, vor jedem lieferte die
// Seite 200 und nur die Verwaltungs-Schnittstelle von Supabase lief in ihre
// 10-s-Grenze (79 von 82 Fehlproben >= 9 s) — echte Last, kein Ausfall. Ein
// Neustart beendet dann alle laufenden Abfragen, auch die der Besucher. Die
// Seiten-Probe selbst sieht einen Datenbank-Ausfall nicht (alte Liste aus dem
// Zwischenspeicher, tft-supabase-reader.ts:268-286).
//
// Regel jetzt (Plan 10.12., Alternative A2):
//  - Direkte DB-Probe (kleine Tabelle, Server-Schluessel) entscheidet.
//  - Neustart nur, wenn die DB 2 Laeufe in Folge keine Antwort gibt UND die
//    Verwaltung nicht „gesund" meldet (nicht erreichbar zaehlt als nicht
//    gesund) — oder 4 Laeufe in Folge keine Antwort, egal was die Verwaltung
//    sagt (sie kann sich irren).
//  - Langsam (Zeitgrenze 57014, Wartezeit auf Verbindung PGRST003, > 3 s)
//    startet nicht neu: ein Neustart hilft bei Last nur kurz (Runbook A2).
//    Einzige Ausnahme: seit 60 min nicht in Ordnung UND die Verwaltung meldet
//    ausdruecklich „krank" (eingefrorene DB, die nur noch Wartefehler liefert).
//  - Box-Netz gestoert (Seite UND DB ohne Transport — Verbindungsfehler oder
//    eigene Frist): nichts zaehlen.
//  - Versuch zaehlen und speichern, BEVOR die Verwaltung gerufen wird.
//  - Review 10.12. (logic-flow-critic): Frist der DB-Probe 40 s (> 20 s
//    Server-Grenze + Wartezeit auf Verbindung), alte Felder fuer einen
//    Rueckbau mitschreiben, unlesbarer Zustand = Tageslimit erreicht.
//
// Meldungen: gewuenschter Endzustand je Art (Liste aktiver Arten), damit ein
// erneutes Senden nichts verdoppelt. Eine Art geht erst nach 2 Laeufen ohne
// Befund wieder aus.

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;

export const HEALTH_CFG = Object.freeze({
  slowMs: 3_000,
  restartAfterDown: 2,
  restartAloneAfterDown: 4,
  coolDownMs: 30 * MIN,
  slowRestartMs: 60 * MIN,
  maxRestarts24h: 4,
  dbDownAlertMs: 30 * MIN,
  dbSlowAlertMs: 30 * MIN,
  webDownAlertMs: 15 * MIN,
  restartsAlertCount: 2,
  clearAfterRuns: 2,
  configAfterRuns: 2,
  resendMs: 6 * H,
  retryDispatchMs: 15 * MIN,
});

// --------------------------------------------------------------- Einordnung

const DOWN_HTTP = new Set([408, 502, 503, 520, 521, 522, 523, 524]);
const PGRST_DOWN = new Set(['PGRST000', 'PGRST001', 'PGRST002']);   // keine DB-Verbindung
const PG_DOWN = new Set(['57P01', '57P02', '57P03', '53300']);         // Abschaltung, Start, zu viele Verbindungen

/**
 * DB-Probe → ok | slow | down | net | config.
 * error: 'timeout' (eigene Frist) | 'net' (keine Verbindung) | null.
 */
export function classifyDb({ status = 0, ms = 0, code = null, error = null } = {}) {
  if (error === 'timeout') return 'down';
  if (error) return 'net';
  if (status >= 200 && status < 300) return ms > HEALTH_CFG.slowMs ? 'slow' : 'ok';
  if (code === '57014' || code === 'PGRST003' || status === 429) return 'slow';
  if (PGRST_DOWN.has(code) || PG_DOWN.has(code) || DOWN_HTTP.has(status)) return 'down';
  if (status === 504) return 'down';
  if (status === 401 || status === 403 || status === 404 || code === '42501' || /^PGRST[123]\d\d$/.test(code || '')) return 'config';
  if (status >= 500) return 'down';
  return 'config';
}

/** Verwaltungs-Schnittstelle → healthy | transition | unhealthy | unreachable | config | off. */
export function classifyMgmt({ status = 0, dbStatus = null, error = null, off = false } = {}) {
  if (off) return 'off';
  if (error) return 'unreachable';
  if (status === 401 || status === 403) return 'config';
  if (status < 200 || status >= 300) return 'unreachable';
  if (dbStatus === 'ACTIVE_HEALTHY') return 'healthy';
  if (dbStatus === 'COMING_UP' || dbStatus === 'RESTARTING') return 'transition';
  return 'unhealthy';
}

/** Seiten-Probe → ok | client | down | net. */
export function classifyWeb({ status = 0, error = null } = {}) {
  if (error === 'timeout') return 'down';
  if (error) return 'net';
  if (status > 0 && status < 400) return 'ok';
  if (status >= 400 && status < 500) return 'client';
  return 'down';
}

// --------------------------------------------------------------- Zustand

function normalizeAlerts(a) {
  const out = {};
  if (!a || typeof a !== 'object') return out;
  for (const [k, v] of Object.entries(a)) {
    if (!/^[a-z0-9-]{2,40}$/.test(k) || !v || !Number.isFinite(v.since)) continue;
    out[k] = { since: v.since, clear: Number.isInteger(v.clear) && v.clear >= 0 ? v.clear : 0 };
  }
  return out;
}

function normalizeDispatch(d) {
  const x = d && typeof d === 'object' ? d : {};
  return {
    sent: typeof x.sent === 'string' ? x.sent : '',
    sentAt: Number.isFinite(x.sentAt) ? x.sentAt : 0,
    failedAt: Number.isFinite(x.failedAt) ? x.failedAt : 0,
    failedFp: typeof x.failedFp === 'string' ? x.failedFp : null,
  };
}

/** Marke fuer eine vorhandene, aber unlesbare Zustandsdatei (loadState im Skript). */
export const UNREADABLE = Symbol('unreadable');

/**
 * Zustand aus der Datei, auch aus dem alten Format (restartsLast24h,
 * lastRestartAt). Fehlende oder kaputte Felder bekommen sichere Werte, die
 * Neustart-Zeitpunkte bleiben erhalten. Eine vorhandene, aber unlesbare Datei
 * gilt als „Tageslimit erreicht" (+ Meldung), sonst hebelte ein kaputter
 * Zustand das Limit aus. Zeitpunkte in der Zukunft (Uhr verstellt) zaehlen als
 * jetzt.
 */
export function normalizeState(raw, now, cfg = {}) {
  const c = { ...HEALTH_CFG, ...cfg };
  if (raw === UNREADABLE) {
    // Die Platzhalter-Versuche sperren 24 h lang, melden aber nicht als
    // „mehrfach neu gestartet" (alertFrom danach).
    return { ...normalizeState(null, now, cfg), restarts: Array(c.maxRestarts24h).fill(now), lastAttemptAt: now, alertFrom: now + 1, stateLost: true };
  }
  const s = raw && typeof raw === 'object' ? raw : {};
  const ts = (x) => (Number.isFinite(x) && x > 0 ? Math.min(x, now) : null);
  const list = Array.isArray(s.restarts) ? s.restarts : Array.isArray(s.restartsLast24h) ? s.restartsLast24h : [];
  const count = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
  return {
    v: 2,
    // Ab wann Neustarts fuer die Meldung „mehrfach neu gestartet" zaehlen: beim
    // Wechsel vom alten Format jetzt — die Versuche der alten Regel zaehlen
    // weiter fuers Tageslimit, melden aber nichts nach.
    alertFrom: s.v === 2 ? (ts(s.alertFrom) ?? 0) : now,
    dbDownStreak: count(s.dbDownStreak),
    dbBadSince: ts(s.dbBadSince),
    dbBadDown: s.dbBadDown === true,
    webDownSince: ts(s.webDownSince),
    configStreak: count(s.configStreak),
    restarts: list.filter((t) => Number.isFinite(t)).map((t) => Math.min(t, now)).filter((t) => now - t < DAY),
    lastAttemptAt: ts(s.lastAttemptAt) ?? ts(s.lastRestartAt) ?? 0,
    lastAttemptOk: typeof s.lastAttemptOk === 'boolean' ? s.lastAttemptOk : null,
    stateLost: false,
    alerts: normalizeAlerts(s.alerts),
    dispatch: normalizeDispatch(s.dispatch),
  };
}

/**
 * Zum Speichern: zusaetzlich die Felder des alten Formats, damit ein Rueckbau
 * auf die alte Version Tageslimit und Abkuehlzeit behaelt.
 */
export function toFileState(state) {
  const { stateLost, ...rest } = state;
  return { ...rest, restartsLast24h: rest.restarts, lastRestartAt: rest.lastAttemptAt, consecutiveFails: 0 };
}

// --------------------------------------------------------------- Entscheidung

/**
 * Ein Lauf. probes = { web, db, mgmt } (Klassen von oben) und optional
 * boxNet (Seite und DB ohne Transport, vom Skript aus den Rohdaten bestimmt).
 * cfg.autoRestart (Notschalter HEALTH_AUTO_RESTART=0), cfg.canRestart
 * (Verwaltungs-Schluessel + Projekt vorhanden).
 * @returns {{state, action: 'restart'|null, why: string|null, boxNet: boolean, limitHit: boolean}}
 */
export function step(prev, probes, now, cfg = {}) {
  const c = { ...HEALTH_CFG, autoRestart: true, canRestart: true, ...cfg };
  const s = { ...prev, restarts: prev.restarts.filter((t) => now - t < DAY), alerts: { ...prev.alerts }, dispatch: { ...prev.dispatch } };
  const { web, db, mgmt } = probes;
  const boxNet = probes.boxNet ?? (web === 'net' && db === 'net');
  if (!boxNet) {
    const down = db === 'down' || db === 'net';
    const bad = down || db === 'slow';
    s.dbDownStreak = down ? s.dbDownStreak + 1 : 0;
    s.dbBadSince = bad ? (s.dbBadSince ?? now) : null;
    s.dbBadDown = bad ? (s.dbBadDown || down) : false;
    // Ergebnis eines Neustarts gilt nur fuer seinen Ausfall.
    if (!bad) s.lastAttemptOk = null;
    s.webDownSince = web !== 'ok' && db === 'ok' ? (s.webDownSince ?? now) : null;
    s.configStreak = db === 'config' || mgmt === 'config' ? s.configStreak + 1 : 0;
  }

  let action = null;
  let why = null;
  const hard = !boxNet && s.dbDownStreak >= c.restartAfterDown
    && (mgmt !== 'healthy' || s.dbDownStreak >= c.restartAloneAfterDown);
  const frozen = !boxNet && db !== 'ok' && s.dbBadSince != null && now - s.dbBadSince >= c.slowRestartMs && mgmt === 'unhealthy';
  if (hard || frozen) {
    if (mgmt === 'transition') why = 'Datenbank startet gerade';
    else if (mgmt === 'config' || mgmt === 'off' || !c.canRestart) why = 'Verwaltungs-Schluessel fehlt oder abgelehnt';
    else if (!c.autoRestart) why = 'Notschalter HEALTH_AUTO_RESTART=0';
    else if (now - s.lastAttemptAt < c.coolDownMs) why = 'Abkuehlzeit nach dem letzten Versuch';
    else if (s.restarts.length >= c.maxRestarts24h) why = 'Tageslimit erreicht';
    else action = 'restart';
  } else if (s.dbDownStreak > 0 && !boxNet) {
    why = mgmt === 'healthy' && s.dbDownStreak < c.restartAloneAfterDown
      ? 'Verwaltung meldet gesund, noch kein Neustart'
      : 'erst nach 2 Laeufen ohne Antwort';
  } else if (db === 'slow') {
    why = 'Datenbank langsam — ein Neustart hilft dabei nicht';
  }
  return { state: s, action, why, boxNet, limitHit: why === 'Tageslimit erreicht' };
}

/** Versuch zaehlen — vor dem Aufruf speichern, damit ein Absturz ihn nicht verliert. */
export function recordAttempt(state, now) {
  return { ...state, restarts: [...state.restarts, now], lastAttemptAt: now, lastAttemptOk: null };
}

export function recordOutcome(state, ok) {
  return { ...state, lastAttemptOk: Boolean(ok) };
}

/**
 * Arten, deren Bedingung in diesem Lauf zutrifft (vor der Verzoegerung beim
 * Ausschalten). Nur Faelle, die sich nicht selbst geloest haben: ein einzelner
 * erfolgreicher Neustart meldet nichts (User-Regel 12.11.2026). „seit 30 min
 * nicht in Ordnung" zaehlt langsam und stumm zusammen; war es zwischendurch
 * stumm, heisst die Meldung db-down, sonst db-slow.
 */
export function rawAlerts({ state, probes, stepResult, now, cfg = {}, saveFailed = false, runnerStuck = false }) {
  const c = { ...HEALTH_CFG, canRestart: true, ...cfg };
  const out = new Set();
  if (saveFailed || state.stateLost) out.add('monitor-broken');
  if (runnerStuck) out.add('runner-stuck');
  if (stepResult.boxNet) return out;
  if (state.dbBadSince != null && now - state.dbBadSince >= c.dbDownAlertMs) out.add(state.dbBadDown ? 'db-down' : 'db-slow');
  if (state.lastAttemptOk === false && state.dbBadSince != null) out.add('restart-failed');
  if (stepResult.limitHit) out.add('restart-limit');
  if (state.restarts.filter((t) => t >= (state.alertFrom || 0)).length >= c.restartsAlertCount) out.add('restarts-24h');
  if (state.configStreak >= c.configAfterRuns || probes.mgmt === 'off' || !c.canRestart) out.add('monitor-broken');
  if (state.webDownSince != null && now - state.webDownSince >= c.webDownAlertMs) out.add('web-down');
  return out;
}

/** An sofort, aus erst nach `clearAfter` Laeufen ohne Befund. */
export function applyHysteresis(prevAlerts, raw, now, clearAfter = HEALTH_CFG.clearAfterRuns) {
  const out = {};
  for (const k of raw) out[k] = { since: prevAlerts?.[k]?.since ?? now, clear: 0 };
  for (const [k, v] of Object.entries(prevAlerts || {})) {
    if (raw.has(k)) continue;
    const clear = (v.clear || 0) + 1;
    if (clear < clearAfter) out[k] = { since: v.since, clear };
  }
  return out;
}

export const activeKinds = (alerts) => Object.keys(alerts || {}).sort();

/**
 * Zu sendender Endzustand oder null. Gesendet wird bei jeder Aenderung und
 * sonst alle 6 h erneut, auch „alles in Ordnung" — das heilt einen verlorenen
 * oder verspaeteten Workflow-Lauf. Nach einem gescheiterten Anstoss
 * fruehestens nach 15 min erneut.
 */
export function dispatchPlan(dispatch, active, now, cfg = {}) {
  const c = { ...HEALTH_CFG, ...cfg };
  const fp = active.join(',');
  if (fp === dispatch.sent && (now - dispatch.sentAt < c.resendMs || (fp === '' && dispatch.sentAt === 0))) return null;
  if (dispatch.failedFp === fp && now - dispatch.failedAt < c.retryDispatchMs) return null;
  return fp;
}

export function afterDispatch(dispatch, fp, ok, now) {
  return ok
    ? { sent: fp, sentAt: now, failedAt: 0, failedFp: null }
    : { ...dispatch, failedAt: now, failedFp: fp };
}

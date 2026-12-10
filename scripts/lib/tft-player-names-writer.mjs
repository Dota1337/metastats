// Namensverzeichnis der Spielersuche (tft_player_names, Migration 0072):
// Schreiben in Stapeln + Statusdatei je Region + Bewertung fuer den Vertrag
// daily-crawl/player-names. Eine Lib, damit Schreiber, Statusformat und
// Vertrag nicht auseinanderlaufen; collect-tft-allranks.mjs startet main()
// beim Laden und ist deshalb nicht testbar.
//
// Anlass 10.12.2026: 5000er-Stapel rissen die 20-s-Grenze der Server-Rolle
// (HTTP 500, Code 57014), und der Schreiber verwarf dann die ganze Region —
// am 09.12. in 14 von 15 Regionen. Jetzt: 1000er-Stapel, bei Zeitabbruch
// halbieren bis 250, erst dann aufgeben. Ein abgebrochener Befehl rollt ganz
// zurueck, und die Funktion schreibt bereits Geschriebenes nicht erneut
// (WHERE in 0072) — ein zweiter Versuch zaehlt also nichts doppelt.
//
// Die Statusdatei ist Selbstauskunft; der Vertrag prueft deshalb zusaetzlich
// eine Stichprobe gegen die Tabelle.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './state-dir.mjs';

export const NAMES_STATUS_VERSION = 1;
export const NAMES_STATUS_DIR = '/etc/metastats-crawler/names-writer';
const BOX_ENV_FILE = '/etc/metastats-crawler/env';

/** Statusdateien nur auf der Box: sonst legte mkdir unter Windows D:\etc an. */
export function namesStatusDirOnBox() {
  return existsSync(BOX_ENV_FILE) ? NAMES_STATUS_DIR : null;
}

export const NAMES_DEFAULTS = Object.freeze({
  batch: 1000,
  minBatch: 250,              // 1000 → 500 → 250, dann gilt der Abschnitt als gescheitert
  budgetMs: 5 * 60_000,       // gemessen: groesste Region 36.416 Namen ≈ 100 s
  clientTimeoutMs: 30_000,    // ueber der 20-s-Grenze der Server-Rolle
  abortWaitMs: 20_000,        // nach eigenem Abbruch kann der Server noch laufen
});

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fehlerart eines Stapels. retry = halbieren und erneut versuchen.
 * 57014 = Zeitgrenze, 55P03 = Sperr-Wartezeit (authenticator lock_timeout).
 * Alles andere (4xx, 502/503/522, Netz) beendet die Region: ein Neuversuch
 * waere im Ausfall nur zusaetzliche Last.
 */
export function classifyFailure({ status = null, body = '', error = null } = {}) {
  if (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return { code: 'client-timeout', retry: true, wait: true };
    }
    return { code: 'network', retry: false, wait: false };
  }
  const text = String(body || '');
  if (/"code"\s*:\s*"57014"/.test(text)) return { code: 'db-timeout', retry: true, wait: false };
  if (/"code"\s*:\s*"55P03"/.test(text)) return { code: 'lock-timeout', retry: true, wait: false };
  return { code: `http-${status}`, retry: false, wait: false };
}

/**
 * Nach puuid sortiert, Startpunkt je Tag versetzt (goldener Schnitt). Die
 * Rohreihenfolge folgt den Raengen (Challenger zuerst); ein Budget-Schnitt
 * traefe sonst jeden Tag dieselben unteren Raenge.
 */
export function rotateRows(rows, day) {
  const sorted = [...rows].sort((a, b) => (a.puuid < b.puuid ? -1 : a.puuid > b.puuid ? 1 : 0));
  if (sorted.length < 2) return sorted;
  const dayNo = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
  if (!Number.isFinite(dayNo)) return sorted;
  const off = Math.floor(((Math.abs(dayNo) * 0.6180339887498949) % 1) * sorted.length);
  return [...sorted.slice(off), ...sorted.slice(0, off)];
}

/**
 * Schreibt `rows` ueber rpc/upsert_tft_player_names. Wirft nie.
 * @returns {{seen:number, sent:number, written:number, requests:number, splits:number,
 *   lostFailed:number, lostBudget:number, error:string|null, durationMs:number,
 *   sample:{puuid:string,last_seen:string}[]}}
 */
export async function writeNamesChunked({
  rows, rpcUrl, key, fetchImpl = fetch, now = Date.now, sleep = sleepMs, log = () => {},
  batch = NAMES_DEFAULTS.batch, minBatch = NAMES_DEFAULTS.minBatch, budgetMs = NAMES_DEFAULTS.budgetMs,
  clientTimeoutMs = NAMES_DEFAULTS.clientTimeoutMs, abortWaitMs = NAMES_DEFAULTS.abortWaitMs,
} = {}) {
  const started = now();
  const res = {
    seen: rows.length, sent: 0, written: 0, requests: 0, splits: 0,
    lostFailed: 0, lostBudget: 0, error: null, durationMs: 0, sample: [],
  };
  if (!key) {
    res.error = 'no-key';
    res.lostFailed = rows.length;
    return res;
  }
  const queue = [];
  for (let k = 0; k < rows.length; k += batch) queue.push([k, Math.min(k + batch, rows.length)]);
  const left = () => queue.reduce((s, [a, b]) => s + (b - a), 0);
  const okChunks = [];
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

  try {
    while (queue.length) {
      if (now() - started > budgetMs) { res.lostBudget = left(); break; }
      const [a, b] = queue[0];
      res.requests++;
      let failure;
      try {
        const r = await fetchImpl(rpcUrl, {
          method: 'POST', headers,
          body: JSON.stringify({ p_rows: rows.slice(a, b) }),
          signal: AbortSignal.timeout(clientTimeoutMs),
        });
        if (r.ok) {
          const n = Number(await r.json().catch(() => NaN));
          res.written += Number.isFinite(n) ? n : 0;
          res.sent += b - a;
          okChunks.push([a, b]);
          queue.shift();
          continue;
        }
        failure = classifyFailure({ status: r.status, body: await r.text().catch(() => '') });
      } catch (err) {
        failure = classifyFailure({ error: err });
      }
      if (failure.retry && b - a > minBatch) {
        const mid = a + Math.ceil((b - a) / 2);
        queue.splice(0, 1, [a, mid], [mid, b]);
        res.splits++;
        log(`[names] ${failure.code} bei ${b - a} Zeilen — halbiert`);
        if (failure.wait) await sleep(abortWaitMs);
        continue;
      }
      res.error = failure.code;
      res.lostFailed = left();
      break;
    }
  } catch (err) {
    // Nur ein Programmfehler kommt hierher; Netz und HTTP sind oben gefangen.
    res.error = 'exception';
    res.lostFailed = left();
    log(`[names] Programmfehler: ${String(err?.name || 'Error')}`);
  }

  // Stichprobe fuer den Vertrag: erste Zeile des ersten, mittleren und letzten
  // geschriebenen Stapels.
  const picks = okChunks.length <= 3 ? okChunks : [okChunks[0], okChunks[Math.floor(okChunks.length / 2)], okChunks[okChunks.length - 1]];
  res.sample = picks.map(([a]) => ({ puuid: rows[a].puuid, last_seen: rows[a].last_seen }));
  res.durationMs = now() - started;
  return res;
}

/** Ergebniszeile fuers Journal — ohne „Rest folgt“: Verworfenes kommt nicht nach. */
export function describeResult(r) {
  const lost = r.lostFailed + r.lostBudget;
  let s = `[names] ${r.seen} Namen gesehen, ${r.sent} gesendet, ${r.written} geschrieben `
    + `(${r.requests} Anfragen, ${r.splits} halbiert, ${Math.round(r.durationMs / 1000)} s)`;
  if (r.lostBudget) s += ` — Zeitbudget erschoepft, ${r.lostBudget} verworfen`;
  if (r.error) s += ` — Abbruch ${r.error}, ${r.lostFailed} verworfen`;
  if (lost) s += ' (kommen erst mit dem naechsten Spiel wieder)';
  return s;
}

// ---------------------------------------------------------------- Status

function isRecord(x, region) {
  return x && typeof x === 'object' && x.v === NAMES_STATUS_VERSION && x.region === region
    && Number.isFinite(Date.parse(x.at));
}

/** @returns {{kind:'missing'}|{kind:'bad'}|{kind:'ok', rec:object}} */
export function readStatusFile(dir, region) {
  const path = join(dir, `${region}.json`);
  if (!existsSync(path)) return { kind: 'missing' };
  try {
    const rec = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(rec, region) ? { kind: 'ok', rec } : { kind: 'bad' };
  } catch {
    return { kind: 'bad' };
  }
}

/**
 * Neuer Stand aus Vorstand + Ergebnis. lossStreak = Laeufe in Folge mit
 * Verlust; ein abgebrochener Lauf (SIGTERM, Schreiber lief nicht) laesst ihn
 * stehen. Kein `result` = abgebrochen.
 */
export function nextStatus(prev, result, { region, day, at }) {
  const prevStreak = Number.isInteger(prev?.lossStreak) && prev.lossStreak >= 0 ? prev.lossStreak : 0;
  if (!result) {
    return { v: NAMES_STATUS_VERSION, region, day, at, aborted: true, lossStreak: prevStreak, sample: [] };
  }
  const loss = result.lostFailed + result.lostBudget > 0 || result.error != null;
  return {
    v: NAMES_STATUS_VERSION, region, day, at, aborted: false,
    seen: result.seen, sent: result.sent, written: result.written,
    requests: result.requests, splits: result.splits,
    lostFailed: result.lostFailed, lostBudget: result.lostBudget,
    error: result.error, durationMs: result.durationMs,
    lossStreak: loss ? prevStreak + 1 : 0,
    sample: result.sample || [],
  };
}

/** Liest Vorstand, schreibt neuen Stand atomar. Wirft nie; false = nicht geschrieben. */
export function recordNamesRun({ dir, region, day, result, at = new Date().toISOString(), onError = () => {} }) {
  if (!dir) return false;
  const prev = readStatusFile(dir, region);
  const rec = nextStatus(prev.kind === 'ok' ? prev.rec : null, result, { region, day, at });
  return writeJsonAtomic(join(dir, `${region}.json`), rec, onError);
}

/** Neuester Tageslauf-Zeiger nach startedAt; null ohne lesbaren Zeiger. */
export function newestCursor(dir) {
  let best = null;
  let names;
  try { names = readdirSync(dir); } catch { return null; }
  for (const f of names) {
    if (!/^daily-crawl-cursor-\d{4}-\d{2}-\d{2}\.json$/.test(f)) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const t = Date.parse(j?.startedAt);
      if (!Number.isFinite(t) || !Array.isArray(j.completed)) continue;
      if (!best || t > best.t) best = { t, startedAt: j.startedAt, completed: j.completed, day: j.day };
    } catch { /* kaputte Datei: der Crawl schreibt sie neu */ }
  }
  return best && { startedAt: best.startedAt, completed: best.completed, day: best.day };
}

/** Stichproben aller Regionen, deren Datei juenger als maxAgeMs ist. */
export function collectSamples(files, now, maxAgeMs = 48 * 3_600_000) {
  const out = [];
  for (const f of files.values()) {
    if (f.kind !== 'ok' || f.rec.aborted || now - Date.parse(f.rec.at) > maxAgeMs) continue;
    for (const s of f.rec.sample || []) {
      if (typeof s?.puuid === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(s.puuid) && Number.isFinite(Date.parse(s.last_seen))) out.push(s);
    }
  }
  return out;
}

/**
 * Stichproben, die in der Tabelle fehlen oder deren last_seen mehr als 7 Tage
 * (+1 h Spiel) aelter ist als gesendet — die Funktion hebt last_seen erst nach
 * 7 Tagen an, aelter darf es also nie sein.
 */
export function missingSamples(samples, dbRows) {
  const have = new Map((dbRows || []).map((r) => [r.puuid, Date.parse(r.last_seen)]));
  const slack = 7 * 86_400_000 + 3_600_000;
  return samples.filter((s) => {
    const db = have.get(s.puuid);
    return !Number.isFinite(db) || db < Date.parse(s.last_seen) - slack;
  });
}

const FATAL_ERRORS = new Set(['exception', 'no-key']);

/**
 * Bewertung fuer den Vertrag. Rot: Region im neuesten Tageslauf fertig, aber
 * ohne Namenslauf danach; Datei unlesbar; aelter als maxAgeMs; Programm- oder
 * Konfigurationsfehler; Verlust in 2 Laeufen in Folge; Stichprobe fehlt in der
 * Tabelle. Gelb: Verlust nur im letzten Lauf. Regionen, die der Crawl selbst
 * nicht geschafft hat, melden die Crawl-Vertraege — hier kein Doppelalarm.
 */
export function evaluateNamesStatus({ regions, files, cursor, now, missing = [], maxAgeMs = 72 * 3_600_000 }) {
  const bad = [], noRun = [], stale = [], fatal = [], streak = [], once = [], aborted = [];
  let checked = 0, seen = 0, written = 0;
  const startedAt = cursor ? Date.parse(cursor.startedAt) : NaN;
  for (const rg of regions) {
    const f = files.get(rg) || { kind: 'missing' };
    if (f.kind === 'bad') { bad.push(rg); continue; }
    const due = cursor && cursor.completed.includes(rg)
      && (f.kind === 'missing' || Date.parse(f.rec.at) < startedAt);
    if (due) { noRun.push(rg); continue; }
    if (f.kind === 'missing') continue;
    const rec = f.rec;
    if (now - Date.parse(rec.at) > maxAgeMs) { stale.push(rg); continue; }
    checked++;
    if (rec.aborted) { aborted.push(rg); continue; }
    seen += Number(rec.seen) || 0;
    written += Number(rec.written) || 0;
    if (FATAL_ERRORS.has(rec.error)) fatal.push(rg);
    else if (rec.lossStreak >= 2) streak.push(rg);
    else if (rec.lossStreak === 1) once.push(rg);
  }
  const list = (a) => [...a].sort().join(', ');
  const red = [];
  if (noRun.length) red.push(`Tageslauf fertig, aber keine Namen geschrieben: ${list(noRun)}`);
  if (bad.length) red.push(`Statusdatei unlesbar: ${list(bad)}`);
  if (stale.length) red.push(`seit ${Math.round(maxAgeMs / 3_600_000)} h kein Namenslauf: ${list(stale)}`);
  if (fatal.length) red.push(`Schreiber-Fehler: ${list(fatal)}`);
  if (streak.length) red.push(`Namen verworfen in 2 Laeufen in Folge: ${list(streak)}`);
  if (missing.length) red.push(`${missing.length} Stichproben fehlen in der Tabelle`);
  if (red.length) return { status: 'broken', detail: red.join(' · ') };
  if (once.length) return { status: 'warn', detail: `Namen verworfen im letzten Lauf: ${list(once)}` };
  // Ein Check, der nichts geprueft hat, ist nie gruen.
  if (checked === 0) return { status: 'error', detail: 'keine Statusdatei zu pruefen' };
  const ab = aborted.length ? ` · abgebrochen (ohne Schreiben): ${list(aborted)}` : '';
  return { status: 'ok', detail: `${checked} Regionen, ${seen} Namen gesehen, ${written} geschrieben${ab}` };
}

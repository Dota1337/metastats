// Pro-Spielerliste (tft_pro_players.puuid) fuer den Eimer pro_pool — EIN Lader
// fuer Nachtlauf, Stuecke, Vergleich und Nachzaehlen (10.12.2026).
//
// Warum: vier Kopien gaben bei jedem Fehler still eine leere Menge zurueck
// (kein Schluessel, HTTP-Fehler, Zeitlimit). Der Tag lief dann ohne pro_pool
// durch, ohne dass es jemand merkte (eun1 08.12.2026: „[pro] loaded 0").
//
// Regeln:
// - Supabase REST, nur Zeilen mit puuid, seitenweise je 1000 (REST kappt).
// - 3 Versuche, Pausen 30 s / 60 s, abbrechbar (shouldStop). 0 Zeilen gilt als
//   Fehler: die Liste ist seit 01.09.2026 eingefroren (374 Spieler).
// - Ersatz: zuletzt gelesene Liste als Datei (<CURSOR_DIR>/tft-pro-puuids.json),
//   hoechstens 14 Tage alt, geprueft (Format, Anzahl, nur Texte).
// - Ergebnis mit Herkunft: db | file | none | disabled (kein Schluessel) |
//   stopped (Abbruch). Die Aufrufer entscheiden, was „none" bedeutet.
//
// Kein Top-Level-main: Import ist ohne Nebenwirkung.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { CURSOR_DIR } from './daily-crawl-cursor.mjs';

export const PRO_LIST_FORMAT = 1;
export const PRO_LIST_MAX_AGE_DAYS = 14;
export const PRO_LIST_PAGE = 1000;
// Kind ohne Pro-Liste: der Treiber wertet das nicht als Fehlversuch.
export const PRO_LIST_EXIT_CODE = 4;

const DAY_MS = 86_400_000;

/** Ersatzdatei auf der Box; null, wenn der Zustands-Ordner fehlt. */
export function defaultProListFile(dir = CURSOR_DIR) {
  return dir && existsSync(dir) ? `${dir}/tft-pro-puuids.json` : null;
}

/**
 * Ersatzdatei lesen und pruefen. null, wenn sie fehlt, kaputt oder zu alt ist.
 * @returns {{ puuids: string[], savedAt: string, ageDays: number } | null}
 */
export function readProListFile(file, { now = Date.now(), maxAgeDays = PRO_LIST_MAX_AGE_DAYS } = {}) {
  if (!file) return null;
  let body;
  try { body = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!body || body.format !== PRO_LIST_FORMAT || !Array.isArray(body.puuids)) return null;
  if (body.count !== body.puuids.length || body.puuids.length === 0) return null;
  if (!body.puuids.every(p => typeof p === 'string' && p.length > 0)) return null;
  const savedMs = Date.parse(body.savedAt ?? '');
  if (!Number.isFinite(savedMs)) return null;
  const ageDays = (now - savedMs) / DAY_MS;
  if (ageDays < 0 || ageDays > maxAgeDays) return null;
  return { puuids: body.puuids, savedAt: body.savedAt, ageDays };
}

/** Ersatzdatei atomar schreiben (eigene Zwischendatei je Prozess). */
export function writeProListFile(file, puuids, { now = Date.now() } = {}) {
  const list = [...puuids].sort();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ format: PRO_LIST_FORMAT, savedAt: new Date(now).toISOString(), count: list.length, puuids: list }));
  renameSync(tmp, file);
}

async function fetchAllPages({ supaUrl, supaKey, fetchImpl, timeoutMs }) {
  const out = new Set();
  for (let from = 0; ; from += PRO_LIST_PAGE) {
    const url = `${supaUrl}/rest/v1/tft_pro_players?select=puuid&puuid=not.is.null&order=puuid.asc`
      + `&offset=${from}&limit=${PRO_LIST_PAGE}`;
    const r = await fetchImpl(url, {
      headers: { apikey: supaKey, Authorization: `Bearer ${supaKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = await r.json();
    if (!Array.isArray(rows)) throw new Error('keine Liste');
    for (const row of rows) if (typeof row?.puuid === 'string' && row.puuid) out.add(row.puuid);
    if (rows.length < PRO_LIST_PAGE) break;
  }
  if (out.size === 0) throw new Error('0 Zeilen');
  return out;
}

// Pause in 1-s-Schritten, damit ein Abbruch nicht bis zu 60 s wartet.
async function pause(ms, shouldStop, sleep) {
  for (let left = ms; left > 0; left -= 1000) {
    if (shouldStop()) return;
    await sleep(Math.min(1000, left));
  }
}

/**
 * Pro-Liste laden.
 * @param {object} o
 * @param {string} [o.supaUrl]
 * @param {string} [o.supaKey]
 * @param {string|null} [o.file] Ersatzdatei (null = keine)
 * @param {boolean} [o.persist] nach erfolgreichem Abruf die Datei schreiben
 * @returns {Promise<{ status: 'db'|'file'|'none'|'disabled'|'stopped', puuids: Set<string>, ageDays?: number, reason?: string }>}
 */
export async function loadProPuuids({
  supaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
  supaKey = process.env.SUPABASE_SERVICE_ROLE_KEY,
  file = defaultProListFile(),
  persist = false,
  shouldStop = () => false,
  fetchImpl = fetch,
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  now = () => Date.now(),
  attempts = 3,
  timeoutMs = 30_000,
  pausesMs = [30_000, 60_000],
  warn = msg => console.error(msg),
} = {}) {
  const empty = (status, reason) => ({ status, puuids: new Set(), ...(reason ? { reason } : {}) });
  const fromFile = (why) => {
    const f = readProListFile(file, { now: now() });
    if (!f) return null;
    warn(`[pro-liste] ERSATZ aus Datei (${f.puuids.length} Spieler, ${f.ageDays.toFixed(1)} Tage alt) — ${why}`);
    return { status: 'file', puuids: new Set(f.puuids), ageDays: f.ageDays, reason: why };
  };
  if (!supaKey || !supaUrl) {
    return fromFile('kein Supabase-Schluessel') ?? empty('disabled', 'kein Supabase-Schluessel');
  }
  let last = '';
  for (let i = 0; i < attempts; i++) {
    if (shouldStop()) return empty('stopped', 'Abbruch');
    try {
      const puuids = await fetchAllPages({ supaUrl, supaKey, fetchImpl, timeoutMs });
      if (persist && file) {
        try { writeProListFile(file, puuids, { now: now() }); } catch (err) { warn(`[pro-liste] Datei nicht geschrieben: ${err.message}`); }
      }
      return { status: 'db', puuids };
    } catch (err) {
      last = err?.name === 'TimeoutError' ? `Zeitlimit ${timeoutMs / 1000} s` : String(err?.message ?? err);
      warn(`[pro-liste] Versuch ${i + 1}/${attempts} fehlgeschlagen: ${last}`);
      if (i < attempts - 1) await pause(pausesMs[Math.min(i, pausesMs.length - 1)], shouldStop, sleep);
    }
  }
  if (shouldStop()) return empty('stopped', 'Abbruch');
  return fromFile(`Supabase: ${last}`) ?? empty('none', `Supabase: ${last}, keine gueltige Datei`);
}

/** Eine Logzeile je Laden, fuer das Journal. */
export function proListLogLine(res) {
  const n = res.puuids.size;
  if (res.status === 'db') return `[pro-liste] db ${n}`;
  if (res.status === 'file') return `[pro-liste] datei ${n} (${res.ageDays?.toFixed(1)} Tage alt)`;
  return `[pro-liste] ${res.status.toUpperCase()} — ${res.reason ?? ''}`;
}

// Was der Tagestreiber (crawl-allranks-all-regions.mjs) nach dem Sammeln tut —
// als reine Funktionen, damit es ohne Box und ohne Datenbank testbar ist.
//
// Ablauf am Ende eines Laufs:
//   1. Umbenennung der Patch-Namen (relabel-tft-bpatch.mjs --auto --apply) als
//      Kind, genau einmal, unter der Sperre des Treibers. Das Kind nimmt die
//      Sperre nicht selbst — es erkennt den Treiber an LOCK_OWNER_ENV.
//   2. Nacharbeit nur, wenn gesammelt ODER umbenannt wurde: VACUUM, Sperre frei,
//      Publisher (Nachlauf-Marker + Start, triggerPublisherRun), Explorer bei
//      Umbenennung.
// Die Umbenennung aendert den Exit-Code des Treibers nie — an ihm haengt die
// OnSuccess-Kette (catchup, Marktwert).

import { existsSync } from 'node:fs';
import { STATUS_SCHEMA } from './tft-patch-relabel.mjs';

export const RELABEL_SCRIPT = 'scripts/relabel-tft-bpatch.mjs';
// Das Kind sieht hier die PID des Treibers und weiss: die Sperre haelt mein Elternprozess.
export const LOCK_OWNER_ENV = 'METASTATS_DAILY_CRAWL_LOCK_OWNER';
export const RELABEL_TIMEOUT_MS = 30 * 60_000;
export const PUBLISHER_UNIT = 'metastats-snapshot-publisher.service';
export const EXPLORER_UNIT = 'metastats-explorer-build.service';
// Nachlauf-Marker des Publishers. Gleicher Pfad in
// infra/hetzner/metastats-snapshot-publisher.service (erstes ExecStartPre
// loescht ihn, ExecStopPost startet bei Marker einmal neu) — der Test prueft den
// Gleichlauf. Nur /run/lock ist fuer Treiber und Publisher beschreibbar
// (ReadWritePaths). Nicht die `.want`-Datei (Vorfahrt-Signal der Sperre) und
// nicht die Markerdatei der Umbenennung.
export const PUBLISHER_RERUN_MARKER = '/run/lock/metastats-snapshot-publisher.rerun';

/** Dieselbe Sperrdatei fuer Treiber, Watchdog-Nachholen und Umbenennung von Hand. */
export function dailyCrawlLockPath(env = process.env, exists = existsSync) {
  return env.DAILY_CRAWL_LOCK
    || (exists('/run/lock') ? '/run/lock/metastats-daily-crawl.lock' : '.daily-crawl.lock');
}

export function relabelChildArgs({ runId, day, patch }) {
  return [RELABEL_SCRIPT, '--auto', '--apply', '--run-id', runId, '--expect', `${day}=${patch}`];
}

/** Umbenennen: nie im rollenden Tageslauf; beim Nachholen nur, wenn etwas gesammelt wurde. */
export function shouldRunRelabel({ mode, resumeGaps, done }) {
  if (mode === 'today') return false;
  if (resumeGaps) return done > 0;
  return true;
}

/**
 * Liest die Statusdatei des Kinds. Zaehlt die umbenannten Tage auch dann, wenn
 * das Kind abgebrochen ist (Zeitlimit) — was geschrieben ist, ist geschrieben.
 */
export function readRelabelStatus(text, runId) {
  let s;
  try {
    s = JSON.parse(text);
  } catch (err) {
    return { ok: false, state: null, changedDays: [], reason: `Statusdatei unlesbar: ${err.message}` };
  }
  if (s?.schema !== STATUS_SCHEMA) {
    return { ok: false, state: null, changedDays: [], reason: `Statusdatei hat Fassung ${s?.schema ?? '–'}, erwartet ${STATUS_SCHEMA}` };
  }
  if (s.runId !== runId) {
    return { ok: false, state: s.state ?? null, changedDays: [], reason: `Statusdatei gehoert zu ${s.runId}, nicht zu ${runId}` };
  }
  const changedDays = Array.isArray(s.changedDays) ? s.changedDays.filter((d) => typeof d === 'string') : [];
  return { ok: true, state: s.state ?? null, changedDays, reason: null };
}

export function shouldPostCrawl({ done, relabelChanged }) {
  return done > 0 || relabelChanged > 0;
}

/**
 * Tage, deren Comp-Duell-Tagessumme (0094) der Lauf prueft: alle Tage der
 * Aufbewahrung, neuester zuerst. So holt jeder Lauf einen Tag nach, den ein
 * frueherer verpasst hat. Tage im Format YYYY-MM-DD, keepFrom <= targetDay.
 */
export function rollupDays(targetDay, keepFrom) {
  const end = Date.parse(`${targetDay}T00:00:00Z`);
  const start = Date.parse(`${keepFrom}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) throw new Error(`bad day ${targetDay} / ${keepFrom}`);
  const days = [];
  for (let t = end; t >= start; t -= 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/** VACUUM-Ziele: alle Tagestabellen des Writers, danach Namen und (langsamste) Marktwerte. */
export function maintenanceTables(dailyTables) {
  return [...dailyTables, 'tft_player_names', 'tft_player_marketvalue_snapshots'];
}

/** Marker-Pfad auf der Box; null abseits (kein /run/lock, dort auch kein systemd). */
export function publisherRerunMarkerPath(exists = existsSync) {
  return exists('/run/lock') ? PUBLISHER_RERUN_MARKER : null;
}

/**
 * Startet den Publisher nach einem Lauf mit neuen Daten: erst der Marker, dann
 * IMMER der Start (systemctl start --no-block, `start`):
 *   - Publisher inaktiv: er startet, sein erstes ExecStartPre verbraucht den Marker.
 *   - Publisher laeuft (Type=oneshot): der Start verschmilzt mit dem laufenden
 *     und verpufft; am Ende sieht ExecStopPost den Marker und startet einmal neu.
 * Bis 06.12.2026 wartete der Treiber hier bis zu 30 min und gab dann auf — am
 * 05.12. fehlte so der nachgeholte EUW-Tag bis zum naechsten Tag in den Listen.
 * Marker zuerst: endete der Publisher zwischen Start und Marker, blieben die
 * Daten sonst liegen. rerun=false (3-Stunden-Stueck): kein Marker, sonst liefe
 * der Publisher nach jedem Stueck doppelt. Ein Schreibfehler am Marker
 * verhindert den Start nicht.
 */
export function triggerPublisherRun({ rerun, markerPath, writeMarker, start }) {
  let marked = false;
  let markError = null;
  if (rerun && markerPath) {
    try {
      writeMarker(markerPath);
      marked = true;
    } catch (err) {
      markError = err?.message || String(err);
    }
  }
  start();
  return { marked, markError };
}

#!/usr/bin/env node
// 15-Uhr-Pruefdienst des Snapshot-Publishers (Welle 1, 11.12.2026) — Regel und
// Begruendung: scripts/lib/publisher-retry.mjs. Laeuft als
// metastats-publisher-retry.service (Timer 14:00 UTC = 15 Uhr MEZ), startet den
// Publisher hoechstens einmal per `systemctl start --no-block` und endet sofort.
//
//   node scripts/publisher-retry-check.mjs            # pruefen und ggf. starten
//   node scripts/publisher-retry-check.mjs --dry-run  # nur pruefen
//
// Nur lesend: Cursor des Tagestreibers, Sperrdateien, lokale Manifest-Kopie,
// Manifest im Speicher (SNAPSHOT_MANIFEST_URL). Kein DB-Zugriff.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pidAlive } from './lib/advisory-lock.mjs';
import { dailyCrawlLockPath, PUBLISHER_UNIT } from './lib/daily-crawl-post.mjs';
import { expectedTargetDays, isDayDone, readCursor } from './lib/daily-crawl-cursor.mjs';
import { localCopyPath } from './lib/publish-progress.mjs';
import { lockBusy, newestDataThrough, retryDecision } from './lib/publisher-retry.mjs';

const DRY_RUN = process.argv.includes('--dry-run');
const PUBLISH_LOCK = '/run/lock/metastats-snapshot-publish.lock';
const BUSY_UNITS = [
  PUBLISHER_UNIT,
  'metastats-daily-crawl.service',
  'metastats-daily-crawl-resume.service',
  'metastats-daily-crawl-catchup.service',
];

const log = (msg) => console.log(`[publisher-retry] ${msg}`);

function unitBusy(unit) {
  let state = '';
  try {
    state = execFileSync('systemctl', ['is-active', unit], { encoding: 'utf8' }).trim();
  } catch (err) {
    // is-active endet mit Exit != 0 fuer inactive/failed — stdout traegt den Zustand.
    state = String(err?.stdout ?? '').trim();
  }
  return state === 'active' || state === 'activating' || state === 'reloading' || state === 'deactivating';
}

function readText(path) {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}

function readJson(path) {
  const t = path ? readText(path) : null;
  if (t == null) return null;
  try { return JSON.parse(t); } catch { return null; }
}

async function fetchRemoteManifest() {
  const url = process.env.SNAPSHOT_MANIFEST_URL;
  if (!url) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'cache-control': 'no-cache' } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const busy = BUSY_UNITS.filter(unitBusy);
  for (const lock of [PUBLISH_LOCK, dailyCrawlLockPath(process.env)]) {
    if (lockBusy(existsSync(lock) ? readText(lock) ?? '' : null, pidAlive)) busy.push(lock);
  }
  const targetDay = expectedTargetDays(new Date(), 1)[0] ?? null;
  const dayDone = targetDay ? isDayDone(readCursor(targetDay)) : false;
  const [remote, local] = [await fetchRemoteManifest(), readJson(localCopyPath(process.env, existsSync))];
  const dataThrough = newestDataThrough(remote, local);
  const d = retryDecision({ targetDay, dataThrough, dayDone, busy });
  log(`${d.reason}${remote ? '' : ' (Manifest im Speicher nicht lesbar)'}${DRY_RUN ? ' [Probelauf]' : ''}`);
  if (!d.start || DRY_RUN) return;
  execFileSync('systemctl', ['start', '--no-block', PUBLISHER_UNIT], { stdio: 'inherit' });
  log(`${PUBLISHER_UNIT} gestartet`);
}

main().catch((err) => {
  log(`Fehler: ${err?.message ?? err}`);
  process.exitCode = 1;
});

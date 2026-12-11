#!/usr/bin/env node
// Publishes the Phase-1 snapshot bundle to Vercel-Blob.
//
// Strategy: ruft die existierende Live-API einmal pro Permutation (cold path),
// persistiert das Response als JSON unter `tft/<endpoint>/...json` im Blob,
// schreibt am Schluss ein Manifest mit allen Snapshot-URLs + Build-Time.
// API-Routes lesen das Manifest und liefern Snapshots aus dem Blob anstelle
// des schweren RPCs.
//
// Designed to run on the Hetzner crawler box right after the daily-crawl
// finishes — at that point all aggregates are fresh and the Vercel-Edge cache
// hasn't been hit yet for the new day.
//
// Manifest write modes (Lücke B, Multi-Review 2026-06-28):
//   * full run (no filter)  -> REPLACE the manifest entries. The authoritative
//                              nightly rebuild; this is the only path that prunes
//                              stale keys (e.g. last patch's keys after a bump).
//   * partial run (--endpoint / --listing-only) -> MERGE the published keys into
//                              the existing manifest, so a quick outage-time
//                              re-publish does NOT clobber the keys it didn't
//                              build (e.g. comps-detail when re-publishing comps).
// The manifest is the source of truth for which snapshot is *lookup-able*, NOT
// for which blobs physically exist; orphan-blob cleanup is a separate prune job.
// At a Set bump a full run is REQUIRED (merge alone never prunes old-set keys).
//
// Usage:
//   node scripts/publish-snapshot-bundle.mjs [--base-url <url>] [--concurrency N]
//                                            [--endpoint comps|units|...]
//                                            [--listing-only] [--manifest-mode replace|merge]
//                                            [--dry-run]
//   --listing-only          publishes comps/units/items/traits (skips comps-detail);
//                           implies merge. The fast outage-recovery path (~2.4×).
//   --manifest-mode         override the auto-derived replace/merge decision.
//   --allow-empty-base      erlaubt einen MERGE-Lauf OHNE bestehende Basis.
//                           Nur fuer einen echten Erstlauf — sonst loescht der Lauf
//                           alle Keys, die er nicht selbst publiziert.
//
// Env:
//   BLOB_READ_WRITE_TOKEN   Vercel-Blob token (Required, kommt aus Vercel-Env
//                           bei Connect-to-Project automatisch).
//   PUBLIC_BASE_URL         Defaults to https://www.metastats.gg
//   SNAPSHOT_MANIFEST_URL   Existing manifest (read for merge-base + patch pin).
//                           Im MERGE-Modus PFLICHT (siehe --allow-empty-base).
//   PUBLISH_LOCK_PATH       Override the cross-invocation lockfile path.
//   TFT_PARTIAL_DAY=1       Teiltag (Plan Teil 3): Listen „N volle Tage bis E +
//                           laufender Tag D" (D aus tft_daily_slice_meta, ueber
//                           die Vorab-Rechnung). Manifest bekommt fullThrough /
//                           partialThrough / partialAt, danach wird der Edge-Cache
//                           (Tag tft-api) geleert. Gleiches E und D wie der
//                           Vorlauf → Teil-Lauf: nur aktueller Patch × alle
//                           Regionen, der Rest bleibt stehen.
//   PUBLISH_PARTIAL_AUTO=0  Teil-Lauf aus, jeder Lauf mit Teiltag ist voll.
//   PUBLISH_DETAIL_DEADLINE_MS / PUBLISH_HARD_DEADLINE_MS
//                           Zeitbudget ab Prozessstart (Standard 7 h / 7 h 30,
//                           scripts/lib/publish-progress.mjs): danach keine neuen
//                           Detail-Abfragen bzw. zweiten Versuche mehr, Schluss-
//                           Manifest statt 8-h-Abbruch durch systemd.
//   PUBLISH_INTERMEDIATE=0  kein Zwischenstand nach den Listen (Notschalter).

import { put } from '@vercel/blob';
import pg from 'pg';
import { encodePasswordInPgUrl, supabaseClientOptions, guardPgClient, applySessionLimits } from './lib/pg-url.mjs';
import { defaultStateDir, readChangedMarker } from './lib/tft-patch-relabel.mjs';
import {
  assembleDetailEntries, carryAllDetailEntries, carryKeysFor, detailTargetKeys, isPartialDetail,
  DETAIL_RETRY_BUDGET_MS,
} from './lib/comps-detail-stock.mjs';
import { openSync, closeSync, writeSync, readFileSync, existsSync, unlinkSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  runClock, orderedDetailPerms, intermediateBlocker, intermediateManifest, pickBase, manifestWriter, localCopyPath,
  compMergesField, BUDGET_REASON,
} from './lib/publish-progress.mjs';
import { fileURLToPath } from 'node:url';
import { isIsoDay, readDataEndHandoff, readPartialDayHandoff } from './lib/data-end-handoff.mjs';
import { revalidateEdge } from './lib/revalidate-edge.mjs';
import { LIST_RETRY_BUDGET_MS, applyListRetry, listManifestEntry, listRetryOutcome } from './lib/publish-retry.mjs';
import {
  answerSetGap, apiPatchList, createDriftWatch, payloadSet, probeFromPayloads, resolvePublisherPatches, setGapReason,
} from './lib/publish-patches.mjs';

// Single-Source-of-Truth: TS-Datei app/lib/snapshot-matrix.ts wird via
// `npm run build:snapshot-matrix` (Multi-Review 2026-06-25 Option C) zu
// snapshot-matrix.generated.mjs transpiliert. Dieses File ist im Git
// committed — Hetzner-Box braucht nicht tsc bei jedem Publish zu laufen.
// Bei Änderungen an snapshot-matrix.ts MUSS regeneriert + committed werden
// (Pre-Push-Hook empfohlen). Memory: reference_dual_module_patterns.md.
import {
  SNAPSHOT_MATRIX as MATRIX,
  snapshotKey,
  DETAIL_REGIONS,
  DETAIL_DAYS,
  DETAIL_PATCHES,
  DETAIL_BUCKETS,
  DETAIL_MIN_GAMES,
  DETAIL_TOP_N,
  addDays,
  dataWindow,
  pickPartialDay,
} from '../app/lib/snapshot-matrix.generated.mjs';
import { assertPublisherAccepted, publisherHeaders, PUBLISHER_TOKEN_ENV } from '../app/lib/snapshot-publisher.mjs';

const TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const PUB_TOKEN = process.env[PUBLISHER_TOKEN_ENV];
const BASE = process.env.PUBLIC_BASE_URL
  || (process.argv.includes('--base-url') ? process.argv[process.argv.indexOf('--base-url') + 1] : null)
  || 'https://www.metastats.gg';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const CONCURRENCY = (() => {
  const i = args.indexOf('--concurrency');
  return i >= 0 ? Math.max(1, parseInt(args[i + 1], 10) || 3) : 3;
})();
const ENDPOINT_FILTER = (() => {
  const i = args.indexOf('--endpoint');
  return i >= 0 ? args[i + 1] : null;
})();
const LISTING_ONLY = args.includes('--listing-only');
const ALLOW_EMPTY_BASE = args.includes('--allow-empty-base');

// Bremse (22.11.2026). Jeder Abruf der eigenen Routen ist eine schwere Abfrage
// auf der Datenbank, an der auch die Besucher haengen (Detail: 1 + 4 parallele
// Abfragen, app/api/tft/comps/route.ts). Mit 2 gleichzeitigen Abrufen brachen
// abends 18-20 Uhr MEZ 49-59 Besucher-Anfragen je Stunde am 8-s-Limit ab.
// Jetzt --concurrency 1 (Unit) plus eine Pause nach jedem Abruf; war der Abruf
// langsamer als die Besucherfrist, ist die DB unter Last — dann so lange Pause,
// wie er gedauert hat (hoechstens PUBLISH_SLOW_PAUSE_MS). Der Lauf dauert laenger.
const envMs = (name, dflt) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && Number.isFinite(v) && v >= 0 ? v : dflt;
};
export const PACE = Object.freeze({
  pauseMs: envMs('PUBLISH_PAUSE_MS', 250),
  slowMs: envMs('PUBLISH_SLOW_MS', 8_000),
  slowPauseMaxMs: envMs('PUBLISH_SLOW_PAUSE_MS', 20_000),
});
/** Pause nach einem Abruf, der `ms` gedauert hat. */
export function pauseAfterFetch(ms, pace = PACE) {
  return ms > pace.slowMs ? Math.min(ms, pace.slowPauseMaxMs) : pace.pauseMs;
}
let _paceUntil = 0;
const _fetchMs = [];
async function waitForPace() {
  const wait = _paceUntil - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
function notePace(ms) {
  _paceUntil = Math.max(_paceUntil, Date.now() + pauseAfterFetch(ms));
}
/** Abrufzeiten fuer das Journal: Anzahl, Median, p90, Anteil ueber der Besucherfrist. */
export function fetchStats(list, slowMs = PACE.slowMs) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { n: s.length, p50: at(0.5), p90: at(0.9), slow: s.filter((x) => x > slowMs).length };
}
// Volle Tage (Migration 0095): Endtag E von Hand setzen (sonst pinDataEnd).
const END_ARG = (() => {
  const i = args.indexOf('--end');
  if (i < 0) return null;
  const v = args[i + 1];
  if (!isIsoDay(v)) {
    console.error(`ERROR: --end erwartet YYYY-MM-DD, nicht '${v}'`);
    process.exit(2);
  }
  return v;
})();
const MANIFEST_MODE_OVERRIDE = (() => {
  const i = args.indexOf('--manifest-mode');
  const v = i >= 0 ? args[i + 1] : null;
  if (v && v !== 'replace' && v !== 'merge') {
    console.error(`ERROR: --manifest-mode must be 'replace' or 'merge', got '${v}'`);
    process.exit(2);
  }
  return v;
})();
// A partial run (endpoint-filtered or listing-only) MUST merge — it would
// otherwise clobber the keys it didn't publish. A bare full run replaces (and
// thereby prunes stale keys). --manifest-mode overrides the derivation.
const MERGE_MODE = MANIFEST_MODE_OVERRIDE
  ? MANIFEST_MODE_OVERRIDE === 'merge'
  : (Boolean(ENDPOINT_FILTER) || LISTING_ONLY);

// Cross-invocation advisory lock. The nightly systemd run and any ad-hoc manual
// run execute THIS script, so the lock lives here (systemd Conflicts= can't
// guard ad-hoc `node` calls). Without it, a merge + a concurrent replace would
// splice two writers' partial states into tft/manifest.json (Vercel-Blob has no
// CAS) — logic-flow-critic Hazard D, 2026-06-28.
const LOCK_PATH = process.env.PUBLISH_LOCK_PATH
  || (existsSync('/run/lock') ? '/run/lock/metastats-snapshot-publish.lock' : '.snapshot-publish.lock');
let lockAcquired = false;

// === Helpers ============================================================ //

function ts() { return new Date().toISOString(); }

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Acquire the advisory lock via exclusive-create. If the lockfile exists and its
// holder PID is still alive, another publish is running -> return false. A stale
// lock (holder dead, e.g. SIGKILL) is removed and retried.
function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(LOCK_PATH, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holder = NaN;
      try { holder = Number(readFileSync(LOCK_PATH, 'utf8').trim()); } catch { /* race: gone */ }
      if (pidAlive(holder)) return false;
      try { unlinkSync(LOCK_PATH); } catch { /* already removed */ }
    }
  }
  return false;
}

function releaseLock() {
  try {
    const holder = Number(readFileSync(LOCK_PATH, 'utf8').trim());
    if (holder === process.pid) unlinkSync(LOCK_PATH);
  } catch { /* already gone */ }
}
// Release on every exit path, including process.exit() and SIGTERM (systemd
// stop). SIGKILL can't be caught -> the stale-PID check above reclaims it.
process.on('exit', () => { if (lockAcquired) releaseLock(); });

// Zeitbudget ab Prozessstart (systemd zaehlt TimeoutStartSec je Schritt neu,
// gemessen 10.12.: Hauptprozess 11:41:27 → Abbruch 19:41:27 UTC).
const PROCESS_START = Date.now();

// EIN Schreiber fuer das Manifest (Zwischenstand + Schluss). SIGTERM wartet
// ein laufendes Schreiben ab (hoechstens 60 s, TimeoutStopSec=120) und endet
// wie bisher mit 143 — der Nachlauf (ExecStopPost) bleibt damit unveraendert.
const MANIFEST_WRITER = manifestWriter(writeManifestBody);
process.on('SIGTERM', () => {
  const pending = MANIFEST_WRITER.pending();
  if (!pending) process.exit(143);
  console.log(`[${ts()}] SIGTERM: warte auf das laufende Manifest-Schreiben (hoechstens 60 s)`);
  Promise.race([pending.catch(() => {}), new Promise(r => setTimeout(r, 60_000))])
    .finally(() => process.exit(143));
});

const LOCAL_COPY = localCopyPath(process.env, existsSync);

async function writeManifestBody(body, stage) {
  const blob = await put('tft/manifest.json', body, {
    access: 'public',
    contentType: 'application/json',
    token: TOKEN,
    addRandomSuffix: false,
    allowOverwrite: true,
    // Manifest soll häufig revalidieren — 60s edge + 5min SWR.
    cacheControlMaxAge: 60,
  });
  // Lokale Kopie NACH dem Hochladen: sie sagt „das ist live". Der naechste
  // Lauf auf dieser Box nimmt sie, wenn der Speicher noch den Stand davor
  // ausliefert (Falle Teil-Laeufe, publish-progress.mjs pickBase).
  if (LOCAL_COPY) {
    try {
      const tmp = `${LOCAL_COPY}.${process.pid}.tmp`;
      writeFileSync(tmp, body);
      renameSync(tmp, LOCAL_COPY);
    } catch (err) {
      console.warn(`[${ts()}] lokale Manifest-Kopie (${stage}) nicht geschrieben: ${err?.message || err}`);
    }
  }
  return blob;
}

function readLocalCopy() {
  if (!LOCAL_COPY || !existsSync(LOCAL_COPY)) return null;
  try {
    return JSON.parse(readFileSync(LOCAL_COPY, 'utf8'));
  } catch (err) {
    console.warn(`[${ts()}] lokale Manifest-Kopie unlesbar: ${err?.message || err}`);
    return null;
  }
}

// Loads the currently-published manifest ONCE per run (memoized). Both the
// patch-resolution fallback and the MERGE_MODE entry-merge read from this, so
// there is exactly one GET against the manifest blob per run. _fetchFailed is
// true ONLY when SNAPSHOT_MANIFEST_URL is set but the GET failed (distinct from
// "no URL" = legitimate first run with an empty merge base).
let _oldManifest;
let _oldManifestFetchFailed = false;
async function loadOldManifest() {
  if (_oldManifest !== undefined) return _oldManifest;
  const url = process.env.SNAPSHOT_MANIFEST_URL;
  if (!url) { _oldManifest = null; return null; }
  try {
    _oldManifest = await fetchPayload(url);
  } catch (err) {
    _oldManifest = null;
    _oldManifestFetchFailed = true;
    console.log(`[${ts()}] old-manifest fetch failed: ${err?.message || err}`);
  }
  if (_oldManifest) {
    const picked = pickBase(_oldManifest, readLocalCopy());
    if (picked.source === 'kopie') {
      console.log(`[${ts()}] Manifest-Basis: lokale Kopie (${picked.manifest.writtenAt ?? picked.manifest.builtAt}) ist neuer als der Speicher (${_oldManifest.writtenAt ?? _oldManifest.builtAt})`);
      _oldManifest = picked.manifest;
    }
  }
  return _oldManifest;
}

// Merge-Basis-Wache (Vorfall 2026-08-19). `loadOldManifest` kennt nur zwei
// Faelle: "GET geschlagen" (Flag gesetzt, FATAL weiter unten) und "keine URL"
// = legitimer Erstlauf. Im MERGE-Modus ist der zweite Fall NICHT legitim: ein
// Teil-Lauf hat per Definition Keys, die er nicht publiziert, und schreibt sie
// ohne Basis ersatzlos weg. Gemessen: `--endpoint comps-detail` ohne
// SNAPSHOT_MANIFEST_URL liess von 700 Eintraegen nur die eigenen 240 uebrig.
// Dritter Fall, ebenfalls gedeckt: URL da, GET ok, Basis leer.
// REPLACE bleibt bewusst frei — sonst blockiert die Wache genau den vollen
// Wiederaufbau, mit dem man den Vorfall repariert.
export function mergeBaseError({ mergeMode, manifestUrlSet, baseEntryCount, allowEmptyBase }) {
  if (!mergeMode || allowEmptyBase) return null;
  if (!manifestUrlSet) {
    return 'merge braucht die bestehende Manifest-Basis, aber SNAPSHOT_MANIFEST_URL ist nicht gesetzt'
      + ' — ein Teil-Lauf wuerde alle nicht publizierten Keys loeschen.'
      + ' Env setzen, oder --allow-empty-base wenn wirklich ein Erstlauf gemeint ist.';
  }
  if (!baseEntryCount) {
    return 'merge braucht die bestehende Manifest-Basis, aber sie hat 0 Eintraege'
      + ' — ein Teil-Lauf wuerde nur seine eigenen Keys hinterlassen.'
      + ' Erst einen vollen Lauf fahren, oder --allow-empty-base setzen.';
  }
  return null;
}

// Edge-Cache-Buster. `Cache-Control: no-cache` im REQUEST ignoriert Vercels
// Edge komplett — gemessen 2026-08-17: `X-Vercel-Cache: HIT` trotz des Headers.
// Ohne einen Parameter, der in den Cache-Key eingeht, liest der Publisher also
// die Edge-Kopie der letzten 6 h und der Route-seitige Publisher-Bypass
// (isSnapshotPublisher) kaeme nie zum Zug. Ein Wert pro Lauf reicht: innerhalb
// eines Laufs ist jede Permutation nur einmal dran — Ausnahme der zweite
// Versuch lueckenhafter Detail-Staende und fehlgeschlagener Listen, der deshalb
// `${RUN_ID}-r2` nimmt (gemessen 15.10.2026: gleiche Adresse → MISS, dann HIT).
const RUN_ID = `${Date.now().toString(36)}`;

// Volle Tage (Migration 0095): EIN Endtag E fuer den ganzen Lauf, als &end= an
// jede Permutation (die Routen nehmen ihn nur mit der Publisher-Kopfzeile
// an) und als manifest.dataThrough fuer die Besucher. Ohne Pin rechnete jede
// Route ihr eigenes E — kommt waehrend des Laufs eine Region dazu, laegen in
// einem Manifest Staende mit zwei Endtagen. null = kein Pin: dann bestimmt
// jede Route E selbst (bzw. rechnet das alte Fenster, wenn die Seite
// FULL_DAY_WINDOW=0 hat — den Schalter liest die Seite, nicht dieses Skript).
let DATA_END = null;
// Endtag der ersten Comps-Antwort (Route im Publisher-Modus, ohne Wartezeit)
// — Rueckfall, wenn weder --end noch die Uebergabe der Vorab-Rechnung da ist.
let _apiDataEnd = null;

// Teiltag D (Plan Teil 3, TFT_PARTIAL_DAY=1): { partialThrough, partialAt }
// oder null. Geht als &pend=/&pat= an jede Permutation (die Routen nehmen es
// nur mit der Publisher-Kopfzeile an) und ins Manifest.
let PARTIAL = null;
// Teil-Lauf nach einem 3-Stunden-Stueck (decidePartialRun).
let PARTIAL_RUN = false;

/**
 * Teiltag fuer diesen Lauf. Quelle wie beim Endtag: Teil-Lauf von Hand
 * (MERGE) → der der Basis; sonst die Uebergabe der Vorab-Rechnung, wenn E von
 * dort kam (gleiche Fenster wie ihre Listen); sonst die DB. Nur D = E + 1.
 */
export function pinPartialDay({ env = process.env, dataEnd, endSource = null, mergeMode = MERGE_MODE, mergeBase = null, handoff, dbPartial = null } = {}) {
  if (env.TFT_PARTIAL_DAY !== '1' || env.FULL_DAY_WINDOW === '0' || !isIsoDay(dataEnd)) return { partial: null, source: 'off' };
  const next = addDays(dataEnd, 1);
  const validAt = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  if (mergeMode) {
    const ok = mergeBase?.dataThrough === dataEnd && mergeBase?.partialThrough === next && validAt(mergeBase?.partialAt);
    return { partial: ok ? { partialThrough: next, partialAt: mergeBase.partialAt } : null, source: 'manifest' };
  }
  if (endSource === 'precompute' && handoff !== undefined) {
    const ok = handoff && handoff.dataEnd === dataEnd && handoff.partialThrough === next && validAt(handoff.partialAt);
    return { partial: ok ? { partialThrough: next, partialAt: handoff.partialAt } : null, source: 'precompute' };
  }
  const ok = dbPartial && dbPartial.partialThrough === next && validAt(dbPartial.partialAt);
  return { partial: ok ? { partialThrough: next, partialAt: dbPartial.partialAt } : null, source: 'db' };
}

// Teil-Lauf: hoechstens so alte Basis (ein Tag + Puffer).
export const PARTIAL_RUN_MAX_BASE_AGE_MS = 26 * 3600 * 1000;

/**
 * Teil-Lauf statt Voll-Lauf (Plan Teil 3: „voll nur bei Fensterwechsel"):
 * nur mit Teiltag, ohne Hand-Schalter, und nur wenn das bestehende Manifest
 * frisch ist und genau dieselben Tage hat (E und D gleich, nur der Stand von
 * D ist neuer) und dieselben Patches. Dann aendert sich nur D, und nur der
 * aktuelle Patch × alle Regionen wird neu abgelegt; alles andere bleibt.
 */
export function decidePartialRun({ env = process.env, flagged = false, base, dataEnd, partial, patches, now = Date.now() } = {}) {
  if (env.TFT_PARTIAL_DAY !== '1' || env.PUBLISH_PARTIAL_AUTO === '0') return false;
  if (flagged || !partial || !base || !isIsoDay(dataEnd)) return false;
  const built = Date.parse(base.builtAt);
  if (!Number.isFinite(built) || now - built > PARTIAL_RUN_MAX_BASE_AGE_MS || built > now + 60_000) return false;
  if (!base.entries || typeof base.entries !== 'object' || Object.keys(base.entries).length === 0) return false;
  if (base.dataThrough !== dataEnd || (base.fullThrough ?? base.dataThrough) !== dataEnd) return false;
  if (base.partialThrough !== partial.partialThrough) return false;
  if (!patches?.current || base.patches?.current !== patches.current) return false;
  if ((base.patches?.previous ?? null) !== (patches.previous ?? null)) return false;
  return true;
}

/** Permutationen eines Teil-Laufs: aktueller Patch, alle Regionen. */
export function isPartialRunPerm(perm) {
  return perm?.patch === 'current' && perm?.region === 'all';
}

/** Teiltag-Felder des Manifests; leer ohne Teiltag. */
export function manifestPartialFields({ mergeMode, base, dataEnd, partial }) {
  if (mergeMode) {
    if (!base?.partialThrough) return {};
    return { fullThrough: base.fullThrough ?? base.dataThrough ?? null, partialThrough: base.partialThrough, partialAt: base.partialAt ?? null };
  }
  return partial && dataEnd ? { fullThrough: dataEnd, partialThrough: partial.partialThrough, partialAt: partial.partialAt } : {};
}

export function pinDataEnd({ env = process.env, endArg = END_ARG, mergeMode = MERGE_MODE, mergeBase = null, handoff, apiDataEnd = null } = {}) {
  if (env.FULL_DAY_WINDOW === '0') return { end: null, source: 'off' };
  if (endArg) return { end: endArg, source: '--end' };
  // Teil-Lauf: Endtag der Basis, wie die gepinnten Patches — sonst stuenden
  // neue und uebernommene Staende mit verschiedenen Endtagen im Manifest.
  if (mergeMode && isIsoDay(mergeBase?.dataThrough)) return { end: mergeBase.dataThrough, source: 'manifest' };
  // Die Vorab-Rechnung derselben Unit hat ihre Listen unter diesem Tag abgelegt.
  if (handoff !== undefined) return { end: handoff, source: 'precompute' };
  return { end: isIsoDay(apiDataEnd) ? apiDataEnd : null, source: 'api' };
}

function buildUrl(apiPath, p, pubId = RUN_ID) {
  const qs = new URLSearchParams({
    patch: p.patch,
    region: p.region,
    days: String(p.days),
    bucket: p.bucket,
    source: 'data',
  });
  // Ohne Rang waehlt der Server ihn selbst (sonst stuende „bucket=undefined“ in der Adresse).
  if (!p.bucket) qs.delete('bucket');
  if (p.minGames > 0) qs.set('minGames', String(p.minGames));
  if (DATA_END) qs.set('end', DATA_END);
  setPartialParams(qs);
  qs.set('_pub', pubId);
  return `${BASE}${apiPath}?${qs.toString()}`;
}

function setPartialParams(qs) {
  if (!DATA_END || !PARTIAL) return;
  qs.set('pend', PARTIAL.partialThrough);
  qs.set('pat', PARTIAL.partialAt);
}

function ownApiHeaders(url) {
  if (!url.startsWith(`${BASE}/api/`)) return {};
  if (!PUB_TOKEN && DRY_RUN) return {};
  return publisherHeaders(PUB_TOKEN);
}

async function fetchPayload(url, attempt = 1) {
  // Bremse nur fuer die eigenen Routen (DB-Last), nicht fuer den Blob-Speicher.
  const own = url.startsWith(`${BASE}/api/`);
  if (own) await waitForPace();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60_000);
  const t0 = Date.now();
  let paced = false;
  const pace = () => {
    if (!own || paced) return;
    paced = true;
    const ms = Date.now() - t0;
    _fetchMs.push(ms);
    notePace(ms);
  };
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      // Tell Vercel-Edge to not return a stale cached copy — we want the
      // freshest data the moment after daily-crawl completes.
      // Publisher-Vorrecht nur an die eigenen Routen, nie an den Blob-Speicher.
      headers: { 'Cache-Control': 'no-cache', ...ownApiHeaders(url) },
      redirect: 'follow',
    });
    clearTimeout(t);
    pace();
    if (!res.ok) {
      // Hoechstens zwei Wiederholungen (2026-10-02, vorher drei): unter
      // Vollauslastung der DB ist jede Wiederholung eine weitere schwere
      // Abfrage, die Besucher-Anfragen in den 8-s-Abbruch draengt. Scheitert
      // die Permutation trotzdem, bleibt ihr alter Eintrag (Carry-Over).
      if (attempt < 3 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        // Backoff bewusst lang (5s / 20s / 45s statt 2s / 4s): die 502er hier
        // sind KEINE sporadischen Netzfehler, sondern serverseitige Timeouts
        // auf schweren jsonb-Aggregaten (7d-Fenster). Ein sofortiger Retry
        // faehrt in dieselbe kalte Query und timeoutet erneut — der erste
        // Versuch waermt aber Visibility-Map und Plan-Cache auf, sodass ein
        // spaeterer Versuch echte Chancen hat. Siehe
        // reference_tft_stats_vacuum_perf.md.
        const backoffMs = [20_000, 60_000][attempt - 1];
        await new Promise(r => setTimeout(r, backoffMs));
        return fetchPayload(url, attempt + 1);
      }
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    clearTimeout(t);
    pace();
    if (attempt < 2 && err?.name === 'AbortError') {
      return fetchPayload(url, attempt + 1);
    }
    throw err;
  }
}

// Resolved patches kommen aus dem ersten erfolgreichen comps-Call (Default-
// Filter), wo wir filters.patch ablesen können. Wird einmal pro Run gecached.
// Fallback: wenn die API null returnt (get_tft_available_patches Supabase-RPC
// timeoutet), ziehen wir die Patches aus dem existierenden Manifest — das ist
// die Source-of-Truth, die wir gerade aktualisieren.
let _patchInfo = null;
// Set der Seite (aus der Probe) und der Box — nur fuer die Set-Luecke
// (setGapReason), bewusst NICHT in _patchInfo: das landet woertlich als
// `patches` im Manifest.
let _siteSet = null;
let _boxSet = null;

// Eine kleine Abfrage je Lauf. Ohne DB-Zugang oder bei Fehler: {} — dann gibt
// es keine Wiederverwendung und alles wird neu gerechnet (sicherer Rueckfall).
// rows: die Patch-Zeilen selbst (mit set_number) fuer die Patch-Aufloesung
// (scripts/lib/publish-patches.mjs), sonst [].
async function loadDbFingerprints() {
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!url) {
    console.log(`[${ts()}] keine DB-URL — keine Wiederverwendung beendeter Patches`);
    return { fingerprints: {}, rows: [] };
  }
  // Grenzen auf unserer Seite (pg-url.mjs, Vorfall 07.–09.12.2026). 120 s wie
  // bisher faktisch: die Option 60 s verwarf der Pooler, es galt der Standard 2 min.
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: encodePasswordInPgUrl(url),
    statementMs: 120_000,
    queryMs: 150_000,
    connectionTimeoutMillis: 20_000,
  })), { label: 'publish/fingerprints' });
  try {
    await client.connect();
    await applySessionLimits(client, { statementMs: 120_000 });
    const { rows } = await client.query(
      'select patch, set_number, first_day::text as first_day, last_day::text as last_day, total_matches from get_tft_available_patches(30)',
    );
    const out = {};
    for (const info of rows) {
      const fp = patchFingerprint(info);
      if (fp && info.patch) out[info.patch] = fp;
      if (info.patch && info.first_day && info.last_day) {
        _patchRows[info.patch] = { first_day: String(info.first_day).slice(0, 10), last_day: String(info.last_day).slice(0, 10) };
      }
    }
    console.log(`[${ts()}] Patch-Fingerabdruecke aus der DB: ${JSON.stringify(out)}`);
    return { fingerprints: out, rows };
  } catch (err) {
    console.log(`[${ts()}] Patch-Fingerabdruecke nicht lesbar (${err?.message || err}) — keine Wiederverwendung`);
    return { fingerprints: {}, rows: [] };
  } finally {
    await client.end().catch(() => {});
  }
}

// Comp-Zusammenlegungen des Sets fuers Manifest (publish-progress.mjs
// compMergesField). null = nicht lesbar → Feld fehlt, die Seite liest die DB.
async function loadCompMerges(set) {
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!url || !Number.isInteger(set)) return null;
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: encodePasswordInPgUrl(url),
    statementMs: 30_000,
    queryMs: 45_000,
    connectionTimeoutMillis: 20_000,
  })), { label: 'publish/comp-merges' });
  try {
    await client.connect();
    await applySessionLimits(client, { statementMs: 30_000 });
    const { rows } = await client.query('select patch_family, from_key, to_key from get_tft_comp_merges($1)', [set]);
    return compMergesField(set, rows, (s) => createHash('sha256').update(s).digest('hex').slice(0, 16));
  } catch (err) {
    console.log(`[${ts()}] Comp-Zusammenlegungen nicht lesbar (${err?.message || err}) — Manifest ohne Zuordnung, die Seite liest sie aus der DB`);
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

async function resolvePatches() {
  if (_patchInfo) return _patchInfo;
  const currentUrl = buildUrl('/api/tft/comps', {
    patch: 'current', region: 'all', days: 3, bucket: 'all', minGames: 30,
  });
  const previousUrl = buildUrl('/api/tft/comps', {
    patch: 'previous', region: 'all', days: 3, bucket: 'all', minGames: 30,
  });
  const [cur, prev] = await Promise.all([
    fetchPayload(currentUrl).catch(() => null),
    fetchPayload(previousUrl).catch(() => null),
  ]);
  _apiDataEnd = cur?.filters?.dataEnd ?? null;
  // Antwortete die API ohne Vorpatch, GIBT es keinen (Set-Start: nur 19.1 in
  // der Liste) — dann kein Rueckfall, sonst schrieb er jede Nacht den alten
  // Vorpatch (18.x) wieder ins Manifest (02.12.2026). Eine Antwort mit leerer
  // Patch-Liste (Fehlerspeicher der Instanz) zaehlt nicht (probeFromPayloads).
  const probe = probeFromPayloads(cur, prev);
  // Fingerabdruck je Patch (Tage + Spielzahl) direkt aus der DB — NICHT aus
  // der API-Antwort: die Seite haelt ihre Patch-Liste bis zu 6 h im Speicher
  // und kann Nachzuegler-Spiele der Nacht noch nicht kennen.
  const { fingerprints, rows: dbRows } = await loadDbFingerprints();
  // Rueckfall-Kette (10.12.2026, scripts/lib/publish-patches.mjs): Patch-Liste
  // der Seite → DB-Zeilen nach der Regel der Seite → Manifest. Vorher ging die
  // gescheiterte Probe direkt aufs Manifest — am Tag eines neuen Patches der
  // falsche: alle Antworten verworfen, nichts veroeffentlicht.
  let apiList = null;
  let manifestPatches = null;
  let setNumber = null;
  if (!probe.current || !probe.previousKnown) {
    // Eigene Adresse, nicht buildUrl: ohne _pub liefert die Edge bis zu 6 h +
    // 24 h alte Listen (api-cache.ts STATS_CACHE_CONTROL); nie sets=all (das
    // haengte fruehere Sets an — Vorpatch 18.x am Set-Start).
    const listUrl = `${BASE}/api/tft/available-patches?days=30&_pub=${RUN_ID}`;
    apiList = apiPatchList(await fetchPayload(listUrl).catch(() => null));
    console.log(`[${ts()}] Patch-Liste der Seite: ${apiList ? apiList.map((p) => p.patch).join(', ') : 'nicht erhalten'}`);
    manifestPatches = (await loadOldManifest())?.patches ?? null;
    if (dbRows.length > 0) {
      // Erst hier geladen: current-set bricht ohne Set-Datei beim Import ab —
      // dann eben ohne DB-Stufe (publish-patches.mjs ueberspringt sie).
      try {
        ({ CURRENT_SET: setNumber } = await import('./lib/current-set.mjs'));
      } catch (err) {
        console.log(`[${ts()}] Set der Box nicht lesbar (${err?.message || err}) — Patch ohne DB-Stufe`);
      }
    }
  }
  _siteSet = payloadSet(cur);
  _boxSet = setNumber;
  if (_siteSet == null && _boxSet == null) {
    try {
      ({ CURRENT_SET: _boxSet } = await import('./lib/current-set.mjs'));
    } catch (err) {
      console.log(`[${ts()}] Set der Box nicht lesbar (${err?.message || err}) — Set-Pruefung ohne Box-Set`);
    }
  }
  const resolved = resolvePublisherPatches({ probe, apiList, dbRows, setNumber, manifest: manifestPatches });
  for (const w of resolved.warnings) console.log(`[${ts()}] Patch-Aufloesung: ${w}`);
  _patchInfo = { current: resolved.current, previous: resolved.previous };
  _patchFingerprints = fingerprints;
  console.log(`[${ts()}] Resolved patches: current=${_patchInfo.current}, previous=${_patchInfo.previous} (Quelle: ${resolved.source ?? '—'}, Vorpatch: ${resolved.previousFrom ?? '—'})`);
  return _patchInfo;
}
let _patchFingerprints = {};
// Erster/letzter Tag je Patch (dieselbe Abfrage) — fuer den Fenster-Vergleich
// der Wiederverwendung.
const _patchRows = {};

// Teiltag aus der DB, wenn keine Uebergabe der Vorab-Rechnung da ist. Fehler
// oder Tabelle fehlt → null (kein Teiltag, Lauf wie bisher).
async function loadPartialDayFromDb(dataEnd) {
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!url || !isIsoDay(dataEnd)) return null;
  // Grenzen auf unserer Seite (pg-url.mjs); 120 s wie bisher faktisch (Option 30 s verworfen).
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: encodePasswordInPgUrl(url),
    statementMs: 120_000,
    queryMs: 150_000,
    connectionTimeoutMillis: 20_000,
  })), { label: 'publish/partial-day' });
  try {
    await client.connect();
    await applySessionLimits(client, { statementMs: 120_000 });
    const { rows } = await client.query(
      `select region, set_number, day::text as day, slice_at
         from tft_daily_slice_meta
        where day = $1::date`,
      [addDays(dataEnd, 1)],
    );
    const meta = rows.map(r => ({
      region: r.region, set_number: r.set_number, day: r.day,
      slice_at: r.slice_at ? new Date(r.slice_at).toISOString() : null,
    }));
    // Erst hier geladen: current-set liest beim Import die Set-Datei und bricht
    // ohne sie ab — ohne Schalter soll der Publisher sie nicht brauchen.
    const { ACTIVE_REGIONS } = await import('./lib/active-regions.mjs');
    const { CURRENT_SET } = await import('./lib/current-set.mjs');
    return pickPartialDay(meta, { dataEnd, regions: ACTIVE_REGIONS, setNumber: CURRENT_SET });
  } catch (err) {
    console.log(`[${ts()}] Teiltag nicht lesbar (${err?.message || err}) — ohne Teiltag`);
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

// --- Wiederverwendung beendeter Patches (2026-10-02) ----------------------
// Der Vorpatch aendert sich nicht mehr: sein Zeitfenster haengt am Patch-Ende,
// nicht am heutigen Tag. Ihn jede Nacht neu zu rechnen war rund die Haelfte der
// Listen-Last auf der DB. Wiederverwendet wird nur, wenn ALLES passt:
// - Alias "previous" (der laufende Patch wird immer neu gerechnet)
// - das alte Manifest hatte dieselben Patches current/previous (kein
//   Patch-Wechsel dazwischen; sonst stimmte die eingebettete Patch-Liste nicht)
// - der Fingerabdruck erster Tag | letzter Tag | Spielzahl ist unveraendert —
//   kommen Nachzuegler-Spiele dazu, aendert sich die Spielzahl und es wird neu
//   gerechnet (User-Auflage: keine Daten der letzten Tage verlieren)
// - der Eintrag ist hoechstens 7 Tage alt (erzwungener Neubau)
// - der Patch wurde seit dem Bau nicht umbenannt (Markerdatei
//   tft-patch-relabel-changed.json der Umbenennung, 2026-10). Sonst haette ein
//   Tag den Patch gewechselt, ohne dass sich Tage oder Spielzahl zwingend aendern.
//   Ist die Markerdatei unlesbar, wird nichts wiederverwendet.
export const REUSE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export function patchFingerprint(info) {
  if (!info?.first_day || !info?.last_day || info.total_matches == null) return null;
  return `${info.first_day}|${info.last_day}|${Number(info.total_matches)}`;
}

export function reusableEntry({ alias, key, patches, fingerprints, oldManifest, baseEntries, now, relabeledAt, expectWindow = null }) {
  if (alias !== 'previous') return null;
  const prev = patches?.previous;
  if (!prev || !patches.current || !oldManifest) return null;
  if (oldManifest.patches?.current !== patches.current || oldManifest.patches?.previous !== prev) return null;
  const fp = fingerprints?.[prev];
  if (!fp || oldManifest.fingerprints?.[prev] !== fp) return null;
  const entry = baseEntries?.[key];
  if (!entry?.url || entry.key !== key) return null;
  const built = Date.parse(entry.builtAt);
  if (!Number.isFinite(built) || now - built > REUSE_MAX_AGE_MS || built > now + 60_000) return null;
  const relabeled = Date.parse(relabeledAt?.[prev]);
  if (Number.isFinite(relabeled) && relabeled >= built) return null;
  // Fenster (Plan Teil 3): traegt der Eintrag Start- und Endtag, muessen beide
  // zum heutigen Fenster passen. Eintraege von vor der Umstellung haben keine
  // Felder — fuer sie bleibt der Fingerabdruck (erster/letzter Tag) die Pruefung.
  if (expectWindow && entry.startDay && entry.endDay
    && (entry.startDay !== expectWindow.startDay || entry.endDay !== expectWindow.endDay)) return null;
  return entry;
}

/** Fenster eines Vorpatch-Eintrags zum heutigen Endtag (null = unbekannt). */
export function reuseWindowFor({ dataEnd, partialEnd = null, requestedDays, patch, row }) {
  if (!isIsoDay(dataEnd) || !row?.first_day || !row?.last_day || !patch) return null;
  const w = dataWindow({ dataEnd, requestedDays, patchFilter: patch, patch: row, partialEnd });
  return { startDay: w.startDay, endDay: w.endDay };
}

/** Alias -> konkreter Patch. Muss identisch sein zu dem, was der Key kodiert. */
function resolvePermPatch(perm, patches) {
  return perm.patch === 'current'
    ? patches.current
    : perm.patch === 'previous' ? patches.previous : perm.patch;
}

// Nur Abfragen mit aufloesbarem Patch. Am Set-Start gibt es keinen Vorpatch
// (resolvePatches: previous=null) — die 'previous'-Haelfte der Matrix ist dann
// nicht anwendbar, kein Fehlversuch. Als „uebersprungen“ standen sie bis
// 02.12.2026 im Nenner der 50-%-Regel: hochgeladen/(hochgeladen+530) erreicht
// ohne Diamond+-Daten nie 0,5, der Lauf brach ohne Manifest ab.
export function applicablePerms(perms, patches) {
  return perms.filter(p => resolvePermPatch(p, patches));
}

// Tot ist ein Endpunkt erst, wenn mindestens eine Abfrage Daten haette liefern
// muessen (weder gemessen leer noch optional) und keine durchkam. Sonst bliebe
// die Unit am Set-Start dauerhaft „failed“: detail-builds hat nur eine
// optionale Master+-Abfrage, und Master+ ist dann leer.
export function deadEndpointNames(endpointStats) {
  return Object.entries(endpointStats)
    .filter(([, s]) => s.total - (s.empty ?? 0) - (s.optionalErrors ?? 0) > 0 && s.ok === 0)
    .map(([name]) => name);
}

/**
 * Patch-Drift zwischen Key und Body. Der Key kodiert `resolvedPatch`, der Body
 * traegt ihn nochmal in `filters.patch`. Am 2026-08-17 gemessen: mehrere Blobs
 * unter `…/17.9/…` enthielten `patch: "17.8"` — Folge des Selbst-Recyclings,
 * bei dem der Publisher seinen eigenen eingefrorenen Blob zurueckgelesen und
 * unter dem neuen Patch-Key wieder hochgeladen hat. Ein solcher Upload macht
 * aus einem Frische-Problem eine Falschaussage.
 *
 * Nur echter Mismatch blockt; `null` passiert (Cold-Supabase-Fall, siehe
 * app/lib/snapshot-lookup.ts).
 */
function patchDrift(payload, resolvedPatch) {
  const p = payload?.filters?.patch;
  if (p == null) return null;
  return String(p) === String(resolvedPatch)
    ? null
    : `patch drift: key=${resolvedPatch} body=${p}`;
}

// retry: zweiter Versuch einer fehlgeschlagenen Liste am Laufende — eigener
// Edge-Cache-Buster (scripts/lib/publish-retry.mjs).
async function publishPermutation(endpoint, apiPath, perm, patches, { retry = false } = {}) {
  const resolvedPatch = resolvePermPatch(perm, patches);
  if (!resolvedPatch) {
    return { skipped: true, reason: `no resolved patch for alias ${perm.patch}` };
  }
  const url = buildUrl(apiPath, perm, retry ? `${RUN_ID}-r2` : RUN_ID);
  const t0 = Date.now();
  const payload = await fetchPayload(url);
  const fetchMs = Date.now() - t0;
  // Vor der Leer-Pruefung: in der Set-Luecke ist jede Antwort leer — das ist
  // ein Fehler (alter Eintrag bleibt), kein „gemessen leer" (publish-patches.mjs).
  const setGap = answerSetGap(payload);
  if (setGap) return { error: `Set-Luecke: ${setGap}`, fetchMs };
  if (!payload || payload.hasData === false) {
    return { skipped: true, reason: 'empty payload', fetchMs };
  }
  const drift = patchDrift(payload, resolvedPatch);
  if (drift) return { skipped: true, reason: drift, fetchMs, driftPatch: String(payload.filters.patch) };
  const key = snapshotKey(endpoint, { ...perm, patch: resolvedPatch });
  const body = JSON.stringify(payload);
  const bytes = Buffer.byteLength(body, 'utf8');
  if (DRY_RUN) {
    return { uploaded: false, key, bytes, fetchMs, builtAt: ts(), url: '(dry-run)' };
  }
  const t1 = Date.now();
  const blob = await put(key, body, {
    access: 'public',
    contentType: 'application/json',
    token: TOKEN,
    addRandomSuffix: false,
    allowOverwrite: true,
    // Cache-Control auf dem Blob: 6h hard. API-Route auf Vercel reads via
    // BLOB_READ_WRITE_TOKEN und liefert JSON aus — Vercel-Edge cached die
    // Route-Response, nicht den Blob direkt.
    cacheControlMaxAge: 21600,
  });
  const uploadMs = Date.now() - t1;
  return {
    uploaded: true,
    key,
    bytes,
    fetchMs,
    uploadMs,
    url: blob.url,
    builtAt: ts(),
    window: entryWindow(perm, payload),
  };
}

// Start- und Endtag eines Vorpatch-Stands fuers Manifest (nur 'previous' wird
// wiederverwendet, nur dort lohnt das Feld).
function entryWindow(perm, payload) {
  if (perm?.patch !== 'previous') return null;
  const s = payload?.filters?.startDay;
  const e = payload?.filters?.endDay;
  return isIsoDay(s) && isIsoDay(e) ? { startDay: s, endDay: e } : null;
}

// retry: zweiter Versuch eines lueckenhaften Stands — eigener Edge-Cache-
// Buster und genau ein Abruf (kein 502-Backoff von 20/60 s; was dann noch
// lueckenhaft ist, regelt die Rangfolge in assembleDetailEntries).
async function publishDetailPermutation(perm, patches, { retry = false } = {}) {
  const resolvedPatch = perm.patch === 'current'
    ? patches.current
    : perm.patch === 'previous' ? patches.previous : perm.patch;
  if (!resolvedPatch) {
    return { skipped: true, reason: `no resolved patch for alias ${perm.patch}` };
  }
  const qs = new URLSearchParams({
    patch: perm.patch,
    region: perm.region,
    days: String(perm.days),
    bucket: perm.bucket,
    slug: perm.slug,
    source: 'data',
  });
  if (perm.minGames > 0) qs.set('minGames', String(perm.minGames));
  if (DATA_END) qs.set('end', DATA_END);
  setPartialParams(qs);
  qs.set('_pub', retry ? `${RUN_ID}-r2` : RUN_ID);
  const url = `${BASE}/api/tft/comps?${qs.toString()}`;
  const t0 = Date.now();
  // fetchPayload wiederholt nur bei attempt < 3 (502/503/504) bzw. < 2 (Abbruch).
  const payload = await fetchPayload(url, retry ? 3 : 1);
  const fetchMs = Date.now() - t0;
  const setGap = answerSetGap(payload);
  if (setGap) return { error: `Set-Luecke: ${setGap}`, fetchMs };
  if (!payload || payload.hasData === false || !payload.comp) {
    return { skipped: true, reason: 'empty payload', fetchMs };
  }
  const drift = patchDrift(payload, resolvedPatch);
  if (drift) return { skipped: true, reason: drift, fetchMs, driftPatch: String(payload.filters.patch) };
  // Ein Stand je Familie (E2): Blob unter der Anker-Familie, Manifest-
  // Schluessel fuer alle zusammengelegten Familien + den abgefragten Slug.
  const { blobKey, keys } = detailTargetKeys(perm, resolvedPatch, payload);
  const partial = isPartialDetail(payload);
  const body = JSON.stringify(payload);
  const bytes = Buffer.byteLength(body, 'utf8');
  if (DRY_RUN) {
    return { uploaded: false, dryRun: true, keys, entry: { url: '(dry-run)', bytes, builtAt: ts(), partial }, bytes, fetchMs };
  }
  const t1 = Date.now();
  const blob = await put(blobKey, body, {
    access: 'public',
    contentType: 'application/json',
    token: TOKEN,
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 21600,
    // Bound the upload so a hung blob PUT can't block all workers and hold the
    // publish lock indefinitely. Audit M3, 2026-06-28.
    abortSignal: AbortSignal.timeout(120_000),
  });
  const uploadMs = Date.now() - t1;
  return {
    uploaded: true,
    keys,
    entry: { url: blob.url, bytes, builtAt: ts(), partial },
    bytes,
    fetchMs,
    uploadMs,
  };
}

// Ziele der Detail-Welle: die Familien der Standardliste mit ihrem Link-Slug
// (/api/tft/comps/families — dieselbe Regel wie Liste und Sitemap). Rueckfall:
// die alte Auswahl (meistgespielte Zeilen der Liste), dann ohne Familien-
// Schluessel. Leer → der Aufrufer traegt den Vorlauf weiter.
async function detailTargets() {
  try {
    const body = await fetchPayload(`${BASE}/api/tft/comps/families?_pub=${RUN_ID}`);
    const targets = (Array.isArray(body?.targets) ? body.targets : [])
      .filter(t => typeof t?.slug === 'string' && t.slug.length > 0 && typeof t.familyKey === 'string')
      .map(t => ({ slug: t.slug, family: t.familyKey }));
    if (targets.length > 0) return { targets, source: 'families' };
    console.log(`  ✗ comps-detail: /api/tft/comps/families ohne Ziele — alte Auswahl`);
  } catch (err) {
    console.log(`  ✗ comps-detail: /api/tft/comps/families: ${err?.message || err} — alte Auswahl`);
  }
  try {
    // Slug-Quelle: Standardliste, 3d — das 7d-Listing ist ohne Snapshot nicht
    // abrufbar (3× 502 gemessen, 8-s-RPC-Deckel). Ohne bucket waehlt der Server
    // den Rang wie fuer die Seite (TFT_DEFAULT_BUCKET).
    const listingUrl = buildUrl('/api/tft/comps', {
      // Ohne minGames = dieselbe Anfrage wie die Seite, trifft den mg0-Snapshot.
      patch: 'current', region: 'all', days: 3,
    });
    const listing = await fetchPayload(listingUrl);
    const comps = Array.isArray(listing?.comps) ? listing.comps : [];
    // Nach SPIELEN, nicht nach der Listen-Reihenfolge (die sortiert nach
    // avgPlacement): der Vorrat soll die haeufigsten Aufrufe decken.
    const targets = comps
      .filter(c => c.clusterKey)
      .slice()
      .sort((a, b) => (Number(b.games) || 0) - (Number(a.games) || 0))
      .slice(0, DETAIL_TOP_N)
      .map(c => ({ slug: c.clusterKey, family: null }));
    if (targets.length > 0) return { targets, source: 'fallback' };
  } catch (err) {
    console.log(`  ✗ comps-detail: failed to extract top slugs: ${err?.message || err}`);
  }
  return { targets: [], source: 'carried' };
}

async function processWithConcurrency(items, fn, concurrency) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        results[i] = { error: err?.message || String(err) };
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

// === Main =============================================================== //

async function main() {
  if (!TOKEN && !DRY_RUN) {
    console.error('ERROR: BLOB_READ_WRITE_TOKEN env var required (set --dry-run to skip uploads).');
    process.exit(2);
  }
  if (!DRY_RUN) {
    if (!acquireLock()) {
      console.log(`[${ts()}] another publish holds ${LOCK_PATH} — skipping (a concurrent publish is active)`);
      return; // benign skip, exit 0 — the active run handles this publish
    }
    lockAcquired = true;
  }
  // Ohne angenommenes Vorrecht laese der Lauf den eigenen Vorrat und schriebe
  // ihn eingefroren neu (snapshot-publisher.mjs) — dann lieber laut scheitern.
  if (PUB_TOKEN || !DRY_RUN) {
    try {
      await assertPublisherAccepted(BASE, PUB_TOKEN);
    } catch (e) {
      console.error(`[${ts()}] FATAL: ${e.message}`);
      process.exit(1);
    }
  }
  console.log(`[${ts()}] publisher base=${BASE}, conc=${CONCURRENCY}, dryRun=${DRY_RUN}${ENDPOINT_FILTER ? ', endpoint=' + ENDPOINT_FILTER : ''}${LISTING_ONLY ? ', listing-only' : ''}`);

  let patches = await resolvePatches();

  // Merge-base load (logic-flow Blocker A/B): in MERGE_MODE read the existing
  // manifest UNCONDITIONALLY and EARLY — before any blob upload — so a partial
  // run preserves the keys it doesn't publish, and a fetch failure aborts with
  // zero side effects rather than clobbering the manifest.
  let baseEntries = {};
  let reuseManifest = null;
  // Bestehendes Manifest im Voll-Lauf (Basis fuer den Teil-Lauf-Entscheid).
  let replaceBase = null;
  let relabeledAt = {};
  if (MERGE_MODE) {
    const base = await loadOldManifest();
    if (_oldManifestFetchFailed) {
      console.error(`[${ts()}] FATAL: merge needs the existing manifest but SNAPSHOT_MANIFEST_URL fetch failed — aborting before any upload to avoid clobbering it`);
      process.exit(4);
    }
    baseEntries = (base && base.entries && typeof base.entries === 'object') ? base.entries : {};
    const baseErr = mergeBaseError({
      mergeMode: true,
      manifestUrlSet: Boolean(process.env.SNAPSHOT_MANIFEST_URL),
      baseEntryCount: Object.keys(baseEntries).length,
      allowEmptyBase: ALLOW_EMPTY_BASE,
    });
    if (baseErr) {
      console.error(`[${ts()}] FATAL: ${baseErr}`);
      process.exit(4);
    }
    // Blocker C: pin patches to the merge-base so this run's new keys are built
    // under the SAME patch as the preserved keys. Otherwise a patch bump mid-run
    // would key new listing data under X while preserved detail sits under W,
    // and the manifest's top-level patches would match only one of them.
    if (base?.patches?.current) patches = base.patches;
    console.log(`[${ts()}] manifest-mode=MERGE — base ${Object.keys(baseEntries).length} entries preserved, patches pinned to base (current=${patches.current}, previous=${patches.previous ?? null}, Quelle: merge-base)`);
  } else {
    // Carry-Over-Basis (2026-08-17): REPLACE prunt Keys, die dieser Lauf nicht
    // regenerieren konnte. Gemessen nach dem 17:21-Lauf: Manifest 1.132 -> 685,
    // und `/tft/comps` im UI-Default (all/diamond_plus/3d) antwortete danach mit
    // 502 — die Perm scheitert am 20-s-statement_timeout, ihr Snapshot war aber
    // das Einzige, was die Seite ueberhaupt bediente.
    //
    // Unterschied zum MERGE-Modus: hier wird NUR fuer Perms uebernommen, die in
    // diesem Lauf mit einem FEHLER endeten (konnte nicht gemessen werden). Ein
    // `skipped: empty payload` (gemessen, keine Daten) wird weiterhin geprunt —
    // sonst lieferten wir alte Zahlen fuer eine Comp aus, die es nicht mehr gibt.
    // Stale Keys ausserhalb dieses Laufs bleiben ebenfalls geprunt.
    const base = await loadOldManifest();
    baseEntries = (!_oldManifestFetchFailed && base?.entries && typeof base.entries === 'object')
      ? base.entries
      : {};
    console.log(`[${ts()}] manifest-mode=REPLACE (full run) — stale keys pruned, ${Object.keys(baseEntries).length} entries als Carry-Over-Basis fuer Fehlschlaege`);
    if (!_oldManifestFetchFailed && base) reuseManifest = base;
    if (!_oldManifestFetchFailed && base) replaceBase = base;
    if (reuseManifest) {
      try {
        relabeledAt = readChangedMarker(defaultStateDir())?.patches ?? {};
      } catch (err) {
        console.warn(`[${ts()}] reuse off: Markerdatei der Patch-Umbenennung unlesbar (${err.message}) — Vorpatch wird neu gerechnet`);
        reuseManifest = null;
      }
    }
  }
  // Set-Luecke (User-Entscheid 10.12.2026, publish-patches.mjs setGapReason):
  // gegen das endgueltige patches.current, also nach dem Anheften an die
  // MERGE-Basis. Nichts hochladen, Manifest unveraendert; Exit 0, weil der
  // Zustand am Set-Start erwartet ist (Exit != 0 loeste box/fehlgeschlagene-
  // dienste an jedem Set-Start aus). Haelt er an, meldet snapshot/manifest-
  // frische nach 30 h. Die Seite verwirft alte Staende ohnehin
  // (snapshot-lookup.ts Set-Pruefung) — der Abbruch spart DB-Last und ein
  // frisch aussehendes leeres Manifest. Neuer Lauf: naechster Tageslauf oder
  // von Hand, sobald die Seite Set N nennt.
  const setGap = setGapReason({ current: patches.current, siteSet: _siteSet, boxSet: _boxSet });
  if (setGap) {
    console.log(`[${ts()}] SET-LUECKE: ${setGap.reason} — nichts hochgeladen, Manifest unveraendert.`);
    return;
  }
  const checkedSet = _siteSet ?? _boxSet;
  console.log(`[${ts()}] Set-Pruefung: ${checkedSet == null ? 'uebersprungen (Set unbekannt)' : `${_siteSet != null ? 'Seite' : 'Box'} Set ${checkedSet}, Patch ${patches.current} — ok`}`);
  // Zuordnung, mit der die Routen in diesem Lauf rechnen (build-comp-merges
  // lief als ExecStartPre davor). Geht in Zwischenstand und Schluss-Manifest.
  const compMerges = DRY_RUN ? null : await loadCompMerges(checkedSet);
  if (compMerges) console.log(`[${ts()}] Comp-Zusammenlegungen Set ${compMerges.set}: ${compMerges.rows.length} (Kennung ${compMerges.hash})`);

  // Nur im Voll-Lauf: ein Teil-Lauf (MERGE) behaelt ohnehin die Basis.
  const tryReuse = (endpoint, perm) => {
    if (!reuseManifest || !perm || perm.patch !== 'previous' || !patches.previous) return null;
    const key = snapshotKey(endpoint, { ...perm, patch: patches.previous });
    const expectWindow = reuseWindowFor({
      dataEnd: DATA_END, partialEnd: PARTIAL?.partialThrough ?? null,
      requestedDays: perm.days, patch: patches.previous, row: _patchRows[patches.previous],
    });
    const entry = reusableEntry({
      alias: perm.patch, key, patches, fingerprints: _patchFingerprints,
      oldManifest: reuseManifest, baseEntries, now: Date.now(), relabeledAt, expectWindow,
    });
    return entry ? { reused: true, key, entry } : null;
  };

  if (!patches.current) {
    console.error(`[${ts()}] FATAL: could not resolve "current" patch — aborting`);
    process.exit(3);
  }

  const pinned = pinDataEnd({
    mergeBase: MERGE_MODE ? await loadOldManifest() : null,
    handoff: readDataEndHandoff(),
    apiDataEnd: _apiDataEnd,
  });
  DATA_END = pinned.end;
  console.log(`[${ts()}] Endtag: ${DATA_END ?? '— (kein Pin, Routen bestimmen ihn selbst)'} (Quelle: ${pinned.source})`);

  // Teiltag (TFT_PARTIAL_DAY=1): ohne Schalter bleibt PARTIAL null und der
  // Lauf wie bisher.
  if (process.env.TFT_PARTIAL_DAY === '1' && DATA_END) {
    const handoffPartial = readPartialDayHandoff();
    const fromHandoff = pinned.source === 'precompute' && handoffPartial !== undefined;
    const pinnedPartial = pinPartialDay({
      dataEnd: DATA_END,
      endSource: pinned.source,
      mergeBase: MERGE_MODE ? await loadOldManifest() : null,
      handoff: handoffPartial,
      dbPartial: !MERGE_MODE && !fromHandoff ? await loadPartialDayFromDb(DATA_END) : null,
    });
    PARTIAL = pinnedPartial.partial;
    console.log(`[${ts()}] Teiltag: ${PARTIAL ? `${PARTIAL.partialThrough} (Stand ${PARTIAL.partialAt})` : '—'} (Quelle: ${pinnedPartial.source})`);
    PARTIAL_RUN = !MERGE_MODE && decidePartialRun({
      flagged: Boolean(ENDPOINT_FILTER || LISTING_ONLY || MANIFEST_MODE_OVERRIDE || END_ARG),
      base: replaceBase, dataEnd: DATA_END, partial: PARTIAL, patches,
    });
    if (PARTIAL_RUN) {
      console.log(`[${ts()}] manifest-mode=TEIL-LAUF — gleiche Tage wie der Vorlauf (E ${DATA_END}, D ${PARTIAL.partialThrough}), nur aktueller Patch × alle Regionen, ${Object.keys(baseEntries).length} Eintraege bleiben`);
    }
  }

  const clock = runClock({ start: PROCESS_START });
  // Wegen Zeitbudget nicht versucht: weder Versuch noch Fehler (Vorlauf bleibt).
  let totalBudget = 0;
  const manifestEntries = {};
  // Pro-Endpoint-Abdeckung: ein Gesamt-Fehlerquotient allein kann verbergen,
  // dass ein ganzer Endpoint komplett ausgefallen ist (z.B. alle 108 comps-
  // Permutationen tot, aber 500 units/items/traits gruen -> Quotient sieht
  // harmlos aus). Deshalb zusaetzlich pro Endpoint pruefen.
  const endpointStats = {};
  let totalUploaded = 0;
  let totalCarried = 0;
  // Quelle der Detail-Ziele (families/fallback/carried); null = Welle lief nicht.
  let compsDetailSource = null;
  // Wiederverwendete Eintraege beendeter Patches: weder Versuch noch Fehler,
  // zaehlen deshalb nicht in den Nenner der Abbruch- und Fehlerquoten.
  let totalReused = 0;
  let totalSkipped = 0;
  // Gemessene Leer-Payloads (hasData:false) sind KEIN Fehlversuch: bei einem
  // frischen Set sind Diamond+/Master+ real leer. Sie zaehlen deshalb nicht in
  // den Nenner des 50%-Abbruch-Guards, sonst blockiert die Set-Bump-Woche jeden
  // REPLACE-Lauf. Echte Ausfaelle landen in totalErrors und greifen weiterhin.
  let totalEmpty = 0;
  let totalErrors = 0;
  // Fehler bei Zusatz-Permutationen (optional:true): getragen wie echte Fehler,
  // aber ausserhalb der 2-%-Quote, damit sie keinen Nachtlauf kippen.
  let totalOptionalErrors = 0;
  let totalBytes = 0;
  // Fehlgeschlagene Listen fuer den zweiten Versuch nach der Detail-Welle.
  const listFailures = [];
  // Antworten mit anderem Patch als erwartet (still verworfen, :patchDrift) —
  // gezaehlt, damit ein Lauf wie am 10.12. (0 Uploads, 738 verworfen ohne
  // Logzeile) im Journal sichtbar ist.
  let totalDrift = 0;
  // Drift-Wache (scripts/lib/publish-patches.mjs): die ersten Antworten nennen
  // alle denselben anderen Patch und nichts gelang → sofort abbrechen.
  const driftWatch = createDriftWatch();

  for (const [endpoint, spec] of Object.entries(MATRIX)) {
    if (ENDPOINT_FILTER && endpoint !== ENDPOINT_FILTER) continue;
    // comps-detail wird separat behandelt (Top-N-Slugs aus Listing-Phase).
    if (endpoint === 'comps-detail') continue;
    const planned = PARTIAL_RUN ? spec.permutations.filter(isPartialRunPerm) : spec.permutations;
    const perms = applicablePerms(planned, patches);
    if (perms.length < planned.length) {
      console.log(`[${ts()}] ${endpoint}: ${planned.length - perms.length} Abfragen ohne Patch (kein Vorpatch) ausgelassen`);
    }
    if (perms.length === 0) continue;
    const t0 = Date.now();
    console.log(`[${ts()}] === ${endpoint}: ${perms.length} permutations ===`);

    const results = await processWithConcurrency(
      perms,
      async (perm) => {
        if (driftWatch.stopped) return { skipped: true, reason: 'drift-stop' };
        // Harte Grenze: lieber den Vorlauf tragen als vom 8-h-Abbruch alles verlieren.
        if (!clock.hardOpen()) return { budget: true };
        const r = await (tryReuse(endpoint, perm) ?? publishPermutation(endpoint, spec.apiPath, perm, patches));
        driftWatch.note(perm.patch, r);
        return r;
      },
      CONCURRENCY,
    );
    if (driftWatch.stopped) {
      // Vor jedem Upload (die Wache schaltet beim ersten Erfolg ab): kein Blob,
      // kein Manifest — der bestehende Stand bleibt. Exit 5 wie der 50-%-Waechter.
      console.error(`[${ts()}] ABORT: die ersten ${driftWatch.seen} Antworten fuer „current" nennen Patch ${driftWatch.patch}, erwartet ${patches.current} — nichts hochgeladen, Manifest NICHT geschrieben.`);
      process.exit(5);
    }

    let endpointOk = 0;
    let endpointEmpty = 0;
    let endpointDrift = 0;
    let endpointOptionalErrors = 0;
    let endpointBudget = 0;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const p = perms[i];
      if (r?.reused) {
        manifestEntries[r.key] = r.entry;
        totalReused++;
        endpointOk++;
        continue;
      }
      if (r?.budget) {
        // Zeitbudget: Vorlauf-Eintrag tragen, kein Fehler, kein zweiter Versuch.
        totalBudget++;
        endpointBudget++;
        const carryPatch = resolvePermPatch(p, patches);
        const carryKey = carryPatch ? snapshotKey(endpoint, { ...p, patch: carryPatch }) : null;
        if (carryKey && baseEntries[carryKey] && !manifestEntries[carryKey]) {
          manifestEntries[carryKey] = baseEntries[carryKey];
          totalCarried++;
        }
        continue;
      }
      if (r?.error) {
        if (p.optional) { totalOptionalErrors++; endpointOptionalErrors++; } else totalErrors++;
        console.log(`  ✗ ${endpoint}${p.optional ? ' (optional)' : ''} ${p.patch}/${p.region}/${p.days}d/${p.bucket}: ${r.error}`);
        // Carry-Over: der alte Eintrag bleibt bestehen, statt aus dem Lookup zu
        // fallen. Der Patch-Guard in snapshot-lookup.ts sortiert einen Body aus,
        // der nicht zum Key-Patch passt — ein getragener Eintrag kann also
        // veraltet sein, aber nicht patch-falsch.
        const carryPatch = resolvePermPatch(p, patches);
        const carryKey = carryPatch ? snapshotKey(endpoint, { ...p, patch: carryPatch }) : null;
        let carried = false;
        if (carryKey && baseEntries[carryKey] && !manifestEntries[carryKey]) {
          manifestEntries[carryKey] = baseEntries[carryKey];
          totalCarried++;
          carried = true;
        }
        if (carryKey) {
          listFailures.push({ endpoint, apiPath: spec.apiPath, perm: p, key: carryKey, optional: Boolean(p.optional), carried });
        }
        continue;
      }
      if (r?.skipped) {
        totalSkipped++;
        if (r.reason === 'empty payload') { totalEmpty++; endpointEmpty++; }
        if (r.driftPatch) { totalDrift++; endpointDrift++; }
        continue;
      }
      if (r?.uploaded || DRY_RUN) {
        totalUploaded += r.uploaded ? 1 : 0;
        endpointOk++;
        totalBytes += r.bytes;
        manifestEntries[r.key] = listManifestEntry(r);
      }
    }
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    endpointStats[endpoint] = { ok: endpointOk, total: perms.length - endpointBudget, empty: endpointEmpty, optionalErrors: endpointOptionalErrors };
    console.log(`[${ts()}] ${endpoint}: ${endpointOk}/${perms.length} ok in ${dt}s${endpointDrift ? `, ${endpointDrift} wegen Patch-Abweichung verworfen` : ''}${endpointBudget ? `, ${endpointBudget} ohne Versuch (Zeitbudget, Vorlauf getragen)` : ''}`);
  }

  // Zwischenstand nach den Listen (Welle 1, 11.12.2026): die neuen Listen
  // sind dann sichtbar, auch wenn die Detail-Welle spaeter abbricht. Kopfwerte
  // der Basis bleiben, entfernt wird nur im Schluss-Manifest.
  if (process.env.PUBLISH_INTERMEDIATE !== '0') {
    const listBase = MERGE_MODE ? await loadOldManifest() : replaceBase;
    const blocker = intermediateBlocker({
      base: listBase,
      runPatches: patches,
      dataEnd: DATA_END,
      uploaded: totalUploaded,
      gauged: totalUploaded + totalSkipped + totalErrors - totalEmpty,
      deadEndpoints: deadEndpointNames(endpointStats),
      flags: { dryRun: DRY_RUN, endpointFilter: ENDPOINT_FILTER, listingOnly: LISTING_ONLY },
    });
    if (blocker) {
      console.log(`[${ts()}] Zwischenstand Listen: nicht geschrieben (${blocker})`);
    } else {
      const mid = intermediateManifest(listBase, manifestEntries, { stage: 'lists', at: ts(), runId: RUN_ID });
      // Zuordnung dieses Laufs (logic-flow-critic: mit der neuen steigt die
      // Trefferquote, mit der alten sinkt sie). Nicht lesbar → die der Basis.
      if (compMerges) mid.compMerges = compMerges;
      const body = JSON.stringify(mid);
      try {
        await MANIFEST_WRITER.write(body, 'lists');
        console.log(`[${ts()}] Zwischenstand Listen geschrieben (${Buffer.byteLength(body)} B, ${Object.keys(mid.entries).length} Eintraege, davon ${Object.keys(manifestEntries).length} aus diesem Lauf; Endtag ${mid.dataThrough ?? '—'} bleibt bis zum Schluss)`);
      } catch (err) {
        console.warn(`[${ts()}] Zwischenstand Listen: Schreiben gescheitert (${err?.message || err}) — der Lauf geht weiter`);
      }
    }
  }

  // Phase 2: Comp-Detail-Vorrat je Familie der Standardliste (SEO-Plan
  // Schritt 5b, E2; Regeln in scripts/lib/comps-detail-stock.mjs). Vorher die
  // 30 meistgespielten Zeilen: gemessen 15.10.2026 nur 24 Familien und 14 der
  // 40 Listen-Links mit Stand. DETAIL_PATCHES kennt nur 'current', deshalb
  // keine Wiederverwendung (tryReuse gilt nur 'previous').
  if (!LISTING_ONLY && (!ENDPOINT_FILTER || ENDPOINT_FILTER === 'comps-detail')) {
    const dT0 = Date.now();
    console.log(`[${ts()}] === comps-detail: Familien der Standardliste ===`);
    const { targets, source } = await detailTargets();
    compsDetailSource = source;
    if (targets.length === 0) {
      // Publisher-Falle: ein Voll-Lauf ohne Ziele haette alle Detail-Staende
      // verworfen. Der Vorlauf bleibt stehen; compsDetailSource='carried'
      // macht das im Vertrag (infra/contracts.json) sichtbar.
      const carriedAll = carryAllDetailEntries(baseEntries);
      for (const [k, e] of Object.entries(carriedAll)) {
        if (!manifestEntries[k]) { manifestEntries[k] = e; totalCarried++; }
      }
      console.log(`[${ts()}] ✗ comps-detail: keine Ziele — ${Object.keys(carriedAll).length} Eintraege des Vorlaufs weitergetragen`);
    } else {
      // Achse fuer Achse, 3 Tage/alle Raenge zuerst (publish-progress.mjs):
      // bricht das Zeitbudget die Welle ab, ist die meistgefragte Achse fertig.
      // minGames: NICHT compsMinGames(days). Der Detail-Key kodiert minGames
      // nicht, die Page fragt aber mit 30 — mit 490 publiziert lieferte der
      // Snapshot eine andere Family-Aggregation als der Live-Pfad.
      const detailPerms = orderedDetailPerms(targets, {
        patches: DETAIL_PATCHES,
        regions: DETAIL_REGIONS,
        days: DETAIL_DAYS,
        buckets: DETAIL_BUCKETS,
        minGames: DETAIL_MIN_GAMES,
        keep: (axis) => !PARTIAL_RUN || isPartialRunPerm(axis),
      });
      console.log(`[${ts()}] comps-detail: ${targets.length} Ziele (${source}) × ${detailPerms.length / targets.length} Achsen = ${detailPerms.length} Permutationen, neue Abfragen bis ${new Date(clock.detailStopAt).toISOString()}`);

      const results = await processWithConcurrency(
        detailPerms,
        (perm) => (clock.detailOpen()
          ? publishDetailPermutation(perm, patches)
          : { skipped: true, reason: BUDGET_REASON }),
        CONCURRENCY,
      );

      // Zweiter Versuch fuer lueckenhafte Staende, wenn der Rest durch ist
      // (die Datenbank ist dann weniger ausgelastet). Hoechstens
      // DETAIL_RETRY_BUDGET_MS lang, damit der Lauf nicht in den Abend
      // waechst (perf-critic 15.10.2026: Detail-Welle heute 42–77 min).
      // Bleibt einer lueckenhaft, entscheidet die Rangfolge in
      // assembleDetailEntries.
      const retryIdx = results.map((r, i) => (r?.entry?.partial ? i : -1)).filter(i => i >= 0);
      if (retryIdx.length > 0) {
        console.log(`[${ts()}] comps-detail: ${retryIdx.length} lueckenhafte Staende — zweiter Versuch`);
        const retryUntil = clock.until(DETAIL_RETRY_BUDGET_MS);
        const again = await processWithConcurrency(
          retryIdx.map(i => detailPerms[i]),
          (perm) => (Date.now() < retryUntil
            ? publishDetailPermutation(perm, patches, { retry: true })
            : { skipped: true, reason: 'retry budget' }),
          CONCURRENCY,
        );
        let fixed = 0;
        let outOfBudget = 0;
        again.forEach((r, j) => {
          if (r?.reason === 'retry budget') outOfBudget++;
          if ((r?.uploaded || r?.dryRun) && !r.entry.partial) { results[retryIdx[j]] = r; fixed++; }
        });
        console.log(`[${ts()}] comps-detail: zweiter Versuch ${fixed}/${retryIdx.length} vollstaendig${outOfBudget ? `, ${outOfBudget} ohne Versuch (Zeitbudget)` : ''}`);
      }

      let detailOk = 0;
      let detailPartial = 0;
      let detailBudget = 0;
      const outcomes = [];
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        const p = detailPerms[i];
        if (r?.reason === BUDGET_REASON) {
          // Nicht versucht: Vorlauf tragen wie bei einem Fehler, aber weder
          // Versuch noch Fehler (sonst kippte die 2-%-Regel jeden langen Tag).
          detailBudget++;
          totalBudget++;
          const carryPatch = resolvePermPatch(p, patches);
          if (carryPatch) outcomes.push({ error: true, carryKeys: carryKeysFor(p, carryPatch) });
          continue;
        }
        if (r?.error) {
          totalErrors++;
          console.log(`  ✗ comps-detail ${p.slug}/${p.patch}/${p.region}/${p.days}d/${p.bucket}: ${r.error}`);
          const carryPatch = resolvePermPatch(p, patches);
          if (carryPatch) outcomes.push({ error: true, carryKeys: carryKeysFor(p, carryPatch) });
          continue;
        }
        if (r?.skipped) {
          totalSkipped++;
          if (r.driftPatch) totalDrift++;
          if (r.reason === 'empty payload') {
            totalEmpty++;
            const emptyPatch = resolvePermPatch(p, patches);
            if (emptyPatch) outcomes.push({ skipped: true, keys: carryKeysFor(p, emptyPatch) });
          }
          continue;
        }
        if (r?.uploaded || r?.dryRun) {
          totalUploaded += r.uploaded ? 1 : 0;
          detailOk++;
          if (r.entry.partial) detailPartial++;
          totalBytes += r.bytes;
          outcomes.push({ uploaded: true, keys: r.keys, entry: r.entry });
        }
      }
      const { entries, carried } = assembleDetailEntries(outcomes, baseEntries);
      for (const [k, e] of Object.entries(entries)) manifestEntries[k] = e;
      totalCarried += carried;
      const dDt = ((Date.now() - dT0) / 1000).toFixed(1);
      endpointStats['comps-detail'] = { ok: detailOk, total: detailPerms.length - detailBudget };
      console.log(`[${ts()}] comps-detail: ${detailOk}/${detailPerms.length} ok (${detailPartial} lueckenhaft), ${Object.keys(entries).length} Manifest-Eintraege, ${carried} weitergetragen, in ${dDt}s`);
      if (detailBudget > 0) {
        console.log(`[${ts()}] comps-detail: ${detailBudget} Abfragen wegen Zeitbudget nicht versucht — Vorlauf getragen, Schluss-Manifest folgt`);
      }
    }
  }

  // Zweiter Versuch fehlgeschlagener Listen (06.12.2026, Regeln und Grund in
  // scripts/lib/publish-retry.mjs): nach der Detail-Welle, wenn die Datenbank
  // weniger ausgelastet ist, und VOR den Abbruch-Guards, damit eine gerettete
  // Liste dort als Erfolg zaehlt. Hoechstens LIST_RETRY_BUDGET_MS lang.
  if (listFailures.length > 0) {
    const rT0 = Date.now();
    const retryUntil = clock.until(LIST_RETRY_BUDGET_MS);
    console.log(`[${ts()}] === Listen: ${listFailures.length} fehlgeschlagen — zweiter Versuch ===`);
    const again = await processWithConcurrency(
      listFailures,
      (f) => (Date.now() < retryUntil
        ? publishPermutation(f.endpoint, f.apiPath, f.perm, patches, { retry: true })
        : { budget: true }),
      CONCURRENCY,
    );
    const tally = {
      errors: totalErrors, optionalErrors: totalOptionalErrors, carried: totalCarried,
      uploaded: totalUploaded, skipped: totalSkipped, empty: totalEmpty, bytes: totalBytes,
    };
    const counts = {};
    again.forEach((r, i) => {
      const f = listFailures[i];
      const o = listRetryOutcome(f, r, { dryRun: DRY_RUN });
      applyListRetry({ tally, endpointStats, entries: manifestEntries }, f, o);
      counts[o.status] = (counts[o.status] ?? 0) + 1;
      const p = f.perm;
      const why = r?.error ?? r?.reason;
      console.log(`  ↻ ${f.endpoint}${f.optional ? ' (optional)' : ''} ${p.patch}/${p.region}/${p.days}d/${p.bucket}: ${o.status}${why ? ` (${why})` : ''}`);
    });
    ({
      errors: totalErrors, optionalErrors: totalOptionalErrors, carried: totalCarried,
      uploaded: totalUploaded, skipped: totalSkipped, empty: totalEmpty, bytes: totalBytes,
    } = tally);
    const rDt = ((Date.now() - rT0) / 1000).toFixed(1);
    console.log(`[${ts()}] Listen: zweiter Versuch ${counts.fixed ?? 0}/${listFailures.length} da, ${counts.empty ?? 0} leer, `
      + `${counts.skipped ?? 0} verworfen, ${counts.failed ?? 0} weiter Fehler`
      + `${counts.budget ? `, ${counts.budget} ohne Versuch (Zeitbudget)` : ''} in ${rDt}s`);
  }

  // --- Abbruch-Guards VOR dem Manifest-Write --------------------------------
  // Das Manifest ist die einzige Lookup-Wahrheit fuer den Read-Pfad. Ein
  // REPLACE-Lauf, der wenig oder nichts hochgeladen hat, wuerde den letzten
  // funktionierenden Stand clobbern und die Site auf Empty-States setzen —
  // besonders gefaehrlich in der Set-Bump-Woche, wenn die neuen Aggregate noch
  // duenn sind. Lieber gar nicht schreiben als leer schreiben.
  const attempted = totalUploaded + totalSkipped + totalErrors;
  // Nenner fuer beide Quoten: nur Permutationen, die ueberhaupt Daten liefern
  // konnten (ohne die gemessenen Leer-Payloads).
  const gauged = attempted - totalEmpty;
  const deadEndpoints = deadEndpointNames(endpointStats);

  // Teil-Lauf behaelt die Basis wie MERGE — die Abbruch-Guards des Voll-Laufs
  // gelten nicht.
  const keepBase = MERGE_MODE || PARTIAL_RUN;
  if (!DRY_RUN && !keepBase) {
    if (Object.keys(manifestEntries).length === 0) {
      console.error(`[${ts()}] ABORT: REPLACE-Lauf hat 0 Entries erzeugt — Manifest NICHT geschrieben.`);
      console.error(`[${ts()}]        Der bestehende Manifest-Stand bleibt unveraendert erhalten.`);
      process.exit(5);
    }
    // Bei einem Voll-Lauf ist ein Einbruch unter 50% der versuchten
    // Permutationen kein "Teil-Erfolg" mehr, sondern ein Systemproblem.
    if (gauged > 0 && totalUploaded / gauged < 0.5) {
      console.error(`[${ts()}] ABORT: nur ${totalUploaded}/${gauged} datenfuehrende Permutationen erfolgreich (<50%, ${totalEmpty} gemessen leer, ${totalDrift} wegen Patch-Abweichung verworfen) — Manifest NICHT geschrieben.`);
      console.error(`[${ts()}]        Tote Endpoints: ${deadEndpoints.join(', ') || '(keine, breiter Ausfall)'}`);
      process.exit(5);
    }
  }

  // Manifest schreiben — single source of truth für den Lookup-Pfad.
  // MERGE_MODE: published keys overlay the preserved base (new wins key-genau).
  // REPLACE: only this run's keys -> prunes stale keys.
  const finalEntries = keepBase ? { ...baseEntries, ...manifestEntries } : manifestEntries;
  // Zuordnung im Lauf geaendert (z. B. build-comp-merges von Hand)? Melden,
  // der Stand vom Laufbeginn bleibt — mit ihm wurde das meiste gerechnet.
  if (compMerges && !DRY_RUN) {
    const again = await loadCompMerges(compMerges.set);
    if (again && again.hash !== compMerges.hash) {
      console.warn(`[${ts()}] Comp-Zusammenlegungen haben sich im Lauf geaendert (${compMerges.hash} → ${again.hash}) — Manifest traegt den Stand vom Laufbeginn`);
    }
  }
  const builtAt = ts();
  const manifest = {
    version: 'v1',
    builtAt,
    // Stufe + Schreibzeit (Welle 1): Zwischenstaende tragen 'lists' und die
    // Bauzeit der Basis, nur der Schluss stellt Bauzeit und Endtag um.
    stage: 'final',
    writtenAt: builtAt,
    runId: RUN_ID,
    ...(totalBudget > 0 ? { budgetSkipped: totalBudget } : {}),
    // Fehlt = Zuordnung nicht lesbar → die Seite liest sie aus der DB.
    ...(compMerges ? { compMerges } : {}),
    patches,
    // Fingerabdruecke fuer die Wiederverwendung im naechsten Lauf. Ein
    // Teil-Lauf hat die Patches auf die Basis gepinnt und uebernimmt deren
    // Abdruecke, damit sie zu den uebernommenen Eintraegen passen.
    // Teil-Lauf: die Vorpatch-Eintraege bleiben die der Basis, also auch deren
    // Abdruecke (sonst gaelte ein veralteter Eintrag im naechsten Lauf als frisch).
    fingerprints: MERGE_MODE
      ? ((await loadOldManifest())?.fingerprints ?? {})
      : (PARTIAL_RUN ? (replaceBase?.fingerprints ?? {}) : _patchFingerprints),
    // Woher die Detail-Ziele kamen: families (Regel der Liste), fallback (alte
    // Auswahl, Familien-Route ausgefallen), carried (keine Ziele, Vorlauf
    // weitergetragen). Der Vertrag erwartet families. Lief die Welle nicht,
    // gilt im Teil-Lauf der Wert der Basis (deren Eintraege bleiben stehen).
    compsDetailSource: compsDetailSource
      ?? (MERGE_MODE ? ((await loadOldManifest())?.compsDetailSource ?? null) : null),
    // Endtag fuer die Besucher (resolveDataEnd liest ihn, solange das Manifest
    // hoechstens 50 h alt ist). Nur der Voll-Lauf setzt ihn; ein Teil-Lauf
    // behaelt den der Basis, deren Staende er ja weitertraegt.
    dataThrough: MERGE_MODE ? ((await loadOldManifest())?.dataThrough ?? null) : DATA_END,
    // Teiltag (TFT_PARTIAL_DAY): fullThrough = E, partialThrough = D,
    // partialAt = Stand des juengsten Stuecks. Ohne Teiltag fehlen die Felder.
    ...manifestPartialFields({
      mergeMode: MERGE_MODE,
      base: MERGE_MODE ? await loadOldManifest() : null,
      dataEnd: DATA_END,
      partial: PARTIAL,
    }),
    entries: finalEntries,
  };
  const manifestBody = JSON.stringify(manifest);
  const entryCountMsg = keepBase
    ? `${Object.keys(finalEntries).length} entries (merged: ${Object.keys(baseEntries).length} base + ${Object.keys(manifestEntries).length} new)`
    : `${Object.keys(finalEntries).length} entries (full replace, davon ${totalCarried} carry-over aus dem Vorlauf)`;
  if (!DRY_RUN) {
    const manifestBlob = await MANIFEST_WRITER.write(manifestBody, 'final');
    console.log(`[${ts()}] Manifest: ${manifestBlob.url} (${Buffer.byteLength(manifestBody)} B, ${entryCountMsg})`);
    console.log(`[${ts()}] >>> Set SNAPSHOT_MANIFEST_URL=${manifestBlob.url} in Vercel + .env.local <<<`);
    // Edge-Cache erst NACH dem Manifest leeren (Plan Teil 3): sonst rechnete
    // die erste neue Anfrage noch gegen das alte Manifest und bliebe stehen.
    // Nur mit Teiltag — ohne ihn wie bisher (6 h Edge-Frische).
    if (process.env.TFT_PARTIAL_DAY === '1') {
      await revalidateEdge([], ['tft-api'], { label: 'publisher' });
    }
  } else {
    console.log(`[${ts()}] DRY-RUN: manifest would contain ${entryCountMsg} (${Buffer.byteLength(manifestBody)} B)`);
  }

  console.log(`[${ts()}] DONE: uploaded=${totalUploaded}, reused=${totalReused}, skipped=${totalSkipped}, errors=${totalErrors}, optionalErrors=${totalOptionalErrors}, zeitbudget=${totalBudget}, totalBytes=${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
  const fst = fetchStats(_fetchMs);
  if (fst) {
    console.log(`[${ts()}] Abrufzeiten eigene Routen: n=${fst.n}, Median ${fst.p50} ms, p90 ${fst.p90} ms, `
      + `ueber ${PACE.slowMs} ms: ${fst.slow} (Bremse ${PACE.pauseMs} ms, lang bis ${PACE.slowPauseMaxMs} ms, conc=${CONCURRENCY})`);
  }

  // --- Exit-Semantik --------------------------------------------------------
  // Vorher: JEDER Fehler -> exit 1. Folge: der Service stand dauerhaft auf
  // "failed", weil reproduzierbar dieselben 5 von 1089 Permutationen (comps
  // mit 7d-Fenster, Heavy-jsonb) timeouten. Ein Dauer-Rot maskiert echte
  // Ausfaelle — niemand schaut mehr hin. Jetzt drei Bedingungen statt einer:
  //   1. Fehlerquotient unter Toleranz UND
  //   2. kein Endpoint komplett tot UND
  //   3. Manifest geschrieben (oben per Guard sichergestellt).
  const ERROR_TOLERANCE = 0.02;   // 2% — bei 1089 Permutationen sind das ~21
  const errorRatio = gauged > 0 ? totalErrors / gauged : 0;

  if (deadEndpoints.length > 0) {
    console.error(`[${ts()}] FAIL: Endpoint(s) ohne einen einzigen Erfolg: ${deadEndpoints.join(', ')}`);
    process.exit(1);
  }
  if (errorRatio > ERROR_TOLERANCE) {
    console.error(`[${ts()}] FAIL: Fehlerquote ${(errorRatio * 100).toFixed(1)}% ueber Toleranz ${(ERROR_TOLERANCE * 100)}% (${totalErrors}/${gauged}).`);
    process.exit(1);
  }
  if (totalErrors > 0) {
    console.log(`[${ts()}] OK mit ${totalErrors} tolerierten Fehlern (${(errorRatio * 100).toFixed(2)}% < ${(ERROR_TOLERANCE * 100)}%).`);
    console.log(`[${ts()}] Hinweis: wiederkehrende Fehler gehoeren untersucht, nicht dauerhaft toleriert.`);
  }
}

// Exported for unit tests (the lock runs only in non-dry-run prod paths).
export { acquireLock, releaseLock, pidAlive, LOCK_PATH };

// Only crawl/publish when executed directly — importing for tests must not run.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch(err => {
    console.error(`[${ts()}] FATAL:`, err);
    process.exit(1);
  });
}

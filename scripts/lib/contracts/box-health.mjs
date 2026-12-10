// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten tls-cert, backup-file, disk-free und failed-units.
// Importiert nie contracts.mjs (kein Ring).

import { execFileSync } from 'node:child_process';
import { readdirSync, statfsSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { pinnedTlsOptions } from '../../../app/lib/box-tls.mjs';
import { isOnBox } from './core.mjs';

/**
 * Ausgeliefertes TLS-Zertifikat (Art tls-cert): Restlaufzeit gegen
 * minHoursLeft. Reine Bewertung, getrennt vom Netzabruf testbar.
 */
export function evaluateTlsCert({ validTo, now = Date.now(), minHoursLeft }) {
  const ends = Date.parse(validTo);
  if (!Number.isFinite(ends)) return { status: 'error', detail: `Ablaufdatum unlesbar (${validTo})` };
  const hoursLeft = Math.round((ends - now) / 3_600_000);
  const until = new Date(ends).toISOString().slice(0, 16).replace('T', ' ');
  if (hoursLeft < minHoursLeft) {
    return { status: 'broken', detail: `nur noch ${hoursLeft} h gueltig (bis ${until} UTC, Schwelle ${minHoursLeft} h)`, hoursLeft };
  }
  return { status: 'ok', detail: `gueltig bis ${until} UTC, noch ${hoursLeft} h`, hoursLeft };
}

// Gemessen am Server, nicht an der Zertifikatsdatei: so faellt auch auf, wenn
// erneuert, aber nicht ausgeliefert wird. Mit voller Pruefung (Kette, Name/IP)
// — ein abgelaufenes oder falsches Zertifikat endet als broken mit dem
// TLS-Fehlercode. An eine IP geht kein Servername (Node verbietet IP als SNI).
// `pinned: true` = eigenes Zertifikat der Box: vertraut wird nur BOX_TLS_CERTS,
// gleiche Pruefung wie bei den Aufrufern (pinnedTlsOptions in
// app/lib/box-tls.mjs). Rot dann auch, wenn die Box ein anderes Zertifikat
// ausliefert als das, dem die Aufrufer vertrauen.
// Ziel per `urlEnv` (Box: HETZNER_REFRESH_URL) — die Adresse steht dann weder
// im Register noch im Ergebnistext, denn der Text landet bei Rot im
// oeffentlichen GitHub-Issue (scripts/lib/contracts-alert.mjs).
export function tlsCertTarget(c, env = process.env) {
  if (c.urlEnv) {
    const raw = env[c.urlEnv];
    if (!raw) return { error: `${c.urlEnv} fehlt` };
    let u;
    try { u = new URL(raw); } catch { return { error: `${c.urlEnv} ist keine gueltige Adresse` }; }
    if (!u.hostname) return { error: `${c.urlEnv} ohne Host` };
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : NaN);
    if (!Number.isFinite(port)) return { error: `${c.urlEnv} ist kein https-Zugang` };
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port, label: `Box-Zugang :${port}` };
  }
  if (!c.host) return { error: 'weder host noch urlEnv' };
  const port = c.port || 443;
  return { host: c.host, port, label: `${c.host}:${port}` };
}

export function checkTlsCert(c, r) {
  const t = tlsCertTarget(c);
  if (t.error) return Promise.resolve(r('error', t.error));
  const { host, port, label } = t;
  const scrub = (s) => String(s).split(host).join('***');
  return new Promise((resolveCheck) => {
    const sock = tlsConnect({
      host, port,
      ...(isIP(host) ? {} : { servername: host }),
      ...(c.pinned ? pinnedTlsOptions() : {}),
    });
    const done = (res) => { sock.destroy(); resolveCheck(res); };
    sock.setTimeout(15_000, () => done(r('broken', `${label} antwortet nicht (15 s)`)));
    sock.once('error', (err) => done(r('broken', `${label}: ${scrub(err.code || err.message)}`)));
    sock.once('secureConnect', () => {
      const res = evaluateTlsCert({ validTo: sock.getPeerCertificate()?.valid_to, minHoursLeft: c.minHoursLeft });
      done(r(res.status, `${label} ${res.detail}`));
    });
  });
}

/**
 * Sicherung als Datei auf der Box (Art backup-file): Alter und Groesse der
 * neuesten Datei. Reine Bewertung, getrennt vom Lesen der Ablage testbar.
 *
 * Der Text steht bei Rot und Gelb im oeffentlichen Issue (redactReport in
 * contracts-alert.mjs): kein Pfad, kein Dateiname. Immer h und GB, weil reasonKey
 * nur Ziffern ausblendet: eine wechselnde Einheit waere ein neuer Grund, also
 * eine Extra-Mail. Aus demselben Grund aendert sich der Wortlaut genau einmal,
 * bei repeatAlarmHours — das ist die zweite Mail, damit ein Dauerausfall nicht
 * bei einer einzigen Mail bleibt.
 *
 * Verglichen wird mit der GROESSTEN vorhandenen Datei, nicht mit der von
 * gestern: sonst waere ein Abfall am Folgetag wieder gruen (3 GB gegen 3 GB)
 * und ein Schwund von 25 % je Tag bliebe ganz unbemerkt.
 */
export function evaluateBackupFile({ files, now = Date.now(), maxAgeHours, repeatAlarmHours, minBytes, minShareOfLargest, maxFiles }) {
  if (!files.length) return { status: 'broken', detail: 'Keine Sicherung vorhanden' };
  const gb = (n) => `${(n / 1e9).toFixed(2)} GB`;
  const newest = files.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
  const ageHours = (now - newest.mtimeMs) / 3_600_000;
  const age = `Neueste Sicherung ${Math.round(ageHours)} h alt`;
  if (ageHours >= repeatAlarmHours) return { status: 'broken', detail: `${age} (max ${maxAgeHours} h), der Ausfall dauert an` };
  if (ageHours > maxAgeHours) return { status: 'broken', detail: `${age} (max ${maxAgeHours} h)` };
  if (newest.bytes < minBytes) return { status: 'broken', detail: `Neueste Sicherung nur ${gb(newest.bytes)} (min ${gb(minBytes)})` };
  const largest = Math.max(...files.map((f) => f.bytes));
  if (newest.bytes < largest * minShareOfLargest) {
    return {
      status: 'warn',
      detail: `Neueste Sicherung ${gb(newest.bytes)}, die groesste vorhandene hat ${gb(largest)} (min ${Math.round(minShareOfLargest * 100)} % davon)`,
    };
  }
  // Mehr Dateien als die Aufraeumregel stehen laesst = Aufraeumen gescheitert
  // (es bleibt im Skript bewusst still) oder die Sperre gegen kaputte Dumps
  // greift. Faellt so auf, bevor die Platte knapp wird.
  if (maxFiles > 0 && files.length > maxFiles) {
    return { status: 'warn', detail: `${files.length} Sicherungen liegen in der Ablage (erwartet hoechstens ${maxFiles})` };
  }
  return { status: 'ok', detail: `${age}, ${gb(newest.bytes)}, ${files.length} Dateien` };
}

// Lesefehler werden bewusst nicht gefangen: runCheck macht daraus `error`, und
// redactReport ersetzt den Text. Node-Fehlertexte enthalten den Pfad und duerfen
// nicht ins oeffentliche Issue. Volume nicht eingehaengt = Ordner fehlt = rot.
export function checkBackupFile(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const pattern = new RegExp(c.namePattern);
  const files = readdirSync(c.dir, { withFileTypes: true })
    .filter((e) => e.isFile() && pattern.test(e.name))
    .map((e) => statSync(join(c.dir, e.name)))
    .map((s) => ({ bytes: s.size, mtimeMs: s.mtimeMs }));
  const res = evaluateBackupFile({
    files,
    maxAgeHours: c.maxAgeHours,
    repeatAlarmHours: c.repeatAlarmHours,
    minBytes: c.minBytes,
    minShareOfLargest: c.minShareOfLargest,
    maxFiles: c.maxFiles,
  });
  return r(res.status, res.detail);
}

/**
 * Freier Platz einer Platte auf der Box (Art disk-free). Reine Bewertung,
 * getrennt vom Lesen testbar.
 *
 * Gemessen wird, was Nicht-root-Prozesse (Postgres) nutzen koennen: bavail,
 * ohne die fuer root reservierten Bloecke. Der Text steht im oeffentlichen
 * Issue: Name aus `label`, nie der Pfad; immer GB = 10^9 mit einer
 * Nachkommastelle, weil reasonKey nur Ziffern ausblendet — eine wechselnde
 * Einheit waere ein neuer Grund, also eine Extra-Mail. Innerhalb einer Stufe
 * bleibt der Wortlaut deshalb gleich.
 */
export function evaluateDiskFree({ label, freeBytes, totalBytes, warnFreeBytes, minFreeBytes, mounted = true }) {
  if (!(minFreeBytes > 0 && warnFreeBytes > minFreeBytes)) return { status: 'error', detail: 'Vertrag ohne gueltige Grenzen' };
  if (!mounted) return { status: 'broken', detail: `${label} nicht eingehaengt` };
  const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
  if (freeBytes < minFreeBytes) {
    return { status: 'broken', detail: `${label}: nur noch ${gb(freeBytes)} frei (rot unter ${gb(minFreeBytes)})` };
  }
  if (freeBytes < warnFreeBytes) {
    return { status: 'warn', detail: `${label}: nur noch ${gb(freeBytes)} frei (gelb unter ${gb(warnFreeBytes)}, rot unter ${gb(minFreeBytes)})` };
  }
  return { status: 'ok', detail: `${label}: ${gb(freeBytes)} frei von ${gb(totalBytes)}` };
}

// Fehlt ein mit `nofail` eingehaengtes Volume, liefert statfs auf dem leeren
// Einhaengeordner still die Werte der Systemplatte. `mountpoint: true`
// vergleicht deshalb die Geraetenummer mit dem Elternordner. Lesefehler gehen
// als `error` raus, redactReport ersetzt den Text (Pfad bleibt auf der Box).
export function checkDiskFree(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const s = statfsSync(c.path);
  const mounted = c.mountpoint ? statSync(c.path).dev !== statSync(dirname(c.path)).dev : true;
  const res = evaluateDiskFree({
    label: c.label,
    freeBytes: Number(s.bavail) * Number(s.bsize),
    totalBytes: Number(s.blocks) * Number(s.bsize),
    warnFreeBytes: c.warnFreeBytes,
    minFreeBytes: c.minFreeBytes,
    mounted,
  });
  return r(res.status, res.detail);
}

/**
 * Fehlgeschlagene Dienste auf der Box (Art failed-units). Anlass 07.–09.12.2026:
 * Haenger und Notbremsen (TimeoutStartSec) beenden einen Lauf als 'failed',
 * und das sah niemand. Reine Bewertung, getrennt vom Lesen testbar.
 *
 * Rot erst, wenn ein Dienst seit `minFailedMinutes` (Standard 120) im Zustand
 * failed steht: Dienste mit Timer im 10–30-min-Takt scheitern oft kurz (LoL-
 * Dev-Key, gemessen 380 Fehlschlaege in 14 Tagen bei mirror-lol-leaderboard)
 * und setzen den Zeitpunkt bei jedem neuen Lauf zurueck — fuer sie gibt es
 * eigene Frische-Vertraege. Liegen bleiben die taeglichen Laeufe (Nachtlauf,
 * Publisher, Marktwert); genau die meldet dieser Vertrag.
 * `ignore`: metastats-contracts.service selbst (scheitert absichtlich bei jedem
 * Rot, sonst haelt sich der Vertrag selbst rot).
 * units: [{ id, result, failedAt (ms, NaN = unbekannt → zaehlt als alt) }].
 * Der Text steht im oeffentlichen Issue: nur Dienstname und Ergebnis.
 *
 * Zweite Regel seit 10.12.2026 (Serie): ein Dienst, der wieder startet, steht
 * nie lange auf failed. Die Marktwert-Rekorde scheiterten vom 08.12. an jeden
 * Lauf (4x taeglich), der naechste Start setzte den Zustand zurueck, gemeldet
 * wurde nichts. Rot deshalb auch, wenn die letzten `minSeries` (2) Laeufe
 * gescheitert sind UND der letzte Erfolg mindestens `minSinceSuccessHours` (6)
 * zurueckliegt. series: [{ id, failsInRow, lastSuccessAt, lastEventAt, result }]
 * aus unitSeries(); Dienste ohne Lauf in `inactiveDays` (8) zaehlen nicht.
 * `ignore` gilt fuer beide Regeln.
 */
export function evaluateFailedUnits({
  units, now, minFailedMinutes = 120, ignore = [], series = [],
  minSeries = 2, minSinceSuccessHours = 6, inactiveDays = 8,
}) {
  if (!Array.isArray(units)) return { status: 'error', detail: 'keine Dienstliste gelesen' };
  const skip = new Set(ignore);
  const short = (id) => id.replace(/^metastats-/, '').replace(/\.service$/, '');
  const relevant = units.filter((u) => u && u.id && !skip.has(u.id));
  const limit = minFailedMinutes * 60_000;
  const isOld = (u) => !Number.isFinite(u.failedAt) || now - u.failedAt >= limit;
  const name = (u) => `${short(u.id)} (${u.result || 'unbekannt'})`;
  const oldUnits = relevant.filter(isOld);
  const old = oldUnits.map(name).sort();
  const fresh = relevant.filter((u) => !isOld(u)).map(name).sort();
  const hours = `${minFailedMinutes / 60} h`.replace('.', ',');
  const reported = new Set(oldUnits.map((u) => u.id));
  const inRow = (Array.isArray(series) ? series : [])
    .filter((s) => s && s.id && !skip.has(s.id) && !reported.has(s.id))
    .filter((s) => Number.isFinite(s.lastEventAt) && now - s.lastEventAt < inactiveDays * 86_400_000)
    .filter((s) => s.failsInRow >= minSeries)
    .filter((s) => !Number.isFinite(s.lastSuccessAt) || now - s.lastSuccessAt >= minSinceSuccessHours * 3_600_000)
    .map((s) => `${short(s.id)} (${s.failsInRow}x, ${s.result || 'unbekannt'})`)
    .sort();
  const broken = [];
  if (old.length) broken.push(`seit ueber ${hours} fehlgeschlagen: ${old.join(', ')}`);
  if (inRow.length) broken.push(`mehrmals in Folge fehlgeschlagen: ${inRow.join(', ')}`);
  if (broken.length) return { status: 'broken', detail: broken.join('; ') };
  if (fresh.length) {
    return { status: 'ok', detail: `kein Dienst laenger als ${hours} fehlgeschlagen (gerade: ${fresh.join(', ')})` };
  }
  return { status: 'ok', detail: 'kein Dienst fehlgeschlagen' };
}

// Meldungen von systemd (PID 1) zu einer Unit, sd-messages.h; auf der Box
// geprueft 10.12.2026 (systemd 255): jede hat INVOCATION_ID, der Fehlschlag
// UNIT_RESULT, der Stopp JOB_TYPE.
export const JOURNAL_UNIT_FAILED = 'd9b373ed55a64feb8242e02dbe79a49c'; // "Failed with result '…'"
export const JOURNAL_UNIT_SUCCESS = '7ad2d189f7e94e70a38c781354912448'; // "Deactivated successfully"
export const JOURNAL_UNIT_STOPPED = '9d1aaa27d60140bd96365438aad20286'; // "Stopped …"

/**
 * Journal-Eintraege einer Unit (neueste zuerst, `journalctl -r -o json`) →
 * Serie. Ein Lauf = eine INVOCATION_ID. Ein Lauf mit Stopp-/Neustart-Auftrag
 * (systemctl stop/restart, Deploy) zaehlt weder als Fehlschlag noch als Erfolg.
 */
export function unitSeries(entries) {
  const runs = [];
  const byInv = new Map();
  for (const e of entries || []) {
    if (!e || typeof e !== 'object') continue;
    const at = Number(e.__REALTIME_TIMESTAMP) / 1000;
    const key = e.INVOCATION_ID || `ohne-${at}`;
    let run = byInv.get(key);
    if (!run) {
      run = { at, fail: false, ok: false, stopped: false, result: null };
      byInv.set(key, run);
      runs.push(run);
    }
    if (e.MESSAGE_ID === JOURNAL_UNIT_FAILED) { run.fail = true; run.result = run.result || e.UNIT_RESULT || null; }
    else if (e.MESSAGE_ID === JOURNAL_UNIT_SUCCESS) run.ok = true;
    else if (e.MESSAGE_ID === JOURNAL_UNIT_STOPPED && (e.JOB_TYPE === 'stop' || e.JOB_TYPE === 'restart')) run.stopped = true;
  }
  let failsInRow = 0;
  let lastSuccessAt = NaN;
  let result = null;
  for (const run of runs) {
    if (run.stopped) continue;
    if (run.fail) { failsInRow++; result = result || run.result; continue; }
    if (run.ok) { lastSuccessAt = run.at; break; }
  }
  return { failsInRow, lastSuccessAt, lastEventAt: runs.length ? runs[0].at : NaN, result };
}

export function checkFailedUnits(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const pattern = c.pattern || 'metastats-*';
  const sc = (...a) => execFileSync('systemctl', a, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const ids = sc('list-units', '--failed', '--plain', '--no-legend', '--no-pager', pattern)
    .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((id) => id && id.endsWith('.service'));
  const units = ids.map((id) => {
    const props = {};
    for (const line of sc('show', id, '--timestamp=unix', '-p', 'Result', '-p', 'StateChangeTimestamp').split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1);
    }
    const sec = Number(String(props.StateChangeTimestamp || '').replace(/^@/, ''));
    return { id, result: props.Result, failedAt: sec > 0 ? sec * 1000 : NaN };
  });
  // Serien nur fuer Type=oneshot: simple-Dienste mit Restart= (refresh-api,
  // explorer-api) starten nach einem Absturz selbst neu, ihr „Fehlschlag“ ist
  // ein Neustart und keine liegengebliebene Arbeit. Je Unit 40 Eintraege
  // (gemessen 10.12.: alle 41 Units zusammen 1,6 s); ein 30-Tage-Abruf aller
  // Meldungen waere ~15 MB und sprengte den Ausgabepuffer.
  const ignore = new Set(c.ignore || []);
  let series;
  try {
    const files = sc('list-unit-files', '--type=service', '--no-legend', '--plain', '--no-pager', pattern)
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((id) => id && id.endsWith('.service') && !id.includes('@') && !ignore.has(id));
    const oneshot = [];
    let cur = {};
    const flush = () => { if (cur.Id && cur.Type === 'oneshot') oneshot.push(cur.Id); cur = {}; };
    for (const line of (files.length ? sc('show', ...files, '-p', 'Id', '-p', 'Type') : '').split('\n')) {
      if (!line.trim()) { flush(); continue; }
      const eq = line.indexOf('=');
      if (eq > 0) cur[line.slice(0, eq)] = line.slice(eq + 1);
    }
    flush();
    series = oneshot.map((id) => {
      const out = execFileSync('journalctl', [
        `UNIT=${id}`, '_PID=1', `MESSAGE_ID=${JOURNAL_UNIT_FAILED}`, `MESSAGE_ID=${JOURNAL_UNIT_SUCCESS}`, `MESSAGE_ID=${JOURNAL_UNIT_STOPPED}`,
        '-r', '-n', '40', '-o', 'json', '--output-fields=MESSAGE_ID,JOB_TYPE,INVOCATION_ID,UNIT_RESULT', '--no-pager', '-q',
      ], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 });
      const entries = out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
      return { id, ...unitSeries(entries) };
    });
  } catch {
    series = null;
  }
  const v = evaluateFailedUnits({
    units, now: Date.now(), minFailedMinutes: c.minFailedMinutes, ignore: c.ignore, series: series || [],
  });
  // Ohne Journal ist die Serien-Regel blind: rot bleibt rot, sonst error.
  if (series === null && v.status === 'ok') return r('error', 'Journal nicht lesbar (Serien-Regel ungeprueft)');
  return r(v.status, v.detail);
}

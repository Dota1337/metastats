/**
 * Ablauf der Vorab-Rechnung (scripts/precompute-comp-windows.mjs) ohne SQL:
 * Reihenfolge, Ueberspringen, Bremsen und die Wiederherstellung nach einer
 * verlorenen Verbindung. Das Skript liefert nur die Verbindung und je Job die
 * Abfragen; alles hier ist mit nachgebauten Verbindungen testbar.
 *
 * Anlass (10.12.2026, Plan in .claude/plan-current.md): die Besucher-Datenbank
 * stuerzte waehrend einer schweren Liste ab, die Verbindung blieb stumm, nach
 * 210 s hielt der Lauf an — 217 von 224 Listen fehlten, auch alle Items, die
 * zusammen ~70 s kosten. Jetzt:
 *  - Reihenfolge: Items zuerst, dann leichte Comps, schwere Comps zuletzt.
 *  - Faellt ein Fenster durch eine Zeitgrenze aus, werden die Fenster, die es
 *    enthalten, uebersprungen (sie waeren noch teurer).
 *  - Verlorene Verbindung: einmal je Lauf neu verbinden, die alte Abfrage auf
 *    dem Server gezielt abbrechen (sie rechnet sonst weiter), weiter. Hat die
 *    Datenbank neu gestartet, haelt der Lauf an — keine Last auf eine DB im
 *    Wiederanlauf. Das Skript legt dann einen Marker an; 24 h lang laesst es
 *    die schweren Comp-Fenster aus (skipHeavy), weil 3 von 5 Abstuerzen
 *    05.–10.12. mitten in eine schwere Liste der Vorab-Rechnung fielen.
 * Notschalter PRECOMPUTE_RECONNECT=0: anhalten wie vor dem 10.12.
 */

import { HEAVY_COMP_BUCKETS, HEAVY_COMP_MIN_DAYS } from '../../app/lib/snapshot-matrix.generated.mjs';

/** Rang-Gruppen, die in den langen Fenstern teuer sind (Journal 10.12.: all 4d 109 s, 5d 151 s). */
// Regel seit 12.12.2026 aus app/lib/snapshot-matrix.ts (eine Quelle mit dem
// Vortags-Netz der Route).
export const HEAVY_BUCKETS = new Set(HEAVY_COMP_BUCKETS);
export const HEAVY_MIN_DAYS = HEAVY_COMP_MIN_DAYS;
export const MAX_RECONNECTS = 1;
export const MAX_TIMEOUTS_IN_ROW = 3;
/** Pause vor dem Neuverbinden: die Datenbank bekommt Luft, ein Neustart ist dann erkennbar. */
export const RECOVER_PAUSE_MS = 30_000;
/** Frist je Pruef-Abfrage der Wiederherstellung (Suche, Abbruch, Startzeit). */
export const RECOVER_QUERY_MS = 15_000;
/** So lange wird nach Abbruch bzw. Beenden der alten Abfrage nachgesehen. */
export const RECOVER_WAIT_MS = 30_000;
const POLL_MS = 2_000;

/** Schwer: Comps, breite Raenge, ab 4 Tagen (Region egal — die Gruppen kommen dann vor „alle"). */
export function isHeavyJob(w) {
  return w.kind === 'comps' && HEAVY_BUCKETS.has(w.job.bucketLabel) && w.job.days >= HEAVY_MIN_DAYS;
}

/**
 * Rechen-Reihenfolge: Items (wie geplant), leichte Comps (wie geplant),
 * schwere Comps nach Tagen aufsteigend, je Tagesstufe die Gruppen vor
 * „alle". Jede Tabelle bleibt am Stueck (Items, dann Comps).
 */
export function orderWork(work) {
  const items = work.filter(w => w.kind !== 'comps');
  const comps = work.filter(w => w.kind === 'comps');
  const light = comps.filter(w => !isHeavyJob(w));
  const heavy = comps
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => isHeavyJob(w))
    .sort((a, b) => (a.w.job.days - b.w.job.days)
      || ((a.w.region === 'all') - (b.w.region === 'all'))
      || (a.i - b.i))
    .map(({ w }) => w);
  return [...items, ...light, ...heavy];
}

/**
 * Enthaelt Job w das Fenster des ausgefallenen Jobs f? Dann ist w mindestens
 * so teuer und wird uebersprungen: gleiche Sorte und Regionen, alle Raenge von
 * f dabei, Fenster beginnt nicht spaeter und endet nicht frueher.
 */
export function containsFailed(f, w) {
  if (w.kind !== f.kind || w.regionsKey !== f.regionsKey) return false;
  const tiers = new Set(w.job.tiers);
  if (!f.job.tiers.every(t => tiers.has(t))) return false;
  return w.job.dataStart <= f.job.dataStart && w.job.windowEnd >= f.job.windowEnd;
}

/** Kennung am Anfang jeder Anweisung eines Jobs (Suche in pg_stat_activity). */
export function jobTag(runId, idx) {
  return `/* precompute:${runId}:${idx}:`;
}
export function tagged(tag, part, sql) {
  return `${tag}${part} */ ${sql}`;
}

/** Verbindung weg (stumme DB, Abbruch, Neustart) — nicht am Zeitlimit der Anweisung. */
export function isConnectionLost(err) {
  // 57P01–57P03: Server beendet bzw. faehrt hoch; Klasse 08: Verbindungsfehler.
  const code = String(err?.code ?? '');
  if (/^57P0[1-3]$/.test(code) || /^08/.test(code)) return true;
  return /Query read timeout|Connection terminated|Client was closed|not queryable|ECONNRESET|terminating connection|server closed the connection/i
    .test(String(err?.message ?? ''));
}

/**
 * Meldet der Server beim Verbinden, dass er gerade neu startet oder sich erholt?
 * Dann ist er abgestuerzt, auch wenn die Startzeit noch nicht lesbar ist
 * (11.12.2026 10:00 UTC: „neu verbinden gescheitert: the database system is not
 * accepting connections" — ohne diese Erkennung blieb der Absturz unvermerkt).
 */
export function looksLikeRestart(message) {
  return /not accepting connections|system is starting up|in recovery mode|system is shutting down|terminating connection due to administrator command/i
    .test(String(message ?? ''));
}

export function isStatementTimeout(err) {
  return err?.code === '57014' || /statement timeout|canceling statement/i.test(String(err?.message ?? ''));
}

const ACTIVE_SQL = `select pid, state, extract(epoch from now() - query_start)::int as running_s,
       wait_event_type, wait_event
  from pg_stat_activity
 where pid = $1 and usename = current_user and left(query, length($2)) = $2`;
const signalSql = fn => `select ${fn}(pid) as ok
  from pg_stat_activity
 where pid = $1 and state = 'active' and usename = current_user and left(query, length($2)) = $2`;

/**
 * Nach verlorener Verbindung: pausieren, neu verbinden, Neustart erkennen,
 * die alte Abfrage gezielt abbrechen. Ruft sich nie selbst auf; jeder Fehler
 * hier heisst „anhalten".
 * Rueckgabe: { conn, restarted?, stop? } — conn ist die neue Verbindung, falls
 * eine zustande kam (fuer Zusammenfassung und Aufraeumen).
 */
export async function recoverConnection({ old, tag, connect, log, sleep, now = Date.now }) {
  // end() auf einer schon schliessenden Verbindung kann haengen — hoechstens 5 s.
  await Promise.race([old.client.end().catch(() => {}), sleep(5_000)]);
  await sleep(RECOVER_PAUSE_MS);
  let conn;
  try {
    conn = await connect();
  } catch (e) {
    const stop = `neu verbinden gescheitert: ${e?.message ?? e}`;
    return looksLikeRestart(e?.message) ? { stop, restarted: true } : { stop };
  }
  const q = (text, values) => conn.client.query({ text, values, query_timeout: RECOVER_QUERY_MS });
  try {
    if (old.serverStart && conn.serverStart && conn.serverStart !== old.serverStart) {
      return { conn, restarted: true, stop: `Datenbank neu gestartet (seit ${conn.serverStart})` };
    }
    const find = async () => (await q(ACTIVE_SQL, [old.pid, tag])).rows[0] ?? null;
    const first = await find();
    if (!first) {
      log(`[precompute] alte Abfrage (pid ${old.pid}) nicht mehr auf dem Server`);
      return { conn };
    }
    log(`[precompute] alte Abfrage (pid ${old.pid}): ${first.state}, ${first.running_s} s, `
      + `wartet auf ${first.wait_event_type ?? '-'}/${first.wait_event ?? '-'}`);
    for (const fn of ['pg_cancel_backend', 'pg_terminate_backend']) {
      const row = await find();
      if (!row || row.state !== 'active') return { conn };
      await q(signalSql(fn), [old.pid, tag]);
      const until = now() + RECOVER_WAIT_MS;
      for (;;) {
        const r = await find();
        if (!r || r.state !== 'active') {
          log(`[precompute] alte Abfrage beendet (${fn})`);
          return { conn };
        }
        if (now() >= until) break;
        await sleep(POLL_MS);
      }
    }
    return { conn, stop: `alte Abfrage (pid ${old.pid}) laeuft trotz Abbruch weiter` };
  } catch (e) {
    return { conn, stop: `Wiederherstellung gescheitert: ${e?.message ?? e}` };
  }
}

/**
 * Die Job-Schleife. runJob(conn, w, tag) rechnet oder bestaetigt einen Job und
 * gibt 'computed' | 'confirmed' zurueck oder wirft. Gibt Zaehler je Sorte, den
 * Grund eines Anhaltens und die letzte Verbindung zurueck.
 */
export async function runWork({
  work, conn, runJob, connect, log = m => console.error(m), sleep, now = Date.now,
  runId, budgetMs, startedAt, reconnectOn = true, skipHeavy = false,
}) {
  const stats = {};
  for (const w of work) stats[w.kind] ??= { computed: 0, confirmed: 0, failed: 0, skipped: 0 };
  const failedJobs = [];
  let timeoutsInRow = 0;
  let reconnects = 0;
  let stopReason = null;
  let connBroken = false;
  let restarted = false;
  let budgetHit = false;
  let heavySkipped = 0;
  for (const [idx, w] of work.entries()) {
    const st = stats[w.kind];
    if (!stopReason && now() - startedAt > budgetMs) {
      budgetHit = true;
      stopReason = `Gesamtfrist ${budgetMs / 60_000} min erreicht`;
    }
    if (stopReason) { st.skipped++; continue; }
    if (skipHeavy && isHeavyJob(w)) { st.skipped++; heavySkipped++; continue; }
    const cover = failedJobs.find(f => containsFailed(f, w));
    if (cover) {
      st.skipped++;
      log(`  - ${w.label}: uebersprungen, enthaelt das ausgefallene Fenster ${cover.label}`);
      continue;
    }
    const tag = jobTag(runId, idx);
    try {
      const r = await runJob(conn, w, tag);
      if (r === 'computed') { st.computed++; timeoutsInRow = 0; } else st.confirmed++;
    } catch (e) {
      st.failed++;
      await conn.client.query('rollback').catch(() => {});
      log(`  ✗ ${w.label}: ${e?.message ?? e}`);
      // e.box: Fehler der Box-Datenbank (Rechnung auf der Box, Plan 11.12.2026) —
      // die Verbindung zu Supabase ist davon nicht betroffen.
      const lost = !e?.box && (conn.lost || isConnectionLost(e));
      if (lost) {
        if (!reconnectOn) { stopReason = 'keine Antwort der Datenbank, Verbindung geschlossen'; connBroken = true; continue; }
        const again = reconnects >= MAX_RECONNECTS;
        reconnects++;
        // Auch beim zweiten Verlust die alte Abfrage abbrechen (sie liefe sonst
        // in die Herausgeber-Phase hinein), danach aber anhalten.
        const r = await recoverConnection({ old: conn, tag, connect, log, sleep, now });
        if (r.conn) conn = r.conn; else connBroken = true;
        // Nach einem Neustart nichts mehr anfassen, auch nicht aufraeumen.
        if (r.restarted) { connBroken = true; restarted = true; }
        if (again) {
          stopReason = r.stop ?? `Verbindung erneut verloren (hoechstens ${MAX_RECONNECTS} Neuverbindung je Lauf)`;
          connBroken = true;
          continue;
        }
        if (r.stop) { stopReason = r.stop; continue; }
        log(`[precompute] neu verbunden (pid ${conn.pid}), weiter ohne die Fenster, die ${w.label} enthalten`);
        failedJobs.push(w);
        if (++timeoutsInRow >= MAX_TIMEOUTS_IN_ROW) stopReason = `${MAX_TIMEOUTS_IN_ROW} Zeitueberschreitungen in Folge`;
      } else if (isStatementTimeout(e)) {
        failedJobs.push(w);
        if (++timeoutsInRow >= MAX_TIMEOUTS_IN_ROW) stopReason = `${MAX_TIMEOUTS_IN_ROW} Zeitueberschreitungen in Folge`;
      } else {
        timeoutsInRow = 0;
      }
    }
  }
  if (now() - startedAt > budgetMs) budgetHit = true;
  if (heavySkipped) log(`[precompute] ${heavySkipped} schwere Comp-Fenster ausgelassen (DB-Neustart in den letzten 24 h)`);
  return {
    stats, stopReason, conn, connBroken: connBroken || conn.lost === true, reconnects, restarted, budgetHit, heavySkipped,
  };
}

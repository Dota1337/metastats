// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart set-abschluss.
// Importiert nie contracts.mjs (kein Ring).

import { ACTIVE_REGIONS } from '../active-regions.mjs';
import { isOnBox, readSetMeta, utcDay } from './core.mjs';
import { hetznerPool } from './pg.mjs';

/**
 * Abgeschlossene TFT-Sets (Migration 0126/0128): Sperre, Zustand je Region,
 * Pruefsummen. Auswertung in tft-set-contract.mjs. Nur auf der Box — die
 * Pruefung braucht beide Datenbanken.
 */
export async function checkSetAbschluss(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Box pruefbar');
  const k = await import('../tft-set-contract.mjs');
  const pool = await hetznerPool();
  const done = (res) => r(res.ok ? 'ok' : 'broken', res.detail);
  const { rows } = await pool.query('select * from tft_set_region_state');
  if (c.check === 'zustand') return done(k.evaluateStates(rows, Date.now(), ACTIVE_REGIONS));
  if (c.check === 'eisen-platin') return done(k.evaluateLowRun(rows, readSetMeta()?.patchStarts, Date.now()));
  const row = c.check === 'unveraendert' ? k.rowOfDay(rows, Date.now()) : null;
  if (c.check === 'unveraendert' && !row) return r('ok', 'noch keine Region abgeschlossen');

  const [{ default: pg }, { supabasePgUrl, applyStatementTimeout, supabaseClientOptions, guardPgClient }] = await Promise.all([import('pg'), import('../pg-url.mjs')]);
  // Grenzen auf unserer Seite (pg-url.mjs); 180 s = applyStatementTimeout unten.
  const supa = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: supabasePgUrl(process.env), statementMs: 180_000, queryMs: 210_000,
    application_name: 'contract-set-abschluss',
  })), { label: 'set-abschluss' });
  await supa.connect();
  const box = await pool.connect();
  try {
    await applyStatementTimeout(supa, 180_000);
    if (c.check === 'rekorde') {
      // Box-Kandidaten gegen Supabase-Rekorde (tft-set-close.mjs peakGaps, dieselbe
      // Regel wie der Set-Abschluss). Stichtag heute-2: Marktwert-Zeilen eines Tages
      // entstehen spaetestens am Folgetag (Regionen mit langem Lauf bis ~05:15 UTC),
      // bis zum Vertrag um 23:00 liegen dann mindestens vier Rekord-Laeufe dazwischen.
      // Gesamtfrist, weil der Lauf alle Vertraege nacheinander prueft.
      const maxMs = c.maxMs ?? 120_000;
      const deadline = Date.now() + maxMs;
      await applyStatementTimeout(box, 60_000);
      const { loadPeakValues, peakGaps } = await import('../tft-set-close.mjs');
      const until = utcDay(-2);
      const targets = k.peakCheckTargets(rows);
      const peaksBySet = new Map();
      const results = [];
      for (const t of targets) {
        if (Date.now() > deadline) return r('error', `nach ${Math.round(maxMs / 1000)} s abgebrochen, ${results.length} von ${targets.length} Regionen geprueft`);
        if (!peaksBySet.has(t.set)) peaksBySet.set(t.set, await loadPeakValues(supa, t.set));
        results.push({ ...t, ...(await peakGaps(box, { set: t.set, region: t.region, peaks: peaksBySet.get(t.set), until })) });
      }
      return done(k.evaluatePeakGaps(results, until));
    }
    if (c.check === 'sperre') {
      const [b, s] = [await box.query(k.LOCK_SQL, [k.LOCK_FUNCTIONS]), await supa.query(k.LOCK_SQL, [k.LOCK_FUNCTIONS])];
      return done(k.evaluateLock({ box: b.rows[0], supa: s.rows[0], rejectsSeen: c.rejectsSeen }));
    }
    if (c.check === 'unveraendert') {
      await applyStatementTimeout(box, 180_000);
      const got = { box: {}, supa: {} };
      for (const [name, db] of [['box', box], ['supa', supa]]) {
        for (const t of k.DIGEST_TABLES[name]) {
          if (name === 'supa' && t === k.SNAP) {
            got.supa[t] = { n: (await db.query(k.SNAP_COUNT_SQL, [row.set_number, row.region])).rows[0].n };
            continue;
          }
          const q = await db.query('select public.tft_set_digest($1::int, $2::text, $3::text) as d', [row.set_number, row.region, t]);
          got[name][t] = q.rows[0].d;
        }
      }
      const days = (await box.query(k.SNAP_DAYS_SQL, [row.set_number, row.region])).rows.map(x => x.d);
      const day = k.sliceDay(days, rows.filter(x => x.state === 'closed' && x.digest).length, Date.now());
      if (day) {
        const p = [row.set_number, row.region, day];
        got.slice = { day, box: (await box.query(k.SNAP_DAY_SQL, p)).rows[0], supa: (await supa.query(k.SNAP_DAY_SQL, p)).rows[0] };
      }
      return done(k.evaluateDigest(row, got));
    }
    return r('error', `unbekannte Pruefung ${c.check}`);
  } finally {
    await box.query('set statement_timeout = 30000').catch(() => {});
    box.release();
    await supa.end().catch(() => {});
  }
}

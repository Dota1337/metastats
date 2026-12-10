// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart patch-axis.
// Importiert nie contracts.mjs (kein Ring).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCurrentSet, readSetMeta, shiftDay } from './core.mjs';

// ---------------------------------------------------------------- Patch-Achse

/**
 * Vertrag patch-axis: tragen die Tagesaggregate den Patch-Namen, den Riots
 * Terminplan (public/tft-set.json patchStarts/patchCuts) fuer den Fenstertag
 * vorgibt? Anlass: 23.09./24.09. standen als 18.2b statt 18.3/18.3b, weil der
 * Name aus dem LoL-Versionsstand kam und der zwei Tage zu spaet umsprang. Frische
 * und Zeilenzahl waren dabei gruen — nur ein Abgleich gegen den Soll-Namen sieht
 * das.
 *
 * Gelesen wird per pg direkt in Supabase (REST kann nicht gruppieren), in einer
 * Nur-Lese-Transaktion. Uebersprungen werden Tage ohne Vertrauen (Rueckfall auf
 * latestPatch, Terminplan unstimmig oder zu Ende), Zeilen aus einem anderen Set
 * und der ganze Lauf, solange die Umbenennung (scripts/relabel-tft-bpatch.mjs)
 * arbeitet — mitten im Wechsel waere jeder Befund ein Fehlalarm.
 */
const PATCH_AXIS_TABLES = ['tft_daily_crawl_meta', 'tft_daily_comp_outcome'];
const RELABEL_RUNNING_MAX_H = 6;   // aelter = abgestuerzter Lauf, Statusdatei zaehlt nicht mehr

// pg_try_advisory_xact_lock(hashtext(k)) legt die bigint-Form an: objsubid 1,
// classid = obere, objid = untere 32 Bit. Gemessen gegen eine echte Sperre.
const RELABEL_LOCK_SQL = `select count(*)::int as n
  from pg_locks l, (select hashtext($1)::bigint as k) h
 where l.locktype = 'advisory' and l.objsubid = 1
   and l.classid::bigint = ((h.k >> 32) & 4294967295)
   and l.objid::bigint = (h.k & 4294967295)`;

/**
 * Reine Auswertung (ohne DB, testbar).
 * rowsByTable: { [tabelle]: [{ day, set_number, patch, n }] }
 * expect(day): Ergebnis von patchForDay — { patch, trusted, ... }
 */
export function evaluatePatchAxis({ rowsByTable, set, expect }) {
  const memo = new Map();
  const want = (day) => {
    if (!memo.has(day)) memo.set(day, expect(day));
    return memo.get(day);
  };
  const wrong = [];
  const checked = new Set();
  const untrusted = new Set();
  let otherSetRows = 0;

  for (const [table, rows] of Object.entries(rowsByTable)) {
    for (const row of rows) {
      const day = String(row.day).slice(0, 10);
      const n = Number(row.n) || 0;
      if (Number(row.set_number) !== Number(set)) { otherSetRows += n; continue; }
      const e = want(day);
      if (!e?.trusted || !e.patch) { untrusted.add(day); continue; }
      checked.add(`${table}|${day}`);
      if (row.patch !== e.patch) wrong.push({ table, day, got: row.patch ?? '(leer)', want: e.patch, n });
    }
  }

  const notes = [];
  if (untrusted.size) notes.push(`${untrusted.size} Tag(e) ohne verlaesslichen Terminplan uebersprungen`);
  if (otherSetRows) notes.push(`${otherSetRows} Zeilen aus anderem Set ignoriert`);
  const tail = notes.length ? ` (${notes.join(', ')})` : '';

  if (wrong.length) {
    const badDays = new Set(wrong.map((w) => `${w.table}|${w.day}`)).size;
    return { status: 'broken', detail: `${badDays} Tabellen-Tag(e) mit falschem Patch-Namen — ${compactWrong(wrong)}${tail}` };
  }
  if (!checked.size) return { status: 'skipped', detail: `keine pruefbaren Tage${tail}` };
  return { status: 'ok', detail: `${checked.size} Tabellen-Tage tragen den Namen aus dem Terminplan${tail}` };
}

/** Fasst aufeinanderfolgende Tage mit gleichem Fehler je Tabelle zusammen. */
function compactWrong(wrong) {
  const sorted = [...wrong].sort((a, b) => a.table.localeCompare(b.table) || a.day.localeCompare(b.day) || a.got.localeCompare(b.got));
  const byTable = new Map();
  for (const w of sorted) {
    const list = byTable.get(w.table) ?? [];
    byTable.set(w.table, list);
    const last = list.findLast((x) => x.got === w.got && x.want === w.want);
    if (last && shiftDay(last.to, 1) === w.day) { last.to = w.day; last.n += w.n; continue; }
    list.push({ from: w.day, to: w.day, got: w.got, want: w.want, n: w.n });
  }
  return [...byTable].map(([table, list]) => `${table}: ${list
    .sort((a, b) => a.from.localeCompare(b.from))
    .map((x) => `${x.from === x.to ? x.from : `${x.from}…${x.to}`} ${x.got} statt ${x.want} (${x.n} Zeilen)`)
    .join(', ')}`).join('; ');
}

/** Laeuft laut Statusdatei gerade eine Umbenennung? Grund als Text, sonst null.
 *  Die DB-Sperre gilt nur je Tag; zwischen zwei Tagen sieht man den Lauf nur hier. */
function relabelRunningReason(relabel, now = Date.now()) {
  let st;
  try {
    const file = join(relabel.defaultStateDir(process.env), relabel.STATUS_FILE);
    if (!existsSync(file)) return null;
    st = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (st?.state !== 'running') return null;
  const ageH = (now - Date.parse(st.startedAt)) / 3_600_000;
  if (!Number.isFinite(ageH) || ageH > RELABEL_RUNNING_MAX_H) return null;
  return `Umbenennung laeuft seit ${Math.round(ageH * 60)} min (Statusdatei) — Namen sind mitten im Wechsel`;
}

export async function checkPatchAxis(c, r) {
  const meta = readSetMeta();
  const set = readCurrentSet();
  if (!meta || set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');

  // Dynamisch: ein kaputter Helfer kippt nur diesen Vertrag, nicht die Treiber,
  // die contracts.mjs fuer ihre eigenen Vertraege laden.
  const [{ patchForDay, addDays }, { currentWindowDay }, pgLimits] = await Promise.all([
    import('../tft-patch-day.mjs'), import('../tft-crawl-window.mjs'), import('../pg-url.mjs'),
  ]);
  const { supabasePgUrl } = pgLimits;
  const relabel = await import('../tft-patch-relabel.mjs').catch(() => null);
  if (!relabel?.LOCK_KEY) return r('error', 'scripts/lib/tft-patch-relabel.mjs nicht ladbar — Umbenennungs-Sperre nicht pruefbar');

  const running = relabelRunningReason(relabel);
  if (running) return r('skipped', running);

  const days = c.days ?? 14;
  const cwd = currentWindowDay(new Date());
  const from = addDays(cwd, -days);
  const to = addDays(cwd, -1);
  const tables = c.tables ?? PATCH_AXIS_TABLES;
  for (const t of tables) if (!/^[a-z_][a-z0-9_]*$/.test(t)) return r('error', `ungueltiger Tabellenname ${t}`);

  const { default: pg } = await import('pg');
  // Grenzen auf unserer Seite (pg-url.mjs); 30 s = set local unten.
  const client = pgLimits.guardPgClient(new pg.Client(pgLimits.supabaseClientOptions({
    connectionString: supabasePgUrl(process.env),
    statementMs: 30_000,
    queryMs: 45_000,
    application_name: 'contract-patch-axis',
  })), { label: 'patch-axis' });
  await client.connect();
  const held = async () => (await client.query(RELABEL_LOCK_SQL, [relabel.LOCK_KEY])).rows[0].n > 0;
  const lockMsg = 'Umbenennung haelt gerade die DB-Sperre — Namen sind mitten im Wechsel';
  try {
    // Nur lesen. SET LOCAL statt Sitzungs-SET: haelt auch hinter einem
    // Transaktions-Pooler nur fuer diese eine Transaktion.
    await client.query('begin transaction read only');
    await client.query('set local default_transaction_read_only = on');
    await client.query(`set local statement_timeout = '30s'`);
    if (await held()) return r('skipped', lockMsg);
    const rowsByTable = {};
    for (const t of tables) {
      const q = await client.query(
        `select day::text as day, set_number, patch, count(*)::int as n
           from ${t}
          where day >= $1::date and day <= $2::date
          group by 1, 2, 3`,
        [from, to],
      );
      rowsByTable[t] = q.rows;
    }
    // Zweiter Blick: hat die Umbenennung waehrend des Lesens begonnen?
    if (await held() || relabelRunningReason(relabel)) return r('skipped', lockMsg);
    const res = evaluatePatchAxis({ rowsByTable, set, expect: (d) => patchForDay(d, meta, set) });
    return r(res.status, `${from}…${to}: ${res.detail}`);
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

/**
 * Laufzeit-Verträge — Prüflogik.
 *
 * Register: infra/contracts.json
 * CLI:      scripts/check-contracts.mjs
 *
 * Ein Vertrag sagt, was eine Pipeline zu produzieren verspricht (Frische +
 * Volumen). Geprüft wird gegen die echte DB, nicht gegen Logs — ein Service
 * kann „success" exiten und trotzdem nichts geschrieben haben. Genau so lief
 * der Pro-Crawl 5 Wochen in Fehler 23505 und der Marktwert-Supabase-Sync seit
 * Ende Juli ins Leere.
 *
 * Backend-Falle: DATABASE_URL zeigt auf der Hetzner-Box auf das lokale PG,
 * auf einer Workstation auf Supabase. Deshalb wird Supabase IMMER über REST
 * geprüft (überall identisch) und 'hetzner' nur, wenn wir wirklich auf der
 * Box sind. Sonst würden wir lokal Supabase messen und Hetzner draufschreiben.
 */

import { readFileSync, existsSync, readdirSync, statSync, statfsSync, lstatSync, readlinkSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { connect as tlsConnect } from 'node:tls';
import { isIP } from 'node:net';
import { evaluateGuideCoverage } from './guide-coverage.mjs';
import { compsToCheck, evaluateCompBoardButtons } from './comp-board-buttons.mjs';
import { catalogCollectOn, catalogDayRule } from './comp-catalog-day.mjs';
import { patchFamily } from './comp-catalog-store.mjs';
import { pinnedTlsOptions } from '../../app/lib/box-tls.mjs';
import { evaluateLiveStandings, liveTournamentsToCheck } from './tft-live-standings.mjs';
import { ACTIVE_REGIONS } from './active-regions.mjs';
import { daysSinceSetStart } from './current-set.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const BOX_ENV = '/etc/metastats-crawler/env';

/** Lädt env aus /etc/metastats-crawler/env (Box) oder .env.local (lokal). */
export function loadEnv() {
  for (const path of [BOX_ENV, resolve(REPO_ROOT, '.env.local')]) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line.includes('=') || line.trimStart().startsWith('#')) continue;
      const i = line.indexOf('=');
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
    break;
  }
}

/** Auf der Box zeigt DATABASE_URL aufs lokale PG — nur dort ist 'hetzner' prüfbar. */
export function isOnBox() {
  return existsSync(BOX_ENV);
}

export function loadContracts() {
  const raw = readFileSync(resolve(REPO_ROOT, 'infra', 'contracts.json'), 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.contracts) || parsed.contracts.length === 0) {
    throw new Error('infra/contracts.json enthält keine Verträge');
  }
  return parsed.contracts;
}

const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a, b) =>
  Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);

// ---------------------------------------------------------------- Supabase

function supaHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY fehlt');
  return { apikey: key, Authorization: `Bearer ${key}` };
}

function supaBase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL fehlt');
  return `${url}/rest/v1`;
}

async function supaGet(path, extraHeaders = {}) {
  const res = await fetch(`${supaBase()}/${path}`, {
    headers: { ...supaHeaders(), ...extraHeaders },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Supabase HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res;
}

/**
 * Optionaler Zeilenfilter eines Vertrags: `"rowFilter": {"column": "rated", "eq": true}`
 * zaehlt nur Zeilen mit diesem Wert.
 *
 * Anlass Migration 0088: Marktwert-Platzhalter ("nicht bewertet", rated=false)
 * stehen in derselben Tabelle wie echte Werte. Ohne Filter hielte ein Tag aus
 * lauter Platzhaltern Frische- und Abdeckungsvertraege gruen, obwohl kein
 * einziger Wert berechnet wurde. Nur boolesche Gleichheit — mehr braucht es
 * nicht, und so bleibt der Text, der in SQL und PostgREST-Pfade wandert, auf
 * Kleinbuchstaben und true/false beschraenkt.
 *
 * Ausgewertet nur vom Standard-Frischecheck und von den Abdeckungsvertraegen;
 * jeder andere Modus lehnt einen Filter laut ab (rowFilterSupported), statt ihn
 * still zu ignorieren.
 * @returns {{supa: string, pg: string}} PostgREST-Anhang bzw. SQL-`and`-Anhang
 */
export function rowFilterParts(c) {
  const f = c.rowFilter;
  if (f == null) return { supa: '', pg: '' };
  if (typeof f.column !== 'string' || !/^[a-z_]+$/.test(f.column)) {
    throw new Error(`rowFilter.column ungueltig: ${JSON.stringify(f.column)}`);
  }
  if (typeof f.eq !== 'boolean') throw new Error('rowFilter.eq muss true oder false sein');
  return { supa: `&${f.column}=eq.${f.eq}`, pg: ` and ${f.column} = ${f.eq}` };
}

/** Wertet der Pruefpfad dieses Vertrags einen rowFilter ueberhaupt aus? */
export function rowFilterSupported(c) {
  if (c.type === 'coverage') return true;
  if (c.type) return false;
  if (c.totalRowsMin != null && !c.dateColumn) return false;
  return !c.windowDays && !c.noGapsInDays;
}

/**
 * Optionale Tages-Aggregate eines Vertrags, gemessen am selben abgeschlossenen
 * Tag wie minRows:
 *   `"minSum": {"column": "games", "min": 1500000}`      Summe einer Spalte
 *   `"minDistinct": {"column": "region", "min": 15}`     verschiedene Werte
 *
 * Anlass 2026-10-29: Seit dem Comp-Katalog (Sammeltag 24.10.) bildet der
 * Sammler viel weniger, groessere Familien. Die Duell-Tabellen hatten danach
 * ein Drittel der Zeilen bei gleich vielen Vergleichen — minRows schlug jeden
 * Abend an, ohne dass etwas fehlte. Die Summe misst die Spiele, die
 * Zeilenzahl nur die Gruppierung. Die Region-Zahl braucht es zusaetzlich: eine
 * kleine Region (me1 ~0,4 % der Summe) faellt in keiner Summe auf.
 *
 * PostgREST-Aggregate sind auf Supabase aus (PGRST123), deshalb laeuft die
 * Abfrage ueber eine direkte, nur lesende PG-Verbindung wie bei patch-axis.
 * Ausgewertet nur vom Standard-Frischecheck mit Datumsspalte auf Supabase; jeder
 * andere Modus lehnt die Felder laut ab (dayAggregatesSupported).
 * @returns {null | {sum: null | {column: string, min: number}, distinct: null | {column: string, min: number}}}
 */
export function dayAggregateParts(c) {
  if (c.minSum == null && c.minDistinct == null) return null;
  const part = (name) => {
    const f = c[name];
    if (f == null) return null;
    if (typeof f.column !== 'string' || !/^[a-z_]+$/.test(f.column)) {
      throw new Error(`${name}.column ungueltig: ${JSON.stringify(f.column)}`);
    }
    if (!Number.isFinite(f.min) || f.min < 1) throw new Error(`${name}.min muss eine Zahl >= 1 sein`);
    return { column: f.column, min: f.min };
  };
  return { sum: part('minSum'), distinct: part('minDistinct') };
}

/** Wertet der Pruefpfad dieses Vertrags minSum/minDistinct ueberhaupt aus? */
export function dayAggregatesSupported(c) {
  if (c.type) return false;
  if (c.backend !== 'supabase') return false;
  if (c.dateType === 'timestamp') return false;
  if (!c.dateColumn || c.totalRowsMin != null) return false;
  return !c.windowDays && !c.noGapsInDays;
}

/**
 * Bewertet gemessene Tages-Aggregate. Reine Funktion, damit der Test ohne DB
 * auskommt.
 * @param {{sum?: number|null, distinct?: number|null}} got
 * @returns {{ok: boolean, detail: string}}
 */
export function evaluateDayAggregates(parts, got) {
  const ok = [], bad = [];
  if (parts.sum) {
    const v = Number(got.sum ?? 0);
    const s = `sum(${parts.sum.column}) ${v} (min ${parts.sum.min})`;
    (v >= parts.sum.min ? ok : bad).push(s);
  }
  if (parts.distinct) {
    const v = Number(got.distinct ?? 0);
    const s = `${v} verschiedene ${parts.distinct.column} (min ${parts.distinct.min})`;
    (v >= parts.distinct.min ? ok : bad).push(s);
  }
  return bad.length
    ? { ok: false, detail: `zu wenig: ${bad.join(', ')}` }
    : { ok: true, detail: ok.join(', ') };
}

async function supaPgDayAggregates(table, dateCol, day, parts, and = '') {
  if (!/^[a-z_][a-z0-9_]*$/.test(table) || !/^[a-z_][a-z0-9_]*$/.test(dateCol)) {
    throw new Error(`ungueltiger Tabellen-/Spaltenname ${table}.${dateCol}`);
  }
  const cols = [
    parts.sum ? `coalesce(sum(${parts.sum.column}), 0)::bigint::text as n_sum` : 'null as n_sum',
    parts.distinct ? `count(distinct ${parts.distinct.column})::int as n_distinct` : 'null as n_distinct',
  ];
  const [{ default: pg }, { supabasePgUrl, supabaseClientOptions, guardPgClient }] = await Promise.all([import('pg'), import('./pg-url.mjs')]);
  // Grenzen auf unserer Seite (pg-url.mjs): die Pruefung laeuft am Ende des
  // Nachtlaufs, ein stummer Socket hielte ihn sonst fest. 30 s = set local unten.
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: supabasePgUrl(process.env),
    statementMs: 30_000,
    queryMs: 45_000,
    application_name: 'contract-day-aggregates',
  })), { label: 'day-aggregates' });
  await client.connect();
  try {
    await client.query('begin transaction read only');
    await client.query(`set local statement_timeout = '30s'`);
    const q = await client.query(
      `select ${cols.join(', ')} from ${table} where ${dateCol} = $1::date${and}`, [day]);
    return { sum: q.rows[0].n_sum, distinct: q.rows[0].n_distinct };
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

/** Neuester Wert einer Datums-/Timestamp-Spalte, als YYYY-MM-DD. */
async function supaMaxDate(table, col, filter = '') {
  const res = await supaGet(`${table}?select=${col}${filter}&order=${col}.desc.nullslast&limit=1`);
  const rows = await res.json();
  const v = rows[0]?.[col];
  return v ? String(v).slice(0, 10) : null;
}

/** Neuester Tag STRIKT vor `before` (YYYY-MM-DD), als YYYY-MM-DD. */
async function supaMaxDateBefore(table, col, before, filter = '') {
  const res = await supaGet(
    `${table}?select=${col}&${col}=lt.${before}${filter}&order=${col}.desc.nullslast&limit=1`,
  );
  const rows = await res.json();
  const v = rows[0]?.[col];
  return v ? String(v).slice(0, 10) : null;
}

async function supaCount(table, filter = '') {
  // limit=0 + count=exact: nur der Zaehl-Kopf, kein Inhalt (2 B statt einer
  // ganzen Zeile). Nicht HEAD: PostgREST ignoriert dort Range und rechnet bis
  // 1000 Zeilen, und Fehler kommen ohne Text an (gemessen 10.12.2026).
  const res = await supaGet(`${table}?select=*${filter}&limit=0`, {
    Prefer: 'count=exact',
  });
  const cr = res.headers.get('content-range'); // "*/12345"
  const total = cr?.split('/')?.[1];
  if (!total || total === '*') throw new Error(`kein content-range für ${table}`);
  return Number(total);
}

/** Distinct-Tage ab `from`, als YYYY-MM-DD. Paginiert, damit grosse Tabellen nicht abschneiden. */
async function supaDistinctDays(table, col, from) {
  const seen = new Set();
  const PAGE = 1000;
  for (let offset = 0; offset < 200_000; offset += PAGE) {
    const res = await supaGet(
      `${table}?select=${col}&${col}=gte.${from}&order=${col}.asc&limit=${PAGE}&offset=${offset}`,
    );
    const rows = await res.json();
    for (const row of rows) if (row[col]) seen.add(String(row[col]).slice(0, 10));
    if (rows.length < PAGE) break;
  }
  return [...seen];
}

/**
 * Ruft eine Postgres-Funktion über PostgREST auf.
 *
 * Der Weg über ein RPC ist kein Umweg, sondern der einzige: PostgREST kann
 * weder GROUP BY noch regexp_replace, und Aggregate wie die Familien-Abdeckung
 * lassen sich nicht aus Einzelabfragen zusammenstückeln, ohne die Aggregation
 * ein zweites Mal in JS nachzubauen — und damit zwei Definitionen derselben
 * Kennzahl zu haben, die auseinanderlaufen.
 */
async function supaRpc(fn, args) {
  const res = await fetch(`${supaBase()}/rpc/${fn}`, {
    method: 'POST',
    headers: { ...supaHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Supabase RPC ${fn} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

// ------------------------------------------------------- Anon-Rolle (Sperre)

/**
 * Header fuer die oeffentliche Rolle. Bewusst KEIN Merge ueber supaHeaders():
 * dort steht `Authorization: Bearer <service-role>`, und PostgREST wertet
 * genau den aus. Ein Merge wuerde die Sperr-Probe still in eine
 * Service-Role-Probe verwandeln — sie meldete dann Bruch, obwohl die Sperre
 * haelt.
 */
function anonHeaders() {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!key) {
    throw new Error('NEXT_PUBLIC_SUPABASE_ANON_KEY fehlt — ohne den oeffentlichen '
      + 'Schluessel laesst sich nicht pruefen, was die Oeffentlichkeit sieht');
  }
  return { apikey: key, Authorization: `Bearer ${key}` };
}

/** Wirft nicht bei !ok — die Ablehnung IST hier das erwartete Ergebnis. */
async function rawFetch(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* PostgREST antwortet nicht immer JSON */ }
  return { status: res.status, body, text: text.slice(0, 200) };
}

/**
 * Echte Rechte-Ablehnung — und NUR die.
 *
 * `!== 200` als Gutfall zu lesen waere die gefaehrlichste Abkuerzung an dieser
 * Stelle: ein Timeout, ein 502 waehrend eines Supabase-Ausfalls oder ein
 * ungueltig gewordener Anon-Schluessel ("Invalid API key", ebenfalls 401)
 * saehen dann aus wie eine funktionierende Sperre. Postgres' 42501 ist der
 * einzige Beleg dafuer, dass die Datenbank aktiv verweigert hat.
 */
function isPermissionDenied(res) {
  return (res.status === 401 || res.status === 403) && res.body?.code === '42501';
}

/**
 * Anon-Lockout: sieht die Oeffentlichkeit noch Daten?
 *
 * Zwei Aussagen in einem Vertrag, weil keine allein reicht:
 *
 * 1. KATALOG (`security_anon_leaks`, Migration 0056) — invertiert gefragt:
 *    worauf haben `anon`/`authenticated` in `public` ueberhaupt noch
 *    Leserechte? Eine Liste der geschuetzten Objekte abzutasten wuerde den
 *    wahrscheinlichsten Rueckfall verpassen: eine neue Tabelle aus Supabase
 *    Studio, angelegt mit der Default-Policy "enable read access for all
 *    users" — ohne Commit, ohne Diff, ohne Probe.
 *
 * 2. LIVE-PROBE mit dem oeffentlichen Schluessel — der Katalog sieht nicht, ob
 *    PostgREST seinen Schema-Cache neu geladen hat. Genau dafuer steht das
 *    `notify pgrst, 'reload schema'` am Ende von 0055.
 *
 * Jede Probe laeuft zweirollig: erst mit der Service-Role (muss Zeilen
 * liefern), dann mit dem Anon-Schluessel (muss abgelehnt werden). Ohne die
 * Gegenprobe waere ein leerer Treffer nicht von einer Sperre zu unterscheiden
 * — der Vertrag meldete gruen, weil nirgends Daten sind.
 */
async function checkAnonLockout(c, r) {
  const anon = anonHeaders();
  const base = supaBase();
  const svc = supaHeaders();

  // Lebt der oeffentliche Schluessel ueberhaupt? Ein abgelaufener oder
  // vertippter Schluessel bekommt auf ALLES 401 "Invalid API key" ohne Code —
  // ohne diese Kontrolle wuerde der Vertrag mit jedem Wegdriften des
  // Schluessels gruener statt roter. Seit 0104 hat anon auch auf matches kein
  // Recht mehr: ein lebender Schluessel bekommt dort die Ablehnung 42501, die
  // es nur nach erfolgreicher Anmeldung gibt. 200 zaehlt weiter als lebendig
  // (dann meldet der Katalog unten das zurueckgekehrte Recht).
  const alive = await rawFetch(
    `${base}/${c.liveness.table}?select=${c.liveness.column}&limit=1`,
    { headers: anon },
  );
  if (alive.status !== 200 && !isPermissionDenied(alive)) {
    return r('error', `Anon-Schluessel antwortet auf ${c.liveness.table} mit HTTP `
      + `${alive.status} (${alive.text}) — erwartet Ablehnung 42501. Sperr-Probe waere wertlos.`);
  }

  // --- 1. Katalog
  const leaks = await supaRpc(c.rpc, {});
  if (!Array.isArray(leaks)) return r('error', `${c.rpc} lieferte kein Array`);
  const allowed = new Set(c.allowedOpen || []);
  const unexpected = leaks.filter(x => !allowed.has(`${x.kind}:${x.object_name}:${x.role_name}`));
  const list = (rows) => rows.slice(0, 6)
    .map(x => `${x.object_name}→${x.role_name} (${x.detail})`)
    .join('; ') + (rows.length > 6 ? ` … +${rows.length - 6}` : '');
  const open = unexpected.filter(x => x.severity === 'offen');
  if (open.length > 0) {
    return r('broken', `${open.length} offene Rechte fuer die oeffentliche Rolle: ${list(open)}`);
  }
  // "nur-grant" ist seit 0104 (24.10.2026) ebenfalls ein Bruch: vorher wurde
  // es nur gezaehlt, und eine wieder aufrufbare Funktion
  // (get_tft_set_bucket_coverage) blieb monatelang gruen. Nach 0104 hat die
  // oeffentliche Rolle ausser authenticated auf matches gar kein Recht mehr —
  // jedes neue ist ein Rueckfall, auch wenn RLS es heute noch abfaengt.
  const halfOpen = unexpected.filter(x => x.severity !== 'offen');
  if (halfOpen.length > 0) {
    return r('broken', `${halfOpen.length} Rechte fuer die oeffentliche Rolle zurueck (RLS haelt noch, `
      + `ein Klick weiter ist es offen): ${list(halfOpen)}`);
  }

  // --- 2. Live-Proben
  for (const p of c.probes || []) {
    const path = `${p.table}?select=${p.column || '*'}&limit=1`;
    const control = await rawFetch(`${base}/${path}`, { headers: svc });
    if (control.status !== 200 || !Array.isArray(control.body) || control.body.length === 0) {
      return r('error', `Gegenprobe auf ${p.table} liefert keine Zeilen `
        + `(HTTP ${control.status}) — die Sperre laesst sich daran nicht belegen`);
    }
    const res = await rawFetch(`${base}/${path}`, { headers: anon });
    if (res.status === 200) {
      // Auch 200 mit leerem Array ist ein Bruch: dann ist der SELECT-Grant
      // zurueck und nur noch RLS haelt. Ein Dashboard-Klick weiter ist die
      // Tabelle offen.
      const n = Array.isArray(res.body) ? res.body.length : '?';
      return r('broken', `anon darf ${p.table} wieder abfragen (HTTP 200, ${n} Zeilen) `
        + '— SELECT-Grant ist zurueck');
    }
    if (!isPermissionDenied(res)) {
      return r('error', `${p.table}: unerwartete Antwort HTTP ${res.status} (${res.text}) `
        + '— weder Ablehnung (42501) noch Zugriff');
    }
  }

  for (const p of c.rpcProbes || []) {
    const url = `${base}/rpc/${p.fn}`;
    const init = { method: 'POST', body: JSON.stringify(p.args || {}) };
    const control = await rawFetch(url, { ...init, headers: { ...svc, 'Content-Type': 'application/json' } });
    if (control.status !== 200) {
      return r('error', `Gegenprobe auf ${p.fn} scheitert (HTTP ${control.status}: ${control.text})`);
    }
    const res = await rawFetch(url, { ...init, headers: { ...anon, 'Content-Type': 'application/json' } });
    if (res.status === 200) {
      return r('broken', `anon darf ${p.fn} wieder aufrufen — EXECUTE-Grant ist zurueck`);
    }
    if (!isPermissionDenied(res)) {
      return r('error', `${p.fn}: unerwartete Antwort HTTP ${res.status} (${res.text})`);
    }
  }

  const probes = (c.probes || []).length + (c.rpcProbes || []).length;
  return r('ok', `keine Rechte fuer die oeffentliche Rolle ausser ${leaks.length} bewussten `
    + `Ausnahme(n), ${probes} Live-Proben abgelehnt`);
}

// ---------------------------------------------------------------- Hetzner

let pgPoolPromise = null;
async function hetznerPool() {
  if (!pgPoolPromise) {
    pgPoolPromise = (async () => {
      const { default: pg } = await import('pg');
      const url = process.env.DATABASE_URL;
      if (!url) throw new Error('DATABASE_URL fehlt');
      // pg-timeout: lokale Box-Datenbank (DATABASE_URL), kein Pooler dazwischen
      const pool = new pg.Pool({ connectionString: url, max: 2, statement_timeout: 30_000 });
      pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));
      return pool;
    })();
  }
  return pgPoolPromise;
}

export async function closePools() {
  if (pgPoolPromise) {
    const pool = await pgPoolPromise.catch(() => null);
    if (pool) await pool.end().catch(() => {});
    pgPoolPromise = null;
  }
}

/**
 * Abgeschlossene TFT-Sets (Migration 0126/0128): Sperre, Zustand je Region,
 * Pruefsummen. Auswertung in tft-set-contract.mjs. Nur auf der Box — die
 * Pruefung braucht beide Datenbanken.
 */
async function checkSetAbschluss(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Box pruefbar');
  const k = await import('./tft-set-contract.mjs');
  const pool = await hetznerPool();
  const done = (res) => r(res.ok ? 'ok' : 'broken', res.detail);
  const { rows } = await pool.query('select * from tft_set_region_state');
  if (c.check === 'zustand') return done(k.evaluateStates(rows, Date.now(), ACTIVE_REGIONS));
  if (c.check === 'eisen-platin') return done(k.evaluateLowRun(rows, readSetMeta()?.patchStarts, Date.now()));
  const row = c.check === 'unveraendert' ? k.rowOfDay(rows, Date.now()) : null;
  if (c.check === 'unveraendert' && !row) return r('ok', 'noch keine Region abgeschlossen');

  const [{ default: pg }, { supabasePgUrl, applyStatementTimeout, supabaseClientOptions, guardPgClient }] = await Promise.all([import('pg'), import('./pg-url.mjs')]);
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
      const { loadPeakValues, peakGaps } = await import('./tft-set-close.mjs');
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

async function pgMaxDate(table, col, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(`select max(${col}) as m from ${table} where true${and}`);
  const v = r.rows[0]?.m;
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function pgMaxDateBefore(table, col, before, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select max(${col}) as m from ${table} where ${col} < $1::date${and}`,
    [before],
  );
  const v = r.rows[0]?.m;
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function pgDistinctDays(table, col, from) {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select distinct ${col}::date as d from ${table} where ${col} >= $1::date order by d`,
    [from],
  );
  return r.rows.map(x => (x.d instanceof Date ? x.d.toISOString().slice(0, 10) : String(x.d)));
}

async function pgCountAll(table) {
  const pool = await hetznerPool();
  const r = await pool.query(`select count(*)::int as c from ${table}`);
  return r.rows[0].c;
}

async function pgCountOnDay(table, col, day, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select count(*)::int as c from ${table} where ${col}::date = $1::date${and}`,
    [day],
  );
  return r.rows[0].c;
}

async function pgCountInRange(table, col, from, to) {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select count(*)::int as c from ${table}
      where ${col}::date >= $1::date and ${col}::date <= $2::date`,
    [from, to],
  );
  return r.rows[0].c;
}

/** Tag relativ zu heute, UTC, als YYYY-MM-DD. `utcDay(-1)` = gestern. */
function utcDay(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

// --------------------------------------------------- Mindestzahl aus Bezug

/**
 * Optionale Mindestzahl aus einer Bezugsgroesse (06.12.2026):
 *   `"minRowsRef": {"source": "ladder-d2plus", "factor": 0.5}`       Tageszaehlung
 *   `"minRowsRef": {"source": "marketvalue-rated", "factor": 0.3}`   Fenster (windowDays)
 *   `"minRowsRef": {"source": "ladder-d2plus", "minPlayers": 3}`     Abdeckung je Region
 *
 * Anlass Set-19-Start (02.12.2026): Riot leert die Ranglisten, die
 * Marktwert-Vertraege verlangten aber weiter 2.000 bewertete Zeilen am Tag und
 * jede der 15 Regionen binnen 2 Tagen. Gemessen (Box, 06.12.): Diamant-II+-Spieler
 * in tft_ladder_daily 28.11.–01.12. 89.493–89.657 je Tag, nach dem Start 04.12. 1,
 * 05.12. 38, 06.12. 168; bewertete Marktwerte an denselben Tagen 5 / 53 / 209.
 * Die Rechnung lief richtig, nur die Waechter nicht.
 *
 * Wirksam ist min(minRows, ceil(factor x Bezug)): mitten im Set greift die feste
 * Schwelle wie bisher, am Set-Start die Bezugszahl. Der Bezug kommt IMMER aus
 * Hetzner und nur aus dem laufenden Set (public/tft-set.json) — am 02.12. trug die
 * Rangliste noch 30.595 Diamant-II+-Spieler aus Set 18, fuer die es keinen
 * Marktwert mehr geben konnte. Fehlt die Rangliste des Tages ganz oder ist der
 * Bezug nicht messbar (Workstation, DB-Fehler), gilt die feste Schwelle — nie 0.
 * Benannte Quellen statt SQL im JSON; die Grenze Diamant II steht in
 * scripts/lib/tft-marketvalue.mjs, nach der auch der Treiber auswaehlt.
 */
export const MIN_ROWS_REF_SOURCES = Object.freeze(['ladder-d2plus', 'marketvalue-rated']);

/** Liest und prueft `minRowsRef`; null ohne Feld, wirft bei ungueltigem Feld. */
export function minRowsRefParts(c) {
  const f = c.minRowsRef;
  if (f == null) return null;
  if (!MIN_ROWS_REF_SOURCES.includes(f.source)) {
    throw new Error(`minRowsRef.source unbekannt: ${JSON.stringify(f.source)}`);
  }
  if (c.type === 'coverage') {
    if (!Number.isInteger(f.minPlayers) || f.minPlayers < 1) {
      throw new Error('minRowsRef.minPlayers muss eine ganze Zahl >= 1 sein');
    }
    return { source: f.source, minPlayers: f.minPlayers };
  }
  if (!Number.isFinite(f.factor) || f.factor <= 0 || f.factor > 1) {
    throw new Error('minRowsRef.factor muss groesser 0 und hoechstens 1 sein');
  }
  if (!Number.isFinite(c.minRows) || c.minRows < 0) {
    throw new Error('minRowsRef braucht minRows als Obergrenze');
  }
  return { source: f.source, factor: f.factor };
}

/**
 * Wertet der Pruefpfad dieses Vertrags `minRowsRef` mit dieser Quelle aus?
 * Tagesquelle (ladder-d2plus) nur am Standard-Frischecheck und an der
 * Abdeckung ohne Spiegelvergleich, Fensterquelle (marketvalue-rated) nur am
 * windowDays-Pfad. Alles andere lehnt runCheck laut ab, statt das Feld still
 * zu ignorieren.
 */
export function minRowsRefSupported(c) {
  const source = c.minRowsRef?.source;
  if (c.type === 'coverage') return !c.compareTo && source === 'ladder-d2plus';
  if (c.type) return false;
  if (c.totalRowsMin != null && !c.dateColumn) return false;
  if (c.noGapsInDays) return false;
  if (c.windowDays) return source === 'marketvalue-rated';
  return Boolean(c.dateColumn) && source === 'ladder-d2plus';
}

/**
 * Wirksame Mindestzahl. Reine Funktion, damit der Test ohne DB auskommt.
 * @param {number} minRows feste Schwelle, zugleich Obergrenze
 * @param {number} factor
 * @param {null | {count: number, label: string} | {missing: string} | {error: string}} ref
 *   gemessener Bezug; `missing` = Quelle hat fuer den Tag keine Zeilen,
 *   `error` = nicht messbar. Beides → feste Schwelle.
 * @returns {{min: number, fromRef: boolean, note: string}}
 */
export function effectiveMinRows(minRows, factor, ref) {
  if (!ref || ref.missing || ref.error || !Number.isFinite(Number(ref.count))) {
    const why = ref?.missing || ref?.error || 'kein Bezug';
    return { min: minRows, fromRef: false, note: `${why} — feste Schwelle` };
  }
  const count = Math.max(0, Number(ref.count));
  // -1e-9: 0,3 x 10 ist in Gleitkomma 3,0000000000000004 und wuerde sonst 4.
  const scaled = Math.ceil(factor * count - 1e-9);
  const min = Math.max(0, Math.min(minRows, scaled));
  return { min, fromRef: true, note: `Bezug ${count} ${ref.label} × ${factor}` };
}

/**
 * Volumen-Urteil am Zaehltag. Ohne Bezug (`eff.note` leer) dieselben Texte wie
 * vor dem 06.12.2026.
 * @param {{where: string, n: number, eff: {min: number, note?: string}, lag: number, extra?: string}} o
 * @returns {{status: 'ok'|'broken', detail: string}}
 */
export function dayVolumeVerdict({ where, n, eff, lag, extra = '' }) {
  if (n < eff.min) {
    return { status: 'broken', detail: `${where}: nur ${n} Rows, erwartet mindestens ${eff.min}${eff.note ? ` (${eff.note})` : ''}${extra}` };
  }
  return { status: 'ok', detail: `${where}: ${n} Rows (min ${eff.min}${eff.note ? `, ${eff.note}` : ''}, Lag ${lag}d)${extra}` };
}

/**
 * Frische aussetzen? Nur wenn die Rangliste des laufenden Sets nach dem
 * neuesten Marktwert-Tag gelaufen ist und dabei keinen einzigen
 * Diamant-II+-Spieler gelistet hat — dann gab es nichts zu bewerten. Fehlt die
 * Rangliste ganz, bleibt die Frische scharf: sonst schwiege der Vertrag genau
 * dann, wenn beide Dienste stehen.
 * @param {null | {error: string} | {latest: string, set: number, days: number, d2plus: number}} q
 * @returns {{paused: boolean, note: string}}
 */
export function freshnessPause(q) {
  if (!q || q.error) return { paused: false, note: q?.error ? `Rangliste nicht messbar: ${q.error}` : '' };
  if (!(Number(q.days) > 0)) return { paused: false, note: `seit ${q.latest} keine Rangliste von Set ${q.set}` };
  if (Number(q.d2plus) > 0) {
    return { paused: false, note: `seit ${q.latest} ${q.d2plus} Diamant-II+-Eintraege in der Rangliste (Set ${q.set})` };
  }
  return {
    paused: true,
    note: `Frische ausgesetzt: seit ${q.latest} ${q.days} Ranglisten-Tag(e) von Set ${q.set} ohne Diamant-II+-Spieler`,
  };
}

/**
 * Regionen, die die Abdeckung auslaesst: die Rangliste des laufenden Sets hat
 * fuer sie Zeilen, aber an keinem der gemessenen Tage `minPlayers`
 * Diamant-II+-Spieler. Eine Region ganz ohne Ranglisten-Zeilen wird normal
 * geprueft (nicht still ausgenommen) — dann ist die Rangliste das Problem.
 * Reine Funktion.
 * @param {string[]} groups
 * @param {{region: string, day?: string, n: number, d2p: number}[]} rows je Region und Tag
 * @returns {{group: string, max: number}[]} ausgenommene Regionen mit Tageshoechstwert
 */
export function coverageExemptions(groups, rows, minPlayers) {
  const by = new Map();
  for (const x of rows || []) {
    const g = String(x.region);
    const cur = by.get(g) ?? { n: 0, max: 0 };
    cur.n += Number(x.n) || 0;
    cur.max = Math.max(cur.max, Number(x.d2p) || 0);
    by.set(g, cur);
  }
  const out = [];
  for (const g of groups) {
    const s = by.get(g);
    if (!s || s.n === 0) continue;
    if (s.max < minPlayers) out.push({ group: g, max: s.max });
  }
  return out;
}

/**
 * Fehlertext bleibt im Journal: `detail` roter Vertraege geht als Grund in
 * oeffentliche Aufgaben (contracts-alert.mjs, redactReport), und err.message
 * kann Host/Port enthalten.
 */
function refFailed(err) {
  console.error(`[contracts] Bezug fuer minRowsRef nicht messbar: ${err.message}`);
  return { error: 'Bezug nicht messbar (Fehler im Journal)' };
}

/** Grund, warum der Bezug hier nicht messbar ist, sonst null. */
function refUnavailable() {
  if (!isOnBox()) return 'Bezug nur auf der Box messbar';
  if (readCurrentSet() == null) return 'public/tft-set.json ohne Set-Nummer';
  return null;
}

/** Diamant-II+-Bedingung fuer tft_ladder_daily, aus derselben Quelle wie der Treiber. */
async function ladderD2PlusSql() {
  const { diamond2PlusSql } = await import('./tft-marketvalue.mjs');
  return diamond2PlusSql('tier', 'rank');
}

/** Bezug am Zaehltag: Diamant-II+-Spieler der Rangliste des laufenden Sets an `day`. */
async function measureLadderRefOnDay(day) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*)::int as n, count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day = $2::date`,
      [set, day],
    );
    const { n, d2p } = q.rows[0];
    if (!n) return { missing: `Rangliste fehlt fuer ${day} (Set ${set})` };
    return { count: d2p, label: `Diamant-II+-Spieler in der Rangliste ${day} (Set ${set})` };
  } catch (err) {
    return refFailed(err);
  }
}

/** Ranglisten-Tage des laufenden Sets NACH `latest` und ihre Diamant-II+-Eintraege. */
async function measureLadderSince(latest) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(distinct day)::int as days, count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day > $2::date`,
      [set, latest],
    );
    return { latest, set, days: q.rows[0].days, d2plus: q.rows[0].d2p };
  } catch (err) {
    return refFailed(err);
  }
}

/** Diamant-II+-Spieler je Region und Tag (laufendes Set) fuer die Abdeckungs-Ausnahme. */
async function measureLadderByRegion(days) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select region, day::text as day, count(*)::int as n,
              count(*) filter (where ${await ladderD2PlusSql()})::int as d2p
         from tft_ladder_daily where set_number = $1 and day = any($2::date[])
        group by region, day`,
      [set, days],
    );
    return { set, rows: q.rows };
  } catch (err) {
    return refFailed(err);
  }
}

/**
 * Bezug im Fenster: bewertete Marktwert-Zeilen des laufenden Sets, angelegt seit
 * `since` — dasselbe rollierende Fenster wie die gezaehlten Zeilen. Die
 * snapshot_date-Grenze ist nur fuer den Index da: eine Zeile entsteht hoechstens
 * einen Tag nach ihrem snapshot_date (gemessen 06.12.2026 seit 01.10., Maximum 1).
 * Gemessen: die letzten 2 Tage von Set 18 = 219.016 Zeilen in 4,6 s.
 */
async function measureMarketvalueRatedSince(since, windowDays) {
  const why = refUnavailable();
  if (why) return { error: why };
  const set = readCurrentSet();
  try {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*)::int as c from tft_player_marketvalue_snapshots
        where rated and set_number = $1 and created_at >= $2::timestamptz
          and snapshot_date >= (($2::timestamptz at time zone 'UTC')::date - 2)`,
      [set, since],
    );
    return { count: q.rows[0].c, label: `bewertete Marktwerte in ${windowDays}d (Set ${set})` };
  } catch (err) {
    return refFailed(err);
  }
}

// ---------------------------------------------------------------- Prüfung

/**
 * Prüft einen Vertrag.
 *
 * `warn` = gelb: etwas weicht ab, ist aber kein Ausfall. Zaehlt nicht fuer den
 * Exit-Code und nicht fuer die Treiber-Warnung, bekommt aber eine Aufgabe
 * (eine Mail je neuem Grund, siehe contracts-alert.mjs).
 * @returns {{id: string, status: 'ok'|'warn'|'broken'|'error'|'skipped', detail: string}}
 */
export async function checkContract(c, ctx = {}) {
  return applyArming(c, applySetStartQuiet(c, await runCheck(c, ctx), ctx));
}

// --- Set-Start-Ruhe (04.12.2026) -------------------------------------------
// Nach einem Set-Start sind Listen tagelang gemessen leer: niemand ist Master,
// kein Marktwert, keine Lobbys, keine Patch-Gewinner. Das ist der richtige
// Stand, kein Ausfall — vorher liefen zehn Vertraege rot und legten Aufgaben
// an. Drei Formen, alle nur in den ersten N Tagen nach dem Set-Start
// (tft-set.json setStartDate), Notschalter CONTRACT_SET_START_QUIET=0:
//  - `setStartQuietDays`: rot/gelb → skipped, bis der Vertrag im neuen Set
//    einmal erfuellt war (metOnce, contracts-quiet.json neben der Status-Datei).
//  - `emptyField` + `emptyCountsDays` (Endpunkt): gemessen leere Ansichten
//    der Route-Spiegel zaehlen zu minEntries; die Frische bleibt scharf.
//  - `setStartQuietPaths` (http-status): nur diese Seiten ruhen, der Rest der
//    Seitenpruefung bleibt scharf.
// Die Obergrenze verhindert, dass ein toter Sammler ewig schweigt.

/**
 * Tag seit Set-Start fuer die Ruhe; null = keine Ruhe (Notschalter, kein
 * Startdatum, Datum in der Zukunft).
 */
export function setStartDay(env = process.env, days = () => daysSinceSetStart(REPO_ROOT)) {
  if (env.CONTRACT_SET_START_QUIET === '0') return null;
  const d = days();
  return Number.isInteger(d) && d >= 0 ? d : null;
}

/** Liegt `day` im Fenster der ersten `maxDays` Tage? */
export function inSetStartWindow(day, maxDays) {
  return Number.isInteger(day) && day >= 0 && Number(maxDays) > 0 && day <= Number(maxDays);
}

/**
 * Rot/gelb wird zur Set-Start-Ruhe, solange der Vertrag im neuen Set noch nie
 * erfuellt war. `error` (nicht pruefbar) bleibt: das ist kein Datenstand.
 */
export function applySetStartQuiet(c, res, { day = null, metOnce = false } = {}) {
  if (!c.setStartQuietDays || metOnce || !inSetStartWindow(day, c.setStartQuietDays)) return res;
  if (res.status !== 'broken' && res.status !== 'warn') return res;
  return {
    ...res,
    status: 'skipped',
    detail: `Set-Start-Ruhe (Tag ${day} von ${c.setStartQuietDays}, bis erstmals erfuellt) — waere ${res.status}: ${res.detail}`,
  };
}

/** Seiten, die gerade ruhen (`setStartQuietPaths`: Pfad → Tage). */
export function quietPathsFor(c, day) {
  return new Set(Object.entries(c.setStartQuietPaths || {})
    .filter(([, n]) => inSetStartWindow(day, n))
    .map(([path]) => path));
}

/** Gruene Laeufe in Folge, ab denen ein Vertrag im neuen Set als erfuellt gilt. */
export const QUIET_MET_STREAK = 2;

/**
 * Merk-Stand „im neuen Set erfuellt“: gilt nur fuer dasselbe Set, ein neues
 * Set beginnt leer. Erfuellt erst nach QUIET_MET_STREAK gruenen Laeufen in
 * Folge — ein einzelnes Gruen kann noch an Zeilen des Vorsets haengen
 * (04.12.2026: tft/ladder-daily zaehlte die Set-18-Zeilen vom 02.12.). Rot
 * (waehrend der Ruhe: skipped) setzt die Folge zurueck, error laesst sie stehen.
 * `results` sind die fertigen Ergebnisse dieses Laufs.
 */
export function nextQuietState(prev, set, contracts, results, at) {
  const same = prev && prev.set === set;
  const met = same && prev.met && typeof prev.met === 'object' ? { ...prev.met } : {};
  const streak = same && prev.streak && typeof prev.streak === 'object' ? { ...prev.streak } : {};
  const byId = new Map(results.map(x => [x.id, x]));
  for (const c of contracts) {
    if (!c.setStartQuietDays || met[c.id]) continue;
    const status = byId.get(c.id)?.status;
    if (status === 'ok') {
      streak[c.id] = (streak[c.id] || 0) + 1;
      if (streak[c.id] >= QUIET_MET_STREAK) { met[c.id] = at; delete streak[c.id]; }
    } else if (status === 'skipped' || status === 'broken' || status === 'warn') {
      delete streak[c.id];
    }
  }
  return { set, met, streak };
}

/** Set-Nummer fuer den Merk-Stand (tft-set.json), null ohne Datei. */
export function quietStateSet() {
  return readCurrentSet();
}

/**
 * Vertraege mit `"armed": false` laufen mit, zaehlen aber nie: jedes Ergebnis
 * wird zu skipped, der eigentliche Befund steht im Text. So laesst sich ein
 * neuer Vertrag gegen echte Daten beobachten, ohne dass er Alarm, Exit-Code
 * oder die Treiber-Warnung ausloest (patch-axis: scharf erst nach dem
 * Negativtest der Datenkorrektur).
 */
export function applyArming(c, res) {
  if (c.armed !== false) return res;
  return { ...res, status: 'skipped', detail: `nicht scharf (Beobachtung) — waere ${res.status}: ${res.detail}` };
}

async function runCheck(c, ctx = {}) {
  const r = (status, detail) => ({ id: c.id, owner: c.owner, status, detail });

  try {
    if (c.rowFilter != null) {
      rowFilterParts(c);   // wirft bei ungueltigem Filter → 'error'
      if (!rowFilterSupported(c)) {
        return r('error', 'rowFilter wird in diesem Pruefmodus nicht ausgewertet');
      }
    }
    if (dayAggregateParts(c) && !dayAggregatesSupported(c)) {   // wirft bei ungueltigem Feld → 'error'
      return r('error', 'minSum/minDistinct werden in diesem Pruefmodus nicht ausgewertet');
    }
    if (minRowsRefParts(c) && !minRowsRefSupported(c)) {   // wirft bei ungueltigem Feld → 'error'
      return r('error', 'minRowsRef wird in diesem Pruefmodus nicht ausgewertet');
    }
    if (c.type === 'mirror') return await checkMirror(c, r);
    if (c.type === 'file') return checkFile(c, r);
    if (c.type === 'endpoint') return await checkEndpoint(c, r, ctx);
    if (c.type === 'http-status') return await checkHttpStatus(c, r, ctx);
    if (c.type === 'coverage') return await checkCoverage(c, r);
    if (c.type === 'guide-coverage') return await checkGuideCoverage(c, r);
    if (c.type === 'comp-board-buttons') return await checkCompBoardButtons(c, r);
    if (c.type === 'live-standings') return await checkLiveStandings(c, r);
    if (c.type === 'anon-lockout') return await checkAnonLockout(c, r);
    if (c.type === 'set-axis') return await checkSetAxis(c, r);
    if (c.type === 'trait-style-axis') return await checkTraitStyleAxis(c, r);
    if (c.type === 'patch-axis') return await checkPatchAxis(c, r);
    if (c.type === 'lol-patch-shift') return await checkLolPatchShift(c, r);
    if (c.type === 'box-main') return await checkBoxMain(c, r);
    if (c.type === 'gh-workflow-fresh') return await checkGhWorkflowFresh(c, r);
    if (c.type === 'comp-catalog-days') return await checkCompCatalogDays(c, r);
    if (c.type === 'comp-coverage') return await checkCompCoverage(c, r);
    if (c.type === 'tls-cert') return await checkTlsCert(c, r);
    if (c.type === 'backup-file') return checkBackupFile(c, r);
    if (c.type === 'disk-free') return checkDiskFree(c, r);
    if (c.type === 'failed-units') return checkFailedUnits(c, r);
    if (c.type === 'unit-drift') return await checkUnitDrift(c, r, ctx);
    if (c.type === 'names-writer') return await checkNamesWriter(c, r);
    if (c.type === 'set-abschluss') return await checkSetAbschluss(c, r);

    if (c.backend === 'hetzner' && !isOnBox()) {
      return r('skipped', 'nur auf der Hetzner-Box prüfbar');
    }
    const isSupa = c.backend === 'supabase';

    // Reiner Bestandsvertrag ohne Datumsspalte (z.B. Pro-Roster-Grösse).
    if (c.totalRowsMin != null && !c.dateColumn) {
      const n = isSupa ? await supaCount(c.table) : await pgCountAll(c.table);
      return n >= c.totalRowsMin
        ? r('ok', `${n} Rows (min ${c.totalRowsMin})`)
        : r('broken', `nur ${n} Rows, erwartet mindestens ${c.totalRowsMin}`);
    }

    // Rollierendes Fenster auf einer Timestamp-Spalte (z.B. in 7d validiert).
    if (c.windowDays) {
      const since = new Date(Date.now() - c.windowDays * 86_400_000).toISOString();
      const n = isSupa
        ? await supaCount(c.table, `&${c.dateColumn}=gte.${since}`)
        : await (async () => {
            const pool = await hetznerPool();
            const q = await pool.query(
              `select count(*)::int as c from ${c.table} where ${c.dateColumn} >= $1`,
              [since],
            );
            return q.rows[0].c;
          })();
      // minRowsRef (06.12.2026): Mindestzahl aus demselben Fenster der Quelle.
      const ref = minRowsRefParts(c);
      const eff = ref
        ? effectiveMinRows(c.minRows, ref.factor, await measureMarketvalueRatedSince(since, c.windowDays))
        : { min: c.minRows, note: '' };
      return n >= eff.min
        ? r('ok', `${n} Rows in ${c.windowDays}d (min ${eff.min}${eff.note ? `, ${eff.note}` : ''})`)
        : r('broken', `nur ${n} Rows in ${c.windowDays}d, erwartet mindestens ${eff.min}${eff.note ? ` (${eff.note})` : ''}`);
    }

    // Lückenprüfung: fehlt in den letzten N Tagen ein Tag ganz? Die
    // Frischeprüfung unten sieht nur den neuesten Tag und übersieht Löcher in
    // der Historie — so blieb der komplett fehlende 27.07. unbemerkt, weil ein
    // abgebrochener Lauf keinen OnSuccess-Catchup auslöst.
    if (c.noGapsInDays) {
      const from = new Date(Date.now() - c.noGapsInDays * 86_400_000).toISOString().slice(0, 10);
      const upto = new Date(Date.now() - c.maxLagDays * 86_400_000).toISOString().slice(0, 10);
      const present = new Set(
        isSupa
          ? (await supaDistinctDays(c.table, c.dateColumn, from)).map(d => d.slice(0, 10))
          : (await pgDistinctDays(c.table, c.dateColumn, from)).map(d => d.slice(0, 10)),
      );
      // Bewusst akzeptierte Lücken (Daten nicht mehr nachziehbar) zählen nicht
      // als Bruch — ein dauerhaft roter Vertrag wird ignoriert und schützt dann
      // gar nichts mehr. Sie laufen automatisch aus dem Fenster.
      const accepted = new Set(c.knownGaps || []);
      const missing = [];
      for (let t = Date.parse(from); t <= Date.parse(upto); t += 86_400_000) {
        const day = new Date(t).toISOString().slice(0, 10);
        if (!present.has(day) && !accepted.has(day)) missing.push(day);
      }
      const stillAccepted = [...accepted].filter(d => d >= from && d <= upto);
      const suffix = stillAccepted.length ? ` (akzeptiert: ${stillAccepted.join(', ')})` : '';
      return missing.length === 0
        ? r('ok', `keine neuen Lücken in ${c.noGapsInDays}d${suffix}`)
        : r('broken', `fehlende Tage: ${missing.join(', ')}${suffix}`);
    }

    // Standard: Frische am neuesten Tag, Volumen am letzten ABGESCHLOSSENEN.
    //
    // Befund B (2026-08-18): beides am selben Tag zu messen war falsch. Der
    // neueste Tag ist im Normalbetrieb der, der gerade geschrieben wird —
    // marketvalue/hetzner-snapshots läuft über >24h, der Daily-Crawl über
    // Stunden. Die Zeile zählt dann einen Bruchteil und meldet Bruch, obwohl
    // nichts kaputt ist; oder minRows wurde auf den Teilstand heruntergesetzt
    // und der Vertrag prüft faktisch nichts mehr. Frische gehört an den
    // neuesten Tag, Volumen an den letzten fertigen.
    const cutoff = today();   // JS-UTC, dieselbe Definition wie beim Lag
    const rf = rowFilterParts(c);
    const what = c.rowFilter ? `${c.table} (${c.rowFilter.column}=${c.rowFilter.eq})` : c.table;
    const latest = isSupa
      ? await supaMaxDate(c.table, c.dateColumn, rf.supa)
      : await pgMaxDate(c.table, c.dateColumn, rf.pg);
    if (!latest) return r('broken', `${what} ist leer`);

    const lag = daysBetween(cutoff, latest);
    // minRowsRef (06.12.2026): am Set-Start ruht die Frische, solange die
    // Rangliste seit dem neuesten Tag niemanden gelistet hat, den es zu
    // bewerten gaebe (freshnessPause).
    const ref = minRowsRefParts(c);
    let pauseNote = '';
    if (lag > c.maxLagDays) {
      const pause = ref ? freshnessPause(await measureLadderSince(latest)) : null;
      if (!pause?.paused) {
        return r('broken', `letzter Tag ${latest} ist ${lag}d alt, erlaubt sind ${c.maxLagDays}d${pause?.note ? ` (${pause.note})` : ''}`);
      }
      pauseNote = `; ${pause.note}`;
    }

    // Ist `latest` schon der laufende Tag, brauchen wir den Tag davor. Damit
    // sind mindestens zwei Tage Historie nötig; liegt nur der laufende Tag
    // vor, sagen wir das laut, statt einen Teilstand als Vollstand zu werten.
    const countDay = latest < cutoff
      ? latest
      : isSupa
        ? await supaMaxDateBefore(c.table, c.dateColumn, cutoff, rf.supa)
        : await pgMaxDateBefore(c.table, c.dateColumn, cutoff, rf.pg);
    if (!countDay) {
      return r('broken', `${what} hat nur den laufenden Tag ${latest}, kein abgeschlossener Tag zum Zählen`);
    }

    // Bei Timestamp-Spalten trifft `eq.<Datum>` nur exakt Mitternacht und
    // zählt deshalb fast immer 0. Der ganze Tag ist ein Halb-offenes Intervall.
    const dayFilter = c.dateType === 'timestamp'
      ? `&${c.dateColumn}=gte.${countDay}T00:00:00&${c.dateColumn}=lt.`
        + `${new Date(Date.parse(countDay) + 86_400_000).toISOString().slice(0, 10)}T00:00:00`
      : `&${c.dateColumn}=eq.${countDay}`;

    const n = isSupa
      ? await supaCount(c.table, dayFilter + rf.supa)
      : await pgCountOnDay(c.table, c.dateColumn, countDay, rf.pg);
    const where = countDay === latest ? countDay : `${countDay} (neuester Tag: ${latest})`;
    // Bezug am selben Tag, den der Vertrag zaehlt (Ranglisten-Tag X gehoert zu
    // Marktwert-Tag X), immer aus Hetzner — auch beim Supabase-Spiegel.
    const eff = ref
      ? effectiveMinRows(c.minRows, ref.factor, await measureLadderRefOnDay(countDay))
      : { min: c.minRows, note: '' };
    const vol = dayVolumeVerdict({ where, n, eff, lag, extra: pauseNote });
    if (vol.status !== 'ok') return r(vol.status, vol.detail);
    const agg = dayAggregateParts(c);
    if (agg) {
      const got = await supaPgDayAggregates(c.table, c.dateColumn, countDay, agg, rf.pg);
      const ev = evaluateDayAggregates(agg, got);
      return ev.ok
        ? r('ok', `${where}: ${n} Rows, ${ev.detail}, Lag ${lag}d${pauseNote}`)
        : r('broken', `${where}: ${ev.detail}`);
    }
    return r(vol.status, vol.detail);
  } catch (err) {
    // Ein gescheiterter Check ist NICHT grün — sonst hätten wir Silent Success
    // an genau der Stelle, die Silent Success verhindern soll.
    return r('error', err.message);
  }
}

/**
 * PostgREST-Pfade der Set-Achsen-Pruefung (Supabase). Beide Fragen sind
 * Existenzfragen — gibt es Zeilen im aktuellen Set, gibt es Zeilen ohne Set —
 * und werden mit `limit` beantwortet statt mit count=exact. Gemessen 23.11.2026
 * auf tft_player_marketvalue_snapshots (5 Mio Zeilen): count(*) im Set 27,8 s,
 * `set_number is null` 23,2 s, beides ueber dem 20-s-Abbruch von supaGet; seit
 * 20.11. war der Vertrag deshalb nur noch „nicht pruefbar“.
 *
 * `"byRegion": true` stellt die aktiven Regionen davor. Die Indizes der Tabelle
 * beginnen mit region; ohne sie liest `is null` den ganzen Index (23,2 s), mit
 * ihr 17 ms. Zeilen inaktiver Regionen prueft der Vertrag dann nicht mehr.
 */
export function setAxisQueries(c, set) {
  const col = c.setColumn || 'set_number';
  const need = Math.max(1, c.minRows ?? 1);
  const scope = c.byRegion ? `&region=in.(${ACTIVE_REGIONS.join(',')})` : '';
  return {
    need,
    current: `${c.table}?select=${col}${scope}&${col}=eq.${set}&limit=${need}`,
    nulls: `${c.table}?select=${col}${scope}&${col}=is.null&limit=1`,
  };
}

/**
 * Set-Achsen-Vertrag: traegt die Tabelle ueberhaupt eine Set-Spalte, ist sie
 * vollstaendig gefuellt, und stehen dort Zeilen des laufenden Sets?
 *
 * Warum das existiert: bis 2026-08-27 hatten tft_player_marketvalue_snapshots
 * und tft_public_comps keine Set-Spalte. Jeder Leser nahm die neueste Zeile,
 * egal aus welchem Set — auf der Spielerseite standen deshalb nach dem
 * Set-18-Start weiter die 510 Spiele aus Set 17. Kein Waechter sah das, weil
 * alle bestehenden Vertraege nur Frische und Zeilenzahl pruefen, und beides
 * war gruen.
 *
 * `minRows` bewusst klein (Existenz, nicht Menge): unmittelbar nach einem
 * Set-Start ist die neue Population noch im Aufbau. Ueber die Menge wachen die
 * Frische-Vertraege derselben Tabelle.
 */
async function checkSetAxis(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (c.backend === 'hetzner' && !isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');

  const col = c.setColumn || 'set_number';
  const minRows = c.minRows ?? 1;
  let current, nulls;
  let exact = true;
  if (c.backend === 'supabase') {
    const q = setAxisQueries(c, set);
    current = (await (await supaGet(q.current)).json()).length;
    nulls = (await (await supaGet(q.nulls)).json()).length;
    exact = false;
  } else {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*) filter (where ${col} = $1)::int as cur,
              count(*) filter (where ${col} is null)::int as nul
         from ${c.table}`,
      [set],
    );
    current = q.rows[0].cur; nulls = q.rows[0].nul;
  }

  if (nulls > 0) {
    return r('broken', `${exact ? nulls : 'Mindestens 1'} Zeilen ohne ${col} — ein Leser mit Set-Filter uebersieht sie, einer ohne mischt sie ein`);
  }
  if (current < minRows) {
    return r('broken', `keine Zeilen fuer Set ${set} (min ${minRows}) — die Seite zeigt Daten des Vorsets oder nichts`);
  }
  return r('ok', `${exact || current === 0 ? current : `Mindestens ${current}`} Zeilen im Set ${set}, 0 ohne ${col}`);
}

/**
 * Vertrag trait-style-axis: zaehlt Riot die Trait-Stufen noch so, wie
 * app/lib/tft-trait-style.ts sie uebersetzt?
 *
 * Riot (Match-V1 traits[].style) und das Bundle (CommunityDragon tiers[].style)
 * nummerieren verschieden, und Riots Doku ist veraltet — die Riot-Reihe ist nur
 * gemessen (27.10.2026). Nummeriert Riot zu einem neuen Set still um, faerben
 * Spielverlauf und Spiel-Detail falsch, der Explorer zaehlt „Bronze“ falsch
 * und classifyComp waehlt den Haupt-Trait nach style. Kein Test sieht das,
 * weil es nur in echten Spielen steht.
 *
 * Je aktivem Trait: Riot-style gegen den Bundle-Stil derselben Stufe
 * (tiers[tier_current - 1].style). `expected` sind die Paare Riot → Bundle aus
 * dem Vertrag; tft-trait-style.test.mjs prueft, dass sie zu den Uebersetzern
 * passen. Traits ohne Stufen im Bundle (Eclipse, Riot 6) zaehlen nicht mit.
 *
 * @param {{ rows: {name: string, tier: number, style: number, n: number}[],
 *   tiersOf: (name: string) => number[] | undefined,
 *   expected: Record<string, number>, minShare?: number, minRows?: number }} o
 * @returns {{ status: 'ok'|'warn'|'broken', detail: string }}
 */
export function evaluateTraitStyleAxis({ rows, tiersOf, expected, minShare = 0.99, minRows = 500 }) {
  let total = 0;
  let match = 0;
  let unknownTraits = 0;
  const bad = new Map();
  for (const { name, tier, style, n } of rows) {
    if (!(tier > 0)) continue;
    const tiers = tiersOf(name);
    if (tiers === undefined) { unknownTraits += n; continue; }
    if (tiers.length === 0) continue;
    const bundle = tiers[tier - 1];
    total += n;
    if (bundle != null && expected[String(style)] === bundle) { match += n; continue; }
    const k = `Riot ${style} → Bundle ${bundle ?? 'keine Stufe'}`;
    bad.set(k, (bad.get(k) ?? 0) + n);
  }
  const extra = unknownTraits ? `, ${unknownTraits} ohne Bundle-Eintrag` : '';
  if (total < minRows) {
    return { status: 'warn', detail: `nur ${total} aktive Traits in der Stichprobe (min ${minRows})${extra}` };
  }
  const share = match / total;
  const pct = (share * 100).toFixed(2).replace('.', ',');
  if (share >= minShare) return { status: 'ok', detail: `${match}/${total} = ${pct} % wie erwartet${extra}` };
  const worst = [...bad].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v}×`).join('; ');
  return {
    status: 'broken',
    detail: `nur ${pct} % wie erwartet (min ${(minShare * 100).toFixed(0)} %) — ${worst}${extra}. `
      + 'Riot zaehlt die Stufen anders: traitTierFromRiot in app/lib/tft-trait-style.ts und die Paare im Vertrag anpassen',
  };
}

async function checkTraitStyleAxis(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (!c.expected || Object.keys(c.expected).length === 0) return r('error', 'Vertrag ohne erwartete Paare (expected)');
  const file = resolve(REPO_ROOT, 'public', `tft-assets-${set}.json`);
  if (!existsSync(file)) return r('error', `public/tft-assets-${set}.json fehlt — ohne Bundle des laufenden Sets nichts zu vergleichen`);
  const traits = JSON.parse(readFileSync(file, 'utf8')).traits ?? {};
  const pct = Number(c.samplePercent ?? 0.2);
  if (!(pct > 0 && pct <= 100)) return r('error', `samplePercent ungueltig: ${c.samplePercent}`);
  const since = Date.now() - (c.lookbackDays ?? 2) * 86_400_000;
  const pool = await hetznerPool();
  const q = await pool.query(
    `select t->>'name' as name, (t->>'tier_current')::int as tier, (t->>'style')::int as style, count(*)::int as n
       from (select traits from tft_player_match_cache tablesample system (${pct})
              where set_number = $1 and game_datetime >= $2) m,
            jsonb_array_elements(m.traits) t
      where (t->>'tier_current')::int > 0
      group by 1, 2, 3`,
    [set, since],
  );
  const res = evaluateTraitStyleAxis({
    rows: q.rows,
    tiersOf: (name) => traits[name] ? (traits[name].tiers ?? []).map((x) => x.style) : undefined,
    expected: c.expected,
    minShare: c.minShare,
    minRows: c.minRows,
  });
  return r(res.status, `Set ${set}, ${c.lookbackDays ?? 2} Tage: ${res.detail}`);
}

/**
 * Vertrag comp-catalog-days (Comp-Katalog Phase 3, Migration 0102): ist ein
 * Crawl-Tag ein Katalog-Tag, muessen alle Regionen des Tages markiert
 * sein (crawl_meta.catalog_id) und ihre Comp-Zeilen Perfekt-Zaehler tragen.
 * Eine unmarkierte Region (klassischer Wiederholungslauf) faellt aus jedem
 * Katalog-Vergleich zum Vorpatch heraus (p_assign) → rot seit 09.12.2026
 * (vorher gelb; der Tag verschwand so still aus Rising). Eine markierte
 * Region ohne einen einzigen Perfekt-Zaehler heisst: der Sammler bewertet
 * nichts, der Schalter „Perfekt getroffen“ verschwindet → rot. Ohne
 * Katalog-Tag (Schalter aus, Anlauf des ersten Patches eines Sets) gruen — ausser
 * der Schalter gilt fuer den Patch des Tages und es gaebe einen Katalog
 * (`expected`, catalogDayRule): dann ist der Start ausgeblieben → rot.
 *
 * @param {{ day: string|null, metaRows: {region: string, catalog_id: unknown}[],
 *   perfectByRegion: Map<string, number>,
 *   expected?: { patch: string, priorDays: number } | null }} o
 * @returns {{ status: 'ok'|'warn'|'broken'|'skipped', detail: string }}
 */
export function evaluateCompCatalogDays({ day, metaRows, perfectByRegion, expected = null }) {
  if (!day) return { status: 'skipped', detail: 'kein Crawl-Tag im laufenden Set' };
  // crawl_meta hat je Region×Tag eine Zeile je Rang; die Datenbank wertet
  // bool_or aus (get_tft_comp_marked_days), hier genauso.
  const markedOf = new Map();
  for (const m of metaRows) markedOf.set(m.region, (markedOf.get(m.region) ?? false) || m.catalog_id != null);
  const marked = [...markedOf].filter(([, v]) => v).map(([k]) => k).sort();
  const unmarked = [...markedOf].filter(([, v]) => !v).map(([k]) => k).sort();
  if (marked.length === 0 && expected) {
    return { status: 'broken', detail: `${day}: Katalog-Tag erwartet (Patch ${expected.patch}, ${expected.priorDays} fruehere Tage, Schalter an), aber alle ${unmarked.length} Regionen klassisch gezaehlt — Journal metastats-daily-crawl auf [comp-catalog] pruefen` };
  }
  if (marked.length === 0) return { status: 'ok', detail: `${day}: noch kein Katalog-Tag (${unmarked.length} Regionen klassisch gezaehlt)` };
  const noPerfect = marked.filter(rg => !((perfectByRegion.get(rg) ?? 0) > 0));
  if (noPerfect.length > 0) {
    return { status: 'broken', detail: `${day} Katalog-Tag, aber ohne Perfekt-Zaehler: ${noPerfect.join(', ')}` };
  }
  // Gemischter Tag (User 09.12.2026: rot statt gelb): die klassisch gezaehlten
  // Regionen verlieren ~10 % ihrer Bretter, und Rising/Vorpatch-Vergleich
  // nehmen den Tag gar nicht (mode 'none'). Nachzaehlen: recount-comp-day.mjs.
  if (unmarked.length > 0) {
    return { status: 'broken', detail: `${day} gemischt gezaehlt, klassisch: ${unmarked.join(', ')} — mit scripts/recount-comp-day.mjs nachzaehlen` };
  }
  return { status: 'ok', detail: `${day} Katalog-Tag: ${marked.length} Regionen markiert, Perfekt-Zaehler in allen` };
}

/**
 * Mehrere Tage (die letzten `lookbackDays`, Vorfall 09.12.2026: geprueft wurde
 * nur der neueste Tag, ein gemischter Vortag blieb unbemerkt). Schlechtester
 * Stand gewinnt; im Text nur die Tage, die nicht gruen sind (sonst der neueste).
 * @param {{ day: string, metaRows: object[], perfectByRegion: Map<string, number>, expected?: object|null }[]} days
 */
export function evaluateCompCatalogWindow(days) {
  if (!days.length) return { status: 'skipped', detail: 'kein Crawl-Tag im laufenden Set' };
  const rank = { ok: 0, skipped: 0, warn: 1, broken: 2 };
  const res = days.map(d => evaluateCompCatalogDays(d));
  const worst = res.reduce((a, b) => (rank[b.status] > rank[a.status] ? b : a));
  if (worst.status === 'ok' || worst.status === 'skipped') return res[0];
  return { status: worst.status, detail: res.filter(x => x.status === 'warn' || x.status === 'broken').map(x => x.detail).join(' | ') };
}

async function checkCompCatalogDays(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (c.backend !== 'supabase') return r('error', 'comp-catalog-days prueft nur Supabase');
  const newest = await supaMaxDate('tft_daily_crawl_meta', 'day', `&set_number=eq.${set}`);
  if (!newest) return r('skipped', 'kein Crawl-Tag im laufenden Set');
  // Die letzten N Tage aus einer Abfrage (Tag × Region × Rang ≈ 150 Zeilen je Tag).
  const lookback = Math.max(1, Number(c.lookbackDays ?? 3));
  const from = new Date(Date.parse(`${newest}T00:00:00Z`) - (lookback - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = await (await supaGet(
    `tft_daily_crawl_meta?select=day,region,catalog_id,patch&set_number=eq.${set}&day=gte.${from}&day=lte.${newest}&limit=5000`,
  )).json();
  const byDay = new Map();
  for (const m of rows) {
    const d = String(m.day).slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(m);
  }
  const days = [];
  for (const day of [...byDay.keys()].sort().reverse()) {
    const metaRows = byDay.get(day);
    const marked = [...new Set(metaRows.filter(m => m.catalog_id != null).map(m => m.region))];
    const perfectByRegion = new Map();
    // Perfekt-Zaehler nur fuer den neuesten Tag (15 Abfragen statt 45); die
    // Zaehlart prueft jeder Tag.
    if (day === newest) {
      for (const rg of marked) {
        if (!/^[a-z0-9]+$/.test(rg)) throw new Error(`Region ungueltig: ${JSON.stringify(rg)}`);
        perfectByRegion.set(rg, await supaCount('tft_daily_comp_stats',
          `&set_number=eq.${set}&day=eq.${day}&region=eq.${rg}&perfect_games=not.is.null`));
      }
    } else {
      for (const rg of marked) perfectByRegion.set(rg, 1);
    }
    const expected = marked.length === 0 ? await catalogDayExpected(set, day, metaRows) : null;
    days.push({ day, metaRows, perfectByRegion, expected });
  }
  const res = evaluateCompCatalogWindow(days);
  return r(res.status, res.detail);
}

// Haette der Tag je Brett gezaehlt werden muessen? Dieselbe Regel wie der
// Treiber: Schalter (Env dieses Dienstes = Env des Sammlers) fuer den Patch des
// Tages und catalogDayRule (Anlauf vorbei oder Katalog der vorigen Patch-Familie;
// decideDay zaehlt dieselben Tage aus tft_daily_crawl_meta).
async function catalogDayExpected(set, day, metaRows) {
  const counts = new Map();
  for (const m of metaRows) if (m.patch) counts.set(m.patch, (counts.get(m.patch) ?? 0) + 1);
  const patch = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  const collect = catalogCollectOn({
    collect: process.env.COMP_CATALOG_COLLECT,
    fromPatch: process.env.COMP_CATALOG_COLLECT_FROM_PATCH,
    patch,
  });
  if (!collect.on) return null;
  const family = patchFamily(patch);
  if (!/^\d+\.\d+$/.test(family)) return null;
  // Neueste 1000 Zeilen reichen: ein Tag hat Regionen × Raenge ≈ 150 Zeilen.
  const rows = await (await supaGet(
    `tft_daily_crawl_meta?select=day,patch&set_number=eq.${set}&day=lt.${day}&patch=like.${family}*&order=day.desc&limit=1000`,
  )).json();
  const days = rows.filter(x => patchFamily(x.patch) === family).map(x => String(x.day).slice(0, 10));
  const priorDays = new Set(days).size;
  const famStart = days.reduce((a, b) => (b < a ? b : a), day);
  const head = (await (await supaGet(
    `tft_comp_catalog?select=scope,patch,rules_version&set_number=eq.${set}&scope=eq.day&day=lt.${famStart}&order=day.desc,catalog_id.desc&limit=1`,
  )).json())[0];
  const prev = head ? { scope: head.scope, family: head.patch, rulesVersion: head.rules_version } : null;
  return catalogDayRule({ family, priorDays, prev }) === 'warmup' ? null : { patch, priorDays };
}

/**
 * Vertrag comp-coverage (User 02.12.2026: jedes Spiel zaehlt in seiner Comp): je
 * markierter Region der letzten Katalog-Tage muessen die Comp-Zeilen so viele
 * Spiele tragen wie Bretter gezaehlt wurden (± 0,5 %), und der Schnitt ueber alle
 * muss 4,50 sein — sonst faellt irgendwo etwas aus der Summe, und zwar nicht
 * zufaellig. Der Anteil unfertiger Bretter (rest_boards, 0130) zeigt, ob der
 * Katalog noch zum Patch passt: ueber `restWarnPct` gelb.
 *
 * @param {{ regions: { region: string, day: string, boards: number, games: number, sumPlacement: number, rest: number|null }[],
 *   tolPct?: number, avgTol?: number, restWarnPct?: number }} o
 * @returns {{ status: 'ok'|'warn'|'broken', detail: string }}
 */
export function evaluateCompCoverage({ regions, tolPct = 0.5, avgTol = 0.02, restWarnPct = 5 }) {
  const rows = (regions || []).filter(x => x.boards > 0);
  if (rows.length === 0) return { status: 'ok', detail: 'noch kein Katalog-Tag' };
  const sum = k => rows.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : 0);
  const boards = sum('boards');
  const games = sum('games');
  const avg = games > 0 ? sum('sumPlacement') / games : 0;
  const days = [...new Set(rows.map(x => x.day))].sort();
  const span = days.length > 1 ? `${days[0]}…${days[days.length - 1]}` : days[0];
  const head = `${span}: ${games} von ${boards} Brettern in Comps (${pct(games, boards).toFixed(2)} %), Schnitt ${avg.toFixed(3)}`;
  const off = rows.filter(x => Math.abs(pct(x.games, x.boards) - 100) > tolPct)
    .sort((a, b) => Math.abs(pct(b.games, b.boards) - 100) - Math.abs(pct(a.games, a.boards) - 100));
  if (off.length > 0) {
    return { status: 'broken', detail: `${head} — ausserhalb ${100 - tolPct}–${100 + tolPct} %: ${off.slice(0, 5).map(x => `${x.region} ${x.day} ${pct(x.games, x.boards).toFixed(2)} %`).join(', ')}${off.length > 5 ? ` (+${off.length - 5})` : ''}` };
  }
  if (Math.abs(avg - 4.5) > avgTol) return { status: 'broken', detail: `${head} — erwartet 4,50 ± ${avgTol}` };
  const known = rows.filter(x => x.rest != null);
  const restPct = known.length > 0 ? pct(known.reduce((s, x) => s + x.rest, 0), known.reduce((s, x) => s + x.boards, 0)) : null;
  if (restPct != null && restPct > restWarnPct) {
    return { status: 'warn', detail: `${head}; ${restPct.toFixed(2)} % unfertige Bretter (Grenze ${restWarnPct} %) — passt der Katalog noch zum Patch?` };
  }
  return { status: 'ok', detail: `${head}${restPct != null ? `, ${restPct.toFixed(2)} % unfertige Bretter` : ''}` };
}

async function checkCompCoverage(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  const { supabasePgUrl, supabaseClientOptions, guardPgClient } = await import('./pg-url.mjs');
  const { default: pg } = await import('pg');
  // Grenzen auf unserer Seite (pg-url.mjs); 60 s = set local unten.
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: supabasePgUrl(process.env),
    statementMs: 60_000,
    queryMs: 75_000,
    application_name: 'contract-comp-coverage',
  })), { label: 'comp-coverage' });
  await client.connect();
  try {
    await client.query('begin transaction read only');
    await client.query(`set local statement_timeout = '60s'`);
    // to_jsonb statt Spaltenname: rest_boards kam erst mit 0130.
    const meta = (await client.query(
      `select region, day::text as day, sum(participants)::bigint as boards, sum((to_jsonb(m)->>'rest_boards')::bigint)::bigint as rest
         from tft_daily_crawl_meta m
        where set_number = $1 and bucket <> 'pro_pool'
          and day in (select distinct day from tft_daily_crawl_meta where set_number = $1 and catalog_id is not null order by day desc limit $2)
        group by region, day
       having bool_or(catalog_id is not null)`, [set, c.days ?? 2])).rows;
    const days = [...new Set(meta.map(x => x.day))];
    const sums = days.length === 0 ? [] : (await client.query(
      `select region, day::text as day, sum(games)::bigint as games, sum(sum_placement)::bigint as sum_placement
         from tft_daily_comp_stats
        where set_number = $1 and day = any($2::date[]) and bucket <> 'pro_pool'
        group by region, day`, [set, days])).rows;
    const byKey = new Map(sums.map(x => [`${x.region}|${x.day}`, x]));
    const res = evaluateCompCoverage({
      regions: meta.map(m => {
        const s = byKey.get(`${m.region}|${m.day}`);
        return { region: m.region, day: m.day, boards: Number(m.boards), games: Number(s?.games ?? 0), sumPlacement: Number(s?.sum_placement ?? 0), rest: m.rest == null ? null : Number(m.rest) };
      }),
      tolPct: c.tolPct, avgTol: c.avgTol, restWarnPct: c.restWarnPct,
    });
    return r(res.status, res.detail);
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

/**
 * Laufendes Set aus der Single Source of Truth. Bewusst ohne den
 * tft-assets.json-Notnagel aus scripts/lib/current-set.mjs: ein Vertrag, der
 * sich auf eine Ersatzquelle stuetzt, meldet im Zweifel gruen fuer das falsche
 * Set. Hier ist "weiss ich nicht" das ehrlichere Ergebnis.
 * Gibt null zurueck, wenn die Datei fehlt oder keine Nummer enthaelt.
 */
function readCurrentSet() {
  const setPath = resolve(REPO_ROOT, 'public', 'tft-set.json');
  if (!existsSync(setPath)) return null;
  let json;
  try {
    json = JSON.parse(readFileSync(setPath, 'utf8'));
  } catch {
    return null;
  }
  const set = Number(json.setNumber ?? json.currentSet?.number ?? json.set ?? json.current);
  return Number.isFinite(set) ? set : null;
}

/** public/tft-set.json als Ganzes (Terminplan patchStarts/patchCuts), sonst null. */
function readSetMeta() {
  try {
    return JSON.parse(readFileSync(resolve(REPO_ROOT, 'public', 'tft-set.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Kalendertag + n, beides YYYY-MM-DD (UTC). */
function shiftDay(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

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

async function checkPatchAxis(c, r) {
  const meta = readSetMeta();
  const set = readCurrentSet();
  if (!meta || set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');

  // Dynamisch: ein kaputter Helfer kippt nur diesen Vertrag, nicht die Treiber,
  // die contracts.mjs fuer ihre eigenen Vertraege laden.
  const [{ patchForDay, addDays }, { currentWindowDay }, pgLimits] = await Promise.all([
    import('./tft-patch-day.mjs'), import('./tft-crawl-window.mjs'), import('./pg-url.mjs'),
  ]);
  const { supabasePgUrl } = pgLimits;
  const relabel = await import('./tft-patch-relabel.mjs').catch(() => null);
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

// ---------------------------------------------------------------- LoL-Verschiebung

/**
 * Vertrag lol-patch-shift: ging der LoL-Patch, der zum TFT-Patch gehoert,
 * an demselben Fenstertag live, den der Terminplan fuer TFT nennt? TFT und LoL
 * patchen gemeinsam; zeigen die EUW-Ranglistenspiele der Box den LoL-Patch
 * einen Tag frueher oder spaeter in der Mehrheit, stimmt vermutlich der
 * Terminplan nicht — dann waeren alle Patch-Namen ab dort verschoben.
 *
 * Nur Warnung: die LoL-Stichprobe ist klein und schwankt (seit 20.09. deutlich
 * weniger Spiele). Ein Tag unter `minMatchesPerDay` gilt als unvollstaendig,
 * dann ist das Ergebnis "unbekannt", nicht gruen. Mehrheit statt erstem
 * Auftauchen: einzelne Spiele am Rand des Fensters sollen nichts ausloesen.
 */
const LOL_PATCH_SQL = `select ((game_creation at time zone 'UTC') - interval '5 hours')::date::text as day,
       patch_major || '.' || patch_minor as patch,
       count(distinct match_id)::int as matches
  from lol_match_participant_raw
 where region = $1 and queue_id = $2
   and game_creation >= ($3::date + interval '5 hours') at time zone 'UTC'
   and game_creation < ($4::date + interval '5 hours') at time zone 'UTC'
 group by 1, 2`;

/**
 * Reine Auswertung eines Patchstarts (ohne DB, testbar).
 * start: { patch, from_day }, lol: LoL-Patch (z.B. '16.19'),
 * rows: [{ day, patch, matches }] fuer Vortag bis lastDay.
 * Gibt { state: 'ok'|'warn'|'unknown', text } zurueck.
 */
export function evaluateLolPatchShift({ start, lol, rows, lastDay, minMatchesPerDay = 300, minShare = 0.5 }) {
  const byDay = new Map();
  for (const x of rows) {
    const d = String(x.day).slice(0, 10);
    const e = byDay.get(d) ?? { total: 0, hit: 0 };
    const m = Number(x.matches) || 0;
    e.total += m;
    if (String(x.patch) === lol) e.hit += m;
    byDay.set(d, e);
  }
  const info = (d) => {
    const e = byDay.get(d) ?? { total: 0, hit: 0 };
    return { ...e, complete: e.total >= minMatchesPerDay, share: e.total ? e.hit / e.total : 0 };
  };
  const pct = (s) => `${Math.round(s * 100)} %`;
  const label = `${start.patch} (LoL ${lol})`;
  const goLive = start.from_day;
  const prev = shiftDay(goLive, -1);

  const p = info(prev);
  if (!p.complete) return { state: 'unknown', text: `${label}: Vortag ${prev} unvollstaendig (${p.total} Spiele)` };
  if (p.share >= minShare) {
    return { state: 'warn', text: `${label}: LoL-Patch schon am ${prev} in der Mehrheit (${pct(p.share)}), TFT-Go-live laut Terminplan erst ${goLive}` };
  }
  const g = info(goLive);
  if (!g.complete) return { state: 'unknown', text: `${label}: Go-live-Tag ${goLive} unvollstaendig (${g.total} Spiele)` };
  if (g.share >= minShare) return { state: 'ok', text: `${label}: ab ${goLive} in der Mehrheit (${pct(g.share)}), wie im Terminplan` };
  for (let d = shiftDay(goLive, 1); d <= lastDay; d = shiftDay(d, 1)) {
    const x = info(d);
    if (x.complete && x.share >= minShare) {
      return { state: 'warn', text: `${label}: erst am ${d} in der Mehrheit (${pct(x.share)}), TFT-Go-live laut Terminplan ${goLive} (dort ${pct(g.share)})` };
    }
  }
  return { state: 'warn', text: `${label}: am TFT-Go-live ${goLive} nur ${pct(g.share)}, bis ${lastDay} keine Mehrheit` };
}

/** Mehrere Patchstarts zu einem Vertragsergebnis. */
export function combineLolPatchShift(parts) {
  const warn = parts.filter((x) => x.state === 'warn');
  if (warn.length) return { status: 'warn', detail: warn.map((x) => x.text).join('; ') };
  const text = parts.map((x) => x.text).join('; ');
  if (parts.some((x) => x.state === 'ok')) return { status: 'ok', detail: text };
  return { status: 'skipped', detail: `keine Daten — ${text}` };
}

async function checkLolPatchShift(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  const meta = readSetMeta();
  const set = readCurrentSet();
  if (!meta || set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  const [{ startsFor, lolPatchFor, addDays }, { currentWindowDay }] = await Promise.all([
    import('./tft-patch-day.mjs'), import('./tft-crawl-window.mjs'),
  ]);

  // Nur abgeschlossene Fenstertage. 10 Tage reichen fuer die Entscheidung
  // (spaetestens Go-live + 3) mit Puffer fuer ausgefallene Laeufe, ohne dass zwei
  // Patchstarts (Abstand 14 Tage) gleichzeitig im Fenster liegen — sonst
  // verdeckte eine offene Warnung die naechste mit demselben Grundmuster.
  const lookback = c.lookbackDays ?? 10;
  const cwd = currentWindowDay(new Date());
  const lastDone = addDays(cwd, -1);
  const earliest = addDays(cwd, -lookback);
  const starts = [...startsFor(meta, set), ...startsFor(meta, set + 1)]
    .filter((s) => s.from_day >= earliest && s.from_day <= lastDone);
  if (!starts.length) return r('ok', `kein TFT-Patchstart zwischen ${earliest} und ${lastDone} — nichts zu vergleichen`);

  const pool = await hetznerPool();
  const parts = [];
  for (const s of starts) {
    const lol = lolPatchFor(s.patch);
    if (!lol) { parts.push({ state: 'unknown', text: `${s.patch}: kein LoL-Gegenstueck bekannt` }); continue; }
    const plus3 = addDays(s.from_day, 3);
    const lastDay = plus3 < lastDone ? plus3 : lastDone;
    const q = await pool.query(LOL_PATCH_SQL, [c.region ?? 'euw1', c.queueId ?? 420, addDays(s.from_day, -1), addDays(lastDay, 1)]);
    parts.push(evaluateLolPatchShift({
      start: s, lol, rows: q.rows, lastDay,
      minMatchesPerDay: c.minMatchesPerDay ?? 300, minShare: c.minShare ?? 0.5,
    }));
  }
  const res = combineLolPatchShift(parts);
  return r(res.status, res.detail);
}

// ---------------------------------------------------------------- Box-Stand

/**
 * Vertrag box-main: laeuft auf der Box der Code von main? Ein Deploy, der
 * scheitert oder nie angestossen wird, faellt sonst erst auf, wenn ein Fix
 * "live" ist und nichts bewirkt.
 *
 * Bot-Commits (pro-teams.json, metatft-Dateien) loesen bewusst keinen Deploy
 * aus (Pfadfilter in deploy-hetzner.yml), die Box steht dann zu Recht hinter
 * main. Gezaehlt werden deshalb nur Dateien in den Deploy-Pfaden; die Liste
 * kommt aus dem Workflow selbst, damit sie nicht auseinanderlaeuft.
 * Nur Warnung; GitHub nicht erreichbar = unbekannt.
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** `paths:`-Liste des push-Ausloesers aus dem Workflow-Text. */
export function deployPathsFrom(yamlText) {
  const lines = String(yamlText).split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*paths:\s*$/.test(l));
  if (at < 0) return [];
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const m = /^\s*-\s*(['"]?)(.+?)\1\s*(#.*)?$/.exec(l);
    if (!m) break;
    out.push(m[2]);
  }
  return out;
}

/** GitHub-Semantik: spaeteres `!muster` nimmt wieder heraus. */
export function inDeployPaths(file, patterns) {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (globToRegExp(p.slice(1)).test(file)) hit = false; }
    else if (globToRegExp(p).test(file)) hit = true;
  }
  return hit;
}

/**
 * Reine Auswertung (ohne Netz, testbar).
 * compare: Antwort von GET /repos/{repo}/compare/{boxHead}...main
 *          (oder { notFound: true }); dirty: lokale Aenderungen auf der Box.
 */
export function evaluateBoxMain({ compare, dirty = false, deployPaths = [], now = Date.now(), graceHours = 2 }) {
  const warn = (detail) => ({ status: 'warn', detail });
  const ok = (detail) => ({ status: 'ok', detail });
  if (dirty) return warn('Arbeitsbaum der Box hat lokale Aenderungen an versionierten Dateien — Box-Stand weicht von main ab');
  if (compare?.notFound) return warn('Box-Stand ist auf GitHub unbekannt (Commit nur auf der Box?)');
  const ahead = Number(compare?.ahead_by) || 0;
  const behind = Number(compare?.behind_by) || 0;
  if (behind > 0) return warn(`Box hat ${behind} Commit(s), die nicht auf main liegen`);
  if (ahead === 0) return ok('Box-Stand = main');

  const files = compare.files ?? [];
  const commits = compare.commits ?? [];
  // GitHub kuerzt bei 300 Dateien / 250 Commits — dann lieber warnen als raten.
  const truncated = files.length >= 300 || commits.length < ahead;
  const relevant = deployPaths.length
    ? files.filter((f) => inDeployPaths(f.filename, deployPaths)
      || (f.previous_filename && inDeployPaths(f.previous_filename, deployPaths)))
    : files;
  if (!relevant.length && !truncated) {
    return ok(`Box ${ahead} Commit(s) hinter main, keiner davon in den Deploy-Pfaden (wird bewusst nicht ausgerollt)`);
  }
  // Ohne Zuordnung Datei -> Commit zaehlt der juengste Commit: ist er frisch,
  // laeuft der Deploy vermutlich noch. Ein haengender Deploy faellt dann einen
  // Lauf spaeter auf.
  const times = commits.map((x) => Date.parse(x?.commit?.committer?.date ?? x?.commit?.author?.date)).filter(Number.isFinite);
  const ageH = times.length ? (now - Math.max(...times)) / 3_600_000 : null;
  if (ageH != null && ageH < graceHours) {
    return ok(`Box ${ahead} Commit(s) hinter main, juengster erst vor ${Math.round(ageH * 60)} min — Deploy vermutlich unterwegs`);
  }
  const age = ageH == null ? 'unbekannt' : `vor ${Math.round(ageH)} h`;
  return warn(`Box-Stand liegt hinter main: ${ahead} Commit(s), davon ${relevant.length} Datei(en) in den Deploy-Pfaden`
    + `${truncated ? ' (Liste von GitHub gekuerzt)' : ''}, juengster Commit ${age} — Deploy gescheitert oder nicht angestossen`);
}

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

function checkTlsCert(c, r) {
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
function checkBackupFile(c, r) {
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
function checkDiskFree(c, r) {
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

function checkFailedUnits(c, r) {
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

// --- Namensverzeichnis je Region (names-writer, 10.12.2026) ----------------
// Bewertung in scripts/lib/tft-player-names-writer.mjs. Liest die
// Statusdateien des Tageslaufs und prueft eine Stichprobe per Primaerschluessel
// gegen tft_player_names — die fruehere Zaehlung ueber last_seen hatte keinen
// Index, lief selbst in die 20-s-Grenze und mass nichts mehr.
async function checkNamesWriter(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  if (process.env.TFT_NAMES_WRITE === '0') return r('skipped', 'Namens-Schreiben abgeschaltet (TFT_NAMES_WRITE=0)');
  const nw = await import('./tft-player-names-writer.mjs');
  const { ACTIVE_REGIONS } = await import('./active-regions.mjs');
  const dir = c.dir || nw.NAMES_STATUS_DIR;
  const files = new Map(ACTIVE_REGIONS.map((rg) => [rg, nw.readStatusFile(dir, rg)]));
  const now = Date.now();
  const samples = nw.collectSamples(files, now);
  let missing = [];
  if (samples.length) {
    const list = samples.map((x) => x.puuid).join(',');
    const res = await supaGet(`tft_player_names?select=puuid,last_seen&puuid=in.(${list})`);
    missing = nw.missingSamples(samples, await res.json());
  }
  const v = nw.evaluateNamesStatus({
    regions: ACTIVE_REGIONS, files, cursor: nw.newestCursor(c.cursorDir || '/etc/metastats-crawler'), now, missing,
  });
  return r(v.status, v.detail);
}

// --- Dienst-Dateien Server = Projekt (unit-drift, 10.12.2026) --------------
// Bewertung und Begruendung in scripts/lib/unit-drift.mjs; hier nur Lesen.
// Vergleichsbasis ist der Box-Checkout (deploy-hetzner.yml zieht infra/hetzner
// seit 10.12. mit). Karenz: rot erst, wenn dieselbe Abweichung schon im letzten
// Dienstlauf da war — gemerkt in c.stateFile, geschrieben nur mit --out.
async function checkUnitDrift(c, r, ctx = {}) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const ud = await import('./unit-drift.mjs');
  const dir = resolve(REPO_ROOT, 'infra', 'hetzner');
  const repoFiles = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  const units = repoFiles.filter((f) => ud.UNIT_FILE.test(f));
  if (units.length < 10) return r('error', `nur ${units.length} Units im Repo-Checkout — unvollstaendig?`);

  if (c.check === 'zustand') {
    const out = execFileSync('systemctl', ['show', ...units, '-p', 'Id', '-p', 'LoadState', '-p', 'UnitFileState', '-p', 'DropInPaths', '-p', 'NeedDaemonReload'], {
      encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const show = ud.parseShow(out);
    const res = ud.evaluateState({
      boxOnly: readdirSync(ud.UNIT_DIR).filter((f) => ud.BOX_UNIT.test(f) && !units.includes(f)),
      timersOff: ud.timersOff(show, units.filter((u) => u.endsWith('.timer')), c.disabledOk || []),
      dropIns: units.filter((u) => (show.get(u)?.DropInPaths || '').trim()),
      needReload: units.filter((u) => show.get(u)?.NeedDaemonReload === 'yes'),
    });
    return r(res.status, res.detail);
  }

  if (c.check !== 'dateien') return r('error', `unbekannter check "${c.check}"`);
  const pairs = [
    ...units.map((f) => ({ name: f, repo: f, dst: join(ud.UNIT_DIR, f) })),
    // Skripte streng: ein # kann dort Inhalt eines Heredocs sein.
    ...repoFiles.filter((f) => ud.HELPER_FILE.test(f)).map((f) => ({ name: f, repo: f, dst: join(ud.HELPER_DIR, f), strict: true })),
    ...ud.sysfilesFrom(readFileSync(join(dir, 'apply-units.sh'), 'utf8')).map((s) => ({ name: s.repo, ...s })),
    ...(c.files || []).map((s) => ({ name: s.repo, ...s })),
  ];
  const readBox = (dst) => {
    let st;
    try { st = lstatSync(dst); } catch { return { kind: 'missing' }; }
    if (st.isSymbolicLink()) {
      const target = readlinkSync(dst);
      return target === '/dev/null' ? { kind: 'masked' } : { kind: 'link', target };
    }
    return { kind: 'file', text: readFileSync(dst, 'utf8') };
  };
  const items = pairs.map((p) => {
    const repoText = readFileSync(join(dir, p.repo), 'utf8');
    const box = readBox(p.dst);
    let result = ud.compareFile({ repoText, box });
    if (p.strict && result === 'comments') result = 'differs';
    return { name: p.name, result, key: ud.driftKey({ name: p.name, repoText, box }) };
  });

  let seen = new Set();
  try {
    if (c.stateFile && existsSync(c.stateFile)) seen = new Set(JSON.parse(readFileSync(c.stateFile, 'utf8')).keys || []);
  } catch { /* kaputt = leer: mehr Karenz, nie falsches Rot */ }
  const res = ud.evaluateFiles(items, seen);
  if (ctx.writeState && c.stateFile) {
    const tmp = `${c.stateFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ at: new Date().toISOString(), keys: res.keys })}\n`);
    renameSync(tmp, c.stateFile);
  }
  return r(res.status, res.detail);
}

async function checkBoxMain(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  if (!c.repo) return r('error', 'Vertrag ohne repo');
  const git = (...a) => execFileSync('git', ['-C', REPO_ROOT, '--no-optional-locks', ...a], {
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const head = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';

  let compare;
  try {
    const res = await fetch(`https://api.github.com/repos/${c.repo}/compare/${head}...${c.branch ?? 'main'}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'metastats-contracts' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) compare = { notFound: true };
    else if (!res.ok) return r('skipped', `GitHub antwortet HTTP ${res.status} — Box-Stand unbekannt`);
    else compare = await res.json();
  } catch (e) {
    return r('skipped', `GitHub nicht erreichbar (${e.name}) — Box-Stand unbekannt`);
  }

  let deployPaths = [];
  try {
    deployPaths = deployPathsFrom(readFileSync(resolve(REPO_ROOT, '.github', 'workflows', 'deploy-hetzner.yml'), 'utf8'));
  } catch { /* leer = jede Datei zaehlt, also eher warnen als schweigen */ }
  const v = evaluateBoxMain({ compare, dirty, deployPaths, now: Date.now(), graceHours: c.graceHours ?? 2 });
  return r(v.status, v.detail);
}

/**
 * Vertrag gh-workflow-fresh: laeuft ein GitHub-Workflow noch? Totmann fuer den
 * Fehler-Melder (failure-watch.yml): meldet er selbst nichts mehr, faellt das
 * sonst niemandem auf, weil die GitHub-Mails abgeschaltet sind.
 *
 * Gezaehlt wird der juengste abgeschlossene Lauf auf dem Zweig, der nicht
 * abgebrochen wurde (concurrency ersetzt wartende Laeufe durch cancelled).
 * Rot: kein Lauf, letzter Lauf nicht erfolgreich, oder aelter als maxAgeHours.
 * Der Text steht im oeffentlichen Issue: nur Stunden, keine Namen; immer „h“,
 * weil reasonKey nur Ziffern ausblendet.
 */
const GH_RUN_IGNORED = new Set(['cancelled', 'skipped', 'neutral', 'stale']);

export function evaluateGhWorkflowFresh({ runs, now = Date.now(), maxAgeHours }) {
  if (!(maxAgeHours > 0)) return { status: 'error', detail: 'Vertrag ohne gueltige maxAgeHours' };
  const done = (runs ?? [])
    .filter((x) => x?.status === 'completed' && !GH_RUN_IGNORED.has(x.conclusion))
    .sort((a, b) => Date.parse(b.updated_at ?? b.created_at) - Date.parse(a.updated_at ?? a.created_at));
  if (!done.length) return { status: 'broken', detail: 'Kein abgeschlossener Lauf gefunden' };
  const last = done[0];
  const ageH = (now - Date.parse(last.updated_at ?? last.created_at)) / 3_600_000;
  const age = Number.isFinite(ageH) ? `${Math.round(ageH)} h` : 'unbekannt';
  if (last.conclusion !== 'success') return { status: 'broken', detail: `Letzter Lauf endete mit ${last.conclusion} (vor ${age})` };
  if (!(ageH <= maxAgeHours)) return { status: 'broken', detail: `Letzter Lauf vor ${age} (max ${maxAgeHours} h)` };
  return { status: 'ok', detail: `Letzter Lauf erfolgreich, vor ${Math.round(ageH * 60)} min` };
}

// Oeffentliche API ohne Schluessel (Repo ist oeffentlich), wie box-main.
// GitHub nicht erreichbar = unbekannt (skipped); Workflow unbekannt = rot.
async function checkGhWorkflowFresh(c, r) {
  if (!c.repo || !c.workflow) return r('error', 'Vertrag ohne repo oder workflow');
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${c.repo}/actions/workflows/${encodeURIComponent(c.workflow)}/runs?branch=${encodeURIComponent(c.branch ?? 'main')}&status=completed&per_page=20`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'metastats-contracts' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return r('skipped', `GitHub nicht erreichbar (${e.name}) — Stand unbekannt`);
  }
  if (res.status === 404) return r('broken', 'Workflow auf GitHub unbekannt');
  if (!res.ok) return r('skipped', `GitHub antwortet HTTP ${res.status} — Stand unbekannt`);
  const body = await res.json();
  const v = evaluateGhWorkflowFresh({ runs: body.workflow_runs, now: Date.now(), maxAgeHours: c.maxAgeHours });
  return r(v.status, v.detail);
}

/**
 * Datei-Vertrag: statische Produktionsdaten im Repo, die eine Seite live
 * ausliefert. Nicht jeder Datenbestand liegt in einer DB — public/pro-teams.json
 * stand vom 21.05. bis 03.08.2026 still, während /teams und /ligen sie weiter
 * anzeigten. Geprüft wird das Feld aus `dateField` (Default `updatedAt`).
 */
function checkFile(c, r) {
  // `{set}` im Pfad wird aus public/tft-set.json aufgeloest. Ohne das stuende
  // die Set-Nummer im Vertragsregister — also genau dort, wo sie beim
  // Set-Wechsel niemand nachzieht, waehrend der Vertrag weiter gruen meldet,
  // weil er die alte (eingefrorene) Datei prueft.
  let relPath = c.path;
  if (relPath.includes('{set}')) {
    const set = readCurrentSet();
    if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
    relPath = relPath.replace('{set}', String(set));
  }
  // Absoluter Pfad = eine Datei ausserhalb des Repos, die nur auf der Box
  // existiert (Marker der Crawler-Treiber). Von der Workstation aus ist sie
  // nicht pruefbar — dort `skipped` statt `broken` melden.
  const isAbsolute = relPath.startsWith('/');
  if (isAbsolute && !isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const path = isAbsolute ? relPath : resolve(REPO_ROOT, relPath);
  if (!existsSync(path)) return r('broken', `${relPath} existiert nicht`);

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return r('broken', `${relPath} ist kein gültiges JSON: ${err.message}`);
  }

  const stamp = parsed[c.dateField || 'updatedAt'];
  if (!stamp) return r('broken', `${relPath} hat kein Feld ${c.dateField || 'updatedAt'}`);

  const ageDays = Math.floor((Date.now() - Date.parse(stamp)) / 86_400_000);
  if (Number.isNaN(ageDays)) return r('broken', `${relPath}: ${stamp} ist kein Datum`);

  if (c.minEntries) {
    const n = Array.isArray(parsed[c.entriesField]) ? parsed[c.entriesField].length : null;
    if (n == null) return r('broken', `${relPath}: Feld ${c.entriesField} ist keine Liste`);
    if (n < c.minEntries) return r('broken', `${relPath}: nur ${n} Einträge (min ${c.minEntries})`);
  }

  // Verschachtelte Liste (z.B. teams[].results): fängt Deckelungen, die die
  // Top-Level-Zahl nicht sieht. Ein `slice(0, N)` im Crawler lässt die
  // Teamzahl unverändert und schneidet trotzdem Jahre an Historie ab.
  if (c.subListField) {
    const rows = Array.isArray(parsed[c.entriesField]) ? parsed[c.entriesField] : null;
    if (!rows) return r('broken', `${relPath}: Feld ${c.entriesField} ist keine Liste`);
    const counts = rows
      .map(row => (Array.isArray(row?.[c.subListField]) ? row[c.subListField].length : 0))
      .filter(n => n > 0);
    if (counts.length === 0) return r('broken', `${relPath}: kein Eintrag hat ${c.subListField}`);

    if (c.minAvgSubEntries) {
      const avg = counts.reduce((s, n) => s + n, 0) / counts.length;
      if (avg < c.minAvgSubEntries) {
        return r('broken', `${relPath}: nur ${avg.toFixed(1)} ${c.subListField}/Eintrag (min ${c.minAvgSubEntries})`);
      }
    }

    // Modus-Spitze: ein Deckel erzeugt zwangsläufig eine unnatürliche Häufung
    // auf genau einem Wert (gemessen: 50 -> 43 Teams = 8,7 % im Fehlerfall,
    // 26 -> 8 Teams = 2,1 % im gesunden Zustand). Teamzahl-normiert und damit
    // unabhängig davon, wie viele Teams Leaguepedia gerade führt — im
    // Gegensatz zu einer absoluten Summenschwelle.
    if (c.maxModeShare) {
      const floor = c.modeMinCount || 25;
      const hist = new Map();
      for (const n of counts) {
        if (n >= floor) hist.set(n, (hist.get(n) || 0) + 1);
      }
      let peakVal = null, peakN = 0;
      for (const [val, n] of hist) if (n > peakN) { peakN = n; peakVal = val; }
      const share = peakN / counts.length;
      if (peakVal != null && share > c.maxModeShare) {
        return r('broken',
          `${relPath}: ${peakN} von ${counts.length} Einträgen haben exakt ${peakVal} ${c.subListField} `
          + `(${(share * 100).toFixed(1)} %, max ${(c.maxModeShare * 100).toFixed(0)} %) — sieht nach einem Deckel aus`);
      }
    }
  }

  // Felder, die leer sein MÜSSEN. Der Crawler schreibt dort hinein, was er
  // still verschluckt hat (z.B. unbekannte Währungen, die als 0 zählen).
  for (const path of c.mustBeEmpty || []) {
    const val = path.split('.').reduce((o, k) => (o == null ? o : o[k]), parsed);
    const n = Array.isArray(val) ? val.length : (val ? 1 : 0);
    if (n > 0) return r('broken', `${relPath}: ${path} ist nicht leer (${JSON.stringify(val)})`);
  }

  return ageDays <= c.maxAgeDays
    ? r('ok', `${relPath} ist ${ageDays}d alt (max ${c.maxAgeDays}d)`)
    : r('broken', `${relPath} ist ${ageDays}d alt, erlaubt sind ${c.maxAgeDays}d — Aktualisierung ausgefallen`);
}

/**
 * Endpoint-Vertrag: veröffentlichte Artefakte, die weder in einer DB noch im
 * Repo liegen. Das Snapshot-Manifest im Vercel-Blob ist beides — Perf-Schicht
 * und Ausfallpuffer, wenn Supabase klemmt. Veraltet es unbemerkt, liefert die
 * Seite im Ernstfall alte Daten aus und niemand weiß, seit wann.
 */
async function checkEndpoint(c, r, ctx = {}) {
  // Env hat Vorrang: zieht der Blob-Store um, wird die Umgebung angepasst,
  // nicht das Vertragsregister. `url` ist nur der Fallback für Umgebungen,
  // in denen die Variable nicht gesetzt ist (Workstation, CI).
  const url = process.env[c.urlEnv || ''] || c.url;
  if (!url) return r('error', `keine URL (weder url noch ${c.urlEnv})`);

  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return r('broken', `${url} antwortet HTTP ${res.status}`);

  const body = await res.json();
  const stamp = body[c.dateField];
  if (!stamp) return r('broken', `Antwort hat kein Feld ${c.dateField}`);

  const ageDays = (Date.now() - Date.parse(stamp)) / 86_400_000;
  if (Number.isNaN(ageDays)) return r('broken', `${c.dateField}=${stamp} ist kein Datum`);

  let emptyNote = '';
  if (c.minEntries || c.minPerWave) {
    const raw = body[c.entriesField];
    const n = Array.isArray(raw) ? raw.length : (raw && typeof raw === 'object' ? Object.keys(raw).length : null);
    if (n == null) return r('broken', `Feld ${c.entriesField} fehlt oder ist kein Container`);
    // Set-Start: gemessen leere Ansichten der Route-Spiegel zaehlen mit.
    const emptyRaw = c.emptyField && inSetStartWindow(ctx.day ?? null, c.emptyCountsDays) ? body[c.emptyField] : null;
    const emptyN = Array.isArray(emptyRaw) ? emptyRaw.length : (emptyRaw && typeof emptyRaw === 'object' ? Object.keys(emptyRaw).length : 0);
    if (emptyN > 0) emptyNote = `, ${n} abgelegt + ${emptyN} gemessen leer (Set-Start Tag ${ctx.day})`;
    if (c.minEntries && n + emptyN < c.minEntries) {
      return r('broken', `nur ${n} Einträge${emptyN ? ` + ${emptyN} leer` : ''} (min ${c.minEntries})`);
    }

    // Wellen-Prüfung: die Gesamtsumme ist ein schlechter Wächter, sobald sich
    // die Matrix-Obergrenze verschiebt (Set-Wechsel, Achsen-Revision) — dann
    // wandert die Schwelle mit und niemand merkt, dass eine ganze Welle fehlt.
    // Pro Welle geprüft bleibt die Aussage stabil: der Schlüssel-Präfix vor dem
    // ersten "/" ist der Wellenname (comps, units, items, traits, comps-detail).
    if (c.minPerWave) {
      const keys = Array.isArray(raw) ? raw : Object.keys(raw);
      const seen = {};
      for (const k of keys) {
        const wave = String(k).split('/')[0];
        seen[wave] = (seen[wave] || 0) + 1;
      }
      const short = Object.entries(c.minPerWave)
        .filter(([wave, min]) => (seen[wave] || 0) < min)
        .map(([wave, min]) => `${wave} ${seen[wave] || 0}/${min}`);
      if (short.length) return r('broken', `Welle(n) unter Soll: ${short.join(', ')} (gesamt ${n})`);
    }
  }

  // Feste Werte einzelner Felder. Fehlt das Feld, ist das ok — so laufen
  // Staende durch, die vor dem Feld gebaut wurden. Ein anderer Wert heisst: der
  // Publisher ist auf einen Rueckfall ausgewichen (z.B. compsDetailSource
  // 'fallback' = Detail-Vorrat nach alter Auswahl statt je Listen-Familie).
  for (const [field, want] of Object.entries(c.expectFields || {})) {
    if (body[field] == null) continue;
    if (body[field] !== want) return r('broken', `${field}=${JSON.stringify(body[field])}, erwartet ${JSON.stringify(want)}`);
  }

  return ageDays <= c.maxAgeDays
    ? r('ok', `${ageDays.toFixed(1)}d alt (max ${c.maxAgeDays}d)${emptyNote}`)
    : r('broken', `${ageDays.toFixed(1)}d alt, erlaubt sind ${c.maxAgeDays}d — Veröffentlichung ausgefallen`);
}

/**
 * Status-Vertrag: echte Seiten antworten 200, erfundene 404, Umleitungen
 * (`expectRedirect`: Pfad → Zielpfad) 307/308 mit genau diesem Ziel.
 *
 * Gebaut fuer die 404-Pruefung der Middleware (app/lib/seo/not-found-gate.ts,
 * LoL-Champions: champion-gate.ts mit Umleitung bei falscher Gross/Klein-Schreibung).
 * Der teure Fehler dort ist nicht die durchgelassene Muell-Adresse, sondern
 * die echte Seite, die ploetzlich 404 antwortet — Google wirft sie aus dem
 * Index, und niemand sieht es, weil Besucher von der Liste aus klicken und
 * die Liste weiter funktioniert. Die echten Adressen kommen deshalb aus der
 * Live-Sitemap (je Praefix die ersten `perPrefix`), nicht aus festen
 * Kennungen, die mit dem Set-Wechsel veralten.
 *
 * `expectLangLinks` (Pfad → Sprache, SEO Weg C): die Seite antwortet 200 mit
 * <html lang> der Sprache, und KEIN interner Seiten-Link im HTML verliert den
 * Sprach-Vorsatz. Seiten-Link = erster Pfadteil in `pageRoots` (gleich
 * PAGE_ROOTS in app/lib/lang-path.ts, lang-path.test.mjs prueft das) oder die
 * Startseite. Der ESLint-Waechter faengt feste Texte; das hier faengt Links,
 * die als Variable durchgereicht werden.
 *
 * `expectCompRedirect` (lesbare Comp-Adressen, SEO Weg C L2): die erste
 * Kennung mit `@` aus `source` (Familien-Ziele der Liste) muss je Vorsatz per
 * 307/308 auf `<Vorsatz>/tft/comps/<lesbarer-name>` umleiten, und das Ziel muss
 * 200 antworten. Aus Live-Daten statt einer festen Kennung, die mit dem
 * Set-Wechsel veraltet.
 *
 * `expectStartLinks` (Pfad → Mindestzahl, Startdaten der Comp-Seiten): das
 * erste HTML ohne Cookie enthaelt mindestens so viele verschiedene
 * Comp-Detail-Links. Faellt der Lader still aus (Zwischenstand fehlt,
 * Zeitlimit, Pruefung der Teilmenge schlaegt an), laedt die Seite im Browser
 * weiter und sieht fuer Besucher normal aus — nur Google sieht eine leere
 * Liste. Das hier ist das einzige Signal dafuer.
 *
 * `expectStartText` (Pfad → [Muster, Mindestzahl], Startdaten der
 * Uebersichtsseiten, Soft-404-Plan 26.10.2026): das erste HTML ohne <script>
 * und <style> enthaelt mindestens so viele VERSCHIEDENE Treffer des Musters
 * (meist Detail-Links, sonst Bilder). Gleicher Grund wie bei den Comp-Seiten:
 * ohne Startdaten laedt die Seite im Browser nach, nur Google sieht ein Geruest.
 *
 * `expectLocalNames` (Pfad → [Sprache, erlaubte Zahl], Plan 01.11.2026): im
 * gezeichneten HTML stehen hoechstens so viele englische Item-, Unit- und
 * Synergie-Namen, die in dieser Sprache laut Bundle anders heissen.
 */
export function englishNamesIn(html, lang, bundle = JSON.parse(readFileSync(resolve(REPO_ROOT, 'public', 'tft-assets.json'), 'utf8'))) {
  const seen = new Set();
  for (const map of [bundle.items, bundle.champions, bundle.traits]) {
    for (const e of Object.values(map ?? {})) {
      const local = e?.names?.[lang];
      if (!local || seen.has(e.name)) continue;
      // React schreibt Apostrophe und & im HTML als Entitaet.
      const text = e.name.replace(/&/g, '&amp;').replace(/'/g, '&#x27;');
      if (html.includes(`>${text}<`) || html.includes(`alt="${text}"`) || html.includes(`title="${text}"`)) seen.add(e.name);
    }
  }
  return [...seen];
}

/**
 * `expectCanonical` (Search Console 09.11.2026, „Google hat eine andere Seite
 * als der Nutzer als kanonische Seite bestimmt"): fuer Googlebot steht
 * <title> und <link rel="canonical"> im <head>, und das canonical nennt die
 * Seite selbst. Comp-Seiten kommen aus der Sitemap und aus den Comp-Links im
 * ersten HTML der Listen — genau die Adressen, die Google findet. Bis zum Fix
 * nannten 4 von 40 Sitemap-Comps eine andere Comp, 89 Listen-Links ebenso, und
 * Googlebot bekam auf /champions/… Titel + canonical im <body>.
 */
export function canonicalOf(html) {
  const headEnd = html.indexOf('</head>');
  const link = /<link\b[^>]*\brel="canonical"[^>]*>/i.exec(html);
  const title = /<title\b[^>]*>/i.exec(html);
  return {
    href: link ? (/\bhref="([^"]*)"/.exec(link[0])?.[1] ?? null) : null,
    inHead: !!link && headEnd >= 0 && link.index < headEnd,
    titleInHead: !!title && headEnd >= 0 && title.index < headEnd,
  };
}

const decodedPath = p => {
  let s = p.replace(/\/+$/, '') || '/';
  try { s = decodeURIComponent(s); } catch { /* bleibt kodiert */ }
  return s;
};

/** Trait-Links mit Kennung statt Anzeigename (die Seite nennt den Namen als canonical). */
export function traitIdLinks(html) {
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  return [...new Set([...visible.matchAll(/\shref="(?:\/[a-z]{2})?\/tft\/traits\/((?:DA|TFT\d*|Set\d+)_[^"?#]*)/g)].map(m => m[1]))];
}

/** Spieler-Links im sichtbaren HTML einer Liste: volle Adresse MIT Query
 *  (?region=, &puuid=), so wie Google sie findet; &amp; aufgeloest. */
export function playerLinks(html) {
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  return [...new Set([...visible.matchAll(/\shref="((?:\/[a-z]{2})?\/(?:tft\/)?player\/[^"#]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')))];
}

/**
 * Auswertung der abgerufenen Seiten: [{ path, fetchPath?, kind: 'comp'|'player'|'page', status, html, error }].
 * `path` ist der Pfad ohne Query, gegen den das canonical verglichen wird;
 * `fetchPath` die abgerufene Adresse (Spieler-Links tragen ?region=).
 * Hart (sofort rot): kein 200, canonical/Titel fehlt oder steht im <body>,
 * Trait-Kennungs-Links, eine feste Seite mit fremdem canonical. Weich: Comp-
 * Seiten mit fremdem canonical — bis `maxMismatch` gruen (Katalog-Wechsel am
 * Tag kann einzelne Links kurz verschieben); Spieler-Links, deren canonical
 * eine andere Schreibweise nennt — bis `maxPlayerMismatch` (Liste und
 * Namensverzeichnis koennen nach einer Umbenennung kurz auseinanderliegen).
 */
export function evaluateCanonical(results, { maxMismatch = 0, maxPlayerMismatch = 0 } = {}) {
  const hard = [];
  const soft = [];
  const playerSoft = [];
  const traitIds = new Set();
  for (const p of results) {
    if (p.error || p.status !== 200) { hard.push(`${p.fetchPath || p.path} → ${p.error || `HTTP ${p.status}`}`); continue; }
    const got = canonicalOf(p.html);
    if (!got.href) { hard.push(`${p.path}: kein canonical`); continue; }
    if (!got.inHead) hard.push(`${p.path}: canonical im <body>`);
    if (!got.titleInHead) hard.push(`${p.path}: <title> nicht im <head>`);
    let target;
    try { target = new URL(got.href, 'https://x').pathname; } catch { target = got.href; }
    if (decodedPath(target) !== decodedPath(p.path)) {
      (p.kind === 'comp' ? soft : p.kind === 'player' ? playerSoft : hard).push(`${p.path} → canonical ${decodedPath(target)}`);
    }
    if (p.kind === 'comp') for (const id of traitIdLinks(p.html)) traitIds.add(id);
  }
  if (traitIds.size) hard.push(`${traitIds.size} Trait-Links mit Kennung (z.B. ${[...traitIds].slice(0, 3).join(', ')})`);
  if (soft.length > maxMismatch) hard.push(`${soft.length} Comp-Seiten mit fremdem canonical (erlaubt ${maxMismatch}, z.B. ${soft.slice(0, 3).join('; ')})`);
  if (playerSoft.length > maxPlayerMismatch) hard.push(`${playerSoft.length} Spieler-Links mit fremdem canonical (erlaubt ${maxPlayerMismatch}, z.B. ${playerSoft.slice(0, 3).join('; ')})`);
  return { wrong: hard, mismatches: soft.length, playerMismatches: playerSoft.length };
}

// Comp-Pfade (ohne Sprach-Vorsatz) aus Sitemap und Listen-HTML, ohne die
// Uebersichten unter /tft/comps/.
const COMP_NON_DETAIL = new Set(['atlas', 'community', 'compare']);
export function compDetailPaths(paths) {
  return [...new Set(paths.filter(p => {
    const m = /^\/tft\/comps\/([^/?#]+)$/.exec(p);
    return m && !COMP_NON_DETAIL.has(m[1]);
  }))];
}

async function canonicalProbes(base, spec, quiet = new Set(), quieted = []) {
  const headers = { 'User-Agent': spec.userAgent };
  const res = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return { error: `sitemap.xml antwortet HTTP ${res.status}` };
  const sitemap = [...(await res.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => new URL(m[1]).pathname);
  const linked = [];
  // Feste Listen plus die ersten N Detailseiten je Sitemap-Praefix (Trait-
  // Seiten verlinken Comps aus eigenen Startdaten, detail-data.ts).
  const sources = [...(spec.compLinkSources || [])];
  for (const [prefix, n] of Object.entries(spec.compLinkSitemap || {})) {
    sources.push(...sitemap.filter(p => p.startsWith(prefix) && p.length > prefix.length).slice(0, n));
  }
  for (const src of sources) {
    const page = await fetch(base + src, { headers, signal: AbortSignal.timeout(20_000) });
    if (!page.ok) return { error: `${src} antwortet HTTP ${page.status}` };
    const html = (await page.text()).replace(/<script[\s\S]*?<\/script>/g, ' ');
    for (const m of html.matchAll(/\shref="(\/tft\/comps\/[^"?#]+)/g)) linked.push(m[1]);
  }
  const comps = compDetailPaths([...sitemap, ...linked]).slice(0, spec.maxComps || 150);
  if (comps.length === 0) return { error: 'keine Comp-Seiten in Sitemap und Listen' };
  // Spieler: die ersten N Links je Liste, MIT ?region= abgerufen, verglichen
  // wird nur der Pfad (canonical ohne Query, app/tft/player/[slug]/layout.tsx).
  const players = [];
  for (const [src, n] of Object.entries(spec.playerLinkSources || {})) {
    const page = await fetch(base + src, { headers, signal: AbortSignal.timeout(20_000) });
    if (!page.ok) return { error: `${src} antwortet HTTP ${page.status}` };
    const found = playerLinks(await page.text()).slice(0, n);
    if (found.length < n && quiet.has(src)) { quieted.push(`${src}: ${found.length} Spieler-Links`); continue; }
    if (found.length < n) return { error: `${src}: ${found.length} Spieler-Links im ersten HTML (soll ${n})` };
    players.push(...found);
  }
  const firsts = (spec.sitemapFirst || []).map(prefix => sitemap.find(p => p.startsWith(prefix) && p.length > prefix.length));
  const missing = (spec.sitemapFirst || []).filter((_, i) => !firsts[i]);
  if (missing.length) return { error: `Sitemap ohne Eintraege fuer ${missing.join(', ')}` };
  const todo = [
    ...comps.map(path => ({ path, kind: 'comp' })),
    ...[...new Set(players)].map(href => ({ path: href.split('?')[0], fetchPath: href, kind: 'player' })),
    ...[...firsts, ...(spec.pages || [])].map(path => ({ path, kind: 'page' })),
  ];
  // 4 gleichzeitig: Googlebot wartet auf den Kopf, eine Comp-Seite braucht live ~0,5–2 s.
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < todo.length) {
      const p = todo[next++];
      try {
        const page = await fetch(base + (p.fetchPath || p.path), { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        results.push({ ...p, status: page.status, html: await page.text() });
      } catch (e) {
        results.push({ ...p, error: e?.name === 'TimeoutError' ? 'Zeitlimit' : String(e?.message || e) });
      }
    }
  }));
  return { results, comps: comps.length, players: players.length };
}

async function checkHttpStatus(c, r, ctx = {}) {
  const base = (process.env[c.baseUrlEnv || ''] || c.baseUrl || '').replace(/\/$/, '');
  if (!base) return r('error', `keine Basis-URL (weder baseUrl noch ${c.baseUrlEnv})`);
  const status = async path => {
    const res = await fetch(base + path, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const location = res.headers.get('location');
    return { code: res.status, target: location ? new URL(location, base).pathname : null };
  };

  const probes = [
    ...(c.expect404 || []).map(path => ({ path, want: 404 })),
    ...Object.entries(c.expectRedirect || {}).map(([path, target]) => ({ path, want: 'redirect', target })),
  ];
  if (c.expectCompRedirect) {
    const res = await fetch(base + c.expectCompRedirect.source, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return r('broken', `${c.expectCompRedirect.source} antwortet HTTP ${res.status}`);
    const slug = ((await res.json())?.targets || []).map(t => t?.slug).find(s => typeof s === 'string' && s.includes('@'));
    if (!slug) return r('broken', `${c.expectCompRedirect.source} liefert keine Kennung mit @`);
    for (const prefix of c.expectCompRedirect.prefixes || ['']) {
      probes.push({ path: `${prefix}/tft/comps/${encodeURIComponent(slug)}`, want: 'readable', prefix });
    }
  }
  if (c.sitemapPrefixes?.length) {
    const res = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return r('broken', `sitemap.xml antwortet HTTP ${res.status}`);
    const paths = [...(await res.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => new URL(m[1]).pathname);
    const empty = [];
    for (const prefix of c.sitemapPrefixes) {
      const hits = paths.filter(p => p.startsWith(prefix) && p.length > prefix.length).slice(0, c.perPrefix || 3);
      if (hits.length === 0) empty.push(prefix);
      for (const path of hits) probes.push({ path, want: 200 });
    }
    if (empty.length) return r('broken', `Sitemap ohne Eintraege fuer ${empty.join(', ')}`);
  }
  const langRedirects = c.expectLangRedirect || [];
  const images = c.expectImages || [];
  const langLinks = Object.entries(c.expectLangLinks || {});
  const startLinks = Object.entries(c.expectStartLinks || {});
  const startText = Object.entries(c.expectStartText || {});
  const localNames = Object.entries(c.expectLocalNames || {});
  for (const [path, spec] of localNames) {
    if (!Array.isArray(spec) || typeof spec[0] !== 'string' || !(spec[1] >= 0)) {
      return r('error', `expectLocalNames ${path}: erwartet [Sprache, erlaubte Zahl]`);
    }
  }
  for (const [path, spec] of startText) {
    if (!Array.isArray(spec) || typeof spec[0] !== 'string' || !(spec[1] > 0)) {
      return r('error', `expectStartText ${path}: erwartet [Muster, Mindestzahl]`);
    }
  }
  if (probes.length === 0 && langLinks.length === 0 && startLinks.length === 0 && startText.length === 0 && langRedirects.length === 0 && images.length === 0 && !c.expectCanonical) {
    return r('error', 'keine Proben (expect404, expectRedirect, sitemapPrefixes, expectLangLinks, expectLangRedirect, expectImages, expectStartLinks, expectStartText und expectCanonical leer)');
  }
  if (c.expectCanonical && !c.expectCanonical.userAgent) return r('error', 'expectCanonical ohne userAgent');

  const wrong = [];
  // Set-Start-Ruhe je Seite: Befunde dieser Pfade stehen im Text, zaehlen nicht.
  const quiet = quietPathsFor(c, ctx.day ?? null);
  const quieted = [];
  let canonical = null;
  if (c.expectCanonical) {
    const got = await canonicalProbes(base, c.expectCanonical, quiet, quieted);
    if (got.error) return r('broken', got.error);
    const ev = evaluateCanonical(got.results, { maxMismatch: c.expectCanonical.maxMismatch ?? 0, maxPlayerMismatch: c.expectCanonical.maxPlayerMismatch ?? 0 });
    wrong.push(...ev.wrong);
    canonical = { pages: got.results.length, comps: got.comps, players: got.players, mismatches: ev.mismatches, playerMismatches: ev.playerMismatches };
  }
  // Adresse folgt der Sprache: Besucher wird umgeleitet, Bots und deutsche Wahl nicht.
  for (const p of langRedirects) {
    const headers = {};
    if (p.cookie) headers.Cookie = `metastats-lang=${p.cookie}`;
    if (p.acceptLanguage) headers['Accept-Language'] = p.acceptLanguage;
    if (p.userAgent) headers['User-Agent'] = p.userAgent;
    if (p.browser) Object.assign(headers, { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' });
    const res = await fetch(base + p.path, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const label = `${p.path} (${JSON.stringify({ cookie: p.cookie, acceptLanguage: p.acceptLanguage, browser: p.browser, userAgent: p.userAgent })})`;
    if (p.to) {
      const target = res.headers.get('location') ? new URL(res.headers.get('location'), base).pathname : null;
      if (res.status !== 307 || target !== p.to) wrong.push(`${label} → ${res.status} ${target} (soll 307 ${p.to})`);
      else if (!/no-store/.test(res.headers.get('cache-control') || '')) wrong.push(`${label}: Weiterleitung ohne no-store`);
    } else {
      const html = await res.text();
      if (res.status !== 200) wrong.push(`${label} → ${res.status} (soll 200)`);
      else if (!new RegExp('<html[^>]*\\slang="' + p.lang + '"').test(html)) wrong.push(`${label}: <html lang> ist nicht ${p.lang}`);
    }
  }
  // Vorschaubilder je Sprache: ohne Set-Cookie, sonst nicht zwischenspeicherbar.
  for (const path of images) {
    const res = await fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    await res.arrayBuffer();
    if (res.status !== 200) wrong.push(`${path} → ${res.status} (soll 200)`);
    else if (res.headers.get('content-type') !== 'image/png') wrong.push(`${path}: Typ ${res.headers.get('content-type')}`);
    else if (res.headers.has('set-cookie')) wrong.push(`${path}: traegt Set-Cookie`);
  }
  const roots = new Set(c.pageRoots || []);
  for (const [path, lang] of langLinks) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { wrong.push(`${path} → ${res.status} (soll 200)`); continue; }
    const html = await res.text();
    // Vercel setzt live data-dpl-id VOR lang, deshalb nicht auf die Reihenfolge verlassen.
    if (!new RegExp('<html[^>]*\\slang="' + lang + '"').test(html)) wrong.push(`${path}: <html lang> ist nicht ${lang}`);
    const own = h => h === `/${lang}` || ['/', '?', '#'].some(sep => h.startsWith(`/${lang}${sep}`));
    const bad = [...html.matchAll(/\shref="([^"]*)"/g)].map(m => m[1]).filter(h => {
      if (!h.startsWith('/') || h.startsWith('//')) return false;
      const first = h.slice(1).split(/[/?#]/, 1)[0];
      return (first === '' || roots.has(first)) && !own(h);
    });
    if (bad.length) wrong.push(`${path}: ${bad.length} Links ohne /${lang} (z.B. ${bad.slice(0, 3).join(', ')})`);
  }
  // Startdaten: ohne Cookie und ohne Filter in der Adresse steht die Comp-Liste
  // schon im ersten HTML. Gezaehlt werden verschiedene Comp-Detail-Links.
  // Bis zu 3 Abrufe, der beste zaehlt: das Zeitlimit von 1,5 s
  // (initial-data.ts) laesst einen kalten Abruf auch mal ohne Startdaten.
  const bestCount = async (path, min, count) => {
    let best = 0;
    let lastCode = 200;
    for (let i = 0; i < 3 && best < min; i++) {
      if (i > 0) await new Promise(res => setTimeout(res, 2000));
      const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
      lastCode = res.status;
      if (!res.ok) continue;
      best = Math.max(best, count(await res.text()));
    }
    return { best, httpNote: lastCode !== 200 ? `, zuletzt HTTP ${lastCode}` : '' };
  };
  for (const [path, min] of startLinks) {
    const { best, httpNote } = await bestCount(path, min, html => new Set([...html.matchAll(/\shref="(?:\/[a-z]{2})?\/tft\/comps\/([^/?#"]+)/g)]
      .map(m => m[1])
      .filter(s => !['atlas', 'community', 'compare'].includes(s))).size);
    if (best < min) wrong.push(`${path}: ${best} Comp-Links im ersten HTML (soll ≥${min}${httpNote})`);
  }
  // Nur Gezeichnetes zaehlt: die Startdaten stehen auch im Flight-Teil der
  // <script>-Bloecke, die Google nicht als Inhalt liest.
  for (const [path, [pattern, min]] of startText) {
    const re = new RegExp(pattern, 'g');
    const { best, httpNote } = await bestCount(path, min, html => new Set(
      [...html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').matchAll(re)].map(m => m[0]),
    ).size);
    if (best < min) (quiet.has(path) ? quieted : wrong).push(`${path}: ${best} Treffer im ersten HTML (soll ≥${min}${httpNote})`);
  }
  // Uebersetzte Namen: gezeichnete englische Namen zaehlen, die in dieser Sprache
  // anders heissen. Faengt die Stelle, die `name` statt `tftLabel` anzeigt.
  for (const [path, [lang, max]] of localNames) {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { wrong.push(`${path} → ${res.status} (soll 200)`); continue; }
    const html = (await res.text()).replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ');
    const left = englishNamesIn(html, lang);
    if (left.length > max) wrong.push(`${path}: ${left.length} englische Namen (erlaubt ${max}, z.B. ${left.slice(0, 5).join(', ')})`);
  }
  for (const p of probes) {
    const got = await status(p.path);
    if (p.want === 'redirect') {
      if ((got.code !== 307 && got.code !== 308) || got.target !== p.target) {
        wrong.push(`${p.path} → ${got.code} ${got.target ?? ''} (soll 307/308 → ${p.target})`);
      }
    } else if (p.want === 'readable') {
      const ok = (got.code === 307 || got.code === 308)
        && new RegExp(`^${p.prefix}/tft/comps/[a-z0-9]+(?:-[a-z0-9]+)+$`).test(got.target ?? '');
      if (!ok) {
        wrong.push(`${p.path} → ${got.code} ${got.target ?? ''} (soll 307/308 → ${p.prefix}/tft/comps/<name>)`);
        continue;
      }
      const page = await status(got.target);
      if (page.code !== 200) wrong.push(`${got.target} → ${page.code} (soll 200)`);
    } else if (got.code !== p.want) {
      wrong.push(`${p.path} → ${got.code} (soll ${p.want})`);
    }
  }
  const count = want => probes.filter(p => p.want === want).length;
  const total = probes.length + langLinks.length + startLinks.length + startText.length + localNames.length + (canonical?.pages ?? 0);
  const quietNote = quieted.length ? `; Set-Start-Ruhe (Tag ${ctx.day}): ${quieted.join('; ')}` : '';
  if (canonical && probes.length + langLinks.length + startLinks.length + startText.length + localNames.length === 0) {
    return wrong.length
      ? r('broken', `${wrong.length} Fehler auf ${canonical.pages} Seiten: ${wrong.slice(0, 4).join('; ')}${quietNote}`)
      : r('ok', `${canonical.pages} Seiten mit canonical im Kopf (${canonical.comps} Comps, ${canonical.mismatches} mit fremdem canonical; ${canonical.players} Spieler-Links, ${canonical.playerMismatches} mit anderer Schreibweise)${quietNote}`);
  }
  return wrong.length
    ? r('broken', `${wrong.length}/${total} falsch: ${wrong.slice(0, 4).join('; ')}${quietNote}`)
    : r('ok', `${total} Proben richtig (${count(200)}× 200, ${count(404)}× 404, ${count('redirect')}× Umleitung, ${count('readable')}× lesbare Comp-Adresse, ${langLinks.length}× Sprach-Links, ${startLinks.length + startText.length}× Startdaten${canonical ? `, ${canonical.pages}× canonical` : ''})${quietNote}`);
}

/**
 * Abdeckungs-Vertrag: KEINE Gruppe darf zurückfallen.
 *
 * Ein Gesamt-Frischecheck sieht nur die jüngste Zeile und ist deshalb blind
 * dafür, dass einzelne Gruppen seit Wochen leer ausgehen. Genau so standen am
 * 03.08.2026 fünf Regionen auf Marktwerten vom 12.06. (52 Tage), während die
 * Tabelle insgesamt taufrisch aussah — der Driver arbeitete die Regionen in
 * fester Reihenfolge ab und kam nie hinten an.
 */
async function checkCoverage(c, r) {
  if (c.backend === 'hetzner' && !isOnBox()) {
    return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  }
  if (c.compareTo) return checkCoverageLag(c, r);
  const isSupa = c.backend === 'supabase';
  const rf = rowFilterParts(c);

  let rows;
  if (isSupa) {
    // PostgREST kann kein GROUP BY — je Gruppe die jüngste Zeile holen.
    rows = [];
    for (const g of c.groups) {
      const res = await supaGet(
        `${c.table}?select=${c.dateColumn}&${c.groupColumn}=eq.${g}${rf.supa}`
        + `&order=${c.dateColumn}.desc&limit=1`,
      );
      const j = await res.json();
      rows.push({ grp: g, newest: j[0]?.[c.dateColumn] ?? null });
    }
  } else {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select ${c.groupColumn} as grp, max(${c.dateColumn}) as newest
         from ${c.table} where true${rf.pg} group by ${c.groupColumn}`,
    );
    rows = q.rows;
  }

  const seen = new Map(rows.map(x => [
    String(x.grp),
    x.newest ? Math.floor((Date.now() - Date.parse(x.newest)) / 86_400_000) : null,
  ]));

  // minRowsRef (06.12.2026): eine Region, deren Rangliste des laufenden Sets an
  // den Tagen heute-2 und heute-1 nie minPlayers Diamant-II+-Spieler hatte, hat
  // nichts zu bewerten und wird ausgelassen (Set-19-Start: me1 und ru am 06.12.
  // mit 0 solchen Spielern, letzter bewerteter Tag 01.12.). Die Tage passen zu
  // maxLagDays 2: lief die Rangliste dort mit Spielern, muss der Marktwert-Lauf
  // desselben Tages Zeilen geschrieben haben.
  const ref = minRowsRefParts(c);
  const exempt = new Map();
  let refNote = '';
  if (ref) {
    const days = [utcDay(-2), utcDay(-1)];
    const q = await measureLadderByRegion(days);
    if (q.error) {
      refNote = ` (keine Ausnahmen, Rangliste nicht messbar: ${q.error})`;
    } else {
      for (const x of coverageExemptions(c.groups, q.rows, ref.minPlayers)) exempt.set(x.group, x.max);
      if (exempt.size) {
        refNote = `; ausgenommen, unter ${ref.minPlayers} Diamant-II+-Spielern in der Rangliste `
          + `${days.join('/')} (Set ${q.set}): ${[...exempt].map(([g, m]) => `${g}(${m})`).join(' ')}`;
      }
    }
  }
  const checked = c.groups.filter(g => !exempt.has(g));

  const stale = [];
  for (const g of checked) {
    const age = seen.get(g);
    if (age == null) stale.push(`${g}(nie)`);
    else if (age > c.maxLagDays) stale.push(`${g}(${age}d)`);
  }

  if (stale.length === 0) {
    const worst = Math.max(...[...seen].filter(([g, v]) => v != null && !exempt.has(g)).map(([, v]) => v), 0);
    return r('ok', `alle ${checked.length} ${c.groupColumn}s ≤ ${c.maxLagDays}d (ältestes ${worst}d)${refNote}`);
  }
  return r('broken',
    `${stale.length}/${checked.length} ${c.groupColumn}s über ${c.maxLagDays}d: ${stale.join(' ')}${refNote}`);
}

/**
 * Guide-Abdeckungs-Vertrag: welcher Anteil der gespielten Comps bekommt auf
 * der Comp-Liste eine MetaTFT-Anleitung?
 *
 * Beide Seiten driften unabhängig: MetaTFT clustert neu, unser Meta verschiebt
 * sich mit dem Patch. Sinkt der Schnitt, ist jeder Job grün und die
 * Anleitungen fehlen trotzdem auf einem wachsenden Teil der Comps. Die
 * `datei-frische` daneben sieht das strukturell nicht.
 *
 * Gemessen wird an der ausgelieferten Companion-Route, nicht an DB +
 * familyMap: die Route liefert je Comp das Ergebnis derselben Zuordnung wie
 * die Seite (`guideId` aus resolveGuideId — Familien-Treffer über alle
 * zusammengelegten Familien, sonst passendes MetaTFT-Brett). Die alte Messung
 * zählte nur exakte familyMap-Treffer, lag 08.10.2026 bei 68,2 % gegen 88,9 %
 * auf der Seite und hat an der 64-%-Grenze Fehlalarm-Mails ausgelöst (#19).
 * Die Bewertung steht in scripts/lib/guide-coverage.mjs, die auch
 * `npm run verify:coverage` nutzt.
 */
async function checkGuideCoverage(c, r) {
  // Set aus der Single Source of Truth, nicht aus dem Vertrag: sonst wäre der
  // Vertrag beim Set-Wechsel genau der Ort, an dem niemand nachzieht.
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (!c.url) return r('error', 'Vertrag ohne url');

  // Ein frischer Aufbau rechnet die ganze Comp-Liste neu (08.10. 5,5 s, bei
  // zaeher DB deutlich mehr), deshalb 60 s und ein zweiter Versuch nach 30 s.
  let body = null;
  let lastErr = '';
  for (let attempt = 0; attempt < 2 && body == null; attempt++) {
    if (attempt > 0) await new Promise((ok) => setTimeout(ok, 30_000));
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(60_000) });
      if (res.ok) body = await res.json();
      else lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err.message;
    }
  }
  if (body == null) return r('broken', `Comp-Liste nicht erreichbar (2 Versuche, zuletzt ${lastErr}): ${c.url}`);

  const out = evaluateGuideCoverage(body, {
    set,
    minRatio: c.minRatio,
    warnRatio: c.warnRatio,
    minFamilies: c.minFamilies,
    maxAgeHours: c.maxAgeHours,
  });
  return r(out.status, out.detail);
}

/**
 * Turnier-Zwischenstand: bekommt jedes laufende Turnier mit Quelle frische Zeilen?
 * Ein Frische-Vertrag auf die Tabelle allein geht nicht, zwischen den Turnieren
 * sind null neue Zeilen der Normalfall. Regeln: tft-live-standings.mjs.
 */
async function checkLiveStandings(c, r) {
  const now = Date.now();
  const tours = await (await supaGet('tft_tournaments?select=id,start_date,end_date&standings_sources=not.is.null')).json();
  const active = liveTournamentsToCheck(tours, now, c.skipTournaments ?? []);
  const rowsById = new Map();
  for (const t of active) {
    const res = await supaGet(`tft_tournament_live_standings?select=stage,fetched_at&tournament_id=eq.${encodeURIComponent(t.id)}&limit=1000`);
    rowsById.set(t.id, await res.json());
  }
  const out = evaluateLiveStandings(active, rowsById, { now, maxAgeHours: c.maxAgeHours, stageLagHours: c.stageLagHours });
  return r(out.status, out.detail);
}

/**
 * Knoepfe der Detailseite gegen die Unterzeilen der Liste (comp-board-buttons.mjs).
 * Holt die Liste und die Detailseiten der meistgespielten Comps von der echten Seite.
 */
async function checkCompBoardButtons(c, r) {
  if (!c.url) return r('error', 'Vertrag ohne url');
  const getJson = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  let list;
  try {
    list = await getJson(c.url);
  } catch (err) {
    return r('broken', `Comp-Liste nicht erreichbar (${err.message}): ${c.url}`);
  }
  const comps = compsToCheck(list, c.comps ?? 8);
  const details = new Map();
  for (const comp of comps) {
    try {
      // Dieselbe Anfrage wie die Seite (DETAIL_MIN_GAMES), trifft den Vorrat.
      const d = await getJson(`${c.url}&slug=${encodeURIComponent(comp.slug)}&minGames=${c.detailMinGames ?? 30}`);
      // Liste und Detail aus verschiedenen Tagen sind kein Fehler, nur nicht vergleichbar.
      if (d?.filters?.endDay === list?.filters?.endDay) details.set(comp.key, d?.comp ?? null);
    } catch (err) {
      console.warn(`[contracts] comp-board-buttons ${comp.key}: ${err.message}`);
    }
  }
  const out = evaluateCompBoardButtons(comps, details, { minChecked: c.minChecked ?? 5 });
  return r(out.status, out.detail);
}

/**
 * Abdeckungs-Vertrag im Differenz-Modus (`compareTo`): misst je Gruppe NUR den
 * Spiegelverzug Ziel↔Quelle, nicht das absolute Alter.
 *
 * Vorher mass der Supabase-Abdeckungsvertrag beides in einer Zahl — Quellalter
 * PLUS Spiegelverzug. Am 04.08.2026 meldete er oc1 mit 53 Tagen, obwohl oc1
 * am selben Tag gelaufen war und 951 Snapshots geschrieben hatte; es fehlte
 * nur der Spiegellauf. Eine Zahl, zwei Ursachen, keine Diagnose.
 *
 * Jetzt gilt die Arbeitsteilung: `*-hetzner` (maxLagDays 2) wacht über die
 * Frische an der Quelle, dieser hier über die Kette Quelle→Spiegel. Jeder
 * Vertrag sagt genau eine Sache. Wichtig: der Verzug wird gegen die Quelle
 * gemessen, nicht gegen heute — eine Region, die an der Quelle seit Wochen
 * still steht, ist hier korrekt grün und drüben rot.
 */
async function checkCoverageLag(c, r) {
  if (!isOnBox()) return r('skipped', 'Differenz-Vergleich braucht beide DBs (nur auf der Box)');

  // Der laufende Tag ist quellseitig ausgeschlossen: eine Region, die vor
  // Minuten fertig geschrieben wurde, wartet zwangsläufig bis zum nächsten
  // 6h-Spiegellauf. Ohne diesen Ausschluss meldet der Vertrag genau den
  // Normalbetrieb als Bruch — dieselbe Fehlalarm-Klasse, die er beheben soll,
  // nur durch die Hintertür (beim ersten Testlauf am 05.08. prompt passiert:
  // sg2 wurde 13:5x fertig und stand sofort mit "54d hinter Hetzner" drin).
  // `current_date` wäre die Uhr des DB-Servers; überall sonst im Modul ist
  // "heute" JS-UTC (`today()`). Zwei Definitionen im selben Lauf können sich
  // um einen Tag unterscheiden, also wird die eine Definition reingereicht.
  const rf = rowFilterParts(c);
  const pool = await hetznerPool();
  const q = await pool.query(
    `select ${c.groupColumn} as grp, max(${c.dateColumn}) as newest
       from ${c.table} where ${c.dateColumn}::date < $1::date${rf.pg}
       group by ${c.groupColumn}`,
    [today()],
  );
  const srcDay = new Map(q.rows.map(x => [
    String(x.grp),
    x.newest ? String(x.newest instanceof Date ? x.newest.toISOString().slice(0, 10) : x.newest).slice(0, 10) : null,
  ]));

  const behind = [];
  for (const g of c.groups) {
    const src = srcDay.get(g);
    if (!src) continue;   // an der Quelle nie vorhanden → Sache des Frische-Vertrags
    const res = await supaGet(
      `${c.table}?select=${c.dateColumn}&${c.groupColumn}=eq.${g}${rf.supa}`
      + `&order=${c.dateColumn}.desc&limit=1`,
    );
    const j = await res.json();
    const dst = j[0]?.[c.dateColumn] ? String(j[0][c.dateColumn]).slice(0, 10) : null;
    if (!dst) { behind.push(`${g}(nie gespiegelt)`); continue; }
    const lag = Math.round((Date.parse(src) - Date.parse(dst)) / 86_400_000);
    if (lag > c.maxLagDays) behind.push(`${g}(${lag}d hinter Hetzner)`);
  }

  return behind.length === 0
    ? r('ok', `alle ${c.groups.length} ${c.groupColumn}s ≤ ${c.maxLagDays}d hinter der Quelle`)
    : r('broken',
        `${behind.length}/${c.groups.length} ${c.groupColumn}s über ${c.maxLagDays}d Spiegelverzug: ${behind.join(' ')}`);
}

/**
 * Spiegel-Vertrag: Ziel muss ~so viele Rows haben wie die Quelle.
 *
 * Geprüft wird ein FENSTER (Default 7 Tage), das den laufenden Tag ausschliesst
 * — nicht der neueste Tag. Drei Gründe, alle am 05.08.2026 gemessen:
 *
 * 1. `max(snapshot_date)` ist per Konstruktion der Tag, der GERADE geschrieben
 *    wird. Der Spiegel läuft auf einem eigenen 6h-Timer (01/07/13/19:15 UTC),
 *    der zentrale Vertragslauf um 23:00. Am 04.08. meldete dieser Vertrag
 *    deshalb "72%, Sync läuft nicht", während jeder Sync-Lauf selbst 100%
 *    Parität meldete und beide DBs für alle 19 Tage seit dem 15.07.
 *    zeilengleich waren. Ein Vertrag mit vier Fehlalarmen pro Tag wird
 *    stummgeschaltet und schützt dann gar nichts.
 * 2. Ein Einzeltag kann im Rundlauf leer sein (am 04.08. hatten 13 von 15
 *    Regionen null Rows). Bei `src === 0` ging die alte Ratio auf 1 und der
 *    Vertrag wurde vakuum-grün.
 * 3. Das Sync-Script hat ein rollierendes Fenster (`--window 3`). Fällt der
 *    Sync länger als drei Tage aus, ist der herausgefallene Tag DAUERHAFT
 *    ungespiegelt — genau die Klasse des Vorfalls 24.07.–03.08. (38.197
 *    nachgezogene Snapshots). Ein Einzeltags-Check sah das nach der Recovery
 *    nie wieder; die Fenstersumme sieht es.
 *
 * `minRatio` bleibt bewusst unangetastet — der Fehler lag im Messzeitpunkt,
 * nicht in der Schwelle. Die Schwelle ratio-basiert zu definieren ("neuester
 * Tag, der die Ratio erfüllt") wäre eine Tautologie: der Vertrag könnte dann
 * per Konstruktion nie brechen.
 */
async function checkMirror(c, r) {
  if (!isOnBox()) return r('skipped', 'Mirror-Vergleich braucht beide DBs (nur auf der Box)');

  const windowDays = c.windowDays ?? 7;
  const from = utcDay(-windowDays);
  const to = utcDay(-1);
  const span = `${from}…${to}`;

  const src = await pgCountInRange(c.table, c.dateColumn, from, to);
  // src === 0 ist KEIN Erfolg: dann hat die Quelle eine ganze Woche nichts
  // produziert. Das ist ein Fall für den Frische-Vertrag, aber stillschweigend
  // grün darf er hier nicht werden.
  if (src === 0) {
    return r('broken', `${span}: Hetzner hat im Fenster keine Rows — Quelle prüfen`);
  }

  const dst = await supaCount(
    c.table,
    `&${c.dateColumn}=gte.${from}&${c.dateColumn}=lte.${to}`,
  );
  const ratio = dst / src;

  return ratio >= c.minRatio
    ? r('ok', `${span}: Supabase ${dst} / Hetzner ${src} (${(ratio * 100).toFixed(0)}%)`)
    : r('broken',
        `${span}: Supabase hat nur ${dst} von ${src} Hetzner-Rows ` +
        `(${(ratio * 100).toFixed(0)}%, erwartet ${(c.minRatio * 100).toFixed(0)}%) — Sync läuft nicht`);
}

/**
 * Für Driver: prüft am Ende des Laufs den eigenen Vertrag.
 *
 * Default ist BEWUSST nicht-fatal. Die Marktwert- und Crawl-Units hängen über
 * `OnSuccess=` aneinander; ein Exit != 0 wegen Vertragsbruch würde die Kette
 * abreissen und damit mehr kaputtmachen, als die Meldung wert ist. Der Driver
 * meldet also laut ins Journal, und der zentrale Timer-Lauf
 * (`check-contracts.mjs`, hängt in keiner Kette) ist der, der hart failt.
 *
 * `{ strict: true }` nur für Driver verwenden, an denen kein OnSuccess hängt.
 */
export async function assertContracts(ids, { strict = false } = {}) {
  loadEnv();
  const wanted = new Set(Array.isArray(ids) ? ids : [ids]);
  const all = loadContracts().filter(c => wanted.has(c.id));
  const missing = [...wanted].filter(id => !all.some(c => c.id === id));
  if (missing.length) throw new Error(`Unbekannter Vertrag: ${missing.join(', ')}`);

  const results = [];
  for (const c of all) results.push(await checkContract(c));
  await closePools();

  const bad = results.filter(x => x.status === 'broken' || x.status === 'error');
  for (const x of results) console.log(`[contract] ${x.status.padEnd(7)} ${x.id} — ${x.detail}`);
  if (bad.length) {
    const msg = `Vertrag verletzt: ${bad.map(b => `${b.id} (${b.detail})`).join('; ')}`;
    if (strict) throw new Error(msg);
    console.error(`[contract] WARNUNG — ${msg}`);
    console.error('[contract] Lauf wird nicht abgebrochen (OnSuccess-Kette). '
      + 'Der zentrale Check meldet das hart.');
  }
  return results;
}

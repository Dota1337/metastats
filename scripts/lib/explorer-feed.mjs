// Explorer-Zufluss aus dem Nachtlauf (Plan 04.12.2026, Weg C).
//
// Der Data Explorer las bis 04.12.2026 nur tft_player_match_cache — gefuellt
// vom Marktwert-Lauf, der Regionen mit leerer Rangliste ueberspringt. Zwei Tage
// nach Set-19-Start hielt er 306 Bretter. Jetzt schreibt der Nachtlauf
// (collect-tft-allranks.mjs) jedes Spiel, das er fuer die Tagesstatistik
// ZAEHLT, mit allen 8 Spielern in eine Tagesdatei je Region; der Explorer-Bau
// (build-explorer-store.mjs) liest sie zusaetzlich.
//
// Ablage: <root>/<set>/<tag>/
//   <region>.<runId>.ndjson.gz  — unveraenderlich, eine Zeile je Brett
//   <region>.json               — Zeiger auf die gueltige Datei (atomar ersetzt)
// Ohne Zeiger gilt der Tag der Region als nicht geliefert; ein abgebrochener
// Lauf hinterlaesst nur eine .tmp-Datei, die der naechste Lauf wegraeumt.
//
// Zeilenformat = Spalten von rawSql (build-explorer-store.mjs) ohne fetched_ms;
// gebaut mit demselben Zeilenbauer wie der Cache (buildCachedRow), damit Comp-
// Schluessel, Units und Traits gleich klassifiziert sind.
//
// Nur das laufende Set: der Nachtlauf liefert nur, wenn sein Label-Set das aus
// public/tft-set.json ist, und aggregateMatch zaehlt nur Spiele dieses Sets —
// Spiele eines beendeten Sets landen also nie hier. Der Bau liest und loescht
// nur den Ordner des laufenden Sets; Ordner beendeter Sets bleiben unberuehrt.
//
// Schalter: EXPLORER_FEED=0 (Nachtlauf schreibt nichts), EXPLORER_FEED_READ=0
// (Bau liest nichts, Ergebnis wie vor dem 04.12.2026), EXPLORER_FEED_DIR.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { buildCachedRow } from './tft-match-cache-pg.mjs';

export const FEED_VERSION = 1;
export const FEED_ROOT_DEFAULT = '/mnt/HC_Volume_105869432/explorer-feed';
const TMP_MAX_AGE_MS = 6 * 3_600_000;
const STALE_FILE_AGE_MS = 24 * 3_600_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REGION_RE = /^[a-z0-9]+$/;

export function feedRoot(env = process.env) {
  return env.EXPLORER_FEED_DIR || FEED_ROOT_DEFAULT;
}

export function feedEnabled(env = process.env) {
  return env.EXPLORER_FEED !== '0';
}

/** Darf der Lauf liefern? Nur das laufende Set, nur volle Tage. */
export function feedAllowed({ env = process.env, mode, skipSupabase, labelSet, fileSet }) {
  if (!feedEnabled(env)) return 'EXPLORER_FEED=0';
  if (skipSupabase) return '--no-supabase';
  if (mode === 'today') return 'Teiltag (--mode today)';
  if (!(Number(labelSet) > 0) || Number(labelSet) !== Number(fileSet)) return `Set ${labelSet} ist nicht das laufende Set ${fileSet}`;
  return null;
}

/**
 * Kennung eines Spielers fuer den Explorer. Riot liefert Bots alle als „BOT“
 * (03.12.2026: 4.469 Bretter in 2.443 Spielen) — der Explorer-Schluessel
 * (Partie+Spieler) wuerde sie zusammenwerfen, die Tagesstatistik zaehlt jedes.
 * Darum „BOT#<Platz in der Teilnehmerliste>“: je Partie eindeutig, bei einem
 * Nachlauf derselben Partie gleich.
 */
export function feedPlayerKey(puuid, index) {
  return puuid === 'BOT' ? `BOT#${index}` : puuid;
}

/** 8 Zeilen (eine je Spieler) eines gezaehlten Spiels. */
export function feedRowsForMatch(rawMatch, region) {
  const out = [];
  const parts = rawMatch?.info?.participants || [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p?.puuid) continue;
    const key = feedPlayerKey(p.puuid, i);
    // buildCachedRow sucht den Spieler per puuid — bei mehreren „BOT“ faende
    // es immer den ersten. Fuer Bots daher die Partie mit eindeutiger Kennung.
    const m = key === p.puuid ? rawMatch : {
      ...rawMatch,
      info: { ...rawMatch.info, participants: parts.map((q, j) => (j === i ? { ...q, puuid: key } : q)) },
    };
    const r = buildCachedRow(m, key, region);
    if (!r) continue;
    out.push({
      match_id: r.match_id,
      puuid: r.puuid,
      game_datetime: r.game_datetime,
      placement: r.placement,
      level: r.level,
      last_round: r.last_round,
      gold_left: r.gold_left,
      total_damage: r.total_damage,
      comp_cluster_key: r.comp_cluster_key,
      // Als Text wie `units::text` aus Postgres — der Bau zerlegt beide gleich.
      units: JSON.stringify(r.units ?? []),
      traits: JSON.stringify(r.traits ?? []),
    });
  }
  return out;
}

function sha1File(p) {
  const h = crypto.createHash('sha1');
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function writeJsonAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}

/**
 * Schreiber fuer einen Regionen-Tag. Fehler setzen ihn still (mit einer
 * Logzeile) ausser Betrieb — der Nachtlauf darf nie an ihm scheitern.
 */
export function openFeedWriter({ root = feedRoot(), set, day, region, log = console.log, now = Date.now() }) {
  if (!DAY_RE.test(String(day)) || !REGION_RE.test(String(region)) || !(Number(set) > 0)) {
    throw new Error(`Zufluss: ungueltig (set ${set}, Tag ${day}, Region ${region})`);
  }
  const dir = path.join(root, String(set), String(day));
  fs.mkdirSync(dir, { recursive: true });
  // Reste abgebrochener Laeufe dieser Region.
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(`.${region}.`) || !f.endsWith('.tmp')) continue;
    try { if (now - fs.statSync(path.join(dir, f)).mtimeMs > TMP_MAX_AGE_MS) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* egal */ }
  }
  const runId = `${now.toString(36)}${process.pid.toString(36)}`;
  const file = `${region}.${runId}.ndjson.gz`;
  const tmp = path.join(dir, `.${region}.${runId}.tmp`);
  const out = fs.createWriteStream(tmp);
  const gz = zlib.createGzip({ level: 6 });
  let broken = null;
  let rows = 0;
  let matches = 0;
  let state = 'open';
  const fail = (err) => {
    if (broken) return;
    broken = err;
    log(`  [feed] Schreiben fehlgeschlagen (${err?.message || err}) — Tag ${day} ${region} ohne Explorer-Zufluss`);
  };
  gz.on('error', fail);
  out.on('error', fail);
  gz.pipe(out);
  const finished = new Promise((resolve) => { out.on('close', resolve); });

  return {
    dir, file, runId,
    get rows() { return rows; },
    get broken() { return broken; },
    add(rawMatch) {
      if (broken || state !== 'open') return;
      try {
        const lines = feedRowsForMatch(rawMatch, region);
        if (!lines.length) return;
        gz.write(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        rows += lines.length;
        matches++;
      } catch (err) { fail(err); }
    },
    /** Datei festschreiben + Zeiger ersetzen. true = geliefert. */
    async commit(extra = {}) {
      if (state !== 'open') return false;
      state = 'committing';
      gz.end();
      await finished;
      if (broken) { try { fs.rmSync(tmp, { force: true }); } catch { /* egal */ } state = 'failed'; return false; }
      try {
        const final = path.join(dir, file);
        fs.renameSync(tmp, final);
        const pointer = {
          v: FEED_VERSION, set: Number(set), day, region, runId, file,
          sha1: sha1File(final), bytes: fs.statSync(final).size, matches, rows,
          at: new Date().toISOString(), ...extra,
        };
        writeJsonAtomic(path.join(dir, `${region}.json`), pointer);
        // Alte Laeufe derselben Region: erst nach einem Tag weg (ein laufender
        // Bau koennte sie gerade lesen).
        for (const f of fs.readdirSync(dir)) {
          if (f === file || !f.startsWith(`${region}.`) || !f.endsWith('.ndjson.gz')) continue;
          try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > STALE_FILE_AGE_MS) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* egal */ }
        }
        state = 'committed';
        log(`  [feed] ${day} ${region}: ${matches} Spiele / ${rows} Bretter → ${file}`);
        return true;
      } catch (err) {
        fail(err);
        try { fs.rmSync(tmp, { force: true }); } catch { /* egal */ }
        state = 'failed';
        return false;
      }
    },
    /** Verwerfen (Abbruch, Supabase nicht geschrieben). */
    async abort(why) {
      if (state !== 'open') return;
      state = 'aborted';
      gz.end();
      await finished;
      try { fs.rmSync(tmp, { force: true }); } catch { /* egal */ }
      if (why) log(`  [feed] ${day} ${region}: nicht geliefert (${why})`);
    },
  };
}

/**
 * Gueltige Tagesdateien eines Sets fuer [fromDay, toDay] (Sammeltage). Liest
 * nur Zeiger; fehlt die Datei des Zeigers, gilt der Tag als nicht geliefert.
 */
export function listFeedFiles({ root = feedRoot(), set, fromDay, toDay, log = () => {} }) {
  const base = path.join(root, String(set));
  let days;
  try { days = fs.readdirSync(base).filter((d) => DAY_RE.test(d) && d >= fromDay && d <= toDay).sort(); } catch { return []; }
  const out = [];
  for (const day of days) {
    const dir = path.join(base, day);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names.sort()) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      let ptr;
      try { ptr = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch (e) { log(`  [feed] Zeiger ${day}/${n} unlesbar (${e.message})`); continue; }
      if (ptr?.v !== FEED_VERSION || Number(ptr.set) !== Number(set) || ptr.day !== day || !REGION_RE.test(String(ptr.region))
        || typeof ptr.file !== 'string' || ptr.file.includes('/') || ptr.file.includes('\\')) {
        log(`  [feed] Zeiger ${day}/${n} passt nicht — uebersprungen`);
        continue;
      }
      const p = path.join(dir, ptr.file);
      if (!fs.existsSync(p)) { log(`  [feed] ${day}/${ptr.file} fehlt — uebersprungen`); continue; }
      const at = Date.parse(ptr.at);
      out.push({
        id: `${day}/${ptr.region}/${ptr.runId}`, day, region: ptr.region, path: p,
        rows: Number(ptr.rows) || 0, at: Number.isFinite(at) ? at : null,
      });
    }
  }
  return out;
}

export function feedReadEnabled(env = process.env) {
  return env.EXPLORER_FEED_READ !== '0';
}

// Spalten wie rawSql in build-explorer-store.mjs; fetched_ms bleibt leer, damit
// Datei-Zeilen den Wasserstand (Ankunft in Postgres) nie verschieben.
export const FEED_COLUMNS = {
  match_id: 'VARCHAR', puuid: 'VARCHAR', game_datetime: 'BIGINT',
  placement: 'INTEGER', level: 'INTEGER', last_round: 'INTEGER', gold_left: 'INTEGER', total_damage: 'INTEGER',
  comp_cluster_key: 'VARCHAR', units: 'VARCHAR', traits: 'VARCHAR',
};

const sqlLit = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** DuckDB: Tagesdateien → Tabelle mit rk_key (wie rawk), nur Spiele im Fenster. */
export function feedReadSql({ table, paths, wMs, endMs, limit = 0 }) {
  if (!paths.length) throw new Error('feedReadSql: keine Dateien');
  const cols = Object.entries(FEED_COLUMNS).map(([k, t]) => `${k}: ${sqlLit(t)}`).join(', ');
  return `CREATE TABLE ${table} AS
  SELECT md5_number_upper(match_id || puuid) AS rk_key, match_id, puuid, game_datetime, NULL::BIGINT AS fetched_ms,
    placement, level, last_round, gold_left, total_damage, comp_cluster_key, units, traits
  FROM read_json([${paths.map(sqlLit).join(', ')}], format = 'newline_delimited', compression = 'gzip',
    columns = {${cols}})
  WHERE match_id IS NOT NULL AND puuid IS NOT NULL
    AND game_datetime >= ${Number(wMs)} AND game_datetime < ${Number(endMs)}${limit ? `\n  LIMIT ${Number(limit)}` : ''}`;
}

/** Tage eines Sets vor keepFrom loeschen (nur der Bau, nach dem Tausch). */
export function pruneFeedDays({ root = feedRoot(), set, keepFrom }) {
  const base = path.join(root, String(set));
  const removed = [];
  let days;
  try { days = fs.readdirSync(base).filter((d) => DAY_RE.test(d) && d < keepFrom); } catch { return removed; }
  for (const d of days) { fs.rmSync(path.join(base, d), { recursive: true, force: true }); removed.push(d); }
  return removed;
}

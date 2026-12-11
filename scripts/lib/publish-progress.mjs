// Veroeffentlichen ohne Totalverlust (Welle 1, 11.12.2026). Reine Bausteine
// fuer scripts/publish-snapshot-bundle.mjs — der Herausgeber selbst ist ein
// Treiber und wird nie lokal gestartet, deshalb liegt alles Pruefbare hier.
//
// Anlass (Journal 10.12.2026, MEZ): Listen um 15:49 fertig, die Detail-Welle
// lief bis zum 8-h-Abbruch durch systemd um 20:41 — das Manifest wird nur am
// Ende geschrieben, also war die ganze Arbeit des Tages verloren. Drei Teile:
//   1. Zeitbudget: neue Detail-Abfragen nur bis ~7 h nach Prozessstart, die
//      zweiten Versuche hoechstens bis 7 h 30 — danach Schluss-Manifest.
//      Nicht versuchte Abfragen tragen den Vorlauf weiter und zaehlen nicht
//      als Fehler (sonst endete jeder lange Tag mit Exit 1 ueber die 2-%-Regel).
//   2. Reihenfolge: die Achse mit der meisten Nachfrage zuerst (3 Tage, alle
//      Raenge: 325 von 333 Matrix-Abrufen am 10.12.), dann Ziel fuer Ziel.
//   3. Zwischenstand nach den Listen: Basis + neue Listen, Kopfwerte (Bauzeit,
//      Endtag, Patches) bleiben die der Basis. Nur das Schluss-Manifest stellt
//      sie um. Sonst lehnte der Fenster-Waechter der Seite (snapshot-lookup.ts,
//      Endtag E oder E+1) alle noch alten Detail-Staende ab, und die Waechter
//      auf die Bauzeit wuerden blind (logic-flow-critic 11.12.).

/** Neue Detail-Abfragen bis hierhin (ab Prozessstart). Notschalter: Env. */
export const DETAIL_DEADLINE_MS = 7 * 60 * 60 * 1000;
/** Zweite Versuche (Details, Listen) hoechstens bis hierhin. */
export const HARD_DEADLINE_MS = 7.5 * 60 * 60 * 1000;
/** Grund im Ergebnis einer nicht versuchten Abfrage. */
export const BUDGET_REASON = 'zeitbudget';

function msFromEnv(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Uhr des Laufs. `detailOpen()` = neue Detail-Abfragen erlaubt, `until(ms)` =
 * Ende eines Zusatzbudgets, gedeckelt auf die harte Grenze.
 * PUBLISH_DETAIL_DEADLINE_MS / PUBLISH_HARD_DEADLINE_MS ueberschreiben.
 */
export function runClock({ start, env = process.env, now = Date.now } = {}) {
  const detailMs = msFromEnv(env.PUBLISH_DETAIL_DEADLINE_MS, DETAIL_DEADLINE_MS);
  const hardMs = Math.max(detailMs, msFromEnv(env.PUBLISH_HARD_DEADLINE_MS, HARD_DEADLINE_MS));
  const detailStopAt = start + detailMs;
  const hardStopAt = start + hardMs;
  return {
    detailStopAt,
    hardStopAt,
    detailOpen: () => now() < detailStopAt,
    hardOpen: () => now() < hardStopAt,
    until: (budgetMs) => Math.min(now() + budgetMs, hardStopAt),
  };
}

/** Rang einer Achse: kleiner = frueher. 3 Tage + alle Raenge zuerst. */
export function axisRank(axis) {
  if (axis.days === 3 && axis.bucket === 'all') return 0;
  if (axis.bucket === 'all') return 1;
  return 2;
}

/**
 * Detail-Abfragen Achse fuer Achse statt Ziel fuer Ziel. Innerhalb eines
 * Rangs bleibt die Reihenfolge der Achsen (Patch, Region, Tage, Rang) und der
 * Ziele wie bisher. `keep(axis)` filtert Achsen (Teil-Lauf).
 */
export function orderedDetailPerms(targets, { patches, regions, days, buckets, minGames, keep = () => true }) {
  const axes = [];
  for (const patch of patches) {
    for (const region of regions) {
      for (const d of days) {
        for (const bucket of buckets) {
          const axis = { patch, region, days: d, bucket };
          if (keep(axis)) axes.push(axis);
        }
      }
    }
  }
  const ranked = axes.map((a, i) => ({ a, i, r: axisRank(a) }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map(x => x.a);
  const perms = [];
  for (const axis of ranked) {
    for (const t of targets) perms.push({ ...axis, minGames, slug: t.slug, family: t.family });
  }
  return perms;
}

function nextDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Darf nach den Listen ein Zwischenstand geschrieben werden? Grund als Text,
 * null = ja. Gatter wie die Schlusswaechter, aber nur ueber FRISCHE Uploads
 * der Listen (Wiederverwendung und Weitertragen zaehlen nicht — sonst waere
 * das Gatter immer offen, logic-flow-critic 11.12.).
 */
export function intermediateBlocker({ base, runPatches, dataEnd, uploaded, gauged, deadEndpoints, flags }) {
  if (flags.dryRun) return 'Probelauf';
  if (flags.endpointFilter || flags.listingOnly) return 'Teil-Lauf von Hand';
  if (!base || !base.entries || typeof base.entries !== 'object') return 'keine Basis';
  if (base.patches?.current !== runPatches?.current || (base.patches?.previous ?? null) !== (runPatches?.previous ?? null)) {
    return `Patch wechselt (Basis ${base.patches?.current ?? '—'}, Lauf ${runPatches?.current ?? '—'})`;
  }
  // Listen mit Endtag > Basis + 1 sieht die Seite erst mit dem neuen Endtag.
  if (dataEnd && base.dataThrough && dataEnd > nextDay(base.dataThrough)) {
    return `Endtag springt (Basis ${base.dataThrough}, Lauf ${dataEnd})`;
  }
  if (!uploaded) return '0 Listen frisch hochgeladen';
  if (gauged > 0 && uploaded / gauged < 0.5) return `nur ${uploaded}/${gauged} Listen frisch`;
  if (deadEndpoints.length > 0) return `Endpoint ohne Erfolg: ${deadEndpoints.join(', ')}`;
  return null;
}

/**
 * Zwischenstand: alle Kopfwerte der Basis, Eintraege = Basis + Neues (neu
 * gewinnt je Schluessel). Entfernen darf nur das Schluss-Manifest.
 */
export function intermediateManifest(base, newEntries, { stage, at, runId }) {
  return {
    ...base,
    stage,
    writtenAt: at,
    runId,
    entries: { ...base.entries, ...newEntries },
  };
}

/** Zeitstempel fuer „welcher Stand ist neuer": Schreibzeit, sonst Bauzeit. */
export function manifestStamp(m) {
  const s = m?.writtenAt ?? m?.builtAt;
  return typeof s === 'string' && Number.isFinite(Date.parse(s)) ? Date.parse(s) : null;
}

/**
 * Basis des Laufs: die lokale Kopie, wenn sie neuer ist als die Datei im
 * Speicher. Die oeffentliche Datei liegt bis ~80 s im Zwischenspeicher
 * (Falle Teil-Laeufe: 4.760 → 1.194 Eintraege) — ein Lauf direkt nach einem
 * anderen auf derselben Box laese sonst den Stand davor.
 */
export function pickBase(remote, local) {
  // Ohne lesbare Datei im Speicher bleibt alles wie bisher (der Aufrufer
  // entscheidet ueber Abbruch) — die Kopie ersetzt nie einen Fehlschlag.
  if (!remote) return { manifest: remote, source: 'speicher' };
  const r = manifestStamp(remote);
  const l = manifestStamp(local);
  if (l == null || !local?.entries || typeof local.entries !== 'object') return { manifest: remote, source: 'speicher' };
  if (r == null) return { manifest: remote, source: 'speicher' };
  return l > r ? { manifest: local, source: 'kopie' } : { manifest: remote, source: 'speicher' };
}

/** Ort der lokalen Kopie: Zustandsordner des Dienstes, von Hand derselbe. */
export function localCopyPath(env = process.env, exists) {
  const dir = env.STATE_DIRECTORY?.split(':')[0]
    || (exists('/var/lib/metastats-comp-trend') ? '/var/lib/metastats-comp-trend' : null);
  return dir ? `${dir}/manifest-last.json` : null;
}

/**
 * Comp-Zusammenlegungen fuers Manifest (Welle 1, 11.12.2026). Die Seite las
 * sie je Sicht frisch aus der DB; build-comp-merges schreibt neue zu Beginn
 * jedes Herausgeber-Laufs — ab dann passte kein gespeicherter Detail-Stand
 * mehr zur Kennung (|m14 → |m20 am 10.12.), bis das neue Manifest kam. Im
 * Manifest wechseln Liste, Detail und Zuordnung gemeinsam. `hash` geht in den
 * Schluessel der Katalog-Sicht der Seite (nie die Bauzeit, perf-critic).
 */
export function compMergesField(set, rows, hashFn) {
  if (!Number.isInteger(set) || !Array.isArray(rows)) return null;
  const clean = [];
  for (const r of rows) {
    if (!r || typeof r.patch_family !== 'string' || typeof r.from_key !== 'string' || typeof r.to_key !== 'string') return null;
    clean.push({ patch_family: r.patch_family, from_key: r.from_key, to_key: r.to_key });
  }
  clean.sort((a, b) => (a.patch_family < b.patch_family ? -1 : a.patch_family > b.patch_family ? 1 : 0)
    || (a.from_key < b.from_key ? -1 : a.from_key > b.from_key ? 1 : 0)
    || (a.to_key < b.to_key ? -1 : a.to_key > b.to_key ? 1 : 0));
  return { set, hash: hashFn(JSON.stringify(clean)), rows: clean };
}

/**
 * Ein Schreiber fuer das Manifest. `write(body, stage)` laeuft nacheinander;
 * nach `final` nimmt der Schreiber keine Zwischenstaende mehr an (sonst holte
 * ein spaeter Zwischenstand vom Schluss entfernte Schluessel zurueck).
 * `pending()` = laufendes Schreiben (SIGTERM wartet darauf).
 */
export function manifestWriter(write) {
  let chain = Promise.resolve();
  let finalStarted = false;
  let inFlight = null;
  return {
    write(body, stage) {
      if (finalStarted) return Promise.resolve({ skipped: 'Schluss schon begonnen' });
      if (stage === 'final') finalStarted = true;
      const job = chain.then(() => write(body, stage));
      chain = job.catch(() => {});
      inFlight = job;
      job.finally(() => { if (inFlight === job) inFlight = null; }).catch(() => {});
      return job;
    },
    pending: () => inFlight,
    get finalStarted() { return finalStarted; },
  };
}

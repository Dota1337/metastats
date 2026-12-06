// Ablage der Riot-Spieldaten auf der Box (Teil 3, 3-Stunden-Stuecke).
//
// Je Sammeltag und Region ein Ordner:
//   <root>/<Tag>/<Region>/m/<Spiel-ID>.json.gz   ein Spiel, wie Riot es liefert
//   <root>/<Tag>/<Region>/players.json           Stand je Spieler (Stuecke)
//   <root>/<Tag>/<Region>/final-order.json       Reihenfolge des Nachtlaufs (Vergleich)
// Eine Datei je Spiel statt angehaengter Sammeldatei: jedes Schreiben ist
// tmp + rename, ein abgebrochener Lauf hinterlaesst nie eine halbe Zeile, und
// der Nachtlauf findet ein Spiel ohne Suchen. Unlesbare Dateien (Stromausfall
// direkt nach dem Umbenennen) gelten als fehlend und werden neu geholt.
//
// Riot-Spieldaten aendern sich nach Spielende nicht — ein Spiel aus der Ablage
// ist dasselbe wie ein frisch geholtes. Darauf beruht, dass der Nachtlauf mit
// Ablage dieselben Tageszahlen schreibt wie ohne.
//
// Aufbewahrung (User 06.12.2026): STORE_KEEP_DAYS Sammeltage, damit sich nach
// einer Regelaenderung das ganze Fenster der Seite nachzaehlen laesst
// (recount-comp-day.mjs). Bis dahin nur D und D-1 — der 04.12.2026 war deshalb
// verloren. Aufgeraeumt wird in jedem Stueck und am Ende des Nachtlaufs.

import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { join } from 'node:path';

export const STORE_FORMAT = 1;
export const DEFAULT_STORE_ROOT = '/mnt/HC_Volume_105869432/metastats-tft-slices';
// 40 Sammeltage (User 06.12.2026, vorher kurz 9): nachzaehlbar sind damit nicht
// nur die Fenster der Listen (7 Tage, DAYS_MAX in app/lib/tft-filters.ts),
// sondern auch die 30-Tage-Verlaufskurve (COMP_TREND_WINDOW_DAYS) und der
// Vergleich mit dem Vorpatch (laengster Patch plus Vorpatch, wie
// SHADOW_KEEP_DAYS im Writer). Ein voller Tag ~0,5 GB (05.12.2026: 494 MB),
// zusammen ~20 GB. Test haelt >= DAYS_MAX + 2 und >= COMP_TREND_WINDOW_DAYS + 2.
export const STORE_KEEP_DAYS = 40;
// Weniger als der laufende Tag und sein Vortag raeumt nie auf: eine leere oder
// zu kurze Liste wuerde sonst auch das laufende Stueck loeschen.
export const STORE_MIN_KEEP_DAYS = 2;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REGION_RE = /^[a-z0-9]{2,6}$/;
// Riot-Spiel-IDs: EUW1_8062747345, KR_7781…, ME1_… — schuetzt zugleich die Pfade.
export const MATCH_ID_RE = /^[A-Z0-9]{2,6}_\d{5,15}$/;

export function storeRoot(env = process.env) {
  return env.TFT_SLICE_STORE || DEFAULT_STORE_ROOT;
}

/** Vortag eines YYYY-MM-DD. */
export function prevDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** Die `n` Sammeltage bis `day` einschliesslich, neuester zuerst. Wirft bei n < 2. */
export function recentDays(day, n) {
  if (!DAY_RE.test(String(day)) || !Number.isInteger(n) || n < STORE_MIN_KEEP_DAYS) {
    throw new Error(`recentDays: Tag ${day} / Anzahl ${n} ungueltig (mindestens ${STORE_MIN_KEEP_DAYS})`);
  }
  const out = [day];
  while (out.length < n) out.push(prevDay(out[out.length - 1]));
  return out;
}

function atomicWrite(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * @param {string} root
 * @param {string} day YYYY-MM-DD (Sammeltag)
 * @param {string} region
 */
export function openMatchStore(root, day, region) {
  if (!DAY_RE.test(day)) throw new Error(`Ablage: ungueltiger Tag ${day}`);
  if (!REGION_RE.test(region)) throw new Error(`Ablage: ungueltige Region ${region}`);
  const dir = join(root, day, region);
  const mdir = join(dir, 'm');
  let ids = null;
  const index = () => {
    if (ids) return ids;
    ids = new Set();
    let names = [];
    try { names = readdirSync(mdir); } catch { /* noch leer */ }
    for (const f of names) if (f.endsWith('.json.gz')) ids.add(f.slice(0, -'.json.gz'.length));
    return ids;
  };
  const file = (id) => join(mdir, `${id}.json.gz`);

  return {
    dir,
    has: (id) => index().has(id),
    size: () => index().size,
    /** Rohdaten eines Spiels oder null (fehlt / unlesbar — dann wird es geloescht). */
    get(id) {
      if (!index().has(id)) return null;
      try {
        const j = JSON.parse(gunzipSync(readFileSync(file(id))).toString('utf8'));
        if (j?.v !== STORE_FORMAT || j.id !== id || !j.m) throw new Error('Format');
        return j.m;
      } catch {
        index().delete(id);
        try { unlinkSync(file(id)); } catch { /* schon weg */ }
        return null;
      }
    },
    /** Legt ein Spiel ab. false bei unbrauchbarer ID. Wirft bei Schreibfehlern. */
    put(id, raw) {
      if (!MATCH_ID_RE.test(id) || !raw) return false;
      if (index().has(id)) return true;
      mkdirSync(mdir, { recursive: true });
      atomicWrite(file(id), gzipSync(JSON.stringify({ v: STORE_FORMAT, id, m: raw })));
      index().add(id);
      return true;
    },
    readJson(name) {
      try {
        const j = JSON.parse(readFileSync(join(dir, name), 'utf8'));
        if (j?.v !== STORE_FORMAT || j.day !== day || j.region !== region) return null;
        return j;
      } catch {
        return null;
      }
    },
    writeJson(name, body) {
      mkdirSync(dir, { recursive: true });
      atomicWrite(join(dir, name), JSON.stringify({ ...body, v: STORE_FORMAT, day, region }));
    },
    /** Grosse Ergebnisse (Schatten-Payload) gepackt ablegen / lesen. */
    writeGz(name, body) {
      mkdirSync(dir, { recursive: true });
      atomicWrite(join(dir, name), gzipSync(JSON.stringify({ v: STORE_FORMAT, day, region, body })));
    },
    readGz(name) {
      try {
        const j = JSON.parse(gunzipSync(readFileSync(join(dir, name))).toString('utf8'));
        return j?.v === STORE_FORMAT && j.day === day && j.region === region ? j.body : null;
      } catch {
        return null;
      }
    },
    /** Reste abgebrochener Schreibvorgaenge entfernen (nur unter der Sperre aufrufen). */
    cleanTmp() {
      let n = 0;
      for (const d of [dir, mdir]) {
        let names = [];
        try { names = readdirSync(d); } catch { continue; }
        for (const f of names) {
          if (!f.endsWith('.tmp')) continue;
          try { unlinkSync(join(d, f)); n++; } catch { /* egal */ }
        }
      }
      return n;
    },
  };
}

/**
 * Loescht alle Tagesordner ausser `keepDays`. Gibt die geloeschten Tage zurueck.
 * Mit weniger als STORE_MIN_KEEP_DAYS Tagen geschieht nichts.
 */
export function pruneStore(root, keepDays) {
  if (!Array.isArray(keepDays) || keepDays.length < STORE_MIN_KEEP_DAYS) return [];
  let names = [];
  try { names = readdirSync(root); } catch { return []; }
  const removed = [];
  for (const d of names) {
    if (!DAY_RE.test(d) || keepDays.includes(d)) continue;
    rmSync(join(root, d), { recursive: true, force: true });
    removed.push(d);
  }
  return removed;
}

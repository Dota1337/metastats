// Patch-Aufloesung des Snapshot-Publishers (10.12.2026) — welcher Patch ist
// „current", welcher „previous". Eigenes Modul ohne Seiteneffekte, damit die
// Rueckfall-Kette getestet ist (der Treiber darf lokal nie laufen).
//
// Warum: Am 10.12.2026 scheiterte die Probe des Publishers (schwerste Liste,
// 502 unter DB-Last). Der Rueckfall nahm den Patch aus dem Manifest von
// gestern (19.1b), obwohl die DB schon 19.1c kannte — jede Antwort der Seite
// trug 19.1c, wurde als Patch-Abweichung verworfen, nichts wurde
// veroeffentlicht. Im zweiten Lauf desselben Tages kam current aus der Probe,
// der Vorpatch aber aus dem Manifest (19.1 statt 19.1b).
//
// Reihenfolge (die Seite gewinnt, denn ihre Antworten tragen ihre Sicht):
//   1. comps-Probe (filters.patch) — wie bisher, liefert auch den Endtag
//   2. Patch-Liste der Seite (/api/tft/available-patches, mit _pub-Zusatz —
//      ohne ihn liefert die Edge bis zu 6 h + 24 h alte Listen)
//   3. DB-Zeilen (get_tft_available_patches(30)) nach derselben Regel wie die
//      Seite (patchListView) und die Vorab-Rechnung: establishedPatches mit
//      dem Set der Box, previousPatchOf. Nur mit bekanntem Set und ohne Zeile
//      eines neueren Sets (Box noch nicht nachgezogen).
//   4. Manifest des Vorlaufs — current nur, wenn sonst nichts; Vorpatch nur,
//      wenn das Manifest denselben current hat und er im selben Set liegt.
// Ein Vorpatch „null" aus Stufe 1–3 ist eine Antwort (Set-Start), kein Anlass
// fuer den Manifest-Rueckfall.
import { establishedPatches, previousPatchOf, PATCH_MIN_GAMES } from '../../app/lib/snapshot-matrix.generated.mjs';

const setOf = (patch) => Number(/^(\d+)\./.exec(String(patch ?? ''))?.[1]);

const patchName = (p) => (p && typeof p.patch === 'string' && p.patch ? p.patch : null);

/**
 * Probe-Antworten (comps ?patch=current / ?patch=previous) → { current,
 * previous, previousKnown }. Die Vorpatch-Antwort zaehlt nur, wenn ihr Body
 * eine nicht leere Patch-Liste traegt: eine Instanz im 60-s-Fehlerspeicher
 * antwortet mit leerer Liste und patch null — das ist kein „es gibt keinen
 * Vorpatch".
 */
export function probeFromPayloads(cur, prev) {
  const current = cur?.filters?.patch ? String(cur.filters.patch) : null;
  const prevPatch = prev?.filters?.patch ? String(prev.filters.patch) : null;
  const previousKnown = Boolean(prevPatch) || (Array.isArray(prev?.patches) && prev.patches.length > 0);
  return { current, previous: prevPatch, previousKnown };
}

/** Antwort von /api/tft/available-patches → Liste oder null (gescheitert, leer, kaputt). */
export function apiPatchList(payload) {
  const list = payload?.patches;
  if (!Array.isArray(list) || list.length === 0) return null;
  if (!list.every(patchName)) return null;
  return list;
}

/**
 * DB-Zeilen → { list, why }: list nach der Regel der Seite, sonst null mit
 * Grund. Die Zeilen kommen neuester zuerst (Migration 0045: order by
 * max(day) desc, patch desc); die Reihenfolge bleibt erhalten.
 */
export function dbPatchList(rows, setNumber) {
  if (!Array.isArray(rows) || rows.length === 0) return { list: null, why: 'keine DB-Zeilen' };
  if (!Number.isInteger(setNumber) || setNumber <= 0) return { list: null, why: 'Set der Box unbekannt' };
  const ahead = rows.find((r) => r?.set_number != null && Number(r.set_number) > setNumber);
  if (ahead) return { list: null, why: `DB kennt schon Set ${ahead.set_number}, die Box Set ${setNumber}` };
  const list = establishedPatches(rows.filter(patchName), PATCH_MIN_GAMES, setNumber);
  return list.length > 0 ? { list, why: null } : { list: null, why: 'keine Patches in den DB-Zeilen' };
}

/**
 * Rueckfall-Kette (siehe Kopf). Rueckgabe { current, previous, source,
 * previousFrom, warnings }; source/previousFrom ∈ api | api-liste | db |
 * manifest | null.
 */
export function resolvePublisherPatches({ probe = null, apiList = null, dbRows = null, setNumber = null, manifest = null } = {}) {
  const warnings = [];
  let current = probe?.current || null;
  let source = current ? 'api' : null;
  let previous = null;
  let previousFrom = null;
  if (current && probe?.previousKnown) {
    previous = probe.previous || null;
    previousFrom = 'api';
  }

  const list = apiPatchList({ patches: apiList });
  if (!current && list) {
    current = list[0].patch;
    source = 'api-liste';
  }
  if (current && !previousFrom && list?.some((p) => p.patch === current)) {
    previous = previousPatchOf(list, current)?.patch ?? null;
    previousFrom = 'api-liste';
  }

  const db = dbPatchList(dbRows, setNumber);
  if (db.list) {
    const dbCurrent = db.list[0].patch;
    if (!current) {
      current = dbCurrent;
      source = 'db';
    } else if (dbCurrent !== current) {
      warnings.push(`aktueller Patch der Seite ${current}, der DB ${dbCurrent} — die Seite gilt`);
    }
    if (current && !previousFrom && db.list.some((p) => p.patch === current)) {
      previous = previousPatchOf(db.list, current)?.patch ?? null;
      previousFrom = 'db';
    }
  } else if (!current || !previousFrom) {
    warnings.push(`DB-Stufe uebersprungen: ${db.why}`);
  }

  if (!current && manifest?.current) {
    current = String(manifest.current);
    source = 'manifest';
  }
  if (current && !previousFrom && manifest?.previous && manifest.current === current
    && setOf(manifest.previous) === setOf(current)) {
    previous = String(manifest.previous);
    previousFrom = 'manifest';
  }
  if (!current) return { current: null, previous: null, source: null, previousFrom: null, warnings };
  return { current, previous, source, previousFrom, warnings };
}

// Drift-Wache: liefern die ersten DRIFT_STOP_AFTER Antworten mit Inhalt fuer
// den Alias current alle denselben anderen Patch und ist noch nichts gelungen,
// stimmt der aufgeloeste Patch nicht mit der Seite ueberein. Dann bricht der
// Lauf sofort ab (kein Manifest), statt ~1,5 h schwere Abfragen zu stellen,
// deren Antworten alle verworfen wuerden — und im Teil-/MERGE-Lauf, in dem die
// Abbruch-Waechter nicht gelten, das Manifest trotz 0 Uploads neu zu stempeln.
export const DRIFT_STOP_AFTER = 5;

export function createDriftWatch({ stopAfter = DRIFT_STOP_AFTER } = {}) {
  let off = false;
  let stopped = false;
  let seen = 0;
  let patch = null;
  return {
    /** alias = perm.patch ('current' | 'previous' | konkret), r = Ergebnis der Permutation. */
    note(alias, r) {
      if (off || stopped || !r || r.reused) return;
      if (!r.skipped && !r.error) { off = true; return; } // etwas gelang: Wache aus
      if (alias !== 'current' || !r.driftPatch) return; // Fehler/leer: weder dafuer noch dagegen
      if (seen === 0) patch = r.driftPatch;
      if (r.driftPatch !== patch) { off = true; return; } // gemischte Instanzen: kein Muster
      seen++;
      if (seen >= stopAfter) stopped = true;
    },
    get stopped() { return stopped; },
    get patch() { return patch; },
    get seen() { return seen; },
  };
}

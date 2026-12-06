// Zweiter Versuch fehlgeschlagener Listen im Publisher (publish-snapshot-bundle.mjs).
//
// Warum: am 04.12.2026 riss `units current/all/3d/all` dreimal HTTP 502. Der
// alte Eintrag liess sich nicht weitertragen (Patch-Wechsel, anderer Schluessel)
// — die Sitemap stand einen Tag ohne Units da. Eine Liste, die mitten im Lauf
// scheitert, bekommt deshalb nach der Detail-Welle (die Datenbank ist dann
// weniger ausgelastet) genau einen zweiten Versuch, hoechstens
// LIST_RETRY_BUDGET_MS lang. Was dann gelingt, zaehlt, als waere es gleich
// gelungen: Fehler zurueck, Erfolg dazu — sonst bliebe ein geretteter Endpunkt
// in deadEndpointNames „tot“ und der Lauf endete mit Exit 1.
//
// Reine Funktionen: Ergebnis bewerten (listRetryOutcome) und in die Laufbilanz
// buchen (applyListRetry). Abruf und Hochladen bleiben im Publisher.

// Wie DETAIL_RETRY_BUDGET_MS (comps-detail-stock.mjs). Ein Versuch, der vor dem
// Ende beginnt, darf zu Ende laufen (fetchPayload wiederholt 502er selbst).
export const LIST_RETRY_BUDGET_MS = 15 * 60 * 1000;

/** Manifest-Eintrag einer hochgeladenen Liste (gleiche Form wie im ersten Durchgang). */
export function listManifestEntry(r) {
  return {
    key: r.key,
    url: r.url,
    bytes: r.bytes,
    builtAt: r.builtAt,
    ...(r.window ?? {}),
  };
}

const NO_CHANGE = Object.freeze({ errors: 0, optionalErrors: 0, carried: 0, uploaded: 0, skipped: 0, empty: 0, ok: 0, bytes: 0 });

/**
 * Bewertet den zweiten Versuch einer fehlgeschlagenen Liste.
 *
 * failure: { endpoint, key, optional, carried } — key = Manifest-Schluessel,
 *   carried = der erste Durchgang hat den Eintrag des Vorlaufs weitergetragen.
 * result: Rueckgabe von publishPermutation, `{ error }` (Abruf scheiterte
 *   wieder) oder `{ budget: true }` (kein Versuch mehr, Zeit um).
 *
 * status:
 *   fixed   — Liste da: Eintrag ersetzt den weitergetragenen.
 *   empty   — gemessen leer: weitergetragenen Eintrag entfernen (wie ein
 *             Leer-Ergebnis im ersten Durchgang, kein Fehler mehr).
 *   skipped — anderer Grund (patch drift): ebenfalls entfernen, nicht leer.
 *   failed / budget — nichts aendert sich, der weitergetragene Eintrag bleibt.
 * entry: neuer Eintrag (fixed), null = entfernen, undefined = unveraendert.
 */
export function listRetryOutcome(failure, result, { dryRun = false } = {}) {
  if (!result || result.budget) return { status: 'budget', entry: undefined, delta: NO_CHANGE };
  if (result.error) return { status: 'failed', entry: undefined, delta: NO_CHANGE };
  const undo = {
    errors: failure.optional ? 0 : -1,
    optionalErrors: failure.optional ? -1 : 0,
    carried: failure.carried ? -1 : 0,
  };
  if (result.skipped) {
    const empty = result.reason === 'empty payload' ? 1 : 0;
    return {
      status: empty ? 'empty' : 'skipped',
      entry: null,
      delta: { ...NO_CHANGE, ...undo, skipped: 1, empty },
    };
  }
  // Wie der erste Durchgang: im Probelauf zaehlt jede Antwort ohne Fehler als Erfolg.
  if (result.uploaded || dryRun) {
    return {
      status: 'fixed',
      entry: listManifestEntry(result),
      delta: { ...NO_CHANGE, ...undo, uploaded: result.uploaded ? 1 : 0, ok: 1, bytes: Number(result.bytes) || 0 },
    };
  }
  return { status: 'failed', entry: undefined, delta: NO_CHANGE };
}

/**
 * Bucht ein Ergebnis von listRetryOutcome in die Laufbilanz.
 * tally: { errors, optionalErrors, carried, uploaded, skipped, empty, bytes }
 * endpointStats: { [endpoint]: { ok, total, empty, optionalErrors } }
 * entries: Manifest-Eintraege dieses Laufs.
 */
export function applyListRetry({ tally, endpointStats, entries }, failure, outcome) {
  const d = outcome.delta;
  for (const k of ['errors', 'optionalErrors', 'carried', 'uploaded', 'skipped', 'empty', 'bytes']) tally[k] += d[k];
  const s = endpointStats[failure.endpoint];
  if (s) {
    s.ok += d.ok;
    s.empty = (s.empty ?? 0) + d.empty;
    s.optionalErrors = (s.optionalErrors ?? 0) + d.optionalErrors;
  }
  if (outcome.entry === null) delete entries[failure.key];
  else if (outcome.entry) entries[failure.key] = outcome.entry;
}

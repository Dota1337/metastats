// Zweites Startfenster des Snapshot-Publishers (Welle 1, User 11.12.2026: „Ja,
// nur bei Ausfall“). metastats-publisher-retry.timer prueft um 14:00 UTC (15 Uhr MEZ),
// ob die Besucher noch auf dem Datenstand von vorgestern stehen, obwohl der
// Sammeltag von gestern fertig ist — dann startet er den Publisher ein zweites Mal.
//
// Anlass: am 10.12. brach der Lauf nach 8 h ab (systemd), das Manifest blieb
// beim 08.12.; die Seite rechnete bis zum naechsten Morgen live. Ab 50 h
// Manifest-Alter faellt das Datenende der Besucher auf die DB zurueck
// (tft-supabase-reader.ts MANIFEST_DATA_END_MAX_AGE_MS).
//
// Nie starten, solange Publisher, Tagestreiber (metastats-daily-crawl*) oder eine
// ihrer Sperren laufen — der Pruefdienst ist kein dritter Treiber. Sperren sind
// PID-Dateien (advisory-lock.mjs, publish-snapshot-bundle.mjs acquireLock):
// belegt = Datei da und Prozess lebt; unlesbar = belegt (vorsichtig).
// Entscheidung rein, ohne Datei- und Prozesszugriff — Treiber:
// scripts/publisher-retry-check.mjs.

/** Juengstes dataThrough aus Speicher-Manifest und lokaler Kopie (null = keins lesbar). */
export function newestDataThrough(...manifests) {
  let best = null;
  for (const m of manifests) {
    const d = m && typeof m.dataThrough === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.dataThrough) ? m.dataThrough : null;
    if (d && (best == null || d > best)) best = d;
  }
  return best;
}

/** PID-Sperre belegt? `text` = Inhalt oder null (Datei fehlt). */
export function lockBusy(text, pidAlive) {
  if (text == null) return false;
  const pid = Number(String(text).trim());
  if (!Number.isInteger(pid) || pid <= 0) return true;
  return pidAlive(pid);
}

/**
 * @param {{ targetDay: string|null, dataThrough: string|null, dayDone: boolean, busy: string[] }} s
 * @returns {{ start: boolean, reason: string }}
 */
export function retryDecision({ targetDay, dataThrough, dayDone, busy }) {
  if (busy.length > 0) return { start: false, reason: `laeuft noch: ${busy.join(', ')}` };
  if (!targetDay) return { start: false, reason: 'Zieltag unbekannt' };
  if (!dataThrough) return { start: false, reason: 'Manifest nicht lesbar — kein Blindstart' };
  if (dataThrough >= targetDay) return { start: false, reason: `Daten bis ${dataThrough}, Zieltag ${targetDay} — nichts nachzuholen` };
  if (!dayDone) return { start: false, reason: `Daten bis ${dataThrough}, Sammeltag ${targetDay} noch nicht fertig` };
  return { start: true, reason: `Daten bis ${dataThrough}, Sammeltag ${targetDay} fertig — Publisher startet` };
}

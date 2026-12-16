// Wann ein Patch-Notes-Lauf (scripts/refresh-patch-notes.mjs) als gelungen gilt.
// Eigene Datei, damit die Regeln ohne Netzabruf testbar sind: das Skript ruft
// beim Start Riot und tactics.tools ab und schreibt public/tft-patch-notes-<set>.json.
//
// Quellen-Reihenfolge (User 16.12.2026, feedback_riot_api_first): Riots offizielle
// Notes zuerst, tactics.tools nur, wenn Riot (noch) keine Seite hat. Seit Set 19
// fuehrt tactics.tools nur noch Platzhalter (19.1 und 19.2 leer, gemessen 16.12.).

/** Weniger Eintraege auf einer vorhandenen Seite = Seitenaufbau geaendert. */
export const MIN_PATCH_ENTRIES = 5;

/** So lange nach Patchstart darf ein Patch ohne Notes bleiben, bevor es ein Fehler ist. */
export const PENDING_GRACE_DAYS = 2;

/** Urteil ueber eine gelesene Seite: 'ok' oder 'too-few' (Strukturbruch). */
export function patchVerdict({ totalEntries }) {
  return totalEntries < MIN_PATCH_ENTRIES ? 'too-few' : 'ok';
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Patch ohne Notes bei beiden Quellen.
 * - 'pending': noch in der Frist nach Patchstart (Riot veroeffentlicht am Abend des
 *   Patchtags, 19.2 am 15.12. 20:00 MEZ) → kein Fehler.
 * - 'overdue': Frist vorbei oder kein Patchstart bekannt → Fehler.
 */
export function pendingVerdict({ fromDay, today }) {
  if (!fromDay) return 'overdue';
  return today <= pendingUntil(fromDay) ? 'pending' : 'overdue';
}

/** Letzter Tag ohne Fehler fuer einen Patch ohne Notes. */
export const pendingUntil = fromDay => addDays(fromDay, PENDING_GRACE_DAYS);

/** Gestartete Basis-Patches eines Sets laut Terminplan (tft-set.json patchStarts), aelteste zuerst. */
export function basePatchesOf(setMeta, setNumber, today) {
  return (setMeta?.patchStarts ?? [])
    .filter(p => Number(p?.set) === Number(setNumber) && /^\d+\.\d+$/.test(String(p?.patch)) && p?.from_day && p.from_day <= today)
    .map(p => ({ patch: String(p.patch), from_day: p.from_day }))
    .sort((a, b) => Number(a.patch.split('.')[1]) - Number(b.patch.split('.')[1]));
}

/**
 * B-Patch eines Mid-Patch-Updates: der Schnitt derselben Basis mit dem groessten
 * from_day ≤ Tag+1 (Riot veroeffentlicht am Abend, gespielt wird ab dem Folgetag —
 * dieselbe Regel wie metatftCut in detect-tft-bpatches.mjs). Ohne Schnitt: null.
 * 19.1: 2. Dez → 19.1b (ab 03.12.), 7. Dez → 19.1b, 8. Dez → 19.1c (ab 09.12.).
 */
export function cutOfDay(cuts, base, day) {
  if (!day) return null;
  const limit = addDays(day, 1);
  const hit = (cuts ?? [])
    .filter(c => c?.base === base && c?.from_day && c.from_day <= limit)
    .sort((a, b) => (a.from_day < b.from_day ? 1 : -1))[0];
  return hit?.patch ?? null;
}

/** Ein gespeicherter Riot-Stand wird nie durch tactics.tools ersetzt. */
export const keepsRiot = existing => existing?.source === 'riot';

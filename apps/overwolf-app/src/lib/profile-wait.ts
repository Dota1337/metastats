// Nachfrage nach dem Spiel (ab 0.11.1): wann die App bei Riot fragt, ob das
// eben gespielte Spiel schon im Verlauf steht. Reine Funktionen
// (profile-wait.test.ts); den Takt fuehrt das Hintergrundfenster.
//
// Riot traegt ein TFT-Spiel erst ein, wenn die ganze Lobby fertig ist — nach
// dem eigenen Ausscheiden noch bis ~21 min (gemessen 21.12.2026). Bis 0.11.0
// fragte die App genau einmal, 90 s nach dem Spielende; ab Platz 3 kam das
// fast immer zu frueh, und die Liste blieb bis zum naechsten Spiel alt.
//
// Ablauf: Jedes echte Spielende kommt in `open`. Gefragt wird mit `since` =
// aeltester offener Start minus Puffer; Riot filtert nach dem Lobby-ENDE, also
// steht jedes offene Spiel nach seinem Eintrag darin. Eine ID, die nicht in
// `seen` steht, ist neu und gehoert zum aeltesten offenen Spiel. Erst wenn das
// volle Profil danach geladen ist, gilt sie als gesehen (confirmIds).
// `seen` bleibt nach dem Ende stehen: wer frueh rausfliegt und gleich weiter-
// spielt, dessen voriges Spiel endet erst waehrend des naechsten — es darf
// dort nicht noch einmal als „neu" zaehlen.

export interface WaitGame {
  start: number;             // ms, Spielbeginn laut App
  end: number;               // ms, eigenes Spielende
  placement: number | null;
}

export interface ProfileWait {
  me: string;                // Riot-ID, fuer die gewartet wird
  open: WaitGame[];          // noch nicht bei Riot, aelteste zuerst
  seen: string[];            // bekannte Spiel-IDs, neueste zuerst
  until: number;             // ms, danach nicht mehr fragen
  next: number;              // ms, naechste Nachfrage
  fails: number;             // Fehler in Folge (Rueckzug)
}

/** So lange nach dem letzten Spielende wird gefragt. */
export const WAIT_AFTER_END_MS = 30 * 60_000;
/** Puffer vor dem Spielbeginn (Uhr des PCs gegen Riot). */
export const SINCE_SLACK_S = 120;
const SEEN_MAX = 40;
const STEP_MS = 60_000;
const SLOW_STEP_MS = 180_000;
const SLOW_AFTER_MS = 10 * 60_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const JITTER_MS = 10_000;

// Restspielzeit der Lobby nach dem eigenen Ausscheiden, Median in Sekunden je
// Platz (Index = Platz), gemessen 21.12.2026 an 30 EUW-Challenger-Spielen.
const REST_MEDIAN_S = [0, 0, 5, 78, 226, 306, 406, 475, 616];

/** Erste Nachfrage: Platz 1–2 bald, sonst etwas vor der ueblichen Restspielzeit. */
export function firstDelayMs(placement: number | null): number {
  if (placement == null || !(placement >= 1 && placement <= 8)) return STEP_MS;
  if (placement <= 2) return 30_000;
  return Math.max(STEP_MS, Math.round(0.6 * REST_MEDIAN_S[placement] * 1000));
}

function mergeIds(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])].slice(0, SEEN_MAX);
}

/** Ein echtes Spielende: in die Warteliste. Anderes Konto = neu anfangen. */
export function addGame(w: ProfileWait | null, g: WaitGame & { me: string }, known: string[], now: number): ProfileWait {
  const base = w && w.me === g.me ? w : null;
  const open = [...(base?.open ?? []), { start: g.start, end: g.end, placement: g.placement }]
    .sort((a, b) => a.start - b.start);
  const first = now + firstDelayMs(g.placement);
  return {
    me: g.me,
    open,
    seen: mergeIds(base?.seen ?? [], known),
    until: Math.max(base?.until ?? 0, g.end + WAIT_AFTER_END_MS),
    next: base?.open.length ? Math.min(base.next, first) : first,
    fails: 0,
  };
}

/** Wird gerade gewartet? `expired` = Frist um, noch Spiele offen. */
export function waitState(w: ProfileWait | null, now: number): 'idle' | 'active' | 'expired' {
  if (!w || w.open.length === 0) return 'idle';
  return now >= w.until ? 'expired' : 'active';
}

/** Zeitpunkt fuer Riots startTime (Sekunden). */
export function sinceSec(w: ProfileWait): number {
  const start = w.open.length ? w.open[0].start : Date.now();
  return Math.floor(start / 1000) - SINCE_SLACK_S;
}

/** IDs aus Riots Antwort, die die App noch nicht kennt (neueste zuerst). */
export function freshIds(w: ProfileWait, ids: string[]): string[] {
  const seen = new Set(w.seen);
  return ids.filter(id => !seen.has(id));
}

/** Volles Profil mit den neuen IDs geladen: als gesehen merken, offene Spiele abhaken (aelteste zuerst). */
export function confirmIds(w: ProfileWait, fresh: string[]): ProfileWait {
  return { ...w, open: w.open.slice(fresh.length), seen: mergeIds(fresh, w.seen), fails: 0 };
}

/** Naechste Nachfrage nach einem Versuch. Fehler: Abstand verdoppeln (Riot-Grenze ab 2 min), hoechstens 5 min. */
export function nextAfterCheck(w: ProfileWait, now: number, ok: boolean, rateLimited = false, rand: () => number = Math.random): ProfileWait {
  if (!ok) {
    const fails = w.fails + 1;
    const base = rateLimited ? 2 * STEP_MS : STEP_MS;
    return { ...w, fails, next: now + Math.min(BACKOFF_MAX_MS, base * 2 ** (fails - 1)) };
  }
  const lastEnd = w.open.length ? w.open[w.open.length - 1].end : now;
  const step = now - lastEnd < SLOW_AFTER_MS ? STEP_MS : SLOW_STEP_MS;
  const jitter = Math.round((rand() * 2 - 1) * JITTER_MS);
  return { ...w, fails: 0, next: now + step + jitter };
}

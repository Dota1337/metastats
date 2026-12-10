// Gemeinsamer Zustand der Disziplin-Hooks.
//
// Warum unter .git/ und nicht unter .claude/: .claude/ war bis Ende Oktober
// ein Symlink in einen Dropbox-Ordner (am 28.06. verschwand dort eine
// Konfiguration in einer Conflicted Copy); heute sind nur settings.json,
// settings.local.json und hookify-Dateien Verweise, der Ordner selbst und
// plan-current.md sind lokal (gemessen 10.12.2026). Der Freigabe-Zustand
// darf NICHT zwischen Rechnern syncen: eine Freigabe gilt fuer genau eine
// Session auf genau einer Maschine. .git/ ist garantiert lokal, wird nie
// committed und ueberlebt `git reset --hard`.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const STATE_DIR = join(PROJECT_DIR, '.git', 'metastats-discipline');

/** Plan-Datei, an die eine Freigabe gebunden ist. Liegt in .claude/ (lokal). */
export const PLAN_FILE = join(PROJECT_DIR, '.claude', 'plan-current.md');

/**
 * Freigabe verfaellt nach so vielen User-Prompts. Gemessen (6 Sessions):
 * 216 Writes auf 94 User-Messages = 2,3 Writes pro Prompt. Eine
 * session-weite Freigabe waere damit ein Freibrief fuer alles Folgende.
 * 8 Prompts sind grosszuegig genug, dass ein normaler Umsetzungs-Block
 * nicht mittendrin abbricht, und eng genug, dass die Freigabe nicht drei
 * Themen ueberdauert.
 */
export const MAX_PROMPTS_PER_APPROVAL = 8;

/**
 * Absoluter Deckel: so viele User-Prompts nach der ERSTEN Freigabe eines
 * Themas, unabhaengig davon wie oft zwischendurch „ok" faellt.
 *
 * Warum es den zusaetzlich zu MAX_PROMPTS_PER_APPROVAL braucht: jedes „ok"
 * setzt in prompt-submit.mjs `promptsSinceApproval` auf 0 zurueck. Solange der
 * Compact eine Freigabe toetete, war er der faktische Endpunkt (gemessen: 20
 * Compacts in 6 Sessions). Faellt der weg, ist das 8er-Fenster kein Deckel
 * mehr, sondern eines das sich selbst nachfuellt. 30 ist grosszuegig genug fuer
 * einen mehrstuendigen Umsetzungsblock und eng genug, dass eine Freigabe nicht
 * eine ganze Session ueberdauert.
 */
export const MAX_PROMPTS_PER_TOPIC = 30;

/**
 * Ueberlebt eine Freigabe den Compact? Der eine Schalter fuer den gesamten
 * Umbau vom 2026-08-16 — auf `false` ist das alte Verhalten zurueck (Freigabe
 * verfaellt bei jedem Compact), ohne dass irgendwo sonst etwas zu aendern ist.
 *
 * Der urspruengliche Loeschgrund war nicht „Compact ist gefaehrlich", sondern
 * „der Plan ist danach nicht mehr im Kontext". Seit 10.12.2026 spielt
 * session-start.mjs (source compact) den aktuellen Plan-Teil wieder ein. Die
 * Begruendung bis dahin („post-compact.mjs spielt ihn ein") war falsch: die
 * Ausgabe des PostCompact-Hooks kommt nie im Kontext an (14 Compacts in Sitzung
 * c2d0d0e5, 0 PostCompact-Eintraege). `resume`, `startup` und `clear`
 * loeschen weiterhin: das sind menschlich gesetzte Sessiongrenzen mit beliebig
 * langer Luecke, der Compact ist eine reine Kontextfenster-Mechanik.
 */
export const APPROVAL_SURVIVES_COMPACT = true;

/**
 * Blockt eine Aenderung der Plan-Datei nach der Freigabe? Seit 2026-09-27
 * nein — Begruendung bei approvalStatus(). `true` stellt das alte Verhalten
 * in einer Zeile wieder her.
 */
export const PLAN_CHANGE_BLOCKS = false;

/**
 * Autonom-Modus (Runde 11, 06.12.2026): „autonom" vom User oeffnet die Sperre
 * fuer den Rest der Sitzung, bis „manuelle Freigabe" — ohne Zaehlergrenzen.
 * Jedes neue `Code:`-Thema braucht trotzdem einen eigenen Plan mit Verdicts
 * (Themenbeginn, siehe topicPlanText). `false` = alter Stand ohne Modus.
 */
export const AUTONOM_MODE = true;

/**
 * Plan-Datei je Thema archivieren (Runde 12, 10.12.2026, lib/plan-archive.mjs):
 * bei startup/clear und bei neuem `Code:`-Thema ohne Freigabewort. `false` =
 * kein automatisches Archivieren mehr; das Skript scripts/hooks/plan-archive.mjs
 * bleibt nutzbar.
 */
export const PLAN_ARCHIVE = true;

/**
 * Starten ausdrueckliche Freigaben (go, passt, los, Freigabe-Satz, `Code: … go`)
 * das Thema frisch, also auch den Themen-Deckel? Beilaeufiges „ok/ja" tut es
 * nie (Runde 8). Vorher blieb ein erschoepfter Deckel zu, bis ein neues
 * `Code:` kam — in der Nacht zum 06.12.2026 half dem User selbst ein
 * „GO für autonome Freigabe!" nicht (32 von 30). `false` = alter Stand.
 */
export const EXPLICIT_RESETS_TOPIC = true;

/**
 * Freigabe ueber den Trivial-Ausweg („trivial" / „spot-fix" im Prompt)?
 * Seit Runde 10 (24.10.2026) ein eigenes Feld, das prompt-submit.mjs setzt —
 * vorher die Suche nach dem Wort in `approvedBy`, also in den ersten 60 Zeichen
 * des Prompts: „Go, aber nicht trivial" galt dort als Trivial-Freigabe.
 */
export function isTrivialApproval(s) {
  return s?.trivial === true;
}

function statePath(sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '');
  return join(STATE_DIR, `${safe || 'unknown'}.json`);
}

function ensureDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
}

export function readState(sessionId) {
  try {
    return JSON.parse(readFileSync(statePath(sessionId), 'utf8'));
  } catch {
    return {};
  }
}

export function writeState(sessionId, patch) {
  ensureDir();
  const next = { ...readState(sessionId), ...patch };
  writeFileSync(statePath(sessionId), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function clearApproval(sessionId, why) {
  // Seit Runde 11 faellt auch der Autonom-Modus samt Themenbeginn weg:
  // Sitzungsgrenzen und „manuelle Freigabe" sollen ihn beenden. Ein neues
  // `Code:` im Autonom-Modus ruft diese Funktion gar nicht erst auf.
  writeState(sessionId, {
    approvedAt: null, planHash: null, promptsSinceApproval: 0, trivial: false, clearedBy: why || null,
    autonomous: false, topicPlanChars: null, topicPlanHead: null,
  });
}

/** Globaler (nicht session-gebundener) Zustand — z.B. wann der Drift-Audit zuletzt lief. */
export function readGlobal() {
  try {
    return JSON.parse(readFileSync(join(STATE_DIR, '_global.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function writeGlobal(patch) {
  ensureDir();
  const next = { ...readGlobal(), ...patch };
  writeFileSync(join(STATE_DIR, '_global.json'), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

/** Hash des aktuellen Plan-Files. null wenn kein Plan existiert. */
export function planHash() {
  try {
    return createHash('sha1').update(readFileSync(PLAN_FILE)).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

const sha = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

/** Stand des Plans beim Themenbeginn: Laenge und Pruefsumme. Kein Plan = leer. */
export function planSnapshot() {
  let text = '';
  try { text = readFileSync(PLAN_FILE, 'utf8'); } catch { text = ''; }
  return { chars: text.length, head: sha(text) };
}

/**
 * Der Plantext, der seit dem Themenbeginn (planSnapshot beim `Code:` im
 * Autonom-Modus) dazugekommen ist. `scoped: false` = ganze Datei pruefen:
 * kein Themenbeginn gespeichert, oder der alte Teil wurde umgeschrieben (dann
 * ist alles neu). Wer anhaengt, laesst den Anfang byte-gleich.
 */
export function topicPlanText(s) {
  if (s?.topicPlanChars == null || !s?.topicPlanHead) return { scoped: false };
  let text;
  try { text = readFileSync(PLAN_FILE, 'utf8'); } catch { return { scoped: true, text: '' }; }
  const n = s.topicPlanChars;
  if (text.length >= n && sha(text.slice(0, n)) === s.topicPlanHead) return { scoped: true, text: text.slice(n) };
  return { scoped: false };
}

/**
 * Gilt die Freigabe noch? Fuenf Verfallsgruende, alle mechanisch:
 *   1. es gab nie eine
 *   2. Sessiongrenze hat sie geloescht (startup / clear / resume; Compact nur
 *      noch wenn APPROVAL_SURVIVES_COMPACT auf false steht)
 *   3. mehr als MAX_PROMPTS_PER_APPROVAL User-Prompts seit der letzten Freigabe
 *   4. mehr als MAX_PROMPTS_PER_TOPIC User-Prompts seit der ERSTEN Freigabe
 *      dieses Themas — den setzt kein „ok" zurueck
 *   5. Trivial-Freigabe (Wort „trivial"/„spot-fix") nach einem Compact
 *
 * Eine Plan-Aenderung NACH der Freigabe blockt seit 2026-09-27 nicht mehr
 * (User: „Ich habe bereits meine Freigabe gegeben und soll dann erneut eine
 * geben"). Das „go" faellt meist auf die Empfehlung, bevor der Plan
 * geschrieben ist — die Hash-Bindung verlangte dafuer ein zweites „go".
 * Bewusst in Kauf genommen: der Plan kann nach der Freigabe ergaenzt werden,
 * begrenzt durch die beiden Prompt-Deckel und den Themenwechsel per `Code:`.
 * planHash wird weiter gespeichert (post-compact zeigt ihn). Rueckweg:
 * PLAN_CHANGE_BLOCKS auf true.
 */
export function approvalStatus(sessionId) {
  const s = readState(sessionId);
  if (!s.approvedAt) return { ok: false, reason: s.clearedBy || 'keine Freigabe fuer diese Session' };
  // Autonom-Modus: keine Zaehlergrenzen, bis „manuelle Freigabe" oder Sitzungsende.
  const autonomous = AUTONOM_MODE && s.autonomous === true;
  if (!autonomous && (s.promptsSinceApproval || 0) > MAX_PROMPTS_PER_APPROVAL) {
    return { ok: false, reason: `Freigabe abgelaufen (${s.promptsSinceApproval} Prompts seit der Freigabe, Limit ${MAX_PROMPTS_PER_APPROVAL})` };
  }
  if (!autonomous && (s.promptsSinceFirstApproval || 0) > MAX_PROMPTS_PER_TOPIC) {
    return { ok: false, reason: `Freigabe abgelaufen (${s.promptsSinceFirstApproval} Prompts seit der ersten Freigabe zu diesem Plan, Limit ${MAX_PROMPTS_PER_TOPIC}) — der User gibt mit „go" neu frei oder mit „autonom" fuer die ganze Sitzung` };
  }
  // Der Trivial-Ausweg hat keine Themengrenze ausser der Session selbst.
  // Innerhalb einer Sitzung ist das gewollt; ueber einen Compact hinweg darf er
  // NICHT weiterleben. Erkannt am Wort, nicht mehr an „kein Plan-Hash": ein
  // frueh gegebenes „go" hat oft noch keinen Plan und ist trotzdem kein
  // Trivial-Fall (logic-flow-critic, 27.09.2026). session-start.mjs raeumt
  // beim Compact ab; die Wache hier ist der zweite Boden.
  if (s.survivedCompact && isTrivialApproval(s)) {
    return { ok: false, reason: 'Trivial-Freigabe ueberlebt keinen Compact' };
  }
  const now = planHash();
  if (PLAN_CHANGE_BLOCKS && s.planHash && now && s.planHash !== now) {
    return { ok: false, reason: 'Plan-Datei wurde nach der Freigabe geaendert — der User hat diesen Plan nicht freigegeben' };
  }
  return { ok: true, state: s, autonomous };
}

/** Alte Session-Dateien aufraeumen (>14 Tage). Laeuft beim SessionStart. */
export function pruneOldState() {
  if (!existsSync(STATE_DIR)) return;
  const cutoff = Date.now() - 14 * 864e5;
  for (const f of readdirSync(STATE_DIR)) {
    if (f === '_global.json') continue;
    const p = join(STATE_DIR, f);
    try {
      if (statSync(p).mtimeMs < cutoff) rmSync(p);
    } catch { /* egal */ }
  }
}

/** stdin als JSON lesen. Bei jedem Fehler {} — ein Hook darf nie die Session kippen. */
export function readInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return {};
  }
}

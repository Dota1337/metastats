#!/usr/bin/env node
// UserPromptSubmit-Hook. Zwei Aufgaben:
//
// 1. Freigabe-Zustand fortschreiben (Zaehler hoch, Freigabe setzen, bei neuem
//    Thema loeschen). Das ist die einzige Stelle, an der eine Freigabe
//    ENTSTEHT — der Assistant kann sich selbst keine ausstellen.
// 2. Die Kernregeln ans Ende des Kontexts haengen. AGENTS.md steht am Kopf und
//    verliert in langen Sessions gegen die Rezenz; hier landet der Text direkt
//    vor der Antwort.
import { readInput, readState, writeState, clearApproval, planHash, planSnapshot, AUTONOM_MODE, EXPLICIT_RESETS_TOPIC, PLAN_FILE, PLAN_ARCHIVE } from './lib/state.mjs';
import { isTrivialPrompt, isNewTopic, isMachinePrompt, approvalKind, isAutonomousPrompt, isManualPrompt, withoutManual, overlongApproval, MAX_SATZ_TEXT } from './lib/prompt-words.mjs';
// Dynamisch: ein Fehler in der Archiv-Bibliothek darf das Erteilen von
// Freigaben nicht mitreissen (sonst bliebe die Sperre die ganze Sitzung zu).
let planArchiv = null;
let planArchivFehler = '';
try { planArchiv = await import('./lib/plan-archive.mjs'); } catch (err) { planArchivFehler = String(err?.message || err).split('\n')[0]; }

const input = readInput();
const sessionId = input.session_id;
const prompt = String(input.prompt || '').trim();

// Was als Freigabe, Trivial-Ausweg, neues Thema, Maschinen-Meldung, Autonom-
// oder Manuell-Wort zaehlt, steht in lib/prompt-words.mjs — samt Laengengrenze,
// Rueckfrage-, Vorbehalts- und Verneinungs-Regel und den Belegen dazu
// (Runde 10, 24.10.2026; Runde 11, 06.12.2026).
const MACHINE = isMachinePrompt(prompt);
const MANUAL = !MACHINE && isManualPrompt(prompt);
// „go, ab jetzt manuelle Freigabe": das Wort „Freigabe" der Manuell-Wendung
// ist keine Zustimmung, das „go" daneben schon.
const rest = MANUAL ? withoutManual(prompt) : prompt;
const KIND = MACHINE ? null : approvalKind(rest);
const AUTO = !MACHINE && !MANUAL && AUTONOM_MODE && isAutonomousPrompt(prompt);
const TRIVIAL = !MACHINE && isTrivialPrompt(rest);
const TOPIC = !MACHINE && isNewTopic(prompt);

const AN = '[metastats] Autonom-Modus AN — Freigabe gilt bis Sitzungsende oder „manuelle Freigabe"';
const AUS = '[metastats] Autonom-Modus AUS — ab jetzt wieder Freigabe je Thema';
let meldung = null;
const archivMeldungen = [];

/**
 * Runde 12: bei einem neuen `Code:`-Thema OHNE Freigabewort den alten Plan
 * archivieren — VOR clearApproval/freigeben/themaMerken, damit Plan-Hash und
 * Themenbeginn die geleerte Datei abbilden. Nie bei „Code: go" (das ist die
 * Freigabe des vorliegenden Plans), nie beim Trivial-Ausweg, nie bei
 * „manuelle Freigabe" (logic-flow-critic + architect, 10.12.2026).
 */
function altenPlanArchivieren() {
  if (!PLAN_ARCHIVE) return;
  if (!planArchiv) {
    archivMeldungen.push(`FEHLER: Plan-Archiv nicht ladbar (${planArchivFehler}) — alter Plan bleibt stehen`);
    return;
  }
  const r = planArchiv.archivePlan(PLAN_FILE, { reason: 'neues Code:-Thema' });
  if (r.archived) archivMeldungen.push(`Plan des vorigen Themas archiviert: ${r.file}`);
  else if (r.error) archivMeldungen.push(`FEHLER beim Plan-Archivieren: ${r.error}`);
}

/**
 * Freigabe setzen. Ein beilaeufiges „ok/ja" erneuert nur das 8er-Fenster,
 * NICHT den Themen-Deckel: sonst waere jede beilaeufige Zustimmung eine
 * Verlaengerung ohne Ende, auch nach stillem Plan-Umschreiben
 * (logic-flow-critic, 27.09.2026). Frisch — beide Zaehler auf 0 — startet sie,
 * wenn es keine Freigabe mehr gab oder seit Runde 11 (06.12.2026) die Zustimmung
 * ausdruecklich ist: go, passt, los, Freigabe-Satz, autonom, `Code: … go`. Vorher
 * blieb ein erschoepfter Deckel zu, bis ein neues `Code:` kam — selbst nach
 * „GO für autonome Freigabe!". Rueckweg: EXPLICIT_RESETS_TOPIC = false.
 */
function freigeben({ trivial = false, explicit = false, autonomous = false } = {}) {
  const s = readState(sessionId);
  const fresh = !s.approvedAt || (explicit && EXPLICIT_RESETS_TOPIC);
  writeState(sessionId, {
    approvedAt: new Date().toISOString(),
    planHash: planHash(),
    promptsSinceApproval: 0,
    promptsSinceFirstApproval: fresh ? 0 : (s.promptsSinceFirstApproval || 0),
    approvedBy: prompt.slice(0, 60),
    trivial,
    clearedBy: null,
    survivedCompact: fresh ? false : Boolean(s.survivedCompact),
    autonomous: AUTONOM_MODE && autonomous,
  });
}

/**
 * Themenbeginn im Autonom-Modus. Ab hier zaehlt fuer die Sperre nur der
 * Plantext, der danach angehaengt wird — sonst oeffneten die Verdicts alter
 * Themen jedes neue (architect + logic-flow-critic, 06.12.2026).
 */
function themaMerken() {
  const { chars, head } = planSnapshot();
  writeState(sessionId, { topicPlanChars: chars, topicPlanHead: head });
}

if (sessionId && !MACHINE) {
  // Maschinen-Meldungen (Subagent-Rueckmeldungen, Hook-Reminder) erteilen
  // nichts, loeschen nichts und zaehlen seit 2026-09-01 auch NICHT mit: die
  // Zaehler messen den Abstand zum letzten echten User-Wort. Vorher verbrauchte
  // eine Zweier-Multi-Review 2 der 8 erlaubten Prompts (Runde 4).
  const s = readState(sessionId);
  const warAutonom = AUTONOM_MODE && s.autonomous === true && Boolean(s.approvedAt);

  if (MANUAL) {
    // Zuerst: zurueck zur Freigabe je Thema, sichtbar mit Grund.
    clearApproval(sessionId, 'Autonom-Modus aus („manuelle Freigabe")');
    if (warAutonom) meldung = AUS;
    if (KIND || TRIVIAL) freigeben({ trivial: TRIVIAL, explicit: KIND === 'explicit' });
  } else if (TOPIC && (KIND || AUTO)) {
    // `Code: … go` / `Code: ja` / `Code: … autonom`: neues Thema UND Freigabe —
    // frisch, nicht als Verlaengerung des alten Themas.
    clearApproval(sessionId, 'neuer Code:-Task mit Freigabe');
    const autonomous = AUTO || warAutonom;
    freigeben({ trivial: TRIVIAL, explicit: true, autonomous });
    if (autonomous) themaMerken();
    if (AUTO && !warAutonom) meldung = AN;
  } else if (TOPIC && TRIVIAL) {
    // „Code: trivial, Tippfehler in X" ist neues Thema UND Trivial-Ausweg. Bis
    // 24.10.2026 loeschte er nur die alte Freigabe und erteilte keine.
    clearApproval(sessionId, 'neuer Code:-Task — Trivial-Ausweg');
    freigeben({ trivial: true, explicit: true, autonomous: warAutonom });
  } else if (TOPIC && warAutonom) {
    // Autonom: die Freigabe gilt fuer folgende Aufgaben weiter (AGENTS.md).
    // Der Trivial-Ausweg gehoert zum alten Thema und faellt weg; der neue Plan
    // muss nach diesem Auftrag angehaengt werden.
    altenPlanArchivieren();
    writeState(sessionId, { trivial: false, clearedBy: null, promptsSinceApproval: 0, promptsSinceFirstApproval: 0 });
    themaMerken();
  } else if (TOPIC) {
    // Neuer `Code:`-Task = neues Thema. Alte Freigabe verfaellt, und zwar
    // sichtbar: der Assistant sieht den Grund im Gate-Text wieder.
    altenPlanArchivieren();
    clearApproval(sessionId, 'neuer Code:-Task — alte Freigabe verfallen');
  } else if (KIND || TRIVIAL || AUTO) {
    freigeben({ trivial: TRIVIAL, explicit: KIND === 'explicit' || AUTO, autonomous: AUTO || warAutonom });
    if (AUTO && !warAutonom) meldung = AN;
  } else {
    writeState(sessionId, {
      promptsSinceApproval: (s.promptsSinceApproval || 0) + 1,
      promptsSinceFirstApproval: s.approvedAt ? (s.promptsSinceFirstApproval || 0) + 1 : 0,
    });
  }
}

// Der Regeltext selbst steht seit 2026-09-01 im Prefix (.claude/rules/00-kernregeln.md,
// von session-start.mjs dorthin gespiegelt). Hier bleibt nur ein Zeiger: kurz genug,
// um pro Turn nicht ins Gewicht zu fallen, konkret genug, um nachschlagbar zu sein.
// Faellt der Prefix weg — nach einem Compact —, spielt session-start.mjs
// (source compact) den vollen Text nach; die PostCompact-Ausgabe kommt nie an.
const POINTER = [
  'Kernregeln gelten unveraendert: verifizieren vor behaupten (selbst messen, keine',
  'Subagent-Zahlen ungeprueft), Befund zuerst, kompakt und ohne Fachbegriffe, Beleg-Pflicht fuer',
  'jede Zahl, Plan vor Code, unabhaengige Tool-Calls in EINE Message.',
  'Volltext: .claude/rules/00-kernregeln.md (Quelle infra/claude-settings/discipline.md).',
].join(' ');

// Solange der Autonom-Modus laeuft, steht das in jedem Turn dabei — samt der
// Pflicht, die er NICHT aufhebt.
const jetzt = sessionId ? readState(sessionId) : {};
const ZUSATZ = AUTONOM_MODE && jetzt.autonomous === true && jetzt.approvedAt
  ? ' Autonom-Modus AN (bis „manuelle Freigabe"): keine neue Freigabe noetig, aber jedes neue Code:-Thema braucht einen eigenen Plan mit Verdicts.'
  : '';
const TEXT = POINTER + ZUSATZ;

// Hinweis bei zu langer Freigabe (12.12.2026): Freigabe-Satz oder Autonom-Wort
// in einer Nachricht ueber MAX_SATZ_TEXT Zeichen wird bewusst nicht gelesen
// (Runde 11) — bisher still. Aendert keinen Zustand und steht deshalb erst NACH
// dem Zustandsblock, in try/catch: ein Fehler hier darf eine Freigabe in
// derselben Nachricht nicht mitreissen. Schweigt, wenn schon erkannt, bei
// Maschinen-Meldungen, „manuelle Freigabe" und laufendem Autonom-Modus.
let LANG_HINWEIS = '';
try {
  const schonAutonom = AUTONOM_MODE && jetzt.autonomous === true && Boolean(jetzt.approvedAt);
  if (!MACHINE && !MANUAL && !KIND && !AUTO && !schonAutonom) {
    const arten = overlongApproval(prompt).filter((a) => a !== 'autonom' || AUTONOM_MODE);
    if (arten.length) {
      const was = arten.length === 2 ? 'Freigabe und „autonom"' : arten[0] === 'autonom' ? '„autonom"' : 'die Freigabe';
      LANG_HINWEIS = `Nachricht hat ${prompt.length} Zeichen (über ${MAX_SATZ_TEXT}): ${was} darin wird nicht gelesen — bitte als kurze eigene Nachricht schicken.`;
    }
  }
} catch { /* Hinweis ist Zugabe */ }

// Groessenbremse: waechst der Zeiger zum zweiten Regeltext heran, ist der Zweck
// verfehlt. Dann lieber abschneiden als still teuer werden.
const POINTER_LIMIT = 500;
const systemMessage = [
  meldung,
  ...archivMeldungen.map((m) => `[metastats] ${m}`),
  LANG_HINWEIS && `[metastats] ${LANG_HINWEIS}`,
].filter(Boolean).join(' · ');
// Archiv- und Laengen-Hinweis ausserhalb des Zeiger-Deckels: sie kommen selten,
// und im Zeiger wuerden sie ihn ueber POINTER_LIMIT in die FEHLER-Zeile kippen.
const ARCHIV_TEXT = (archivMeldungen.length
  ? `\n${archivMeldungen.join(' ')}. Neuen Plan unter die Zeigerzeile in .claude/plan-current.md schreiben.`
  : '') + (LANG_HINWEIS ? `\n${LANG_HINWEIS} Keine Freigabe erteilt.` : '');
process.stdout.write(JSON.stringify({
  suppressOutput: true,
  ...(systemMessage ? { systemMessage } : {}),
  hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit',
    additionalContext: (TEXT.length > POINTER_LIMIT
      ? `FEHLER: Per-Turn-Zeiger ist ${TEXT.length} Zeichen lang, erlaubt sind ${POINTER_LIMIT}. Kuerze ihn in scripts/hooks/prompt-submit.mjs.`
      : TEXT) + ARCHIV_TEXT,
  },
}));
process.exit(0);

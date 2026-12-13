#!/usr/bin/env node
// SessionStart-Hook.
//
// Zweck 1: das Tier-1-Memory-Bundle automatisch laden. Bisher musste der User
// jede Session mit „lade memory" anfangen — eine Regel, die davon abhaengt,
// dass ein Mensch sie befolgt, ist keine Regel.
//
// Zweck 2: einmal pro Woche den Drift-Audit fahren und das Ergebnis zeigen.
// Ohne Messung merkt niemand, dass die Disziplin-Hooks wieder abgeschaltet
// oder umgangen wurden.
//
// Der Hook beendet sich IMMER mit 0. Ein kaputter SessionStart-Hook, der die
// Session blockiert, wird binnen einer Woche deaktiviert — und dann ist gar
// nichts mehr da.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
// lib/state.mjs dynamisch: ein Fehler darin liess bis 24.10.2026 den ganzen
// Start-Hook sterben — ohne Kernregeln und ohne jede Warnung
// (Sicherheitsdurchsicht, kernregeln-fehlen-still). Jetzt laeuft der Rest weiter
// und meldet den Ausfall.
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
let st = null;
let stFehler = '';
try { st = await import('./lib/state.mjs'); } catch (err) { stFehler = String(err?.message || err).split('\n')[0]; }

let input = {};
try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { input = {}; }
const source = String(input.source || '');
const sessionId = input.session_id;

// Bei `resume` ist der Kontext noch da — das Bundle nochmal einzuspielen waere
// reine Verdopplung. startup und clear brauchen es.
const wantsMemory = source !== 'resume';

const parts = [];
const notes = [];
if (!st) {
  notes.push(`FEHLER: lib/state.mjs nicht ladbar (${stFehler})`);
  parts.push(`<gate-warnung>scripts/hooks/lib/state.mjs laesst sich nicht laden (${stFehler}). Freigaben werden in dieser Sitzung weder gesetzt noch geprueft, das Schreib-Gate laesst alles ungeprueft durch. Sag dem User diesen Befund und repariere scripts/hooks/ zuerst.</gate-warnung>`);
}

// --- Tier-1-Memory-Bundle -------------------------------------------------
const home = process.env.USERPROFILE || process.env.HOME || '';
const slug = PROJECT_DIR.replace(/[:\\/]/g, '-');
const memDir = join(home, '.claude', 'projects', slug, 'memory');
const bundle = join(memDir, '_TIER1_BUNDLE.md');

// Zustellung laeuft NICHT mehr ueber diesen Hook. Am 2026-09-01 im CLI-Binary
// gemessen: `additionalContext` ueber 10.000 Zeichen (LlK=1e4) wird in eine
// Datei ausgelagert, nur 2.000 Zeichen (KQH=2000) erreichen den Kontext. Das
// Bundle ist ~64 KB — es kam also nie an, ohne dass irgendwas gemeldet haette.
// Der Hook baut jetzt nur noch `.claude/rules/tier1-*.md`; die laedt Claude
// Code selbst als Projekt-Instruktion in den stabilen Prefix.
const rulesDir = join(PROJECT_DIR, '.claude', 'rules');

if (wantsMemory && existsSync(memDir)) {
  try {
    execFileSync(process.execPath, ['_build-bundle.mjs', '--rules-dir', rulesDir], {
      cwd: memDir, timeout: 20_000, stdio: 'ignore',
    });
  } catch {
    notes.push('FEHLER: Regel-Build fehlgeschlagen — .claude/rules koennte veraltet sein');
  }

  // Verifizieren statt annehmen: die Teile muessen existieren und juenger sein
  // als die neueste Quelldatei, sonst laedt Claude Code einen alten Stand.
  let parts1 = [];
  try {
    parts1 = readdirSync(rulesDir).filter((f) => f.startsWith('tier1-') && f.endsWith('.md'));
  } catch { /* Ordner fehlt */ }

  if (!parts1.length) {
    notes.push('FEHLER: keine .claude/rules/tier1-*.md — Tier-1-Regeln sind NICHT geladen');
  } else {
    const bytes = parts1.reduce((a, f) => a + statSync(join(rulesDir, f)).size, 0);
    const oldest = Math.min(...parts1.map((f) => statSync(join(rulesDir, f)).mtimeMs));
    const srcNewest = Math.max(...readdirSync(memDir)
      .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
      .map((f) => statSync(join(memDir, f)).mtimeMs));
    if (srcNewest > oldest + 5_000) {
      notes.push('FEHLER: .claude/rules ist aelter als die Memory-Quellen — Build haengt');
    } else {
      notes.push(`Tier-1-Regeln: ${parts1.length} Teile, ${Math.round(bytes / 1024)} KB (via .claude/rules)`);
    }
  }
  if (existsSync(bundle)) notes.push('Bundle-Fallback vorhanden');
}

// --- Kernregeln ans Ende des Kontexts -------------------------------------
const rules = join(PROJECT_DIR, 'infra', 'claude-settings', 'discipline.md');
try {
  parts.push(readFileSync(rules, 'utf8'));
} catch (err) {
  // Bis 24.10.2026 still uebersprungen (kernregeln-fehlen-still).
  notes.push(`FEHLER: Kernregeln nicht lesbar (${err?.code || err?.message})`);
  parts.push(`<gate-warnung>infra/claude-settings/discipline.md ist nicht lesbar (${err?.code || err?.message}) — die Kernregeln sind in dieser Sitzung NICHT eingespielt. Sag dem User diesen Befund.</gate-warnung>`);
}

// --- Freigabe-Zustand ------------------------------------------------------
// Eine neue Session startet ohne Freigabe: startup, clear und resume sind
// menschlich gesetzte Grenzen mit beliebig langer Luecke davor.
//
// Der Compact ist keine solche Grenze, sondern eine Kontextfenster-Mechanik —
// er feuert hier mit source="compact" VOR dem PostCompact-Hook. Ihn wie einen
// Sessionstart zu behandeln hat die Freigabe mitten in laufender Arbeit
// getoetet (gemessen: 14 Compacts in einer Session). Der Plan-Teil des
// laufenden Themas kommt seit Runde 12 (10.12.2026) am Ende dieses Hooks zurueck
// in den Kontext — die Ausgabe des PostCompact-Hooks kam nie an. Die Wachen in
// approvalStatus() (beide Prompt-Deckel) bleiben scharf.
//
// Ausnahme von der Ausnahme: der Trivial-Ausweg hat keine Themengrenze und
// stirbt weiterhin am Compact. Erkannt am Wort, nicht am fehlenden Plan-Hash —
// ein frueh gegebenes „go" hat oft noch keinen Plan (27.09.2026).
if (st && sessionId) {
  if (source === 'compact' && st.APPROVAL_SURVIVES_COMPACT) {
    const s = st.readState(sessionId);
    if (s.approvedAt && !st.isTrivialApproval(s)) {
      st.writeState(sessionId, { survivedCompact: true });
      notes.push('Plan-Freigabe ueber den Compact hinweg erhalten');
    } else if (s.approvedAt && st.AUTONOM_MODE && s.autonomous === true) {
      // Runde 11: im Autonom-Modus faellt nur der Trivial-Ausweg weg, die
      // Freigabe fuer die Sitzung bleibt (dann wieder mit Plan-Pflicht).
      st.writeState(sessionId, { trivial: false, survivedCompact: true });
      notes.push('Autonom-Modus ueber den Compact erhalten, Trivial-Ausweg verfaellt');
    } else if (s.approvedAt) {
      st.clearApproval(sessionId, 'Compact — Trivial-Freigabe verfaellt');
    }
  } else {
    st.clearApproval(sessionId, `Session-Start (${source || 'unbekannt'})`);
  }
}
st?.pruneOldState();

// --- Plan-Archiv (Runde 12, 10.12.2026) ------------------------------------
// startup und clear sind Themengrenzen, die Freigabe ist oben schon geloescht:
// den alten Plan byte-gleich nach .claude/plan-archive/ legen, damit seine
// Verdicts kein neues Thema oeffnen und die Datei nicht endlos waechst. Bei
// Fortsetzungen (gemessen 8 von 22 Starts seit 01.12.) holt `--restore` ihn
// zurueck. resume und compact archivieren nie. Bibliothek dynamisch: ein Fehler
// darin darf weder Kernregeln noch Warnungen mitreissen.
let planArchiv = null;
let planArchivFehler = '';
try { planArchiv = await import('./lib/plan-archive.mjs'); } catch (err) { planArchivFehler = String(err?.message || err).split('\n')[0]; }
if (st?.PLAN_ARCHIVE && (source === 'startup' || source === 'clear')) {
  if (!planArchiv) {
    notes.push(`FEHLER: Plan-Archiv nicht ladbar (${planArchivFehler}) — alter Plan bleibt stehen`);
  } else {
    const r = planArchiv.archivePlan(st.PLAN_FILE, { reason: `Sitzungsstart ${source}` });
    if (r.archived) {
      notes.push(`Plan archiviert: ${r.file}`);
      parts.push(`<plan-archiv>Der Plan der letzten Sitzung liegt jetzt in ${r.file}; .claude/plan-current.md traegt nur noch die Zeigerzeile. Setzt diese Sitzung dasselbe Thema fort: node scripts/hooks/plan-archive.mjs --restore. Sonst den neuen Plan unter die Zeigerzeile schreiben.</plan-archiv>`);
    } else if (r.error) {
      notes.push(`FEHLER: Plan-Archiv — ${r.error}`);
    }
  }
}

// --- Kernregeln in den Prefix ---------------------------------------------
// Bis 2026-09-01 wurden die Kernregeln bei JEDEM Prompt neu angehaengt (2.601
// Zeichen, gemessen). Der Prefix wird zwischengespeichert und einmal bezahlt,
// ein Per-Turn-Anhang wird mit jedem Turn erneut gelesen — perf-critic hat den
// Unterschied mit Faktor 31 beziffert. Inhaltlich aendert sich nichts: derselbe
// Text, nur einmal statt N-mal.
//
// Die Datei traegt bewusst KEIN `tier1-`-Praefix — `_build-bundle.mjs` loescht
// in diesem Ordner alles, was so heisst und nicht aus MEMORY.md stammt.
const KERNREGELN_SRC = join(PROJECT_DIR, 'infra', 'claude-settings', 'discipline.md');
const KERNREGELN_DST = join(rulesDir, '00-kernregeln.md');
if (wantsMemory && existsSync(KERNREGELN_SRC)) {
  try {
    mkdirSync(rulesDir, { recursive: true });
    const src = readFileSync(KERNREGELN_SRC, 'utf8');
    let dst = '';
    try { dst = readFileSync(KERNREGELN_DST, 'utf8'); } catch { /* fehlt */ }
    if (dst !== src) {
      writeFileSync(KERNREGELN_DST, src);
      notes.push('Kernregeln in .claude/rules aktualisiert');
    }
  } catch (err) {
    notes.push(`FEHLER: Kernregeln nicht in den Prefix kopierbar — ${err.message}`);
  }
}


// --- Memory-Index frisch halten -------------------------------------------
// Bis 2026-09-01 hatte `index-memories.mjs` keinen einzigen Aufrufer
// (`grep -rn "index-memories"` → 0). Folge: der Vektor-Index war 23 Tage alt und
// neun Memory-Dateien standen nie darin, darunter die Rang-1-Regel. Ein Recall,
// der die wichtigste Regel nicht findet, ist schlimmer als keiner — er sieht aus,
// als haette er gesucht.
//
// Der Indexer laeuft deshalb detached: er laedt ein Embedding-Modell und braucht
// Sekunden bis Minuten. Wuerde der Hook darauf warten, verzoegerte er jeden
// Session-Start; scheiterte er, blockierte er ihn.
const MARKER = join(home, '.claude', 'agentdb', 'last-index.json');
const REINDEX_OFF = process.env.MEMORY_REINDEX === '0';

function newestMemoryMtime() {
  try {
    return readdirSync(memDir)
      .filter((f) => f.endsWith('.md') && f !== 'MEMORY.md' && !f.startsWith('_'))
      .reduce((mx, f) => Math.max(mx, statSync(join(memDir, f)).mtimeMs), 0);
  } catch { return 0; }
}

if (wantsMemory && !REINDEX_OFF && existsSync(memDir)) {
  let marker = null;
  try { marker = JSON.parse(readFileSync(MARKER, 'utf8')); } catch { /* fehlt oder kaputt */ }
  const markerAt = marker?.at ? Date.parse(marker.at) : 0;
  const ageDays = markerAt ? (Date.now() - markerAt) / 864e5 : Infinity;

  // Nur reindizieren, wenn es etwas zu tun gibt: Marker fehlt, Marker aelter als
  // drei Tage, oder eine Memory-Datei ist juenger als der letzte Lauf.
  const stale = !markerAt || ageDays > 3 || newestMemoryMtime() > markerAt;
  if (stale) {
    try {
      const child = spawn(process.execPath, [join(PROJECT_DIR, 'scripts', 'agentdb', 'index-memories.mjs')], {
        cwd: PROJECT_DIR, detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.unref();
      notes.push(markerAt ? `Memory-Reindex gestartet (Index ${ageDays.toFixed(1)} Tage alt)` : 'Memory-Reindex gestartet (kein Index-Marker)');
    } catch (err) {
      notes.push(`FEHLER: Memory-Reindex nicht startbar — ${err.message}`);
    }
  }

  // Sichtbare Warnung statt stiller Verrottung: ein sehr alter Index bedeutet,
  // dass der Reindex mehrfach hintereinander nicht durchgelaufen ist.
  if (ageDays > 3) {
    parts.push(`<memory-index-warnung>Der Vektor-Index ist ${Number.isFinite(ageDays) ? ageDays.toFixed(0) + ' Tage alt' : 'nie gebaut worden'}. Ein Reindex laeuft jetzt im Hintergrund, ist aber noch nicht fertig. Verlass dich in dieser Session nicht auf semantischen Memory-Recall — lies die Dateien direkt. Sag dem User diesen Befund.</memory-index-warnung>`);
  }
}


// --- Ist das Schreib-Gate ueberhaupt installiert? -------------------------
// Ein PreToolUse-Gate faellt still OFFEN aus: wenn es nicht registriert ist,
// fehlt kein Signal, es passiert einfach nichts. Genau so war der Vektor-Index
// 23 Tage tot, ohne dass es jemandem auffiel. Der pre-push-Check fragt dasselbe,
// aber erst beim Push — zwischen einem Dropbox-Konflikt an settings.json und
// dem naechsten Push waere das Gate unbemerkt aus.
const ERWARTETE_HOOKS = [
  ['PreToolUse', 'write-gate.mjs', 'das Schreib-Gate — ohne das laufen Aenderungen ohne freigegebenen Plan durch'],
  ['PostToolUse', 'secret-redact.mjs', 'der Leck-Schutz — ohne den landen Geheimnisse aus Befehlsausgaben im Sitzungsprotokoll'],
  ['PostToolUseFailure', 'secret-redact.mjs', 'die Leck-Meldung bei Fehlschlaegen'],
  ['Stop', 'answer-check.mjs', 'die Antwort-Bremsen — ohne die gehen unbelegte Zahlen an den User raus'],
  ['UserPromptSubmit', 'prompt-submit.mjs', 'die Kernregeln pro Turn'],
  ['UserPromptSubmit', 'code-prompt-reviewer.mjs', 'die Spec-Pflicht bei Code:-Auftraegen'],
  ['PostCompact', 'post-compact.mjs', 'der PostCompact-Platzhalter (seit Runde 12 leer; das Nachspielen nach dem Compact macht dieser Hook)'],
  ['PreCompact', 'compact-reset.mjs', 'das Zuruecksetzen des Freigabe-Zustands vor einem Compact'],
  ['SessionStart', 'start-watcher.mjs', 'die Prozess-Bremse — ohne die laufen Suchen nach Abbruch weiter und bremsen das Spiel'],
];

try {
  const roh = readFileSync(join(PROJECT_DIR, '.claude', 'settings.json'), 'utf8');
  const installed = JSON.parse(roh);

  // Frage 1: laeuft noch alles, was laufen soll? Bisher wurde nur nach dem
  // Schreib-Gate gefragt — die uebrigen fuenf konnten still verschwinden.
  const fehlt = ERWARTETE_HOOKS
    .filter(([ereignis, datei]) => !JSON.stringify(installed?.hooks?.[ereignis] || []).includes(datei))
    .map(([, datei, zweck]) => `${datei} (${zweck})`);
  if (fehlt.length) {
    parts.push(`<gate-warnung>In .claude/settings.json ist NICHT registriert: ${fehlt.join('; ')}. Was dort fehlt, greift in dieser Session gar nicht — ein nicht registrierter Hook faellt still aus, es gibt kein Fehlersignal. Sag dem User diesen Befund und schlag \`npm run setup-hooks\` vor.</gate-warnung>`);
  }

  // Frage 2, seit der Sicherheitsdurchsicht am 19.09.2026: ist die Datei noch
  // die, die wir kennen? Sie ist auf dieser Workstation ein Verweis nach
  // Dropbox (reference_workstation_sync); ein Konflikt-Merge dort schreibt sie
  // um, ohne dass hier etwas auffaellt. Schreibzugriffe ueber den Zielpfad
  // sperrt das Gate seit derselben Durchsicht selbst (toRel loest den Verweis
  // auf) — gegen eine Aenderung VON AUSSEN hilft nur, sie zu melden.
  const jetzt = createHash('sha256').update(roh.replace(/\r\n/g, '\n')).digest('hex').slice(0, 12);
  const vorher = st?.readGlobal().settingsFingerprint || '';
  if (vorher && vorher !== jetzt) {
    parts.push(`<gate-warnung>.claude/settings.json hat sich seit der letzten Session geaendert (Fingerabdruck ${vorher} -> ${jetzt}). Diese Datei entscheidet, welche Gates ueberhaupt laufen. Sag dem User diesen Befund.</gate-warnung>`);
  }
  if (st && vorher !== jetzt) st.writeGlobal({ settingsFingerprint: jetzt });
} catch {
  // Keine lesbare settings.json: der Drift-Check im pre-push meldet das ohnehin.
}

// --- Laesst sich jeder Hook laden, und ist keiner abgeschaltet? -----------
// Seit Runde 10 (24.10.2026). Registriert heisst nicht ladbar: ein Hook mit
// fehlender Bibliothek oder umbenanntem Import stirbt mit Exit 1, und Claude
// Code laeuft ohne ihn weiter (gate-faellt-offen-bei-fehlender-datei). Dazu die
// Schalter, die alle Waechter auf einmal abstellen (disableAllHooks in
// .claude/settings.local.json, hooks-abschaltbar-settings-local). Eigener
// Prozess mit Frist: stirbt die Pruefung, steht der Start-Hook trotzdem.
try {
  const out = execFileSync(process.execPath, [join(PROJECT_DIR, 'scripts', 'hooks', 'check-hook-load.mjs'), '--json'], {
    cwd: PROJECT_DIR, timeout: 30_000, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CLAUDE_PROJECT_DIR: PROJECT_DIR },
  });
  const r = JSON.parse(out);
  if (r.fehler?.length) {
    notes.push(`FEHLER: ${r.fehler.length} Hook-Ladefehler`);
    parts.push(`<gate-warnung>Diese Hooks lassen sich nicht laden und fallen in dieser Sitzung still aus: ${r.fehler.join('; ')}. Sag dem User diesen Befund und repariere scripts/hooks/ zuerst.</gate-warnung>`);
  }
  if (r.warnungen?.length) {
    notes.push(`WARNUNG: ${r.warnungen.length} Waechter-Schalter gesetzt`);
    parts.push(`<gate-warnung>Waechter abgeschaltet: ${r.warnungen.join('; ')}. Sag dem User diesen Befund.</gate-warnung>`);
  }
} catch (err) {
  notes.push('FEHLER: Hook-Ladepruefung gescheitert');
  parts.push(`<gate-warnung>Die Ladepruefung der Hooks (scripts/hooks/check-hook-load.mjs) ist gescheitert (${String(err?.message || err).split('\n')[0]}). Ob alle Waechter laufen, ist ungeprueft. Sag dem User diesen Befund.</gate-warnung>`);
}


// --- Woechentlicher Drift-Audit -------------------------------------------
const g = st?.readGlobal() || {};
const lastAudit = g.lastAuditRun ? Date.parse(g.lastAuditRun) : 0;
if (st && source === 'startup' && Date.now() - lastAudit > 7 * 864e5) {
  try {
    const out = execFileSync(process.execPath, [join(PROJECT_DIR, 'scripts', 'drift-audit.mjs')], {
      cwd: PROJECT_DIR, timeout: 60_000, encoding: 'utf8',
    });
    parts.push(`<drift-audit hinweis="woechentlicher Compliance-Report. Zeig dem User die GESAMT-Zeile und sag, ob sich die Werte gegen die Baseline verbessert oder verschlechtert haben.">\n${out}\n</drift-audit>`);
    notes.push('Wochen-Drift-Audit gelaufen');
    st.writeGlobal({ lastAuditRun: new Date().toISOString() });
  } catch {
    // Kein Transcript, kein Node, egal — der Audit ist Diagnose, kein Gate.
  }
}

// --- Groessenbremse --------------------------------------------------------
// Harte Grenze der Zustellung, im CLI-Binary gemessen (2026-09-01):
// `additionalContext` laenger als 10.000 Zeichen wird in eine Datei ausgelagert
// und nur die ersten 2.000 Zeichen erreichen den Kontext — lautlos. Genau so
// ist das 64-KB-Bundle monatelang verschwunden. Ab jetzt schlaegt es an:
// lieber ein sichtbarer Fehler als still zugestellte Regeln, die nie ankamen.
const HOOK_LIMIT = 10_000;

// --- Plan nach dem Compact (Runde 12, 10.12.2026) ---------------------------
// Bis hierher spielte post-compact.mjs den Plan ein — dessen Ausgabe kommt nie
// im Kontext an (Sitzung c2d0d0e5: 14 Compacts, 0 PostCompact-Eintraege), die
// dieses Hooks schon. Der Auszug kommt ZULETZT und aus dem Restplatz, in Bytes
// (nie kleiner als die Zeichenzahl): die Warnungen oben haben keine feste
// Laenge, und ueber der Grenze ersetzt die Bremse unten ALLES, auch die
// Kernregeln. Im Zweifel faellt deshalb zuerst der Auszug weg
// (logic-flow-critic, 10.12.2026).
const PLAN_PUFFER = 500;
let planAuszug = '';
if (st && sessionId && source === 'compact') {
  try {
    const status = st.approvalStatus(sessionId);
    if (!status.ok) {
      parts.push(`<freigabe-hinweis>Es wurde gerade komprimiert. Es liegt KEINE gueltige Freigabe vor (${status.reason}). Wenn Code-Aenderungen offen sind, leg den Plan vor und hol dir die Freigabe.</freigabe-hinweis>`);
    } else if (!planArchiv) {
      notes.push(`FEHLER: Plan-Auszug nach Compact — Bibliothek nicht ladbar (${planArchivFehler})`);
    } else {
      let text = '';
      try { text = readFileSync(st.PLAN_FILE, 'utf8'); } catch { /* kein Plan */ }
      const t = st.topicPlanText(status.state);
      const teil = planArchiv.currentPart(text, t.scoped ? t.text : '');
      if (teil) {
        const hinweis = status.autonomous
          ? 'Autonom-Modus: die Freigabe gilt bis manuelle Freigabe oder Sitzungsende; jedes neue Code:-Thema braucht einen eigenen, angehaengten Plan mit Verdicts.'
          : 'Dieses Thema ist freigegeben, die Freigabe gilt ueber den Compact. Fuer ein neues Thema brauchst du eine neue Freigabe.';
        const kopf = `<freigegebener-plan hinweis="Nach dem Compact neu eingespielt: der Plan-Teil des laufenden Themas. ${hinweis} Volltext in .claude/plan-current.md.">\n`;
        const fuss = '\n</freigegebener-plan>';
        const rest = HOOK_LIMIT - Buffer.byteLength(parts.join('\n\n')) - Buffer.byteLength(kopf + fuss) - 2 - PLAN_PUFFER;
        const body = rest >= 800 ? planArchiv.excerpt(teil, rest) : '';
        if (body) planAuszug = kopf + body + fuss;
        else notes.push('Plan-Auszug passt nicht in den Kontext — Volltext in .claude/plan-current.md');
      }
    }
  } catch (err) {
    notes.push(`FEHLER: Plan-Auszug nach Compact (${String(err?.message || err).split('\n')[0]})`);
  }
}

let context = parts.join('\n\n');
if (planAuszug) {
  const mit = `${context}\n\n${planAuszug}`;
  if (Buffer.byteLength(mit) <= HOOK_LIMIT) {
    context = mit;
    notes.push('Plan-Teil nach Compact neu eingespielt');
  } else {
    notes.push('Plan-Auszug weggelassen (Zustellgrenze) — Volltext in .claude/plan-current.md');
  }
}
if (context.length > HOOK_LIMIT) {
  const over = context.length;
  context = [
    'FEHLER — SessionStart-Hook ueber der Zustellgrenze.',
    `Der Hook wollte ${over} Zeichen einspielen, die Grenze liegt bei ${HOOK_LIMIT}.`,
    'Darueber landet alles in einer Datei und nur 2.000 Zeichen erreichen den Kontext.',
    'Der Inhalt wurde deshalb NICHT eingespielt. Sag dem User zuerst diesen Satz,',
    'bevor du irgendetwas anderes tust: der SessionStart-Hook liefert zu viel und',
    'muss in scripts/hooks/session-start.mjs gekuerzt werden.',
  ].join('\n');
  notes.push(`FEHLER: Hook-Kontext ${over} > ${HOOK_LIMIT} Zeichen — nichts eingespielt`);
}

process.stdout.write(JSON.stringify({
  systemMessage: notes.length ? `[metastats] ${notes.join(' · ')}` : undefined,
  suppressOutput: true,
  hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: context,
  },
}));
process.exit(0);

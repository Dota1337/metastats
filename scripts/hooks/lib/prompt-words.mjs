// Was ein User-Prompt fuer die Disziplin-Hooks bedeutet: Freigabe, Trivial-
// Ausweg, neues Thema, Maschinen-Meldung. Reine Textlogik, testbar ohne Hook.
//
// Bis Runde 10 (24.10.2026) stand das doppelt: prompt-submit.mjs mit
// Laengengrenze, code-prompt-reviewer.mjs ohne. Folgen laut
// Sicherheitsdurchsicht: „Ist das trivial?" und „Ok, aber mach X anders" zaehlten
// als Freigabe (freigabe-aus-rueckfrage), und ein einziges „typo" irgendwo in
// einem langen Auftrag schaltete die Review-Erinnerung ab
// (trivial-marker-ohne-laengengrenze).

// `k`, `jo` und `mach` sind hier bewusst NICHT dabei: sie kamen in keiner der
// bisher erteilten Freigaben vor (`.git/metastats-discipline/*.json` am
// 2026-09-01: go, Go, "Ja und go", "Go B", "Go Freigabe", "Passt, …"), sind aber
// die haeufigsten Anfaenge normaler Auftraege („mach weiter mit X").
const APPROVAL = /^\s*(go|ok|okay|passt|freigabe|freigegeben|los|ja|yes|approved|genehmigt)\b/i;
const TRIVIAL = /\b(trivial|spot-?fix)\b/i;
const NEW_TOPIC = /^\s*code\s*:/i;
// Kurz genug, um eine reine Zustimmung zu sein. „ok, aber mach X anders" ist
// keine Freigabe des vorgelegten Plans, sondern ein neuer Auftrag.
const MAX_LAENGE = 120;
// Eine Rueckfrage oder ein Vorbehalt ist keine Zustimmung.
const VORBEHALT = /\b(aber|but|jedoch|allerdings|however|sondern|au(ss|ß)er|except)\b/i;
// Verneinung direkt vor dem Wort: „nicht trivial", „kein Spot-Fix", „not trivial".
const VERNEINT = /\b(nicht|kein|keine|keinen|keiner|nie|niemals|not|no|never|isn'?t)\s+((so|ganz|wirklich|mehr|eher|unbedingt|really|quite|exactly|a)\s+)?$/i;

/**
 * Nicht vom User: Subagent-Fertigmeldungen, Hook-Reminder, Bash-Echos. Sie
 * kommen ueber denselben Kanal an und duerfen niemals eine Freigabe erzeugen.
 * Belegt eingetreten (2026-09-01): eine 18k Zeichen lange Agent-Meldung enthielt
 * das Wort „trivial" und hat sich damit selbst freigegeben.
 */
export function isMachinePrompt(prompt) {
  const p = String(prompt || '');
  // Seit Runde 11 (06.12.2026) auch Rueckmeldungen von Subagenten: sie kommen
  // als „Another Claude session sent a message: <agent-message …>" an, also
  // NICHT mit „<" vorne, und loesen den Prompt-Hook trotzdem aus (gemessen im
  // Verlauf ecd2fddc: Zeile 6662 Rueckmeldung, 6663 Zeiger von prompt-submit).
  // Ohne diese Zeile haetten sie mitgezaehlt und mit dem Autonom-Modus sich
  // selbst freigegeben — der spec-architect schreibt „`autonom` → …" in jeden
  // Bericht.
  return /^\s*</.test(p)
    || /^\s*Another Claude session sent a message\b/i.test(p)
    || /<agent-message\b/i.test(p.slice(0, 300));
}

/** Neuer `Code:`-Auftrag = neues Thema. */
export function isNewTopic(prompt) {
  return NEW_TOPIC.test(String(prompt || ''));
}

function kurzUndVorbehaltlos(p) {
  return p.length <= MAX_LAENGE && !p.includes('?') && !VORBEHALT.test(p);
}

/** „go", „Passt", „Code: ja" — kurz, ohne Frage, ohne Vorbehalt. */
export function isApprovalPrompt(prompt) {
  const p = String(prompt || '').trim();
  return kurzUndVorbehaltlos(p) && APPROVAL.test(p.replace(NEW_TOPIC, ''));
}

/**
 * Trivial-Ausweg. Dieselben Grenzen wie die Freigabe, dazu: das Wort darf nicht
 * verneint sein. `extra` = weitere Marker (der Review-Hinweis kennt auch „typo").
 */
export function isTrivialPrompt(prompt, extra = []) {
  const p = String(prompt || '').trim();
  if (!kurzUndVorbehaltlos(p)) return false;
  for (const re of [TRIVIAL, ...extra]) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of p.matchAll(g)) {
      if (!VERNEINT.test(p.slice(0, m.index))) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ Runde 11
// 06.12.2026, User: „BAUE DIE SPERRE UM, DAMIT WIR IN ZUKUNFT HIER KEINE
// PROBLEME MEHR HABEN". In einer Nacht nicht erkannt: „…Arbeite autonom weiter,
// meine Freigabe hast du hiermit…" (zu lang, faengt nicht mit go an) und
// „Hier noch das Go". Den in AGENTS.md versprochenen Modus `autonom` gab es in
// der Sperre gar nicht. Gegenbeispiele aus der Durchsicht (logic-flow-critic),
// die NICHT freigeben duerfen: „Riot hat die Freigabe erteilt", „Das ist ein
// No-Go", „Du hast die Freigabe nicht.", „autonom aus", „Die Sammler laufen
// autonom auf der Box", „works autonomously".

/** Saetze und das Autonom-Wort werden nur bis zu dieser Laenge gelesen. */
const MAX_SATZ_TEXT = 600;
/** Beilaeufige Zustimmung: erneuert nur das 8er-Fenster, nicht den Themen-Deckel (Runde 8). */
const BEILAEUFIG = /^\s*(ok|okay|ja|yes)\b/i;
const AUSDRUECKLICH = /\b(go|passt|los|freigabe|freigegeben|approved|genehmigt)\b/i;
const NEGATION = /\b(nicht|nich|kein\w*|nie|niemals|not|no|never|don'?t|isn'?t)\b/i;
const BEDINGUNG = /\b(wenn|falls|sobald|sofern|if|once|unless|when)\b/i;

/** Ausdrueckliche Freigabe-Saetze: nur 1./2. Person, nie ueber Dritte („Riot hat die Freigabe erteilt"). */
const FREIGABE_SATZ = [
  /\b(?:meine|die|volle)\s+freigabe\s+hast\s+du\b/i,
  /\bdu\s+hast\s+(?:(?:hiermit|jetzt|nun|ab\s+jetzt|von\s+mir)\s+)*(?:meine|die|volle)\s+freigabe\b/i,
  /\b(?:ich|wir)\s+(?:gebe|geben|erteile|erteilen)\s+(?:dir\s+|euch\s+)?(?:hiermit\s+)?(?:die\s+|meine\s+|unsere\s+|volle\s+)?freigabe\b/i,
  /\bhiermit\s+(?:freigegeben|(?:die|meine)\s+freigabe)\b/i,
  /\bfreigabe\s+(?:ist\s+)?hiermit\s+(?:erteilt|gegeben)\b/i,
  // „Hier noch das Go" — nur am Satzende, damit „das Go-Live" und „das Go
  // fuer morgen" nicht zaehlen.
  /\b(?:das|mein|dein|the|my)\s+go\b\s*(?=[.!,;:)]|$)/i,
  /\byou\s+have\s+my\s+(?:approval|go)\b/i,
];

/** Autonom nur in festen Formen, die MICH meinen — nie „der Sammler laeuft autonom". */
const AUTONOM_FORM = [
  /\barbeite(?:st)?\b[^.!?\n,;]{0,20}\bautonom/i,
  /\bmach\w*\s+(?:ab\s+jetzt\s+|jetzt\s+)?(?:autonom\w*\s+weiter|weiter\s+autonom)\b/i,
  /\bautonom\w*\s+freigabe\b/i,
  /\bautonom\w*[\s-]+(?:modus|mode)\s+(?:an|ein|aktivier\w*|on)\b/i,
  /^(?:code\s*:\s*)?(?:go\s*[,!.]?\s*)?autonom(?:ous)?\s*[.!]*$/i,
  /\b(?:work|continue|proceed)\s+autonomously\b/i,
  /\bautonomous\s+(?:mode|approval)\b/i,
];
const AUTONOM_WORT = /\bautonom\w*/gi;
const AUS_DAVOR = /\b(nicht|nich|kein\w*|nie|niemals|schluss|beende\w*|stopp\w*|stop|deaktivier\w*|not|no|never|don'?t)\b/i;
const AUS_DANACH = /^(?:[\s-]+(?:modus|mode))?\s+(?:ist\s+|wieder\s+|jetzt\s+)?(?:aus|beenden|beendet|stoppen|stop|off|vorbei|deaktivier\w*)\b/i;

/** Rueckkehr zur Freigabe je Thema. Das Wort „Freigabe" darin ist KEINE Zustimmung. */
const MANUELL = [
  /\bmanuell\w*\s+freigabe\w*/gi,
  /\bfreigabe\b[^.!?\n]{0,25}\bmanuell\w*/gi,
  /\bmanual\s+approval\b/gi,
];

function ohneZitate(p) { return p.replace(/`[^`\n]*`/g, ' '); }
function saetze(p) { return p.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean); }
function satzTraegt(s) { return !s.includes('?') && !NEGATION.test(s) && !BEDINGUNG.test(s) && !VORBEHALT.test(s); }

/** Wird „autonom" in diesem Satz verneint oder abgeschaltet? Gilt nur im selben Satzteil. */
function autonomAus(satz) {
  for (const m of satz.matchAll(AUTONOM_WORT)) {
    const teil = satz.slice(0, m.index).split(/[,;:–—(]/).pop().slice(-40);
    if (AUS_DAVOR.test(teil)) return true;
    if (AUS_DANACH.test(satz.slice(m.index + m[0].length))) return true;
  }
  return false;
}

/** „manuelle Freigabe", „Freigabe ab jetzt wieder manuell", „autonom aus", „Schluss mit autonom". */
export function isManualPrompt(prompt) {
  if (isMachinePrompt(prompt)) return false;
  for (const s of saetze(ohneZitate(String(prompt || '').trim()))) {
    if (s.includes('?')) continue;
    if (MANUELL.some((re) => new RegExp(re.source, 'i').test(s))) return true;
    if (autonomAus(s)) return true;
  }
  return false;
}

/** Der Text ohne Manuell-Wendungen — fuer die Frage, ob DANEBEN noch freigegeben wird („go, ab jetzt manuelle Freigabe"). */
export function withoutManual(prompt) {
  let p = String(prompt || '');
  for (const re of MANUELL) p = p.replace(re, ' ');
  return p.replace(/[ \t]+/g, ' ').trim();
}

// Pruefkerne OHNE Laengengrenze — eine Quelle fuer die Erkennung (bis 600
// Zeichen) und den Hinweis darueber (overlongApproval, 12.12.2026).
function autonomKern(roh) {
  // Spricht ueber das Wort statt es zu sagen, z. B. Zitat aus AGENTS.md.
  if (/`\s*autonom/i.test(roh)) return false;
  if (isManualPrompt(roh)) return false;
  for (const s of saetze(roh)) {
    if (s.includes('?') || BEDINGUNG.test(s)) continue;
    if (AUTONOM_FORM.some((re) => re.test(s)) && !autonomAus(s)) return true;
  }
  return false;
}

function freigabeSatzKern(roh) {
  return saetze(ohneZitate(roh)).some((s) => satzTraegt(s) && FREIGABE_SATZ.some((re) => re.test(s)));
}

/** Autonom-Modus AN: „autonom", „Arbeite autonom weiter", „GO für autonome Freigabe!". */
export function isAutonomousPrompt(prompt) {
  const roh = String(prompt || '').trim();
  if (!roh || roh.length > MAX_SATZ_TEXT || isMachinePrompt(roh)) return false;
  return autonomKern(roh);
}

/** Ausdruecklicher Freigabe-Satz irgendwo in einer Nachricht bis 600 Zeichen. */
export function isSentenceApproval(prompt) {
  const roh = String(prompt || '').trim();
  if (!roh || roh.length > MAX_SATZ_TEXT || isMachinePrompt(roh)) return false;
  return freigabeSatzKern(roh);
}

/**
 * Was eine Nachricht UEBER der Laengengrenze freigegeben haette, waere sie
 * kuerzer: ['autonom'] / ['freigabe'] / beides, sonst []. Gibt nichts frei —
 * nur fuer den Hinweis in prompt-submit.mjs. Bis 12.12.2026 blieb das still:
 * am 10.12. wirkte eine lange Freigabe („Du hast hiermit mein Go, …") nicht,
 * und niemand merkte es. Nie bei Maschinen-Meldungen oder „manuelle Freigabe".
 */
export function overlongApproval(prompt) {
  const roh = String(prompt || '').trim();
  if (!roh || roh.length <= MAX_SATZ_TEXT || isMachinePrompt(roh) || isManualPrompt(roh)) return [];
  return [autonomKern(roh) && 'autonom', freigabeSatzKern(roh) && 'freigabe'].filter(Boolean);
}

export { MAX_SATZ_TEXT };

/**
 * 'explicit' (go, passt, los, freigabe, `Code: <Freigabe>`, Freigabe-Satz) startet
 * das Thema frisch; 'casual' (ok, okay, ja, yes) erneuert nur das 8er-Fenster;
 * null = keine Freigabe.
 */
export function approvalKind(prompt) {
  const p = String(prompt || '').trim();
  if (!p || isMachinePrompt(p)) return null;
  if (isApprovalPrompt(p)) {
    if (isNewTopic(p)) return 'explicit';
    return BEILAEUFIG.test(p) && !AUSDRUECKLICH.test(p) ? 'casual' : 'explicit';
  }
  return isSentenceApproval(p) ? 'explicit' : null;
}

// Notschalter-Verzeichnis (infra/kill-switches.json): Erkennung + Pruefung.
//
// Ein „Schalter" ist hier alles, was einen Code-Weg an- oder abschaltet, ohne
// dass Code geaendert wird: eine Umgebungsvariable, die gegen einen An/Aus-Wert
// verglichen wird, eine Schalter-Datei (*.off) oder eine feste Konstante
// `export const X = true|false;`. Anlass (Setup-Analyse Welle 3, 10.12.2026):
// 113 solcher Schalter, aber kein Verzeichnis — niemand wusste, welche noch
// gebraucht werden, und alte Rueckwege blieben stehen, obwohl ihr AUS-Zustand
// laengst behobene Fehler zurueckbringt (MV_USE_INFLIGHT_RESUME, TFT_IMG_PROXY).
//
// Alles hier ist rein (keine Datei-, Git- oder Uhr-Zugriffe): die Aufrufer
// geben Dateiinhalte, das Verzeichnis, „heute" und den Set-Stand hinein. So
// kann kein Test an einem bestimmten Datum ploetzlich rot werden.
//
// Erkennungs-Regeln (jede mit eigenem Testfall in check-kill-switches.test.mjs):
//   env-cmp     process.env.X / env.X / process.env['X'], optional `?? 'a'`,
//               `|| 'a'`, Klammer, .trim()/.toLowerCase(), dann ===/!==/==/!=
//               gegen 0|1|true|false|on|off|yes|no — auch umgedreht.
//   env-flow    `name = process.env.X` (auch als Parameter-Vorgabe oder mit
//               String(…)), und `name` wird in den naechsten 15 Zeilen so
//               verglichen.
//   doc         eine Zeile nennt `X=0|1|true|false|on|off|shadow` und X wird
//               irgendwo ueber process.env/env gelesen (Schalter, deren Wert in
//               eine Hilfsfunktion weitergereicht wird).
//   sh-default  Shell `${X:-…}` verglichen mit einem An/Aus-Wert.
//   off-file    Text-Literal, das auf `.off` endet (Schalter-Datei).
//   const       `export const X = true|false;` (X nur Grossbuchstaben).
// Grenze, bewusst: Schalter, die nur ueber „Variable leer/gesetzt" wirken
// (z. B. TFT_IMG_BLOB_BASE), erkennt die Pruefung nicht.

export const LIT = '(?:0|1|true|false|on|off|yes|no)';
const NAME = '([A-Z][A-Z0-9_]{2,})';
const ENV = String.raw`(?:process\.env|\benv)`;
// Kein Rueckverweis auf eine Gruppe: TAIL steht in Mustern mit unterschiedlich
// vielen Gruppen davor.
const QUOTED = String.raw`(?:'[^'\n]*'|"[^"\n]*"|\x60[^\x60\n]*\x60)`;
const TAIL = String.raw`(?:\s*(?:\?\?|\|\|)\s*${QUOTED})?\s*\)?(?:\s*\.trim\(\))?(?:\s*\.toLowerCase\(\))?(?:\s*\.trim\(\))?\s*(?:===|!==|==|!=)\s*['"\x60]${LIT}['"\x60]`;

const RE_ENV_CMP = new RegExp(String.raw`${ENV}(?:\.${NAME}|\[\s*['"]${NAME}['"]\s*\])${TAIL}`, 'g');
const RE_ENV_REV = new RegExp(String.raw`['"\x60]${LIT}['"\x60]\s*(?:===|!==|==|!=)\s*\(?\s*${ENV}\.${NAME}`, 'g');
// Typangabe ohne Komma/Klammer, sonst schluckt der erste Parameter die
// folgenden (`f(sp: URLSearchParams, env: string = process.env.X)`).
const RE_FLOW_SRC = new RegExp(String.raw`\b([a-zA-Z_$][\w$]*)\s*(?::[^=;,()\n]{1,60})?=\s*(?:String\(\s*)?${ENV}\.${NAME}`, 'g');
const RE_DOC = new RegExp(String.raw`\b${NAME}=(?:0|1|true|false|on|off|shadow)\b`, 'g');
const RE_SH = new RegExp(String.raw`\$\{${NAME}:-[^}]*\}"?\s*!?==?\s*"?${LIT}"?`, 'g');
const RE_OFF = /['"/]([\w.-]+\.off)['"]/g;
const RE_CONST = /^\s*export\s+const\s+([A-Z][A-Z0-9_]{2,})\s*=\s*(?:true|false)\s*;/;
const RE_READ = new RegExp(String.raw`${ENV}(?:\.${NAME}|\[\s*['"]${NAME}['"]\s*\])`, 'g');
const RE_WORD = /[A-Za-z0-9_.-]+/g;

function flowCompare(ident) {
  const id = ident.replace(/\$/g, '\\$');
  return new RegExp(String.raw`(?:\b${id}\b${TAIL})|(?:['"\x60]${LIT}['"\x60]\s*(?:===|!==|==|!=)\s*${id}\b)`);
}

/** Alle Fundstellen einer Datei. files: [{ file, text }]. */
export function scanFiles(files) {
  const found = new Map(); // name -> { rules:Set, sites:[] }
  const envRead = new Set();
  const docHits = [];
  const add = (name, rule, file, line) => {
    const e = found.get(name) ?? { rules: new Set(), sites: [] };
    e.rules.add(rule);
    const site = `${file}:${line}`;
    if (!e.sites.includes(site)) e.sites.push(site);
    found.set(name, e);
  };
  for (const { file, text } of files) {
    const lines = String(text).replace(/\r/g, '').split('\n');
    const isShell = /\.(sh)$/.test(file) || file.startsWith('infra/git-hooks/');
    lines.forEach((ln, i) => {
      let m;
      RE_READ.lastIndex = 0;
      while ((m = RE_READ.exec(ln))) envRead.add(m[1] || m[2]);
      RE_ENV_CMP.lastIndex = 0;
      while ((m = RE_ENV_CMP.exec(ln))) add(m[1] || m[2], 'env-cmp', file, i + 1);
      RE_ENV_REV.lastIndex = 0;
      while ((m = RE_ENV_REV.exec(ln))) add(m[1], 'env-cmp', file, i + 1);
      RE_FLOW_SRC.lastIndex = 0;
      while ((m = RE_FLOW_SRC.exec(ln))) {
        const [, ident, name] = m;
        const cmp = flowCompare(ident);
        const rest = ln.slice(m.index + m[0].length);
        // Fenster endet an einer `}` in Spalte 0 (Ende der Funktion): sonst
        // traefe `raw === 'off'` der naechsten Funktion (TFT_CRAWL_CONCURRENCY).
        const next = lines.slice(i + 1, i + 16);
        const end = next.findIndex((l) => /^}/.test(l));
        const window = [rest, ...(end >= 0 ? next.slice(0, end) : next)].join('\n');
        if (cmp.test(window)) add(name, 'env-flow', file, i + 1);
      }
      RE_DOC.lastIndex = 0;
      while ((m = RE_DOC.exec(ln))) docHits.push({ name: m[1], file, line: i + 1 });
      if (isShell) {
        RE_SH.lastIndex = 0;
        while ((m = RE_SH.exec(ln))) add(m[1], 'sh-default', file, i + 1);
      }
      RE_OFF.lastIndex = 0;
      while ((m = RE_OFF.exec(ln))) add(m[1], 'off-file', file, i + 1);
      const c = RE_CONST.exec(ln);
      if (c) add(c[1], 'const', file, i + 1);
    });
  }
  for (const h of docHits) if (envRead.has(h.name)) add(h.name, 'doc', h.file, h.line);
  return found;
}

/** Menge aller Woerter (fuer „Eintrag ohne Fundstelle": Name wird noch irgendwo genannt). */
export function wordSet(files) {
  const words = new Set();
  for (const { text } of files) {
    for (const w of String(text).match(RE_WORD) ?? []) {
      const parts = w.split('.');
      // jedes Teilstueck und jedes Ende ab einem Punkt (x.gh-dispatch.off → gh-dispatch.off)
      for (let i = 0; i < parts.length; i++) {
        if (parts[i]) words.add(parts[i]);
        const tail = parts.slice(i).join('.');
        if (tail) words.add(tail);
      }
    }
  }
  return words;
}

export const ARTEN = ['notschalter', 'opt-in', 'konstante', 'datei', 'eingabe', 'werkzeug', 'stellwert'];
export const DAUER = ['laeuft-ab', 'dauerhaft'];
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_SET = /^set:(\d+)\+(\d+)$/;

/** 'YYYY-MM-DD' + Tage, in UTC. */
export function addDays(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Faelligkeits-Datum eines Eintrags oder null (unbekannt).
 * set: { setNumber, setStartDate } aus public/tft-set.json — darf fehlen.
 */
export function dueDate(pruefenAb, set) {
  if (typeof pruefenAb !== 'string') return null;
  if (RE_DATE.test(pruefenAb)) return pruefenAb;
  const m = RE_SET.exec(pruefenAb);
  if (!m) return null;
  const n = Number(set?.setNumber);
  const start = set?.setStartDate;
  if (!Number.isFinite(n) || n < Number(m[1]) || typeof start !== 'string' || !RE_DATE.test(start)) return null;
  if (n > Number(m[1])) return start; // spaeteres Set: sofort faellig
  return addDays(start, Number(m[2]));
}

/** Fertiger Eintrag zum Einfuegen (Fehlermeldung „nicht eingetragen"). */
export function draftEntry(name, info, today) {
  const rules = [...(info?.rules ?? [])];
  const art = rules.includes('off-file') ? 'datei' : rules.includes('const') ? 'konstante' : 'notschalter';
  return {
    name, art, dauer: 'laeuft-ab', zweck: '<ein Satz: was schaltet AUS ab, und warum gibt es den Schalter>',
    eingefuehrt: today, pruefen_ab: addDays(today, 60),
  };
}

/**
 * Pruefung. registry: { schalter: [...] }. found: Ergebnis von scanFiles.
 * words: Ergebnis von wordSet. today: 'YYYY-MM-DD' (UTC). set: tft-set.json.
 * Liefert { errors:[string], warnings:[string], due:[entry] } — Faelligkeit ist
 * nie ein Fehler.
 */
export function checkRegistry({ registry, found, words, today, set }) {
  const errors = [];
  const warnings = [];
  const due = [];
  const list = Array.isArray(registry?.schalter) ? registry.schalter : null;
  if (!list) return { errors: ['infra/kill-switches.json: Feld "schalter" fehlt oder ist keine Liste'], warnings, due };
  const seen = new Set();
  for (const e of list) {
    const n = e?.name;
    const where = `Eintrag ${JSON.stringify(n ?? '?')}`;
    if (typeof n !== 'string' || !n) { errors.push(`${where}: name fehlt`); continue; }
    if (seen.has(n)) errors.push(`${where}: doppelt`);
    seen.add(n);
    if (!ARTEN.includes(e.art)) errors.push(`${where}: art muss eins von ${ARTEN.join('|')} sein`);
    if (!DAUER.includes(e.dauer)) errors.push(`${where}: dauer muss laeuft-ab oder dauerhaft sein`);
    if (e.dauer === 'dauerhaft' && !(typeof e.dauerhaft_grund === 'string' && e.dauerhaft_grund.trim().length >= 10)) {
      errors.push(`${where}: dauerhaft braucht dauerhaft_grund (mind. 10 Zeichen)`);
    }
    if (!(typeof e.zweck === 'string' && e.zweck.trim().length >= 10) || /^<.*>$/.test(String(e.zweck).trim())) {
      errors.push(`${where}: zweck fehlt (ein Satz, mind. 10 Zeichen)`);
    }
    if (!(typeof e.pruefen_ab === 'string' && (RE_DATE.test(e.pruefen_ab) || RE_SET.test(e.pruefen_ab)))) {
      errors.push(`${where}: pruefen_ab muss YYYY-MM-DD oder set:<Nr>+<Tage> sein`);
    }
    if (e.eingefuehrt != null && !(typeof e.eingefuehrt === 'string' && RE_DATE.test(e.eingefuehrt))) {
      errors.push(`${where}: eingefuehrt muss YYYY-MM-DD sein`);
    }
    if (e.memory != null && !(Array.isArray(e.memory) && e.memory.every((x) => typeof x === 'string'))) {
      errors.push(`${where}: memory muss eine Liste von Dateinamen sein`);
    }
    if (!words.has(n)) errors.push(`${where}: wird im Code nirgends mehr genannt — Eintrag loeschen`);
    const d = dueDate(e.pruefen_ab, set);
    if (d && typeof today === 'string' && today >= d) due.push({ ...e, faellig_seit: d });
  }
  const missing = [...found.keys()].filter((n) => !seen.has(n)).sort();
  for (const n of missing) {
    const info = found.get(n);
    errors.push(
      `Schalter ${n} (${info.sites.slice(0, 3).join(', ')}) steht nicht in infra/kill-switches.json. ` +
      `Eintrag zum Einfuegen (zweck ausfuellen):\n    ${JSON.stringify(draftEntry(n, info, today))},`,
    );
  }
  if (due.length) warnings.push(`${due.length} Schalter zur Pruefung faellig: ${due.map((x) => x.name).join(', ')}`);
  return { errors, warnings, due };
}

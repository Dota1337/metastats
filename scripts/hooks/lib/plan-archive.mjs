// Plan-Datei je Thema archivieren (Runde 12, 10.12.2026).
//
// Warum: .claude/plan-current.md wurde nie geleert (126.289 Bytes, 23
// Abschnitte seit 05.12.2026). Im manuellen Modus prueft die Sperre die ganze
// Datei — die Verdicts alter Themen reichten so fuer jedes neue. Von Hand
// archiviert wurde zuletzt am 05.12.; Vorsatz haelt nicht, deshalb hier.
//
// Ausloeser (siehe Aufrufer): session-start.mjs bei startup/clear,
// prompt-submit.mjs bei neuem `Code:`-Thema OHNE Freigabewort (sonst wanderte
// bei „Code: go" genau der eben freigegebene Plan ins Archiv), und
// scripts/hooks/plan-archive.mjs fuer selbst begonnene Themen und das
// Zurueckholen bei Fortsetzungen.
//
// Regeln, alle mechanisch:
//   * Immer die GANZE Datei, byte-gleich (Buffer). Blieben alte Abschnitte
//     stehen, zaehlten deren Verdicts weiter — Teil-Archivieren oeffnete die
//     Sperre.
//   * Erst Archiv schreiben (flag 'wx', nie ueberschreiben) und per sha1
//     gegenpruefen, unmittelbar vor dem Ersetzen neu lesen, DANN plan-current.md
//     durch die Zeigerzeile ersetzen. Jeder Fehler laesst den Plan unveraendert:
//     die Sperre wird dadurch nie offen und nie dauerhaft zu.
//   * Kein unlink/rename auf den Plan, nichts wird geloescht.
//   * Die Zeigerzeile besteht planQuality nie (kein Verdicts-Kopf, keine Zeile
//     mit - * |) — Test in plan-archive.test.mjs.
//   * Kein Doppel-Archiv: gleicht der Plan dem neuesten Archiv (z. B. weil
//     das Ersetzen beim letzten Mal scheiterte), wird nur ersetzt.
//   * Schreibt nie in .git/metastats-discipline/ (Freigabe-Zustand).
//   * Wirft nie. Fehler stehen im Ergebnis, die Aufrufer melden sie laut.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, basename } from 'node:path';

export const POINTER_PREFIX = '<!-- Vorheriger Plan archiviert:';
const ARCHIVE_DIRNAME = 'plan-archive';
const MAX_SUFFIX = 50;

const sha = (buf) => createHash('sha1').update(buf).digest('hex');
const strip = (s) => String(s ?? '').replace(/^﻿/, '').trim();

export function archiveDirOf(planFile) {
  return join(dirname(planFile), ARCHIVE_DIRNAME);
}

/** Leer oder nur die Zeigerzeile (BOM, CRLF, Leerraum egal). */
export function isPointerOnly(text) {
  const t = strip(text);
  return !t || (t.startsWith(POINTER_PREFIX) && !/[\r\n]/.test(t));
}

/** Archivpfad aus der Zeigerzeile am Dateianfang, sonst null. */
export function pointerTarget(text) {
  const first = strip(text).split(/\r?\n/, 1)[0] || '';
  if (!first.startsWith(POINTER_PREFIX)) return null;
  const m = /\.claude\/plan-archive\/([^\s()]+\.md)/.exec(first);
  return m ? m[1] : null;
}

/** Kurztitel aus der ersten `# `-Ueberschrift: nur [a-z0-9-], hoechstens 48 Zeichen. */
export function shortTitle(text) {
  const m = /^#\s+(.+)$/m.exec(String(text || ''));
  if (!m) return 'plan';
  const t = m[1]
    .replace(/^plan\s*:\s*/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return t || 'plan';
}

/** JJJJ-MM-TT-HHMM in Ortszeit — sortiert sich mit dem Bestand (JJJJ-MM-TT-titel.md). */
export function stamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

function newestArchive(dir) {
  let best = null;
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.md')) continue;
      const m = statSync(join(dir, f)).mtimeMs;
      if (!best || m > best.m) best = { f, m };
    }
  } catch { /* Ordner fehlt */ }
  return best?.f || null;
}

/**
 * Archiviert planFile. Ergebnis: { archived: true, file } (file relativ zum
 * Projekt, `.claude/plan-archive/<name>`) | { archived: false, skipped: why }
 * (nichts zu tun) | { archived: false, error: why } (Plan unveraendert).
 * `beforeReplace` ist nur ein Test-Haken fuer das Zeitfenster vor dem Ersetzen.
 */
export function archivePlan(planFile, { reason = 'unbekannt', now = new Date(), beforeReplace } = {}) {
  let buf;
  try {
    buf = readFileSync(planFile);
  } catch (err) {
    return err?.code === 'ENOENT'
      ? { archived: false, skipped: 'kein Plan' }
      : { archived: false, error: `Plan nicht lesbar (${err?.code || err?.message})` };
  }
  if (isPointerOnly(buf.toString('utf8'))) return { archived: false, skipped: 'Plan leer' };

  const dir = archiveDirOf(planFile);
  const digest = sha(buf);
  let name = null;
  try {
    mkdirSync(dir, { recursive: true });
    const last = newestArchive(dir);
    if (last && sha(readFileSync(join(dir, last))) === digest) name = last;
    const base = `${stamp(now)}-${shortTitle(buf.toString('utf8'))}`;
    for (let i = 1; i <= MAX_SUFFIX && !name; i++) {
      const cand = `${base}${i === 1 ? '' : `-${i}`}.md`;
      try {
        writeFileSync(join(dir, cand), buf, { flag: 'wx' });
        name = cand;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
      }
    }
    if (!name) return { archived: false, error: 'kein freier Archivname' };
    if (sha(readFileSync(join(dir, name))) !== digest) {
      return { archived: false, error: `Archiv ${name} weicht vom Plan ab — Plan bleibt` };
    }
  } catch (err) {
    return { archived: false, error: `Archiv nicht schreibbar (${err?.code || err?.message})` };
  }

  const rel = `.claude/${ARCHIVE_DIRNAME}/${name}`;
  try {
    if (typeof beforeReplace === 'function') beforeReplace();
    if (sha(readFileSync(planFile)) !== digest) {
      return { archived: false, error: `Plan hat sich waehrend des Archivierens geaendert — Plan bleibt, Kopie in ${rel}` };
    }
    const why = String(reason).replace(/--+/g, '-').replace(/[\r\n]+/g, ' ').slice(0, 80);
    writeFileSync(planFile, `${POINTER_PREFIX} ${rel} (${why}, ${now.toISOString()}). Fortsetzung desselben Themas: node scripts/hooks/plan-archive.mjs --restore -->\n`, 'utf8');
    return { archived: true, file: rel };
  } catch (err) {
    return { archived: false, error: `Plan nicht ersetzbar (${err?.code || err?.message}) — Kopie in ${rel}` };
  }
}

/**
 * Holt ein Archiv zurueck nach planFile — nur wenn planFile leer ist oder nur
 * die Zeigerzeile traegt (ein laufender Plan wird nie ueberschrieben). Ohne
 * `name` das Archiv aus der Zeigerzeile, sonst das neueste.
 */
export function restorePlan(planFile, { name } = {}) {
  let current = '';
  try { current = readFileSync(planFile, 'utf8'); } catch (err) {
    if (err?.code !== 'ENOENT') return { restored: false, error: `Plan nicht lesbar (${err?.code || err?.message})` };
  }
  if (!isPointerOnly(current)) return { restored: false, error: 'plan-current.md ist nicht leer — erst archivieren' };
  const dir = archiveDirOf(planFile);
  const pick = name ? basename(name) : (pointerTarget(current) || newestArchive(dir));
  if (!pick) return { restored: false, error: 'kein Archiv gefunden' };
  try {
    const buf = readFileSync(join(dir, pick));
    writeFileSync(planFile, buf);
    return { restored: true, file: `.claude/${ARCHIVE_DIRNAME}/${pick}` };
  } catch (err) {
    return { restored: false, error: `Zurueckholen gescheitert (${err?.code || err?.message})` };
  }
}

/**
 * Der Teil des Plans, der zum laufenden Thema gehoert: der Themen-Text seit dem
 * `Code:`-Auftrag (scopedText), sonst alles hinter der Zeigerzeile, sonst der
 * letzte `# `-Abschnitt ausserhalb von Code-Bloecken.
 */
export function currentPart(text, scopedText) {
  if (scopedText && strip(scopedText)) return strip(scopedText);
  const t = strip(text);
  if (!t) return '';
  if (t.startsWith(POINTER_PREFIX)) return strip(t.replace(/^[^\n]*\n?/, ''));
  const lines = t.split(/\r?\n/);
  let fence = false;
  let start = 0;
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) fence = !fence;
    else if (!fence && /^#\s/.test(l)) start = i;
  });
  return lines.slice(start).join('\n').trim();
}

/** Auf maxBytes (UTF-8) kuerzen, an einer Zeilengrenze, mit Hinweis. '' wenn nichts passt. */
export function excerpt(part, maxBytes, note = '\n[… gekuerzt — Volltext: .claude/plan-current.md]') {
  const p = String(part || '');
  if (Buffer.byteLength(p) <= maxBytes) return p;
  const room = maxBytes - Buffer.byteLength(note);
  if (room <= 0) return '';
  const lines = p.split('\n');
  const out = [];
  let used = 0;
  for (const l of lines) {
    const b = Buffer.byteLength(l) + 1;
    if (used + b > room) break;
    out.push(l);
    used += b;
  }
  return out.length ? out.join('\n') + note : '';
}

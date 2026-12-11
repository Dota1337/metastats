// Waechter "Dienst-Dateien Server = Projekt" (Vertragsart unit-drift).
//
// Units, Hilfsskripte und Systemdateien kommen nur per Hand auf die Box
// (infra/hetzner/apply-units.sh, fuer sshd/journald per scp laut Dateikopf).
// Am 10.12.2026 wichen 9 Dateien ab, und nichts hatte es gemeldet. Hier steht
// die reine Bewertung; das Lesen der Dateien macht checkUnitDrift in
// contracts/box-main.mjs.
//
// Zwei Vertraege, damit gelbe Hinweise nie die Stufe einer roten Aufgabe
// aendern (jede Aenderung von Stufe oder Grund schickt eine Mail):
//   check "dateien": Inhalt gleich? Rot erst, wenn dieselbe Abweichung schon
//                    im letzten Dienstlauf da war (eine Nacht Karenz).
//   check "zustand": Box-Zusaetze, Timer nicht aktiv, Drop-ins, fehlendes
//                    daemon-reload — gelb.
// Texte enthalten nur Dateinamen: die Aufgabe ist oeffentlich.

import { createHash } from 'node:crypto';

export const HELPER_DIR = '/usr/local/bin';
export const UNIT_DIR = '/etc/systemd/system';
/** Hilfsskripte im Repo, die nach HELPER_DIR gehoeren (gleich fuer Exec- und Cron-Skripte). */
export const HELPER_FILE = /^metastats-[A-Za-z0-9._-]+\.sh$/;
export const UNIT_FILE = /\.(service|timer)$/;
/** Box-eigene Units, die zum Projekt gehoeren muessten. */
export const BOX_UNIT = /^metastats-.*\.(service|timer)$/;

/** Gleiches Zeilenende und keine Leerzeilen am Ende — wie der Vergleich in apply-units.sh. */
export function normalize(text) {
  return String(text).replace(/\r/g, '').replace(/\n+$/, '');
}

/**
 * Nur die wirksamen Zeilen, in ihrer Reihenfolge: Fortsetzungszeilen
 * (Zeilenende mit \) zusammengezogen, Zeilen mit # oder ; am Anfang (nach
 * Leerraum) und Leerzeilen weg, Leerraum am Zeilenende weg. Ein # mitten in
 * der Zeile gehoert in systemd zum Wert und bleibt.
 */
export function effectiveLines(text) {
  const out = [];
  let cont = null;
  for (const raw of normalize(text).split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const t = line.trimStart();
    if (t.startsWith('#') || t.startsWith(';')) continue;
    if (cont !== null) {
      cont += ` ${t}`;
    } else if (!t) {
      continue;
    } else {
      cont = t;
    }
    if (cont.endsWith('\\')) { cont = cont.slice(0, -1).trimEnd(); continue; }
    out.push(cont);
    cont = null;
  }
  if (cont !== null) out.push(cont);
  return out;
}

/**
 * @param {{repoText: string, box: {kind: 'missing'} | {kind: 'masked'} | {kind: 'link', target: string} | {kind: 'file', text: string}}} p
 * @returns {'same'|'masked'|'missing'|'link'|'comments'|'differs'}
 */
export function compareFile({ repoText, box }) {
  if (box.kind === 'missing') return 'missing';
  if (box.kind === 'masked') return 'masked';
  if (box.kind === 'link') return 'link';
  if (normalize(repoText) === normalize(box.text)) return 'same';
  const a = effectiveLines(repoText);
  const b = effectiveLines(box.text);
  return a.length === b.length && a.every((l, i) => l === b[i]) ? 'comments' : 'differs';
}

const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

/** Schluessel einer Abweichung: gleiche Datei, gleicher Inhalt auf beiden Seiten. */
export function driftKey({ name, repoText, box }) {
  const boxSide = box.kind === 'file' ? normalize(box.text) : `${box.kind}:${box.target ?? ''}`;
  return `${name}:${sha(normalize(repoText))}:${sha(boxSide)}`;
}

/** `apply_sysfile <Repo-Datei> <Ziel> ...`-Aufrufe aus apply-units.sh (Funktionsdefinition zaehlt nicht). */
export function sysfilesFrom(applyUnitsText) {
  const out = [];
  for (const line of String(applyUnitsText).split(/\r?\n/)) {
    const m = /^\s*apply_sysfile\s+(\S+)\s+(\/\S+)\s/.exec(line);
    if (m) out.push({ repo: m[1], dst: m[2] });
  }
  return out;
}

const list = (names, max = 8) => {
  const s = [...names].sort();
  return s.length > max ? `${s.slice(0, max).join(', ')} … +${s.length - max}` : s.join(', ');
};

/**
 * Bewertung "dateien".
 * @param {Array<{name: string, result: string, key: string}>} items
 * @param {Set<string>} seen  Schluessel aus dem letzten Dienstlauf
 * @returns {{status: 'ok'|'broken', detail: string, keys: string[]}}
 */
export function evaluateFiles(items, seen) {
  const bad = items.filter((i) => ['missing', 'differs', 'link'].includes(i.result));
  const old = bad.filter((i) => seen.has(i.key));
  const fresh = bad.filter((i) => !seen.has(i.key));
  const comments = items.filter((i) => i.result === 'comments');
  const same = items.filter((i) => i.result === 'same' || i.result === 'masked').length;
  const masked = items.filter((i) => i.result === 'masked').length;
  const word = { missing: 'fehlt', differs: 'weicht ab', link: 'ist ein Verweis' };

  const parts = [];
  for (const kind of ['differs', 'missing', 'link']) {
    const n = old.filter((i) => i.result === kind).map((i) => i.name);
    if (n.length) parts.push(`${word[kind]}: ${list(n)}`);
  }
  const notes = [];
  if (fresh.length) notes.push(`neu abweichend, rot ab dem naechsten Lauf: ${list(fresh.map((i) => i.name))}`);
  if (comments.length) notes.push(`nur Kommentare anders: ${list(comments.map((i) => i.name))}`);
  const tail = notes.length ? ` (${notes.join('; ')})` : '';

  if (old.length) return { status: 'broken', detail: `${parts.join('; ')}${tail} — apply-units.sh`, keys: bad.map((i) => i.key) };
  return {
    status: 'ok',
    detail: `${same} von ${items.length} Dateien gleich${masked ? ` (${masked} maskiert)` : ''}${tail}`,
    keys: bad.map((i) => i.key),
  };
}

/**
 * Bewertung "zustand".
 * @param {{boxOnly: string[], timersOff: string[], dropIns: string[], needReload: string[]}} s
 */
export function evaluateState(s) {
  const parts = [];
  if (s.boxOnly.length) parts.push(`nur auf der Box: ${list(s.boxOnly)}`);
  if (s.timersOff.length) parts.push(`Timer nicht aktiv: ${list(s.timersOff)}`);
  if (s.dropIns.length) parts.push(`Zusatzdateien (Drop-in): ${list(s.dropIns)}`);
  if (s.needReload.length) parts.push(`ohne daemon-reload: ${list(s.needReload)}`);
  return parts.length
    ? { status: 'warn', detail: parts.join('; ') }
    : { status: 'ok', detail: 'keine Box-Zusaetze, alle Timer aktiv, keine Drop-ins' };
}

/** Bloecke aus `systemctl show a b -p ...` → Map Id → Eigenschaften. */
export function parseShow(text) {
  const out = new Map();
  let cur = {};
  const flush = () => { if (cur.Id) out.set(cur.Id, cur); cur = {}; };
  for (const line of String(text).split('\n')) {
    if (!line.trim()) { flush(); continue; }
    const eq = line.indexOf('=');
    if (eq > 0) cur[line.slice(0, eq)] = line.slice(eq + 1);
  }
  flush();
  return out;
}

/**
 * Timer, die laufen sollten, aber nicht aktiv sind. Ausgenommen: maskiert,
 * statisch, die erlaubte Liste und Timer, die auf der Box ganz fehlen
 * (LoadState not-found — das meldet schon der Vertrag "dateien" rot).
 */
export function timersOff(show, timers, disabledOk = []) {
  const okStates = new Set(['enabled', 'enabled-runtime', 'masked', 'masked-runtime', 'static', 'alias', 'linked']);
  return timers.filter((t) => {
    const p = show.get(t);
    if (disabledOk.includes(t) || p?.LoadState === 'not-found') return false;
    return !okStates.has(p?.UnitFileState ?? '');
  });
}

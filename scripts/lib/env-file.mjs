// Einlesen der Einstellungsdateien (.env.local im Repo, /etc/metastats-crawler/env
// auf der Box) an EINER Stelle. Bis 10.12.2026 trug jedes Skript eine eigene
// Kopie (42 Kopien, 14 Varianten). Jede Leseweise unten bildet eine fruehere
// Variante Zeichen fuer Zeichen nach — auch ihre Eigenheiten; der Differenztest
// env-file.test.mjs laesst die eingefrorenen Originale (env-file.originals.mjs)
// gegen diese Datei laufen. Verhalten aendern = bewusste Entscheidung, nicht
// Nebenwirkung eines Umbaus.
//
// Liest beim Import nichts und beruehrt process.env nur in fillProcessEnv.
// Fehlertexte nennen hoechstens den Pfad, nie einen Wert.

import { existsSync, readFileSync } from 'node:fs';

export const BOX_ENV_FILE = '/etc/metastats-crawler/env';

// Leseweisen: Zeile → [Schluessel, Wert] oder null.
const LINE_READERS = {
  // KEY=Wert; '#' nur ganz am Zeilenanfang ist Kommentar; Schluessel und Wert
  // getrimmt; Anfuehrungszeichen bleiben stehen.
  plain(line) {
    if (!line.includes('=') || line.startsWith('#')) return null;
    const i = line.indexOf('=');
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  },
  // wie plain, dazu je ein " am Anfang und am Ende des Werts entfernt.
  'plain-unquote'(line) {
    const e = LINE_READERS.plain(line);
    return e && [e[0], e[1].replace(/^"|"$/g, '')];
  },
  // nur GROSS_SCHLUESSEL=Wert ab Spalte 0, Wert roh.
  strict(line) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    return m ? [m[1], m[2]] : null;
  },
  // wie strict, Wert getrimmt und je ein " am Rand entfernt.
  'strict-unquote'(line) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    return m ? [m[1], m[2].trim().replace(/^"|"$/g, '')] : null;
  },
  // wie strict, Wert ungetrimmt, je ein " am Rand entfernt.
  'strict-dq'(line) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    return m ? [m[1], m[2].replace(/^"|"$/g, '')] : null;
  },
  // wie strict, Wert ungetrimmt, je ein ' oder " am Rand entfernt.
  'strict-quote'(line) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    return m ? [m[1], m[2].replace(/^["']|["']$/g, '')] : null;
  },
  // getrimmte Zeile, Schluessel auch klein geschrieben, je ein ' oder " am
  // Rand des Werts entfernt.
  dotenv(line) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/i.exec(line.trim());
    return m ? [m[1], m[2].replace(/^['"]|['"]$/g, '')] : null;
  },
  // wie dotenv, Wert getrimmt; Anfuehrungszeichen nur als Paar ("…" oder '…').
  'dotenv-pair'(line) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/i.exec(line.trim());
    if (!m) return null;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    return [m[1], v];
  },
};

// Zeilentrennung je Leseweise. 'lf' trennt nur an \n: bei Windows-Zeilenenden
// bleibt \r am Zeilenende, und die strict-Regel trifft dann KEINE Zeile (so
// lasen backfill-companion-placements und check-companion-data).
const SPLITTERS = { crlf: /\r?\n/, lf: '\n' };

/** Text → Liste [Schluessel, Wert] in Dateireihenfolge. */
export function parseEnvText(text, { dialect = 'plain', split = 'crlf' } = {}) {
  const read = LINE_READERS[dialect];
  if (!read) throw new Error(`env-file: unbekannte Leseweise ${dialect}`);
  const sep = SPLITTERS[split];
  if (!sep) throw new Error(`env-file: unbekannte Zeilentrennung ${split}`);
  const out = [];
  for (const line of text.split(sep)) {
    const e = read(line);
    if (e) out.push(e);
  }
  return out;
}

/**
 * Eine Datei als Objekt; bei doppelten Schluesseln gewinnt die letzte Zeile.
 * Fehlt die Datei: {} — oder, mit missing: 'throw', der Lesefehler selbst.
 */
export function readEnvObject(path, { dialect = 'plain', split = 'crlf', missing = 'empty' } = {}) {
  if (missing !== 'throw' && !existsSync(path)) return {};
  const out = {};
  for (const [k, v] of parseEnvText(readFileSync(path, 'utf8'), { dialect, split })) out[k] = v;
  return out;
}

/**
 * Traegt die ERSTE vorhandene Datei aus paths in env ein (Standard process.env).
 * Gesetzt wird nur, was fehlt oder leer ist; bei doppelten Schluesseln gewinnt
 * damit die erste nicht-leere Zeile. Gibt env zurueck.
 */
export function fillProcessEnv(paths, { dialect = 'plain', split = 'crlf', env = process.env } = {}) {
  for (const path of paths) {
    if (!existsSync(path)) continue;
    for (const [k, v] of parseEnvText(readFileSync(path, 'utf8'), { dialect, split })) {
      if (!env[k]) env[k] = v;
    }
    break;
  }
  return env;
}

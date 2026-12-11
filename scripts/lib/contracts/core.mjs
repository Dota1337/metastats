// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Grundlagen: Projektpfad, Einstellungen, Box-Erkennung, Vertragsliste, Tages- und Set-Helfer.
// Importiert nie contracts.mjs (kein Ring).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const BOX_ENV = '/etc/metastats-crawler/env';

/** Lädt env aus /etc/metastats-crawler/env (Box) oder .env.local (lokal). */
export function loadEnv() {
  for (const path of [BOX_ENV, resolve(REPO_ROOT, '.env.local')]) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line.includes('=') || line.trimStart().startsWith('#')) continue;
      const i = line.indexOf('=');
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
    break;
  }
}

/** Auf der Box zeigt DATABASE_URL aufs lokale PG — nur dort ist 'hetzner' prüfbar. */
export function isOnBox() {
  return existsSync(BOX_ENV);
}

export function loadContracts() {
  const raw = readFileSync(resolve(REPO_ROOT, 'infra', 'contracts.json'), 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.contracts) || parsed.contracts.length === 0) {
    throw new Error('infra/contracts.json enthält keine Verträge');
  }
  return parsed.contracts;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const daysBetween = (a, b) =>
  Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);

/** Tag relativ zu heute, UTC, als YYYY-MM-DD. `utcDay(-1)` = gestern. */
export function utcDay(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Laufendes Set aus der Single Source of Truth. Bewusst ohne den
 * tft-assets.json-Notnagel aus scripts/lib/current-set.mjs: ein Vertrag, der
 * sich auf eine Ersatzquelle stuetzt, meldet im Zweifel gruen fuer das falsche
 * Set. Hier ist "weiss ich nicht" das ehrlichere Ergebnis.
 * Gibt null zurueck, wenn die Datei fehlt oder keine Nummer enthaelt.
 */
export function readCurrentSet() {
  const setPath = resolve(REPO_ROOT, 'public', 'tft-set.json');
  if (!existsSync(setPath)) return null;
  let json;
  try {
    json = JSON.parse(readFileSync(setPath, 'utf8'));
  } catch {
    return null;
  }
  const set = Number(json.setNumber ?? json.currentSet?.number ?? json.set ?? json.current);
  return Number.isFinite(set) ? set : null;
}

/** public/tft-set.json als Ganzes (Terminplan patchStarts/patchCuts), sonst null. */
export function readSetMeta() {
  try {
    return JSON.parse(readFileSync(resolve(REPO_ROOT, 'public', 'tft-set.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Kalendertag + n, beides YYYY-MM-DD (UTC). */
export function shiftDay(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

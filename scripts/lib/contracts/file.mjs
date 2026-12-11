// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart file.
// Importiert nie contracts.mjs (kein Ring).

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isOnBox, readCurrentSet, REPO_ROOT } from './core.mjs';

/**
 * Datei-Vertrag: statische Produktionsdaten im Repo, die eine Seite live
 * ausliefert. Nicht jeder Datenbestand liegt in einer DB — public/pro-teams.json
 * stand vom 21.05. bis 03.08.2026 still, während /teams und /ligen sie weiter
 * anzeigten. Geprüft wird das Feld aus `dateField` (Default `updatedAt`).
 */
export function checkFile(c, r) {
  // `{set}` im Pfad wird aus public/tft-set.json aufgeloest. Ohne das stuende
  // die Set-Nummer im Vertragsregister — also genau dort, wo sie beim
  // Set-Wechsel niemand nachzieht, waehrend der Vertrag weiter gruen meldet,
  // weil er die alte (eingefrorene) Datei prueft.
  let relPath = c.path;
  if (relPath.includes('{set}')) {
    const set = readCurrentSet();
    if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
    relPath = relPath.replace('{set}', String(set));
  }
  // Absoluter Pfad = eine Datei ausserhalb des Repos, die nur auf der Box
  // existiert (Marker der Crawler-Treiber). Von der Workstation aus ist sie
  // nicht pruefbar — dort `skipped` statt `broken` melden.
  const isAbsolute = relPath.startsWith('/');
  if (isAbsolute && !isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const path = isAbsolute ? relPath : resolve(REPO_ROOT, relPath);
  if (!existsSync(path)) return r('broken', `${relPath} existiert nicht`);

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return r('broken', `${relPath} ist kein gültiges JSON: ${err.message}`);
  }

  const stamp = parsed[c.dateField || 'updatedAt'];
  if (!stamp) return r('broken', `${relPath} hat kein Feld ${c.dateField || 'updatedAt'}`);

  const ageDays = Math.floor((Date.now() - Date.parse(stamp)) / 86_400_000);
  if (Number.isNaN(ageDays)) return r('broken', `${relPath}: ${stamp} ist kein Datum`);

  if (c.minEntries) {
    const n = Array.isArray(parsed[c.entriesField]) ? parsed[c.entriesField].length : null;
    if (n == null) return r('broken', `${relPath}: Feld ${c.entriesField} ist keine Liste`);
    if (n < c.minEntries) return r('broken', `${relPath}: nur ${n} Einträge (min ${c.minEntries})`);
  }

  // Verschachtelte Liste (z.B. teams[].results): fängt Deckelungen, die die
  // Top-Level-Zahl nicht sieht. Ein `slice(0, N)` im Crawler lässt die
  // Teamzahl unverändert und schneidet trotzdem Jahre an Historie ab.
  if (c.subListField) {
    const rows = Array.isArray(parsed[c.entriesField]) ? parsed[c.entriesField] : null;
    if (!rows) return r('broken', `${relPath}: Feld ${c.entriesField} ist keine Liste`);
    const counts = rows
      .map(row => (Array.isArray(row?.[c.subListField]) ? row[c.subListField].length : 0))
      .filter(n => n > 0);
    if (counts.length === 0) return r('broken', `${relPath}: kein Eintrag hat ${c.subListField}`);

    if (c.minAvgSubEntries) {
      const avg = counts.reduce((s, n) => s + n, 0) / counts.length;
      if (avg < c.minAvgSubEntries) {
        return r('broken', `${relPath}: nur ${avg.toFixed(1)} ${c.subListField}/Eintrag (min ${c.minAvgSubEntries})`);
      }
    }

    // Modus-Spitze: ein Deckel erzeugt zwangsläufig eine unnatürliche Häufung
    // auf genau einem Wert (gemessen: 50 -> 43 Teams = 8,7 % im Fehlerfall,
    // 26 -> 8 Teams = 2,1 % im gesunden Zustand). Teamzahl-normiert und damit
    // unabhängig davon, wie viele Teams Leaguepedia gerade führt — im
    // Gegensatz zu einer absoluten Summenschwelle.
    if (c.maxModeShare) {
      const floor = c.modeMinCount || 25;
      const hist = new Map();
      for (const n of counts) {
        if (n >= floor) hist.set(n, (hist.get(n) || 0) + 1);
      }
      let peakVal = null, peakN = 0;
      for (const [val, n] of hist) if (n > peakN) { peakN = n; peakVal = val; }
      const share = peakN / counts.length;
      if (peakVal != null && share > c.maxModeShare) {
        return r('broken',
          `${relPath}: ${peakN} von ${counts.length} Einträgen haben exakt ${peakVal} ${c.subListField} `
          + `(${(share * 100).toFixed(1)} %, max ${(c.maxModeShare * 100).toFixed(0)} %) — sieht nach einem Deckel aus`);
      }
    }
  }

  // Felder, die leer sein MÜSSEN. Der Crawler schreibt dort hinein, was er
  // still verschluckt hat (z.B. unbekannte Währungen, die als 0 zählen).
  for (const path of c.mustBeEmpty || []) {
    const val = path.split('.').reduce((o, k) => (o == null ? o : o[k]), parsed);
    const n = Array.isArray(val) ? val.length : (val ? 1 : 0);
    if (n > 0) return r('broken', `${relPath}: ${path} ist nicht leer (${JSON.stringify(val)})`);
  }

  return ageDays <= c.maxAgeDays
    ? r('ok', `${relPath} ist ${ageDays}d alt (max ${c.maxAgeDays}d)`)
    : r('broken', `${relPath} ist ${ageDays}d alt, erlaubt sind ${c.maxAgeDays}d — Aktualisierung ausgefallen`);
}

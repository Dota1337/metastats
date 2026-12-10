#!/usr/bin/env node
/**
 * Gatter im Wochenlauf pro-teams-weekly.yml: vergleicht public/pro-teams.json
 * nach der Anreicherung (Logos, Kaderbilder) mit dem Stand direkt nach dem
 * Crawl. Die Anreicherung darf nur ergaenzen — weniger Teams, weniger Logos
 * oder Bilder, Dateinamen statt Adressen, ein anderer Zeitstempel oder eine
 * mehrzeilige Datei heissen: Schritt kaputt, der Lauf spielt den Stand nach
 * dem Crawl zurueck und meldet sich rot.
 *
 * Aufruf: node scripts/pro-teams-enrich-gate.mjs <nach-crawl.json> <jetzt.json>
 * Exit 0 = in Ordnung, 1 = verletzt (Gruende auf stderr), 2 = Aufruf falsch.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { proTeamsCounts } from './lib/pro-team-images.mjs';

/** Liefert die Verstoesse als Liste (leer = in Ordnung). */
export function enrichGate(beforeRaw, afterRaw) {
  const problems = [];
  let before, after;
  try { before = JSON.parse(beforeRaw); } catch { return ['Stand nach dem Crawl ist kein gueltiges JSON']; }
  try { after = JSON.parse(afterRaw); } catch { return ['Datei nach der Anreicherung ist kein gueltiges JSON']; }
  const b = proTeamsCounts(before);
  const a = proTeamsCounts(after);
  if (a.teams !== b.teams) problems.push(`Teams ${b.teams} → ${a.teams}`);
  if (after.totalTeams !== before.totalTeams) problems.push(`totalTeams ${before.totalTeams} → ${after.totalTeams}`);
  const ids = t => (t.teams || []).map(x => x.id).join('\n');
  if (a.teams === b.teams && ids(after) !== ids(before)) problems.push('Team-Liste oder Reihenfolge geaendert');
  if (a.members !== b.members) problems.push(`Kader-Eintraege ${b.members} → ${a.members}`);
  if (a.logos < b.logos) problems.push(`Logos ${b.logos} → ${a.logos}`);
  if (a.images < b.images) problems.push(`Kaderbilder ${b.images} → ${a.images}`);
  if (a.images - a.placeholders < b.images - b.placeholders) {
    problems.push(`echte Fotos ${b.images - b.placeholders} → ${a.images - a.placeholders}`);
  }
  if (a.placeholders > b.placeholders) problems.push(`Ersatzkoepfe ${b.placeholders} → ${a.placeholders}`);
  if (a.bareImages > 0) problems.push(`${a.bareImages} Kaderbilder nur als Dateiname`);
  // Der Zeitstempel gehoert dem Crawl (Vertrag pro-teams liest ihn als Alter der Daten).
  if (after.updatedAt !== before.updatedAt) problems.push(`updatedAt ${before.updatedAt} → ${after.updatedAt}`);
  if (afterRaw.trim().includes('\n')) problems.push('Datei mehrzeilig (Commit-Diff explodiert)');
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [beforePath, afterPath] = process.argv.slice(2);
  if (!beforePath || !afterPath) {
    console.error('Aufruf: node scripts/pro-teams-enrich-gate.mjs <nach-crawl.json> <jetzt.json>');
    process.exit(2);
  }
  const beforeRaw = readFileSync(beforePath, 'utf8');
  const afterRaw = readFileSync(afterPath, 'utf8');
  const problems = enrichGate(beforeRaw, afterRaw);
  const fmt = c => `Teams ${c.teams}, Logos ${c.logos}, Kaderbilder ${c.images}/${c.members} (Ersatzkoepfe ${c.placeholders}), nur Dateiname ${c.bareImages}`;
  try {
    console.log(`Nach dem Crawl: ${fmt(proTeamsCounts(JSON.parse(beforeRaw)))}`);
    console.log(`Jetzt:          ${fmt(proTeamsCounts(JSON.parse(afterRaw)))}`);
  } catch { /* Gruende stehen unten */ }
  if (problems.length) {
    for (const p of problems) console.error(`  VERLETZT: ${p}`);
    process.exit(1);
  }
  console.log('Gatter in Ordnung.');
}

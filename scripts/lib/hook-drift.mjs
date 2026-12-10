// Vergleicht die Git-Hooks im Repo (infra/git-hooks) mit den installierten
// (Ordner, aus dem Git sie startet). Genutzt von `setup-git-hooks.mjs --check`,
// das der pre-push als Gate 0 aufruft.
//
// Warum mehr als ein Byte-Vergleich des pre-push mit sich selbst (so bis
// 10.12.2026): seit es einen zweiten Hook (pre-commit) gibt, kann eine
// Maschine einen aktuellen pre-push und einen fehlenden oder alten pre-commit
// haben. Dann fehlt der Nachzug der Karten still.

/** Welche Dateien in infra/git-hooks Hooks sind (gleiche Regel fuer Installieren und Pruefen). */
export const isHookFile = (f) => !f.startsWith('.') && !f.endsWith('.md');

/**
 * @param {Map<string, Buffer|string>} src  Hook-Name → Inhalt im Repo
 * @param {Map<string, Buffer|string>} dst  Datei-Name → Inhalt im installierten Ordner
 * @returns {{ missing: string[], differ: string[], orphans: string[] }}
 *   missing/differ: muss neu installiert werden. orphans: installierte Hooks
 *   ohne Quelle (Beispiel-Dateien *.sample zaehlen nicht) — nur ein Hinweis,
 *   weil fremde Werkzeuge dort eigene Hooks ablegen duerfen.
 */
export function hookDrift(src, dst) {
  const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
  const missing = [];
  const differ = [];
  for (const [name, body] of [...src].sort(([a], [b]) => a.localeCompare(b))) {
    if (!dst.has(name)) missing.push(name);
    else if (!same(body, dst.get(name))) differ.push(name);
  }
  const orphans = [...dst.keys()]
    .filter((n) => !src.has(n) && !n.endsWith('.sample') && isHookFile(n))
    .sort();
  return { missing, differ, orphans };
}

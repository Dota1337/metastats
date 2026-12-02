// Gleicher Anzeigename zweimal in einer Liste (Set 19: Akali K/DA und Akali
// True Damage): die eigene Synergie kommt in Klammern dazu — die, die keiner
// der Zwillinge hat. Gibt es keine solche (gleiche Synergien), bleibt der Name.
// Gemeinsam fuer /tft/units und /tft/unlocks (unlockLabels).
export function twinLabels<T>(
  rows: readonly T[],
  { idOf, nameOf, traitsOf, traitLabel }: {
    idOf: (row: T) => string;
    nameOf: (row: T) => string;
    /** Englische Synergie-Namen wie in champion.traits. */
    traitsOf: (row: T) => readonly string[];
    traitLabel: (englishTraitName: string) => string;
  },
): Map<string, string> {
  const byName = new Map<string, T[]>();
  for (const r of rows) {
    const name = nameOf(r);
    const list = byName.get(name);
    if (list) list.push(r);
    else byName.set(name, [r]);
  }
  const out = new Map<string, string>();
  for (const [name, group] of byName) {
    for (const r of group) {
      const twins = group.filter(o => idOf(o) !== idOf(r));
      const own = twins.length ? traitsOf(r).find(tr => twins.every(o => !traitsOf(o).includes(tr))) : undefined;
      out.set(idOf(r), own ? `${name} (${traitLabel(own)})` : name);
    }
  }
  return out;
}

// Comp-Katalog: welche Comps es gibt und welches Brett zu welcher Comp gehoert
// (User 19./20.10.2026: „den Gesamtdurchschnitt aller Spieler der Comp … wie
// MetaTFT"). Vorher galt der staerkste Trait am Spielende als Comp — wer den
// hohen Trait schaffte, hatte meist gewonnen, wer frueh rausflog, landete in
// einer anderen Comp. Daher Werte wie Ø 2,xx.
//
// Jetzt: Eine Comp ist eine klassische Familie (<trait>__<carry>) mit ihren
// Core-Units (Units in >=75 % ihrer Spiele). Ein Brett gehoert zu der Comp, von
// deren Core es die meisten Units traegt. Regeln an 5.456 vollen Lobbys
// geeicht (V1, .claude/plan-current.md): Core unter 4 Units → keine eigene
// Comp (sonst schluckt „Executioner · Ezreal" mit Core {Ezreal} jedes Brett
// mit Ezreal); Core komplett in einem groesseren Core → Mitglied der groesseren
// Comp; Treffer >= min(Coregroesse, 3) und Anteil >= 0,5; Carry spielt keine
// Rolle (aenderte in V1 nichts).
//
// Reines Modul ohne IO: der Sammler auf der Box (Zuordnung je Brett) und die
// Seite (Alias der klassischen Familien fuer Tage vor der Umstellung) rechnen
// mit denselben Funktionen.

export const CATALOG_RULES = Object.freeze({
  version: 1,
  minGames: 200,         // Familie braucht so viele Spiele im Eingabefenster
  coreMinPresence: 0.75, // Core = Unit in mindestens diesem Anteil der Spiele
  minCore: 4,            // kleinere Cores ergeben keine eigene Comp
  minHits: 3,            // Brett braucht min(Coregroesse, minHits) Core-Units ...
  minShare: 0.5,         // ... und mindestens diesen Anteil des Cores
  rerollStar3: 0.55,     // Core-Unit gilt als Reroll-Unit ab diesem 3★-Anteil (wie das 3★-Abzeichen)
  rerollMinGames: 5,
});

const PLAYABLE_UNIT_ID_RE = /^(?:TFT\d+|Set\d+|DA)_(?:\d+_)?[A-Z]/;

/**
 * @typedef {{ g: number, s3: number }} UnitCount
 * @typedef {{ fam: string, games: number, units: Record<string, UnitCount>, top4ByLevel?: Record<string, number> }} ClassicFamily
 * members: Familien, deren Core im Core dieser Comp steckt (Katalog-Regel).
 * adopted: uebrige klassische Familien des Eingabefensters, deren typisches
 *   Brett (Units in >=50 % ihrer Spiele) per assignBoard hier landet — nur fuer
 *   das Umlegen klassischer Tage, nie fuer neue Bretter.
 * label: Familie, nach der Adresse, canonical, Titel, Sitemap und Vorschaubild
 *   der Comp heissen (pickLabels); fehlt in Katalogen vor dem 04.12.2026.
 * @typedef {{ key: string, core: string[], reroll: string[], carries: string[], targetLevel: number | null, members: string[], adopted: string[], games: number, label?: string | null }} CatalogComp
 * @typedef {{ version: number, comps: CatalogComp[] }} Catalog
 */

/** `<trait>__<carry>` → [trait, carry]. Erstes `__` wie familyParts in
 *  tft-comp-matchups.ts — beide Seiten muessen gleich zerlegen. */
export function splitFamilyKey(fam) {
  const s = String(fam || '');
  const i = s.indexOf('__');
  return i > 0 ? [s.slice(0, i), s.slice(i + 2)] : [s, ''];
}

/** Familien-Schluessel `<trait>__<carry>` aus einem Cluster-Schluessel
 *  (`<trait>@<stufe>_<carry>[*N][~aug][#second]`), dieselbe Regel wie
 *  compTraitFamilyKey in tft-cluster.ts. Ohne '@' unveraendert zurueck. */
export function familyOfCluster(clusterKey) {
  const m = /^(.+)@(\d+)_([^#*~]+)(?:\*(\d))?(?:~([A-Za-z]+))?(?:#(.+))?$/.exec(String(clusterKey || ''));
  return m ? `${m[1]}__${m[3]}` : String(clusterKey || '');
}

function defaultIsUnit(id) {
  return PLAYABLE_UNIT_ID_RE.test(String(id || ''));
}

/**
 * Mindestspiele je Familie fuer einen Katalog aus wenig Daten (Anlauftage eines
 * neuen Patches). Geeicht ist 200 bei ~1 Mio. Brettern (3 Tage, alle Regionen
 * und Raenge); ein Katalog nur aus Tag 1 haette mit fester 200 nur 44 statt
 * ~80 Comps (data-skeptic 20.10.2026). Skaliert, 60 bis 200.
 * @param {number} totalGames Bretter der Eingabe
 */
export function scaledMinGames(totalGames) {
  const n = Math.round(CATALOG_RULES.minGames * (Number(totalGames) || 0) / 1_000_000);
  return Math.max(60, Math.min(CATALOG_RULES.minGames, n));
}

// Haeufigste Stufe der Top-4-Bretter; liegen die zwei haeufigsten weniger als
// 10 Prozentpunkte auseinander, die niedrigere (data-skeptic 20.10.2026: bei
// 2 von 31 Comps knapp, je Tag kippte sonst die Zielstufe). Auch Fassung 2
// (tft-comp-cluster.mjs catalogFromModel) bestimmt die Zielstufe so.
export function targetLevelOf(top4ByLevel) {
  const lv = Object.entries(top4ByLevel || {})
    .map(([l, n]) => ({ level: Number(l), n: Number(n) || 0 }))
    .filter(x => x.level > 0 && x.n > 0)
    .sort((a, b) => b.n - a.n || a.level - b.level);
  if (lv.length === 0) return null;
  const total = lv.reduce((s, x) => s + x.n, 0);
  if (lv.length > 1 && (lv[0].n - lv[1].n) / total < 0.10) return Math.min(lv[0].level, lv[1].level);
  return lv[0].level;
}

/**
 * Kandidaten aus den klassischen Familien: Core, Reroll-Units, Zielstufe.
 * @param {ClassicFamily[]} families
 * @param {{ isUnit?: (id: string) => boolean, minGames?: number }} opts
 */
function candidates(families, opts) {
  const isUnit = opts.isUnit ?? defaultIsUnit;
  const R = CATALOG_RULES;
  const minGames = opts.minGames ?? R.minGames;
  const out = [];
  for (const f of families) {
    if (!f?.fam || !(f.games >= minGames)) continue;
    const pres = Object.entries(f.units || {})
      .filter(([id]) => isUnit(id))
      .map(([id, x]) => ({ id, p: (x.g || 0) / f.games, g: x.g || 0, s3: x.s3 || 0 }))
      .sort((a, b) => b.p - a.p || a.id.localeCompare(b.id));
    const core = pres.filter(x => x.p >= R.coreMinPresence);
    if (core.length < R.minCore) continue;
    out.push({
      fam: f.fam,
      games: f.games,
      core: core.map(x => x.id),
      coreSet: new Set(core.map(x => x.id)),
      reroll: core.filter(x => x.g >= R.rerollMinGames && x.s3 / x.g >= R.rerollStar3).map(x => x.id),
      carry: splitFamilyKey(f.fam)[1],
      targetLevel: targetLevelOf(f.top4ByLevel),
    });
  }
  return out;
}

const isSubset = (a, b) => a.every(x => b.has(x));

/**
 * Baut den Katalog. Mit `prev` (Katalog des Vortags im selben Patch) und
 * `freeze: true` bleiben die vorhandenen Comps unveraendert (Core, Reroll,
 * Zielstufe, Name); neue Familien werden Mitglied einer vorhandenen Comp, wenn
 * ihr Core darin steckt, sonst eigene neue Comp. So kippen Comps nicht mitten
 * im Patch, und neue Spielweisen kommen trotzdem dazu.
 * @param {ClassicFamily[]} families
 * `names` (Katalog des Vorpatches oder Vortags, ohne Einfrieren): Namen per
 * Kern-Ueberschneidung uebernehmen (carryNames).
 * `minGames`: Mindestspiele je Familie (Standard 200, Anlauftage: scaledMinGames).
 * @param {{ isUnit?: (id: string) => boolean, prev?: Catalog | null, freeze?: boolean, names?: Catalog | null, minGames?: number }} [opts]
 * @returns {Catalog}
 */
export function buildCatalog(families, opts = {}) {
  const cand = candidates(families, opts);
  /** @type {CatalogComp[]} */
  let comps;
  if (opts.freeze && opts.prev?.comps?.length) {
    comps = opts.prev.comps.map(c => ({ ...c, core: [...c.core], reroll: [...c.reroll], carries: [...c.carries], members: [...c.members], adopted: [] }));
    // Zielstufe darf nachgefuellt werden: klassische Tageszeilen haben kein
    // Top-4 je Stufe, ein Katalog aus ihnen startet mit null. Aus der
    // meistgespielten Mitglieds-Familie mit Zielstufe — der Name der Comp ist
    // nach carryNames nicht immer selbst ein Kandidat (data-skeptic 20.10.2026).
    const candByFam = new Map(cand.map(a => [a.fam, a]));
    for (const c of comps) {
      if (c.targetLevel != null) continue;
      const src = [c.key, ...c.members].map(f => candByFam.get(f)).filter(a => a?.targetLevel != null)
        .sort((x, y) => y.games - x.games || x.fam.localeCompare(y.fam))[0];
      c.targetLevel = src?.targetLevel ?? null;
    }
    const known = new Set(comps.flatMap(c => c.members));
    const added = [];
    const frozen = new Set(comps);
    for (const a of [...cand].sort((x, y) => y.core.length - x.core.length || y.games - x.games || x.fam.localeCompare(y.fam))) {
      if (known.has(a.fam)) continue;
      // Auch Obermengen eines eingefrorenen Cores werden Mitglied: eine neue
      // Comp darf eine eingefrorene nie verdraengen (sie bekaeme sonst deren
      // beste Bretter, data-skeptic 20.10.2026: 8 solche Kerne in 10 Tagen).
      // Helden-Comps (Core = nur der Held) nehmen keine Familien auf.
      const host = [...comps, ...added]
        .filter(c => !isHeroComp(c) && (isSubset(a.core, new Set(c.core)) || (frozen.has(c) && isSubset(c.core, a.coreSet))))
        .sort((x, y) => y.core.length - x.core.length || y.games - x.games || x.key.localeCompare(y.key))[0];
      if (host) {
        host.members.push(a.fam);
        if (host.core.includes(a.carry) && !host.carries.includes(a.carry)) host.carries.push(a.carry);
      } else {
        added.push({ key: a.fam, core: a.core, reroll: a.reroll, carries: [a.carry], targetLevel: a.targetLevel, members: [a.fam], adopted: [], games: a.games });
      }
      known.add(a.fam);
    }
    comps.push(...added);
  } else {
    // Core komplett in einem groesseren (bei Gleichstand: mehr Spiele) → Mitglied.
    const order = [...cand].sort((x, y) => y.core.length - x.core.length || y.games - x.games || x.fam.localeCompare(y.fam));
    const host = new Map();
    for (const a of cand) {
      for (const b of order) {
        if (b === a || host.has(b.fam)) continue;
        if (!isSubset(a.core, b.coreSet)) continue;
        if (a.core.length === b.core.length && (a.games > b.games || (a.games === b.games && a.fam < b.fam))) continue;
        host.set(a.fam, b.fam);
        break;
      }
    }
    const root = fam => { let x = fam; for (let i = 0; i < 32 && host.has(x); i++) x = host.get(x); return x; };
    const byKey = new Map();
    for (const a of order) {
      if (root(a.fam) !== a.fam) continue;
      byKey.set(a.fam, { key: a.fam, core: a.core, reroll: a.reroll, carries: [a.carry], targetLevel: a.targetLevel, members: [a.fam], adopted: [], games: a.games });
    }
    for (const a of order) {
      const r = root(a.fam);
      if (r === a.fam) continue;
      const c = byKey.get(r);
      c.members.push(a.fam);
      c.games += a.games;
      if (c.core.includes(a.carry) && !c.carries.includes(a.carry)) c.carries.push(a.carry);
    }
    comps = [...byKey.values()];
  }
  comps.sort((x, y) => y.games - x.games || x.key.localeCompare(y.key));
  const catalog = { version: CATALOG_RULES.version, comps };
  adoptFamilies(families, catalog, opts);
  const famGames = new Map(families.map(f => [f?.fam, f?.games || 0]));
  if (opts.names?.comps?.length) carryNames(comps, opts.names, famGames);
  const before = (opts.freeze && opts.prev?.comps?.length ? opts.prev : opts.names)?.comps || [];
  pickLabels(comps, famGames, new Map(before.filter(c => c?.label).map(c => [c.key, c.label])));
  return catalog;
}

// Ein frueheres label bleibt, solange es mindestens diesen Anteil der Spiele
// der meistgespielten eigenen Familie hat.
export const LABEL_KEEP_SHARE = 0.5;

/**
 * Adress-Name je Comp (User 03.12.2026, Plan Punkt 2): die meistgespielte
 * eigene Familie (der Name selbst, Mitglied oder fest zugeordnet) MIT DEM
 * TRAIT DES NAMENS im Eingabefenster. Der Name (key) bleibt die Kennung fuer
 * Gruppierung, Zeilen und Δ; er kann nach carryNames oder dem Einfrieren eine
 * Unit tragen, die kaum noch mitspielt (03.12.: pentakill-locke zeigte Kayle &
 * Mordekaiser, bodyguard-yuumi Bretter ohne Yuumi, 9 von 40 Adressen).
 * Nur der Carry wechselt: die Ueberschrift der Seite nennt den Trait des
 * Namens (tft-comp-heading.ts). Ohne diese Grenze haetten am 03.12. 12 von 36
 * neuen Adressen einen anderen Trait als die Ueberschrift genannt
 * (classical-jhin unter „Jazz · Jhin & Vladimir“).
 * Ein frueheres label (Vortag beim Einfrieren, sonst Vorgaenger-Katalog mit
 * demselben Namen) bleibt, solange es eine eigene Familie ist und
 * LABEL_KEEP_SHARE der Spiele der besten hat — sonst wechselte die Adresse bei
 * jedem knappen Tageswechsel. Ohne Spiele im Fenster: frueheres label, sonst
 * der Name. Gleichstand: alphabetisch.
 * @param {CatalogComp[]} comps
 * @param {Map<string, number>} famGames
 * @param {Map<string, string>} prevLabels Name → frueheres label
 */
function pickLabels(comps, famGames, prevLabels) {
  for (const c of comps) {
    const trait = splitFamilyKey(c.key)[0];
    const own = [...new Set([c.key, ...c.members, ...(c.adopted || [])])]
      .filter(f => splitFamilyKey(f)[0] === trait)
      .sort();
    let best = null;
    let bestGames = 0;
    for (const f of own) {
      const g = famGames.get(f) || 0;
      if (g > bestGames) { best = f; bestGames = g; }
    }
    const prev = prevLabels.get(c.key);
    const keep = prev && own.includes(prev) && (famGames.get(prev) || 0) >= LABEL_KEEP_SHARE * bestGames;
    c.label = keep ? prev : best ?? c.key;
  }
}

/**
 * Namen ueber Kataloge hinweg behalten: eine Comp, deren Core zu mindestens 70 %
 * (Jaccard) mit einer Comp des Vorgaenger-Katalogs uebereinstimmt, uebernimmt
 * deren Namen. Sonst wandern die Namen, obwohl die Kerne bleiben (data-skeptic
 * 20.10.2026: 57 von 67 Kernen ≥70 % gleich, aber nur 45 von 76 Ankern), und am
 * Patchwechsel zerfiele dieselbe Comp in zwei Zeilen. Beste Paare zuerst, jeder
 * Name hoechstens einmal.
 * Nur Namen, die im neuen Katalog eine Familie DIESER Comp sind (Mitglied oder
 * fest zugeordnet) und mindestens halb so viele Spiele haben wie die Familie,
 * nach der die Comp sonst hiesse: sonst hiess die grosse Adaptor-Aphelios-Comp
 * in 18.4 „Primal · Aphelios“ (Name aus 18.3b) — der Trait im Namen muss zu den
 * Brettern passen.
 * @param {Map<string, number>} famGames Spiele je klassischer Familie (Eingabe)
 * @param {CatalogComp[]} comps
 * @param {Catalog} names
 */
function carryNames(comps, names, famGames) {
  const pairs = [];
  for (const c of comps) {
    const a = new Set(c.core);
    const own = new Set([...c.members, ...(c.adopted || [])]);
    const base = famGames.get(c.key) || 0;
    for (const p of names.comps) {
      if (!own.has(p.key) || (famGames.get(p.key) || 0) < 0.5 * base) continue;
      const inter = p.core.filter(id => a.has(id)).length;
      const j = inter / (a.size + p.core.length - inter);
      if (j >= 0.7) pairs.push({ c, key: p.key, j });
    }
  }
  pairs.sort((x, y) => y.j - x.j || y.c.games - x.c.games || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  const chosen = new Map();
  const taken = new Set();
  for (const { c, key } of pairs) {
    if (chosen.has(c) || taken.has(key)) continue;
    chosen.set(c, key);
    taken.add(key);
  }
  // Ein Name, den eine nicht umbenannte Comp schon traegt, wird nicht doppelt vergeben.
  const kept = new Set(comps.filter(c => !chosen.has(c)).map(c => c.key));
  for (const [c, key] of chosen) if (!kept.has(key)) c.key = key;
}

/**
 * Jede klassische Familie ohne Mitgliedschaft einmal fest zuordnen: ihr
 * typisches Brett (Units in mindestens der Haelfte ihrer Spiele) geht per
 * assignBoard an eine Comp. So ist das Umlegen alter Tage ein reines
 * Nachschlagen, gleich fuer jede Region und jeden Rang (architect 20.10.2026).
 * In V1 an vollen Lobbys geeicht: Abweichung zur Einzelspiel-Zuordnung 0,171.
 * Familien ohne Treffer bleiben ohne Comp und erscheinen nicht.
 * @param {ClassicFamily[]} families
 * @param {Catalog} catalog
 * @param {{ isUnit?: (id: string) => boolean }} [opts]
 */
function adoptFamilies(families, catalog, opts = {}) {
  const isUnit = opts.isUnit ?? defaultIsUnit;
  const known = new Set(catalog.comps.flatMap(c => c.members));
  const byKey = new Map(catalog.comps.map(c => [c.key, c]));
  for (const f of [...families].sort((a, b) => String(a?.fam).localeCompare(String(b?.fam)))) {
    if (!f?.fam || known.has(f.fam) || !(f.games > 0)) continue;
    const typical = Object.entries(f.units || {})
      .filter(([id, x]) => isUnit(id) && (x.g || 0) / f.games >= 0.5)
      .map(([id]) => id);
    const comp = assignBoard(typical, catalog);
    if (comp) byKey.get(comp.key).adopted.push(f.fam);
    known.add(f.fam);
  }
}

/**
 * Comp eines Bretts. `units`: eindeutige Champion-IDs des Bretts (Pflanzen und
 * Beschwoerungen schon herausgefiltert). Beste Comp nach Treffern, dann Anteil,
 * dann ob ein Carry der Comp auf dem Brett steht, dann Spielen, dann Name —
 * fest, damit ein Lauf wiederholbar ist. (Carry vor Spielen: sonst entschied
 * bei 5 % der Bretter nur die Groesse der Comp, data-skeptic 20.10.2026.)
 * @param {Iterable<string>} units
 * @param {Catalog} catalog
 * @returns {CatalogComp | null}
 */
export function assignBoard(units, catalog) {
  const ids = units instanceof Set ? units : new Set(units);
  const R = CATALOG_RULES;
  let best = null;
  let bh = 0;
  let bs = 0;
  let bc = false;
  for (const c of catalog?.comps || []) {
    if (isHeroComp(c)) continue;
    let hits = 0;
    for (const id of c.core) if (ids.has(id)) hits++;
    const share = hits / c.core.length;
    if (hits < Math.min(c.core.length, R.minHits) || share < R.minShare) continue;
    const carry = c.carries.some(id => ids.has(id));
    const better = !best || hits > bh || (hits === bh && (share > bs || (share === bs
      && ((carry && !bc) || (carry === bc
        && (c.games > best.games || (c.games === best.games && c.key < best.key)))))));
    if (better) {
      best = c;
      bh = hits;
      bs = share;
      bc = carry;
    }
  }
  return best;
}

/**
 * Version der Zuordnungsregel je Brett (assignAny). Steht in der Katalog-Datei,
 * der Sammler prueft sie: ein Kind mit anderer Regel schreibt nicht.
 */
export const ASSIGN_VERSION = 3; // 3 = Helden-Comps (06.12.2026)

/**
 * Comp eines unfertigen Bretts (User 02.12.2026: „Spieler die mit den Comps früh
 * rausfliegen, müssen doch genau so mit reingezählt werden"): die Comp mit den
 * meisten Core-Units auf dem Brett, bei Gleichstand die, deren Carry darauf
 * steht, dann die meistgespielte, dann der Name. Ohne einen einzigen Core-Treffer
 * null (254 von 517.272 Brettern, 02.12.2026).
 * Nie nach dem Ergebnis: Platz, Stufe und Trait am Spielende zaehlen nicht.
 * @param {Iterable<string>} units
 * @param {Catalog} catalog
 * @returns {CatalogComp | null}
 */
export function assignRest(units, catalog) {
  const ids = units instanceof Set ? units : new Set(units);
  let best = null;
  let bh = 0;
  let bc = false;
  for (const c of catalog?.comps || []) {
    if (isHeroComp(c)) continue;
    let hits = 0;
    for (const id of c.core) if (ids.has(id)) hits++;
    if (hits === 0) continue;
    const carry = c.carries.some(id => ids.has(id));
    const better = !best || hits > bh || (hits === bh
      && ((carry && !bc) || (carry === bc
        && (c.games > best.games || (c.games === best.games && c.key < best.key)))));
    if (better) {
      best = c;
      bh = hits;
      bc = carry;
    }
  }
  return best;
}

/**
 * Comp eines Bretts, fertig oder nicht: erst die Katalog-Regel (assignBoard),
 * sonst die Rest-Regel. `rest` = ueber die Rest-Regel zugeordnet.
 * @param {Iterable<string>} units
 * @param {Catalog} catalog
 * @returns {{ comp: CatalogComp, rest: boolean } | null}
 */
export function assignAny(units, catalog) {
  const ids = units instanceof Set ? units : new Set(units);
  const comp = assignBoard(ids, catalog);
  if (comp) return { comp, rest: false };
  const rest = assignRest(ids, catalog);
  return rest ? { comp: rest, rest: true } : null;
}

/**
 * Schluessel frueher benutzter Comps in einen neu gebauten Katalog uebernehmen.
 * Markierte Tage tragen in ihren Zeilen den Comp-Namen des Katalogs, mit dem sie
 * gezaehlt wurden; fehlt er im naechsten Katalog, fielen ihre Spiele aus der
 * Liste. Kennt der neue Katalog den Namen nicht (weder Comp noch zugeordnete
 * Familie), geht er per assignBoard seines Cores an eine Comp, sonst bleibt die
 * alte Comp als eigene stehen. Aendert `catalog` und gibt ihn zurueck.
 * @param {Catalog} catalog
 * @param {Pick<CatalogComp, 'key' | 'core' | 'reroll' | 'carries' | 'targetLevel'>[]} used
 */
export function carryKeys(catalog, used) {
  const alias = aliasMap(catalog);
  const byKey = new Map(catalog.comps.map(c => [c.key, c]));
  const base = { version: catalog.version, comps: [...catalog.comps] };
  for (const u of [...(used || [])].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (!u?.key || alias.has(u.key)) continue;
    alias.set(u.key, u.key);
    const host = assignBoard(u.core || [], base);
    if (host) {
      const h = byKey.get(host.key);
      h.adopted = [...(h.adopted || []), u.key];
      continue;
    }
    // Uebernommener alter Name: Adresse = der Name selbst (er ist seine einzige Familie).
    catalog.comps.push({ key: u.key, core: [...(u.core || [])], reroll: [...(u.reroll || [])], carries: [...(u.carries || [])], targetLevel: u.targetLevel ?? null, members: [u.key], adopted: [], games: 0, label: u.key });
  }
  return catalog;
}

/**
 * „Perfekt getroffen" (User 19./20.10.2026): Reroll-Comp → alle Reroll-Units
 * im selben Spiel auf 3★ oder mehr; sonst Zielstufe der Comp erreicht, alle
 * Core-Units auf dem Brett und die Carries mindestens 2★.
 * @param {Map<string, number>} stars hoechster Stern je Unit auf dem Brett
 * @param {number} level Spielerstufe
 * @param {CatalogComp} comp
 */
export function isPerfect(stars, level, comp) {
  // Ohne Reroll-Satz und ohne Zielstufe laesst sich „perfekt" nicht bewerten:
  // Aufrufer pruefen perfectEvaluable und speichern dann null statt 0.
  if (!comp) return false;
  if (comp.reroll.length > 0) return comp.reroll.every(id => (stars.get(id) || 0) >= 3);
  if (comp.targetLevel == null || !(level >= comp.targetLevel)) return false;
  return comp.core.every(id => stars.has(id)) && comp.carries.every(id => (stars.get(id) || 0) >= 2);
}

/** Laesst sich „perfekt getroffen" fuer diese Comp bewerten? */
export function perfectEvaluable(comp) {
  return !!comp && (comp.reroll.length > 0 || comp.targetLevel != null);
}

/** Carry im Namen der Comp (`<trait>__<carry>`). */
export function keyCarryOf(comp) {
  return splitFamilyKey(comp?.key)[1];
}

/**
 * Schluessel einer zugeordneten Zeile in der bekannten Schreibweise
 * `<trait>@<stufe>_<carry>`: Trait und Carry der Comp, Stufe = die auf diesem
 * Brett erreichte Stufe genau dieses Traits (0, wenn er nicht aktiv ist).
 * @param {CatalogComp} comp
 * @param {{ name?: string, tier_current?: number, style?: number }[]} traits
 */
export function compClusterKey(comp, traits) {
  const [trait, carry] = splitFamilyKey(comp.key);
  const t = (traits || []).find(x => x?.name === trait && (x.style ?? 0) > 0);
  return `${trait}@${t?.tier_current ?? 0}_${carry}`;
}

// ---------- Helden-Comps (User 06.12.2026) ----------
//
// Ein Brett, dessen Held den Augment-Build traegt (tft-hero-builds.mjs), zaehlt
// in der Helden-Comp `<Trait der Gast-Comp>__<Held>` statt in der Gast-Comp.
// Feste Regel (architect 06.12.2026): ein solcher Schluessel meint immer die
// Helden-Comp. Erkennbar ohne eigene Spalte an ihrer Form: Core und Carries sind
// genau der Held, kein Reroll-Satz (echte Comps haben mindestens minCore Units).
// Nie per Units zugeordnet (assignBoard/assignRest), nie zusammengelegt.

/** Helden-Comp (Form: Core = Carries = [Held] = Carry im Namen). */
export function isHeroComp(c) {
  return !!c && Array.isArray(c.core) && c.core.length === 1 && Array.isArray(c.carries) && c.carries.length === 1
    && c.core[0] === c.carries[0] && (c.reroll?.length ?? 0) === 0 && splitFamilyKey(c.key)[1] === c.core[0];
}

const heroComp = key => ({ key, core: [splitFamilyKey(key)[1]], reroll: [], carries: [splitFamilyKey(key)[1]],
  targetLevel: null, members: [key], adopted: [], games: 0, label: key });

/**
 * Helden-Comps in einen gebauten Katalog (nach carryKeys). Fuer jeden Helden und
 * jeden Trait einer Comp eine Helden-Comp; Familien `<Trait>__<Held>` gehoeren
 * nur ihr. Eine Comp, deren Name einen Helden traegt (Juggernaut__Olaf,
 * Heartsteel__Sett): heisst ihr label nach einem Nicht-Helden, bekommt sie das
 * label als Namen (Heartsteel__Ezreal, Adresse bleibt), sonst wird sie selbst
 * die Helden-Comp (Name und Adresse bleiben bei der Helden-Mehrheit) und ihre
 * uebrigen Familien gehen per assignBoard ihres Cores an eine andere Comp.
 * Aendert `catalog` und gibt ihn zurueck; ein zweiter Aufruf aendert nichts.
 * @param {Catalog} catalog
 * @param {Iterable<string>} heroIds Unit-Kennungen der Helden (heroIdsFor)
 */
export function withHeroComps(catalog, heroIds) {
  const heroes = new Set(heroIds || []);
  if (heroes.size === 0 || !catalog?.comps) return catalog;
  const isHeroFam = f => heroes.has(splitFamilyKey(f)[1]);
  const keys = () => new Set(catalog.comps.map(c => c.key));
  const rehome = [];
  const want = new Set();
  for (const c of [...catalog.comps].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (isHeroComp(c)) {
      // Eine Helden-Comp gehoert nur sich selbst.
      for (const f of [...c.members, ...(c.adopted || [])]) if (f !== c.key && isHeroFam(f)) want.add(f);
      c.members = [c.key];
      c.adopted = [];
      continue;
    }
    if (!isHeroFam(c.key)) continue;
    const label = c.label && c.label !== c.key && !isHeroFam(c.label) && !keys().has(c.label) ? c.label : null;
    if (label) { c.key = label; continue; }
    const fams = [...c.members, ...(c.adopted || [])].filter(f => f !== c.key);
    for (const f of fams) if (isHeroFam(f)) want.add(f);
    rehome.push({ core: [...c.core], families: fams.filter(f => !isHeroFam(f)) });
    Object.assign(c, heroComp(c.key), { games: c.games });
  }
  const own = new Map(catalog.comps.map(c => [c.key, c]));
  const plain = () => ({ version: catalog.version, comps: catalog.comps.filter(c => !isHeroComp(c)) });
  for (const r of rehome) {
    const host = assignBoard(r.core, plain());
    if (!host) continue;
    host.adopted = host.adopted || [];
    for (const f of r.families) if (!host.adopted.includes(f) && !host.members.includes(f)) host.adopted.push(f);
  }
  const traits = new Set(catalog.comps.filter(c => !isHeroComp(c)).map(c => splitFamilyKey(c.key)[0]));
  for (const t of traits) for (const h of heroes) want.add(`${t}__${h}`);
  for (const c of catalog.comps) {
    if (isHeroComp(c)) continue;
    const drop = [...c.members, ...(c.adopted || [])].filter(isHeroFam);
    if (drop.length === 0) continue;
    for (const f of drop) want.add(f);
    c.members = c.members.filter(f => !isHeroFam(f));
    c.adopted = (c.adopted || []).filter(f => !isHeroFam(f));
  }
  for (const key of [...want].sort()) if (!own.has(key)) { const h = heroComp(key); catalog.comps.push(h); own.set(key, h); }
  catalog.comps.sort((x, y) => y.games - x.games || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return catalog;
}

/**
 * Notschalter der Seite (COMP_HERO_READ=0): Helden-Comps zurueck in eine
 * Comp ihres Traits — die meistgespielte mit dem Helden im Core, sonst die
 * meistgespielte des Traits. Ohne passende Comp bleibt die Helden-Comp stehen
 * (sonst fielen Spiele aus der Liste).
 * @param {Map<string, string>} lookup Familie → Comp (wird nicht veraendert)
 * @param {Map<string, CatalogComp>} comps Comp → Eintrag (Helden-Comps werden entfernt)
 * @returns {Map<string, string>} neue lookup
 */
export function foldHeroComps(lookup, comps) {
  const target = new Map();
  const plain = [...comps.values()].filter(c => !isHeroComp(c))
    .sort((x, y) => y.games - x.games || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  for (const c of comps.values()) {
    if (!isHeroComp(c)) continue;
    const [trait, hero] = splitFamilyKey(c.key);
    const same = plain.filter(p => splitFamilyKey(p.key)[0] === trait);
    const to = same.find(p => p.core.includes(hero)) ?? same[0];
    if (to) target.set(c.key, to.key);
  }
  const out = new Map();
  for (const [fam, comp] of lookup) out.set(fam, target.get(comp) ?? comp);
  for (const k of target.keys()) comps.delete(k);
  return out;
}

/**
 * Klassische Familie → Comp-Name (Mitglieder und fest zugeordnete Familien).
 * Familien ohne Comp fehlen.
 * @param {Catalog} catalog
 * @returns {Map<string, string>}
 */
export function aliasMap(catalog) {
  const m = new Map();
  for (const c of catalog?.comps || []) {
    for (const f of [...c.members, ...(c.adopted || [])]) m.set(f, c.key);
    // Uebernommener Name (carryNames) steht nicht in members; Zeilen von
    // Sammeltagen tragen ihn als Familien-Schluessel.
    m.set(c.key, c.key);
  }
  return m;
}

/**
 * Familien → Comp ueber mehrere Kataloge (Fenster ueber eine Patch-Grenze):
 * aelteste zuerst uebergeben, der neuere gewinnt.
 * @param {Catalog[]} catalogs
 * @returns {Map<string, string>}
 */
export function mergedAliasMap(catalogs) {
  const m = new Map();
  for (const cat of catalogs || []) for (const [f, k] of aliasMap(cat)) m.set(f, k);
  return m;
}

/**
 * Pruefsumme eines Katalogs (Sammler prueft damit die uebergebene Datei).
 * Reihenfolge-fest: Comps nach Schluessel, Listen sortiert.
 * @param {Catalog} catalog
 */
export function catalogHash(catalog) {
  // label nur, wenn gesetzt: Kataloge von vor dem 04.12.2026 behalten ihre Pruefsumme.
  // Fassung 2 (Schwerpunkte, tft-comp-cluster.mjs): Spalten und die gerundeten
  // Schwerpunkte gehoeren dazu — sonst prueft die Datei nicht, wonach der Sammler
  // zuordnet. Fassung 1 hat beides nicht, ihre Pruefsumme bleibt.
  const norm = (catalog?.comps || [])
    .map(c => [c.key, [...c.core].sort(), [...c.reroll].sort(), [...c.carries].sort(), c.targetLevel ?? null,
      [...c.members].sort(), [...(c.adopted || [])].sort(), ...(c.label ? [c.label] : []),
      ...(Array.isArray(c.centroids) ? [c.centroids] : [])])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const cols = Array.isArray(catalog?.model?.columns) ? [catalog.model.columns] : [];
  const s = JSON.stringify([catalog?.version ?? null, norm, ...cols]);
  // Zwei FNV-1a-32 mit verschiedenem Start — reicht als Pruefsumme und braucht
  // kein node:crypto (das Modul landet auch im Browser-Bundle).
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

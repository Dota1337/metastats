// Comps nach dem MetaTFT-Verfahren (User 12.12.2026: „Baue es bei uns mit
// unseren Daten genau so auf, wie es MetaTFT abbildet"). Reines Modul ohne IO:
// Bau der typischen Bretter (Katalog-Fassung 2) und Zuordnung je Brett.
//
// Verfahren, nachgelesen im MetaTFT-Seiten-Code (main-DpN1_Elj.js, um Zeichen
// 1.931.129) und gegen unsere Bretter geeicht (Probelauf 12.12.2026):
//   Unit  = Itemzahl × 1 + Sterne × 0,5   (doppelte Units addieren sich)
//   Trait = Unitzahl × 0,4, nur aktive Traits, ohne Unique-Traits
//   Held  = +10, wenn die Unit ≥ 2 Items ihrer Helden-Liste traegt
//   Zuordnung = kleinster L1-Abstand; Brett ohne Units → keine Comp (-1).
// Unser Zusatz (Probelauf: sonst zerfaellt eine Comp in eine starke und eine
// schwache Haelfte, Jhin Ø 2,58 gegen 5,42): typische Bretter nur aus Brettern
// ab Stufe 8 bauen, danach Comps mit gleichem Unit-Kern zusammenlegen. Eine
// Comp behaelt alle Teil-Schwerpunkte; ein Brett geht zum naechsten
// Teil-Schwerpunkt und damit zu dessen Comp.
//
// Bestimmt: gleiche Eingabe → gleiches Ergebnis (feste Startwerte, Stichprobe
// per Hash der Brett-Kennung, sortierte Spalten, gerundete Schwerpunkte) —
// sonst baute jede Nacht eine neue Katalog-Version (comp-catalog-day decideDay).
import crypto from 'node:crypto';
import { CATALOG_RULES, splitFamilyKey, targetLevelOf } from './tft-comp-catalog.mjs';

export const CLUSTER_RULES = Object.freeze({
  version: 2,
  weights: Object.freeze({ unitItem: 1, unitStar: 0.5, traitUnit: 0.4, hero: 10 }),
  activeTraitsOnly: true,
  buildMinLevel: 8,
  k: 70,
  sampleMax: 300_000,
  minShare: 0.0015,
  maxIter: 30,
  stopShare: 0.001,
  seeds: Object.freeze([1912, 7, 42]),
  merge: Object.freeze({ corePresence: 0.6, jaccard: 0.7 }),
  // Schwerpunkte auf 1/1000 gerundet: Pruefsumme muss nach Speichern und
  // Lesen gleich bleiben (architect 12.12.2026).
  scale: 1000,
});

const THIEFS_GLOVES = /(?:^|_)ThiefsGloves$/;
const baseItemId = (id) => String(id || '').replace(/_?Radiant$/, '');

/**
 * Fingerabdruck eines Bretts als [[Spaltenname, Wert]]. Spalten: 'u:<Unit>',
 * 't:<Trait>', 'h:<Held>'. Nimmt die Riot-Form (character_id, itemNames,
 * num_units, tier_current) und die Explorer-Zeile (characterId, items) — ein
 * Bauer fuer Sammler und Bau.
 * @param {{ units?: any[], traits?: any[] }} board
 * @param {{ heroLists?: Map<string, Set<string>>, rules?: typeof CLUSTER_RULES }} [opts]
 */
export function boardFeatures(board, { heroLists = null, rules = CLUSTER_RULES } = {}) {
  const w = rules.weights;
  const acc = new Map();
  const add = (k, v) => acc.set(k, (acc.get(k) || 0) + v);
  let hero = null;
  let heroN = 0;
  for (const u of board?.units || []) {
    const id = u?.character_id ?? u?.characterId;
    if (!id || id.endsWith('_Emblem')) continue;
    const items = (u.itemNames ?? u.items ?? []).filter(Boolean);
    add(`u:${id}`, items.length * w.unitItem + (Number(u.tier) || 0) * w.unitStar);
    const list = heroLists?.get(id);
    if (list && !items.some(it => THIEFS_GLOVES.test(baseItemId(it)))) {
      let n = 0;
      for (const it of items) if (list.has(baseItemId(it))) n++;
      // Wie MetaTFT hoechstens einmal +10 je Brett; bei zwei Helden der mit
      // mehr Listen-Items, dann die kleinere Kennung (fest).
      if (n >= 2 && (n > heroN || (n === heroN && id < hero))) { hero = id; heroN = n; }
    }
  }
  for (const t of board?.traits || []) {
    const name = t?.name;
    if (!name || /UniqueTrait/i.test(name)) continue;
    if (rules.activeTraitsOnly && !((t.tier_current ?? t.tierCurrent ?? 0) > 0)) continue;
    const n = Number(t.num_units ?? t.numUnits) || 0;
    if (n > 0) add(`t:${name}`, n * w.traitUnit);
  }
  if (hero) add(`h:${hero}`, w.hero);
  return [...acc.entries()];
}

/** Stabile Zahl 0..2^32 aus einer Brett-Kennung (Stichprobe ohne Zufall). */
export function boardHash(key) {
  return crypto.createHash('sha1').update(String(key)).digest().readUInt32BE(0);
}

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Duenne Bretter in sortierten Spalten: { columns, off, col, val }. */
function encodeAll(featureLists, columns) {
  const idx = new Map(columns.map((c, i) => [c, i]));
  const off = new Uint32Array(featureLists.length + 1);
  let len = 0;
  for (const f of featureLists) len += f.length;
  const col = new Uint16Array(len);
  const val = new Float64Array(len);
  let p = 0;
  featureLists.forEach((f, i) => {
    const sorted = f.filter(([n]) => idx.has(n)).map(([n, v]) => [idx.get(n), v]).sort((a, b) => a[0] - b[0]);
    for (const [c, v] of sorted) { col[p] = c; val[p] = v; p++; }
    off[i + 1] = p;
  });
  return { off, col, val, n: featureLists.length };
}

/** L1-Abstand Brett i ↔ Schwerpunkt k (dicht, Laenge D), csum = Summe des Schwerpunkts. */
function distSparse(S, i, C, csum, k, D) {
  let d = csum[k];
  const base = k * D;
  for (let p = S.off[i]; p < S.off[i + 1]; p++) { const c = C[base + S.col[p]]; d += Math.abs(S.val[p] - c) - c; }
  return d;
}

/** L1 zwischen duennem Brett [[spalte, wert]] und dichtem Vektor — Referenz fuer Tests. */
export function l1Dense(a, b) {
  let d = 0;
  for (let j = 0; j < a.length; j++) d += Math.abs(a[j] - b[j]);
  return d;
}

function kmeans(S, sample, D, K, seed, rules) {
  const R = rng(seed);
  const C = new Float64Array(K * D);
  const csum = new Float64Array(K);
  const setCenter = (k, i) => {
    C.fill(0, k * D, (k + 1) * D);
    let s = 0;
    for (let p = S.off[i]; p < S.off[i + 1]; p++) { C[k * D + S.col[p]] = S.val[p]; s += S.val[p]; }
    csum[k] = s;
  };
  // k-Means++ mit L1-Gewichtung
  setCenter(0, sample[Math.floor(R() * sample.length)]);
  const md = new Float64Array(sample.length).fill(Infinity);
  for (let k = 1; k < K; k++) {
    let tot = 0;
    for (let q = 0; q < sample.length; q++) { const d = distSparse(S, sample[q], C, csum, k - 1, D); if (d < md[q]) md[q] = d; tot += md[q]; }
    let r = R() * tot;
    let pick = sample.length - 1;
    for (let q = 0; q < sample.length; q++) { r -= md[q]; if (r <= 0) { pick = q; break; } }
    setCenter(k, sample[pick]);
  }
  const lab = new Int32Array(sample.length).fill(-1);
  let Kc = K;
  let cur = { C, csum };
  const assign = () => {
    let changed = 0;
    let obj = 0;
    for (let q = 0; q < sample.length; q++) {
      let best = 0; let bd = Infinity;
      for (let k = 0; k < Kc; k++) { const d = distSparse(S, sample[q], cur.C, cur.csum, k, D); if (d < bd) { bd = d; best = k; } }
      obj += bd;
      if (lab[q] !== best) { changed++; lab[q] = best; }
    }
    return { changed, obj };
  };
  const recompute = () => {
    const C2 = new Float64Array(Kc * D);
    const cnt = new Float64Array(Kc);
    for (let q = 0; q < sample.length; q++) { const k = lab[q]; const i = sample[q]; cnt[k]++; for (let p = S.off[i]; p < S.off[i + 1]; p++) C2[k * D + S.col[p]] += S.val[p]; }
    for (let k = 0; k < Kc; k++) if (cnt[k] > 0) for (let j = 0; j < D; j++) C2[k * D + j] /= cnt[k];
    const cs = new Float64Array(Kc);
    for (let k = 0; k < Kc; k++) { let s = 0; for (let j = 0; j < D; j++) s += C2[k * D + j]; cs[k] = s; }
    return { C: C2, csum: cs, cnt };
  };
  const run = (maxIt) => {
    let obj = Infinity;
    for (let it = 0; it < maxIt; it++) {
      const a = assign();
      obj = a.obj;
      const r = recompute();
      // leere Comp: neu auf das am schlechtesten passende Brett (jedes 7.)
      for (let k = 0; k < Kc; k++) if (r.cnt[k] === 0) {
        let wq = 0; let wd = -1;
        for (let q = 0; q < sample.length; q += 7) { const d = distSparse(S, sample[q], r.C, r.csum, lab[q], D); if (d > wd) { wd = d; wq = q; } }
        r.C.fill(0, k * D, (k + 1) * D);
        let s = 0;
        const i = sample[wq];
        for (let p = S.off[i]; p < S.off[i + 1]; p++) { r.C[k * D + S.col[p]] = S.val[p]; s += S.val[p]; }
        r.csum[k] = s;
      }
      cur = { C: r.C, csum: r.csum };
      if (a.changed / sample.length < rules.stopShare) break;
    }
    return obj;
  };
  let obj = run(rules.maxIter);
  // zu kleine Comps aufloesen und neu verteilen
  for (let round = 0; round < 3; round++) {
    const cnt = new Int32Array(Kc);
    for (const k of lab) cnt[k]++;
    const keep = [...Array(Kc).keys()].filter(k => cnt[k] >= rules.minShare * sample.length);
    if (keep.length === Kc || keep.length === 0) break;
    const C2 = new Float64Array(keep.length * D);
    const cs2 = new Float64Array(keep.length);
    keep.forEach((k, n) => { C2.set(cur.C.subarray(k * D, (k + 1) * D), n * D); cs2[n] = cur.csum[k]; });
    cur = { C: C2, csum: cs2 };
    Kc = keep.length;
    lab.fill(-1);
    obj = run(10);
  }
  // Abschluss-Zuordnung, damit Etiketten zu den Schwerpunkten passen
  obj = assign().obj;
  return { C: cur.C, csum: cur.csum, K: Kc, lab, obj };
}

/**
 * Typische Bretter bauen. boards: [{ key, level, features }] (features aus
 * boardFeatures). Ergebnis: { version, columns, comps: [{ centroids: [[...]],
 * size }] } — Schwerpunkte als ganze Zahlen (× rules.scale), duenn als
 * [[spalte, wert]]. Leere Eingabe → comps [].
 */
export function buildClusterModel(boards, { rules = CLUSTER_RULES, k = rules.k, seeds = rules.seeds } = {}) {
  const pool = boards.filter(b => (Number(b.level) || 0) >= rules.buildMinLevel && b.features?.length);
  if (pool.length === 0) return { version: rules.version, columns: [], comps: [] };
  // Stichprobe ohne Zufall: die sampleMax kleinsten Hashes der Kennung.
  const picked = pool.length <= rules.sampleMax ? pool.slice()
    : pool.map(b => [boardHash(b.key), b]).sort((a, b) => a[0] - b[0] || (String(a[1].key) < String(b[1].key) ? -1 : 1)).slice(0, rules.sampleMax).map(x => x[1]);
  picked.sort((a, b) => (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0));
  const columns = [...new Set(picked.flatMap(b => b.features.map(([n]) => n)))].sort();
  const D = columns.length;
  const S = encodeAll(picked.map(b => b.features), columns);
  const sample = Int32Array.from({ length: S.n }, (_, i) => i);
  const K = Math.max(1, Math.min(k, S.n));
  let best = null;
  for (const seed of seeds) {
    const r = kmeans(S, sample, D, K, seed, rules);
    if (!best || r.obj < best.obj) best = { ...r, seed };
  }
  // Comps mit gleichem Unit-Kern zusammenlegen (Union-Find ueber Teil-Schwerpunkte)
  const Kc = best.K;
  const cnt = new Float64Array(Kc);
  const pres = new Float64Array(Kc * D);
  for (let q = 0; q < sample.length; q++) { const kk = best.lab[q]; const i = sample[q]; cnt[kk]++; for (let p = S.off[i]; p < S.off[i + 1]; p++) pres[kk * D + S.col[p]]++; }
  const core = [...Array(Kc).keys()].map(kk => new Set([...Array(D).keys()].filter(j => columns[j].startsWith('u:') && pres[kk * D + j] / Math.max(1, cnt[kk]) >= rules.merge.corePresence)));
  const par = [...Array(Kc).keys()];
  const find = (x) => (par[x] === x ? x : (par[x] = find(par[x])));
  for (let a = 0; a < Kc; a++) for (let b = a + 1; b < Kc; b++) {
    let inter = 0;
    for (const u of core[b]) if (core[a].has(u)) inter++;
    const uni = core[a].size + core[b].size - inter;
    if (uni > 0 && inter / uni >= rules.merge.jaccard) par[find(b)] = find(a);
  }
  const groups = new Map();
  for (let kk = 0; kk < Kc; kk++) { const g = find(kk); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(kk); }
  const toSparse = (kk) => {
    const out = [];
    for (let j = 0; j < D; j++) { const v = Math.round(best.C[kk * D + j] * rules.scale); if (v !== 0) out.push([j, v]); }
    return out;
  };
  const comps = [...groups.values()]
    .map(members => ({ centroids: members.map(toSparse), size: members.reduce((s, kk) => s + cnt[kk], 0) }))
    .sort((a, b) => b.size - a.size || (JSON.stringify(a.centroids) < JSON.stringify(b.centroids) ? -1 : 1));
  return { version: rules.version, seed: best.seed, columns, comps };
}

/**
 * Comp eines Bretts: Index in model.comps oder -1 (keine Unit / kein Modell).
 * Abstand zu jedem Teil-Schwerpunkt, der kleinste gewinnt (bei Gleichstand der
 * fruehere — feste Reihenfolge).
 */
export function assignBoard(features, model, { rules = CLUSTER_RULES } = {}) {
  if (!model?.comps?.length || !features?.some(([n]) => n.startsWith('u:'))) return -1;
  let prep = prepCache.get(model);
  if (!prep) { prep = prepCentroids(model.columns, model.comps, rules); prepCache.set(model, prep); }
  return nearest(features, prep);
}

// Schwerpunkte dicht in einem Feld (Comp-Index je Teil-Schwerpunkt), einmal je
// Modell- bzw. Katalog-Objekt. Feld statt Map: der Sammler ordnet je Nacht
// ~600.000 Bretter gegen ~150 Teil-Schwerpunkte zu.
const prepCache = new WeakMap();

function prepCentroids(columns, comps, rules) {
  const idx = new Map((columns || []).map((c, i) => [c, i]));
  const D = idx.size;
  const owner = [];
  const parts = [];
  comps.forEach((comp, ci) => { for (const cen of comp.centroids || []) { owner.push(ci); parts.push(cen); } });
  const C = new Float64Array(parts.length * D);
  const sum = new Float64Array(parts.length);
  parts.forEach((cen, k) => {
    let s = 0;
    for (const [j, v] of cen) { if (!(j >= 0 && j < D)) continue; const x = v / rules.scale; C[k * D + j] = x; s += x; }
    sum[k] = s;
  });
  return { idx, D, C, sum, owner };
}

// Naechster Teil-Schwerpunkt (L1), sein Comp-Index; Gleichstand → der fruehere.
// Spalten, die der Bau nicht kannte (neue Unit), zaehlen nicht.
function nearest(features, prep) {
  if (prep.owner.length === 0) return -1;
  const x = new Map();
  for (const [n, v] of features) { const j = prep.idx.get(n); if (j !== undefined) x.set(j, (x.get(j) || 0) + v); }
  const js = [...x.keys()];
  const vs = js.map(j => x.get(j));
  let best = -1;
  let bd = Infinity;
  for (let k = 0; k < prep.owner.length; k++) {
    let d = prep.sum[k];
    const base = k * prep.D;
    for (let p = 0; p < js.length; p++) { const c = prep.C[base + js[p]]; d += Math.abs(vs[p] - c) - c; }
    if (d < bd) { bd = d; best = prep.owner[k]; }
  }
  return best;
}

/** Version der Zuordnung in Fassung 2 (steht in der Katalog-Datei, der Sammler prueft sie). */
export const CLUSTER_ASSIGN_VERSION = 1;

/**
 * Comp eines Bretts ueber einen gespeicherten Katalog der Fassung 2
 * (catalog.model.columns + comps[].centroids): die Comp selbst oder null (kein
 * Unit auf dem Brett, kein Katalog). Comps ohne Schwerpunkt (uebernommene alte
 * Namen) bekommen nie ein neues Brett.
 * @param {[string, number][]} features boardFeatures
 * @param {{ version?: number, model?: { columns: string[] }, comps: object[] }} catalog
 */
export function assignCatalogBoard(features, catalog, { rules = CLUSTER_RULES } = {}) {
  if (!catalog?.comps?.length || !Array.isArray(catalog.model?.columns) || !features?.some(([n]) => n.startsWith('u:'))) return null;
  let prep = prepCache.get(catalog);
  if (!prep) { prep = prepCentroids(catalog.model.columns, catalog.comps, rules); prepCache.set(catalog, prep); }
  const ci = nearest(features, prep);
  return ci < 0 ? null : catalog.comps[ci];
}

/**
 * „Unfertig“ in Fassung 2 (Zaehler rest_boards, Vertrag comp-abdeckung): das
 * Brett erfuellt die Core-Regel der Fassung 1 fuer seine Comp nicht (Treffer ≥
 * min(Core, 3) und Anteil ≥ 0,5). Zaehlt trotzdem in dieser Comp, nur nie als
 * „perfekt“. Comp mit Core unter minCore (4) → nie unfertig.
 * @param {Iterable<string>} units
 * @param {{ core?: string[] }} comp
 */
export function isRestBoard(units, comp) {
  const core = comp?.core || [];
  // Kleiner Core: die Regel misst dort nichts (data-skeptic 12.12.2026: Comps
  // mit Core ≤ 3 hatten 28–56 % „unfertig“). Fassung 1 fuehrt sie gar nicht.
  if (core.length < CATALOG_RULES.minCore) return false;
  const ids = units instanceof Set ? units : new Set(units);
  let hits = 0;
  for (const id of core) if (ids.has(id)) hits++;
  return !(hits >= Math.min(core.length, CATALOG_RULES.minHits) && hits / core.length >= CATALOG_RULES.minShare);
}

/** Leere Statistik einer Comp fuer catalogFromModel. */
export function newCompStats() {
  return { games: 0, sumPlacement: 0, build: 0, units: new Map(), top4ByLevel: {}, fams: new Map() };
}

/**
 * Ein Brett in die Statistik seiner Comp. board: { placement, level, fam,
 * units } (units in Riot- oder Explorer-Form, fam = klassische Familie).
 * Spiele, Familien und Top-4 je Stufe aus allen Brettern; Core, Reroll und
 * Carries nur aus Brettern ab buildMinLevel — aus denen sind auch die
 * typischen Bretter gebaut. Doppelte Units zaehlen je Brett einmal (hoechster
 * Stern, meiste Items).
 */
export function addBoardToStats(st, board, { rules = CLUSTER_RULES } = {}) {
  st.games++;
  const placement = Number(board.placement) || 0;
  st.sumPlacement += placement;
  if (board.fam) st.fams.set(board.fam, (st.fams.get(board.fam) || 0) + 1);
  const level = Number(board.level) || 0;
  if (placement >= 1 && placement <= 4 && level > 0) st.top4ByLevel[level] = (st.top4ByLevel[level] || 0) + 1;
  if (level < rules.buildMinLevel) return;
  st.build++;
  const per = new Map();
  for (const u of board.units || []) {
    const id = u?.character_id ?? u?.characterId;
    if (!id || id.endsWith('_Emblem')) continue;
    const items = (u.itemNames ?? u.items ?? []).filter(Boolean).length;
    const star = Number(u.tier) || 0;
    const p = per.get(id);
    if (!p) per.set(id, { star, items });
    else { if (star > p.star) p.star = star; if (items > p.items) p.items = items; }
  }
  for (const [id, p] of per) {
    const x = st.units.get(id) || { g: 0, s3: 0, items: 0 };
    x.g++;
    if (p.star >= 3) x.s3++;
    x.items += p.items;
    st.units.set(id, x);
  }
}

const PLAYABLE_UNIT_ID_RE = /^(?:TFT\d+|Set\d+|DA)_(?:\d+_)?[A-Z]/;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Katalog der Fassung 2 aus dem Modell und der Statistik je Comp (gleiche
 * Reihenfolge wie model.comps). Felder wie Fassung 1, damit Seite, „perfekt“
 * und Vertraege unveraendert lesen:
 *   members = klassische Familien, deren Bretter hier am haeufigsten landen
 *             (relative Mehrheit, Gleichstand: fruehere Comp) — jede Familie
 *             mit Brettern hat genau eine Comp; alte Adressen und klassische
 *             Tage finden so ihre Comp.
 *   core    = Units in ≥ coreMinPresence der Bretter ab buildMinLevel.
 *   key     = die groesste eigene Familie, deren Carry im Core steht; sonst die
 *             eigene Familie, deren Carry auf den meisten Brettern steht; ohne
 *             eigene Familie der MetaTFT-Name <Trait>__<Unit>, der keine Familie
 *             einer anderen Comp ist. label = key. (data-skeptic 12.12.2026: mit
 *             „groesste Familie“ allein hiessen 8 von 57 Comps nach einer Unit
 *             auf unter 50 % ihrer Bretter, Frontman__TwistedFate auf 9,7 %.)
 *   carries = Namens-Unit, dann die Carries weiterer eigener Familien mit ≥ 10 %
 *             der Bretter — alle im Core, hoechstens 3. Die Carry-Erkennung der
 *             klassischen Einteilung (Item-Muster, Tank-Items) bleibt so die eine
 *             Quelle; nach reiner Itemzahl kamen Tanks dazu (Thresh, Zac).
 *   reroll, targetLevel wie Fassung 1 — nur bei Core ≥ minCore (4); kleinere
 *             Cores sind nicht bewertbar (keine „perfekt“-Werte, nie „unfertig“),
 *             wie Fassung 1 sie gar nicht erst als Comp gefuehrt haette.
 * Eine Comp darf nie wie eine Helden-Comp aussehen (isHeroComp: Core = Carries =
 * [Namens-Unit]) — dann bleibt carries leer.
 * @param {{ columns: string[], seed?: number, comps: { centroids: [number, number][][] }[] }} model
 * @param {ReturnType<typeof newCompStats>[]} stats
 * @param {{ isUnit?: (id: string) => boolean, rules?: typeof CLUSTER_RULES }} [opts]
 */
export function catalogFromModel(model, stats, { isUnit = id => PLAYABLE_UNIT_ID_RE.test(String(id || '')), rules = CLUSTER_RULES } = {}) {
  const R = CATALOG_RULES;
  const owner = new Map();
  stats.forEach((st, ci) => {
    for (const [f, n] of st.fams) {
      const o = owner.get(f);
      if (!o || n > o.n) owner.set(f, { ci, n });
    }
  });
  const members = model.comps.map(() => []);
  for (const [f, o] of owner) members[o.ci].push(f);
  for (const m of members) m.sort(cmp);
  const carryOf = f => splitFamilyKey(f)[1];
  const cores = stats.map((st) => {
    const base = st.build;
    return [...st.units.entries()]
      .filter(([id]) => isUnit(id))
      .map(([id, x]) => ({ id, p: base > 0 ? x.g / base : 0, g: x.g, s3: x.s3 }))
      .sort((a, b) => b.p - a.p || cmp(a.id, b.id));
  });
  const presence = (ci, id) => cores[ci].find(x => x.id === id)?.p ?? 0;
  const names = members.map((m, ci) => {
    const coreSet = new Set(cores[ci].filter(x => x.p >= R.coreMinPresence).map(x => x.id));
    const games = f => stats[ci].fams.get(f) || 0;
    const inCore = m.filter(f => coreSet.has(carryOf(f))).sort((a, b) => games(b) - games(a) || cmp(a, b));
    if (inCore.length) return inCore[0];
    return [...m].sort((a, b) => presence(ci, carryOf(b)) - presence(ci, carryOf(a)) || games(b) - games(a) || cmp(a, b))[0] ?? null;
  });
  // Nur Comps ohne eigene Familie bekommen einen MetaTFT-Namen (sonst verbrauchten
  // die benannten Comps die Ausweichnamen).
  const open = model.comps.map((_, ci) => ci).filter(ci => !names[ci]);
  const extra = compNames({ columns: model.columns, comps: open.map(ci => model.comps[ci]) },
    { taken: new Set([...owner.keys(), ...names.filter(Boolean)]), rules });
  open.forEach((ci, i) => { names[ci] = extra[i]; });
  const comps = model.comps.map((mc, ci) => {
    const st = stats[ci];
    const key = names[ci];
    const core = cores[ci].filter(x => x.p >= R.coreMinPresence);
    const coreSet = new Set(core.map(x => x.id));
    const ratable = core.length >= R.minCore;
    const reroll = ratable ? core.filter(x => x.g >= R.rerollMinGames && x.s3 / x.g >= R.rerollStar3).map(x => x.id) : [];
    const games = f => st.fams.get(f) || 0;
    const famCarries = members[ci]
      .filter(f => f !== key && coreSet.has(carryOf(f)) && games(f) >= 0.10 * st.games)
      .sort((a, b) => games(b) - games(a) || cmp(a, b))
      .map(carryOf);
    const nameUnit = carryOf(key);
    let carries = [...new Set([...(coreSet.has(nameUnit) ? [nameUnit] : []), ...famCarries])].slice(0, 3);
    if (core.length === 1 && reroll.length === 0 && carries.length === 1 && carries[0] === core[0].id && core[0].id === nameUnit) carries = [];
    // Core < minCore: „perfekt getroffen“ nicht bewertbar (Zielstufe null, kein
    // Reroll-Satz → perfectEvaluable false); isRestBoard zaehlt sie nie als unfertig.
    const targetLevel = ratable ? targetLevelOf(st.top4ByLevel) : null;
    return {
      key, core: core.map(x => x.id), reroll, carries, targetLevel,
      members: members[ci], adopted: [], games: st.games, label: key,
      centroids: mc.centroids.map(c => c.map(([j, v]) => [j, v])),
    };
  });
  return { version: rules.version, model: { columns: [...model.columns], seed: model.seed ?? null }, comps };
}

/**
 * Comp-Namen, mit denen Tage dieser Patch-Familie schon gezaehlt sind, in einen
 * neuen Katalog der Fassung 2 uebernehmen (wie carryKeys in Fassung 1): kennt
 * ihn der Katalog nicht (weder Name noch Familie), geht er an die Comp, der ein
 * Brett aus seinem Core zugeordnet wird; sonst bleibt er als Comp ohne
 * Schwerpunkt stehen (bekommt nie ein neues Brett, alte Zeilen behalten ihre
 * Comp). Aendert `catalog` und gibt ihn zurueck.
 * @param {ReturnType<typeof catalogFromModel>} catalog
 * @param {{ key: string, core?: string[], reroll?: string[], carries?: string[], targetLevel?: number|null }[]} used
 */
export function carryKeysV2(catalog, used) {
  const known = new Set();
  for (const c of catalog.comps) { known.add(c.key); for (const f of [...c.members, ...(c.adopted || [])]) known.add(f); }
  for (const u of [...(used || [])].sort((a, b) => cmp(String(a?.key), String(b?.key)))) {
    if (!u?.key || known.has(u.key)) continue;
    known.add(u.key);
    // Core als Brett mit 2★-Units ohne Items; nur Units, die der Bau kennt —
    // sonst ginge der Name an die Comp mit dem kleinsten Schwerpunkt.
    const cols = new Set(catalog.model?.columns || []);
    const feats = (u.core || []).map(id => [`u:${id}`, 2 * CLUSTER_RULES.weights.unitStar]).filter(([n]) => cols.has(n));
    const host = feats.length > 0 ? assignCatalogBoard(feats, catalog) : null;
    if (host) { host.adopted = [...(host.adopted || []), u.key]; continue; }
    catalog.comps.push({
      key: u.key, core: [...(u.core || [])], reroll: [...(u.reroll || [])], carries: [...(u.carries || [])],
      targetLevel: u.targetLevel ?? null, members: [u.key], adopted: [], games: 0, label: u.key, centroids: [],
    });
  }
  return catalog;
}

/** Mittlerer Schwerpunkt einer Comp (nach Groesse der Teile ungewichtet) als Map Spalte → Wert. */
export function compProfile(model, ci, { rules = CLUSTER_RULES } = {}) {
  const comp = model.comps[ci];
  const acc = new Map();
  for (const cen of comp.centroids) for (const [j, v] of cen) acc.set(model.columns[j], (acc.get(model.columns[j]) || 0) + v / rules.scale / comp.centroids.length);
  return acc;
}

/**
 * Namen <Trait>__<Unit> wie MetaTFT (hoechster Trait-, hoechster Unit-Wert des
 * Profils, ohne Helden-Spalte). Kollision: naechste Unit, dann naechster
 * Trait; `taken` = schon vergebene Schluessel (alte Adressen, Helden-Namen).
 */
export function compNames(model, { taken = new Set(), rules = CLUSTER_RULES } = {}) {
  const used = new Set(taken);
  return model.comps.map((_, ci) => {
    const prof = [...compProfile(model, ci, { rules }).entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const traits = prof.filter(([n]) => n.startsWith('t:')).map(([n]) => n.slice(2));
    const units = prof.filter(([n]) => n.startsWith('u:')).map(([n]) => n.slice(2));
    for (const t of traits.length ? traits : ['-']) for (const u of units) {
      const key = `${t}__${u}`;
      if (!used.has(key)) { used.add(key); return key; }
    }
    let n = 2;
    while (used.has(`${traits[0] ?? '-'}__${units[0] ?? '-'}_${n}`)) n++;
    const key = `${traits[0] ?? '-'}__${units[0] ?? '-'}_${n}`;
    used.add(key);
    return key;
  });
}

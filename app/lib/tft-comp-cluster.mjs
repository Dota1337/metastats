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
  const prep = model.__prep || prepareModel(model, rules);
  const x = new Map();
  for (const [n, v] of features) { const j = prep.idx.get(n); if (j !== undefined) x.set(j, (x.get(j) || 0) + v); }
  let best = -1;
  let bd = Infinity;
  for (const c of prep.cents) {
    let d = c.sum;
    for (const [j, v] of x) { const cv = c.dense.get(j) || 0; d += Math.abs(v - cv) - cv; }
    if (d < bd) { bd = d; best = c.comp; }
  }
  return best;
}

function prepareModel(model, rules) {
  const idx = new Map(model.columns.map((c, i) => [c, i]));
  const cents = [];
  model.comps.forEach((comp, ci) => {
    for (const cen of comp.centroids) {
      const dense = new Map(cen.map(([j, v]) => [j, v / rules.scale]));
      let sum = 0;
      for (const v of dense.values()) sum += v;
      cents.push({ comp: ci, dense, sum });
    }
  });
  Object.defineProperty(model, '__prep', { value: { idx, cents }, enumerable: false, configurable: true });
  return model.__prep;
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

// Bau der Katalog-Fassung 2 (Comps nach dem MetaTFT-Verfahren, User 12.12.2026)
// aus den Explorer-Tagesdateien (lib/explorer-feed.mjs): jede Zeile ist ein
// gezaehltes Brett mit Units, Traits, Stufe, Platz und klassischem Comp-Schluessel.
// Alle Raenge, ohne Rang je Spiel (User 12.12.: typische Bretter aus allen Raengen).
//
// Drei Durchlaeufe ueber dieselben Dateien, damit nie alle Bretter im Speicher
// liegen: (1) Kennungs-Hashes der Bau-Bretter → Grenze fuer die Stichprobe,
// (2) Stichprobe mit Fingerabdruck → Modell (buildClusterModel), (3) jedes Brett
// zuordnen → Statistik je Comp → Katalog (catalogFromModel) + alte Namen
// (carryKeysV2). Gemessen im Probelauf 12.12.2026 (p1-check): 1.130.608 Bretter
// in 200 s auf der Box.
//
// Wirft nie: Fehler und zu wenig Daten → { catalog: null, reason }.

import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { feedRoot, listFeedFiles } from './explorer-feed.mjs';
import {
  CLUSTER_RULES, addBoardToStats, assignBoard, boardFeatures, boardHash, buildClusterModel,
  carryKeysV2, catalogFromModel, newCompStats,
} from '../../app/lib/tft-comp-cluster.mjs';
import { familyOfCluster } from '../../app/lib/tft-comp-catalog.mjs';
import { heroBuildItemsFor } from '../../app/lib/tft-hero-builds.mjs';

/** Hoechstens so viele Tage der Familie (die neuesten) gehen in den Bau. */
export const BUILD_MAX_DAYS = 7;
/** Unter so vielen Brettern kein Bau (ein voller Tag hat ~570.000). */
export const BUILD_MIN_BOARDS = 100_000;

const parseArr = (v) => {
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
};

/** Bretter einer Liste von Zufluss-Dateien, Zeile fuer Zeile. */
export async function* feedBoards(files) {
  for (const f of files) {
    const input = fs.createReadStream(f.path).pipe(zlib.createGunzip());
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      yield {
        key: `${r.match_id}:${r.puuid}`,
        level: Number(r.level) || 0,
        placement: Number(r.placement) || 0,
        fam: r.comp_cluster_key ? familyOfCluster(r.comp_cluster_key) : null,
        units: parseArr(r.units),
        traits: parseArr(r.traits),
      };
    }
  }
}

/**
 * @param {{ set: number, days: string[], used?: object[], isUnit?: (id: string) => boolean,
 *   root?: string, rules?: typeof CLUSTER_RULES, log?: (m: string) => void,
 *   boardsOf?: (files: object[]) => AsyncIterable<object>, minBoards?: number }} o
 * @returns {Promise<{ catalog: object | null, reason: string, feedDays: string[], families: number,
 *   boards?: number, noUnit?: number, sample?: number, seconds?: number }>}
 */
export async function buildCatalogFromFeed({
  set, days, used = [], isUnit, root = feedRoot(), rules = CLUSTER_RULES, log = () => {}, boardsOf = feedBoards, minBoards = BUILD_MIN_BOARDS,
}) {
  const t0 = Date.now();
  const want = [...new Set(days || [])].sort().slice(-BUILD_MAX_DAYS);
  if (want.length === 0) return { catalog: null, reason: 'no-days', feedDays: [], families: 0 };
  try {
    const files = listFeedFiles({ root, set, fromDay: want[0], toDay: want[want.length - 1], log })
      .filter(f => want.includes(f.day));
    const feedDays = [...new Set(files.map(f => f.day))].sort();
    if (files.length === 0) return { catalog: null, reason: 'no-feed', feedDays, families: 0 };
    const heroLists = heroBuildItemsFor(set);

    // 1) Hashes der Bau-Bretter → Stichproben-Grenze (die kleinsten sampleMax).
    let n = 0;
    let hashes = new Uint32Array(1 << 20);
    let total = 0;
    for await (const b of boardsOf(files)) {
      total++;
      if (b.level < rules.buildMinLevel || b.units.length === 0) continue;
      if (n === hashes.length) { const h2 = new Uint32Array(hashes.length * 2); h2.set(hashes); hashes = h2; }
      hashes[n++] = boardHash(b.key);
    }
    if (total < minBoards) return { catalog: null, reason: `feed-thin (${total} Bretter)`, feedDays, families: 0, boards: total };
    const sorted = hashes.subarray(0, n).sort();
    const cut = n > rules.sampleMax ? sorted[rules.sampleMax - 1] : Infinity;
    hashes = null;

    // 2) Stichprobe mit Fingerabdruck → Modell. Spaltennamen einmal je Name
    // (sonst haelt jede Stichprobe eigene Zeichenketten).
    const names = new Map();
    const intern = (s) => { const x = names.get(s); if (x !== undefined) return x; names.set(s, s); return s; };
    const sample = [];
    for await (const b of boardsOf(files)) {
      if (b.level < rules.buildMinLevel || b.units.length === 0 || boardHash(b.key) > cut) continue;
      sample.push({ key: b.key, level: b.level, features: boardFeatures(b, { heroLists, rules }).map(([k, v]) => [intern(k), v]) });
    }
    const model = buildClusterModel(sample, { rules });
    const sampleN = sample.length;
    sample.length = 0;
    if (!model.comps.length) return { catalog: null, reason: 'no-model', feedDays, families: 0, boards: total };
    log(`[comp-cluster] Modell aus ${sampleN} Brettern (${feedDays.join(', ')}): ${model.comps.length} Comps, Startwert ${model.seed}, ${Math.round((Date.now() - t0) / 1000)} s`);

    // 3) Jedes Brett zuordnen → Statistik je Comp.
    const stats = model.comps.map(() => newCompStats());
    let noUnit = 0;
    for await (const b of boardsOf(files)) {
      const ci = assignBoard(boardFeatures(b, { heroLists, rules }), model, { rules });
      if (ci < 0) { noUnit++; continue; }
      addBoardToStats(stats[ci], b, { rules });
    }
    const catalog = catalogFromModel(model, stats, { ...(isUnit ? { isUnit } : {}), rules });
    carryKeysV2(catalog, used);
    const families = catalog.comps.reduce((s, c) => s + c.members.length, 0);
    const seconds = Math.round((Date.now() - t0) / 1000);
    log(`[comp-cluster] ${catalog.comps.length} Comps, ${total} Bretter (${noUnit} ohne Unit), ${families} klassische Familien, ${seconds} s`);
    return { catalog, reason: 'built', feedDays, families, boards: total, noUnit, sample: sampleN, seconds };
  } catch (err) {
    return { catalog: null, reason: `error: ${err?.message ?? String(err)}`, feedDays: [], families: 0 };
  }
}

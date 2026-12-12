// Aggregates per-unit / per-item / per-augment / per-trait stats from
// TFT Match-V1 DTOs. Used by collect-tft-allranks.mjs.
//
// Output shape (per tier-bucket):
//   byUnit[characterId][bucket] = {
//     games, sumPlacement, top4, top1,
//     topItems    : [{ item, games, top4, sumPlacement }, ... 10],
//     topItemSets : [{ items: [a,b,c sorted], games, top4, sumPlacement }, ... 5],
//   }
//   byItem[apiName][bucket]     = { games, sumPlacement, top4,
//                                    topUsers: [{ characterId, games, sumPlacement }, ... 5] }
//   byAugment[apiName][slot][bucket] = { games, sumPlacement, top4 }
//   byTrait[name][activation][bucket] = { games, sumPlacement, top4 }
//
// `bucket` is the lowercase tier name ("iron","bronze",…,"challenger") or
// "master_plus" or "all" — finalize fills these by replaying the per-bucket
// aggregations into broader pools.

const TIER_BUCKETS = ['iron','bronze','silver','gold','platinum','emerald','diamond','master','grandmaster','challenger'];
const APEX_BUCKETS = ['master','grandmaster','challenger'];
// Schattenzaehlung (tft_daily_comp_classic, 0101): die neun gespeicherten Raenge.
const SHADOW_BUCKETS = new Set(TIER_BUCKETS.filter(b => b !== 'iron'));
const SHADOW_MIN_GAMES = 2;
const SHADOW_UNITS = 20;

// Items that are unambiguous damage-carry items. We tag a unit in a comp as
// the DMG-carry if it disproportionately holds these — independent of the
// cluster_key carry (which is just the unit with the most total items, often
// a tank with 3 defensive items). Match-V1 doesn't expose per-unit damage,
// so item composition is the next-best proxy.
//
// Hybrid items (Guinsoo's, Hextech Gunblade) and AS items (Red Buff = RFC,
// Kraken's Fury = Runaan's) count because they only go on damage carries.
// Die Damage-Item-Liste lebt nur in app/lib/tft-item-classes.ts; hier kommt
// sie ueber die Weiterleitung scripts/lib/tft-item-classes.mjs (seit 10.12.2026).
import { damageCarryItemsForSet, defensiveItemsForSet } from './tft-item-classes.mjs';
import { classifyComp as classifyCompUnified } from './tft-classify-comp.mjs';
import { familyKeyFromCluster } from './companion-positions.mjs';
import { assignAny, compClusterKey, isHeroComp, isPerfect, keyCarryOf, perfectEvaluable, splitFamilyKey } from '../../app/lib/tft-comp-catalog.mjs';
import { CLUSTER_RULES, assignCatalogBoard, boardFeatures, isRestBoard } from '../../app/lib/tft-comp-cluster.mjs';
import { heroBuildItemsFor, heroOfBoard } from '../../app/lib/tft-hero-builds.mjs';

// Fertige Items fuer persistTopItems (DB-Tabelle tft_daily_unit_top_items,
// Item-Reihe auf /tft/units). Raus: Bauteile, Embleme, Thief's Gloves und
// Empty Bag. Die Bauteil-Liste entspricht den 24 Eintraegen mit Tag
// `component` in public/tft-assets.json (Stand 2026-09-12: DA_Component_*,
// die alten TFT_Item_*-Grundteile und TFTTutorial_Item_*). Muster statt
// Bundle, weil der Aggregator auf der Box ohne Asset-Bundle laeuft.
const PERSIST_TOP_ITEMS = 15;
// Items je Unit in einer Comp: 8 statt 3, damit nach Wegfall von Komponenten
// und unter der 15-%-Schwelle noch drei fertige Items uebrig bleiben koennen.
const UNIT_TOP_ITEMS = 8;
const COMPONENT_ITEM_RE = /^(?:DA_Component_|TFTTutorial_Item_|TFT_Item_(?:BFSword|RecurveBow|NeedlesslyLargeRod|TearOfTheGoddess|ChainVest|NegatronCloak|GiantsBelt|SparringGloves|Spatula|FryingPan)$)/;
export function isPersistableFinishedItem(apiName) {
  if (!apiName) return false;
  if (COMPONENT_ITEM_RE.test(apiName)) return false;
  if (/emblem/i.test(apiName)) return false;
  if (/thiefsgloves|emptybag/i.test(apiName)) return false;
  return true;
}

// Comp-Ergebnisse je Unit und Item (Tabelle tft_daily_comp_outcome, 0078).
// Fertig heisst hier: kein Bauteil, kein Trank/Verbrauchsgut. Embleme zaehlen
// mit — sie belegen einen Slot. Thief's Gloves wird eine Ebene hoeher
// behandelt: die ganze Kopie faellt raus, weil ihre Items zufaellig sind.
const OUTCOME_NON_ITEM_RE = /Potion|Consumable|Booster\d*$|_Charm$|Reforger|LuckyItemChest|MasterworkUpgrade|EmptyBag/i;
const THIEFS_GLOVES_RE = /thiefsgloves/i;
// Runde 26 = 5-1: Stage 1 hat Runden 1-4, danach 7 je Stage (app/lib/tft-stage.ts).
const STAGE5_FIRST_ROUND = 26;
const OUTCOME_UNITS = 18;
const OUTCOME_ITEMS_PER_UNIT = 20;
const OUTCOME_SETS_PER_UNIT = 10;
// Embleme der Comp (0091): je Spiel gezaehlt, egal wie viele Items die Unit
// traegt — die 3-Item-Zaehlung oben sah z. B. Veigar mit Executioner-Emblem
// nur in 23 von 218 Spielen. Set 18 hat 21 Trait-Embleme, 24 reicht fuer alle.
const OUTCOME_EMBLEMS = 24;
const OUTCOME_EMBLEM_HOLDERS = 5;
// Kein Trait-Emblem zum Bauen: Embleme aus Augments (DA_18_EmblemFloraFatalis-
// Augment heisst wie das echte, waere eine Augment-Statistik) und die
// Phantom-Gegenstaende der Set-18-Mechanik („temporary emblem").
const OUTCOME_EMBLEM_RE = /Emblem/i;
const OUTCOME_EMBLEM_SKIP_RE = /Augment|Phantom/i;
export function isOutcomeEmblem(apiName) {
  const s = String(apiName || '');
  return OUTCOME_EMBLEM_RE.test(s) && !OUTCOME_EMBLEM_SKIP_RE.test(s);
}
export function isOutcomeFinishedItem(apiName) {
  if (!apiName) return false;
  if (COMPONENT_ITEM_RE.test(apiName)) return false;
  if (OUTCOME_NON_ITEM_RE.test(apiName)) return false;
  return true;
}

// Artefakte und Embleme je Unit (0097, tft_daily_unit_extras, rechter Block auf
// /tft/units). Artefakt-Muster wie app/lib/tft-item-bucket.ts (der Unterstrich
// am Ende haelt die Set-18-Mechanik DA_Artifactinate18 draussen), Embleme wie
// isOutcomeEmblem (ohne Augment-/Phantom-Embleme — waere eine Augment-Statistik).
// get_tft_unit_extras in 0097 filtert mit denselben Mustern; ein Test haelt
// beide gleich (tft-unit-extras.test.mjs).
export const EXTRA_ARTIFACT_RE = /_Artifact_/i;
export function extraKindOf(apiName) {
  const s = String(apiName || '');
  if (EXTRA_ARTIFACT_RE.test(s)) return 'artifact';
  if (isOutcomeEmblem(s)) return 'emblem';
  return null;
}

// Liest einen Spieler einmal aus; addOutcome() verteilt das Ergebnis dann auf
// jeden Bucket. units: cid -> Liste der Kopien mit genau 3 fertigen Items
// (jede Kopie sortiert). Eine Unit ohne solche Kopie steht mit leerer Liste
// drin, damit sie als „auf dem Board" zaehlt. emblems: Emblem -> Traeger-cids,
// unabhaengig von der Item-Anzahl. Wird von allen Buckets geteilt — addOutcome
// liest nur.
function readOutcomeInput(p) {
  const units = new Map();
  const emblems = new Map();
  for (const u of p.units || []) {
    const cid = u.character_id;
    if (!isPlayableUnitId(cid)) continue;
    const copies = getOrCreate(units, cid, () => []);
    const raw = Array.isArray(u.itemNames) ? u.itemNames : [];
    for (const it of raw) {
      if (isOutcomeEmblem(it)) getOrCreate(emblems, String(it), () => new Set()).add(cid);
    }
    if (raw.some(it => THIEFS_GLOVES_RE.test(String(it || '')))) continue;
    const finished = raw.filter(isOutcomeFinishedItem);
    if (finished.length === 3) copies.push([...finished].sort());
  }
  return {
    level: Number(p.level ?? 0),
    stage5: Number(p.last_round ?? 0) >= STAGE5_FIRST_ROUND,
    units,
    emblems,
  };
}

// Tupel-Reihenfolge siehe Kopf von supabase/migrations/0078_tft_comp_outcome.sql.
// s = Summe Platzierung, q = Summe Platzierung^2 (fuer die Unsicherheit).
function addOutcome(cb, oc, placement, top4, top1) {
  const sq = placement * placement;
  const t4 = top4 ? 1 : 0;
  const t1 = top1 ? 1 : 0;
  const pk = String(placement);
  cb.ocPlace.set(pk, (cb.ocPlace.get(pk) || 0) + 1);
  const lk = oc.level > 0 ? String(oc.level) : null;
  if (lk) {
    const addLvl = (map) => {
      const e = getOrCreate(map, lk, () => ({ n: 0, s: 0, q: 0, t4: 0, t1: 0 }));
      e.n++; e.s += placement; e.q += sq; e.t4 += t4; e.t1 += t1;
    };
    addLvl(cb.ocLevel);
    if (oc.stage5) addLvl(cb.ocLevelS5);
  }
  // Je Spiel einmal je Emblem; Traeger je Spiel einmal je cid.
  for (const [item, cids] of oc.emblems || []) {
    const ee = getOrCreate(cb.ocEmblems, item, () => ({ n: 0, s: 0, q: 0, t4: 0, t1: 0 }));
    ee.n++; ee.s += placement; ee.q += sq; ee.t4 += t4; ee.t1 += t1;
    const hm = getOrCreate(cb.ocEmblemHolders, item, () => new Map());
    for (const cid of cids) hm.set(cid, (hm.get(cid) || 0) + 1);
  }
  for (const [cid, copies] of oc.units) {
    const ue = getOrCreate(cb.ocUnits, cid, () => ({ n: 0, s: 0, q: 0, t4: 0, t1: 0, n3: 0, s3: 0, q3: 0, t43: 0 }));
    ue.n++; ue.s += placement; ue.q += sq; ue.t4 += t4; ue.t1 += t1;
    if (lk) {
      const le = getOrCreate(getOrCreate(cb.ocUnitLevels, cid, () => new Map()), lk, () => ({ n: 0, s: 0, q: 0 }));
      le.n++; le.s += placement; le.q += sq;
    }
    if (copies.length === 0) continue;
    const itemMap = getOrCreate(cb.ocUnitItems, cid, () => new Map());
    const setMap = getOrCreate(cb.ocUnitSets, cid, () => new Map());
    // Je Kopie gezaehlt: zwei Kopien mit je 3 Items sind zwei Beobachtungen.
    // c/s/q/t4 einmal je Kopie, die das Item traegt; k zaehlt jedes Exemplar
    // (Doppel-Items wie 2x Infinity Edge zaehlen zweimal).
    for (const items of copies) {
      ue.n3++; ue.s3 += placement; ue.q3 += sq; ue.t43 += t4;
      const counts = new Map();
      for (const it of items) counts.set(it, (counts.get(it) || 0) + 1);
      for (const [it, k] of counts) {
        const ie = getOrCreate(itemMap, it, () => ({ c: 0, s: 0, q: 0, t4: 0, k: 0 }));
        ie.c++; ie.s += placement; ie.q += sq; ie.t4 += t4; ie.k += k;
      }
      const se = getOrCreate(setMap, items.join('|'), () => ({ c: 0, s: 0, t4: 0 }));
      se.c++; se.s += placement; se.t4 += t4;
    }
  }
}

// Serialisiert die oc*-Maps eines Comp-Buckets in das Zeilenformat der
// Tabelle, mit Deckeln je Unit, damit eine Zeile klein bleibt.
function serializeOutcome(b) {
  const tup = (e, keys) => keys.map(k => e[k] || 0);
  const placementHist = [];
  for (let i = 1; i <= 8; i++) placementHist.push(b.ocPlace.get(String(i)) || 0);
  const lvlObj = (map) => {
    const o = {};
    for (const [lk, e] of map) o[lk] = tup(e, ['n', 's', 'q', 't4', 't1']);
    return o;
  };
  const topUnits = [...b.ocUnits.entries()]
    .sort((a, c) => c[1].n - a[1].n || (a[0] < c[0] ? -1 : 1))
    .slice(0, OUTCOME_UNITS);
  const units = {}, unitLevels = {}, unitItems = {}, unitSets = {};
  for (const [cid, e] of topUnits) {
    units[cid] = tup(e, ['n', 's', 'q', 't4', 't1', 'n3', 's3', 'q3', 't43']);
    const lv = b.ocUnitLevels.get(cid);
    if (lv && lv.size) {
      unitLevels[cid] = {};
      for (const [lk, le] of lv) unitLevels[cid][lk] = tup(le, ['n', 's', 'q']);
    }
    const im = b.ocUnitItems.get(cid);
    if (im && im.size) {
      unitItems[cid] = {};
      for (const [it, ie] of [...im.entries()].sort((a, c) => c[1].c - a[1].c || (a[0] < c[0] ? -1 : 1)).slice(0, OUTCOME_ITEMS_PER_UNIT)) {
        unitItems[cid][it] = tup(ie, ['c', 's', 'q', 't4', 'k']);
      }
    }
    const sm = b.ocUnitSets.get(cid);
    if (sm && sm.size) {
      unitSets[cid] = {};
      for (const [combo, se] of [...sm.entries()].sort((a, c) => c[1].c - a[1].c || (a[0] < c[0] ? -1 : 1)).slice(0, OUTCOME_SETS_PER_UNIT)) {
        unitSets[cid][combo] = tup(se, ['c', 's', 't4']);
      }
    }
  }
  const games = placementHist.reduce((a, c) => a + c, 0);
  // Spalte emblems (0091): g = Spiele dieser Zeile als Nenner, im selben
  // Objekt wie die Zaehler — schreibt ein alter Lauf die Zeile neu, bleiben
  // beide zusammen stehen statt auseinanderzulaufen. Immer ein Objekt, auch
  // ohne Embleme, sonst fehlt die Zeile im Nenner.
  const e = {};
  const emb = b.ocEmblems instanceof Map ? b.ocEmblems : new Map();
  for (const [it, ee] of [...emb.entries()].sort((a, c) => c[1].n - a[1].n || (a[0] < c[0] ? -1 : 1)).slice(0, OUTCOME_EMBLEMS)) {
    const hm = b.ocEmblemHolders instanceof Map ? b.ocEmblemHolders.get(it) : null;
    e[it] = {
      t: tup(ee, ['n', 's', 'q', 't4', 't1']),
      h: Object.fromEntries([...(hm || new Map()).entries()]
        .sort((a, c) => c[1] - a[1] || (a[0] < c[0] ? -1 : 1))
        .slice(0, OUTCOME_EMBLEM_HOLDERS)),
    };
  }
  return {
    games,
    placementHist,
    levelStats: lvlObj(b.ocLevel),
    levelStatsS5: lvlObj(b.ocLevelS5),
    units, unitLevels, unitItems, unitSets,
    emblems: { g: games, e },
  };
}

export function emptyAggregate() {
  return {
    byUnit: new Map(),     // characterId -> Map<bucket, UnitBucket>
    byItem: new Map(),     // apiName -> Map<bucket, ItemBucket>
    byAugment: new Map(),  // apiName -> Map<slotKey, Map<bucket, AugmentBucket>>
    byTrait: new Map(),    // traitName -> Map<activation, Map<bucket, TraitBucket>>
    byTraitUnitCount: new Map(), // traitName -> Map<num_units, Map<bucket, TraitBucket>> — overcapping signal
    byComp: new Map(),     // clusterKey -> Map<bucket, CompBucket>
    byCompPair: new Map(), // "a||b" sorted -> { games, aBetter } — for counter edges
    byFamilyPair: new Map(), // "bucket\0famLo\0famHi" -> Duelle je Familie und Rang (0092)
    classic: new Map(),    // klassische Familie -> Schattenzaehlung (0101), Raenge zusammengelegt
    classicBucket: new Map(), // "bucket\0clusterKey" -> klassische Cluster je Rang (0107)
    participantsByBucket: new Map(), // bucket -> count (matches × 8). Exact denominator
                                     //   for pickRate; bypasses minCompGames filter
                                     //   that byComp roll-ups would impose.
    restBoards: new Map(), // bucket -> unfertige Bretter, ueber die Rest-Regel zugeordnet (nur mit Katalog)
    noCompBoards: new Map(), // bucket -> Bretter ohne einen Core-Treffer (nur mit Katalog)
    matchesAnalyzed: 0,
    matchesSkipped: 0,
  };
}

// Pre-Filter gegen Bard-Followers / Summons. Echte Champion-IDs beginnen mit
// einem Set-Praefix plus GROSSbuchstabe (TFT17_Aatrox, DA_18_Ahri, DA_Krug18),
// Summons mit lowercase (`tft17_bardfollower`, `tft17_kayn_slay`).
// Ohne den DA_-Zweig fielen ALLE Set-18-Units durch: gamesWithUnit, top1/top4
// und multiplicity blieben live auf 0 (gemessen 2026-08-27 gegen /api/tft/comps).
export const PLAYABLE_UNIT_ID_RE = /^(?:TFT\d+|Set\d+|DA)_(?:\d+_)?[A-Z]/;

export function isPlayableUnitId(cid) {
  return PLAYABLE_UNIT_ID_RE.test(String(cid || ''));
}

function getOrCreate(map, key, factory) {
  let v = map.get(key);
  if (!v) { v = factory(); map.set(key, v); }
  return v;
}

function newUnitBucket() {
  return {
    games: 0, sumPlacement: 0, top4: 0, top1: 0,
    items: new Map(),         // apiName -> { games, top4, sumPlacement }
    itemSets: new Map(),      // sortedKey -> { items[], games, top4, sumPlacement }
    // Star-level-aware mirrors. tier (1/2/3) -> per-item / per-set sub-Map.
    // Used for BiS-by-star-level on the unit-detail UI (1★ Caitlyn builds
    // differently than 2★ — CC items first vs DMG items).
    itemsByTier: new Map(),    // tier -> Map<apiName, {games, top4, sumPlacement}>
    itemSetsByTier: new Map(), // tier -> Map<sortedKey, {items[], games, top4, sumPlacement}>
    // Damage-Atlas: when THIS unit is the inferred carry of a participant,
    // push the participant's total_damage_to_players into this bin. Match-V1
    // has no per-unit damage, so we attribute the total to the carry (unit
    // with the most items; ties: higher star then higher cost).
    // tier (1/2/3) -> itemCount ('0'..'3') -> number[] (damage values).
    // Finalized into P50/P75/P95/P99 + games per (tier, itemCount).
    carryDamage: new Map(),
    // Carry-Performance: when THIS unit is the inferred carry, accumulate
    // placement + top4/top1 per (tier, itemCount). A real carry-strength signal
    // to replace the player-HP "damage atlas" (Match-V1 has no per-unit/in-combat
    // damage). tier -> itemCount ('0'..'3') -> { games, sumPlacement, top4, top1 }.
    carryPerf: new Map(),
    // Item-Plaetze: tier -> slotIdx ('0'/'1'/'2') -> Map<item, count>. Der
    // Platz ist die Stelle in itemNames am Spielende — ob das die
    // Bau-Reihenfolge ist, ist nicht belegt (F2-D, 15.10.2026). Kopien mit
    // Thief's Gloves zaehlen nicht (ihre Items sind zufaellig).
    itemSlotOrderByTier: new Map(),
    // Kopien je Stern (tier -> Anzahl) — Standard-Stern der Item-Plaetze (0096).
    starGames: new Map(),
    // Artefakte + Embleme (0097): apiName -> { games, top4, sumPlacement }, je
    // Kopie gezaehlt wie items, ohne Kopien mit Thief's Gloves.
    extras: new Map(),
  };
}
function newItemBucket() {
  return {
    games: 0, sumPlacement: 0, top4: 0, top1: 0,
    users: new Map(),       // characterId -> { games, sumPlacement, top4, top1 }
  };
}
function newAugmentBucket() {
  return { games: 0, sumPlacement: 0, top4: 0 };
}
function newTraitBucket() {
  return { games: 0, sumPlacement: 0, top4: 0 };
}

function newCompBucket() {
  return {
    games: 0, sumPlacement: 0, top4: 0, top1: 0,
    sumLevel: 0,                  // Σ final level — divided by games for avgLevel
    sumLastRound: 0,              // Σ last_round — divided by games for avgLastRound
    sumPlayersEliminated: 0,      // Σ players_eliminated — aggroIndex = sum/games
    sumGoldLeft: 0,               // Σ gold_left — divided by games for avgGoldLeft (comp eco)
    // Per-final-level: Map<level (string), { games, sumLastRound }>. Lets
    // the UI compute "if you finalize at lvl 8 with this comp, your avg
    // death-round is X" — proxies the leveling-tempo curve.
    levelDist: new Map(),
    // characterId -> { count, carryItemGames }. carryItemGames is the number
    // of times this unit was seen holding ≥1 DAMAGE_CARRY_ITEMS — the
    // frontend uses count/carryItemGames ratio to pick the actual DMG carry
    // (independent of the cluster_key carry which is just the unit with
    // most items, often a tank).
    typicalUnits: new Map(),
    typicalAugments: new Map(),  // apiName -> { count, sumPlacement }
    carryItems: new Map(),       // sortedItemTriple -> count (carry's full build)
    // Death-round histogram. round (int as Map-key) -> { games, top4 }.
    // Used to render the "survival → top4" probability curve on the comp
    // detail page.
    lastRoundDist: new Map(),
    // W3-A: Carry-Star-Outcome — per star level of the inferred carry, the
    // bucket {games, sumPlacement, top4, top1}. Lets the UI show "if Aphelios
    // hits 3★ → Avg 2.8 (12% of games), vs 2★ → Avg 4.9". Reroll comps
    // collapse at 2★; fast-8 comps rarely reach 3★ but win when they do.
    carryStarOutcome: new Map(),
    // W4-B: Contested-Distribution — bucketed by how many lobby players forced
    // the same cluster_key (1 = solo, 2 = one rival, 3 = three-or-more). Each
    // bucket carries {games, sumPlacement, top4, top1}; the UI shows the
    // penalty when too many people force the same comp.
    contestedDist: new Map(),
    // Comp-Ergebnisse je Unit und Item (0078), gefuellt von addOutcome().
    // Nur Maps, weil mergeBuckets() Arrays beim Zusammenlegen ueberschreibt.
    ocPlace: new Map(),       // '1'..'8' -> Spiele
    ocLevel: new Map(),       // Spielerlevel -> {n,s,q,t4,t1}
    ocLevelS5: new Map(),     // dito, nur Boards mit Stage 5 erreicht
    ocUnits: new Map(),       // cid -> {n,s,q,t4,t1,n3,s3,q3,t43}
    ocUnitLevels: new Map(),  // cid -> Map<level, {n,s,q}>
    ocUnitItems: new Map(),   // cid -> Map<item, {c,s,q,t4,k}>
    ocUnitSets: new Map(),    // cid -> Map<"a|b|c", {c,s,t4}>
    ocEmblems: new Map(),     // Emblem -> {n,s,q,t4,t1}, je Spiel einmal (0091)
    ocEmblemHolders: new Map(), // Emblem -> Map<cid, Spiele>
    // „Perfekt getroffen“ (0101, nur mit Katalog): perfectN = bewertete Spiele,
    // 0 heisst nicht bewertbar (Comp ohne Reroll-Satz und ohne Zielstufe).
    perfectN: 0, perfectGames: 0, perfectSum: 0, perfectTop4: 0, perfectTop1: 0,
  };
}

// Cluster a participant's board into a deterministic key. Delegiert an die
// Single-Source-Lib (scripts/lib/tft-classify-comp.mjs) mit Augment-Suffix-
// Mode an (Aggregator-Format `<trait>@<level>_<carry>~<aug>`).
function classifyComp(participant, opts = {}) {
  return classifyCompUnified(participant, { currentSet: opts.currentSet, withAugmentSuffix: true });
}

// Comp-Zeile eines Bretts ueber den Katalog (Phase 2): Schluessel
// `<Comp-Trait>@<Stufe auf dem Brett>_<Namens-Carry>`, Carry-Stern und
// Carry-Items vom Namens-Carry (bei Doppel-Units die Kopie mit den meisten
// Items). Unfertige Bretter (frueh ausgeschieden) gehen ueber die Rest-Regel an
// die Comp mit den meisten Core-Units (User 02.12.2026) und zaehlen in derselben
// Zeile. Ohne einen Core-Treffer → null, das Brett bekommt keine Zeile.
// Helden (User 06.12.2026, heroes): traegt der Held den Augment-Build, zaehlt das
// Brett in der Helden-Comp `<Trait der Gast-Comp>__<Held>` — fehlt sie im
// Katalog, bleibt es in der Gast-Comp.
// Fassung 2 (catalog.version = CLUSTER_RULES.version, User 12.12.2026): Comp =
// naechster typischer Brett-Schwerpunkt (MetaTFT-Verfahren), Helden stecken im
// Fingerabdruck (kein Umlegen); „unfertig“ = Core-Regel der Fassung 1 gegen die
// zugeordnete Comp nicht erfuellt (isRestBoard). Brett ohne Unit → null.
function catalogRowOf(participant, catalog, heroes = null, currentSet = null) {
  const units = new Set();
  for (const u of participant.units || []) if (isPlayableUnitId(u.character_id)) units.add(u.character_id);
  let comp;
  let rest;
  if (catalog.version === CLUSTER_RULES.version) {
    comp = assignCatalogBoard(boardFeatures(participant, { heroLists: heroBuildItemsFor(currentSet) }), catalog);
    if (!comp) return null;
    rest = isRestBoard(units, comp);
  } else {
    const hit = assignAny(units, catalog);
    if (!hit) return null;
    ({ comp, rest } = hit);
  }
  if (heroes) {
    const hero = heroOfBoard(participant.units, heroes.lists);
    const hc = hero ? heroes.byKey.get(`${splitFamilyKey(comp.key)[0]}__${hero}`) : null;
    if (hc) comp = hc;
  }
  const carry = keyCarryOf(comp);
  let carryItems = [];
  for (const u of participant.units || []) {
    if (u.character_id !== carry) continue;
    const items = (u.itemNames || u.items || []).filter(Boolean);
    if (items.length > carryItems.length) carryItems = items;
  }
  return { clusterKey: compClusterKey(comp, participant.traits), countKey: comp.key, carryUnit: carry, carryItems: [...carryItems].sort(), comp, rest };
}

// Helden-Listen und Helden-Comps eines Katalogs, einmal je Katalog-Objekt.
// null = keine Helden-Comps im Katalog oder keine Listen fuer das Set.
const heroSetupCache = new WeakMap();
function heroSetup(catalog, currentSet) {
  let hit = heroSetupCache.get(catalog);
  if (hit === undefined) {
    const byKey = new Map((catalog.comps || []).filter(isHeroComp).map(c => [c.key, c]));
    const lists = heroBuildItemsFor(currentSet);
    hit = byKey.size > 0 && lists.size > 0 ? { byKey, lists } : null;
    heroSetupCache.set(catalog, hit);
  }
  return hit;
}

// Zwei Bretter derselben Comp: klassisch gleicher Schluessel, mit Katalog
// gleiche Comp (auch bei verschiedener Trait-Stufe).
const sameCompKey = c => c.countKey ?? c.clusterKey;

/**
 * Update `agg` in-place with one match. The match is expected to be the raw
 * Match-V1 DTO from Riot; we re-extract here (instead of using the frontend
 * processor) so the script stays decoupled.
 *
 * @param tierBucket lowercase tier name; the discovery layer tags every puuid
 *        with its source tier, then the crawler passes the tier of the puuid
 *        whose match this is. We only count once per match per tier.
 */
export function aggregateMatch(rawMatch, agg, opts) {
  const { tierBucket, currentSet, focusPuuid, proPuuids } = opts;
  // Set-genau, nicht global: Set 17 fuehrt TFT_Item_*, Set 18 DA_*.
  const damageItems = damageCarryItemsForSet(currentSet);
  // Rollen-Toepfe wie app/lib/tft-comp-roles.ts: Hand of Justice und Edge of
  // Night stehen im Tank-Topf, liegen real aber nur auf Carries.
  const roleCarryItems = new Set(damageItems);
  const roleTankItems = new Set();
  for (const it of defensiveItemsForSet(currentSet)) {
    if (/(HandOfJustice|EdgeOfNight)$/.test(it)) roleCarryItems.add(it);
    else roleTankItems.add(it);
  }
  if (!rawMatch?.info?.participants) { agg.matchesSkipped++; return false; }
  const info = rawMatch.info;
  // Filter out non-ranked queues just in case the crawler missed it.
  if ((info.queue_id ?? info.queueId) !== 1100) { agg.matchesSkipped++; return false; }
  const participants = info.participants;
  // Set filter: der Match muss zum aktuellen Set gehoeren.
  //
  // Primaer `info.tft_set_number` (Riots eigene Angabe), erst danach das alte
  // Praefix-Muster. Grund: ab Set 18 heissen die IDs `DA_18_Sentry` /
  // `DA_Cinderling18` und matchen `^TFT(\d+)_` nicht — der Filter war fuer
  // Set-18-Matches eine No-Op und haette sie waehrend der Uebergangsphase in
  // die Set-17-Aggregate gemischt (inkl. Patch-Label 17.9, weil Riots
  // game_version bei Set 18 keine Ziffern mehr enthaelt).
  if (currentSet != null) {
    const declared = info.tft_set_number ?? info.tftSetNumber;
    if (typeof declared === 'number' && declared > 0) {
      if (declared !== currentSet) { agg.matchesSkipped++; return false; }
    } else {
      const sample = participants?.[0]?.units?.[0]?.character_id || '';
      const m = /^TFT(\d+)_/.exec(sample);
      if (m && Number(m[1]) !== currentSet) { agg.matchesSkipped++; return false; }
    }
  }

  agg.matchesAnalyzed++;
  agg.participantsByBucket.set(
    tierBucket,
    (agg.participantsByBucket.get(tierBucket) || 0) + participants.length,
  );

  // Detect whether this match has at least one pro participant. If yes,
  // we'll write every per-participant aggregation TWICE — once into the
  // normal tierBucket and once into the synthetic 'pro_pool' bucket. This
  // gives us pro-only Avg/Top4/Pick rates without a parallel schema —
  // tft-supabase-reader just treats pro_pool as another bucket name.
  const hasPro = proPuuids && proPuuids.size > 0 && participants.some(p => p.puuid && proPuuids.has(p.puuid));
  if (hasPro) {
    agg.participantsByBucket.set(
      'pro_pool',
      (agg.participantsByBucket.get('pro_pool') || 0) + participants.length,
    );
  }
  // Bucket-list each aggregation writes to. We loop over this instead of
  // duplicating the inner aggregation code.
  const buckets = hasPro ? [tierBucket, 'pro_pool'] : [tierBucket];

  // We aggregate every participant of the match (not just focusPuuid). The
  // tier-bucket attribution uses the focus player's tier — that's how
  // metatft / tactics.tools attribute games too: a match shows up under the
  // bucket of the player whose lobby it represents.

  // Pre-classify each participant's comp for the comp + pair aggregations.
  const compClass = participants.map(p => classifyComp(p, { currentSet }));
  // Mit Katalog (opts.catalog) bestimmt er Comp-Zeile, Paare, Duelle und
  // „umkaempft“; die klassische Einteilung bleibt fuer den Schaden-Atlas und
  // die Schattenzaehlung (aus ihr wird der naechste Katalog gebaut).
  const catalog = opts.catalog ?? null;
  // Helden umlegen nur in Fassung 1; Fassung 2 hat die Helden-Spalte im Fingerabdruck.
  const heroes = catalog && opts.heroes === true && catalog.version !== CLUSTER_RULES.version ? heroSetup(catalog, currentSet) : null;
  const rowClass = catalog ? participants.map(p => catalogRowOf(p, catalog, heroes, currentSet)) : compClass;
  if (catalog) {
    for (const c of rowClass) {
      if (c && !c.rest) continue;
      const m = c ? agg.restBoards : agg.noCompBoards;
      for (const bucket of buckets) m.set(bucket, (m.get(bucket) || 0) + 1);
    }
  }

  if (agg.classic && SHADOW_BUCKETS.has(tierBucket)) addClassicShadow(agg.classic, participants, compClass);
  // Klassische Cluster je Rang (0107), an klassischen UND Katalog-Tagen:
  // Rang des Matches plus pro_pool, ohne iron (wie die Schattenzaehlung).
  if (agg.classicBucket && SHADOW_BUCKETS.has(tierBucket)) addClassicBucket(agg.classicBucket, buckets, participants, compClass);

  // W4-B: count cluster_key occurrences in this lobby so we can attribute a
  // contested-level (1 / 2 / 3+) to every participant when we hit the comp
  // bucket below. Done once per match, lookups are O(1) inside the loop.
  const clusterCounts = new Map();
  for (const c of rowClass) {
    if (!c?.clusterKey) continue;
    clusterCounts.set(sameCompKey(c), (clusterCounts.get(sameCompKey(c)) || 0) + 1);
  }

  for (let pIdx = 0; pIdx < participants.length; pIdx++) {
    const p = participants[pIdx];
    const compInfo = compClass[pIdx];
    const rowInfo = rowClass[pIdx];
    const placement = p.placement ?? 9;
    const top4 = placement <= 4;
    const top1 = placement === 1;

    // Damage-Atlas: attribute participant.total_damage_to_players to the
    // inferred carry (unit with most items; ties: higher star then higher
    // cost). compInfo.carryUnit already encodes this exact rule from
    // classifyComp; fall back to a fresh ranking when classifyComp returned
    // null (e.g. early surrender with no activated trait).
    const totalDmg = Number(p.total_damage_to_players ?? 0);
    let carryUnit = null;
    if (totalDmg > 0) {
      if (compInfo) {
        carryUnit = (p.units || []).find(u => u.character_id === compInfo.carryUnit) || null;
      } else if ((p.units || []).length > 0) {
        const ranked = [...p.units].sort((a, b) => {
          const ai = (a.itemNames || []).length;
          const bi = (b.itemNames || []).length;
          if (bi !== ai) return bi - ai;
          if ((b.tier ?? 1) !== (a.tier ?? 1)) return (b.tier ?? 1) - (a.tier ?? 1);
          return (b.rarity ?? 0) - (a.rarity ?? 0);
        });
        carryUnit = ranked[0] || null;
      }
    }

    // Per unit — writes to every bucket in `buckets` (tierBucket + optionally
    // 'pro_pool'). The inner loop is identical; we just reach into the
    // bucket-level map per iteration.
    for (const u of p.units || []) {
      const cid = u.character_id;
      if (!cid) continue;
      const unitBuckets = getOrCreate(agg.byUnit, cid, () => new Map());
      for (const bucket of buckets) {
        const ub = getOrCreate(unitBuckets, bucket, newUnitBucket);
        ub.games++;
        ub.sumPlacement += placement;
        if (top4) ub.top4++;
        if (top1) ub.top1++;

        const items = Array.isArray(u.itemNames) ? u.itemNames : [];
        const starTier = String(u.tier ?? 1);
        ub.starGames.set(starTier, (ub.starGames.get(starTier) || 0) + 1);
        let starItems = null;
        const seenItem = new Set();
        for (const it of items) {
          if (!it || seenItem.has(it)) continue;
          seenItem.add(it);
          // Global (all stars)
          const ie = getOrCreate(ub.items, it, () => ({ games: 0, top4: 0, sumPlacement: 0 }));
          ie.games++;
          ie.sumPlacement += placement;
          if (top4) ie.top4++;
          // Per star-tier
          if (!starItems) {
            starItems = ub.itemsByTier.get(starTier);
            if (!starItems) { starItems = new Map(); ub.itemsByTier.set(starTier, starItems); }
          }
          const ie2 = getOrCreate(starItems, it, () => ({ games: 0, top4: 0, sumPlacement: 0 }));
          ie2.games++;
          ie2.sumPlacement += placement;
          if (top4) ie2.top4++;
        }
        const thiefsCopy = items.some(it => THIEFS_GLOVES_RE.test(it || ''));
        if (!thiefsCopy) {
          for (const it of seenItem) {
            if (!extraKindOf(it)) continue;
            const xe = getOrCreate(ub.extras, it, () => ({ games: 0, top4: 0, sumPlacement: 0 }));
            xe.games++;
            xe.sumPlacement += placement;
            if (top4) xe.top4++;
          }
        }
        if (items.length >= 3) {
          const sorted = [...items].sort();
          const key = sorted.join('|');
          // Global
          const se = getOrCreate(ub.itemSets, key, () => ({ items: sorted, games: 0, top4: 0, sumPlacement: 0 }));
          se.games++;
          se.sumPlacement += placement;
          if (top4) se.top4++;
          // Per star-tier
          let starSets = ub.itemSetsByTier.get(starTier);
          if (!starSets) { starSets = new Map(); ub.itemSetsByTier.set(starTier, starSets); }
          const se2 = getOrCreate(starSets, key, () => ({ items: sorted, games: 0, top4: 0, sumPlacement: 0 }));
          se2.games++;
          se2.sumPlacement += placement;
          if (top4) se2.top4++;
        }

        // Damage-Atlas: only attribute when THIS unit IS the participant's
        // carry. itemCount caps at 3 (Match-V1 allows ≤3 items per unit).
        if (carryUnit && carryUnit.character_id === cid && totalDmg > 0) {
          const carryItemCount = String(Math.min(3, (carryUnit.itemNames || []).length));
          let tierMap = ub.carryDamage.get(starTier);
          if (!tierMap) { tierMap = new Map(); ub.carryDamage.set(starTier, tierMap); }
          let arr = tierMap.get(carryItemCount);
          if (!arr) { arr = []; tierMap.set(carryItemCount, arr); }
          arr.push(totalDmg);
          // Parallel carry-performance bin (placement/top4/top1) for the same carry.
          let perfTier = ub.carryPerf.get(starTier);
          if (!perfTier) { perfTier = new Map(); ub.carryPerf.set(starTier, perfTier); }
          let pe = perfTier.get(carryItemCount);
          if (!pe) { pe = { games: 0, sumPlacement: 0, top4: 0, top1: 0 }; perfTier.set(carryItemCount, pe); }
          pe.games++; pe.sumPlacement += placement; if (top4) pe.top4++; if (top1) pe.top1++;
        }
        // Item-Plaetze: Stelle in itemNames am Spielende (siehe newUnitBucket).
        if (items.length > 0 && !thiefsCopy) {
          let slotMap = ub.itemSlotOrderByTier.get(starTier);
          if (!slotMap) { slotMap = new Map(); ub.itemSlotOrderByTier.set(starTier, slotMap); }
          for (let si = 0; si < Math.min(3, items.length); si++) {
            const it = items[si];
            if (!it) continue;
            const slotKey = String(si);
            let slotEntry = slotMap.get(slotKey);
            if (!slotEntry) { slotEntry = new Map(); slotMap.set(slotKey, slotEntry); }
            slotEntry.set(it, (slotEntry.get(it) || 0) + 1);
          }
        }
      }

      // byItem reverse index — same dual-bucket pattern
      const items2 = Array.isArray(u.itemNames) ? u.itemNames : [];
      const seenItem2 = new Set();
      for (const it of items2) {
        if (!it || seenItem2.has(it)) continue;
        seenItem2.add(it);
        const itemBuckets = getOrCreate(agg.byItem, it, () => new Map());
        for (const bucket of buckets) {
          const ib = getOrCreate(itemBuckets, bucket, newItemBucket);
          ib.games++;
          ib.sumPlacement += placement;
          if (top4) ib.top4++;
          if (placement === 1) ib.top1++;
          // Per-carrier outcomes — we already had games + sumPlacement, top4/
          // top1 now too so the item-detail page can show "Avg-Place + T4% +
          // T1% per Top-Carrier" instead of just games-count. Pre-existing
          // snapshots stay valid (writers/readers default-zero when absent).
          const userEntry = getOrCreate(ib.users, cid, () => ({ games: 0, sumPlacement: 0, top4: 0, top1: 0 }));
          userEntry.games++;
          userEntry.sumPlacement += placement;
          if (top4) userEntry.top4++;
          if (placement === 1) userEntry.top1++;
        }
      }
    }

    // Per augment — slot index = position in the augments array
    const augments = Array.isArray(p.augments) ? p.augments : [];
    for (let i = 0; i < augments.length; i++) {
      const apiName = augments[i];
      if (!apiName) continue;
      const slotKey = String(i);
      const slotBuckets = getOrCreate(
        getOrCreate(agg.byAugment, apiName, () => new Map()),
        slotKey,
        () => new Map(),
      );
      for (const bucket of buckets) {
        const ab = getOrCreate(slotBuckets, bucket, newAugmentBucket);
        ab.games++;
        ab.sumPlacement += placement;
        if (top4) ab.top4++;
      }
    }

    // Per trait — only when activated (style > 0)
    for (const t of p.traits || []) {
      if (!t.name || (t.style ?? 0) === 0) continue;
      const activation = String(t.tier_current ?? 0);
      const actBuckets = getOrCreate(
        getOrCreate(agg.byTrait, t.name, () => new Map()),
        activation,
        () => new Map(),
      );
      for (const bucket of buckets) {
        const tb = getOrCreate(actBuckets, bucket, newTraitBucket);
        tb.games++;
        tb.sumPlacement += placement;
        if (top4) tb.top4++;
      }
      // Per ACTUAL unit count (num_units) — "does overcapping help?". Same
      // dual-bucket pattern, keyed by the real unit count rather than the
      // activated breakpoint (tier_current). num_units lives on the raw trait
      // object and was previously unused by any aggregation.
      const numUnits = Number(t.num_units ?? 0);
      if (numUnits > 0) {
        const ucBuckets = getOrCreate(
          getOrCreate(agg.byTraitUnitCount, t.name, () => new Map()),
          String(numUnits),
          () => new Map(),
        );
        for (const bucket of buckets) {
          const tb = getOrCreate(ucBuckets, bucket, newTraitBucket);
          tb.games++;
          tb.sumPlacement += placement;
          if (top4) tb.top4++;
        }
      }
    }

    // Per comp cluster — same dual-bucket pattern. typicalUnits / augments /
    // carryItems Maps live on each bucket entry; they accumulate independently.
    if (rowInfo) {
      const compBuckets = getOrCreate(agg.byComp, rowInfo.clusterKey, () => new Map());
      // Nur echte Platzierungen 1-8; pro_pool doppelt Tier-Spiele und bleibt
      // aus der Outcome-Tabelle raus.
      const outcomeInput = placement >= 1 && placement <= 8 ? readOutcomeInput(p) : null;
      // Perfekt getroffen: null = nicht bewertbar (klassisch oder Comp ohne
      // Reroll-Satz und Zielstufe), sonst true/false. Ein unfertiges Brett ist
      // nie perfekt, zaehlt aber als bewertetes Spiel.
      let perfect = null;
      if (rowInfo.comp && perfectEvaluable(rowInfo.comp)) {
        const stars = new Map();
        for (const u of p.units || []) {
          if (!isPlayableUnitId(u.character_id)) continue;
          stars.set(u.character_id, Math.max(stars.get(u.character_id) || 0, Number(u.tier ?? 0)));
        }
        perfect = !rowInfo.rest && isPerfect(stars, Number(p.level ?? 0), rowInfo.comp);
      }
      for (const bucket of buckets) {
        const cb = getOrCreate(compBuckets, bucket, newCompBucket);
        if (outcomeInput && bucket !== 'pro_pool') addOutcome(cb, outcomeInput, placement, top4, top1);
        if (perfect != null) {
          cb.perfectN++;
          if (perfect) {
            cb.perfectGames++;
            cb.perfectSum += placement;
            if (top4) cb.perfectTop4++;
            if (top1) cb.perfectTop1++;
          }
        }
        cb.games++;
        cb.sumPlacement += placement;
        cb.sumLevel += Number(p.level ?? 0);
        cb.sumLastRound += Number(p.last_round ?? 0);
        if (top4) cb.top4++;
        if (top1) cb.top1++;
        // Per-participant Unit-Aggregation. Wir tracken (a) `count` =
        // Σ Vorkommen (kann bei Two-Tanky-Spielen >1 pro Participant sein —
        // wenn Two-Tanky 2× Samira spawnt, taucht Samira 2× im `units[]`
        // dieses Participants auf), (b) `gamesWithUnit` = Σ Participants
        // die diese Unit überhaupt haben (1 pro Participant), (c) `dupGames`
        // = Σ Participants die diese Unit MIND. 2× haben. Daraus rechnen
        // wir später eine `multiplicity`-Rate für die UI — wenn Samira in
        // einer Comp im Schnitt 1.6× pro Participant dabei ist, weiß der
        // Spieler dass die Two-Tanky-Variante das ist.
        //
        // Bard-Followers (`tft17_bardfollower` lowercase prefix) NICHT
        // dup-counten — die sind 4× pro Comp Standard (Bard-Summons), nicht
        // augment-getrieben. Sample-Probe data-skeptic 2026-06-20.
        const unitCountThisParticipant = new Map();
        // Hoechste Sternstufe dieser Unit bei diesem Participant. Steht bei
        // Doppel-Units 2x im Payload; fuer „auf 3 Sternen gespielt" zaehlt die
        // hoehere. Speisen tut das ue.star3Games unten.
        const unitStarThisParticipant = new Map();
        // Items je Unit bei diesem Participant, ueber Doppel-Units vereinigt:
        // gezaehlt wird ein Item einmal pro Spiel, nicht pro Kopie (sonst
        // zaehlt eine Two-Tanky-Unit ihre Items doppelt).
        const unitItemsThisParticipant = new Map();
        for (const u of p.units || []) {
          if (!u.character_id) continue;
          unitCountThisParticipant.set(u.character_id, (unitCountThisParticipant.get(u.character_id) || 0) + 1);
          unitStarThisParticipant.set(
            u.character_id,
            Math.max(unitStarThisParticipant.get(u.character_id) || 0, Number(u.tier ?? 0)),
          );
          const ue = getOrCreate(cb.typicalUnits, u.character_id, () => ({
            count: 0,
            gamesWithUnit: 0,
            gamesWithOutcome: 0, // Σ gamesWithUnit der Rows die Outcome-Felder schreiben (= Win-Rate-Nenner)
            dupGames: 0,
            star3Games: 0,           // # Participants die diese Unit auf 3★ (oder hoeher) hatten
            carryItemGames: 0,       // alt: Kopien mit Schadens-Item (ohne HoJ/EoN), pro Kopie
            carryItemGamesAll: 0,    // Spiele mit mind. einem Carry-Item inkl. HoJ/EoN, 1x pro Spiel
            tankItemGames: 0,        // Σ verschiedene Tank-Items je Spiel
            sumPlacement: 0,         // Σ placement der Participants die diese Unit hatten
            top4: 0,                 // # Participants mit Unit die Top-4 erreichten
            top1: 0,                 // # Participants mit Unit die Top-1 erreichten
            items: new Map(),        // apiName -> games-on-this-unit-in-this-comp
          }));
          ue.count++;
          const items = Array.isArray(u.itemNames) ? u.itemNames : [];
          if (items.some(it => damageItems.has(it))) ue.carryItemGames++;
          const seen = getOrCreate(unitItemsThisParticipant, u.character_id, () => new Set());
          for (const it of items) if (it) seen.add(it);
        }
        for (const [cid, seen] of unitItemsThisParticipant) {
          const ue = cb.typicalUnits.get(cid);
          if (!ue) continue;
          let hasCarry = false;
          for (const it of seen) {
            ue.items.set(it, (ue.items.get(it) || 0) + 1);
            if (roleCarryItems.has(it)) hasCarry = true;
            else if (roleTankItems.has(it)) ue.tankItemGames++;
          }
          if (hasCarry) ue.carryItemGamesAll++;
        }
        // Pro Participant Pro Unit: gamesWithUnit++ und dupGames++ wenn 2×.
        // Hier 2× iteration weil wir erst alle Vorkommen sehen müssen bevor
        // wir den Duplikat-Marker setzen können.
        for (const [cid, n] of unitCountThisParticipant) {
          if (!isPlayableUnitId(cid)) continue;
          const ue = cb.typicalUnits.get(cid);
          if (!ue) continue;
          ue.gamesWithUnit++;
          if (n >= 2) ue.dupGames++;
          if ((unitStarThisParticipant.get(cid) || 0) >= 3) ue.star3Games++;
          // Per-Unit Outcome (Flex-Units, Detail-Page): Σ placement / top1 / top4
          // der Participants die diese Unit hatten. gamesWithOutcome ist
          // der Nenner — er bleibt im Lock-Step mit den Outcome-Sums damit
          // ältere JSONB-Rows ohne diese Felder beim Merge sauber „nicht-
          // gezählt" werden (top1=0 / gamesWithOutcome=0 → UI graut aus,
          // statt einer 0-verzerrten Win-Rate).
          ue.gamesWithOutcome++;
          ue.sumPlacement += placement;
          if (top4) ue.top4++;
          if (top1) ue.top1++;
        }
        const augs = Array.isArray(p.augments) ? p.augments : [];
        for (const a of augs) {
          if (!a) continue;
          const ae = getOrCreate(cb.typicalAugments, a, () => ({ count: 0, sumPlacement: 0 }));
          ae.count++;
          ae.sumPlacement += placement;
        }
        if (rowInfo.carryItems.length === 3) {
          const ckey = rowInfo.carryItems.join('|');
          cb.carryItems.set(ckey, (cb.carryItems.get(ckey) || 0) + 1);
        }
        // Death-round histogram. Skip round 0 (sentinel for no-data).
        const lr = Number(p.last_round ?? 0);
        if (lr > 0) {
          const key = String(lr);
          const re = getOrCreate(cb.lastRoundDist, key, () => ({ games: 0, top4: 0 }));
          re.games++;
          if (top4) re.top4++;
        }
        // Aggro-Index input
        cb.sumPlayersEliminated += Number(p.players_eliminated ?? 0);
        // Comp-Eco input: Σ gold_left → avgGoldLeft = sum/games (economy profile)
        cb.sumGoldLeft += Number(p.gold_left ?? 0);
        // W3-A: Carry-Star outcome — find the unit instance matching compInfo's
        // carry (deterministic by classifyComp's item-count/tier ranking) and
        // record its star with the placement. Falls through to '0' when the
        // carry can't be located (defensive — shouldn't happen since classifyComp
        // returned compInfo from the same units list).
        {
          const cu = (p.units || []).find(u => u.character_id === rowInfo.carryUnit);
          const carryStar = cu?.tier ?? 0;
          if (carryStar > 0) {
            const csKey = String(carryStar);
            const cse = getOrCreate(cb.carryStarOutcome, csKey, () => ({
              games: 0, sumPlacement: 0, top4: 0, top1: 0,
            }));
            cse.games++;
            cse.sumPlacement += placement;
            if (top4) cse.top4++;
            if (top1) cse.top1++;
          }
        }
        // W4-B: Contested-level bucket. clusterCounts was filled before this
        // loop, so reading it here is O(1). Cap at 3 so the UI never has to
        // deal with a long tail of "5-contested" outliers.
        {
          const contested = Math.min(3, clusterCounts.get(sameCompKey(rowInfo)) || 1);
          const ckey = String(contested);
          const ce = getOrCreate(cb.contestedDist, ckey, () => ({
            games: 0, sumPlacement: 0, top4: 0, top1: 0,
          }));
          ce.games++;
          ce.sumPlacement += placement;
          if (top4) ce.top4++;
          if (top1) ce.top1++;
        }
        // Leveling-tempo input: per-final-level histogram + parallel last_round
        // accumulator. Skip if level is missing/0 (early surrender row).
        const finalLevel = Number(p.level ?? 0);
        if (finalLevel > 0) {
          const lkey = String(finalLevel);
          const le = getOrCreate(cb.levelDist, lkey, () => ({ games: 0, sumLastRound: 0 }));
          le.games++;
          le.sumLastRound += lr;
        }
      }
    }
  }

  // Per-match pair tracking — head-to-head between every pair of comps in
  // the lobby (8 players → up to 28 pairs). Used downstream for counter
  // edges. Sorted-key ensures (A,B) and (B,A) collapse.
  for (let i = 0; i < participants.length; i++) {
    const a = rowClass[i];
    if (!a) continue;
    const aPlace = participants[i].placement ?? 9;
    for (let j = i + 1; j < participants.length; j++) {
      const b = rowClass[j];
      if (!b || sameCompKey(a) === sameCompKey(b)) continue;
      const sorted = [a.clusterKey, b.clusterKey].sort();
      const key = sorted.join('||');
      const bPlace = participants[j].placement ?? 9;
      const entry = getOrCreate(agg.byCompPair, key, () => ({ a: sorted[0], b: sorted[1], games: 0, aBetter: 0 }));
      entry.games++;
      const aIsFirst = sorted[0] === a.clusterKey;
      const aWon = aPlace < bPlace;
      if (aIsFirst ? aWon : !aWon) entry.aBetter++;
    }
  }

  // Duelle je Familie, nur im Rang des Matches (pro_pool nicht: doppelt gezaehlt).
  if (agg.byFamilyPair) {
    addFamilyPairs(agg.byFamilyPair, tierBucket,
      rowClass.map(c => c?.clusterKey ?? null), participants.map(p => p.placement));
  }

  return true;
}

// Schattenzaehlung: klassische Familie je Brett, Raenge zusammengelegt. Units
// je Spiel einmal (g) und ob auf 3★ oder hoeher (s3, hoechster Stern bei
// Doppel-Units) — dieselbe Zaehlung wie gamesWithUnit/star3Games, aus denen
// der Katalog bisher gebaut wurde. Top-4-Bretter je Spielerstufe → Zielstufe.
function addClassicShadow(map, participants, compClass) {
  for (let i = 0; i < participants.length; i++) {
    const c = compClass[i];
    if (!c?.clusterKey) continue;
    const fam = familyKeyFromCluster(c.clusterKey);
    if (!fam) continue;
    const p = participants[i];
    const placement = p.placement ?? 9;
    let e = map.get(fam);
    if (!e) {
      e = { games: 0, sumPlacement: 0, top4: 0, units: new Map(), top4ByLevel: new Map() };
      map.set(fam, e);
    }
    e.games++;
    e.sumPlacement += placement;
    const stars = new Map();
    for (const u of p.units || []) {
      if (!isPlayableUnitId(u.character_id)) continue;
      stars.set(u.character_id, Math.max(stars.get(u.character_id) || 0, Number(u.tier ?? 0)));
    }
    for (const [cid, star] of stars) {
      let ue = e.units.get(cid);
      if (!ue) { ue = { g: 0, s3: 0 }; e.units.set(cid, ue); }
      ue.g++;
      if (star >= 3) ue.s3++;
    }
    if (placement <= 4) {
      e.top4++;
      const lvl = Number(p.level ?? 0);
      if (lvl > 0) e.top4ByLevel.set(lvl, (e.top4ByLevel.get(lvl) || 0) + 1);
    }
  }
}

// Zeilen fuer tft_daily_comp_classic: Familien ab 2 Spielen, Top 20 Units.
export function classicShadowRows(map) {
  const rows = [];
  for (const [fam, e] of map || []) {
    if (e.games < SHADOW_MIN_GAMES) continue;
    const units = {};
    [...e.units.entries()]
      .sort((a, b) => b[1].g - a[1].g || (a[0] < b[0] ? -1 : 1))
      .slice(0, SHADOW_UNITS)
      .forEach(([cid, u]) => { units[cid] = [u.g, u.s3]; });
    rows.push({ family: fam, games: e.games, sumPlacement: e.sumPlacement, top4: e.top4, units, top4ByLevel: Object.fromEntries(e.top4ByLevel) });
  }
  return rows.sort((a, b) => (a.family < b.family ? -1 : 1));
}

// Klassische Cluster je Rang (tft_daily_comp_classic_bucket, 0107): dieselbe
// Einteilung wie die Comp-Zeilen ohne Katalog (classifyComp, Schluessel
// `<trait>@<level>_<carry>~<aug>`), je Brett einmal in jedem Rang der Liste
// (Rang des Matches, bei Pro-Lobbys zusaetzlich pro_pool).
function addClassicBucket(map, buckets, participants, compClass) {
  for (let i = 0; i < participants.length; i++) {
    const key = compClass[i]?.clusterKey;
    if (!key) continue;
    const placement = participants[i].placement ?? 9;
    for (const bucket of buckets) {
      const id = `${bucket}\0${key}`;
      let e = map.get(id);
      if (!e) {
        e = { bucket, clusterKey: key, games: 0, sumPlacement: 0, top4: 0, top1: 0 };
        map.set(id, e);
      }
      e.games++;
      e.sumPlacement += placement;
      if (placement <= 4) e.top4++;
      if (placement === 1) e.top1++;
    }
  }
}

// Zeilen fuer tft_daily_comp_classic_bucket: Cluster ab 2 Spielen je Rang
// (Schwelle wie die Schattenzaehlung), sortiert fuer stabile Pakete.
export function classicBucketRows(map) {
  const rows = [];
  for (const e of (map || new Map()).values()) {
    if (e.games < SHADOW_MIN_GAMES) continue;
    rows.push({ bucket: e.bucket, clusterKey: e.clusterKey, games: e.games, sumPlacement: e.sumPlacement, top4: e.top4, top1: e.top1 });
  }
  return rows.sort((a, b) => (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : a.clusterKey < b.clusterKey ? -1 : a.clusterKey > b.clusterKey ? 1 : 0));
}

// Comp-Duelle je Familie und Rang (Tabelle tft_daily_comp_matchups, 0092).
// Ein Vergleich je Spielerpaar mit verschiedener Familie (<trait>__<carry>,
// wie familyKeyForMerge) — spielen zwei Spieler A und einer B, sind das zwei
// Vergleiche. Zwei Varianten derselben Familie zaehlen nicht. Keine
// Mindestzahl und keine Auswahl nach Ergebnis: die alte Paar-Liste
// (byCompPair, finalize) verlor so die ausgeglichenen Paare.
export function addFamilyPairs(map, bucket, clusterKeys, placements) {
  const fams = clusterKeys.map(k => (k ? familyKeyFromCluster(k) : null));
  for (let i = 0; i < fams.length; i++) {
    const fa = fams[i];
    if (!fa) continue;
    for (let j = i + 1; j < fams.length; j++) {
      const fb = fams[j];
      if (!fb || fa === fb) continue;
      const lo = fa < fb ? fa : fb;
      const hi = fa < fb ? fb : fa;
      const key = `${bucket}\u0000${lo}\u0000${hi}`;
      let e = map.get(key);
      if (!e) {
        e = { bucket, a: lo, b: hi, games: 0, aBetter: 0, bBetter: 0 };
        map.set(key, e);
      }
      e.games++;
      const pi = placements[i] ?? 9;
      const pj = placements[j] ?? 9;
      const loPlace = fa === lo ? pi : pj;
      const hiPlace = fa === lo ? pj : pi;
      if (loPlace < hiPlace) e.aBetter++;
      else if (hiPlace < loPlace) e.bBetter++;
    }
  }
}

// Beide Richtungen je Paar: „alle Gegner von X" ist dann ein Indexbereich.
export function familyPairRows(map) {
  const rows = [];
  for (const e of map.values()) {
    rows.push({ bucket: e.bucket, comp: e.a, opp: e.b, games: e.games, better: e.aBetter });
    rows.push({ bucket: e.bucket, comp: e.b, opp: e.a, games: e.games, better: e.bBetter });
  }
  return rows;
}

// Roll up per-tier buckets into "all" and "master_plus" so the frontend can
// pick a slice without re-aggregating. Pure summation — averages computed at
// emit-time from the rolled sums.
function rollUp(perBucket) {
  // 'all' aggregates only the base tier buckets — pro_pool is a parallel
  // dimension (it's already a duplicate of tier-bucket games for matches
  // with pro participants), so summing it into 'all' would double-count.
  const baseEntries = TIER_BUCKETS.map(b => perBucket.get(b)).filter(Boolean);
  const all = mergeBuckets(baseEntries);
  const masterPlus = mergeBuckets(APEX_BUCKETS.map(b => perBucket.get(b)).filter(Boolean));
  if (all) perBucket.set('all', all);
  if (masterPlus) perBucket.set('master_plus', masterPlus);
}

// Recursively merge a list of Maps. Numeric values are summed, nested Maps
// recursed into, arrays concatenated (carryDamage leaves), plain objects
// deep-merged via mergeBuckets. Used for the Map<tier, Map<...>> shapes
// introduced by itemsByTier / itemSetsByTier / carryDamage.
function mergeMaps(list) {
  const out = new Map();
  for (const m of list) {
    if (!(m instanceof Map)) continue;
    for (const [k, v] of m) {
      const existing = out.get(k);
      if (typeof v === 'number') {
        out.set(k, (existing || 0) + v);
      } else if (Array.isArray(v)) {
        out.set(k, existing ? existing.concat(v) : v.slice());
      } else if (v instanceof Map) {
        out.set(k, mergeMaps(existing ? [existing, v] : [v]));
      } else {
        out.set(k, mergeBuckets(existing ? [existing, v] : [v]));
      }
    }
  }
  return out;
}

function mergeBuckets(list) {
  if (list.length === 0) return null;
  // Generic merge: numeric fields summed, Maps merged element-wise.
  const out = {};
  for (const src of list) {
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === 'number') out[k] = (out[k] || 0) + v;
      else if (v instanceof Map) {
        if (!out[k]) out[k] = new Map();
        for (const [kk, vv] of v) {
          // Map values can be primitives (typicalUnits stores number counts),
          // nested Maps (itemsByTier[tier] -> Map<item, obj>), or plain
          // sub-objects (item entries store {games, sumPlacement, …}).
          if (typeof vv === 'number') {
            out[k].set(kk, ((out[k].get(kk) || 0)) + vv);
          } else if (vv instanceof Map) {
            const existing = out[k].get(kk);
            out[k].set(kk, mergeMaps(existing ? [existing, vv] : [vv]));
          } else {
            const existing = out[k].get(kk);
            if (!existing) out[k].set(kk, mergeBuckets([vv]));
            else out[k].set(kk, mergeBuckets([existing, vv]));
          }
        }
      } else if (Array.isArray(v)) {
        out[k] = v;  // e.g. items: [a,b,c]
      }
    }
  }
  return out;
}

// Pick the value at percentile `p` (0..1) from a pre-sorted ascending array.
// Returns null for an empty array. Uses the nearest-rank method which is
// stable for small samples and doesn't interpolate (rounded damage values
// read cleaner in the UI).
function percentile(sortedAsc, p) {
  if (!sortedAsc || sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.floor((sortedAsc.length - 1) * p));
  return sortedAsc[idx];
}

// Item-Bloecke der Detailseite fuer die DB (0096, tft_daily_unit_builds).
// Je Liste: die ersten BUILD_KEEP_TOP immer, danach nur Eintraege ab
// max(2, 1 % der Spiele) — sonst verzerrt eine feste Kappe je Tag die Summen
// ueber mehrere Tage (data-skeptic 15.10.). Arrays statt Objekte (~20 % kleiner).
const BUILD_KEEP_TOP = 5;
const BUILD_CAPS = { sets: 15, tierItems: 12, tierSets: 8, slotItems: 6 };

const byGamesThenKey = (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

function keepEntries(rows, games, cap) {
  const min = Math.max(2, Math.ceil(games * 0.01));
  return rows.sort(byGamesThenKey).filter((r, i) => i < BUILD_KEEP_TOP || r[1] >= min).slice(0, cap);
}

const setRows = setMap => [...setMap.entries()].map(([key, s]) => [key, s.games, s.top4, s.sumPlacement]);

export function persistBuilds(b) {
  const stars = {};
  if (b.starGames instanceof Map) for (const [tier, n] of b.starGames) stars[tier] = n;
  const tierGames = tier => stars[tier] ?? b.games;
  const itemsByTier = {};
  if (b.itemsByTier instanceof Map) {
    for (const [tier, itemMap] of b.itemsByTier) {
      if (!(itemMap instanceof Map)) continue;
      const rows = [...itemMap.entries()]
        .filter(([item]) => isPersistableFinishedItem(item))
        .map(([item, e]) => [item, e.games, e.top4, e.sumPlacement]);
      const kept = keepEntries(rows, tierGames(tier), BUILD_CAPS.tierItems);
      if (kept.length > 0) itemsByTier[tier] = kept;
    }
  }
  const setsByTier = {};
  if (b.itemSetsByTier instanceof Map) {
    for (const [tier, setMap] of b.itemSetsByTier) {
      if (!(setMap instanceof Map)) continue;
      const kept = keepEntries(setRows(setMap), tierGames(tier), BUILD_CAPS.tierSets);
      if (kept.length > 0) setsByTier[tier] = kept;
    }
  }
  const slotsByTier = {};
  if (b.itemSlotOrderByTier instanceof Map) {
    for (const [tier, slotMap] of b.itemSlotOrderByTier) {
      if (!(slotMap instanceof Map)) continue;
      const perSlot = {};
      for (const [slotIdx, itemMap] of slotMap) {
        if (!(itemMap instanceof Map) || itemMap.size === 0) continue;
        // Summe VOR der Kappung: Nenner der Prozentwerte = alle Kopien.
        let total = 0;
        for (const n of itemMap.values()) total += n;
        perSlot[slotIdx] = [total, keepEntries([...itemMap.entries()], total, BUILD_CAPS.slotItems)];
      }
      if (Object.keys(perSlot).length > 0) slotsByTier[tier] = perSlot;
    }
  }
  return {
    stars,
    sets: b.itemSets instanceof Map ? keepEntries(setRows(b.itemSets), b.games, BUILD_CAPS.sets) : [],
    itemsByTier, setsByTier, slotsByTier,
  };
}

// Artefakte + Embleme fuer die DB (0097, tft_daily_unit_extras):
// [[item, games, top4, sumPlacement], …]. Ohne Kappe und ohne Mindestwert —
// Set 18 hat ~50 solche Items, und die Lesefunktion summiert ueber Tage.
export function persistExtras(b) {
  if (!(b.extras instanceof Map)) return [];
  return [...b.extras.entries()]
    .map(([item, e]) => [item, e.games, e.top4, e.sumPlacement])
    .sort(byGamesThenKey);
}

// Mindestspiele beim Speichern. Jedes Spiel zaehlt (User 02.12.2026): eine
// Mindestzahl entscheidet nur ueber die ANZEIGE, nie ueber eine Summe. Gilt fuer
// Nachtlauf, Stuecke, Nachzaehlen und den Vergleich der Stuecke gemeinsam.
export const SAVE_MIN_GAMES = Object.freeze({ minUnitGames: 1, minItemGames: 1, minAugmentGames: 1 });
// Comp-Zeilen: mit Katalog ab dem ersten Spiel. Klassisch ab 3 — ab 1 waeren es
// rund dreimal so viele Zeilen, und klassische Tage werden nachgezaehlt.
export const compMinGames = catalog => (catalog ? 1 : 3);

export function finalize(agg, opts = {}) {
  const minUnitGames = opts.minUnitGames ?? 5;
  const minItemGames = opts.minItemGames ?? 5;
  const minAugmentGames = opts.minAugmentGames ?? 5;
  const minCompGames = opts.minCompGames ?? 8;
  const minPairGames = opts.minPairGames ?? 10;

  // 1) Roll up tier buckets to derive "all" and "master_plus".
  for (const buckets of agg.byUnit.values())     rollUp(buckets);
  for (const buckets of agg.byItem.values())     rollUp(buckets);
  for (const slotMap of agg.byAugment.values())  for (const buckets of slotMap.values()) rollUp(buckets);
  for (const actMap  of agg.byTrait.values())    for (const buckets of actMap.values())  rollUp(buckets);
  for (const ucMap   of agg.byTraitUnitCount.values()) for (const buckets of ucMap.values()) rollUp(buckets);
  for (const buckets of agg.byComp.values())     rollUp(buckets);

  // Roll up participants per bucket into 'all' and 'master_plus' so the
  // pickRate denominator works for the rolled-up roll-ups too. pro_pool
  // is excluded from 'all' for the same reason rollUp() above excludes it —
  // it duplicates already-counted participants.
  const participantsByBucket = {};
  let allP = 0;
  let mpP = 0;
  for (const [b, count] of agg.participantsByBucket) {
    participantsByBucket[b] = count;
    if (TIER_BUCKETS.includes(b)) allP += count;
    if (APEX_BUCKETS.includes(b)) mpP += count;
  }
  participantsByBucket.all = allP;
  participantsByBucket.master_plus = mpP;

  // 2) Convert Maps to plain objects + Top-N per section.
  const out = {
    matchesAnalyzed: agg.matchesAnalyzed,
    matchesSkipped: agg.matchesSkipped,
    participantsByBucket,
    // Unfertige Bretter je Rang (Rest-Regel) und Bretter ohne Comp; leer ohne Katalog.
    restBoards: Object.fromEntries(agg.restBoards || []),
    noCompBoards: Object.fromEntries(agg.noCompBoards || []),
    byUnit: {},
    byItem: {},
    byAugment: {},
    byTrait: {},
    byTraitUnitCount: {},
    byComp: {},
    compPairs: [],
    // Nur fuer die DB (Writer Block 10), nicht fuer die JSON-Datei.
    compMatchups: agg.byFamilyPair ? familyPairRows(agg.byFamilyPair) : [],
    // Nur fuer die DB (Schattentabelle 0101), nicht fuer die JSON-Datei.
    compClassic: classicShadowRows(agg.classic),
    // Nur fuer die DB (klassische Cluster je Rang, 0107), nicht fuer die JSON-Datei.
    compClassicBucket: classicBucketRows(agg.classicBucket),
  };

  for (const [cid, buckets] of agg.byUnit) {
    out.byUnit[cid] = {};
    for (const [bucket, b] of buckets) {
      if (b.games < minUnitGames) continue;
      const topItems = [...b.items.entries()]
        .map(([item, e]) => ({ item, games: e.games, top4: e.top4, sumPlacement: e.sumPlacement }))
        .sort((a, b) => b.games - a.games)
        .slice(0, 10);
      // Filtern VOR dem Kappen: 668 von 7.675 Listen haetten nach dem Filter
      // der Top 10 weniger als 6 fertige Items gehabt (gemessen 2026-09-12).
      const persistTopItems = [...b.items.entries()]
        .filter(([item]) => isPersistableFinishedItem(item))
        .map(([item, e]) => ({ item, games: e.games, top4: e.top4, sumPlacement: e.sumPlacement }))
        .sort((a, b) => b.games - a.games || (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
        .slice(0, PERSIST_TOP_ITEMS);
      const topItemSets = [...b.itemSets.values()]
        .sort((a, b) => b.games - a.games)
        .slice(0, 5)
        .map(s => ({ items: s.items, games: s.games, top4: s.top4, sumPlacement: s.sumPlacement }));
      // Per-star-tier top-N (BiS by star level). Same min-games threshold per
      // tier so we don't surface 2-game samples for 3-star carries.
      const topItemsByTier = {};
      const topItemSetsByTier = {};
      const itemsByTier = b.itemsByTier instanceof Map ? b.itemsByTier : new Map();
      const itemSetsByTier = b.itemSetsByTier instanceof Map ? b.itemSetsByTier : new Map();
      for (const [tier, itemMap] of itemsByTier) {
        if (!(itemMap instanceof Map)) continue;
        const arr = [...itemMap.entries()]
          .map(([item, e]) => ({ item, games: e.games, top4: e.top4, sumPlacement: e.sumPlacement }))
          .sort((a, b) => b.games - a.games)
          .slice(0, 10);
        if (arr.length > 0) topItemsByTier[tier] = arr;
      }
      for (const [tier, setMap] of itemSetsByTier) {
        if (!(setMap instanceof Map)) continue;
        const arr = [...setMap.values()]
          .sort((a, b) => b.games - a.games)
          .slice(0, 5)
          .map(s => ({ items: s.items, games: s.games, top4: s.top4, sumPlacement: s.sumPlacement }));
        if (arr.length > 0) topItemSetsByTier[tier] = arr;
      }
      // Damage-Atlas: percentiles per (tier, itemCount). Only emit bins with
      // ≥10 samples — anything sparser is too noisy to be useful.
      const damageByTier = {};
      const carryDamage = b.carryDamage instanceof Map ? b.carryDamage : new Map();
      const MIN_DAMAGE_SAMPLES = 10;
      for (const [tier, itemCountMap] of carryDamage) {
        if (!(itemCountMap instanceof Map)) continue;
        const perItemCount = {};
        for (const [itemCount, arr] of itemCountMap) {
          if (!Array.isArray(arr) || arr.length < MIN_DAMAGE_SAMPLES) continue;
          const sorted = [...arr].sort((a, b) => a - b);
          perItemCount[itemCount] = {
            games: sorted.length,
            p50: percentile(sorted, 0.50),
            p75: percentile(sorted, 0.75),
            p95: percentile(sorted, 0.95),
            p99: percentile(sorted, 0.99),
            max: sorted[sorted.length - 1],
          };
        }
        if (Object.keys(perItemCount).length > 0) damageByTier[tier] = perItemCount;
      }
      // Carry-Performance: avg placement + top4/top1 per (tier, itemCount) when
      // THIS unit was the carry. Emit raw sums (API computes the rates), only
      // bins with ≥20 samples — sparser is too noisy for a per-(tier,item) cell.
      const carryPlacementByTier = {};
      const carryPerf = b.carryPerf instanceof Map ? b.carryPerf : new Map();
      const MIN_CARRY_PERF_SAMPLES = 20;
      for (const [tier, itemCountMap] of carryPerf) {
        if (!(itemCountMap instanceof Map)) continue;
        const perItemCount = {};
        for (const [itemCount, e] of itemCountMap) {
          if (!e || e.games < MIN_CARRY_PERF_SAMPLES) continue;
          perItemCount[itemCount] = { games: e.games, sumPlacement: e.sumPlacement, top4: e.top4, top1: e.top1 };
        }
        if (Object.keys(perItemCount).length > 0) carryPlacementByTier[tier] = perItemCount;
      }
      // Item-Slot-Build-Order: per (tier, slotIdx), top-3 items by frequency.
      const itemSlotOrderByTier = {};
      const slotMaster = b.itemSlotOrderByTier instanceof Map ? b.itemSlotOrderByTier : new Map();
      for (const [tier, slotMap] of slotMaster) {
        if (!(slotMap instanceof Map)) continue;
        const perSlot = {};
        for (const [slotIdx, itemMap] of slotMap) {
          if (!(itemMap instanceof Map)) continue;
          perSlot[slotIdx] = [...itemMap.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([item, count]) => ({ item, count }));
        }
        if (Object.keys(perSlot).length > 0) itemSlotOrderByTier[tier] = perSlot;
      }
      out.byUnit[cid][bucket] = {
        games: b.games, sumPlacement: b.sumPlacement, top4: b.top4, top1: b.top1,
        topItems, topItemSets,
        persistTopItems, // nur fuer den DB-Writer; collect-tft-allranks laesst es aus der JSON
        persistBuilds: persistBuilds(b), // dto. (0096)
        persistExtras: persistExtras(b), // dto. (0097)
        topItemsByTier, topItemSetsByTier,
        damageByTier,
        carryPlacementByTier,
        itemSlotOrderByTier,
      };
    }
  }
  for (const [item, buckets] of agg.byItem) {
    out.byItem[item] = {};
    for (const [bucket, b] of buckets) {
      if (b.games < minItemGames) continue;
      // Top 25 je Tag (vorher 10): die Liste zeigt 8, die Item-Detailseite
      // summiert die Traeger ueber mehrere Tage (get_tft_item_carriers, 0096) —
      // mit 10 waren dort ab Rang ~3 Summen unsicher (data-skeptic 15.10.).
      const topUsers = [...b.users.entries()]
        .map(([cid, e]) => ({
          characterId: cid,
          games: e.games,
          sumPlacement: e.sumPlacement,
          top4: e.top4 || 0,
          top1: e.top1 || 0,
        }))
        .sort((a, b) => b.games - a.games || (a.characterId < b.characterId ? -1 : a.characterId > b.characterId ? 1 : 0))
        .slice(0, 25);
      out.byItem[item][bucket] = {
        games: b.games, sumPlacement: b.sumPlacement, top4: b.top4, top1: b.top1, topUsers,
      };
    }
  }
  for (const [aug, slotMap] of agg.byAugment) {
    out.byAugment[aug] = {};
    for (const [slot, buckets] of slotMap) {
      out.byAugment[aug][slot] = {};
      for (const [bucket, b] of buckets) {
        if (b.games < minAugmentGames) continue;
        out.byAugment[aug][slot][bucket] = { games: b.games, sumPlacement: b.sumPlacement, top4: b.top4 };
      }
    }
  }
  for (const [trait, actMap] of agg.byTrait) {
    out.byTrait[trait] = {};
    for (const [act, buckets] of actMap) {
      out.byTrait[trait][act] = {};
      for (const [bucket, b] of buckets) {
        if (b.games < minAugmentGames) continue;
        out.byTrait[trait][act][bucket] = { games: b.games, sumPlacement: b.sumPlacement, top4: b.top4 };
      }
    }
  }
  for (const [trait, ucMap] of agg.byTraitUnitCount) {
    out.byTraitUnitCount[trait] = {};
    for (const [nu, buckets] of ucMap) {
      out.byTraitUnitCount[trait][nu] = {};
      for (const [bucket, b] of buckets) {
        if (b.games < minAugmentGames) continue;
        out.byTraitUnitCount[trait][nu][bucket] = { games: b.games, sumPlacement: b.sumPlacement, top4: b.top4 };
      }
    }
  }

  // Comp clusters
  for (const [key, buckets] of agg.byComp) {
    const slim = {};
    // Carry-Unit aus dem clusterKey extrahieren — sie bleibt IMMER in
    // typicalUnits, auch wenn ihr Cooccurrence-Wert unter dem Threshold liegt
    // (defensiv: ein Cluster kennt seinen Carry per Definition). Suffixe:
    //   *N      → N-Star-Carry-Variante
    //   ~<slug> → comp-definierendes Augment (Two Tanky etc.)
    //   #ID     → Secondary-Damage-Carry-Variante
    // Alle werden hier abgeknippt — wir wollen die nackte PRIMARY-Carry-ID.
    const carryFromKey = (() => {
      const m = /^.+@\d+_([^#*~]+)(?:\*\d)?(?:~[A-Za-z]+)?(?:#.+)?$/.exec(key);
      return m ? m[1] : null;
    })();
    // Sekundäre Carry-Unit (aus #-Suffix) — ebenfalls immer in typicalUnits.
    const secondaryFromKey = (() => {
      const m = /#(.+)$/.exec(key);
      return m ? m[1] : null;
    })();
    for (const [bucket, b] of buckets) {
      if (b.games < minCompGames) continue;
      // Cooccurrence-Threshold (15 % ODER ≥3 Games, je nachdem was höher
      // ist): bei hohem Sample setzt die Prozent-Schranke, bei niedrigem
      // Sample die 3-Game-Untergrenze. Gesenkt von 40% (2026-06-18) damit
      // flexible Reroll-Comps (Samira *3, MF) konsistent 9 Units zeigen
      // statt nur die rigide Core (5-7). 15 % schneidet Low-Sample-Noise
      // (Position 9 mit 1-2 Games) weiterhin ab. Primary + Secondary aus
      // dem cluster_key bleiben unabhängig vom Threshold immer drin.
      // Core-Threshold: 15 % Cooccurrence ODER ≥3 Games. Gibt der Card-View
      // die rigide Core-Roster. Pro Bucket-Row schreiben wir aber bis zu 18
      // Slots — die zusätzlichen Tail-Units (5-18) füttern die Flex-Sektion
      // der Detail-Page (Schwelle dort 10 % / n≥20, Auswertung in route.ts).
      // Slice-Erhöhung kostet ~+1 KB JSONB pro Row, vernachlässigbar.
      // Kleine Zeilen (< 20 Spiele) schreiben jede Unit ab dem ersten Spiel: die
      // Leser summieren viele solcher Zeilen zu einer Comp, mit der Untergrenze 3
      // fehlten deren Units in der Summe, ihre Spiele aber nicht.
      const minUnitRow = b.games < 20 ? 1 : 3;
      const minCo = Math.max(minUnitRow, Math.floor(b.games * 0.15));
      const typicalUnits = [...b.typicalUnits.entries()]
        .filter(([cid, e]) => (e.count || 0) >= minCo || cid === carryFromKey || cid === secondaryFromKey)
        .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
        .slice(0, 9)
        .map(([cid, e]) => {
          const topItems = e.items
            ? [...e.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, UNIT_TOP_ITEMS)
                .map(([apiName, count]) => ({ apiName, count }))
            : [];
          // Multiplicity: 1 + Anteil Participants mit ≥2 dieser Unit. Range
          // 1.0 (nie dupliziert) bis 2.0 (immer 2×). Display-Schwelle ≥1.5
          // = „die Mehrheit der Spieler in dieser Comp hat 2× dieser Unit"
          // → ×2-Badge sichtbar. Min-Sample 5 sonst neutral 1.0 (Noise).
          const multiplicity = (e.gamesWithUnit || 0) >= 5
            ? 1 + ((e.dupGames || 0) / e.gamesWithUnit)
            : 1;
          return {
            characterId: cid,
            count: e.count,
            carryItemGames: e.carryItemGames || 0,
            carryItemGamesAll: e.carryItemGamesAll || 0,
            tankItemGames: e.tankItemGames || 0,
            multiplicity,
            topItems,
            // Flex-Units Outcome-Felder (Detail-Page). gamesWithOutcome
            // ist der Win-Rate-Nenner; bei alten Snapshots ohne diese Felder
            // bleibt der Wert 0 → Reader-Merge zählt sie nicht in Win-Rate
            // (verhindert Phase-1-Backfill-Verzerrung).
            gamesWithUnit: e.gamesWithUnit || 0,
            gamesWithOutcome: e.gamesWithOutcome || 0,
            sumPlacement: e.sumPlacement || 0,
            top1: e.top1 || 0,
            top4: e.top4 || 0,
            // Summe, kein Verhaeltnis: der Tages-Merge im Reader addiert
            // star3Games und gamesWithUnit getrennt und teilt erst am Ende.
            star3Games: e.star3Games || 0,
          };
        });
      // Flex-Reserve: zusätzliche Slots 10-18 (max 9 weitere) für die Detail-
      // Page-Flex-Sektion. Konsolidiert mit Core in einer Spalte (Single-Path),
      // Frontend trennt via Pickrate-Threshold. Keine Schema-Migration nötig.
      const coreIds = new Set(typicalUnits.map(u => u.characterId));
      const flexExtras = [...b.typicalUnits.entries()]
        .filter(([cid, e]) => !coreIds.has(cid) && isPlayableUnitId(cid) && (e.count || 0) >= minUnitRow)
        .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
        .slice(0, 9)
        .map(([cid, e]) => {
          const topItems = e.items
            ? [...e.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, UNIT_TOP_ITEMS)
                .map(([apiName, count]) => ({ apiName, count }))
            : [];
          const multiplicity = (e.gamesWithUnit || 0) >= 5
            ? 1 + ((e.dupGames || 0) / e.gamesWithUnit)
            : 1;
          return {
            characterId: cid,
            count: e.count,
            carryItemGames: e.carryItemGames || 0,
            carryItemGamesAll: e.carryItemGamesAll || 0,
            tankItemGames: e.tankItemGames || 0,
            multiplicity,
            topItems,
            gamesWithUnit: e.gamesWithUnit || 0,
            gamesWithOutcome: e.gamesWithOutcome || 0,
            sumPlacement: e.sumPlacement || 0,
            top1: e.top1 || 0,
            top4: e.top4 || 0,
            // Summe, kein Verhaeltnis: der Tages-Merge im Reader addiert
            // star3Games und gamesWithUnit getrennt und teilt erst am Ende.
            star3Games: e.star3Games || 0,
          };
        });
      typicalUnits.push(...flexExtras);
      const typicalAugments = [...b.typicalAugments.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 6)
        .map(([apiName, e]) => ({ apiName, count: e.count, sumPlacement: e.sumPlacement }));
      const carryItems = [...b.carryItems.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, count]) => ({ items: k.split('|'), count }));
      // Death-round histogram split into two parallel jsonb dicts (one with
      // games-per-round, one with top4-per-round). Two dicts so the
      // jsonb_agg roll-up in get_tft_comp_stats can sum each independently
      // without parsing nested objects in SQL.
      const lastRoundDist = {};
      const top4ByRound = {};
      const lrMap = b.lastRoundDist instanceof Map ? b.lastRoundDist : new Map();
      for (const [round, e] of lrMap) {
        lastRoundDist[round] = (lastRoundDist[round] || 0) + e.games;
        if (e.top4) top4ByRound[round] = (top4ByRound[round] || 0) + e.top4;
      }
      // Per-final-level histograms (Sprint 2.2 — Leveling-Tempo-Curves).
      const levelDist = {};
      const levelSumLastRound = {};
      const lvlMap = b.levelDist instanceof Map ? b.levelDist : new Map();
      for (const [lvl, e] of lvlMap) {
        levelDist[lvl] = (levelDist[lvl] || 0) + e.games;
        levelSumLastRound[lvl] = (levelSumLastRound[lvl] || 0) + e.sumLastRound;
      }
      // W3-A: Carry-Star outcome serialized as { "<star>": { games, sumPlacement, top4, top1 } }
      const carryStarDist = {};
      const csMap = b.carryStarOutcome instanceof Map ? b.carryStarOutcome : new Map();
      for (const [star, e] of csMap) {
        carryStarDist[star] = {
          games: (carryStarDist[star]?.games || 0) + e.games,
          sumPlacement: (carryStarDist[star]?.sumPlacement || 0) + e.sumPlacement,
          top4: (carryStarDist[star]?.top4 || 0) + e.top4,
          top1: (carryStarDist[star]?.top1 || 0) + e.top1,
        };
      }
      // W4-B: Contested-Distribution serialized as { "1": {games, sumPlacement, top4, top1}, ... }
      const contestedDist = {};
      const cnMap = b.contestedDist instanceof Map ? b.contestedDist : new Map();
      for (const [level, e] of cnMap) {
        contestedDist[level] = {
          games: (contestedDist[level]?.games || 0) + e.games,
          sumPlacement: (contestedDist[level]?.sumPlacement || 0) + e.sumPlacement,
          top4: (contestedDist[level]?.top4 || 0) + e.top4,
          top1: (contestedDist[level]?.top1 || 0) + e.top1,
        };
      }
      slim[bucket] = {
        games: b.games, sumPlacement: b.sumPlacement, top4: b.top4, top1: b.top1,
        sumLevel: b.sumLevel ?? 0,
        sumLastRound: b.sumLastRound ?? 0,
        sumPlayersEliminated: b.sumPlayersEliminated ?? 0,
        sumGoldLeft: b.sumGoldLeft ?? 0,
        typicalUnits, typicalAugments, carryItems,
        lastRoundDist, top4ByRound,
        levelDist, levelSumLastRound,
        carryStarDist,
        contestedDist,
        // null = nicht bewertet (klassisch oder Comp ohne Reroll und Zielstufe).
        perfect: b.perfectN > 0
          ? { games: b.perfectGames, sumPlacement: b.perfectSum, top4: b.perfectTop4, top1: b.perfectTop1 }
          : null,
      };
      // Nur fuer Buckets, die der Writer speichert: keine Roll-ups, kein pro_pool.
      // collect-tft-allranks laesst `outcome` aus der JSON-Datei.
      if (TIER_BUCKETS.includes(bucket) && b.ocPlace instanceof Map && b.ocPlace.size > 0) {
        slim[bucket].outcome = serializeOutcome(b);
      }
    }
    if (Object.keys(slim).length > 0) out.byComp[key] = slim;
  }

  // Comp pairs (counter signals) — keep only meaningful matchups
  for (const [, e] of agg.byCompPair) {
    if (e.games < minPairGames) continue;
    const aWinRate = e.aBetter / e.games;
    if (aWinRate >= 0.55 || aWinRate <= 0.45) {
      out.compPairs.push({ a: e.a, b: e.b, games: e.games, aBetter: e.aBetter });
    }
  }

  return out;
}

export const TIER_LIST = TIER_BUCKETS;

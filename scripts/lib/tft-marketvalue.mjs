// MJS port of app/lib/tft-marketvalue/base-value.ts — used by the crawler
// scripts (scripts/collect-tft-marketvalues.mjs, scripts/lib/tft-match-cache-pg.mjs)
// because Node ESM can't import TypeScript directly.
//
// IMPORTANT: keep computeBaseValue in sync with
// app/lib/tft-marketvalue/base-value.ts (the canonical version for the live
// /api/tft/marktwert path). The multiplier — formerly a 6-agent product, now a
// population-relative z-score — lives in scripts/lib/tft-skill-score.mjs ↔
// app/lib/tft-marketvalue/skill-score.ts. The old agent model was deleted
// 2026-05-25 (it was dead on every live path).

import { classifyComp as classifyCompUnified } from './tft-classify-comp.mjs';

// ─────────────────────────────────────────────────────────────────────────────
// base-value
// ─────────────────────────────────────────────────────────────────────────────

const TIER_VAL = {
  IRON: 0, BRONZE: 1, SILVER: 2, GOLD: 3, PLATINUM: 4,
  EMERALD: 5, DIAMOND: 6, MASTER: 7, GRANDMASTER: 8, CHALLENGER: 9,
};

// Roman division → number. Only used to gate Diamond (II+ rated, III/IV not).
const DIV_VAL = { I: 1, II: 2, III: 3, IV: 4 };

// Bewertungsgrenze "Diamant II und hoeher" an EINER Stelle (06.12.2026). Der
// Marktwert-Treiber waehlt damit aus, wen er bewertet
// (scripts/daily-marketvalue-snapshot.mjs), der Laufzeit-Vertrag zaehlt damit
// die Riot-Rangliste tft_ladder_daily (scripts/lib/contracts.mjs, minRowsRef
// 'ladder-d2plus'). computeBaseValue unten bleibt die Wertungsregel und muss
// dazu passen — Gleichlauf prueft scripts/lib/contracts-minrows-ref.test.mjs.
export const D2PLUS_TIERS = Object.freeze(['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER']);
export const D2PLUS_DIAMOND_DIVISIONS = Object.freeze(['I', 'II']);

/** Diamant II oder hoeher? Apex-Stufen haben keine Division. */
export function isDiamond2Plus(tier, rank) {
  const t = String(tier || '').toUpperCase();
  if (!D2PLUS_TIERS.includes(t)) return false;
  return t !== 'DIAMOND' || D2PLUS_DIAMOND_DIVISIONS.includes(String(rank || '').toUpperCase());
}

/**
 * Dieselbe Grenze als SQL-Bedingung (Spalten in Grossbuchstaben wie bei Riot,
 * so stehen sie in tft_ladder_daily). Nur feste Literale aus den Konstanten
 * oben, Spaltennamen werden geprueft.
 */
export function diamond2PlusSql(tierCol = 'tier', rankCol = 'rank') {
  for (const col of [tierCol, rankCol]) {
    if (!/^[a-z_][a-z0-9_]*$/.test(col)) throw new Error(`ungueltiger Spaltenname ${JSON.stringify(col)}`);
  }
  const list = (xs) => xs.map(x => `'${x}'`).join(', ');
  const apex = D2PLUS_TIERS.filter(t => t !== 'DIAMOND');
  return `(${tierCol} in (${list(apex)}) or (${tierCol} = 'DIAMOND' and ${rankCol} in (${list(D2PLUS_DIAMOND_DIVISIONS)})))`;
}

export function computeBaseValue(ranked, playerRank) {
  if (!ranked || !ranked.tier) {
    return { rated: false, baseValue: 0, notRatedReason: 'unranked' };
  }
  const tier = ranked.tier.toUpperCase();
  const tierNum = TIER_VAL[tier] ?? -1;
  if (tierNum < TIER_VAL.DIAMOND) {
    return { rated: false, baseValue: 0, notRatedReason: 'below_diamond' };
  }
  const lp = Math.max(0, ranked.leaguePoints || 0);

  // Diamond is rated only from division II up (D3/D4 excluded by decision —
  // keeps the daily crawl scope sane while preserving the climb incentive).
  // The base ramps continuously into Master's 1000 entry:
  //   D2 0LP → 200, D2 100LP → 600, D1 0LP → 600, D1 100LP → 1000 (= Master 0).
  if (tier === 'DIAMOND') {
    const div = DIV_VAL[(ranked.rank || '').toUpperCase()] ?? 0;
    if (div !== 1 && div !== 2) {
      return { rated: false, baseValue: 0, notRatedReason: 'below_diamond2' };
    }
    const cappedLp = Math.min(lp, 100);
    return div === 2
      ? { rated: true, baseValue: 200 + (cappedLp / 100) * 400 }
      : { rated: true, baseValue: 600 + (cappedLp / 100) * 400 };
  }

  // Calibrated relative to LoL — TFT's top pros sit below LoL's top pros.
  // Target final-value range after multiplier:
  //   Challenger-Grundwert: Platz 1 → 130k, Platz 100 → 60k, ab Platz 300 → 30k.
  //   Master 0 LP → ~1k.
  // Keep this in lockstep with app/lib/tft-marketvalue/base-value.ts.
  if (tier === 'MASTER') {
    const cappedLp = Math.min(lp, 200);
    return { rated: true, baseValue: 1000 + (cappedLp / 200) * 3000 };
  }
  if (tier === 'GRANDMASTER') {
    const cappedLp = Math.min(lp, 400);
    return { rated: true, baseValue: 4000 + (cappedLp / 400) * 8000 };
  }
  if (tier === 'CHALLENGER') {
    // Siehe challengerBase — User-Vorgabe 2026-10-04.
    return { rated: true, baseValue: challengerBase(playerRank) };
  }
  return { rated: false, baseValue: 0, notRatedReason: 'unknown_tier' };
}

// Challenger-Grundwert nach Tabellenplatz (User-Vorgabe 2026-10-04, Stuetzwerte
// nur mit Freigabe aendern): Platz 1 → 130k, Platz 100 → 60k (Kurve, oben
// steiler), Platz 100–300 gerade Linie 60k → 30k, ab Platz 300 oder ohne Platz
// → 30k. Gleichlauf mit app/lib/tft-marketvalue/base-value.ts prueft
// app/lib/tft-marketvalue/base-value.test.mjs.
export function challengerBase(playerRank) {
  if (!playerRank || playerRank < 1 || playerRank >= 300) return 30000;
  if (playerRank <= 100) return 60000 + 70000 * (1 - Math.pow((playerRank - 1) / 99, 0.6));
  return 60000 - (playerRank - 100) * 150;
}

// ─────────────────────────────────────────────────────────────────────────────
// match → snapshot helper
// Mirrors the inline `classify()` from app/api/tft/marktwert/route.ts so the
// crawler builds the exact same input shape the marketvalue pipeline reads.
// Runs on the raw Match-V1 DTO (Riot fields character_id + itemNames).
// ─────────────────────────────────────────────────────────────────────────────

const SET_RX = /^TFT(\d+)_/;

// Riots `info.tft_set_number` ist die autoritative Quelle und existiert seit
// jeher in Match-V1. Das Praefix-Parsing darunter ist nur noch Fallback.
//
// Warum der Wechsel: ab Set 18 heissen die character_ids `DA_18_Sentry`,
// `DA_Cinderling18` oder `DA_Lux18_Base` — keine davon matcht `^TFT(\d+)_`.
// detectSetNumber lieferte dadurch `undefined`, und der Cache-Writer schrieb
// `set_number: snap.setNumber ?? 0` (tft-match-cache-pg.mjs) auf JEDE
// Set-18-Zeile eine 0. Gemessen am 2026-08-26 gegen einen Live-Match:
// info.tft_set_number = 18, erste Unit = "DA_18_Alistar".
export function detectSetNumber(info) {
  const declared = info?.tft_set_number ?? info?.tftSetNumber;
  if (typeof declared === 'number' && declared > 0) return declared;
  for (const p of info?.participants || []) {
    for (const u of p.units || []) {
      const m = SET_RX.exec(u.character_id || '');
      if (m) return Number(m[1]);
    }
  }
  return undefined;
}

// Cache-Writer-Klassifikation. Delegiert an die Single-Source-Library mit
// withAugmentSuffix=false — Cache haelt cluster_key flat (suffix-frei), die
// Listing-Page matcht ueber compTraitFamilyKey() ohnehin nicht ueber den
// Augment-Suffix.
// `opts` wird durchgereicht (v.a. `currentSet`). Vorher nahm diese Funktion nur
// einen Parameter, waehrend der Aufrufer unten bereits `{ currentSet }` uebergab
// — das Argument fiel still auf den Boden, die Set-Flip-Absicherung aus 63f9d2f
// war also nie verdrahtet. Belegt: classifyCompUnified liest `opts.currentSet`
// in scripts/lib/tft-classify-comp.mjs:136.
function classifyComp(p, opts = {}) {
  const result = classifyCompUnified(p, { ...opts, withAugmentSuffix: false });
  if (!result) return undefined;
  return {
    clusterKey: result.clusterKey,
    primaryTrait: result.primaryTrait,
    primaryTraitLevel: result.primaryTraitLevel,
    carryUnit: result.carryUnit,
    carryItems: result.carryItems,
  };
}

// Convert a raw Match-V1 DTO + puuid into the snapshot shape used by the
// marketvalue lib. Returns null if the player is not in the match or the
// queue isn't ranked TFT (queueId 1100).
export function buildSnapshotForPlayer(rawMatch, puuid) {
  if (!rawMatch?.info?.participants) return null;
  const queueId = rawMatch.info.queue_id ?? rawMatch.info.queueId ?? 0;
  if (queueId !== 1100) return null;
  const me = rawMatch.info.participants.find(p => p.puuid === puuid);
  if (!me) return null;
  const setNumber = detectSetNumber(rawMatch.info);
  return {
    matchId: rawMatch.metadata?.match_id,
    placement: me.placement ?? 9,
    setNumber,
    augments: Array.isArray(me.augments) ? me.augments : [],
    // Set der Zeile mitgeben. Ohne `currentSet` klassifiziert der Writer gegen
    // CURRENT_SET — eine Modul-Level-Konstante, die der Prozess beim Start
    // einfriert. Am Set-Flip schreibt der laufende Crawler dann Set-N+1-Boards
    // gegen das Set-N-Bundle, und genau das ist die Wurzel des gemessenen
    // Drifts zwischen comp_cluster_key und Live-Klassifikation.
    comp: classifyComp(me, { currentSet: setNumber }),
    units: (me.units || []).map(u => ({
      characterId: u.character_id || '',
      tier: u.tier ?? 1,
      items: Array.isArray(u.itemNames) ? u.itemNames : [],
    })),
    // Extra match metrics for the skill-score signals.
    lastRound: me.last_round ?? 0,
    goldLeft: typeof me.gold_left === 'number' ? me.gold_left : null,
    level: me.level ?? 0,
    totalDamage: me.total_damage_to_players ?? 0,
  };
}

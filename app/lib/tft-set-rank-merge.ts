// Riots Raenge (tft_player_set_rank, Migration 0126) ueber die gespeicherten
// Set-Raenge aus MetaTFT/dak.gg legen. Reine Funktionen, nur beim Lesen —
// gespeichert bleibt beides getrennt.
//
// Regeln (User 02.12.2026: „in erster Linie die Daten von den API´s“):
//  - Hoechstrang = der hoechste Wert beider Quellen (gemeinsame LP-Leiter ab
//    Master, bei gleichen Punkten die hoehere Stufe).
//  - Endrang = Riot, wenn der Spieler in der letzten vollstaendigen Rangliste
//    des Sets stand (end_ok). Nur ein fremder Stand mit MEHR Spielen gewinnt —
//    oder ein geprueftes Ende (end_src gesetzt: MetaTFT und dak.gg zeigen
//    denselben Stand nach unserer letzten Messung) mit gleich vielen.
//  - Master jenseits von Platz 10.000 (Riots Liste endet dort) haben keine
//    verlaesslichen End-LP: Stufe ja, LP nein. Ein fremder Stand mit gleich vielen
//    Spielen ersetzt das nicht — er kann von vor dem Abzug fuers Nichtspielen sein.
//  - Zeilen eines Sets, das in der Region noch nicht begonnen hat, fallen weg.

import { rankScore } from './tft-rank-score.mjs';
import { leadingRow, setIsOver } from './tft-set-state.mjs';

export interface SetRankRow {
  region: string;
  set_number: number;
  peak_tier: string | null;
  peak_rank: string | null;
  peak_lp: number | null;
  peak_src: string | null;
  last_tier: string | null;
  last_rank: string | null;
  last_lp: number | null;
  last_games: number | null;
  end_ok: boolean;
}

export interface RankRowLike {
  set_number: number;
  set_label: string | null;
  queue_id: number;
  peak_tier: string | null;
  peak_division: string | null;
  peak_lp: number | null;
  peak_rating_label: string | null;
  end_tier?: string | null;
  end_division?: string | null;
  end_lp?: number | null;
  total_games: number | null;
  source: string;
  peak_src?: string | null;
  end_src?: string | null;
}

type StateRows = Parameters<typeof setIsOver>[0];

const APEX_RANK: Record<string, number> = { MASTER: 1, GRANDMASTER: 2, CHALLENGER: 3 };
const isApex = (tier: string | null | undefined) => APEX_RANK[(tier || '').toUpperCase()] != null;

export interface RankValue { tier: string | null | undefined; div: string | null | undefined; lp: number | null | undefined }

/** Ist a ein hoeherer Stand als b? Gleiche Regel wie tft_rank_beats (0126). */
export function rankBeats(a: RankValue, b: RankValue): boolean {
  const sa = rankScore(a.tier, a.div, a.lp);
  if (sa === null) return false;
  const sb = rankScore(b.tier, b.div, b.lp);
  if (sb === null) return true;
  if (sa !== sb) return sa > sb;
  return (APEX_RANK[(a.tier || '').toUpperCase()] ?? 0) > (APEX_RANK[(b.tier || '').toUpperCase()] ?? 0);
}

function isReal(tier: string | null | undefined): boolean {
  return rankScore(tier, null, 0) !== null;
}

/** Zeile, die zu diesem Set gehoert; bei zwei Halbsets die spaetere. */
function indexOfSet(rows: RankRowLike[], set: number): number {
  let best = -1;
  rows.forEach((r, i) => {
    if (r.set_number !== set) return;
    if (best < 0 || (r.set_label || '').localeCompare(rows[best].set_label || '') > 0) best = i;
  });
  return best;
}

/** @param states Zustandszeilen aller Regionen ([] = kein Zustand, Zeilen bleiben unveraendert). */
export function overlaySetRanks<T extends RankRowLike>(
  rows: T[], setRanks: SetRankRow[], states: StateRows, region: string,
): (T | RankRowLike)[] {
  const own = states.filter(s => s.region === region);
  if (own.length === 0) return rows;
  const lead = leadingRow(own);
  let out: (T | RankRowLike)[] = lead ? rows.filter(r => r.set_number <= Number(lead.set_number)) : [...rows];

  for (const q of setRanks) {
    if (q.region !== region || !isReal(q.peak_tier ?? q.last_tier)) continue;
    const i = indexOfSet(out, q.set_number);
    const base: RankRowLike = i >= 0 ? { ...out[i] } : {
      set_number: q.set_number, set_label: `TFTSet${q.set_number}`, queue_id: 1100,
      peak_tier: null, peak_division: null, peak_lp: null, peak_rating_label: null,
      end_tier: null, end_division: null, end_lp: null, total_games: null, source: 'riot',
    };
    const stored = { tier: base.peak_tier, div: base.peak_division, lp: base.peak_lp };
    if (rankBeats({ tier: q.peak_tier, div: q.peak_rank, lp: q.peak_lp }, stored)) {
      base.peak_tier = q.peak_tier;
      base.peak_division = isApex(q.peak_tier) ? null : q.peak_rank;
      base.peak_lp = q.peak_lp;
      base.peak_rating_label = null;
      base.peak_src = q.peak_src || 'riot';
    }
    if (setIsOver(states, q.set_number, region) && q.end_ok && isReal(q.last_tier)) {
      const extGames = base.total_games ?? -1;
      const ours = q.last_games ?? 0;
      const verified = !!base.end_src && base.end_src !== 'riot';
      const keepExternal = isReal(base.end_tier) && (verified ? extGames >= ours : extGames > ours);
      if (!keepExternal) {
        base.end_tier = q.last_tier;
        base.end_division = isApex(q.last_tier) ? null : q.last_rank;
        base.end_lp = q.last_lp;
        base.end_src = 'riot';
      }
      if (q.last_games != null && q.last_games > extGames) base.total_games = q.last_games;
    }
    if (i >= 0) out = out.map((r, k) => (k === i ? base : r));
    else out.push(base);
  }
  return out;
}

/**
 * Was darf ein Neuabruf an gespeicherten Zeilen noch aendern? Beendete Sets
 * bleiben stehen: neue Sets kommen dazu, leere Felder werden gefuellt, sonst
 * nichts. Einzige Ausnahme: das Set ist beendet, aber noch nicht abgeschlossen
 * und nicht angehalten (hold), und die Zeile stammt von VOR dem Ende — dann ist
 * sie ein Zwischenstand und darf einmal durch den Endstand ersetzt werden.
 */
export function freezeOverSets<T extends RankRowLike>(
  merged: T[], existing: (T & { fetched_at?: string | null })[], states: StateRows, region: string,
): T[] {
  const byLabel = new Map(existing.filter(r => r.set_label).map(r => [r.set_label, r]));
  const out: T[] = [];
  for (const m of merged) {
    const e = byLabel.get(m.set_label);
    if (!e || !setIsOver(states, m.set_number, region)) { out.push(m); continue; }
    const st = states.find(s => Number(s.set_number) === m.set_number && s.region === region);
    const next: T = { ...m };
    const oldPeak = { tier: e.peak_tier, div: e.peak_division, lp: e.peak_lp };
    if (st?.state === 'ended' && !st.hold && st.ended_at && e.fetched_at
      && Date.parse(e.fetched_at) < new Date(st.ended_at).getTime()) {
      // Der Hoechststand faellt auch dabei nie.
      if (rankBeats(oldPeak, { tier: m.peak_tier, div: m.peak_division, lp: m.peak_lp })) {
        Object.assign(next, {
          peak_tier: e.peak_tier, peak_division: e.peak_division, peak_lp: e.peak_lp, peak_rating_label: e.peak_rating_label,
        });
      }
      out.push(next);
      continue;
    }
    let changed = false;
    if (isReal(e.peak_tier) || !isReal(m.peak_tier)) {
      Object.assign(next, {
        peak_tier: e.peak_tier, peak_division: e.peak_division, peak_lp: e.peak_lp, peak_rating_label: e.peak_rating_label,
      });
    } else changed = true;
    if (isReal(e.end_tier)) {
      const fillLp = e.end_lp == null && m.end_lp != null
        && (m.end_tier || '').toUpperCase() === (e.end_tier || '').toUpperCase();
      Object.assign(next, { end_tier: e.end_tier, end_division: e.end_division, end_lp: fillLp ? m.end_lp : e.end_lp });
      if (fillLp) changed = true;
    } else if (isReal(m.end_tier)) changed = true;
    if (e.total_games != null) next.total_games = e.total_games;
    else if (m.total_games != null) changed = true;
    next.source = e.source;
    if (changed) out.push(next);
  }
  return out;
}

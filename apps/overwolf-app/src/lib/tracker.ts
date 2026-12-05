// Gegner-Tracker: wann man gegen wen zuletzt gekaempft hat und wer als
// naechstes eher nicht dran ist. Reine Rechnung (tracker.test.ts).
//
// Fakten: „dran“ (laufender Kampf), „vor N Runden“ (nur Spielerkaempfe),
// „noch nicht“. Vorhersage: Riot veroeffentlicht die Regel nicht. Gemessen an
// 20 eigenen Spielen (348 Kampfrunden, Logs bis 04.12.2026): der kleinste
// Abstand bis zum selben Gegner war bei 8/7/6/5/4/3 Lebenden 5/4/3/3/2/2
// Spielerkaempfe. Gesperrt sind also die Gegner der letzten 4/3/2/2/1/1
// Spielerkaempfe (Karussell und Monster zaehlen nicht). Keine Vorhersage bei
// Double Up, bei hoechstens 2 Lebenden und bei unbekanntem Modus (Double Up hat
// ebenfalls 8 Eintraege). Jede Kampfrunde wird als „matchup check“ geloggt.
import type { RosterRow } from './store.ts';
import { PVP_ROUNDS, QUEUE_DOUBLE_UP, stageToRound } from './gep.ts';

export type TrackStatus = 'now' | 'ago' | 'never' | 'unlikely';
export interface TrackRow { name: string; status: TrackStatus; roundsAgo: number | null; hp: number | null; dead: boolean }

export interface TrackInput {
  pvp: Record<string, string>;     // Stufe -> Gegner, nur Spielerkaempfe
  roster: RosterRow[];
  stage: string | null;
  roundKind: string | null;
  queueId: number | null;
  me: string | null;               // eigener Name (Name#Tag oder nur Name)
}

const norm = (n: string) => n.trim().toLowerCase();
const short = (n: string) => norm(n.split('#')[0]);

export function isMe(name: string, me: string | null): boolean {
  if (!me) return false;
  return me.includes('#') && name.includes('#') ? norm(name) === norm(me) : short(name) === short(me);
}

// Lebt: noch kein Platz (roster.rank) und Leben ueber 0.
export const isAlive = (r: RosterRow) => r.rank == null && (r.health == null || r.health > 0);
export const aliveOf = (roster: RosterRow[]) => roster.filter(isAlive).length;

const LOCK_BY_ALIVE: Readonly<Record<number, number>> = { 8: 4, 7: 3, 6: 2, 5: 2, 4: 1, 3: 1 };
export const lockCount = (alive: number) => LOCK_BY_ALIVE[alive] ?? 0;

export function predictionAllowed(queueId: number | null, rosterSize: number, alive: number): boolean {
  if (queueId == null || queueId === QUEUE_DOUBLE_UP) return false;
  if (rosterSize !== 8) return false;
  return alive >= 3;
}

// Spielerkampf-Runden laut Kampfplan bis einschliesslich der Stufe von
// `upTo` (ab Stufe 2: x-1, x-2, x-3, x-5, x-6).
export function scheduledPvp(upTo: string): string[] {
  const end = stageToRound(upTo);
  if (end == null) return [];
  const out: string[] = [];
  for (let st = 2; st * 10 <= end; st++) {
    for (const r of PVP_ROUNDS) if (st * 10 + r <= end) out.push(`${st}-${r}`);
  }
  return out;
}

// Gegner der letzten `lock` Spielerkaempfe vor dem naechsten noch offenen
// Kampf. Gezaehlt wird nach Kampfplan, nicht nach Eintraegen: fehlt ein Gegner
// (Meldung verpasst), sperrt die Luecke niemanden, statt einen zu alten Kampf
// mitzuzaehlen. Laeuft gerade ein Kampf mit bekanntem Gegner, zaehlt er mit.
export function lockedOpponents(pvp: Record<string, string>, stage: string | null, lock: number): Set<string> {
  if (lock <= 0) return new Set();
  const cur = stageToRound(stage);
  if (cur == null) {
    const st = pvpStages(pvp);
    return new Set(st.slice(Math.max(0, st.length - lock)).map(s => norm(pvp[s])));
  }
  const played = new Set<string>();
  for (const s of [...scheduledPvp(stage!), ...Object.keys(pvp)]) {
    const r = stageToRound(s);
    if (r == null) continue;
    if (r < cur || (r === cur && pvp[s])) played.add(s);
  }
  const list = [...played].sort((a, b) => stageToRound(a)! - stageToRound(b)!);
  return new Set(list.slice(Math.max(0, list.length - lock)).map(s => pvp[s]).filter((n): n is string => !!n).map(norm));
}

// ---- Markierung auf Riots Spielerliste (Gegner-Overlay ab 0.9) -------------
// Riot listet die Lebenden nach Leben (eigene Zeile hoeher); bei gleichem
// Leben nach Sitzplatz absteigend (ungeprueft, deshalb: eine Gleichstands-
// gruppe mit gemischter Sperre oder mit der eigenen Zeile wird nicht markiert).
export type BoardMark = 'locked' | 'open' | 'self' | 'unknown';
export interface BoardRow { name: string; local: boolean; hp: number | null; mark: BoardMark }
export interface BoardMarks { rows: BoardRow[]; marking: boolean; lock: number }

export function scoreboardMarks(i: TrackInput): BoardMarks | null {
  const me = i.roster.find(r => isMe(r.name, i.me));
  if (!me || !isAlive(me)) return null;
  const alive = i.roster.filter(isAlive);
  if (alive.length <= 2) return null;
  const marking = predictionAllowed(i.queueId, i.roster.length, alive.length);
  const lock = marking ? lockCount(alive.length) : 0;
  const locked = lockedOpponents(i.pvp, i.stage, lock);
  const sorted = [...alive].sort((a, b) =>
    (b.health ?? -1) - (a.health ?? -1) || (b.index ?? -1) - (a.index ?? -1) || a.name.localeCompare(b.name));
  const rows: BoardRow[] = sorted.map(r => {
    const local = r === me;
    const mark: BoardMark = local ? 'self' : !marking ? 'unknown' : locked.has(norm(r.name)) ? 'locked' : 'open';
    return { name: r.name, local, hp: r.health, mark };
  });
  for (let a = 0; a < rows.length;) {
    let b = a + 1;
    while (b < rows.length && rows[b].hp === rows[a].hp) b++;
    const group = rows.slice(a, b);
    if (group.length > 1) {
      const others = group.filter(r => !r.local);
      const mixed = new Set(others.map(r => r.mark)).size > 1;
      if (mixed || group.some(r => r.local)) for (const r of others) r.mark = 'unknown';
    }
    a = b;
  }
  return { rows, marking, lock };
}

export function pvpStages(pvp: Record<string, string>): string[] {
  return Object.keys(pvp)
    .filter(s => stageToRound(s) != null)
    .sort((a, b) => stageToRound(a)! - stageToRound(b)!);
}

export function trackRows(i: TrackInput): { rows: TrackRow[]; predicted: boolean; lock: number } {
  const stages = pvpStages(i.pvp);
  const current = i.stage && i.roundKind === 'pvp' && i.pvp[i.stage] ? i.stage : null;
  // Bezugspunkt fuer „vor N Runden“: waehrend eines Kampfes der laufende,
  // sonst der letzte gespielte Kampf (= vor 1 Runde).
  const ref = current ? stages.indexOf(current) : stages.length;
  const names = i.roster.length
    ? i.roster.map(r => r.name)
    : [...new Set(Object.values(i.pvp))];
  const hp = new Map(i.roster.map(r => [norm(r.name), r.health]));
  const alive = aliveOf(i.roster);
  const predicted = predictionAllowed(i.queueId, i.roster.length, alive);
  const lock = predicted ? lockCount(alive) : 0;
  // Gesperrt fuer den naechsten noch nicht angesagten Kampf (Kampfplan).
  const recent = lockedOpponents(i.pvp, i.stage, lock);

  const rows: TrackRow[] = [];
  for (const name of names) {
    if (isMe(name, i.me)) continue;
    const h = hp.get(norm(name)) ?? null;
    const rr = i.roster.find(r => norm(r.name) === norm(name));
    const dead = rr ? !isAlive(rr) : h != null && h <= 0;
    let last = -1;
    for (let k = 0; k < stages.length; k++) if (norm(i.pvp[stages[k]]) === norm(name)) last = k;
    let status: TrackStatus;
    let roundsAgo: number | null = null;
    if (current && norm(i.pvp[current]) === norm(name)) status = 'now';
    else if (last < 0) status = 'never';
    else {
      roundsAgo = ref - last;
      status = !dead && lock > 0 && recent.has(norm(name)) ? 'unlikely' : 'ago';
    }
    rows.push({ name, status, roundsAgo, hp: h, dead });
  }
  return { rows, predicted, lock };
}

// Fortlaufende Nummer jeder Runde, alle Arten mitgezaehlt: Stufe 1 hat 4
// Runden (1-1..1-4), jede weitere 7 (x-1..x-7).
export function roundIndex(stage: string): number | null {
  const m = /^(\d+)-(\d+)$/.exec(stage);
  if (!m) return null;
  const s = Number(m[1]);
  const r = Number(m[2]);
  if (s < 1 || r < 1) return null;
  return s === 1 ? r - 1 : 4 + (s - 2) * 7 + (r - 1);
}

// Pruefung je Kampfrunde fuers Log: Wurde der tatsaechliche Gegner als
// „unwahrscheinlich“ gefuehrt? pvpOnly = letzte `lock` Kampfrunden; all =
// letzte `lock` Runden jeder Art (Karussell und Monster mitgezaehlt).
// hitSchedule = Regel des Overlays ab 0.9 (Kampfplan, lockedOpponents).
export interface MatchupCheck { stage: string; opponent: string; alive: number; lock: number; hitPvpOnly: boolean; hitAll: boolean; hitSchedule: boolean }

export function matchupCheck(pvp: Record<string, string>, stage: string, alive: number): MatchupCheck | null {
  const opponent = pvp[stage];
  const cur = roundIndex(stage);
  if (!opponent || cur == null) return null;
  const lock = lockCount(alive);
  const before = pvpStages(pvp).filter(s => (roundIndex(s) ?? Infinity) < cur);
  const pvpOnly = new Set(before.slice(Math.max(0, before.length - lock)).map(s => norm(pvp[s])));
  const all = new Set(before.filter(s => cur - roundIndex(s)! <= lock).map(s => norm(pvp[s])));
  const prior = { ...pvp };
  delete prior[stage];
  const hitSchedule = lock > 0 && lockedOpponents(prior, stage, lock).has(norm(opponent));
  return { stage, opponent, alive, lock, hitPvpOnly: lock > 0 && pvpOnly.has(norm(opponent)), hitAll: lock > 0 && all.has(norm(opponent)), hitSchedule };
}

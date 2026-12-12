// LoL-Ligen-Seite (/ligen): welches Turnier eine Liga gerade zeigt, welche
// Spiele dazugehoeren, wie die Tabelle in Gruppen zerfaellt und wohin der
// Kalender-Knopf „Naechster Spieltag" springt.
//
// Rein und browser-tauglich (kein process.env, keine Abrufe): die Route
// app/api/tournaments/standings/route.ts holt die Daten und parst die
// Tabelle, LigenClient.tsx nutzt Gruppen- und Kalender-Helfer.
//
// Warum es das gibt (12.12.2026): in der Winterpause zeigte die LEC
// „Summer 2027" (das Turnier mit dem spaetesten Start), und LCK/LPL zeigten
// 0 Ergebnisse, weil die Spiele nur im weltweiten Spielplan rund um heute
// gesucht wurden.
//
// Bewusst NICHT angeglichen: app/api/cron/update-esports, scripts/enrich-*.mjs
// waehlen ihr Turnier anders (Kader/Logos wollen eher das kommende).

const DAY_MS = 86_400_000;
/** Ungestartete Spiele mit Startzeit vor jetzt − 6 h gelten als liegengeblieben
 *  (LCK CL: zwei Spiele vom 30.05.2025 stehen bis heute auf „unstarted"). */
export const STALE_UNSTARTED_MS = 6 * 3_600_000;

export interface LolTournamentRef {
  id: string;
  slug?: string;
  startDate: string;
  endDate: string;
}

export interface LolScheduleEvent {
  id: string;
  startTime: string;
  state: string;
}

export type LolMatchGroup = 'current' | 'next' | 'other';

/** Riot liefert Turnier-Daten als „YYYY-MM-DD" (ohne Uhrzeit) → Mitternacht UTC. */
export function tournamentDayMs(date: string): number {
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00Z` : date);
}

/**
 * Haupt-Turnier und naechstes Turnier einer Liga.
 * - Haupt: laeuft gerade (Start ≤ jetzt < Ende + 1 Tag, das Enddatum ist ein
 *   ganzer Tag); laufen mehrere, das zuletzt gestartete. Sonst das zuletzt
 *   gestartete. Gibt es nur kuenftige: keins.
 * - Naechstes: das kuenftige mit dem fruehesten Start.
 * Die Eingabe wird nicht veraendert.
 */
export function pickLeagueTournaments<T extends LolTournamentRef>(
  tournaments: readonly T[],
  nowMs: number,
): { current: T | null; next: T | null } {
  const valid = tournaments.filter(
    (t) => Number.isFinite(tournamentDayMs(t.startDate)) && Number.isFinite(tournamentDayMs(t.endDate)),
  );
  const byStartDesc = [...valid].sort((a, b) =>
    (tournamentDayMs(b.startDate) - tournamentDayMs(a.startDate))
    || (tournamentDayMs(b.endDate) - tournamentDayMs(a.endDate)));
  const started = byStartDesc.filter((t) => tournamentDayMs(t.startDate) <= nowMs);
  const running = started.filter((t) => nowMs < tournamentDayMs(t.endDate) + DAY_MS);
  const future = byStartDesc.filter((t) => tournamentDayMs(t.startDate) > nowMs);
  return {
    current: running[0] ?? started[0] ?? null,
    next: future.length > 0 ? future[future.length - 1] : null,
  };
}

/** Spiel-Kennungen aus Riots getStandings (v1): stages[].sections[].matches[].id.
 *  Leer oder ohne Struktur → null, dann ordnet das Zeitfenster zu. */
export function standingsMatchIds(standingsV1: unknown): Set<string> | null {
  const ids = new Set<string>();
  const entries = (standingsV1 as { data?: { standings?: unknown[] } })?.data?.standings;
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const stage of (entry as { stages?: unknown[] })?.stages ?? []) {
      for (const section of (stage as { sections?: unknown[] })?.sections ?? []) {
        for (const m of (section as { matches?: unknown[] })?.matches ?? []) {
          const id = (m as { id?: unknown })?.id;
          if (typeof id === 'string' && id) ids.add(id);
        }
      }
    }
  }
  return ids.size > 0 ? ids : null;
}

/** Gespieltes Spiel aus Riots Spiel-Liste je Turnier — ohne Uhrzeit. */
export interface ArchivedMatch {
  blockName: string;
  teams: { name?: string; code?: string; image?: string; outcome: string | null; gameWins: number }[];
}

/**
 * Gespielte Spiele aus Riots Spiel-Liste je Turnier (getStandings v1), in
 * Riots Reihenfolge. Nur fuer eingestellte Ligen, deren Spielplan Riot nicht
 * mehr ausliefert (lcl 2022, wqs/duelo_de_reyes 2023): die Liste hat keine
 * Uhrzeit, deshalb zeigt die Seite nur das Jahr. Ungespielte und haengende
 * Spiele (tft_esports: seit 2024 „inProgress") bleiben draussen.
 */
export function standingsCompletedMatches(standingsV1: unknown): ArchivedMatch[] {
  const out: ArchivedMatch[] = [];
  const entries = (standingsV1 as { data?: { standings?: unknown[] } })?.data?.standings;
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const stage of (entry as { stages?: unknown[] })?.stages ?? []) {
      const stageName = (stage as { name?: unknown })?.name;
      for (const section of (stage as { sections?: unknown[] })?.sections ?? []) {
        const sectionName = (section as { name?: unknown })?.name;
        for (const raw of (section as { matches?: unknown[] })?.matches ?? []) {
          const m = raw as { state?: unknown; teams?: unknown[] };
          if (m?.state !== 'completed' || !Array.isArray(m.teams) || m.teams.length !== 2) continue;
          out.push({
            blockName: String(sectionName || stageName || ''),
            teams: m.teams.map((t) => {
              const team = t as { name?: string; code?: string; image?: string; result?: { outcome?: string | null; gameWins?: number } };
              return {
                name: team?.name,
                code: team?.code,
                image: team?.image,
                outcome: team?.result?.outcome || null,
                gameWins: Number(team?.result?.gameWins) || 0,
              };
            }),
          });
        }
      }
    }
  }
  return out;
}

export interface AssignInput {
  current: LolTournamentRef | null;
  next: LolTournamentRef | null;
  /** Riots Spiel-Liste je Turnier; null = nicht verfuegbar → Zeitfenster. */
  currentIds: Set<string> | null;
  nextIds: Set<string> | null;
  nowMs: number;
}

/** Zu welchem Turnier ein Spiel gehoert. Riots Liste je Turnier geht vor;
 *  ohne sie das Zeitfenster [Start, min(Ende + 1 Tag, naechster Start)). */
export function matchGroup(e: LolScheduleEvent, input: AssignInput): LolMatchGroup {
  const { current, next, currentIds, nextIds } = input;
  if (current) {
    if (currentIds) {
      if (currentIds.has(e.id)) return 'current';
    } else {
      const t = Date.parse(e.startTime);
      const from = tournamentDayMs(current.startDate);
      let to = tournamentDayMs(current.endDate) + DAY_MS;
      if (next) to = Math.min(to, tournamentDayMs(next.startDate));
      if (t >= from && t < to) return 'current';
    }
  }
  if (next) {
    if (nextIds) {
      if (nextIds.has(e.id)) return 'next';
    } else if (Date.parse(e.startTime) >= tournamentDayMs(next.startDate)) {
      return 'next';
    }
  }
  return 'other';
}

/** Ergebnisse = gespielte Spiele des Haupt-Turniers. Kommend = laufende Spiele
 *  und ungestartete ab jetzt − 6 h, egal welches Turnier (der Spielplan ist
 *  schon nach Liga gefiltert). Alles andere faellt weg. Aufsteigend nach Zeit,
 *  jede Kennung nur einmal. */
export function assignLeagueMatches<E extends LolScheduleEvent>(
  events: readonly E[],
  input: AssignInput,
): Array<E & { group: LolMatchGroup }> {
  const seen = new Set<string>();
  const out: Array<E & { group: LolMatchGroup }> = [];
  for (const e of events) {
    if (!e || typeof e.startTime !== 'string' || !Number.isFinite(Date.parse(e.startTime))) continue;
    if (e.id) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
    }
    const group = matchGroup(e, input);
    const keep = e.state === 'completed'
      ? group === 'current'
      : e.state === 'inProgress'
        || (e.state === 'unstarted' && Date.parse(e.startTime) >= input.nowMs - STALE_UNSTARTED_MS);
    if (keep) out.push({ ...e, group });
  }
  return out.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}

/** Aeltere Seite noch noetig? Nur solange das frueheste geladene Spiel nicht
 *  vor dem Start des Haupt-Turniers liegt. */
export function needsOlderPage(events: readonly LolScheduleEvent[], current: LolTournamentRef | null): boolean {
  if (!current) return false;
  if (events.length === 0) return true;
  const earliest = Math.min(...events.map((e) => Date.parse(e.startTime)).filter(Number.isFinite));
  return !(earliest < tournamentDayMs(current.startDate));
}

/** Neuere Seite noch noetig? Nur wenn das spaeteste geladene Spiel noch nicht
 *  gespielt ist — dann koennen weitere angesetzte folgen. */
export function needsNewerPage(events: readonly LolScheduleEvent[]): boolean {
  let latest: LolScheduleEvent | null = null;
  for (const e of events) {
    if (!latest || Date.parse(e.startTime) > Date.parse(latest.startTime)) latest = e;
  }
  return !!latest && latest.state !== 'completed';
}

// ── Tabelle: alle Gruppen (Route parst, Seite gruppiert) ───────────────────

export interface StandingTeamRow {
  name?: string;
  code?: string;
  image?: string;
  wins: number;
  losses: number;
}

export interface StandingEntry {
  /** Riots Platz im Abschnitt; Gleichstand = mehrere Teams, danach Luecke (1, 2, 2, 4). */
  ordinal: number;
  /** Anzeige-Name der Gruppe; fehlt in Antworten von vor dem 12.12.2026. */
  group?: string;
  /** Stufe-Abschnitt-Index: trennt Gruppen, auch wenn Riot Namen wiederholt. */
  groupKey?: string;
  teams: StandingTeamRow[];
}

/** Riots Platzhalter fuer noch nicht feststehende Teams (LJL 2027: „TBD"). */
function isPlaceholderTeam(t: StandingTeamRow): boolean {
  return (t.code || '').toUpperCase() === 'TBD' && (!t.name || t.name.toUpperCase() === 'TBD');
}

/** Tabelle aus getStandingsV3: alle Stufen, alle Abschnitte mit Plaetzen, in
 *  Riots Reihenfolge (zeitlich). Gruppenname = Abschnitt; haben mehrere Stufen
 *  Plaetze, „Stufe · Abschnitt" (gleiche Namen nur einmal). */
export function parseStandingsV3(data: unknown): StandingEntry[] {
  type RawTeam = { name?: string; code?: string; image?: string; record?: { wins?: number; losses?: number } };
  type RawSection = { name?: string; rankings?: { ordinal?: number; teams?: RawTeam[] }[] };
  type RawStage = { name?: string; sections?: RawSection[] };
  const stages = ((data as { data?: { standings?: { stages?: RawStage[] }[] } })?.data?.standings?.[0]?.stages) || [];
  const ranked = stages
    .map((stage, si) => ({
      stage,
      sections: (stage.sections || [])
        .map((section, xi) => ({ section, xi }))
        .filter(({ section }) => Array.isArray(section.rankings) && section.rankings.length > 0),
      si,
    }))
    .filter((s) => s.sections.length > 0);
  const multiStage = ranked.length > 1;
  const out: StandingEntry[] = [];
  for (const { stage, sections, si } of ranked) {
    for (const { section, xi } of sections) {
      const stageName = (stage.name || '').trim();
      const sectionName = (section.name || '').trim();
      const group = multiStage && stageName && sectionName && stageName !== sectionName
        ? `${stageName} · ${sectionName}`
        : (sectionName || stageName);
      for (const r of section.rankings || []) {
        out.push({
          ordinal: Number(r.ordinal) || 0,
          group,
          groupKey: `${si}-${xi}`,
          teams: (r.teams || []).map((t) => ({
            name: t.name,
            code: t.code,
            image: t.image,
            wins: t.record?.wins || 0,
            losses: t.record?.losses || 0,
          })),
        });
      }
    }
  }
  return out;
}

export interface StandingRowView {
  team: StandingTeamRow;
  /** Riots Platz; null solange die Gruppe kein Spiel hat. */
  rank: number | null;
  /** 1-basierte Position in der Gruppe (fuer „letzte zwei"). */
  position: number;
}

export interface StandingGroupView {
  key: string;
  name: string | null;
  /** Mindestens ein Team hat ein Spiel — sonst keine Plaetze/Medaillen. */
  played: boolean;
  rows: StandingRowView[];
}

/** Aufeinanderfolgende Eintraege mit gleichem groupKey bilden eine Gruppe.
 *  Alte Antworten ohne groupKey = eine Gruppe ohne Namen. Platzhalter raus,
 *  leere Gruppen fallen weg. */
export function standingGroups(entries: readonly StandingEntry[]): StandingGroupView[] {
  const groups: StandingGroupView[] = [];
  let lastKey: string | undefined;
  for (const e of entries) {
    const key = e.groupKey ?? '';
    if (groups.length === 0 || key !== lastKey) {
      groups.push({ key: key || 'all', name: e.group || null, played: false, rows: [] });
      lastKey = key;
    }
    const g = groups[groups.length - 1];
    for (const team of e.teams || []) {
      if (isPlaceholderTeam(team)) continue;
      g.rows.push({ team, rank: e.ordinal || null, position: g.rows.length + 1 });
    }
  }
  const nonEmpty = groups.filter((g) => g.rows.length > 0);
  for (const g of nonEmpty) {
    g.played = g.rows.some((r) => r.team.wins + r.team.losses > 0);
    if (!g.played) for (const r of g.rows) r.rank = null;
  }
  return nonEmpty;
}

/** Faerbung Top 3 / letzte 2 erst ab so vielen Teams je Gruppe (User 12.12.2026):
 *  bei 5 Teams waere jede Zeile gefaerbt, bei 4 ueberschneiden sich beide. */
export const STANDING_TINT_MIN_TEAMS = 6;

/** Zeilen-Faerbung einer Gruppe? Nur mit Spielen und ab STANDING_TINT_MIN_TEAMS.
 *  Die Medaillen fuer Platz 1–3 haengen nicht daran. */
export function groupTinted(group: StandingGroupView): boolean {
  return group.played && group.rows.length >= STANDING_TINT_MIN_TEAMS;
}

/** Kopfzahl „Teams": jedes Team einmal, auch wenn es in mehreren Gruppen steht. */
export function distinctTeamCount(groups: readonly StandingGroupView[]): number {
  const seen = new Set<string>();
  for (const g of groups) for (const r of g.rows) seen.add((r.team.code || r.team.name || '').toLowerCase());
  seen.delete('');
  return seen.size;
}

// ── Kalender (Browser): Tages-Schluessel YYYY-MM-DD in der Zeitzone des Besuchers

/** Kalender-Schluessel aus LOKALEN Datumsteilen. toISOString() rechnet in UTC
 *  zurueck — lokale Mitternacht wird in DE zum Vortag 22:00. */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Lokales Datum (Mitternacht) aus einem Tages-Schluessel. */
export function dateFromDayKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Ziel des Knopfs „Naechster Spieltag": der erste Spieltag nach dem
 *  sichtbaren Zeitraum [fromKey, toKey] — nur wenn darin kein Spiel liegt.
 *  null = kein Knopf. */
export function nextMatchDayKey(
  dayKeys: Iterable<string>, fromKey: string, toKey: string, coveredFromKey: string | null = null,
): string | null {
  // Vor der Abdeckung heisst „kein Spiel" nur „nicht geladen" — sonst sprang
  // der Knopf ueber echte Spieltage hinweg (August 2026 → 03.09.).
  if (coveredFromKey !== null && fromKey < coveredFromKey) return null;
  let next: string | null = null;
  for (const k of dayKeys) {
    if (k >= fromKey && k <= toKey) return null;
    if (k > toKey && (next === null || k < next)) next = k;
  }
  return next;
}

// ── Kalender ueber 12 Monate (/api/tournaments/calendar) ───────────────────

/** Jahresliste des Kalenders: [Liga, Startzeit] je Spiel. */
export type CalendarYearEvent = readonly [leagueSlug: string, startTime: string];

/** Beginn der Jahresliste: Monatsanfang (UTC) vor `months` Monaten
 *  (User 12.12.2026: „12 Monate rollierend", heute ab 01.12.2025). */
export function calendarCoverStartMs(nowMs: number, months = 12): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, 1);
}

/** Erster ganz abgedeckter Tag (Zeitzone des Besuchers) einer Liste, deren
 *  aeltester Stand `fromMs` ist: der Tag danach — der Tag selbst ist an der
 *  Seitengrenze angeschnitten (Hauptliste 03.09.2026: 8 von 13 Spielen). */
export function firstFullDayKey(fromMs: number): string {
  const d = new Date(fromMs);
  return localDayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
}

/** Erster ganz abgedeckter Tag der Hauptliste (window=full); null = leer. */
export function mainListFromKey(startTimes: Iterable<string>): string | null {
  let min = Infinity;
  for (const s of startTimes) {
    const t = Date.parse(s);
    if (t < min) min = t;
  }
  return Number.isFinite(min) ? firstFullDayKey(min) : null;
}

/** Ligen je Kalendertag: Hauptliste ganz, Jahresliste nur fuer Tage vor dem
 *  ersten ganz abgedeckten Tag der Hauptliste (die ist frischer). Ohne
 *  Hauptliste (Abruf gescheitert) die ganze Jahresliste. */
export function calendarDayLeagues(
  main: readonly { leagueSlug: string; startTime: string }[],
  year: readonly CalendarYearEvent[] | null,
  mainFromKey: string | null,
): Record<string, Set<string>> {
  const days: Record<string, Set<string>> = {};
  const add = (slug: string, startTime: string) => {
    const t = Date.parse(startTime);
    if (!slug || !Number.isFinite(t)) return null;
    const key = localDayKey(new Date(t));
    (days[key] ??= new Set()).add(slug);
    return key;
  };
  for (const e of main) add(e.leagueSlug, e.startTime);
  for (const [slug, startTime] of year ?? []) {
    const t = Date.parse(startTime);
    if (!Number.isFinite(t)) continue;
    if (mainFromKey !== null && localDayKey(new Date(t)) >= mainFromKey) continue;
    add(slug, startTime);
  }
  return days;
}

/** Ab welchem Tag die Daten lueckenlos sind: Hauptliste und, wenn geladen,
 *  Jahresliste zusammen. null = keine Grenze bekannt (wie vor dem Umbau). */
export function calendarCoveredKey(mainFromKey: string | null, yearFromKey: string | null): string | null {
  if (mainFromKey === null) return yearFromKey;
  if (yearFromKey === null) return mainFromKey;
  return yearFromKey < mainFromKey ? yearFromKey : mainFromKey;
}

/** Kopfzahl „Teams" ohne Tabelle (Worlds, MSI, eingestellte Ligen …): jedes
 *  Team der Spiele einmal, Platzhalter „TBD" nicht (12.12.2026: 22 Ligen
 *  zeigten „0 Teams", Worlds 2026 hat 19 inkl. Play-Ins). */
export function matchTeamCount(matches: readonly { teams?: readonly { name?: string; code?: string }[] }[]): number {
  const seen = new Set<string>();
  for (const m of matches) for (const t of m.teams ?? []) seen.add((t.code || t.name || '').toLowerCase());
  seen.delete('');
  seen.delete('tbd');
  return seen.size;
}

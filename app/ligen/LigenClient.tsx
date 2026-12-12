'use client';
import { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import Nav from '../components/Nav';
import Footer from '../components/Footer';
import { useI18n, LOCALE_MAP } from '../lib/i18n';
import { parseRegion } from '../lib/regions';
import {
  localDayKey, dateFromDayKey, nextMatchDayKey, standingGroups, distinctTeamCount, groupTinted,
  mainListFromKey, calendarDayLeagues, calendarCoveredKey, firstFullDayKey, matchTeamCount,
  type LolMatchGroup, type StandingEntry, type CalendarYearEvent,
} from '../lib/lol-league-schedule';

export interface LeagueInfo {
  slug: string;
  name: string;
  region: string;
  image: string;
}

interface Team {
  name: string;
  code: string;
  image?: string;
  outcome?: string;
  gameWins?: number;
}

interface LeagueDetail {
  league: { slug: string; name: string; region: string; image: string };
  tournament: { name: string; startDate: string; endDate: string } | null;
  // Optional: alte Antworten koennen an der Edge noch Stunden ausgeliefert werden (stale-while-revalidate 6 h).
  nextTournament?: { name: string; startDate: string; endDate: string } | null;
  standings: StandingEntry[];
  matches: {
    startTime: string;
    state: string;
    blockName: string;
    teams?: Team[];
    group?: LolMatchGroup;
  }[];
  // Eingestellte Ligen: gespielte Spiele ohne Uhrzeit, nur mit Jahr (optional: alte Antworten).
  archivedResults?: { year: number; blockName: string; teams: Team[] }[];
}

// Zeile der Spiel-Listen; startTime null = Ergebnis einer eingestellten Liga (nur Jahr).
interface MatchView {
  startTime: string | null;
  year?: number;
  state: string;
  blockName: string;
  teams?: Team[];
  group?: LolMatchGroup;
}

interface ScheduleEvent {
  league: string;
  leagueSlug: string;
  startTime: string;
  state: string;
  teams?: Team[];
}

interface ProPlayer {
  proName: string;
  team: string;
  role: string;
  accounts: string[];
}

interface ProTeam {
  id: string;
  name: string;
  short: string;
}

// Aus dem Index-Derivat: nur eindeutige Namen mit Riot-ID inkl. # und Region.
interface ProLink {
  name: string;
  riotId: string;
  region: string;
}

type CalendarView = 'week' | 'month';

export default function LigenClient({ initialLeagues }: {
  /** Ligen-Uebersicht vom Server (Datei der Box, seo/page-start-mirror.ts). */
  initialLeagues: LeagueInfo[] | null;
}) {
  const { t, lang, withLang } = useI18n();
  const locale = LOCALE_MAP[lang];
  const searchParams = useSearchParams();
  const initialLeagueSlug = searchParams.get('league');
  const [leagues, setLeagues] = useState<LeagueInfo[]>(() => initialLeagues ?? []);
  const [schedule, setSchedule] = useState<ScheduleEvent[]>([]);
  const [scheduleReady, setScheduleReady] = useState(false);
  const [selectedLeague, setSelectedLeague] = useState<string | null>(null);
  const [leagueDetail, setLeagueDetail] = useState<LeagueDetail | null>(null);
  const [calendarView, setCalendarView] = useState<CalendarView>('week');
  const [calendarDate, setCalendarDate] = useState(new Date());
  // Kalender ueber 12 Monate: erst beim ersten Zurueckblaettern geladen.
  const [yearCal, setYearCal] = useState<{ events: CalendarYearEvent[]; fromKey: string } | null>(null);
  const [yearState, setYearState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [loading, setLoading] = useState(!initialLeagues);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<'standings' | 'results' | 'upcoming'>('standings');
  const [proPlayers, setProPlayers] = useState<ProPlayer[]>([]);
  const [proTeams, setProTeams] = useState<ProTeam[]>([]);
  const [proLinks, setProLinks] = useState<ProLink[]>([]);
  const detailReq = useRef(0);

  // Load leagues + schedule on mount
  useEffect(() => {
    const load = async () => {
      try {
        // Mit Startdaten nur noch den Spielplan (449 KB) — die Ligen stehen schon.
        const [leagueRes, scheduleRes] = await Promise.all([
          initialLeagues ? null : fetch('/api/tournaments/standings').then(r => r.json()).catch(() => ({ leagues: [] })),
          fetch('/api/tournaments?window=full').then(r => r.json()).catch(() => ({ tournaments: [] })),
        ]);
        if (leagueRes) setLeagues(leagueRes.leagues || []);
        setSchedule((scheduleRes.tournaments || []).map((t: any) => ({
          league: t.league,
          leagueSlug: t.leagueSlug,
          startTime: t.startTime,
          state: t.state,
          teams: t.teams,
        })));
      } catch {}

      // Load pro data separately (large files, non-blocking)
      fetch('/pro-players.json').then(r => r.json()).then(d => setProPlayers(d.players || [])).catch(() => {});
      // Index-Derivat (~33 KB) statt der kompletten SoT (~2,9 MB) — hier werden
      // nur id/name/short fuer getTeamLink gebraucht. Fallback auf die SoT nur
      // bei 404: fehlt das Derivat (npm run dev ohne Build, verlorene
      // Build-Verdrahtung), sind die Team-Links langsam statt kaputt.
      fetch('/pro-teams/index.json')
        .then(r => r.ok ? r : (r.status === 404 ? fetch('/pro-teams.json') : Promise.reject(new Error(String(r.status)))))
        .then(r => r.json())
        .then(d => { setProTeams(d.teams || []); setProLinks(Array.isArray(d.players) ? d.players : []); })
        .catch(() => {});

      setScheduleReady(true);
      setLoading(false);
    };
    load();
    // Nur beim Mount; die Startdaten aendern sich danach nicht.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open league detail automatically when arriving via ?league=SLUG (e.g. from SideDrawer match click)
  useEffect(() => {
    if (initialLeagueSlug && !selectedLeague) {
      fetchLeagueDetail(initialLeagueSlug);
      // Smooth scroll to detail view once rendered
      setTimeout(() => {
        document.getElementById('league-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 400);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLeagueSlug]);

  async function fetchLeagueDetail(slug: string) {
    setSelectedLeague(slug);
    setDetailLoading(true);
    setDetailTab('standings');
    // Schneller Ligawechsel: nur die juengste Anfrage darf schreiben.
    const req = ++detailReq.current;
    try {
      const res = await fetch(`/api/tournaments/standings?league=${slug}`, { signal: AbortSignal.timeout(15000) });
      const data = res.ok ? await res.json() : null;
      if (req !== detailReq.current) return;
      if (data?.league) {
        setLeagueDetail(data);
        // Eingestellte Liga ohne Tabelle (WQS, Duelo de Reyes): gleich die Ergebnisse.
        if (!data.standings?.length && data.archivedResults?.length) setDetailTab('results');
      } else setLeagueDetail(null);
    } catch { if (req === detailReq.current) setLeagueDetail(null); }
    finally { if (req === detailReq.current) setDetailLoading(false); }
  }

  // Calendar helpers
  // Erster ganz abgedeckter Tag der Hauptliste (ihr fruehester Tag ist angeschnitten).
  const mainFromKey = useMemo(() => mainListFromKey(schedule.map(t => t.startTime)), [schedule]);
  const calendarEvents = useMemo(
    () => calendarDayLeagues(schedule, yearCal?.events ?? null, mainFromKey),
    [schedule, yearCal, mainFromKey],
  );
  // Ab hier lueckenlos; davor heisst ein leerer Tag nur „nicht geladen".
  const coveredKey = calendarCoveredKey(mainFromKey, yearCal?.fromKey ?? null);

  const loadYearCalendar = async () => {
    if (yearState === 'loading' || yearState === 'done') return;
    setYearState('loading');
    try {
      const res = await fetch('/api/tournaments/calendar', { signal: AbortSignal.timeout(15000) });
      const data = res.ok ? await res.json() : null;
      const from = Date.parse(data?.coveredFrom);
      if (!Array.isArray(data?.events) || !Number.isFinite(from)) throw new Error('kalender');
      setYearCal({ events: data.events, fromKey: firstFullDayKey(from) });
      setYearState('done');
    } catch {
      // Naechster Zurueck-Klick versucht es erneut; bis dahin wie vor dem Umbau.
      setYearState('failed');
    }
  };

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const getWeekDays = (baseDate: Date) => {
    const start = new Date(baseDate);
    const day = start.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    start.setDate(start.getDate() + diff);
    const days: Date[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      days.push(d);
    }
    return days;
  };

  const getMonthDays = (baseDate: Date) => {
    const year = baseDate.getFullYear();
    const month = baseDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const days: (Date | null)[] = [];
    for (let i = 0; i < startOffset; i++) days.push(null);
    for (let d = 1; d <= lastDay.getDate(); d++) {
      days.push(new Date(year, month, d));
    }
    return days;
  };

  const stepCalendar = (base: Date, direction: number) => {
    const d = new Date(base);
    if (calendarView === 'week') d.setDate(d.getDate() + direction * 7);
    else d.setMonth(d.getMonth() + direction, 1);
    return d;
  };
  const navigateCalendar = (direction: number) => {
    if (direction < 0) loadYearCalendar();
    setCalendarDate(stepCalendar(calendarDate, direction));
  };

  const getLeagueName = (slug: string) => leagues.find(l => l.slug === slug)?.name || slug;

  const getTeamLink = (teamName: string, teamCode: string): string | null => {
    if (!teamName && !teamCode) return null;
    const t = proTeams.find(pt =>
      (teamName && pt.name.toLowerCase() === teamName.toLowerCase()) ||
      (teamCode && pt.short.toLowerCase() === teamCode.toLowerCase())
    );
    return t ? `/teams/${t.id}` : null;
  };

  const getPlayerSlug = (playerName: string): string | null => {
    if (!playerName) return null;
    // Konto + Region aus dem Team-Roster; ohne bekannte Region kein Link
    // (frueher fest euw1 — LCK-Pros landeten auf fremden EUW-Konten).
    const p = proLinks.find(pp => pp.name.toLowerCase() === playerName.toLowerCase());
    const region = parseRegion(p?.region);
    if (!p || !region) return null;
    const [gameName, tag] = p.riotId.split('#');
    if (!gameName || !tag) return null;
    return `/player/${encodeURIComponent(gameName)}--${encodeURIComponent(tag)}?region=${region}`;
  };

  const getTeamRoster = (teamName: string): ProPlayer[] => {
    if (!teamName) return [];
    const name = teamName.toLowerCase();
    return proPlayers.filter(p =>
      typeof p.team === 'string' && p.team.toLowerCase() === name &&
      ['Top', 'Jungle', 'Mid', 'Bot', 'Support'].includes(p.role)
    );
  };

  const dayNames = [...Array(7)].map((_, i) => {
    const d = new Date(2024, 0, i + 1); // 2024-01-01 is a Monday
    return d.toLocaleDateString(locale, { weekday: 'short' }).substring(0, 2);
  });
  const monthNames = [...Array(12)].map((_, i) => {
    return new Date(2024, i, 1).toLocaleDateString(locale, { month: 'long' });
  });

  const weekDays = calendarView === 'week' ? getWeekDays(calendarDate) : [];
  const monthDays = calendarView === 'month' ? getMonthDays(calendarDate) : [];

  // „Naechster Spieltag": nur wenn im sichtbaren Zeitraum kein Spiel liegt.
  const visibleFromKey = calendarView === 'week'
    ? (weekDays[0] ? localDayKey(weekDays[0]) : '')
    : localDayKey(new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1));
  const visibleToKey = calendarView === 'week'
    ? (weekDays[6] ? localDayKey(weekDays[6]) : '')
    : localDayKey(new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 1, 0));
  const nextMatchday = visibleFromKey && visibleToKey
    ? nextMatchDayKey(Object.keys(calendarEvents), visibleFromKey, visibleToKey, coveredKey)
    : null;
  // Zurueck nur, solange der vorige Zeitraum ganz in den Daten liegt — sonst
  // saehe z. B. der November 2025 mit dem Worlds-Finale leer aus.
  const prevStart = stepCalendar(calendarDate, -1);
  const prevFromKey = calendarView === 'week'
    ? localDayKey(getWeekDays(prevStart)[0])
    : localDayKey(new Date(prevStart.getFullYear(), prevStart.getMonth(), 1));
  const canGoBack = yearState !== 'done' || coveredKey === null || prevFromKey >= coveredKey;
  // Kreisel nur, wenn der sichtbare Zeitraum auf die Jahresliste wartet.
  const yearLoadingVisible = yearState === 'loading' && mainFromKey !== null && visibleFromKey < mainFromKey;

  const headerLabel = calendarView === 'week'
    ? `${weekDays[0]?.toLocaleDateString(locale, { day: '2-digit', month: 'short' })} – ${weekDays[6]?.toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' })}`
    : `${monthNames[calendarDate.getMonth()]} ${calendarDate.getFullYear()}`;

  const formatDate = (dateStr: string) => new Date(dateStr).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const formatTime = (dateStr: string) => new Date(dateStr).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const formatTournamentName = (slug: string) => {
    return slug
      .replace(/_/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase())
      .replace(/\b(Lec|Lck|Lpl|Lcs|Lta|Vcs|Pcs|Ljl|Nacl)\b/gi, m => m.toUpperCase())
      .replace(/\bSplit\b/g, 'Split')
      .replace(/\b(\d{4})\b/g, '$1');
  };

  // Split detail matches
  // Eingestellte Ligen: Riots Reihenfolge, ohne Uhrzeit nicht neu sortiert.
  const archivedMatches: MatchView[] = (leagueDetail?.archivedResults || [])
    .map(r => ({ startTime: null, year: r.year, state: 'completed', blockName: r.blockName, teams: r.teams }));
  const pastMatches: MatchView[] = [
    ...(leagueDetail?.matches || []).filter(m => m.state === 'completed').reverse(),
    ...archivedMatches,
  ];
  const upcomingMatches = (leagueDetail?.matches || []).filter(m => m.state === 'unstarted' || m.state === 'inProgress');
  // Tabelle in Gruppen (LCK Legend/Rise, LPL Ascend/Nirvana, Prime League Round 1 + Gruppen).
  const standingGroupViews = standingGroups(leagueDetail?.standings || []);
  // Kopfzahl „Spiele": nur das Turnier im Kopf (alte Antworten ohne group zaehlen ganz).
  const currentMatches = (leagueDetail?.matches || []).filter(m => (m.group ?? 'current') === 'current');
  const currentMatchCount = currentMatches.length + archivedMatches.length;
  // Kopfzahl „Teams": aus der Tabelle; ohne Tabelle (Worlds, MSI, eingestellte Ligen) aus denselben Spielen.
  const teamCount = standingGroupViews.length > 0
    ? distinctTeamCount(standingGroupViews)
    : matchTeamCount([...currentMatches, ...archivedMatches]);
  // Name des naechsten Turniers ueber seinem ersten kommenden Spiel.
  const nextTournamentName = leagueDetail?.nextTournament?.name && leagueDetail.nextTournament.name !== leagueDetail.tournament?.name
    ? leagueDetail.nextTournament.name
    : null;
  const firstNextIndex = nextTournamentName ? upcomingMatches.findIndex(m => m.group === 'next') : -1;

  return (
    <div className="min-h-screen bg-surface-sunken text-white">
      <Nav active="ligen" />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
        {/* Page Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold">
            <span className="text-accent">{t('ligen.title1')}</span> {t('ligen.title2')}
          </h1>
          <p className="text-fg-secondary text-sm mt-1">{t('ligen.subtitle')}</p>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
          </div>
        ) : selectedLeague ? (
          /* ── League Detail View ── */
          <div id="league-detail">
            <button
              onClick={() => { setSelectedLeague(null); setLeagueDetail(null); }}
              className="flex items-center gap-2 text-fg-secondary hover:text-white transition-colors mb-4"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
              <span className="text-sm">{t('ligen.back')}</span>
            </button>

            {detailLoading ? (
              <div className="flex items-center justify-center py-20">
                <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
              </div>
            ) : !leagueDetail ? (
              <div className="bg-surface-base rounded-xl border border-border-subtle py-12 text-center text-fg-muted">
                {t('ligen.loadError')}
              </div>
            ) : (
              <>
                {/* League header */}
                <div className="flex items-center gap-4 mb-6 bg-gradient-to-r from-surface-base to-surface-sunken rounded-xl border border-border-subtle p-5">
                  {leagueDetail.league.image && (
                    <img src={leagueDetail.league.image} alt="" className="w-14 h-14 rounded-xl object-contain bg-surface-raised p-1.5 flex-shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <h2 className="text-xl font-bold truncate">{leagueDetail.league.name}</h2>
                    <p className="text-fg-secondary text-sm">
                      {leagueDetail.league.region}
                      {leagueDetail.tournament && ` · ${formatTournamentName(leagueDetail.tournament.name)}`}
                    </p>
                  </div>
                  {/* Quick stats */}
                  <div className="hidden sm:flex gap-4">
                    <div className="text-center">
                      <div className="text-lg font-bold text-white">{teamCount}</div>
                      <div className="text-[10px] text-fg-muted uppercase tracking-wider">{t('ligen.teams')}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-lg font-bold text-white">{currentMatchCount}</div>
                      <div className="text-[10px] text-fg-muted uppercase tracking-wider">{t('ligen.games')}</div>
                    </div>
                  </div>
                </div>

                {/* Sub-tabs */}
                <div className="flex gap-1 bg-surface-base rounded-xl border border-border-subtle p-1 mb-5">
                  {[
                    { key: 'standings' as const, label: t('ligen.standings'), icon: 'M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z' },
                    { key: 'upcoming' as const, label: `${t('ligen.upcoming')} (${upcomingMatches.length})`, icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
                    { key: 'results' as const, label: `${t('ligen.results')} (${pastMatches.length})`, icon: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z' },
                  ].map(tab => (
                    <button
                      key={tab.key}
                      onClick={() => setDetailTab(tab.key)}
                      className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-medium transition-all ${
                        detailTab === tab.key
                          ? 'bg-surface-overlay text-accent shadow-sm'
                          : 'text-fg-secondary hover:text-white'
                      }`}
                    >
                      <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                      </svg>
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Standings */}
                {detailTab === 'standings' && (
                  <div className="bg-surface-base rounded-xl border border-border-subtle overflow-hidden">
                    {standingGroupViews.length === 0 ? (
                      <div className="py-12 text-center text-fg-muted">{t('ligen.noStandings')}</div>
                    ) : (
                      <table className="w-full">
                        <thead>
                          <tr className="border-b-2 border-border-subtle text-fg-muted text-[10px] uppercase tracking-widest">
                            <th className="px-3 sm:px-4 py-3 text-center w-10">#</th>
                            <th className="px-3 sm:px-4 py-3 text-left">Team</th>
                            <th className="px-2 py-3 text-center w-12">{t('ligen.winsShort')}</th>
                            <th className="px-2 py-3 text-center w-12">{t('ligen.lossesShort')}</th>
                            <th className="px-2 py-3 text-center w-16">{t('ligen.record')}</th>
                            <th className="px-3 sm:px-4 py-3 text-left hidden md:table-cell">{t('teams.players')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {standingGroupViews.map((group, gi) => [
                            standingGroupViews.length > 1 && (
                              <tr key={`g-${group.key}`} className="border-b border-surface-raised">
                                <td colSpan={6} className={`px-3 sm:px-4 pb-2 text-[11px] font-medium uppercase tracking-wider text-fg-muted ${gi > 0 ? 'pt-5' : 'pt-3'}`}>
                                  {group.name}
                                </td>
                              </tr>
                            ),
                            ...group.rows.map((row, ri) => {
                                // Platz = Riots Wertung (Gleichstand 1, 2, 2, 4); vor dem ersten Spiel keiner.
                                const { rank, position } = row;
                                const team = { ...row.team, name: row.team.name || '', code: row.team.code || '' };
                                const link = getTeamLink(team.name, team.code);
                                const total = team.wins + team.losses;
                                const wr = total > 0 ? Math.round((team.wins / total) * 100) : 0;
                                const wrBar = total > 0 ? (team.wins / total) * 100 : 50;
                                const roster = getTeamRoster(team.name);
                                const tinted = groupTinted(group);
                                const isTop3 = tinted && rank !== null && rank <= 3;
                                const isBottom2 = tinted && position > group.rows.length - 2;

                                return (
                                  <tr
                                    key={`${group.key}-${ri}`}
                                    className={`border-b border-surface-raised hover:bg-surface-raised/80 transition-colors ${
                                      isTop3 ? 'bg-accent/[0.03]' : isBottom2 ? 'bg-red-500/[0.02]' : ''
                                    }`}
                                  >
                                    <td className="px-3 sm:px-4 py-3 text-center">
                                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                                        rank === 1 ? 'bg-accent-a20 text-accent' :
                                        rank === 2 ? 'bg-fg-secondary/20 text-fg-secondary' :
                                        rank === 3 ? 'bg-[#b87333]/20 text-[#b87333]' :
                                        'text-fg-muted'
                                      }`}>
                                        {rank ?? '—'}
                                      </div>
                                    </td>
                                    <td className="px-3 sm:px-4 py-3">
                                      <div className="flex items-center gap-3">
                                        {team.image ? (
                                          <img src={team.image} alt="" className="w-8 h-8 rounded-md object-contain bg-surface-raised p-0.5 flex-shrink-0" />
                                        ) : (
                                          <div className="w-8 h-8 rounded-md bg-surface-raised flex-shrink-0" />
                                        )}
                                        <div className="min-w-0">
                                          {link ? (
                                            <Link href={withLang(link)} className="text-sm font-semibold text-white hover:text-accent transition-colors block truncate">
                                              {team.name}
                                            </Link>
                                          ) : (
                                            <span className="text-sm font-semibold text-white block truncate">{team.name}</span>
                                          )}
                                          <span className="text-[10px] text-fg-muted hidden sm:inline">{team.code}</span>
                                        </div>
                                      </div>
                                    </td>
                                    <td className="px-2 py-3 text-center">
                                      <span className="text-sm font-bold text-green-400">{team.wins}</span>
                                    </td>
                                    <td className="px-2 py-3 text-center">
                                      <span className="text-sm font-bold text-red-400">{team.losses}</span>
                                    </td>
                                    <td className="px-2 py-3">
                                      <div className="flex flex-col items-center gap-1">
                                        <span className={`text-xs font-bold ${wr >= 60 ? 'text-green-400' : wr >= 40 ? 'text-fg-secondary' : 'text-red-400'}`}>
                                          {total > 0 ? `${wr}%` : '—'}
                                        </span>
                                        {total > 0 && (
                                          <div className="w-full h-1 bg-red-400/30 rounded-full overflow-hidden">
                                            <div className="h-full bg-green-400/80 rounded-full" style={{ width: `${wrBar}%` }} />
                                          </div>
                                        )}
                                      </div>
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 hidden md:table-cell">
                                      <div className="flex gap-1.5 flex-wrap">
                                        {roster.map(player => {
                                          const playerLink = getPlayerSlug(player.proName);
                                          const roleColors: Record<string, string> = {
                                            Top: 'text-blue-400', Jungle: 'text-green-400', Mid: 'text-purple-400',
                                            Bot: 'text-red-400', Support: 'text-yellow-400',
                                          };
                                          return (
                                            <span key={player.proName} className="inline-flex items-center gap-0.5">
                                              <span className={`text-[9px] ${roleColors[player.role] || 'text-fg-muted'}`}>●</span>
                                              {playerLink ? (
                                                <Link href={withLang(playerLink)} className="text-[11px] text-fg-secondary hover:text-accent transition-colors">
                                                  {player.proName}
                                                </Link>
                                              ) : (
                                                <span className="text-[11px] text-fg-muted">{player.proName}</span>
                                              )}
                                            </span>
                                          );
                                        })}
                                      </div>
                                    </td>
                                  </tr>
                                );
                            }),
                          ])}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {/* Upcoming Matches */}
                {detailTab === 'upcoming' && (
                  <div className="space-y-2">
                    {upcomingMatches.length === 0 ? (
                      <div className="bg-surface-base rounded-xl border border-border-subtle py-12 text-center text-fg-muted">
                        {t('ligen.noUpcoming')}
                      </div>
                    ) : upcomingMatches.map((match, i) => (
                      <div key={`up-${i}`}>
                        {i === firstNextIndex && nextTournamentName && (
                          <div className={`text-[11px] font-medium uppercase tracking-wider text-fg-muted px-1 pb-2 ${i > 0 ? 'pt-3' : ''}`}>
                            {formatTournamentName(nextTournamentName)}
                          </div>
                        )}
                        <MatchRow match={match} formatDate={formatDate} formatTime={formatTime} getTeamLink={getTeamLink} />
                      </div>
                    ))}
                  </div>
                )}

                {/* Past Results */}
                {detailTab === 'results' && (
                  <div className="space-y-2">
                    {pastMatches.length === 0 ? (
                      <div className="bg-surface-base rounded-xl border border-border-subtle py-12 text-center text-fg-muted">
                        {t('ligen.noResults')}
                      </div>
                    ) : pastMatches.map((match, i) => (
                      <MatchRow key={`past-${i}`} match={match} formatDate={formatDate} formatTime={formatTime} getTeamLink={getTeamLink} />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          /* ── Calendar + League List ── */
          <>
            {/* Calendar — erst mit dem Spielplan aus dem Browser: Datum, Wochentag
                und Uhrzeit haengen an der Zeitzone des Besuchers, der Server rechnet
                in UTC (sonst Hydration-Fehler). Bis dahin ein leerer Rahmen. */}
            {scheduleReady ? (
            <div className="bg-surface-base rounded-xl border border-border-subtle p-4 mb-6">
              {/* Calendar header */}
              <div className="flex flex-wrap items-center justify-between gap-y-2 mb-4">
                <div className="flex gap-1 bg-surface-raised rounded-lg p-0.5">
                  <button
                    onClick={() => setCalendarView('week')}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      calendarView === 'week' ? 'bg-accent-a20 text-accent' : 'text-fg-secondary hover:text-white'
                    }`}
                  >
                    {t('cal.week')}
                  </button>
                  <button
                    onClick={() => setCalendarView('month')}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      calendarView === 'month' ? 'bg-accent-a20 text-accent' : 'text-fg-secondary hover:text-white'
                    }`}
                  >
                    {t('cal.month')}
                  </button>
                </div>

                <div className="flex items-center gap-2 text-sm font-medium text-white">
                  {headerLabel}
                  {yearLoadingVisible && (
                    <span className="w-3 h-3 border-2 border-fg-muted border-t-transparent rounded-full animate-spin" aria-hidden="true" />
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button onClick={() => navigateCalendar(-1)} disabled={!canGoBack} className="p-1.5 text-fg-secondary hover:text-white transition-colors rounded hover:bg-surface-raised disabled:opacity-30 disabled:pointer-events-none">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
                  </button>
                  <button
                    onClick={() => setCalendarDate(new Date())}
                    className="px-3 py-1 text-xs text-accent hover:text-white transition-colors font-medium rounded hover:bg-surface-raised"
                  >
                    {t('cal.today')}
                  </button>
                  <button onClick={() => navigateCalendar(1)} className="p-1.5 text-fg-secondary hover:text-white transition-colors rounded hover:bg-surface-raised">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
                  </button>
                  {nextMatchday && (
                    <button
                      onClick={() => setCalendarDate(dateFromDayKey(nextMatchday))}
                      className="px-3 py-1 text-xs text-accent hover:text-white transition-colors font-medium rounded hover:bg-surface-raised"
                    >
                      {t('cal.nextMatchday')}
                    </button>
                  )}
                </div>
              </div>

              {/* Day headers */}
              <div className="grid grid-cols-7 gap-1 mb-1">
                {dayNames.map(d => (
                  <div key={d} className="text-center text-[10px] text-fg-muted font-medium py-1">{d}</div>
                ))}
              </div>

              {/* Calendar grid */}
              {calendarView === 'week' ? (
                <div className="grid grid-cols-7 gap-1">
                  {weekDays.map((day, i) => {
                    const key = localDayKey(day);
                    const events = calendarEvents[key];
                    const isToday = day.toDateString() === today.toDateString();
                    return (
                      <div
                        key={i}
                        className={`rounded-lg p-2 min-h-[80px] border transition-colors ${
                          isToday ? 'border-accent-a50 bg-accent-a5' : 'border-border-subtle bg-surface-sunken'
                        }`}
                      >
                        <div className={`text-xs font-medium mb-1.5 ${isToday ? 'text-accent' : 'text-fg-secondary'}`}>
                          {day.getDate()}. {day.toLocaleDateString(locale, { month: 'short' })}
                        </div>
                        {events && Array.from(events).map(slug => (
                          <button
                            key={slug}
                            onClick={() => fetchLeagueDetail(slug)}
                            className="block w-full text-left text-[10px] text-accent hover:text-white truncate leading-relaxed transition-colors"
                            title={getLeagueName(slug)}
                          >
                            {getLeagueName(slug)}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-7 gap-1">
                  {monthDays.map((day, i) => {
                    if (!day) return <div key={`empty-${i}`} className="min-h-[48px]" />;
                    const key = localDayKey(day);
                    const events = calendarEvents[key];
                    const isToday = day.toDateString() === today.toDateString();
                    return (
                      <div
                        key={i}
                        className={`rounded p-1.5 min-h-[48px] border transition-colors ${
                          isToday ? 'border-accent-a50 bg-accent-a5' : events ? 'border-border-subtle bg-surface-sunken' : 'border-transparent'
                        }`}
                      >
                        <div className={`text-[10px] font-medium ${isToday ? 'text-accent' : 'text-fg-secondary'}`}>
                          {day.getDate()}
                        </div>
                        {events && Array.from(events).map(slug => (
                          <button
                            key={slug}
                            onClick={() => fetchLeagueDetail(slug)}
                            className="block w-full text-left text-[11px] text-accent hover:text-white truncate leading-snug mt-0.5 transition-colors"
                            title={getLeagueName(slug)}
                          >
                            {getLeagueName(slug)}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            ) : (
              <div className="bg-surface-base rounded-xl border border-border-subtle p-4 mb-6 min-h-[186px]" aria-hidden="true" />
            )}

            {/* League list */}
            <h2 className="text-lg font-bold mb-3">{t('ligen.allLeagues')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {[...leagues].sort((a, b) => a.name.localeCompare(b.name, locale)).map(league => (
                <button
                  key={league.slug}
                  onClick={() => fetchLeagueDetail(league.slug)}
                  className="flex items-center gap-3 p-4 bg-surface-base rounded-xl border border-border-subtle hover:border-accent-a50 transition-all text-left group"
                >
                  {league.image ? (
                    <img src={league.image} alt="" className="w-10 h-10 rounded-lg object-contain bg-surface-raised p-1 flex-shrink-0" />
                  ) : (
                    <div className="w-10 h-10 rounded-lg bg-surface-raised flex items-center justify-center flex-shrink-0">
                      <svg className="w-5 h-5 text-fg-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                      </svg>
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-white group-hover:text-accent transition-colors truncate">{league.name}</div>
                    {league.region && <div className="text-xs text-fg-muted">{league.region}</div>}
                  </div>
                  <svg className="w-4 h-4 text-fg-muted group-hover:text-accent transition-colors flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              ))}
            </div>
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}

/* ── Match Row Component ── */
function MatchRow({ match, formatDate, formatTime, getTeamLink }: {
  match: MatchView;
  formatDate: (d: string) => string;
  formatTime: (d: string) => string;
  getTeamLink: (name: string, code: string) => string | null;
}) {
  const team1 = match.teams?.[0];
  const team2 = match.teams?.[1];
  const isLive = match.state === 'inProgress';

  return (
    <div className={`flex items-center gap-4 p-4 bg-surface-base rounded-xl border transition-colors ${
      isLive ? 'border-red-500/30 bg-red-500/5' : 'border-border-subtle'
    }`}>
      {/* Date/Time */}
      <div className="text-center flex-shrink-0 w-16">
        {match.startTime ? (
          <>
            <div className="text-[10px] text-fg-muted">{formatDate(match.startTime)}</div>
            <div className={`text-xs font-medium ${isLive ? 'text-red-400' : 'text-fg-secondary'}`}>
              {isLive ? 'LIVE' : formatTime(match.startTime)}
            </div>
          </>
        ) : (
          // Eingestellte Liga: Riot kennt nur noch das Turnierjahr.
          <div className="text-xs font-medium text-fg-secondary">{match.year}</div>
        )}
        {match.blockName && <div className="text-[9px] text-fg-muted mt-0.5">{match.blockName}</div>}
      </div>

      {/* Teams */}
      {team1 && team2 && (
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="flex-1 flex items-center gap-2 justify-end min-w-0">
            <TeamLink team={team1} getTeamLink={getTeamLink} />
            {team1.image && <img src={team1.image} alt="" className="w-6 h-6 rounded flex-shrink-0" />}
          </div>

          <div className="flex items-center gap-1.5 px-3 flex-shrink-0">
            <span className={`text-sm font-bold ${team1.outcome === 'win' ? 'text-green-400' : 'text-fg-secondary'}`}>
              {match.state !== 'unstarted' ? team1.gameWins : '-'}
            </span>
            <span className="text-fg-muted text-xs">:</span>
            <span className={`text-sm font-bold ${team2.outcome === 'win' ? 'text-green-400' : 'text-fg-secondary'}`}>
              {match.state !== 'unstarted' ? team2.gameWins : '-'}
            </span>
          </div>

          <div className="flex-1 flex items-center gap-2 min-w-0">
            {team2.image && <img src={team2.image} alt="" className="w-6 h-6 rounded flex-shrink-0" />}
            <TeamLink team={team2} getTeamLink={getTeamLink} />
          </div>
        </div>
      )}
    </div>
  );
}

function TeamLink({ team, getTeamLink }: { team: Team; getTeamLink: (name: string, code: string) => string | null }) {
  const { withLang } = useI18n();
  const link = getTeamLink(team.name, team.code);
  const cls = `text-sm truncate ${
    team.outcome === 'win' ? 'text-green-400 font-medium' :
    team.outcome === 'loss' ? 'text-fg-muted' : 'text-white'
  }`;

  return link ? (
    <Link href={withLang(link)} className={`${cls} hover:text-accent transition-colors`}>{team.name}</Link>
  ) : (
    <span className={cls}>{team.name}</span>
  );
}

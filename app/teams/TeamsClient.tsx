'use client';
import { useState, useEffect, useMemo } from 'react';
import Nav from '../components/Nav';
import Footer from '../components/Footer';
import ApiUnavailable from '../components/ApiUnavailable';
import PageHero from '../components/PageHero';
import { useI18n } from '../lib/i18n';
import AppLink from '../components/AppLink';

/**
 * Ein Eintrag aus public/pro-teams/listing.json — vorberechnet von
 * scripts/build-pro-teams-derivate.mjs. Kommt ein Feld dazu, muss es dort in die
 * Projektion UND hier ins Interface; der Selbsttest des Builders pinnt das.
 */
export interface TeamSummary {
  id: string;
  name: string;
  short: string;
  region: string;
  logo: string | null;
  rosterCount: number;
  playerCount: number;
  staffCount: number;
  /** trophies.length — NICHT die Summe der drei Farben (eine vierte Art fehlte sonst stumm). */
  trophyTotal: number;
  trophyCounts: { gold: number; silver: number; bronze: number };
  totalPrizeMoney: number;
  /** Preisgeld je Jahr; undatierte Preise stecken in keinem Jahr, nur in totalPrizeMoney. */
  prizeByYear: Record<string, number>;
}

type SortKey = 'prize' | 'name' | 'trophies' | 'seasonPrize' | 'roster';

// Die ersten Logos sofort, der Rest (bis ~440 Bilder) erst beim Scrollen.
const LOGOS_EAGER = 12;

const TROPHY_ICONS: Record<string, string> = {
  gold: '#f0c040',
  silver: '#c0c0c0',
  bronze: '#cd7f32',
};

const REGION_FILTERS = [
  { value: 'all', label: 'Alle' },
  { value: 'Korea', label: 'KR' },
  { value: 'China', label: 'CN' },
  { value: 'Europe', label: 'EU' },
  { value: 'North America', label: 'NA' },
  { value: 'Southeast Asia', label: 'SEA' },
  { value: 'Brazil', label: 'BR' },
  { value: 'Japan', label: 'JP' },
  { value: 'Turkey', label: 'TR' },
];

function getSeasonPrize(team: TeamSummary, season: string): number {
  if (season === 'all') return team.totalPrizeMoney;
  return team.prizeByYear?.[season] || 0;
}

/** Nur die SoT-Felder, die die Notfall-Projektion unten anfasst. */
interface SotTeam {
  id: string;
  name: string;
  short: string;
  region: string;
  logo?: string | null;
  roster?: { isPlayer?: boolean }[];
  results?: { date?: string; prizeUSD?: number }[];
  trophies?: { trophy?: string | null }[];
  totalPrizeMoney?: number;
}

/**
 * Notfall-Projektion aus der rohen SoT — nur wenn /pro-teams/listing.json mit 404
 * antwortet (lokaler Dev ohne Build, verlorene Build-Verdrahtung). Rechnet exakt
 * dasselbe wie scripts/build-pro-teams-derivate.mjs, damit keine Zahl kippt;
 * dann eben mit 2,9 MB statt 200 KB. Spiegel-Pflicht: Aenderungen an der
 * Projektion muessen hier UND im Builder passieren (Builder-Test prueft die SoT-Felder).
 */
function projectFromSot(rawTeams: SotTeam[]): { teams: TeamSummary[]; seasons: string[] } {
  const years = new Set<string>();
  const teams = rawTeams.map(team => {
    const roster = team.roster || [];
    const trophies = team.trophies || [];
    const trophyCounts = { gold: 0, silver: 0, bronze: 0 };
    const prizeByYear: Record<string, number> = {};
    for (const tr of trophies) {
      if (tr.trophy && tr.trophy in trophyCounts) trophyCounts[tr.trophy as keyof typeof trophyCounts] += 1;
    }
    for (const r of team.results || []) {
      const y = typeof r.date === 'string' && r.date.length >= 4 ? r.date.slice(0, 4) : null;
      if (!y) continue;
      years.add(y);
      prizeByYear[y] = (prizeByYear[y] || 0) + (r.prizeUSD || 0);
    }
    return {
      id: team.id, name: team.name, short: team.short, region: team.region,
      logo: team.logo ?? null,
      rosterCount: roster.length,
      playerCount: roster.filter(m => m.isPlayer).length,
      staffCount: roster.filter(m => !m.isPlayer).length,
      trophyTotal: trophies.length,
      trophyCounts,
      totalPrizeMoney: team.totalPrizeMoney || 0,
      prizeByYear,
    };
  });
  return { teams, seasons: Array.from(years).sort((a, b) => b.localeCompare(a)) };
}

export default function TeamsClient({ initial }: {
  /** Dieselbe Liste vom Server (public/pro-teams/listing.json, seo/page-start-teams.ts). */
  initial: { teams: TeamSummary[]; seasons: string[] } | null;
}) {
  const [teams, setTeams] = useState<TeamSummary[]>(() => initial?.teams ?? []);
  const [seasons, setSeasons] = useState<string[]>(() => initial?.seasons ?? []);
  const [loading, setLoading] = useState(!initial);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [regionFilter, setRegionFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('prize');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [season, setSeason] = useState('all');
  const { t, withLang } = useI18n();

  useEffect(() => {
    // Startdaten sind schon die ganze Liste; neu laden nur nach „Erneut versuchen".
    if (initial && reloadKey === 0) return;
    // Listing-Derivat (~204 KB) statt der kompletten SoT (~2,9 MB). Alle hier
    // sichtbaren Zahlen sind darin vorberechnet — kein Nachladen, kein Skelett.
    fetch('/pro-teams/listing.json')
      .then(async r => {
        if (r.ok) {
          const data = await r.json();
          return { teams: (data.teams || []) as TeamSummary[], seasons: (data.seasons || []) as string[] };
        }
        if (r.status !== 404) throw new Error(String(r.status));
        const sot = await fetch('/pro-teams.json');
        if (!sot.ok) throw new Error(String(sot.status));
        return projectFromSot(((await sot.json()).teams || []) as SotTeam[]);
      })
      .then(({ teams: list, seasons: years }) => { setTeams(list); setSeasons(years); setLoading(false); })
      .catch(() => { setFailed(true); setLoading(false); });
  }, [reloadKey, initial]);

  const seasonYears = useMemo(() => ['all', ...seasons], [seasons]);

  const filtered = useMemo(() => {
    let result = teams.filter(t => {
      if (regionFilter !== 'all' && !t.region.toLowerCase().includes(regionFilter.toLowerCase())) return false;
      if (search && !t.name.toLowerCase().includes(search.toLowerCase()) && !t.short.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });

    result.sort((a, b) => {
      const dir = sortDir === 'desc' ? -1 : 1;
      switch (sortKey) {
        case 'prize':
          return (a.totalPrizeMoney - b.totalPrizeMoney) * dir;
        case 'name':
          return a.name.localeCompare(b.name) * dir;
        case 'trophies':
          return (a.trophyTotal - b.trophyTotal) * dir;
        case 'seasonPrize':
          return (getSeasonPrize(a, season) - getSeasonPrize(b, season)) * dir;
        case 'roster':
          return (a.playerCount - b.playerCount) * dir;
        default:
          return 0;
      }
    });

    return result;
  }, [teams, regionFilter, search, sortKey, sortDir, season]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    } else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
      if (key === 'seasonPrize' && season === 'all' && seasonYears.length > 1) {
        setSeason(seasonYears[1]); // default to latest year
      }
    }
  };

  const formatPrize = (v: number) => {
    if (v >= 1_000_000) return '$' + (v / 1_000_000).toFixed(2) + 'M';
    if (v >= 1_000) return '$' + (v / 1_000).toFixed(0) + 'k';
    if (v > 0) return '$' + v.toLocaleString('de-DE');
    return '-';
  };

  const SortBtn = ({ label, sKey }: { label: string; sKey: SortKey }) => (
    <button
      onClick={() => handleSort(sKey)}
      className={`px-3 py-1.5 rounded text-xs font-medium transition-colors flex items-center gap-1 ${
        sortKey === sKey
          ? 'bg-accent-a15 text-accent border border-accent-a30'
          : 'bg-surface-raised text-fg-secondary hover:text-white hover:bg-[#1a2438]'
      }`}
    >
      {label}
      {sortKey === sKey && (
        <span className="text-[10px]">{sortDir === 'desc' ? '\u25BC' : '\u25B2'}</span>
      )}
    </button>
  );

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav />

      <PageHero title={t('teams.title')} subtitle={t('teams.subtitle')} leftChampion="Jayce" rightChampion="Viktor" />

      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
        {/* Filters */}
        <div className="bg-surface-base border border-border-subtle rounded p-4 mb-4">
          <div className="flex flex-wrap items-start gap-4">
            <div>
              <div className="text-fg-secondary text-xs mb-2">{t('lb.region')}</div>
              <div className="flex flex-wrap gap-1">
                {REGION_FILTERS.map(r => (
                  <button
                    key={r.value}
                    onClick={() => setRegionFilter(r.value)}
                    className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                      regionFilter === r.value
                        ? 'bg-accent text-surface-sunken'
                        : 'bg-surface-raised text-fg-secondary hover:text-white hover:bg-[#1a2438]'
                    }`}
                  >
                    {r.value === 'all' ? t('common.all') : r.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm:ml-auto">
              <div className="text-fg-secondary text-xs mb-2">{t('teams.search')}</div>
              <input
                type="text"
                placeholder={t('teams.searchPlaceholder')}
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="bg-surface-raised border border-border-default rounded px-3 py-1.5 text-white text-xs outline-none placeholder-fg-muted w-48"
              />
            </div>
          </div>
        </div>

        {/* Sort controls */}
        <div className="bg-surface-base border border-border-subtle rounded p-4 mb-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-fg-secondary text-xs mr-1">{t('teams.sort')}:</div>
            <SortBtn label={t('teams.prizeTotal')} sKey="prize" />
            <SortBtn label={t('teams.prizeSeason')} sKey="seasonPrize" />
            <SortBtn label={t('teams.trophies')} sKey="trophies" />
            <SortBtn label={t('teams.name')} sKey="name" />
            <SortBtn label={t('teams.roster')} sKey="roster" />

            {/* Season picker — shown when sorting by season */}
            {sortKey === 'seasonPrize' && (
              <div className="flex items-center gap-2 ml-2">
                <span className="text-fg-muted text-xs">{t('teams.season')}:</span>
                <select
                  value={season}
                  onChange={e => setSeason(e.target.value)}
                  className="bg-surface-raised border border-border-default rounded px-2 py-1 text-white text-xs outline-none"
                >
                  {seasonYears.map(y => (
                    <option key={y} value={y}>{y === 'all' ? t('teams.allSeasons') : y}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {/* Stats — waehrend des Ladens „—" statt einer falschen 0 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
          <div className="bg-surface-base border border-border-subtle rounded p-3 text-center">
            <div className="text-fg-secondary text-xs">{t('teams.count')}</div>
            <div className="text-white text-xl font-medium">{loading ? '—' : filtered.length}</div>
          </div>
          <div className="bg-surface-base border border-border-subtle rounded p-3 text-center">
            <div className="text-fg-secondary text-xs">{t('teams.withRoster')}</div>
            <div className="text-white text-xl font-medium">{loading ? '—' : filtered.filter(t => t.rosterCount > 0).length}</div>
          </div>
          <div className="bg-surface-base border border-border-subtle rounded p-3 text-center">
            <div className="text-fg-secondary text-xs">{t('teams.withTitles')}</div>
            <div className="text-white text-xl font-medium">{loading ? '—' : filtered.filter(t => t.trophyTotal > 0).length}</div>
          </div>
          <div className="bg-surface-base border border-border-subtle rounded p-3 text-center">
            <div className="text-fg-secondary text-xs">{t('teams.totalPrize')}</div>
            <div className="text-accent text-xl font-medium">{loading ? '—' : formatPrize(filtered.reduce((s, t) => s + t.totalPrizeMoney, 0))}</div>
          </div>
        </div>

        {/* Teams List */}
        {loading ? (
          <div className="text-center text-fg-secondary py-20">{t('teams.loading')}</div>
        ) : failed ? (
          <ApiUnavailable badge={false} messageKey="error.temporarilyUnavailable" onRetry={() => { setFailed(false); setLoading(true); setReloadKey(k => k + 1); }} />
        ) : filtered.length === 0 ? (
          <div className="text-center text-fg-muted py-20">{t('teams.noTeams')}</div>
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((team, idx) => {
              const seasonPrize = sortKey === 'seasonPrize' && season !== 'all' ? getSeasonPrize(team, season) : null;
              const { gold: goldCount, silver: silverCount, bronze: bronzeCount } = team.trophyCounts;

              return (
                <AppLink
                  key={team.id}
                  href={withLang(`/teams/${team.id}`)}
                  className="bg-surface-base border border-border-subtle rounded p-4 hover:border-accent-a40 transition-colors group"
                >
                  <div className="flex items-center gap-3 sm:gap-4">
                    {/* Rank */}
                    <div className={`text-sm font-medium w-8 text-center flex-shrink-0 ${
                      idx === 0 ? 'text-yellow-400' : idx === 1 ? 'text-gray-300' : idx === 2 ? 'text-amber-600' : 'text-fg-muted'
                    }`}>
                      {idx + 1}
                    </div>

                    {/* Logo */}
                    {team.logo ? (
                      <img src={team.logo} alt={team.short} loading={idx < LOGOS_EAGER ? undefined : 'lazy'} className="w-10 h-10 rounded object-contain bg-surface-raised p-1 flex-shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded bg-surface-raised flex items-center justify-center text-accent text-sm font-bold flex-shrink-0">
                        {team.short}
                      </div>
                    )}

                    {/* Name + Region */}
                    <div className="flex-1 min-w-0">
                      <div className="text-white text-sm font-medium group-hover:text-accent transition-colors truncate">{team.name}</div>
                      <div className="text-fg-muted text-xs">{team.region} · {team.playerCount} {t('teams.players')}{team.staffCount > 0 ? ` · ${team.staffCount} ${t('team.staff')}` : ''}</div>
                    </div>

                    {/* Trophies compact */}
                    <div className="hidden sm:flex items-center gap-2 flex-shrink-0">
                      {goldCount > 0 && (
                        <span className="flex items-center gap-0.5 text-xs" style={{ color: '#f0c040' }}>
                          <span className="text-sm">{'\u2605'}</span>{goldCount}
                        </span>
                      )}
                      {silverCount > 0 && (
                        <span className="flex items-center gap-0.5 text-xs" style={{ color: '#c0c0c0' }}>
                          <span className="text-sm">{'\u2606'}</span>{silverCount}
                        </span>
                      )}
                      {bronzeCount > 0 && (
                        <span className="flex items-center gap-0.5 text-xs" style={{ color: '#cd7f32' }}>
                          <span className="text-sm">{'\u25CF'}</span>{bronzeCount}
                        </span>
                      )}
                    </div>

                    {/* Prize */}
                    <div className="text-right flex-shrink-0">
                      <div className="text-accent text-sm font-medium">
                        {formatPrize(team.totalPrizeMoney)}
                      </div>
                      {seasonPrize !== null && seasonPrize > 0 && (
                        <div className="text-fg-secondary text-xs">
                          {season}: {formatPrize(seasonPrize)}
                        </div>
                      )}
                    </div>
                  </div>
                </AppLink>
              );
            })}
          </div>
        )}

        <Footer />
      </div>
    </main>
  );
}

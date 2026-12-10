'use client';
import { useState, useEffect, useMemo } from 'react';
import { withAlpha } from '../../lib/color';
import { useParams } from 'next/navigation';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import TeamSynergy from '../../components/TeamSynergy';
import { useI18n } from '../../lib/i18n';
import AppLink from '../../components/AppLink';

const TROPHY_COLORS: Record<string, string> = {
  gold: '#f0c040',
  silver: '#c0c0c0',
  bronze: '#cd7f32',
};

const ROLE_ICONS: Record<string, string> = {
  Top: '\u2191',      // ↑
  Jungle: '\u2726',   // ✦
  Mid: '\u25C6',      // ◆
  ADC: '\u2694',      // ⚔
  Support: '\u271A',  // ✚
  Coach: '\u{1F4CB}', // clipboard
  Analyst: '\u{1F4CA}', // chart
  Manager: '\u{1F464}', // person
};

export default function TeamDetailPage() {
  const { id } = useParams();
  const { t, withLang } = useI18n();
  const [team, setTeam] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Neues Team oder „Erneut versuchen": Ladeanzeige schon beim Rendern setzen
  // (React-Muster „State bei Prop-Wechsel anpassen"), nicht erst im Effekt.
  const loadKey = `${id}|${reloadKey}`;
  const [shownLoad, setShownLoad] = useState(loadKey);
  if (shownLoad !== loadKey) {
    setShownLoad(loadKey);
    setLoading(true);
    setFailed(false);
  }

  useEffect(() => {
    // Die Detail-Datei wird direkt aus dem URL-Param adressiert — kein
    // Wasserfall über ein Listing, also genau ein Fetch (~3,6 KB statt 2,9 MB).
    // Fallback auf die SoT nur bei 404 (Derivat nicht gebaut/deployed).
    let alive = true;
    (async () => {
      try {
        const direct = await fetch(`/pro-teams/teams/${encodeURIComponent(String(id))}.json`);
        if (direct.ok) return await direct.json();
        if (direct.status !== 404) throw new Error(String(direct.status));
        const sot = await fetch('/pro-teams.json');
        if (!sot.ok) throw new Error(String(sot.status));
        const data = await sot.json();
        // Unbekannte ID: das Derivat antwortet ebenfalls mit 404, hier ist der
        // Unterschied „Team existiert nicht" vs „Laden kaputt" entscheidbar.
        return (data.teams || []).find((x: any) => x.id === id) || null;
      } catch {
        return undefined;
      }
    })().then(result => {
      if (!alive) return;
      // undefined = Laden gescheitert (Netz/5xx) → Fehlerzustand.
      // null = geladen, aber kein Team mit dieser ID → team.notFound.
      if (result === undefined) setFailed(true);
      else setTeam(result);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [id, reloadKey]);

  if (loading) {
    return (
      <main className="min-h-screen bg-surface-page">
        <Nav />
        <div className="text-center text-fg-secondary py-20">{t('teams.loading')}</div>
      </main>
    );
  }

  if (failed) {
    return (
      <main className="min-h-screen bg-surface-page">
        <Nav />
        <div className="max-w-4xl mx-auto px-6 py-20 text-center">
          <div className="text-red-400 text-xl mb-4">{t('team.loadError')}</div>
          <button
            onClick={() => setReloadKey(k => k + 1)}
            className="text-accent text-sm hover:underline mr-4"
          >
            {t('error.retry')}
          </button>
          <AppLink href={withLang("/teams")} className="text-accent text-sm hover:underline">&larr; {t('team.allTeams')}</AppLink>
        </div>
      </main>
    );
  }

  if (!team) {
    return (
      <main className="min-h-screen bg-surface-page">
        <Nav />
        <div className="max-w-4xl mx-auto px-6 py-20 text-center">
          <div className="text-red-400 text-xl mb-4">{t('team.notFound')}</div>
          <AppLink href={withLang("/teams")} className="text-accent text-sm hover:underline">&larr; {t('team.allTeams')}</AppLink>
        </div>
      </main>
    );
  }

  const mainPlayers = (team.roster || []).filter((m: any) => m.status === 'main');
  const subs = (team.roster || []).filter((m: any) => m.status === 'sub');
  const staff = (team.roster || []).filter((m: any) => !m.isPlayer && m.status !== 'main' && m.status !== 'sub');

  const TEAM_REGION_MAP: Record<string, string> = {
    'Korea': 'kr', 'China': 'kr', // CN not available via Riot API, use KR as closest
    'Europe': 'euw1', 'North America': 'na1', 'Brazil': 'br1',
    'Japan': 'jp1', 'Turkey': 'tr1', 'Oceania': 'oc1',
    'Latin America North': 'la1', 'Latin America South': 'la2',
    'Southeast Asia': 'sg2', 'Taiwan': 'tw2', 'Vietnam': 'vn2',
    'Philippines': 'ph2', 'Thailand': 'th2', 'Russia': 'ru',
  };
  const teamRiotRegion = TEAM_REGION_MAP[team.region] || 'euw1';

  const makePlayerLink = (m: any) => {
    // Ohne Tag kein Link: ein geratener Tag fuehrt auf ein leeres Profil
    // oder einen fremden Spieler gleichen Namens.
    if (!m.riotId || !m.riotId.includes('#')) return null;
    const [name, tag] = m.riotId.split('#');
    if (!name || !tag) return null;
    // Per-player region from pro-players.json mainAccount wins over team default.
    // E.g. a KR pro on an EU team will have region='kr' from their validated account.
    const region = m.region || teamRiotRegion;
    return `/player/${encodeURIComponent(name)}--${encodeURIComponent(tag)}?region=${region}`;
  };
  const formatPrize = (v: number) => {
    if (v >= 1_000_000) return '$' + (v / 1_000_000).toFixed(1) + 'M';
    if (v >= 1_000) return '$' + (v / 1_000).toFixed(0) + 'k';
    if (v > 0) return '$' + v.toLocaleString('de-DE');
    return '-';
  };

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav />

      {/* Hero */}
      <div className="bg-surface-base border-b border-border-subtle">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <AppLink href={withLang("/teams")} className="text-fg-secondary text-xs hover:text-white mb-4 inline-block">&larr; {t('team.allTeams')}</AppLink>
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6">
            {team.logo ? (
              <img src={team.logo} alt={team.short} className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg object-contain bg-surface-raised p-2" />
            ) : (
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg bg-surface-raised flex items-center justify-center text-accent text-xl sm:text-2xl font-bold">
                {team.short}
              </div>
            )}
            <div className="flex-1">
              <h1 className="text-white text-2xl sm:text-3xl font-bold">{team.name}</h1>
              <div className="text-fg-secondary text-sm mt-1">{team.region} · {team.short}</div>
            </div>
            {team.totalPrizeMoney > 0 && (
              <div className="sm:text-right">
                <div className="text-fg-secondary text-xs mb-1">{t('team.prizeMoney')}</div>
                <div className="text-accent text-xl sm:text-2xl font-medium">{formatPrize(team.totalPrizeMoney)}</div>
              </div>
            )}
          </div>

          {/* Trophies */}
          {team.trophies && team.trophies.length > 0 && (
            <div className="flex gap-2 mt-4 flex-wrap">
              {team.trophies.map((tr: any, i: number) => (
                <div key={i} className="relative group">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-sm cursor-default"
                    style={{
                      backgroundColor: `${withAlpha(TROPHY_COLORS[tr.trophy], 0x20)}`,
                      color: TROPHY_COLORS[tr.trophy],
                      border: `1px solid ${withAlpha(TROPHY_COLORS[tr.trophy], 0x40)}`,
                    }}
                  >
                    {tr.trophy === 'gold' ? '\u2605' : tr.trophy === 'silver' ? '\u2606' : '\u25CF'}
                  </div>
                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-1.5 bg-surface-sunken border border-border-subtle rounded text-xs text-white whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10 shadow-lg">
                    <div className="font-medium">{tr.event}</div>
                    <div className="text-accent">{t('team.placeN').replace('{n}', String(tr.place))}</div>
                    {tr.date && <div className="text-fg-muted">{tr.date}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6">
        {/* Team Synergy Analysis */}
        <div className="mb-6">
          <TeamSynergy roster={team.roster || []} teamName={team.name} results={team.results || []} region={team.region} />
        </div>

        {/* Main Roster */}
        {mainPlayers.length > 0 && (
          <section className="mb-6">
            <h2 className="text-white text-lg font-semibold mb-4">{t('team.activeRoster')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {mainPlayers.map((m: any, i: number) => {
                const link = makePlayerLink(m);
                const Card = link ? 'a' : 'div';
                return (
                  <Card key={i} href={withLang(link || undefined)} className={`bg-surface-base border border-border-subtle rounded p-4 text-center ${link ? 'hover:border-accent-a40 transition-colors cursor-pointer' : ''}`}>
                    {m.image ? (
                      <img src={m.image} alt={m.name}
                        className="w-16 h-16 rounded-full mx-auto mb-2 object-cover border-2 border-border-subtle bg-surface-raised"
                        onError={(e: any) => { e.target.style.display = 'none'; e.target.nextSibling.style.display = 'flex'; }}
                      />
                    ) : null}
                    <div className={`w-16 h-16 rounded-full mx-auto mb-2 bg-surface-raised border-2 border-border-subtle items-center justify-center text-fg-muted text-xl ${m.image ? 'hidden' : 'flex'}`}>?</div>
                    <div className="text-white text-sm font-medium">{m.name}</div>
                    {m.firstName && <div className="text-fg-muted text-[10px]">{m.firstName} {m.lastName}</div>}
                    <div className="text-accent text-xs mt-1">{m.role}</div>
                    {m.country && <div className="text-fg-muted text-xs mt-0.5">{m.country}</div>}
                    {link && <div className="text-fg-muted text-[10px] mt-1 hover:text-accent">{t('team.viewProfile')}</div>}
                  </Card>
                );
              })}
            </div>
          </section>
        )}

        {/* Subs */}
        {subs.length > 0 && (
          <section className="mb-6">
            <h2 className="text-white text-lg font-semibold mb-4">{t('team.subs')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {subs.map((m: any, i: number) => {
                const link = makePlayerLink(m);
                const Card = link ? 'a' : 'div';
                return (
                  <Card key={i} href={withLang(link || undefined)} className={`bg-surface-base border border-border-subtle rounded p-3 flex items-center gap-3 ${link ? 'hover:border-accent-a40 transition-colors cursor-pointer' : ''}`}>
                    <div className="w-10 h-10 rounded-full bg-surface-raised border border-border-subtle flex items-center justify-center text-fg-muted text-sm flex-shrink-0">
                      ?
                    </div>
                    <div>
                      <div className="text-white text-sm font-medium">{m.name}</div>
                      <div className="text-fg-secondary text-xs">{m.role} · {t('team.sub')}</div>
                      {m.country && <div className="text-fg-muted text-xs">{m.country}</div>}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        )}

        {/* Staff */}
        {staff.length > 0 && (
          <section className="mb-6">
            <h2 className="text-white text-lg font-semibold mb-4">{t('team.staff')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {staff.map((m: any, i: number) => (
                <div key={i} className="bg-surface-base border border-border-subtle rounded p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-surface-raised border border-border-subtle flex items-center justify-center text-fg-muted text-sm flex-shrink-0">
                    ?
                  </div>
                  <div>
                    <div className="text-white text-sm font-medium">{m.name}</div>
                    <div className="text-fg-secondary text-xs">{m.role}</div>
                    {m.country && <div className="text-fg-muted text-xs">{m.country}</div>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Tournament History */}
        {team.results && team.results.length > 0 && (
          <TournamentHistory results={team.results} formatPrize={formatPrize} />
        )}

        <Footer />
      </div>
    </main>
  );
}

const PAGE_SIZE = 15;

function TournamentHistory({ results, formatPrize }: { results: any[]; formatPrize: (v: number) => string }) {
  const { t } = useI18n();
  const [yearFilter, setYearFilter] = useState('all');
  const [page, setPage] = useState(1);

  const years = useMemo(() => {
    const s = new Set<string>();
    for (const r of results) {
      if (r.date) s.add(r.date.slice(0, 4));
    }
    return ['all', ...Array.from(s).sort((a, b) => b.localeCompare(a))];
  }, [results]);

  const filtered = useMemo(() => {
    if (yearFilter === 'all') return results;
    return results.filter(r => r.date?.startsWith(yearFilter));
  }, [results, yearFilter]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const totalPrize = filtered.reduce((s: number, r: any) => s + (r.prizeUSD || r.prize || 0), 0);
  const wins = filtered.filter((r: any) => String(r.place) === '1').length;

  // Reset page on filter change
  useEffect(() => { setPage(1); }, [yearFilter]);

  const placeColor = (place: any) => {
    const p = String(place);
    if (p === '1' || p === '1st') return 'text-[#f0c040]';
    if (p === '2' || p === '2nd') return 'text-[#c0c0c0]';
    if (p.startsWith('3')) return 'text-[#cd7f32]';
    return 'text-fg-secondary';
  };

  return (
    <section className="mb-6">
      <h2 className="text-white text-lg font-semibold mb-4">{t('team.history')}</h2>

      {/* Year filter + stats */}
      <div className="bg-surface-base border border-border-subtle rounded p-3 mb-2 flex flex-wrap items-center gap-3">
        <div className="text-fg-secondary text-xs">{t('teams.season')}:</div>
        <div className="flex flex-wrap gap-1">
          {years.map(y => (
            <button
              key={y}
              onClick={() => setYearFilter(y)}
              className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                yearFilter === y
                  ? 'bg-accent-a15 text-accent border border-accent-a30'
                  : 'text-fg-muted hover:text-fg-secondary'
              }`}
            >
              {y === 'all' ? t('teams.allSeasons') : y}
            </button>
          ))}
        </div>
        <div className="sm:ml-auto flex gap-4 text-xs">
          <span className="text-fg-secondary">{filtered.length} {t('team.tournaments')}</span>
          <span className="text-[#f0c040]">{wins}x {t('team.firstPlace')}</span>
          {totalPrize > 0 && <span className="text-accent">{formatPrize(totalPrize)}</span>}
        </div>
      </div>

      {/* Table */}
      <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
        {/* Desktop header */}
        <div className="hidden sm:grid grid-cols-[2rem_1fr_5rem_6rem_5rem] gap-3 px-4 py-2 border-b border-border-subtle bg-surface-sunken text-fg-secondary text-xs">
          <div></div>
          <div>{t('team.tournament')}</div>
          <div className="text-center">{t('team.place')}</div>
          <div className="text-right">{t('team.prizeMoney')}</div>
          <div className="text-right">{t('team.date')}</div>
        </div>

        {paged.length === 0 ? (
          <div className="text-center text-fg-muted text-sm py-8">{t('team.noResults')}</div>
        ) : (
          paged.map((r: any, i: number) => (
            <div key={i}>
              {/* Desktop row */}
              <div className="hidden sm:grid grid-cols-[2rem_1fr_5rem_6rem_5rem] gap-3 px-4 py-2 border-b border-border-subtle/30 items-center">
                <div>
                  {r.trophy ? (
                    <div
                      className="w-5 h-5 rounded-full flex items-center justify-center text-xs"
                      style={{ backgroundColor: `${withAlpha(TROPHY_COLORS[r.trophy], 0x20)}`, color: TROPHY_COLORS[r.trophy] }}
                    >
                      {r.trophy === 'gold' ? '\u2605' : r.trophy === 'silver' ? '\u2606' : '\u25CF'}
                    </div>
                  ) : <div className="w-5" />}
                </div>
                <div className="text-white text-sm truncate">{r.event}</div>
                <div className={`text-center text-sm font-medium ${placeColor(r.place)}`}>
                  {r.place}
                </div>
                <div className="text-accent text-sm text-right" title={r.originalPrize || ''}>
                  {(r.prizeUSD || r.prize || 0) > 0 ? formatPrize(r.prizeUSD || r.prize) : '-'}
                </div>
                <div className="text-fg-muted text-xs text-right">{r.date ? r.date.slice(0, 7) : '-'}</div>
              </div>
              {/* Mobile row */}
              <div className="sm:hidden flex items-center gap-2 px-3 py-2 border-b border-border-subtle/30">
                {r.trophy ? (
                  <div
                    className="w-5 h-5 rounded-full flex items-center justify-center text-xs flex-shrink-0"
                    style={{ backgroundColor: `${withAlpha(TROPHY_COLORS[r.trophy], 0x20)}`, color: TROPHY_COLORS[r.trophy] }}
                  >
                    {r.trophy === 'gold' ? '\u2605' : r.trophy === 'silver' ? '\u2606' : '\u25CF'}
                  </div>
                ) : <div className="w-5 flex-shrink-0" />}
                <div className="flex-1 min-w-0">
                  <div className="text-white text-sm truncate">{r.event}</div>
                  <div className="text-fg-muted text-xs">{r.date ? r.date.slice(0, 7) : '-'}</div>
                </div>
                <div className="text-right flex-shrink-0">
                  <div className={`text-sm font-medium ${placeColor(r.place)}`}>{r.place}.</div>
                  {(r.prizeUSD || r.prize || 0) > 0 && (
                    <div className="text-accent text-xs">{formatPrize(r.prizeUSD || r.prize)}</div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-2 bg-surface-base border border-border-subtle rounded px-4 py-2">
          <button
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page <= 1}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              page <= 1 ? 'text-fg-muted cursor-not-allowed' : 'text-fg-secondary hover:text-white bg-surface-raised'
            }`}
          >
            {t('team.prev')}
          </button>
          <div className="text-fg-secondary text-xs">
            {t('team.page')} <span className="text-white font-medium">{page}</span> / {totalPages}
            <span className="text-fg-muted ml-2">({filtered.length} {t('team.results')})</span>
          </div>
          <button
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              page >= totalPages ? 'text-fg-muted cursor-not-allowed' : 'text-fg-secondary hover:text-white bg-surface-raised'
            }`}
          >
            {t('team.next')}
          </button>
        </div>
      )}
    </section>
  );
}

'use client';
import { useState, useEffect, useRef } from 'react';
import Nav from '../components/Nav';
import Footer from '../components/Footer';
import PageHero from '../components/PageHero';
import MarketInsights from '../components/MarketInsights';
import ApiUnavailable from '../components/ApiUnavailable';
import { useI18n } from '../lib/i18n';
import { regionLabel } from '../lib/regions';
import { formatTier, RANK_TIER_COLOR, rankTierColor } from '../lib/rank-format';
import { isLolRankGroup, lolTiersTopDown } from '../lib/rank-groups';
import { lolHome } from '../lib/games';
import { lolMarktwertQuery, queryString, sameQuery, LOL_MARKTWERT_START } from '../lib/page-start-queries';
import AppLink from '../components/AppLink';

const TIER_COLORS: Record<string, string> = {
  CHALLENGER: RANK_TIER_COLOR.CHALLENGER,
  GRANDMASTER: RANK_TIER_COLOR.GRANDMASTER,
  MASTER: RANK_TIER_COLOR.MASTER,
  DIAMOND: RANK_TIER_COLOR.DIAMOND,
};

type TierStat = { count: number; avgValue: number; minValue: number; maxValue: number };

/** Antwort von /api/marktwert (Startdaten: ohne Filter, seo/page-start-mirror.ts). */
export interface MarktwertBody {
  players: Player[];
  gainersPerTier: Record<string, Player[]>;
  losersPerTier: Record<string, Player[]>;
  tierStats: Record<string, TierStat>;
  total: number;
}

interface Player {
  id: number;
  name: string;
  region: string;
  tier: string;
  rank: string;
  winrate: number;
  marketValue: number;
  level: number;
  profileIcon: number;
  weeklyChange: number;
  weeklyChangePct: number;
  lp: number | null;
}

export default function MarktwertClient({ initial }: { initial: MarktwertBody | null }) {
  const { t, withLang } = useI18n();

  const REGIONS = [
    { value: 'all', label: t('mv.allRegions') },
    { value: 'euw1', label: 'EUW' }, { value: 'eun1', label: 'EUNE' },
    { value: 'na1', label: 'NA' }, { value: 'kr', label: 'KR' },
    { value: 'br1', label: 'BR' }, { value: 'la1', label: 'LAN' },
    { value: 'la2', label: 'LAS' }, { value: 'oc1', label: 'OCE' },
    { value: 'tr1', label: 'TR' }, { value: 'ru', label: 'RU' },
    { value: 'jp1', label: 'JP' }, { value: 'ph2', label: 'PH' },
    { value: 'sg2', label: 'SG' }, { value: 'th2', label: 'TH' },
    { value: 'tw2', label: 'TW' }, { value: 'vn2', label: 'VN' },
    { value: 'me1', label: 'ME' },
  ];

  const TIERS = [
    { value: 'all', label: t('mv.allElos'), color: undefined as string | undefined },
    { value: 'CHALLENGER', label: t('tier.challenger'), color: rankTierColor('CHALLENGER') },
    { value: 'GRANDMASTER_PLUS', label: t('tier.grandmasterPlus'), color: rankTierColor('GRANDMASTER_PLUS') },
    { value: 'MASTER_PLUS', label: t('tier.masterPlus'), color: rankTierColor('MASTER_PLUS') },
    { value: 'DIAMOND_PLUS', label: t('tier.diamondPlus'), color: rankTierColor('DIAMOND_PLUS') },
  ];

  const [fetchedPlayers, setPlayers] = useState<Player[]>([]);
  const [fetchedGainers, setGainers] = useState<Record<string, Player[]>>({});
  const [fetchedLosers, setLosers] = useState<Record<string, Player[]>>({});
  const [fetchedTierStats, setTierStats] = useState<Record<string, TierStat>>({});
  const [fetchedLoading, setLoading] = useState(true);
  const [region, setRegion] = useState(LOL_MARKTWERT_START.region);
  const [tier, setTier] = useState(LOL_MARKTWERT_START.tier);
  const [fetchedTotal, setTotal] = useState(0);
  const [fetchedFailed, setFailed] = useState(false);
  // Nur die juengste Anfrage darf schreiben (schneller Filterwechsel).
  const reqSeq = useRef(0);

  // Ohne Filter: Startdaten vom Server. Die Route liest dieselbe Datei der
  // Box, ein erneuter Abruf brachte nichts Neues.
  const query = lolMarktwertQuery(region, tier);
  const start = initial && sameQuery(query, LOL_MARKTWERT_START) ? initial : null;
  const atStart = start !== null;
  const players = start ? start.players : fetchedPlayers;
  const gainers = start ? start.gainersPerTier : fetchedGainers;
  const losers = start ? start.losersPerTier : fetchedLosers;
  const tierStats = start ? start.tierStats : fetchedTierStats;
  const total = start ? start.total : fetchedTotal;
  const loading = !start && fetchedLoading;
  const failed = !start && fetchedFailed;

  useEffect(() => {
    if (atStart) return;
    fetchData();
  }, [region, tier, atStart]);

  async function fetchData() {
    const seq = ++reqSeq.current;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/marktwert?${queryString(query)}`);
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      if (seq !== reqSeq.current) return;
      setPlayers(data.players || []);
      setGainers(data.gainersPerTier || {});
      setLosers(data.losersPerTier || {});
      setTierStats(data.tierStats || {});
      setTotal(data.total || 0);
    } catch {
      if (seq !== reqSeq.current) return;
      setPlayers([]);
      setGainers({});
      setLosers({});
      setTierStats({});
      setTotal(0);
      setFailed(true);
    }
    setLoading(false);
  }

  const formatValue = (v: number) => {
    return '$' + v.toLocaleString('de-DE');
  };

  const formatChange = (v: number) => {
    const prefix = v > 0 ? '+' : '';
    return prefix + '$' + Math.abs(v).toLocaleString('de-DE');
  };

  const makePlayerLink = (name: string, playerRegion?: string) => {
    if (!name) return '#';
    const parts = name.split('#');
    return '/player/' + encodeURIComponent(parts[0]) + '--' + encodeURIComponent(parts[1] || 'EUW') + '?region=' + (playerRegion || 'euw1');
  };

  const activeTiers = tier === 'all'
    ? ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND']
    : isLolRankGroup(tier)
      ? lolTiersTopDown(tier)
      : [tier];

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="marktwert" />

      <PageHero title={t('mv.title')} subtitle={t('mv.subtitle')} leftChampion="Jinx" rightChampion="Caitlyn" />

      <div className="max-w-6xl mx-auto px-6 pb-8">

        {/* Market Intelligence */}
        <MarketInsights />

        {/* Filters */}
        <div className="bg-surface-base border border-border-subtle rounded p-4 mb-4 flex flex-wrap items-start gap-4">
          <div className="w-full sm:w-auto">
            <div className="text-fg-secondary text-xs mb-2">{t('mv.region')}</div>
            <div className="flex flex-wrap gap-1">
              {REGIONS.map(r => (
                <button
                  key={r.value}
                  onClick={() => setRegion(r.value)}
                  className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                    region === r.value ? 'bg-accent text-surface-sunken' : 'bg-surface-raised text-fg-secondary hover:text-white'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-fg-secondary text-xs mb-2">{t('mv.elo')}</div>
            <div className="flex gap-1">
              {TIERS.map(tr => (
                <button
                  key={tr.value}
                  onClick={() => setTier(tr.value)}
                  className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                    tier === tr.value ? 'text-surface-sunken' : 'bg-surface-raised text-fg-secondary hover:text-white'
                  }`}
                  style={tier === tr.value ? { backgroundColor: tr.color || '#c89b3c' } : {}}
                >
                  {tr.label}
                </button>
              ))}
            </div>
          </div>
          <div className="ml-auto text-right">
            <div className="text-fg-secondary text-xs">{t('mv.ratedPlayers')}</div>
            <div className="text-white text-xl font-medium">{loading ? '—' : total}</div>
          </div>
        </div>

        {loading ? (
          <div className="text-center text-fg-secondary py-20">{t('common.loading')}</div>
        ) : failed ? (
          <ApiUnavailable badge={false} messageKey="error.temporarilyUnavailable" onRetry={fetchData} />
        ) : players.length === 0 ? (
          <div className="bg-surface-base border border-border-subtle rounded p-8 text-center">
            <div className="text-fg-secondary text-sm mb-2">{t('mv.noData')}</div>
            <div className="text-fg-muted text-xs">
              {t('mv.noDataDesc')}
              <br />{t('mv.buildDb')} <AppLink href={withLang(lolHome())} className="text-accent hover:text-white">{t('mv.searchOnHome')}</AppLink>{t('mv.buildDbEnd')}
            </div>
          </div>
        ) : (
          <>
            {/* Tier Stats Overview */}
            {Object.keys(tierStats).length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                {['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND'].map(tr => {
                  const stats = tierStats[tr];
                  if (!stats) return (
                    <div key={tr} className="bg-surface-base border border-border-subtle rounded p-3 opacity-50">
                      <div className="text-xs font-medium mb-1" style={{ color: TIER_COLORS[tr] }}>{tr}</div>
                      <div className="text-fg-muted text-xs">{t('mv.noDataTier')}</div>
                    </div>
                  );
                  return (
                    <div key={tr} className="bg-surface-base border border-border-subtle rounded p-3">
                      <div className="text-xs font-medium mb-1" style={{ color: TIER_COLORS[tr] }}>{tr}</div>
                      <div className="text-white text-lg font-medium">{formatValue(stats.avgValue)}</div>
                      <div className="text-fg-muted text-xs mt-0.5">
                        {stats.count} {t('mv.players')} · {formatValue(stats.minValue)} - {formatValue(stats.maxValue)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Top Market Values */}
            <div className="bg-surface-base border border-border-subtle rounded overflow-hidden mb-4">
              <div className="px-4 py-3 border-b border-border-subtle bg-surface-sunken">
                <div className="text-fg-secondary text-xs uppercase tracking-widest">{t('mv.topValues')}</div>
              </div>
              {/* Desktop header */}
              <div className="hidden md:grid grid-cols-[3rem_1fr_5rem_3.5rem_5rem_6rem_6rem] gap-3 px-4 py-2 border-b border-border-subtle text-fg-muted text-xs">
                <div>#</div>
                <div>{t('mv.player')}</div>
                <div className="text-right">{t('mv.rank')}</div>
                <div className="text-right">LP</div>
                <div className="text-right">{t('mv.winrate')}</div>
                <div className="text-right">{t('mv.marketValue')}</div>
                <div className="text-right">{t('mv.7days')}</div>
              </div>
              {players.slice(0, 25).map((p, i) => (
                <AppLink
                  key={p.id}
                  href={withLang(makePlayerLink(p.name, p.region))}
                  className="block md:grid md:grid-cols-[3rem_1fr_5rem_3.5rem_5rem_6rem_6rem] gap-3 px-4 py-2.5 border-b border-border-subtle/30 hover:bg-surface-raised transition-colors items-center"
                >
                  {/* Mobile */}
                  <div className="md:hidden flex items-center gap-3">
                    <div className={`text-sm w-6 flex-shrink-0 ${i < 3 ? 'font-bold' : ''} ${
                      i === 0 ? 'text-yellow-400' : i === 1 ? 'text-gray-300' : i === 2 ? 'text-amber-600' : 'text-fg-muted'
                    }`}>{i + 1}</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-white text-sm font-medium truncate">{p.name}</div>
                      <div className="text-fg-muted text-xs">{formatTier(p.tier, p.rank)}{p.lp != null ? ` · ${p.lp} LP` : ''} · {p.winrate}%</div>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <div className="text-accent text-sm font-medium">{formatValue(p.marketValue)}</div>
                      {p.weeklyChange !== 0 && (
                        <div className={`text-xs ${p.weeklyChange > 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {formatChange(p.weeklyChange)}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* Desktop */}
                  <div className="hidden md:contents">
                    <div className={`text-sm ${i < 3 ? 'font-bold' : ''} ${
                      i === 0 ? 'text-yellow-400' : i === 1 ? 'text-gray-300' : i === 2 ? 'text-amber-600' : 'text-fg-muted'
                    }`}>
                      {i + 1}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="text-white text-sm font-medium">{p.name}</div>
                      <span className="text-fg-muted text-xs">{regionLabel(p.region)}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-xs font-medium" style={{ color: TIER_COLORS[p.tier] || 'var(--fg-secondary)' }}>
                        {formatTier(p.tier, p.rank)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-sm text-fg-secondary">{p.lp != null ? p.lp : '-'}</span>
                    </div>
                    <div className="text-right">
                      <span className={`text-sm ${p.winrate >= 55 ? 'text-green-400' : p.winrate >= 50 ? 'text-white' : 'text-red-400'}`}>
                        {p.winrate}%
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-accent text-sm font-medium">{formatValue(p.marketValue)}</span>
                    </div>
                    <div className="text-right">
                      {p.weeklyChange !== 0 ? (
                        <span className={`text-xs font-medium ${p.weeklyChange > 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {formatChange(p.weeklyChange)}
                          <span className="text-fg-muted ml-1">({p.weeklyChangePct > 0 ? '+' : ''}{p.weeklyChangePct}%)</span>
                        </span>
                      ) : (
                        <span className="text-fg-muted text-xs">-</span>
                      )}
                    </div>
                  </div>
                </AppLink>
              ))}
            </div>

            {/* Weekly Movers */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
              {/* Gainers */}
              <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
                <div className="px-4 py-3 border-b border-border-subtle bg-surface-sunken">
                  <div className="text-green-400 text-xs uppercase tracking-widest flex items-center gap-2">
                    {t('mv.gainersWeek')} &#9650;
                  </div>
                </div>
                {activeTiers.map(tr => {
                  const tierGainers = gainers[tr] || [];
                  if (tierGainers.length === 0) return null;
                  return (
                    <div key={tr} className="border-b border-border-subtle/30">
                      <div className="px-4 py-1.5 bg-surface-sunken/50">
                        <span className="text-xs font-medium" style={{ color: TIER_COLORS[tr] }}>{tr}</span>
                      </div>
                      {tierGainers.map((p, i) => (
                        <AppLink
                          key={i}
                          href={withLang(makePlayerLink(p.name, p.region))}
                          className="flex items-center justify-between px-4 py-2 hover:bg-surface-raised transition-colors"
                        >
                          <div>
                            <div className="text-white text-sm">{p.name}</div>
                            <div className="text-fg-muted text-xs">{formatValue(p.marketValue)}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-green-400 text-sm font-medium">{formatChange(p.weeklyChange)}</div>
                            <div className="text-green-400/60 text-xs">+{p.weeklyChangePct}%</div>
                          </div>
                        </AppLink>
                      ))}
                    </div>
                  );
                })}
                {activeTiers.every(tr => !(gainers[tr]?.length)) && (
                  <div className="px-4 py-6 text-center text-fg-muted text-xs">
                    {t('mv.noWeeklyData')}
                  </div>
                )}
              </div>

              {/* Losers */}
              <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
                <div className="px-4 py-3 border-b border-border-subtle bg-surface-sunken">
                  <div className="text-red-400 text-xs uppercase tracking-widest flex items-center gap-2">
                    {t('mv.losersWeek')} &#9660;
                  </div>
                </div>
                {activeTiers.map(tr => {
                  const tierLosers = losers[tr] || [];
                  if (tierLosers.length === 0) return null;
                  return (
                    <div key={tr} className="border-b border-border-subtle/30">
                      <div className="px-4 py-1.5 bg-surface-sunken/50">
                        <span className="text-xs font-medium" style={{ color: TIER_COLORS[tr] }}>{tr}</span>
                      </div>
                      {tierLosers.map((p, i) => (
                        <AppLink
                          key={i}
                          href={withLang(makePlayerLink(p.name, p.region))}
                          className="flex items-center justify-between px-4 py-2 hover:bg-surface-raised transition-colors"
                        >
                          <div>
                            <div className="text-white text-sm">{p.name}</div>
                            <div className="text-fg-muted text-xs">{formatValue(p.marketValue)}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-red-400 text-sm font-medium">{formatChange(p.weeklyChange)}</div>
                            <div className="text-red-400/60 text-xs">{p.weeklyChangePct}%</div>
                          </div>
                        </AppLink>
                      ))}
                    </div>
                  );
                })}
                {activeTiers.every(tr => !(losers[tr]?.length)) && (
                  <div className="px-4 py-6 text-center text-fg-muted text-xs">
                    {t('mv.noWeeklyData')}
                  </div>
                )}
              </div>
            </div>

            {/* Market Value Scale */}
            <div className="bg-surface-base border border-border-subtle rounded p-4">
              <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('mv.scale')}</div>
              <div className="flex flex-col gap-2">
                {[
                  { tier: 'Challenger', range: '$25.000 - $750.000', desc: t('mv.scaleChallenger'), color: RANK_TIER_COLOR.CHALLENGER },
                  { tier: 'Grandmaster', range: '$8.000 - $25.000', desc: t('mv.scaleGrandmaster'), color: RANK_TIER_COLOR.GRANDMASTER },
                  { tier: 'Master', range: '$2.000 - $8.000', desc: t('mv.scaleMaster'), color: RANK_TIER_COLOR.MASTER },
                  { tier: 'Diamond', range: '$10 - $2.000', desc: t('mv.scaleDiamond'), color: RANK_TIER_COLOR.DIAMOND },
                ].map(s => (
                  <div key={s.tier} className="flex flex-wrap sm:flex-nowrap items-start sm:items-center gap-2 sm:gap-3 py-1">
                    <div className="w-2 h-2 rounded-full flex-shrink-0 mt-1.5 sm:mt-0" style={{ backgroundColor: s.color }} />
                    <div className="w-20 sm:w-28 text-sm font-medium flex-shrink-0" style={{ color: s.color }}>{s.tier}</div>
                    <div className="w-full sm:w-40 text-white text-sm flex-shrink-0">{s.range}</div>
                    <div className="text-fg-muted text-xs flex-1">{s.desc}</div>
                  </div>
                ))}
              </div>
              <div className="mt-3 pt-3 border-t border-border-subtle text-fg-muted text-xs">
                {t('mv.scaleDesc')}
              </div>
            </div>
          </>
        )}

        <Footer />
      </div>
    </main>
  );
}

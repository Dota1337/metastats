'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, Tooltip as RechartsTooltip, Cell,
} from 'recharts';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import TftHero from '../../components/tft/TftHero';
import { useI18n, LOCALE_MAP, type Lang } from '../../lib/i18n';
import { RANK_TIER_COLOR } from '../../lib/rank-format';
import { queryString, sameQuery, tftMarktwertQuery, tftMarktwertSparksQuery, TFT_MARKTWERT_START_REGION } from '../../lib/page-start-queries';
import AppLink from '../../components/AppLink';

// Region list mirrors app/components/tft/StatsFilterBar.tsx — the marketvalue
// crawler runs across the same regions.
const REGIONS: { value: string; label: string }[] = [
  { value: 'euw1', label: 'EUW' }, { value: 'eun1', label: 'EUNE' },
  { value: 'kr',   label: 'KR'  }, { value: 'na1',  label: 'NA' },
  { value: 'br1',  label: 'BR'  }, { value: 'jp1',  label: 'JP' },
  { value: 'la1',  label: 'LAN' }, { value: 'la2',  label: 'LAS' },
  { value: 'oc1',  label: 'OCE' }, { value: 'tr1',  label: 'TR' },
  { value: 'ru',   label: 'RU'  }, { value: 'me1',  label: 'ME' },
  { value: 'ph2',  label: 'PH'  }, { value: 'sg2',  label: 'SG' },
  { value: 'th2',  label: 'TH'  }, { value: 'tw2',  label: 'TW' },
  { value: 'vn2',  label: 'VN'  },
];

const TIER_COLORS: Record<string, string> = {
  MASTER: RANK_TIER_COLOR.MASTER, GRANDMASTER: RANK_TIER_COLOR.GRANDMASTER, CHALLENGER: RANK_TIER_COLOR.CHALLENGER,
};

// 'teams' tab removed 2026-05-23: TFT is single-player, sum-of-roster
// ranking by team has no gameplay relevance. The /api/tft/marktwert/teams
// endpoint followed on 2026-11-08 (no caller); the Supabase function
// get_tft_team_marketvalues is still there if an org view ever comes back.
const TABS = ['top', 'movers', 'distribution'] as const;
type Tab = typeof TABS[number];

export interface LeaderboardPlayer {
  puuid: string;
  gameName: string | null;
  tagLine: string | null;
  tier: string;
  rank: string | null;
  lp: number;
  ladderRank: number | null;
  baseValue: number;
  multiplier: number;
  finalValue: number;
  sampleSize: number;
  snapshotDate: string;
}

interface Mover {
  puuid: string;
  gameName: string | null;
  tagLine: string | null;
  tier: string;
  rank: string | null;
  lp: number;
  currentValue: number;
  previousValue: number;
  delta: number;
  deltaPct: number;
}

function fmtEur(value: number, lang: Lang): string {
  return new Intl.NumberFormat(LOCALE_MAP[lang], {
    style: 'currency', currency: 'EUR', maximumFractionDigits: 0,
  }).format(value);
}

function playerSlug(p: { gameName: string | null; tagLine: string | null }) {
  if (!p.gameName) return null;
  return `${encodeURIComponent(p.gameName)}--${encodeURIComponent(p.tagLine || 'EUW')}`;
}

type SparkSeries = Record<string, { date: string; value: number }[]>;

export interface TftMarktwertInitial {
  /** Antwort von /api/tft/marktwert/leaderboard (euw1, alle Raenge, 100). */
  list: { players: LeaderboardPlayer[] } | null;
  /** Antwort von /api/tft/marktwert/sparklines (euw1, 100, 14 Tage). */
  sparks: { series: SparkSeries } | null;
}

export default function TftMarktwertClient({ initial }: { initial: TftMarktwertInitial }) {
  const { t, lang } = useI18n();
  const [region, setRegion] = useState(TFT_MARKTWERT_START_REGION);
  const [tab, setTab] = useState<Tab>('top');
  const [tierFilter, setTierFilter] = useState<string>(''); // '' = all
  const [moverDirection, setMoverDirection] = useState<'up' | 'down'>('up');
  const [moverWindow, setMoverWindow] = useState<number>(7);

  const [fetchedLeaderboard, setLeaderboard] = useState<LeaderboardPlayer[]>([]);
  const [movers, setMovers] = useState<Mover[]>([]);
  // Startet mit „laedt“: vorher stand vor dem ersten Abruf kurz „keine Daten“.
  const [fetchedLoading, setLoading] = useState(true);
  const [moversLoading, setMoversLoading] = useState(false);
  const [fetchedError, setError] = useState<string | null>(null);
  // Per-player value sparklines (top tab), keyed by puuid. Fetched once per
  // region — independent of the tier filter.
  const [fetchedSparks, setSparks] = useState<SparkSeries>({});
  const [search, setSearch] = useState('');

  // Standardansicht (euw1, alle Raenge): Startdaten vom Server, je Teil
  // getrennt — fehlt einer, laedt nur der im Browser nach. Die Routen lesen
  // dieselbe Datei der Box, ein erneuter Abruf brachte nichts Neues.
  const listQueryKey = queryString(tftMarktwertQuery(region, tierFilter));
  const sparksQueryKey = queryString(tftMarktwertSparksQuery(region));
  const listStart = initial.list && sameQuery(tftMarktwertQuery(region, tierFilter), tftMarktwertQuery(TFT_MARKTWERT_START_REGION, ''))
    ? initial.list : null;
  const sparksStart = initial.sparks && region === TFT_MARKTWERT_START_REGION ? initial.sparks : null;
  const listAtStart = listStart !== null;
  const sparksAtStart = sparksStart !== null;
  const leaderboard = listStart ? listStart.players : fetchedLeaderboard;
  const loading = !listStart && fetchedLoading;
  const error = listStart ? null : fetchedError;
  const sparks = sparksStart ? sparksStart.series : fetchedSparks;

  // Client-side Search-Filter: matched gameName + tagLine case-insensitive.
  // Filter passiert im Parent damit beide Tabs (Top + Movers) gleichen
  // Filter sehen.
  const filteredLeaderboard = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return leaderboard;
    return leaderboard.filter(p =>
      (p.gameName || '').toLowerCase().includes(q)
      || (p.tagLine || '').toLowerCase().includes(q),
    );
  }, [leaderboard, search]);
  const filteredMovers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return movers;
    return movers.filter(m =>
      (m.gameName || '').toLowerCase().includes(q)
      || (m.tagLine || '').toLowerCase().includes(q),
    );
  }, [movers, search]);

  // Leaderboard fetch — drives the Top tab and the Distribution tab (we
  // derive the histogram client-side from the leaderboard data).
  useEffect(() => {
    if (listAtStart) return;
    let cancelled = false;
    setLoading(true); setError(null); setLeaderboard([]);
    fetch(`/api/tft/marktwert/leaderboard?${listQueryKey}`)
      .then(async r => {
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error || `HTTP ${r.status}`);
        }
        return r.json();
      })
      .then(d => {
        if (cancelled) return;
        setLeaderboard(d.players || []);
        setLoading(false);
      })
      .catch(e => { if (!cancelled) { setError(e.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [listQueryKey, listAtStart]);

  // Sparklines — top-100 players' recent value series for this region. One
  // round-trip per region (CDN-cached); rows without data render an empty cell.
  useEffect(() => {
    if (sparksAtStart) return;
    let cancelled = false;
    setSparks({});
    fetch(`/api/tft/marktwert/sparklines?${sparksQueryKey}`)
      .then(r => r.ok ? r.json() : { series: {} })
      .then(d => { if (!cancelled) setSparks(d.series || {}); })
      .catch(() => { if (!cancelled) setSparks({}); });
    return () => { cancelled = true; };
  }, [sparksQueryKey, sparksAtStart]);

  // Movers fetch — only when the Movers tab is active so we don't waste
  // round-trips when the user is on Top / Distribution.
  useEffect(() => {
    if (tab !== 'movers') return;
    let cancelled = false;
    setMoversLoading(true); setMovers([]);
    fetch(`/api/tft/marktwert/movers?region=${region}&direction=${moverDirection}&window=${moverWindow}&limit=20`)
      .then(r => r.ok ? r.json() : { movers: [] })
      .then(d => { if (!cancelled) { setMovers(d.movers || []); setMoversLoading(false); } })
      .catch(() => { if (!cancelled) { setMovers([]); setMoversLoading(false); } });
    return () => { cancelled = true; };
  }, [tab, region, moverDirection, moverWindow]);

  // Histogram derived from leaderboard. 10 fixed bins from min→max — gives
  // a quick "where does each Master+ player land" picture.
  const histogram = useMemo(() => {
    if (leaderboard.length === 0) return [];
    const values = leaderboard.map(p => p.finalValue);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const bins = 10;
    const step = (max - min) / bins || 1;
    const buckets = Array.from({ length: bins }, (_, i) => ({
      lo: min + step * i,
      hi: min + step * (i + 1),
      count: 0,
    }));
    for (const v of values) {
      const idx = Math.min(bins - 1, Math.floor((v - min) / step));
      buckets[idx].count++;
    }
    return buckets.map(b => ({
      label: `${Math.round(b.lo / 1000)}–${Math.round(b.hi / 1000)}k`,
      count: b.count,
      midpoint: (b.lo + b.hi) / 2,
    }));
  }, [leaderboard]);

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="marktwert" />
      <TftHero pageTitle={t('nav.marketvalue')} />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-2 pb-6">
        <p className="text-fg-secondary text-sm mb-4">{t('tft.marketValue.pageHint')}</p>

        {/* Region selector — wraps on desktop, horizontally scrollable on
            mobile so 17 regions don't fight for vertical space. */}
        <div className="flex sm:flex-wrap gap-1.5 mb-3 overflow-x-auto pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:overflow-visible">
          {REGIONS.map(r => (
            <button
              key={r.value}
              onClick={() => setRegion(r.value)}
              className={`px-2.5 py-1 rounded text-xs font-medium flex-shrink-0 ${
                region === r.value
                  ? 'bg-accent-fill text-white'
                  : 'bg-surface-raised text-fg-secondary hover:text-white'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        {(tab === 'top' || tab === 'movers') && (
          <div className="mb-3">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('tft.search.player')}
              className="w-full sm:w-80 bg-surface-raised border border-border-subtle rounded px-3 py-1.5 text-sm text-white placeholder:text-fg-faint outline-none focus:border-accent-a60"
            />
          </div>
        )}

        {/* Tab strip */}
        <div className="flex gap-1 border-b border-border-subtle mb-4">
          {TABS.map(tt => (
            <button
              key={tt}
              onClick={() => setTab(tt)}
              className={`px-4 py-2 text-xs font-medium uppercase tracking-widest ${
                tab === tt
                  ? 'text-white border-b-2 border-accent'
                  : 'text-fg-secondary hover:text-white'
              }`}
            >
              {t(`tft.marketValue.tab.${tt}` as const)}
            </button>
          ))}
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/30 rounded p-4 text-red-400 text-sm mb-4">
            {error}
          </div>
        )}

        {tab === 'top' && (
          <TopTab
            players={filteredLeaderboard}
            loading={loading}
            region={region}
            tierFilter={tierFilter}
            onTierFilter={setTierFilter}
            sparks={sparks}
            lang={lang}
            t={t}
          />
        )}

        {tab === 'movers' && (
          <MoversTab
            movers={filteredMovers}
            loading={moversLoading}
            region={region}
            direction={moverDirection}
            setDirection={setMoverDirection}
            window_={moverWindow}
            setWindow={setMoverWindow}
            lang={lang}
            t={t}
          />
        )}

        {tab === 'distribution' && (
          <DistributionTab
            data={histogram}
            count={leaderboard.length}
            loading={loading}
            lang={lang}
            t={t}
          />
        )}
      </div>
      <Footer />
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Top tab
// ─────────────────────────────────────────────────────────────────────────────

function TopTab({
  players, loading, region, tierFilter, onTierFilter, sparks, lang, t,
}: {
  players: LeaderboardPlayer[];
  loading: boolean;
  region: string;
  tierFilter: string;
  onTierFilter: (v: string) => void;
  sparks: Record<string, { date: string; value: number }[]>;
  lang: Lang;
  t: (k: any) => string;
}) {
  const { withLang } = useI18n();
  const tierOptions = ['', 'CHALLENGER', 'GRANDMASTER_PLUS', 'MASTER_PLUS'];
  const tierOptionLabel: Record<string, string> = {
    MASTER_PLUS: t('tier.masterPlus'),
    GRANDMASTER_PLUS: t('tier.grandmasterPlus'),
    CHALLENGER: t('tier.challenger'),
  };
  return (
    <>
      <div className="flex flex-wrap gap-1 mb-3">
        {tierOptions.map(tr => (
          <button
            key={tr}
            onClick={() => onTierFilter(tr)}
            className={`px-3 py-1.5 rounded text-xs font-medium ${
              tierFilter === tr
                ? 'bg-accent-fill text-white'
                : 'bg-surface-raised text-fg-secondary hover:text-white'
            }`}
          >
            {tr ? tierOptionLabel[tr] : t('tft.filter.allRanks')}
          </button>
        ))}
      </div>

      {loading && <SkeletonRows count={10} />}

      {!loading && players.length === 0 && (
        <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
          —
        </div>
      )}

      {!loading && players.length > 0 && (
        <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
          {/* Desktop table header — hidden on mobile where each row is a card */}
          <div className="hidden sm:grid grid-cols-[3rem_1fr_5rem_4rem_5rem_8rem] gap-2 px-4 py-2 text-[10px] uppercase text-fg-muted bg-surface-sunken">
            <div className="text-right">#</div>
            <div>{t('tft.marketValue.col.player')}</div>
            <div className="text-right">LP</div>
            <div className="text-right">×</div>
            <div className="text-center">{t('tft.marketValue.col.trend')}</div>
            <div className="text-right">{t('tft.marketValue')}</div>
          </div>
          {players.map((p, i) => {
            const slug = playerSlug(p);
            return (
              <AppLink
                key={p.puuid}
                href={withLang(slug ? `/tft/player/${slug}?region=${region}` : '#')}
                className="block sm:grid sm:grid-cols-[3rem_1fr_5rem_4rem_5rem_8rem] gap-2 px-4 py-2 sm:items-center text-xs hover:bg-white/5 border-t border-border-subtle"
              >
                {/* Mobile: rank + name + tier inline, value + multiplier as
                    a row below. Desktop: original 5-column grid. */}
                <div className="hidden sm:block text-right text-fg-secondary tabular-nums">{i + 1}</div>
                <div className="flex items-baseline gap-2 sm:block">
                  <span className="text-fg-secondary tabular-nums text-[10px] sm:hidden">#{i + 1}</span>
                  <span className="text-white truncate flex-1 sm:flex-initial">
                    {p.gameName || <span className="text-fg-muted">unbekannt</span>}
                    {p.tagLine && <span className="text-fg-muted text-[10px]"> #{p.tagLine}</span>}
                    <span
                      className="ml-2 text-[10px] uppercase tracking-widest"
                      style={{ color: TIER_COLORS[p.tier] || 'var(--fg-secondary)' }}
                    >
                      {p.tier.slice(0, 4)}
                    </span>
                  </span>
                </div>
                <div className="hidden sm:block text-right text-white tabular-nums">{p.lp}</div>
                <div className="hidden sm:block text-right text-fg-secondary tabular-nums">{p.multiplier.toFixed(2)}</div>
                <div className="hidden sm:block px-1"><Sparkline data={sparks[p.puuid]} /></div>
                <div className="flex sm:block items-center justify-between mt-1 sm:mt-0 sm:text-right">
                  <span className="text-fg-muted text-[10px] sm:hidden">
                    {p.lp} LP · ×{p.multiplier.toFixed(2)}
                  </span>
                  <span className="text-accent font-medium tabular-nums">
                    {fmtEur(p.finalValue, lang)}
                  </span>
                </div>
              </AppLink>
            );
          })}
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Movers tab
// ─────────────────────────────────────────────────────────────────────────────

function MoversTab({
  movers, loading, region, direction, setDirection, window_, setWindow, lang, t,
}: {
  movers: Mover[];
  loading: boolean;
  region: string;
  direction: 'up' | 'down';
  setDirection: (v: 'up' | 'down') => void;
  window_: number;
  setWindow: (v: number) => void;
  lang: Lang;
  t: (k: any) => string;
}) {
  const { withLang } = useI18n();
  return (
    <>
      <div className="flex flex-wrap gap-3 mb-3">
        <div className="flex gap-1">
          <button
            onClick={() => setDirection('up')}
            className={`px-3 py-1.5 rounded text-xs font-medium ${
              direction === 'up' ? 'bg-[#3ecf8e]/20 text-[#3ecf8e] border border-[#3ecf8e]/40'
                                 : 'bg-surface-raised text-fg-secondary hover:text-white'
            }`}
          >
            ▲ {t('tft.marketValue.movers.gainers')}
          </button>
          <button
            onClick={() => setDirection('down')}
            className={`px-3 py-1.5 rounded text-xs font-medium ${
              direction === 'down' ? 'bg-[#e44040]/20 text-pos-loss-text border border-[#e44040]/40'
                                   : 'bg-surface-raised text-fg-secondary hover:text-white'
            }`}
          >
            ▼ {t('tft.marketValue.movers.losers')}
          </button>
        </div>
        <div className="flex gap-1">
          {[7, 30].map(w => (
            <button
              key={w}
              onClick={() => setWindow(w)}
              className={`px-3 py-1.5 rounded text-xs font-medium ${
                window_ === w ? 'bg-accent-fill text-white' : 'bg-surface-raised text-fg-secondary hover:text-white'
              }`}
            >
              {w}d
            </button>
          ))}
        </div>
      </div>

      {loading && <SkeletonRows count={6} />}

      {!loading && movers.length === 0 && (
        <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
          {t('tft.marketValue.movers.notEnoughHistory')}
        </div>
      )}

      {!loading && movers.length > 0 && (
        <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
          <div className="hidden sm:grid grid-cols-[3rem_1fr_7rem_5rem_6rem] gap-2 px-4 py-2 text-[10px] uppercase text-fg-muted bg-surface-sunken">
            <div className="text-right">#</div>
            <div>{t('tft.marketValue.col.player')}</div>
            <div className="text-right">{t('tft.marketValue.col.now')}</div>
            <div className="text-right">{window_}d</div>
            <div className="text-right">Δ</div>
          </div>
          {movers.map((m, i) => {
            const slug = playerSlug(m);
            const color = direction === 'up' ? '#3ecf8e' : 'var(--pos-loss-text)';
            const sign = direction === 'up' ? '+' : '';
            return (
              <AppLink
                key={m.puuid}
                href={withLang(slug ? `/tft/player/${slug}?region=${region}` : '#')}
                className="block sm:grid sm:grid-cols-[3rem_1fr_7rem_5rem_6rem] gap-2 px-4 py-2 sm:items-center text-xs hover:bg-white/5 border-t border-border-subtle"
              >
                <div className="hidden sm:block text-right text-fg-secondary tabular-nums">{i + 1}</div>
                <div className="flex items-baseline gap-2 sm:block">
                  <span className="text-fg-secondary tabular-nums text-[10px] sm:hidden">#{i + 1}</span>
                  <span className="text-white truncate flex-1 sm:flex-initial">
                    {m.gameName || <span className="text-fg-muted">unbekannt</span>}
                    {m.tagLine && <span className="text-fg-muted text-[10px]"> #{m.tagLine}</span>}
                    <span
                      className="ml-2 text-[10px] uppercase tracking-widest"
                      style={{ color: TIER_COLORS[m.tier] || 'var(--fg-secondary)' }}
                    >
                      {m.tier.slice(0, 4)}
                    </span>
                  </span>
                </div>
                <div className="hidden sm:block text-right text-white tabular-nums">{fmtEur(m.currentValue, lang)}</div>
                <div className="hidden sm:block text-right text-fg-secondary tabular-nums text-[10px]">{fmtEur(m.previousValue, lang)}</div>
                {/* Mobile: now-value + delta in one row below the name; desktop keeps the 3-col split */}
                <div className="flex sm:block items-center justify-between mt-1 sm:mt-0 sm:text-right">
                  <span className="text-white tabular-nums sm:hidden">{fmtEur(m.currentValue, lang)}</span>
                  <span className="tabular-nums font-medium" style={{ color }}>
                    {sign}{fmtEur(m.delta, lang)}{' '}
                    <span className="text-[10px] opacity-80">{m.deltaPct >= 0 ? '+' : ''}{m.deltaPct.toFixed(1)}%</span>
                  </span>
                </div>
              </AppLink>
            );
          })}
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Distribution tab
// ─────────────────────────────────────────────────────────────────────────────

function DistributionTab({
  data, count, loading, lang, t,
}: {
  data: { label: string; count: number; midpoint: number }[];
  count: number;
  loading: boolean;
  lang: Lang;
  t: (k: any) => string;
}) {
  if (loading) {
    return <div className="bg-surface-base border border-border-subtle rounded p-8 h-72 animate-pulse" />;
  }
  if (data.length === 0) {
    return (
      <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
        —
      </div>
    );
  }
  return (
    <div className="bg-surface-base border border-border-subtle rounded p-5">
      <div className="flex items-center justify-between mb-3">
        <div className="text-fg-secondary text-xs uppercase tracking-widest">
          {t('tft.marketValue.distribution.title')}
        </div>
        <div className="text-fg-muted text-[10px]">
          {t('tft.marketValue.distribution.basedOn').replace('{n}', String(count))}
        </div>
      </div>
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 24, left: 8 }}>
            <XAxis
              dataKey="label"
              stroke="var(--fg-muted)"
              fontSize={10}
              tick={{ fill: 'var(--fg-secondary)' }}
              angle={-25}
              textAnchor="end"
              height={50}
            />
            <YAxis stroke="var(--fg-muted)" fontSize={10} tick={{ fill: 'var(--fg-secondary)' }} />
            <RechartsTooltip
              contentStyle={{
                backgroundColor: 'var(--surface-base)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 6,
                fontSize: 12,
              }}
              labelStyle={{ color: 'var(--fg-secondary)' }}
              formatter={(value: any) => [value, t('tft.marketValue.distribution.players')]}
            />
            <Bar dataKey="count" radius={[4, 4, 0, 0]}>
              {data.map((_, i) => (
                <Cell key={i} fill={`hsl(${250 + i * 6}, 60%, ${45 + i * 3}%)`} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="text-fg-muted text-[10px] mt-2 text-center">
        {t('tft.marketValue.distribution.xAxisHint')}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// shared
// ─────────────────────────────────────────────────────────────────────────────

// Tiny per-row value sparkline. Green if the series ended up, red if down,
// neutral if flat/insufficient. No axes/tooltip — it's a glance, not a chart.
function Sparkline({ data }: { data: { date: string; value: number }[] | undefined }) {
  if (!data || data.length < 2) return <div className="h-6" />;
  const first = data[0].value;
  const last = data[data.length - 1].value;
  const color = last > first ? 'var(--pos-win)' : last < first ? 'var(--pos-loss)' : 'var(--fg-muted)';
  return (
    <div className="h-6 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 3, right: 2, bottom: 3, left: 2 }}>
          <YAxis hide domain={['dataMin', 'dataMax']} />
          <Line type="monotone" dataKey="value" stroke={color} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function SkeletonRows({ count }: { count: number }) {
  return (
    <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="px-4 py-2 border-t border-border-subtle first:border-t-0">
          <div className="h-4 bg-surface-overlay rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

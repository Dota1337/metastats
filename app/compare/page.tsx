'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import dynamic from 'next/dynamic';
import Nav from '../components/Nav';
import Footer from '../components/Footer';
import PageHero from '../components/PageHero';
import DdragonImg from '../components/DdragonImg';
import { useI18n, LOCALE_MAP } from '../lib/i18n';
import { formatTier, NO_DIVISION_TIERS, rankTierColor } from '../lib/rank-format';
import { CDRAGON_PLUGINS_BASE, rankEmblemUrl } from '../lib/cdragon-base';
import { isRiftGame, MIN_RIFT_GAMES } from '../lib/lol-queue';
import { lineAt, replaceLine } from '../lib/tft-player-search';
import { usePlayerSuggest } from '../lib/usePlayerSuggest';
import PlayerSuggestList, { RegionTag } from '../components/PlayerSuggestList';
import AppLink from '../components/AppLink';

const CompareRadar = dynamic(() => import('../components/CompareRadar'), { ssr: false });

// === Shared types & helpers ===

const REGIONS = [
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

const TIER_ORDER: Record<string, number> = {
  IRON: 1, BRONZE: 2, SILVER: 3, GOLD: 4, PLATINUM: 5,
  EMERALD: 6, DIAMOND: 7, MASTER: 8, GRANDMASTER: 9, CHALLENGER: 10,
};
const RANK_ORDER: Record<string, number> = { IV: 1, III: 2, II: 3, I: 4 };

function getTierColor(tier: string | undefined): string {
  return rankTierColor(tier) || 'var(--fg-secondary)';
}

function formatMarketValue(value: number): string {
  if (value >= 1_000_000) return '$' + (value / 1_000_000).toFixed(1) + 'M';
  if (value >= 1_000) return '$' + (value / 1_000).toFixed(0) + 'k';
  return '$' + String(value);
}

function rankToNumber(tier: string, rank: string, lp: number): number {
  return (TIER_ORDER[tier] || 0) * 1000 + (RANK_ORDER[rank] || 0) * 100 + lp;
}

function formatRank(tier: string, rank: string, lp: number): string {
  const t = tier.charAt(0) + tier.slice(1).toLowerCase();
  // Drop the division for Challenger / GM / Master — those tiers have none.
  if (NO_DIVISION_TIERS.has(tier)) return `${t} (${lp} LP)`;
  return `${t} ${rank} (${lp} LP)`;
}

function getChampionStats(matches: any[]): Array<{ champion: string; games: number; wins: number; winrate: number }> {
  const map: Record<string, { games: number; wins: number }> = {};
  for (const m of matches) {
    if (!map[m.champion]) map[m.champion] = { games: 0, wins: 0 };
    map[m.champion].games++;
    if (m.win) map[m.champion].wins++;
  }
  return Object.entries(map)
    .map(([champion, s]) => ({ champion, games: s.games, wins: s.wins, winrate: Math.round((s.wins / s.games) * 100) }))
    .sort((a, b) => b.games - a.games);
}

// Recent-form takes the newest N matches and returns them as compact W/L
// markers. Returns newest-first so the UI can render left-to-right
// chronologically by reversing.
function getRecentForm(matches: any[], n = 10): boolean[] {
  return matches.slice(0, n).map(m => Boolean(m.win));
}

// Streak helpers — counts the current (newest-end) consecutive run and the
// longest run anywhere in the window. Positive = win-streak, negative = lose.
function getStreaks(matches: any[]): { current: number; longestWin: number; longestLose: number } {
  if (matches.length === 0) return { current: 0, longestWin: 0, longestLose: 0 };
  // Current streak: scan from newest (index 0) forward, all same outcome
  const newestWin = !!matches[0].win;
  let current = 0;
  for (const m of matches) {
    if (!!m.win !== newestWin) break;
    current++;
  }
  current = newestWin ? current : -current;
  // Longest streaks anywhere in the window
  let lw = 0, ll = 0, runW = 0, runL = 0;
  for (const m of matches) {
    if (m.win) { runW++; runL = 0; lw = Math.max(lw, runW); }
    else { runL++; runW = 0; ll = Math.max(ll, runL); }
  }
  return { current, longestWin: lw, longestLose: ll };
}

// Damage breakdown across the sample — anti-noise by aggregating before
// computing the ratio. Returns physical/magic/true % shares.
function getDamageBreakdown(matches: any[]): { phys: number; mag: number; tru: number; total: number } {
  let p = 0, m = 0, tr = 0;
  for (const x of matches) {
    p += x.physicalDamageDealtToChampions || 0;
    m += x.magicDamageDealtToChampions || 0;
    tr += x.trueDamageDealtToChampions || 0;
  }
  const total = p + m + tr || 1;
  return { phys: (p / total) * 100, mag: (m / total) * 100, tru: (tr / total) * 100, total: p + m + tr };
}

function getVisionStats(matches: any[]): { wardsPlaced: number; wardsKilled: number; controlWards: number } {
  const games = matches.length || 1;
  let wp = 0, wk = 0, cw = 0;
  for (const m of matches) {
    wp += m.wardsPlaced || 0;
    wk += m.wardsKilled || 0;
    cw += m.controlWardsPlaced || 0;
  }
  return {
    wardsPlaced: Math.round((wp / games) * 10) / 10,
    wardsKilled: Math.round((wk / games) * 10) / 10,
    controlWards: Math.round((cw / games) * 10) / 10,
  };
}

function getObjectiveStats(matches: any[]): { drakes: number; barons: number; turrets: number; firstBloods: number } {
  const games = matches.length || 1;
  let dr = 0, br = 0, tu = 0, fb = 0;
  for (const m of matches) {
    dr += m.dragonKills || m.dragonTakedowns || 0;
    br += m.baronKills || m.baronTakedowns || 0;
    tu += m.turretKills || m.turretTakedowns || 0;
    if (m.firstBloodKill || m.firstBloodAssist) fb++;
  }
  return {
    drakes: Math.round((dr / games) * 10) / 10,
    barons: Math.round((br / games) * 10) / 10,
    turrets: Math.round((tu / games) * 10) / 10,
    firstBloods: Math.round((fb / games) * 100),
  };
}

// Riot's `teamPosition` is the most reliable role marker (final assigned
// role); fall back to the raw `role`/`lane` if missing.
function getRoleDistribution(matches: any[]): { role: string; count: number; pct: number }[] {
  const counts: Record<string, number> = { TOP: 0, JUNGLE: 0, MIDDLE: 0, BOTTOM: 0, UTILITY: 0, OTHER: 0 };
  for (const m of matches) {
    const r = (m.teamPosition || m.individualPosition || m.role || '').toUpperCase();
    if (r === 'TOP') counts.TOP++;
    else if (r === 'JUNGLE') counts.JUNGLE++;
    else if (r === 'MIDDLE' || r === 'MID') counts.MIDDLE++;
    else if (r === 'BOTTOM' || r === 'ADC' || r === 'CARRY') counts.BOTTOM++;
    else if (r === 'UTILITY' || r === 'SUPPORT' || r === 'SUP') counts.UTILITY++;
    else counts.OTHER++;
  }
  const total = matches.length || 1;
  return Object.entries(counts)
    .filter(([, c]) => c > 0)
    .map(([role, count]) => ({ role, count, pct: (count / total) * 100 }))
    .sort((a, b) => b.count - a.count);
}

// Head-to-head winner counter — used by the score banner. Stats where
// higher = better; KDA / winrate / damage / vision / rank / objectives.
function countCategoryWins(s1: any, s2: any): { p1: number; p2: number; tie: number } {
  const cats: Array<[number, number]> = [
    [s1.rankNum, s2.rankNum],
    [s1.marketValue, s2.marketValue],
  ];
  // Spielwerte zaehlen nur, wenn beide genug Kluft-Spiele haben — sonst
  // gewinnt ein Spieler ohne Spiele nicht gegen "0".
  if (s1.hasGames && s2.hasGames) cats.push(
    [s1.winrate, s2.winrate],
    [s1.kda, s2.kda],
    [s1.csPerMin, s2.csPerMin],
    [s1.dmgPerMin, s2.dmgPerMin],
    [s1.visionScore, s2.visionScore],
  );
  let p1 = 0, p2 = 0, tie = 0;
  for (const [a, b] of cats) {
    if (a > b) p1++;
    else if (b > a) p2++;
    else tie++;
  }
  return { p1, p2, tie };
}

// === ComparisonBar ===

function ComparisonBar({ label, value1, value2, format1, format2 }: {
  label: string; value1: number; value2: number; format1: string; format2: string;
}) {
  const max = Math.max(value1, value2) || 1;
  const pct1 = (value1 / max) * 100;
  const pct2 = (value2 / max) * 100;
  const p1Wins = value1 > value2;
  const p2Wins = value2 > value1;
  const tie = value1 === value2;
  // Gold accent on the winning side, dim grey on the loser. Tie = both gold.
  const c1 = tie ? '#c89b3c' : p1Wins ? '#c89b3c' : '#3a4a64';
  const c2 = tie ? '#c89b3c' : p2Wins ? '#c89b3c' : '#3a4a64';
  return (
    <div className="mb-4">
      <div className="text-center text-fg-secondary text-xs mb-1">{label}</div>
      <div className="flex items-center gap-2">
        <span className={`text-xs sm:text-sm w-16 sm:w-24 text-right shrink-0 tabular-nums font-medium ${p1Wins ? 'text-accent' : 'text-white'}`}>{format1}</span>
        <div className="flex-1 flex gap-1">
          <div className="flex-1 flex justify-end">
            <div
              className="h-5 rounded-l transition-all duration-500"
              style={{ width: `${pct1}%`, backgroundColor: c1, boxShadow: p1Wins ? '0 0 12px rgba(200,155,60,0.35)' : 'none' }}
            />
          </div>
          <div className="flex-1 flex justify-start">
            <div
              className="h-5 rounded-r transition-all duration-500"
              style={{ width: `${pct2}%`, backgroundColor: c2, boxShadow: p2Wins ? '0 0 12px rgba(200,155,60,0.35)' : 'none' }}
            />
          </div>
        </div>
        <span className={`text-xs sm:text-sm w-16 sm:w-24 shrink-0 tabular-nums font-medium ${p2Wins ? 'text-accent' : 'text-white'}`}>{format2}</span>
      </div>
    </div>
  );
}

// === New visual blocks ===

function HeadToHeadBanner({ p1, p2, name1, name2 }: { p1: number; p2: number; name1: string; name2: string }) {
  const total = p1 + p2 || 1;
  const w1 = (p1 / total) * 100;
  const { t } = useI18n();
  return (
    <div className="mb-6">
      <div className="flex items-center justify-between text-xs mb-2">
        <span className={`font-semibold ${p1 > p2 ? 'text-accent' : 'text-fg-secondary'}`}>{name1}</span>
        <span className="text-fg-muted">{t('tft.compare.headToHead')}</span>
        <span className={`font-semibold ${p2 > p1 ? 'text-accent' : 'text-fg-secondary'}`}>{name2}</span>
      </div>
      <div className="relative h-2.5 rounded-full bg-surface-overlay overflow-hidden">
        <div
          className="absolute left-0 top-0 h-full bg-gradient-to-r from-accent to-[#d4a94a] transition-all duration-700"
          style={{ width: `${w1}%`, boxShadow: '0 0 8px rgba(200,155,60,0.45)' }}
        />
      </div>
      <div className="flex items-center justify-between text-[10px] mt-1.5 tabular-nums">
        <span className={p1 > p2 ? 'text-accent font-bold' : 'text-fg-muted'}>{p1} {p1 === 1 ? t('compare.category') : t('compare.categories')}</span>
        <span className={p2 > p1 ? 'text-accent font-bold' : 'text-fg-muted'}>{p2} {p2 === 1 ? t('compare.category') : t('compare.categories')}</span>
      </div>
    </div>
  );
}

function TierBadgeRow({ s1, s2 }: { s1: any; s2: any }) {
  const e1 = rankEmblemUrl(s1.tier);
  const e2 = rankEmblemUrl(s2.tier);
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-2 gap-3 mb-6">
      {[
        { stat: s1, emblem: e1 },
        { stat: s2, emblem: e2 },
      ].map((p, i) => (
        <div key={i} className="bg-surface-sunken border border-border-subtle rounded-lg p-3 flex items-center gap-3">
          {p.emblem ? (
            <img src={p.emblem} alt={p.stat.tier || ''} className="w-14 h-14 object-contain" />
          ) : (
            <div className="w-14 h-14 rounded bg-surface-overlay" />
          )}
          <div className="min-w-0">
            <div className="text-white text-sm font-medium">{p.stat.rankStr || t('player.unranked')}</div>
            {p.stat.tier && (
              <div className="text-[10px] uppercase tracking-widest mt-0.5" style={{ color: getTierColor(p.stat.tier) }}>
                {p.stat.tier}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function RecentFormRow({ form, streaks, side }: { form: boolean[]; streaks: { current: number; longestWin: number; longestLose: number }; side: 'left' | 'right' }) {
  const wins = form.filter(Boolean).length;
  const losses = form.length - wins;
  // Render chronologically left→right (oldest first). The match list is
  // newest-first so we reverse for display.
  const ordered = [...form].reverse();
  const streakText =
    streaks.current > 0 ? `${streaks.current}W Streak` :
    streaks.current < 0 ? `${-streaks.current}L Streak` :
    '–';
  return (
    <div className={`flex items-center gap-2 ${side === 'right' ? 'justify-end' : ''}`}>
      <div className="flex gap-1">
        {ordered.map((w, i) => (
          <div
            key={i}
            className={`w-3.5 h-3.5 rounded-sm ${w ? 'bg-[#3ecf8e]' : 'bg-[#e44040]'}`}
            style={{ boxShadow: w ? '0 0 4px rgba(62,207,142,0.4)' : '0 0 4px rgba(228,64,64,0.3)' }}
            title={w ? 'Win' : 'Loss'}
          />
        ))}
      </div>
      <div className="text-[10px] tabular-nums">
        <span className="text-[#3ecf8e]">{wins}</span>
        <span className="text-fg-muted">-</span>
        <span className="text-pos-loss-text">{losses}</span>
        <span className={`ml-1.5 ${streaks.current > 0 ? 'text-[#3ecf8e]' : streaks.current < 0 ? 'text-pos-loss-text' : 'text-fg-muted'}`}>
          · {streakText}
        </span>
      </div>
    </div>
  );
}

function DamageBreakdownBar({ breakdown }: { breakdown: { phys: number; mag: number; tru: number } }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-3 rounded overflow-hidden bg-surface-sunken">
        <div className="bg-[#e0a85a] transition-all duration-500" style={{ width: `${breakdown.phys}%` }} title={`Physical ${breakdown.phys.toFixed(0)}%`} />
        <div className="bg-[#4488ee] transition-all duration-500" style={{ width: `${breakdown.mag}%` }} title={`Magic ${breakdown.mag.toFixed(0)}%`} />
        <div className="bg-[#cfd6dc] transition-all duration-500" style={{ width: `${breakdown.tru}%` }} title={`True ${breakdown.tru.toFixed(0)}%`} />
      </div>
      <div className="flex justify-between text-[9px] tabular-nums text-fg-secondary">
        <span>P {breakdown.phys.toFixed(0)}%</span>
        <span>M {breakdown.mag.toFixed(0)}%</span>
        <span>T {breakdown.tru.toFixed(0)}%</span>
      </div>
    </div>
  );
}

function MiniStatCard({ label, value, accent }: { label: string; value: string | number; accent?: boolean }) {
  return (
    <div className="bg-surface-sunken border border-border-subtle rounded p-2 text-center">
      <div className={`text-base font-semibold tabular-nums ${accent ? 'text-accent' : 'text-white'}`}>{value}</div>
      <div className="text-[9px] uppercase tracking-widest text-fg-muted mt-0.5">{label}</div>
    </div>
  );
}

const ROLE_COLORS: Record<string, string> = {
  TOP: '#c89b3c', JUNGLE: '#3ecf8e', MIDDLE: '#4488ee',
  BOTTOM: '#e0a85a', UTILITY: '#a892ff', OTHER: 'var(--fg-muted)',
};
const ROLE_LABELS: Record<string, string> = {
  TOP: 'Top', JUNGLE: 'Jng', MIDDLE: 'Mid', BOTTOM: 'ADC', UTILITY: 'Sup', OTHER: 'Other',
};

function RoleDonut({ roles, size = 80 }: { roles: { role: string; count: number; pct: number }[]; size?: number }) {
  if (roles.length === 0) {
    return <div className="text-fg-muted text-xs text-center py-2">–</div>;
  }
  // Build conic-gradient string from role percentages
  let acc = 0;
  const stops: string[] = [];
  for (const r of roles) {
    const start = acc;
    acc += r.pct;
    stops.push(`${ROLE_COLORS[r.role]} ${start}% ${acc}%`);
  }
  const bg = `conic-gradient(${stops.join(', ')})`;
  const primary = roles[0];
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        className="rounded-full relative"
        style={{ width: size, height: size, background: bg }}
      >
        <div
          className="absolute inset-2 rounded-full bg-surface-base flex items-center justify-center"
          style={{ inset: `${size * 0.18}px` }}
        >
          <div className="text-center leading-tight">
            <div className="text-white text-xs font-semibold">{ROLE_LABELS[primary.role]}</div>
            <div className="text-[9px] text-fg-secondary tabular-nums">{primary.pct.toFixed(0)}%</div>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-2 gap-y-0.5 justify-center text-[9px]">
        {roles.map(r => (
          <div key={r.role} className="flex items-center gap-1">
            <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ROLE_COLORS[r.role] }} />
            <span className="text-fg-secondary tabular-nums">{ROLE_LABELS[r.role]} {r.pct.toFixed(0)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ChampionPoolBlock({ pool, count }: { pool: { champion: string; games: number; winrate: number }[]; count: number }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="text-white text-2xl font-semibold tabular-nums">{count}</div>
      <div className="text-[9px] uppercase tracking-widest text-fg-muted">{t('nav.champions')}</div>
      <div className="flex gap-1 mt-1 flex-wrap justify-center">
        {pool.slice(0, 6).map(c => (
          <DdragonImg
            key={c.champion}
            path={`img/champion/${c.champion}.png`}
            alt={c.champion}
            title={`${c.champion} · ${c.games} games · ${c.winrate}% WR`}
            className="w-7 h-7 rounded-sm border border-border-subtle"
          />
        ))}
      </div>
    </div>
  );
}

// === Main Page ===

const noSubscribe = () => () => {};

export default function AnalysePage() {
  // Seitenlokal, NICHT in app/layout.tsx: die Rank-Embleme sind nach dem
  // Bild-Proxy die einzigen verbliebenen Direktzugriffe auf CommunityDragon,
  // und sie kommen nur auf dieser Seite und /tft/compare vor. Ein preconnect
  // im Layout wuerde auf jeder Route eine ungenutzte TLS-Verbindung oeffnen --
  // derselbe Grund, aus dem der Preload in app/layout.tsx:86 seinerzeit nach
  // app/page.tsx gewandert ist. ReactDOM.preconnect ist idempotent und der
  // fuer Client Components dokumentierte Weg.
  ReactDOM.preconnect(CDRAGON_PLUGINS_BASE);
  const { t } = useI18n();
  // Adresse einmal lesen (/multi-search leitet mit ?mode=multi&q= hierher).
  // Ohne useSearchParams, das hier einen Suspense-Rahmen braeuchte.
  const urlSearch = useSyncExternalStore(noSubscribe, () => window.location.search, () => null);
  const urlParams = urlSearch === null ? null : new URLSearchParams(urlSearch);
  const [modeOverride, setMode] = useState<'multi' | 'compare' | null>(null);
  const mode = modeOverride ?? (urlParams?.get('mode') === 'multi' ? 'multi' : 'compare');
  const [region, setRegion] = useState('euw1');
  const initialQuery = (urlParams?.get('q') || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean).slice(0, 5).join('\n');

  return (
    <div className="min-h-screen bg-surface-page flex flex-col">
      <Nav active="analyse" />

      <PageHero title={t('nav.analyse')} subtitle={t('compare.subtitle')} leftChampion="Darius" rightChampion="Garen" />

      <main className="flex-1 max-w-4xl mx-auto w-full px-4 py-6">
        {/* Mode tabs */}
        <div className="flex gap-2 mb-6">
          <button
            onClick={() => setMode('compare')}
            className={`px-5 py-2 rounded-lg text-sm font-medium transition-all ${mode === 'compare' ? 'bg-accent-a10 text-accent border border-accent-a30' : 'text-fg-muted hover:text-fg-secondary'}`}
          >
            {t('compare.title')}
          </button>
          <button
            onClick={() => setMode('multi')}
            className={`px-5 py-2 rounded-lg text-sm font-medium transition-all ${mode === 'multi' ? 'bg-accent-a10 text-accent border border-accent-a30' : 'text-fg-muted hover:text-fg-secondary'}`}
          >
            {t('multi.title')}
          </button>
        </div>

        {mode === 'multi' ? (
          urlSearch === null ? null : <MultiSearchTab region={region} setRegion={setRegion} initialQuery={initialQuery} />
        ) : (
          <CompareTab region={region} setRegion={setRegion} />
        )}
      </main>

      <Footer />
    </div>
  );
}

// === Multi-Search Tab ===

type MultiError = '' | 'notFound' | 'rateLimited' | 'unavailable' | 'tagMissing';
// region je Ergebnis: die Auswahl laesst sich nach der Suche aendern, der Link
// muss aber in die Region zeigen, in der gesucht wurde.
interface PlayerResult { name: string; tag: string; region: string; loading: boolean; error: MultiError; data: any | null; }

// Ein voller Profil-Abruf kostet rund 65 Riot-Aufrufe — hoechstens zwei
// gleichzeitig, damit fuenf Namen nicht den gemeinsamen Schluessel leeren.
const MULTI_PARALLEL = 2;

async function fetchMultiPlayer(p: PlayerResult): Promise<Pick<PlayerResult, 'error' | 'data'>> {
  try {
    const res = await fetch(`/api/summoner?name=${encodeURIComponent(`${p.name}#${p.tag}`)}&region=${p.region}`);
    if (res.status === 404) return { error: 'notFound', data: null };
    if (res.status === 429) return { error: 'rateLimited', data: null };
    if (!res.ok) return { error: 'unavailable', data: null };
    return { error: '', data: await res.json() };
  } catch {
    return { error: 'unavailable', data: null };
  }
}

function parseMultiLine(line: string, region: string): PlayerResult {
  const hash = line.indexOf('#');
  const name = (hash === -1 ? line : line.slice(0, hash)).trim();
  // Tag = erstes Wort nach #, damit ein Lobby-Zusatz („joined the lobby“) wegfaellt.
  const tag = hash === -1 ? '' : (line.slice(hash + 1).trim().split(/\s+/)[0] || '');
  const ok = name.length > 0 && tag.length > 0;
  return { name: name || line, tag, region, loading: ok, error: ok ? '' : 'tagMissing', data: null };
}

// Tasten, mit denen der Cursor die Zeile verlassen kann: deren Vorschlaege
// passen dann nicht mehr (↑/↓ verbraucht die offene Liste vorher selbst).
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function MultiSearchTab({ region, setRegion, initialQuery }: { region: string; setRegion: (r: string) => void; initialQuery: string }) {
  const { t, withLang } = useI18n();
  const [input, setInput] = useState(initialQuery);
  const [results, setResults] = useState<PlayerResult[]>([]);
  const [searching, setSearching] = useState(false);
  const searchReq = useRef(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Zeile, fuer die die Vorschlaege gerade laufen.
  const lineRef = useRef({ start: 0, end: 0 });
  // Per Vorschlag eingesetzte Zeilen → Name, Tag, Server. Schluessel ist die
  // ganze Zeile: Tags koennen Leerzeichen haben („KR 1“), die parseMultiLine
  // als Lobby-Zusatz abschneiden wuerde.
  const picked = useRef(new Map<string, { name: string; tag: string; region: string | null }>());
  const suggest = usePlayerSuggest('lol', hit => {
    const value = `${hit.gameName}#${hit.tagLine}`;
    const next = replaceLine(input, lineRef.current.start, lineRef.current.end, value);
    picked.current.set(value.trim(), { name: hit.gameName.trim(), tag: hit.tagLine.trim(), region: hit.region });
    setInput(next.text);
    requestAnimationFrame(() => textRef.current?.setSelectionRange(next.caret, next.caret));
  });

  const setRow = (req: number, index: number, patch: Partial<PlayerResult>) => {
    if (req !== searchReq.current) return;
    setResults(prev => { const next = [...prev]; next[index] = { ...next[index], ...patch }; return next; });
  };

  const handleSearch = async () => {
    const lines = input.split('\n').map(l => l.trim()).filter(l => l.length > 0).slice(0, 5);
    if (lines.length === 0) return;

    const req = ++searchReq.current;
    const initial = lines.map((line): PlayerResult => {
      const p = picked.current.get(line);
      return p
        ? { name: p.name, tag: p.tag, region: p.region ?? region, loading: true, error: '', data: null }
        : parseMultiLine(line, region);
    });
    setResults(initial);
    setSearching(true);

    const queue = initial.map((p, i) => i).filter(i => initial[i].loading);
    const worker = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const r = await fetchMultiPlayer(initial[i]);
        setRow(req, i, { loading: false, ...r });
      }
    };
    await Promise.all(Array.from({ length: MULTI_PARALLEL }, worker));
    if (req === searchReq.current) setSearching(false);
  };

  // Einzelne Zeile neu holen. Nur moeglich, solange keine Suche laeuft — so
  // bleibt es bei hoechstens zwei Abrufen gleichzeitig.
  const retryRow = async (index: number) => {
    const p = results[index];
    if (!p || searching || p.loading) return;
    const req = ++searchReq.current;
    setSearching(true);
    setRow(req, index, { loading: true, error: '' });
    const r = await fetchMultiPlayer(p);
    setRow(req, index, { loading: false, ...r });
    if (req === searchReq.current) setSearching(false);
  };

  const getSoloQueue = (ranked: any[]) => Array.isArray(ranked) ? ranked.find((r: any) => r.queueType === 'RANKED_SOLO_5x5') || null : null;
  const getKDA = (data: any) => {
    if (!data?.matches || data.matches.length === 0) return null;
    const m = data.matches;
    const k = m.reduce((s: number, g: any) => s + (g.kills || 0), 0);
    const d = m.reduce((s: number, g: any) => s + (g.deaths || 0), 0);
    const a = m.reduce((s: number, g: any) => s + (g.assists || 0), 0);
    return d === 0 ? 'Perfect' : ((k + a) / d).toFixed(2);
  };
  const getWinrate = (solo: any) => {
    if (!solo) return null;
    const total = solo.wins + solo.losses;
    return total === 0 ? null : Math.round((solo.wins / total) * 100);
  };
  const getPlayerLink = (player: PlayerResult) =>
    `/player/${encodeURIComponent(player.name)}--${encodeURIComponent(player.tag)}?region=${player.region}`;

  return (
    <>
      <div className="bg-surface-base border border-border-subtle rounded-lg p-4 sm:p-6 mb-6">
        <label className="block text-fg-secondary text-sm mb-2">
          {t('multi.subtitle')} ({t('multi.inputHint')})
        </label>
        <textarea
          ref={textRef}
          value={input}
          {...suggest.inputProps('multi')}
          onChange={e => {
            setInput(e.target.value);
            // Eingefuegter Text (oft mehrere Namen aus der Lobby): keine Liste.
            if ((e.nativeEvent as InputEvent).inputType === 'insertFromPaste') { suggest.close(); return; }
            const at = lineAt(e.target.value, e.target.selectionStart);
            lineRef.current = at;
            suggest.update('multi', at.line, e.currentTarget);
          }}
          onKeyDown={e => {
            if (suggest.onKeyDown(e)) return;
            if (CARET_KEYS.has(e.key)) suggest.close();
          }}
          onClick={() => suggest.close()}
          placeholder={t('compare.placeholder')}
          rows={4}
          className="w-full bg-surface-page border border-border-subtle rounded-lg p-3 text-white text-sm placeholder-fg-muted focus:outline-none focus:border-accent resize-none"
        />
        <PlayerSuggestList s={suggest} game="lol" />
        <div className="flex flex-wrap items-center gap-3 mt-3">
          <select value={region} onChange={e => setRegion(e.target.value)}
            className="bg-surface-page border border-border-subtle rounded px-3 py-2 text-white text-sm outline-none">
            {REGIONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <button onClick={handleSearch} disabled={searching || !input.trim()}
            className="bg-accent hover:bg-[#d4a94e] disabled:opacity-50 text-black font-semibold px-6 py-2 rounded text-sm transition-colors">
            {searching ? t('common.loading') : t('home.searchBtn')}
          </button>
        </div>
      </div>

      {results.length > 0 && (
        <div className="space-y-2">
          {results.map((player, i) => {
            if (player.loading) return (
              <div key={i} className="bg-surface-base border border-border-subtle rounded-lg p-4 flex items-center gap-4">
                <div className="w-10 h-10 rounded-full bg-surface-overlay animate-pulse" />
                <div className="flex-1"><div className="h-4 w-32 bg-surface-overlay rounded animate-pulse" /></div>
                <span className="text-fg-secondary text-sm">{t('common.loading')}</span>
              </div>
            );
            if (player.error) {
              const msg = player.error === 'notFound' ? t('compare.notFound')
                : player.error === 'tagMissing' ? t('multi.tagMissing')
                : player.error === 'rateLimited' ? t('player.rateLimited')
                : t('error.temporarilyUnavailable');
              const canRetry = player.error === 'rateLimited' || player.error === 'unavailable';
              return (
                <div key={i} className="bg-surface-base border border-border-subtle rounded-lg p-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="w-10 h-10 rounded-full bg-surface-overlay flex items-center justify-center text-fg-muted">?</div>
                  <span className="text-white text-sm flex-1 min-w-0 truncate">{player.name}{player.tag ? `#${player.tag}` : ''}</span>
                  <span className={`text-sm ${canRetry ? 'text-fg-secondary' : 'text-red-400'}`}>{msg}</span>
                  {canRetry && (
                    <button onClick={() => retryRow(i)} disabled={searching}
                      className="text-accent hover:text-[#d4a94a] disabled:opacity-50 text-xs font-medium px-2 py-1 rounded transition-colors">
                      {t('error.retry')}
                    </button>
                  )}
                </div>
              );
            }

            const data = player.data;
            const summoner = data?.summoner;
            const solo = getSoloQueue(data?.ranked);
            const winrate = getWinrate(solo);
            const kda = getKDA(data);
            const marketValue = data?.storedMarketValue;

            return (
              <AppLink key={i} href={withLang(getPlayerLink(player))}
                className="bg-surface-base border border-border-subtle rounded-lg p-4 flex items-center gap-3 hover:border-accent-a40 transition-colors">
                {summoner?.profileIconId ? (
                  <DdragonImg path={`img/profileicon/${summoner.profileIconId}.png`}
                    alt="" className="w-10 h-10 rounded-full border border-border-subtle flex-shrink-0" />
                ) : <div className="w-10 h-10 rounded-full bg-surface-overlay flex-shrink-0" />}
                <div className="flex-1 min-w-0">
                  <div className="text-white text-sm font-medium truncate">{summoner?.name || `${player.name}#${player.tag}`}</div>
                  <div className="text-fg-muted text-xs">{t('player.level')} {summoner?.summonerLevel || '?'}</div>
                </div>
                <div className="hidden sm:block text-center">
                  {solo ? (
                    <span className="text-sm font-medium" style={{ color: getTierColor(solo.tier) }}>
                      {formatTier(solo.tier, solo.rank)}
                    </span>
                  ) : <span className="text-fg-muted text-xs">{t('player.unranked')}</span>}
                </div>
                <div className="hidden sm:block text-center w-14">
                  {winrate !== null ? (
                    <span className="text-sm font-medium" style={{ color: winrate >= 50 ? '#2dbe6e' : '#e74c3c' }}>{winrate}%</span>
                  ) : <span className="text-fg-muted text-xs">-</span>}
                </div>
                <div className="hidden sm:block text-center w-12">
                  {kda ? <span className="text-white text-sm">{kda}</span> : <span className="text-fg-muted text-xs">-</span>}
                </div>
                <div className="text-right flex-shrink-0">
                  {marketValue ? (
                    <span className="text-accent text-sm font-semibold">{formatMarketValue(marketValue)}</span>
                  ) : <span className="text-fg-muted text-xs">-</span>}
                </div>
              </AppLink>
            );
          })}
        </div>
      )}
    </>
  );
}

// === Compare Tab ===

function CompareTab({ region, setRegion }: { region: string; setRegion: (r: string) => void }) {
  const { t, lang } = useI18n();
  const numLocale = LOCALE_MAP[lang];
  const [player1Input, setPlayer1Input] = useState('');
  const [player2Input, setPlayer2Input] = useState('');
  // Server aus einem gewaehlten Vorschlag; null = gemeinsame Auswahl unten.
  // Tippen loescht ihn, weil dann ein anderer Spieler gemeint sein kann.
  const [player1Region, setPlayer1Region] = useState<string | null>(null);
  const [player2Region, setPlayer2Region] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [player1, setPlayer1] = useState<any>(null);
  const [player2, setPlayer2] = useState<any>(null);
  const suggest = usePlayerSuggest('lol', (hit, key) => {
    const value = `${hit.gameName}#${hit.tagLine}`;
    if (key === 'p1') { setPlayer1Input(value); setPlayer1Region(hit.region); }
    else { setPlayer2Input(value); setPlayer2Region(hit.region); }
  });

  async function fetchPlayer(name: string, region: string) {
    const summonerRes = await fetch(`/api/summoner?name=${encodeURIComponent(name)}&region=${region}`);
    if (summonerRes.status === 404) throw new Error(`"${name}" ${t('compare.notFound').toLowerCase()}`);
    // 429/502/503: Riot ueberlastet — nicht als "nicht gefunden" ausgeben.
    if (!summonerRes.ok) throw new Error(t('player.rateLimited'));
    const summoner = await summonerRes.json();
    // Summoner response already includes matches when fresh
    if (summoner.matches && summoner.matches.length > 0) {
      return { summoner, matches: { matches: summoner.matches } };
    }
    // Fallback: fetch matches separately
    const matchesRes = await fetch(`/api/matches?puuid=${summoner.summoner.puuid}&region=${region}`);
    // Ladefehler ist kein "0 Spiele": sonst stuende der Spieler mit 0 % da.
    if (!matchesRes.ok) throw new Error(t('player.rateLimited'));
    const matches = await matchesRes.json();
    return { summoner, matches };
  }

  async function handleCompare() {
    if (!player1Input.trim() || !player2Input.trim()) { setError(t('compare.enterBoth')); return; }
    setLoading(true); setError(''); setPlayer1(null); setPlayer2(null);
    try {
      // Sequential to avoid rate limiting (each player uses ~30-70 API calls)
      const p1 = await fetchPlayer(player1Input.trim(), player1Region ?? region);
      setPlayer1(p1);
      const p2 = await fetchPlayer(player2Input.trim(), player2Region ?? region);
      setPlayer2(p2);
    } catch (e: any) { setError(e.message || t('tft.player.error')); }
    finally { setLoading(false); }
  }

  function getStats(data: any) {
    const solo = Array.isArray(data.summoner.ranked)
      ? data.summoner.ranked.find((r: any) => r.queueType === 'RANKED_SOLO_5x5')
      : null;
    const all = data.matches?.matches || data.summoner?.matches || [];
    // Nur Kluft-Spiele wie auf der Spielerseite: ARAM/Arena verzerren KDA,
    // CS und Schaden, und Arena-"Sieg" heisst nur obere Haelfte.
    const matches = all.filter(isRiftGame);
    const hasGames = matches.length >= MIN_RIFT_GAMES;
    const totalGames = matches.length || 1;
    const wins = matches.filter((m: any) => m.win).length;
    const winrate = Math.round((wins / totalGames) * 100);
    const kills = matches.reduce((s: number, m: any) => s + (m.kills || 0), 0);
    const deaths = matches.reduce((s: number, m: any) => s + (m.deaths || 0), 0);
    const assists = matches.reduce((s: number, m: any) => s + (m.assists || 0), 0);
    const kda = deaths === 0 ? kills + assists : (kills + assists) / deaths;
    const totalMin = matches.reduce((s: number, m: any) => s + (m.gameDuration || 0) / 60, 0);
    const csPerMin = totalMin > 0 ? matches.reduce((s: number, m: any) => s + (m.cs || 0), 0) / totalMin : 0;
    const dmgPerMin = totalMin > 0 ? matches.reduce((s: number, m: any) => s + (m.damageDealt || m.totalDamageDealtToChampions || 0), 0) / totalMin : 0;
    const visionScore = matches.reduce((s: number, m: any) => s + (m.visionScore || 0), 0) / totalGames;
    const allChampions = getChampionStats(matches);
    return {
      tier: solo?.tier as string | undefined,
      rank: solo?.rank as string | undefined,
      lp: solo?.leaguePoints as number | undefined,
      rankNum: solo ? rankToNumber(solo.tier, solo.rank, solo.leaguePoints) : 0,
      rankStr: solo ? formatRank(solo.tier, solo.rank, solo.leaguePoints) : '',
      winrate, kda: Math.round(kda * 100) / 100,
      csPerMin: Math.round(csPerMin * 10) / 10,
      dmgPerMin: Math.round(dmgPerMin),
      visionScore: Math.round(visionScore * 10) / 10,
      marketValue: data.summoner.storedMarketValue || 0,
      champions: allChampions.slice(0, 3),
      championPoolSize: allChampions.length,
      topChampions: allChampions.slice(0, 6),
      recentForm: getRecentForm(matches),
      streaks: getStreaks(matches),
      damage: getDamageBreakdown(matches),
      vision: getVisionStats(matches),
      objectives: getObjectiveStats(matches),
      roles: getRoleDistribution(matches),
      sampleSize: matches.length,
      hasGames,
    };
  }

  const s1 = player1 ? getStats(player1) : null;
  const s2 = player2 ? getStats(player2) : null;

  return (
    <>
      <div className="bg-surface-base border border-border-subtle rounded-lg p-4 sm:p-6 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
          <div>
            <label className="block text-fg-secondary text-xs mb-1">{t('compare.player1')}</label>
            <div className="relative">
              <input type="text" placeholder="Name#Tag" value={player1Input}
                {...suggest.inputProps('p1')}
                onChange={e => { setPlayer1Input(e.target.value); setPlayer1Region(null); suggest.update('p1', e.target.value, e.currentTarget); }}
                onKeyDown={e => { if (suggest.onKeyDown(e)) return; if (e.key === 'Enter') { suggest.close(); handleCompare(); } }}
                className={`w-full bg-surface-page border border-border-subtle rounded pl-3 ${player1Region ? 'pr-12' : 'pr-3'} py-2 text-white text-sm placeholder-fg-muted outline-none focus:border-accent`} />
              <RegionTag region={player1Region} />
            </div>
          </div>
          <div>
            <label className="block text-fg-secondary text-xs mb-1">{t('compare.player2')}</label>
            <div className="relative">
              <input type="text" placeholder="Name#Tag" value={player2Input}
                {...suggest.inputProps('p2')}
                onChange={e => { setPlayer2Input(e.target.value); setPlayer2Region(null); suggest.update('p2', e.target.value, e.currentTarget); }}
                onKeyDown={e => { if (suggest.onKeyDown(e)) return; if (e.key === 'Enter') { suggest.close(); handleCompare(); } }}
                className={`w-full bg-surface-page border border-border-subtle rounded pl-3 ${player2Region ? 'pr-12' : 'pr-3'} py-2 text-white text-sm placeholder-fg-muted outline-none focus:border-accent`} />
              <RegionTag region={player2Region} />
            </div>
          </div>
          <PlayerSuggestList s={suggest} game="lol" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select value={region} onChange={e => setRegion(e.target.value)}
            className="bg-surface-page border border-border-subtle rounded px-3 py-2 text-white text-sm outline-none">
            {REGIONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <button onClick={handleCompare} disabled={loading}
            className="flex-1 sm:flex-none bg-accent hover:bg-[#b08a34] text-black font-semibold text-sm px-6 py-2 rounded transition-colors disabled:opacity-50">
            {loading ? t('common.loading') : t('compare.title')}
          </button>
        </div>
        {error && <p className="text-red-400 text-sm mt-3">{error}</p>}
      </div>

      {player1 && player2 && s1 && s2 && (() => {
        const score = countCategoryWins(s1, s2);
        return (
        <div className="bg-surface-base border border-border-subtle rounded-lg p-4 sm:p-6">
          {/* Profile headers */}
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2 sm:gap-3">
              <DdragonImg path={`img/profileicon/${player1.summoner.summoner.profileIconId}.png`}
                alt="" className="w-10 h-10 sm:w-12 sm:h-12 rounded-full border-2 border-accent" />
              <div>
                <div className="text-white text-sm font-semibold truncate max-w-[100px] sm:max-w-none">{player1.summoner.summoner.name}</div>
                <div className="text-fg-secondary text-xs">Lvl {player1.summoner.summoner.summonerLevel}</div>
              </div>
            </div>
            <div className="text-fg-muted text-xs font-semibold">VS</div>
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="text-right">
                <div className="text-white text-sm font-semibold truncate max-w-[100px] sm:max-w-none">{player2.summoner.summoner.name}</div>
                <div className="text-fg-secondary text-xs">Lvl {player2.summoner.summoner.summonerLevel}</div>
              </div>
              <DdragonImg path={`img/profileicon/${player2.summoner.summoner.profileIconId}.png`}
                alt="" className="w-10 h-10 sm:w-12 sm:h-12 rounded-full border-2 border-accent" />
            </div>
          </div>

          {/* Head-to-head score banner */}
          <HeadToHeadBanner
            p1={score.p1}
            p2={score.p2}
            name1={player1.summoner.summoner.name}
            name2={player2.summoner.summoner.name}
          />

          {/* Tier-Embleme */}
          <TierBadgeRow s1={s1} s2={s2} />

          {/* Spielwerte: nur wenn beide genug Kluft-Spiele haben */}
          {s1.hasGames && s2.hasGames ? (<>
          <div className="text-center text-fg-muted text-[11px] mb-4 tabular-nums">{t('compare.basedOn')} {s1.sampleSize} / {s2.sampleSize} {t('stats.games')}</div>
          {/* Recent form — letzte 10 Spiele als W/L-Quadrate + Streak */}
          <div className="bg-surface-sunken border border-border-subtle rounded-lg p-3 mb-6">
            <div className="text-center text-[10px] uppercase tracking-widest text-fg-muted mb-2">{t('compare.recentForm')}</div>
            <div className="grid grid-cols-2 gap-3">
              <RecentFormRow form={s1.recentForm} streaks={s1.streaks} side="left" />
              <RecentFormRow form={s2.recentForm} streaks={s2.streaks} side="right" />
            </div>
          </div>

          {/* Radar Chart */}
          {(() => {
            const normalize = (v: number, max: number) => Math.min(Math.round((v / max) * 100), 100);
            const maxRank = Math.max(s1.rankNum, s2.rankNum, 1);
            const maxKda = Math.max(s1.kda, s2.kda, 1);
            const maxCs = Math.max(s1.csPerMin, s2.csPerMin, 1);
            const maxDmg = Math.max(s1.dmgPerMin, s2.dmgPerMin, 1);
            const maxVis = Math.max(s1.visionScore, s2.visionScore, 1);

            return (
              <CompareRadar
                data={[
                  { stat: t('mv.winrate'), p1: s1.winrate, p2: s2.winrate },
                  { stat: 'KDA', p1: normalize(s1.kda, maxKda), p2: normalize(s2.kda, maxKda) },
                  { stat: 'CS/Min', p1: normalize(s1.csPerMin, maxCs), p2: normalize(s2.csPerMin, maxCs) },
                  { stat: 'DMG/Min', p1: normalize(s1.dmgPerMin, maxDmg), p2: normalize(s2.dmgPerMin, maxDmg) },
                  { stat: t('compare.vision'), p1: normalize(s1.visionScore, maxVis), p2: normalize(s2.visionScore, maxVis) },
                  { stat: t('player.rank'), p1: normalize(s1.rankNum, maxRank), p2: normalize(s2.rankNum, maxRank) },
                ]}
                name1={player1.summoner.summoner.name}
                name2={player2.summoner.summoner.name}
              />
            );
          })()}

          <ComparisonBar label={t('player.rank')} value1={s1.rankNum} value2={s2.rankNum} format1={s1.rankStr || t('player.unranked')} format2={s2.rankStr || t('player.unranked')} />
          <ComparisonBar label={t('mv.winrate')} value1={s1.winrate} value2={s2.winrate} format1={`${s1.winrate}%`} format2={`${s2.winrate}%`} />
          <ComparisonBar label="KDA" value1={s1.kda} value2={s2.kda} format1={s1.kda.toFixed(2)} format2={s2.kda.toFixed(2)} />
          <ComparisonBar label="CS/Min" value1={s1.csPerMin} value2={s2.csPerMin} format1={s1.csPerMin.toFixed(1)} format2={s2.csPerMin.toFixed(1)} />
          <ComparisonBar label="DMG/Min" value1={s1.dmgPerMin} value2={s2.dmgPerMin} format1={s1.dmgPerMin.toLocaleString(numLocale)} format2={s2.dmgPerMin.toLocaleString(numLocale)} />
          <ComparisonBar label={t('compare.vision')} value1={s1.visionScore} value2={s2.visionScore} format1={s1.visionScore.toFixed(1)} format2={s2.visionScore.toFixed(1)} />
          </>) : (
            <>
              <div className="text-center text-fg-muted text-[11px] mb-4 tabular-nums">{t('compare.basedOn')} {s1.sampleSize} / {s2.sampleSize} {t('stats.games')} · {t('compare.tooFewGames')}</div>
              <ComparisonBar label={t('player.rank')} value1={s1.rankNum} value2={s2.rankNum} format1={s1.rankStr || t('player.unranked')} format2={s2.rankStr || t('player.unranked')} />
            </>
          )}
          <ComparisonBar label={t('mv.marketValue')} value1={s1.marketValue} value2={s2.marketValue}
            format1={s1.marketValue ? formatMarketValue(s1.marketValue) : 'N/A'}
            format2={s2.marketValue ? formatMarketValue(s2.marketValue) : 'N/A'} />

          {s1.hasGames && s2.hasGames && (<>
          {/* Schadens-Verteilung */}
          <div className="mt-6 pt-4 border-t border-border-subtle">
            <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.damageSplit')}</div>
            <div className="grid grid-cols-2 gap-4">
              <DamageBreakdownBar breakdown={s1.damage} />
              <DamageBreakdownBar breakdown={s2.damage} />
            </div>
          </div>

          {/* Vision (Ø pro Spiel) */}
          <div className="mt-6 pt-4 border-t border-border-subtle">
            <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.visionPerGame')}</div>
            <div className="grid grid-cols-2 gap-4">
              {[s1, s2].map((s, si) => (
                <div key={si} className="grid grid-cols-3 gap-1.5">
                  <MiniStatCard label={t('match.wards')} value={s.vision.wardsPlaced} />
                  <MiniStatCard label={t('compare.wardsKilled')} value={s.vision.wardsKilled} />
                  <MiniStatCard label={t('compare.controlWards')} value={s.vision.controlWards} />
                </div>
              ))}
            </div>
          </div>

          {/* Objectives & First Blood */}
          <div className="mt-6 pt-4 border-t border-border-subtle">
            <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.objectivesPerGame')}</div>
            <div className="grid grid-cols-2 gap-4">
              {[s1, s2].map((s, si) => (
                <div key={si} className="grid grid-cols-4 gap-1.5">
                  <MiniStatCard label={t('compare.drakes')} value={s.objectives.drakes} />
                  <MiniStatCard label={t('compare.baron')} value={s.objectives.barons} />
                  <MiniStatCard label={t('match.turrets')} value={s.objectives.turrets} />
                  <MiniStatCard label={t('match.firstBlood')} value={`${s.objectives.firstBloods}%`} accent />
                </div>
              ))}
            </div>
          </div>

          {/* Rollen-Verteilung + Champion Pool */}
          <div className="mt-6 pt-4 border-t border-border-subtle grid grid-cols-2 gap-6">
            <div>
              <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.roleSplit')}</div>
              <div className="grid grid-cols-2 gap-4 place-items-center">
                <RoleDonut roles={s1.roles} />
                <RoleDonut roles={s2.roles} />
              </div>
            </div>
            <div>
              <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.championPool')}</div>
              <div className="grid grid-cols-2 gap-4 place-items-center">
                <ChampionPoolBlock pool={s1.topChampions} count={s1.championPoolSize} />
                <ChampionPoolBlock pool={s2.topChampions} count={s2.championPoolSize} />
              </div>
            </div>
          </div>

          {/* Top Champions detail */}
          <div className="mt-6 pt-4 border-t border-border-subtle">
            <div className="text-center text-fg-secondary text-xs mb-3">{t('compare.topChampions')}</div>
            <div className="grid grid-cols-2 gap-4 sm:gap-8">
              {[s1, s2].map((s, si) => (
                <div key={si}>
                  {s.champions.map(c => (
                    <div key={c.champion} className="flex items-center justify-between py-1">
                      <span className="text-white text-sm">{c.champion}</span>
                      <span className="text-fg-secondary text-xs">{c.winrate}% ({c.games})</span>
                    </div>
                  ))}
                  {s.champions.length === 0 && <span className="text-fg-muted text-xs">-</span>}
                </div>
              ))}
            </div>
          </div>
          </>)}
        </div>
        );
      })()}
    </>
  );
}

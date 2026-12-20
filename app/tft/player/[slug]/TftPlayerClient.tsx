'use client';
import { Fragment, Suspense, use, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  ResponsiveContainer, RadarChart, PolarGrid, PolarAngleAxis, Radar,
  BarChart, Bar, XAxis, YAxis, Tooltip,
} from 'recharts';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import MatchCard from '../../../components/tft/MatchCard';
import MarketValueHero, { type MarketValueHandle } from '../../../components/tft/MarketValueHero';
import PlayerTournamentHistory from '../../../components/tft/PlayerTournamentHistory';
import BookmarkButton from '../../../components/BookmarkButton';
import ProfileBanner, { bannerRow } from '../../../components/profile/ProfileBanner';
import ProfileEditButton from '../../../components/profile/ProfileEditButton';
import ProfileRefreshButton from '../../../components/profile/ProfileRefreshButton';
import { mergeRefreshed, type TftProfileData as SummonerData } from '../../../lib/tft-profile-refresh';
import { topPercent } from '../../../lib/tft-ladder-place.mjs';
import { bannerIdFor, type BannerId } from '../../../lib/profile-banners';
import { useI18n, LOCALE_MAP } from '../../../lib/i18n';
import { RANK_TIER_COLOR } from '../../../lib/rank-format';
import { formatStage } from '../../../lib/tft-stage';
import { loadProLookup, lookupPro, type ProPlayer } from '../../../lib/pro-players';

interface TftTournamentResult {
  tournament: string;
  date: string;
  place: string | null;
  prize_usd: number;
  tier: string | null;
  page: string | null;
}

interface TftProRecord {
  pro_name: string;
  real_name: string | null;
  team: string | null;
  role: string | null;
  country: string | null;
  source: string;
  twitch_handle: string | null;
  twitter_handle: string | null;
  image_url?: string | null;
  total_earnings_usd?: number | null;
  tournament_results?: TftTournamentResult[] | null;
}
import { loadTftSetMeta } from '../../../lib/tft-dd-assets';
import { loadTftAssets, tftIconUrl, tftChampionTileUrl, tftLabel, type TftAssetsBundle } from '../../../lib/tft-cdragon';
import { tipAttrs, tipEnabled } from '../../../lib/tft-tip';
import UnitUnlockLock, { UnitLockFrame } from '../../../components/tft/UnitUnlockLock';
import { formatTier } from '../../../lib/rank-format';
import { setEndRank, setMaxLp } from '../../../lib/tft-rank-kind';
import { CURRENT_SET } from '../../../lib/current-set';
import { decodeSlug, parseTftPlayerSlug } from '../../../lib/og/slugs';
import { getDdragonVersion } from '../../../lib/ddragon-version';
import type { TftMatchSummary } from '../../../lib/tft-match-processor';
import type { PlayerHead } from '../../../lib/player-lookup';
import { compPath } from '../../../lib/tft-comp-path';
import { TFT_DEFAULT_BUCKET } from '../../../lib/tft-tier-bucket';
import AppLink from '../../../components/AppLink';

interface SeasonRank {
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
}

interface PlayerStats {
  hasStats: boolean;
  set?: number | null;
  currentSet?: number | null;
  availableSets?: number[];
  seasonRanks?: SeasonRank[];
  totalMatches: number;
  sampledMatches?: number;
  inSetMatches?: number;
  rankedSoloInSet?: number;
  totalHistoryIds?: number;
  avgPlacement?: number;
  top4Rate?: number;
  top1Rate?: number;
  placementDistribution?: number[];
  averages?: {
    level: number;
    goldLeft: number;
    eliminations: number | null;
    damage: number | null;
    lastRound: number;
  };
  scores?: {
    tempo: number;
    eco: number;
    damage: number | null;
    survival: number;
    consistency: number;
  };
  topUnits?: { characterId: string; games: number; avgPlacement: number; top4Rate: number }[];
  topTraits?: { key: string; games: number; avgPlacement: number; top4Rate: number }[];
  statsSource?: string;
  // Precomputed season-depth metrics from tft_player_season_stats (Hetzner).
  // Present in both the cached-match path (enrichment) and the no-cache
  // fallback. null when the player has no season row yet.
  seasonAggregate?: {
    sampleSize: number;
    bottom4Rate: number;
    placementStddev: number;
    bestTop4Streak: number;
    uniqueComps: number;
    dominantShare: number;
    metaPickShare: number | null;
    itemSlamScore: number | null;
  } | null;
}

const TIER_COLORS = RANK_TIER_COLOR;

const PAGE_SIZE = 30;

// Kopf aus dem Namensverzeichnis, solange das Profil laedt (SEO-Plan Schritt 7):
// der Name steht als h1 schon im ersten HTML. Markup wie der fertige Kopf unten
// (Kasten, Icon-Platz, Name, #Tag, Knopf-Platz) — bei Aenderungen beide anpassen. Ohne
// Treffer nichts: dann bleibt es bei der Ladeanzeige wie bisher.
function LoadingHead({ head }: { head: Promise<PlayerHead> }) {
  const h = use(head);
  if (!h?.known) return null;
  return (
    <div className="bg-surface-base border border-border-subtle rounded-lg p-3 sm:p-5 mb-3 sm:mb-5">
      <div className="flex items-center gap-3 sm:gap-4 flex-wrap">
        <div className="w-16 h-16 rounded-lg bg-surface-overlay animate-pulse" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-white text-xl font-medium min-w-0 break-words">{h.gameName}</h1>
          </div>
          <div className="text-fg-secondary text-sm">#{h.tagLine}</div>
          <div className="mt-1.5 h-6 w-28 rounded-full bg-surface-overlay animate-pulse" />
        </div>
      </div>
    </div>
  );
}

// `head`: Abfrage der Server-Huelle (page.tsx), nicht abgewartet.
export default function TftPlayerPage({ head = null }: { head?: Promise<PlayerHead> | null }) {
  // Erstes Versprechen festhalten: router.replace(?region=) liefert ein neues,
  // dessen Ergebnis nicht von der Region abhaengt — sonst wartete der Wechsel darauf.
  const [headOnce] = useState(head);
  const { t, lang } = useI18n();
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // Region aus der Adresse ist optional. Fehlt sie, findet /api/tft/summoner
  // den Server selbst; alles Weitere nutzt dann die gefundene Region.
  const urlRegion = (searchParams.get('region') || '').toLowerCase() || null;
  const urlPuuid = searchParams.get('puuid') || '';
  const slug = decodeSlug(params?.slug);
  const { gameName, tagLine } = parseTftPlayerSlug(slug);
  const fullName = `${gameName}${tagLine ? '#' + tagLine : ''}`;

  const [data, setData] = useState<SummonerData | null>(null);
  const [matchCache, setMatchCache] = useState<Record<string, TftMatchSummary>>({});
  const [loading, setLoading] = useState(true);
  const [pageLoading, setPageLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ddVersion, setDdVersion] = useState('');
  const [currentSet, setCurrentSet] = useState<number | null>(null);
  const [page, setPage] = useState(0);

  const [playerStats, setPlayerStats] = useState<PlayerStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  // Lobby Master+ avg-placement per champion — lets the UI show how the
  // player's results on Champion X compare to the rest of the lobby pool.
  // Computed once per region from /api/tft/units and reused for every chip.
  const [lobbyAvgByUnit, setLobbyAvgByUnit] = useState<Record<string, number>>({});
  // null = follow current set; set to a specific number when the user picks
  // a different set in the SeasonStats pill bar.
  const [statsSetOverride, setStatsSetOverride] = useState<number | null>(null);
  const [assets, setAssets] = useState<TftAssetsBundle | null>(null);
  const [proInfo, setProInfo] = useState<ProPlayer | null>(null);
  const [tftProInfo, setTftProInfo] = useState<TftProRecord | null>(null);
  const region = data?.region || urlRegion || '';
  // Verhindert den zweiten Abruf, wenn die gefundene Region per
  // router.replace in die Adresse geschrieben wird.
  const fetchedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    getDdragonVersion().then(v => { if (v) setDdVersion(v); });
    loadTftSetMeta().then(meta => { if (meta) setCurrentSet(meta.setNumber); });
    loadTftAssets().then(setAssets);
    // Pro-Lookup against the LoL-Liquipedia JSON. Quick name-based match;
    // gets overridden by the TFT-native lookup below if that one finds a
    // hit (TFT-native carries source provenance + tournament data).
    loadProLookup().then(lookup => {
      const pro = lookupPro(lookup, fullName);
      if (pro) setProInfo(pro);
    });
  }, [fullName]);

  // TFT-native pro lookup: keyed by puuid which we only know after the
  // summoner fetch resolves. Runs in parallel with stats once that's done.
  useEffect(() => {
    if (!data?.summoner.puuid) return;
    let cancelled = false;
    fetch(`/api/tft/pros?puuid=${data.summoner.puuid}`)
      .then(r => r.ok ? r.json() : { pro: null })
      .then(d => { if (!cancelled) setTftProInfo(d.pro || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [data?.summoner.puuid]);

  useEffect(() => {
    if (!gameName) return;
    const key = `${fullName}|${urlRegion ?? ''}`;
    if (fetchedKeyRef.current === key) return;
    fetchedKeyRef.current = key;
    setLoading(true);
    setError(null);
    setPage(0);
    setMatchCache({});
    const regionQuery = urlRegion ? `&region=${encodeURIComponent(urlRegion)}` : '';
    const puuidQuery = urlPuuid ? `&puuid=${encodeURIComponent(urlPuuid)}` : '';
    fetch(`/api/tft/summoner?name=${encodeURIComponent(fullName)}${regionQuery}${puuidQuery}&banner=1&place=1`)
      .then(async r => {
        if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
        return r.json();
      })
      .then((d: SummonerData) => {
        // Inzwischen ein anderer Spieler: spaete Antwort verwerfen.
        if (fetchedKeyRef.current !== key) return;
        setData(d);
        setLoading(false);
        if (d.region && d.region !== urlRegion) {
          fetchedKeyRef.current = `${fullName}|${d.region}`;
          const sp = new URLSearchParams(searchParams.toString());
          sp.set('region', d.region);
          router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
        }
      })
      .catch(e => { if (fetchedKeyRef.current === key) { setError(e.message); setLoading(false); } });
    // searchParams/pathname/router bewusst nicht als Abhaengigkeit: nur Name
    // und Region aus der Adresse loesen einen neuen Abruf aus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullName, gameName, urlRegion, urlPuuid]);

  // Neuer Spieler, andere Region oder anderes Set: Ladeanzeige der Statistik
  // schon beim Rendern setzen (React-Muster „State bei Prop-Wechsel anpassen").
  const statsKey = data?.summoner.puuid ? `${data.summoner.puuid}|${region}|${statsSetOverride}` : null;
  const [statsShown, setStatsShown] = useState(statsKey);
  if (statsShown !== statsKey) {
    setStatsShown(statsKey);
    if (statsKey) setStatsLoading(true);
  }

  // Saison-Statistik. fresh = Aktualisieren-Knopf: neue Spiele gleich nachladen,
  // das Gezeigte bleibt bis dahin (und bei einem Fehler) stehen.
  const statsAbort = useRef<AbortController | null>(null);
  const loadStats = (puuid: string, fresh = false) => {
    statsAbort.current?.abort();
    const ctrl = new AbortController();
    statsAbort.current = ctrl;
    const setQuery = statsSetOverride != null ? `&set=${statsSetOverride}` : '';
    fetch(`/api/tft/player-stats?puuid=${puuid}&region=${region}${setQuery}${fresh ? '&fresh=1' : ''}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : null)
      .then((s: PlayerStats | null) => {
        if (ctrl.signal.aborted) return;
        if (s || !fresh) setPlayerStats(s);
        setStatsLoading(false);
      })
      .catch(() => { if (!ctrl.signal.aborted) setStatsLoading(false); });
  };
  useEffect(() => {
    if (!data?.summoner.puuid) return;
    loadStats(data.summoner.puuid);
    return () => statsAbort.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.summoner.puuid, region, statsSetOverride]);

  // Aktualisieren-Knopf: Rang, Platz und Spielliste frisch von Riot; Statistik und
  // Marktwert ziehen danach still nach, der Knopf wartet nicht darauf.
  const marketValueRef = useRef<MarketValueHandle>(null);
  const refreshPlayer = async (): Promise<boolean> => {
    if (!data) return false;
    const { puuid, name } = data.summoner;
    const key = fetchedKeyRef.current;
    const res = await fetch(`/api/tft/summoner?name=${encodeURIComponent(name)}&region=${data.region}&puuid=${encodeURIComponent(puuid)}&banner=1&place=1`);
    if (!res.ok) return false;
    const next: SummonerData = await res.json();
    // Inzwischen ein anderer Spieler: spaete Antwort verwerfen.
    if (fetchedKeyRef.current !== key || next.summoner.puuid !== puuid) return false;
    setData(now => (now?.summoner.puuid === puuid ? mergeRefreshed(now, next) : now));
    loadStats(puuid, true);
    marketValueRef.current?.refresh(hasMarketValueRank(next.ranked));
    return !next.missing?.length;
  };

  // Lobby-baseline fetch — Master+ avg-placement per champion in the
  // player's region. Hits the edge-cached /api/tft/units so it's a single
  // round-trip per region+bucket.
  useEffect(() => {
    if (!region) return;
    fetch(`/api/tft/units?region=${region}&bucket=master_plus&days=7&patch=current`)
      .then(r => r.ok ? r.json() : null)
      .then(j => {
        const map: Record<string, number> = {};
        for (const u of (j?.units || [])) {
          if (u.characterId && typeof u.avgPlacement === 'number') {
            map[u.characterId] = u.avgPlacement;
          }
        }
        setLobbyAvgByUnit(map);
      })
      .catch(() => {});
  }, [region]);

  const currentPageIds = useMemo(() => {
    if (!data) return [];
    return data.matchIds.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  }, [data, page]);

  // Neue Seite oder Region: Ladeanzeige schon beim Rendern, falls Spiele fehlen.
  const pageKey = `${currentPageIds.join(',')}|${region}`;
  const [pageShown, setPageShown] = useState(pageKey);
  if (pageShown !== pageKey) {
    setPageShown(pageKey);
    if (currentPageIds.some(id => !matchCache[id])) setPageLoading(true);
  }

  useEffect(() => {
    if (currentPageIds.length === 0) return;
    const missing = currentPageIds.filter(id => !matchCache[id]);
    if (missing.length === 0) return;
    fetch(`/api/tft/matches?ids=${missing.join(',')}&region=${region}`)
      .then(r => r.ok ? r.json() : { matches: [] })
      .then(m => {
        setMatchCache(prev => {
          const next = { ...prev };
          for (const s of m.matches || []) next[s.matchId] = s;
          return next;
        });
        setPageLoading(false);
      })
      .catch(() => setPageLoading(false));
  }, [currentPageIds.join(','), region]);

  // Match-history set list = union of sets we see in the loaded match-card
  // batch + sets the player-stats endpoint reports cached. The stats-endpoint
  // list is broader since it walks every cached match, not just the current
  // pagination window.
  const availableSets = useMemo(() => {
    const set = new Set<number>();
    for (const m of Object.values(matchCache)) if (typeof m.setNumber === 'number') set.add(m.setNumber);
    for (const s of playerStats?.availableSets || []) set.add(s);
    return [...set].sort((a, b) => b - a);
  }, [matchCache, playerStats?.availableSets]);

  // Set-Filter der Match-Liste: aktuelles Set, sonst das meistgespielte —
  // beim Rendern abgeleitet statt per Effekt nachgezogen.
  const selectedSet = useMemo(() => {
    if (availableSets.length === 0) return null;
    if (currentSet != null && availableSets.includes(currentSet)) return currentSet;
    const counts: Record<number, number> = {};
    for (const m of Object.values(matchCache)) if (m.setNumber != null) counts[m.setNumber] = (counts[m.setNumber] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return top ? Number(top[0]) : null;
  }, [availableSets, currentSet, matchCache]);

  const pageMatches = useMemo(() => {
    const out: TftMatchSummary[] = [];
    for (const id of currentPageIds) {
      const m = matchCache[id];
      if (!m) continue;
      if (selectedSet != null && m.setNumber !== selectedSet) continue;
      out.push(m);
    }
    return out;
  }, [currentPageIds, matchCache, selectedSet]);

  const totalPages = Math.ceil((data?.matchIds.length || 0) / PAGE_SIZE);

  // Angezeigt wird der Name, den Riot fuer das geladene Konto liefert — bei
  // umbenannten Konten weicht er vom Namen in der Adresse ab.
  const shownName = data?.summoner.name || fullName;
  const hashAt = shownName.indexOf('#');
  const shownGameName = hashAt >= 0 ? shownName.slice(0, hashAt) : shownName;
  const shownTagLine = hashAt >= 0 ? shownName.slice(hashAt + 1) : tagLine;
  const banner = bannerIdFor('tft', data?.banner);
  const iconUrl = ddVersion && data?.summoner.profileIconId != null
    ? `https://ddragon.leagueoflegends.com/cdn/${ddVersion}/img/profileicon/${data.summoner.profileIconId}.png` : null;
  const editButton = {
    game: 'tft' as const,
    profile: { puuid: data?.summoner.puuid ?? '', name: shownName, region },
    iconUrl,
    onSaved: (b: BannerId | null) => setData(d => (d && d.summoner.puuid === data?.summoner.puuid ? { ...d, banner: b } : d)),
  };

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="search" />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        {loading && !data && headOnce && (
          <Suspense fallback={null}><LoadingHead head={headOnce} /></Suspense>
        )}
        {loading && <div className="text-fg-secondary text-center py-12">{t('tft.player.loading')}</div>}

        {error && (
          <div className="bg-surface-base border border-red-500/40 rounded p-6 text-center">
            <div className="text-red-400 font-medium mb-1">{t('tft.player.error')}</div>
            <div className="text-fg-secondary text-sm">{error}</div>
          </div>
        )}

        {data && (
          <>
            <div className="bg-surface-base border border-border-subtle rounded-lg p-3 sm:p-5 mb-3 sm:mb-5">
              <div className={`relative flex items-center gap-3 sm:gap-4 flex-wrap ${bannerRow(banner)}`}>
                <ProfileBanner id={banner} game="tft" />
                {/* Bild und „Bearbeiten“ (nur im eigenen Profil) in einer Spalte */}
                {iconUrl && (
                  <div className="w-16 shrink-0 space-y-1.5">
                    <img
                      src={iconUrl}
                      alt=""
                      className="w-16 h-16 rounded-lg border-2 border-accent"
                    />
                    <ProfileEditButton {...editButton} />
                  </div>
                )}
                <div className="flex-1 min-w-0" data-banner-text="left">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-white text-xl font-medium min-w-0 break-words">{shownGameName}</h1>
                    {/* TFT-native pro record wins if both sources match —
                        it's puuid-verified, not just name-matched. */}
                    {tftProInfo ? <TftProBadge pro={tftProInfo} /> : proInfo && <ProBadge pro={proInfo} />}
                    {shownGameName && shownTagLine && (
                      <BookmarkButton
                        type="player"
                        bookmarkKey={`${shownGameName}-${shownTagLine}`}
                        label={`${shownGameName}#${shownTagLine}`}
                        region={region}
                        size="md"
                        stopPropagation={false}
                      />
                    )}
                  </div>
                  <div className="text-fg-secondary text-sm">#{shownTagLine} · Level {data.summoner.summonerLevel ?? '—'}</div>
                  {tftProInfo && (
                    <div className="text-[#a892ff] text-xs mt-0.5">
                      {tftProInfo.pro_name}
                      {tftProInfo.team && ` · ${tftProInfo.team}`}
                      {tftProInfo.role && ` · ${tftProInfo.role}`}
                      {tftProInfo.country && ` · ${tftProInfo.country}`}
                    </div>
                  )}
                  {!tftProInfo && proInfo && (
                    <div className="text-[#a892ff] text-xs mt-0.5">
                      {proInfo.proName} · {proInfo.team} · {proInfo.role}
                    </div>
                  )}
                  <div className="mt-1.5">
                    <ProfileRefreshButton key={`${data.summoner.puuid}|${data.region}`} onRefresh={refreshPlayer} disabled={statsLoading} />
                  </div>
                </div>
                <RankBlock ranked={data.ranked} ladder={data.ladder} rankedSet={data.rankedSet === undefined ? CURRENT_SET : data.rankedSet} seasonRanks={playerStats?.seasonRanks} />
              </div>
            </div>

            {tftProInfo && data.summoner.puuid && (
              <ProSpecialty puuid={data.summoner.puuid} setNumber={currentSet} assets={assets} t={t} />
            )}

            <MarketValueHero ref={marketValueRef} fullName={shownName} region={region} lang={lang} />

            {data.summoner.puuid && <PlayerTournamentHistory puuid={data.summoner.puuid} />}

            <SeasonStats
              stats={playerStats}
              loading={statsLoading}
              currentSet={currentSet}
              selectedSet={statsSetOverride}
              onPickSet={setStatsSetOverride}
              assets={assets}
              lobbyAvgByUnit={lobbyAvgByUnit}
            />

            <div className="mb-3">
              <div className="text-fg-secondary text-xs uppercase tracking-widest">{t('tft.player.matchHistory')}</div>
            </div>

            <div className="space-y-2 sm:space-y-3">
              {pageLoading && pageMatches.length === 0 && (
                <div className="text-fg-muted text-center py-8">{t('tft.player.loadingMatchHistory')}</div>
              )}
              {!pageLoading && data.matchIds.length === 0 && (
                <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
                  {t('tft.player.noStandardMatches')}
                </div>
              )}
              {!pageLoading && data.matchIds.length > 0 && pageMatches.length === 0 && (
                <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
                  {t('tft.noMatchesForSet')}
                </div>
              )}
              {pageMatches.map(m => (
                <MatchCard key={m.matchId} match={m} selfPuuid={data.summoner.puuid} ddVersion={ddVersion} region={region} />
              ))}
            </div>

            {totalPages > 1 && (
              <Pagination page={page} totalPages={totalPages} onChange={p => setPage(p)} loading={pageLoading} />
            )}
          </>
        )}
      </div>
      <Footer />
    </main>
  );
}

function Pagination({ page, totalPages, onChange, loading }: { page: number; totalPages: number; onChange: (p: number) => void; loading: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-2 mt-5 text-xs">
      <button
        onClick={() => onChange(Math.max(0, page - 1))}
        disabled={page === 0 || loading}
        className="px-3 py-1.5 rounded bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a40 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {t('tft.player.prev')}
      </button>
      <div className="flex items-center gap-1">
        {Array.from({ length: totalPages }, (_, i) => (
          <button
            key={i}
            onClick={() => onChange(i)}
            disabled={loading}
            className={`w-8 h-8 rounded text-xs font-medium ${
              i === page ? 'bg-accent-fill text-white' : 'bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white'
            }`}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <button
        onClick={() => onChange(Math.min(totalPages - 1, page + 1))}
        disabled={page >= totalPages - 1 || loading}
        className="px-3 py-1.5 rounded bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a40 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {t('tft.player.next')}
      </button>
    </div>
  );
}

function SeasonStats({
  stats, loading, currentSet, selectedSet, onPickSet, assets, lobbyAvgByUnit,
}: {
  stats: PlayerStats | null;
  loading: boolean;
  currentSet: number | null;
  selectedSet: number | null;
  onPickSet: (s: number | null) => void;
  assets: TftAssetsBundle | null;
  lobbyAvgByUnit?: Record<string, number>;
}) {
  const { t } = useI18n();
  const [showAllUnits, setShowAllUnits] = useState(false);
  const activeSet = stats?.set ?? selectedSet ?? currentSet;

  if (loading && !stats) {
    return (
      <div className="bg-surface-base border border-border-subtle rounded-lg p-3 sm:p-5 mb-3 sm:mb-5">
        <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
          {t('tft.player.seasonStats')}{activeSet != null ? ` · Set ${activeSet}` : ''}
        </div>
        <div className="text-fg-secondary text-sm">{t('tft.player.computingFromAllMatches')}</div>
      </div>
    );
  }

  return (
    <div className="bg-surface-base border border-border-subtle rounded-lg p-3 sm:p-5 mb-3 sm:mb-5">
      <div className="flex items-center justify-between mb-3 sm:mb-4 flex-wrap gap-3">
        <div className="text-fg-secondary text-xs uppercase tracking-widest">
          {t('tft.player.seasonStats')}{activeSet != null ? ` · Set ${activeSet}` : ''}
        </div>
      </div>

      {!stats?.hasStats ? (
        <div className="text-fg-secondary text-sm py-4 text-center">
          {t('tft.player.noSoloMatchesForSet').replace('{n}', String(activeSet))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3 mb-3 sm:mb-4">
            <Stat label={t('tft.avgPlacement')} value={stats.avgPlacement?.toFixed(2) ?? '—'} />
            <Stat label={t('tft.top4')} value={stats.top4Rate != null ? `${(stats.top4Rate * 100).toFixed(1)}%` : '—'} />
            <Stat label={t('tft.top1')} value={stats.top1Rate != null ? `${(stats.top1Rate * 100).toFixed(1)}%` : '—'} />
            <Stat label={t('tft.gamesShort')} value={String(stats.totalMatches)} />
          </div>

          {stats.seasonAggregate && <SeasonProfile agg={stats.seasonAggregate} />}

          {/* Top units: 3 column-blocks across the card's full width, each
              block holding 5 chips top-to-bottom (1-5 / 6-10 / 11-15). */}
          {stats.topUnits && stats.topUnits.length > 0 && (
            <div className="mb-5">
              <div className="text-fg-secondary text-[10px] uppercase tracking-widest mb-2">{t('tft.topUnitsPlayed')}</div>
              {/* lg:grid-rows-5 + lg:grid-flow-col fills column 1 first
                  (ranks 1-5), then column 2 (6-10), then column 3 (11-15).
                  Smaller breakpoints fall back to row-wise flow. */}
              {/* Phone shows ranks 1-5 first; 6-15 behind the toggle. Pure
                  CSS (hidden sm:flex) so desktop never depends on the state. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 lg:grid-rows-5 lg:grid-flow-col gap-2">
                {stats.topUnits.slice(0, 15).map((u, i) => (
                  <UnitChip
                    key={u.characterId}
                    className={i < 5 || showAllUnits ? 'flex' : 'hidden sm:flex'}
                    rank={i + 1}
                    characterId={u.characterId}
                    games={u.games}
                    avg={u.avgPlacement}
                    assets={assets}
                    lobbyAvg={lobbyAvgByUnit?.[u.characterId]}
                  />
                ))}
              </div>
              {Math.min(stats.topUnits.length, 15) > 5 && (
                <button
                  onClick={() => setShowAllUnits(o => !o)}
                  className="sm:hidden mt-2 w-full text-center text-xs text-[#a892ff] hover:text-white"
                >
                  {showAllUnits
                    ? t('tft.player.showLess')
                    : t('tft.player.showMore').replace('{n}', String(Math.min(stats.topUnits.length, 15) - 5))}
                </button>
              )}
            </div>
          )}

          {/* Augment-Stats absichtlich entfernt — Riot-Restriction für die
              Anzeige von Augment-Performance. */}

          {/* Play-style: radar + placement histogram + raw averages.
              Guard on a real score key — the season_aggregate fallback path
              returns scores:{} (no per-match detail), and rendering the radar
              from that would draw NaN axes / all-zero bars (fake data). */}
          {stats.scores && Object.keys(stats.scores).length > 0 && stats.placementDistribution && stats.averages && (
            <PlayStyle scores={stats.scores} dist={stats.placementDistribution} avgs={stats.averages} avgPlacement={stats.avgPlacement} top4Rate={stats.top4Rate} />
          )}
        </>
      )}
    </div>
  );
}

// Season-depth profile — the metrics the Hetzner crawler precomputes into
// tft_player_season_stats but that the page never surfaced. All real,
// already-populated values; renders only when seasonAggregate is present.
function SeasonProfile({ agg }: { agg: NonNullable<PlayerStats['seasonAggregate']> }) {
  const { t } = useI18n();
  const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(0)}%`);
  return (
    <div className="mb-5">
      <div className="text-fg-secondary text-[10px] uppercase tracking-widest mb-2">{t('tft.player.seasonProfile')}</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
        <MiniStat label={t('tft.player.consistency')}   value={`±${agg.placementStddev.toFixed(2)}`} title={t('tft.player.consistency.tip')} />
        <MiniStat label={t('tft.player.bestStreak')}     value={String(agg.bestTop4Streak)} title={t('tft.player.bestStreak.tip')} />
        <MiniStat label={t('tft.player.uniqueComps')}    value={String(agg.uniqueComps)} title={t('tft.player.uniqueComps.tip')} />
        <MiniStat label={t('tft.player.dominantShare')}  value={pct(agg.dominantShare)} title={t('tft.player.dominantShare.tip')} />
        <MiniStat label={t('tft.player.metaPickShare')}  value={pct(agg.metaPickShare)} title={t('tft.player.metaPickShare.tip')} />
        <MiniStat label={t('tft.player.itemSlam')}       value={pct(agg.itemSlamScore)} title={t('tft.player.itemSlam.tip')} />
        <MiniStat label={t('tft.player.bottom4Rate')}    value={pct(agg.bottom4Rate)} title={t('tft.player.bottom4Rate.tip')} />
      </div>
    </div>
  );
}

function rankColor(rank: number): string {
  if (rank === 1) return '#f0c040';   // gold
  if (rank === 2) return '#cfd6dc';   // silver
  if (rank === 3) return '#cd7f32';   // bronze
  return 'var(--fg-secondary)';                   // neutral
}

function RankBadge({ rank }: { rank: number }) {
  return (
    <div
      className="w-6 text-center flex-shrink-0 text-sm font-bold tabular-nums"
      style={{ color: rankColor(rank) }}
    >
      {rank}
    </div>
  );
}

function UnitChip({ rank, characterId, games, avg, assets, lobbyAvg, className = 'flex' }: { rank: number; characterId: string; games: number; avg: number; assets: TftAssetsBundle | null; lobbyAvg?: number; className?: string }) {
  const { t, withLang, lang } = useI18n();
  const info = assets?.champions[characterId];
  const url = tftChampionTileUrl(assets, info);
  const cost = info?.cost ?? 1;
  const costColor = costToColor(cost);
  const name = tftLabel(info, lang) || characterId.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
  // Diff vs. lobby Master+ average. Negative = player places *better* than
  // the average lobby (lower placement number is better in TFT).
  const diff = typeof lobbyAvg === 'number' ? avg - lobbyAvg : null;
  const diffColor = diff == null ? 'var(--fg-muted)' : diff <= -0.15 ? '#3ecf8e' : diff >= 0.15 ? 'var(--pos-loss-text)' : 'var(--fg-secondary)';
  return (
    <AppLink
      href={withLang(`/tft/units/${encodeURIComponent(characterId)}`)}
      title={tipEnabled() ? undefined : `#${rank} ${name} — ${games} ${t('tft.gamesShort')}, Ø ${avg.toFixed(2)}${lobbyAvg != null ? ` (Lobby Ø ${lobbyAvg.toFixed(2)})` : ''}`}
      className={`${className} items-center gap-2.5 bg-surface-sunken border border-border-subtle rounded-md px-2.5 py-2 hover:border-accent-a50 hover:bg-[#101729] transition`}
    >
      <RankBadge rank={rank} />
      <div className="w-10 h-10 rounded border-2 overflow-hidden flex-shrink-0 relative" style={{ borderColor: costColor }} {...tipAttrs('unit', characterId)}>
        {url ? <img src={url} alt={name} className="w-full h-full object-cover" /> : <div className="w-full h-full bg-surface-overlay" />}
        <UnitUnlockLock assets={assets} id={characterId} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-white text-sm font-medium truncate">{name}</div>
        <div className="text-[#9ab0c4] text-xs flex items-center gap-1.5 tabular-nums">
          <span>{games} {t('tft.gamesShort')} · Ø {avg.toFixed(2)}</span>
          {diff != null && (
            <span style={{ color: diffColor }}>
              {diff <= 0 ? '' : '+'}{diff.toFixed(2)}
            </span>
          )}
        </div>
      </div>
    </AppLink>
  );
}

function PlayStyle({
  scores, dist, avgs, avgPlacement, top4Rate,
}: {
  scores: NonNullable<PlayerStats['scores']>;
  dist: number[];
  avgs: NonNullable<PlayerStats['averages']>;
  avgPlacement?: number;
  top4Rate?: number;
}) {
  const { t } = useI18n();
  // Each row carries the score itself + the raw metric it derived from + the
  // formula explainer. The Recharts Tooltip's `content` slot reads them so a
  // hover surfaces "Tempo · 90/100 · Ø Lvl 8.7 · (Ø Level − 6) ÷ 3 …".
  const radarData = [
    {
      axis: t('tft.tempo'), value: round1(scores.tempo),
      current: `${t('tft.avgLevel')}: ${avgs.level.toFixed(2)}`,
      formula: t('tft.tempo.tooltip'),
    },
    {
      axis: t('tft.eco'), value: round1(scores.eco),
      current: `${t('tft.avgGoldLeft')}: ${avgs.goldLeft.toFixed(1)}g`,
      formula: t('tft.eco.tooltip'),
    },
    // Achse entfaellt, wenn Riot keinen Schaden liefert (Set 18).
    ...(scores.damage != null && avgs.damage != null ? [{
      axis: t('tft.damage'), value: round1(scores.damage),
      current: `${t('tft.avgDamage')}: ${Math.round(avgs.damage)}`,
      formula: t('tft.damage.tooltip'),
    }] : []),
    {
      axis: t('tft.survival'), value: round1(scores.survival),
      current: `${t('tft.avgPlacement')}: ${avgPlacement?.toFixed(2) ?? '—'}`,
      formula: t('tft.survival.tooltip'),
    },
    {
      axis: t('tft.consistency'), value: round1(scores.consistency),
      current: `${t('tft.top4')}: ${top4Rate != null ? (top4Rate * 100).toFixed(1) + '%' : '—'}`,
      formula: t('tft.consistency.tooltip'),
    },
  ];
  const histData = dist.map((c, i) => ({ place: `${i + 1}.`, count: c }));
  const total = dist.reduce((a, b) => a + b, 0) || 1;

  return (
    <>
      <div className="text-fg-secondary text-[10px] uppercase tracking-widest mb-2">{t('tft.gameStyle')}</div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-3">
        <div className="bg-surface-sunken border border-border-subtle rounded p-3" style={{ height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            {/* Side margin keeps the longest axis label ("Konsistenz") inside
                the box on phones; on desktop the height is the limit, so the
                radius stays the same. */}
            <RadarChart data={radarData} margin={{ top: 5, right: 50, bottom: 5, left: 50 }}>
              <PolarGrid stroke="var(--border-subtle)" />
              <PolarAngleAxis dataKey="axis" stroke="var(--fg-secondary)" tick={{ fontSize: 11 }} />
              <Radar name="Score" dataKey="value" stroke="var(--accent-tft)" fill="var(--accent-tft)" fillOpacity={0.35} />
              <Tooltip
                cursor={{ fill: 'transparent' }}
                wrapperStyle={{ outline: 'none' }}
                content={(props: any) => {
                  const d = props?.payload?.[0]?.payload;
                  if (!d) return null;
                  return (
                    <div className="bg-surface-base border border-border-subtle rounded p-2.5 max-w-[280px] shadow-lg">
                      <div className="flex items-baseline gap-2 mb-1">
                        <span className="text-white text-xs font-medium">{d.axis}</span>
                        <span className="text-accent text-sm font-semibold tabular-nums">{d.value}/100</span>
                      </div>
                      {d.current && <div className="text-fg-secondary text-[11px] tabular-nums">{d.current}</div>}
                      {d.formula && <div className="text-fg-muted text-[10px] leading-snug mt-1">{d.formula}</div>}
                    </div>
                  );
                }}
              />
            </RadarChart>
          </ResponsiveContainer>
        </div>
        <div className="bg-surface-sunken border border-border-subtle rounded p-3" style={{ height: 240 }}>
          <div className="text-fg-secondary text-[10px] mb-1">{t('tft.placementDistribution')}</div>
          <ResponsiveContainer width="100%" height="90%">
            <BarChart data={histData} margin={{ top: 5, right: 0, bottom: 0, left: -25 }}>
              <XAxis dataKey="place" stroke="var(--fg-secondary)" tick={{ fontSize: 10 }} />
              <YAxis stroke="var(--fg-secondary)" tick={{ fontSize: 10 }} />
              <Tooltip
                cursor={{ fill: 'rgba(123,97,255,0.1)' }}
                contentStyle={{ backgroundColor: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 11 }}
                formatter={(v: any) => [`${v} (${((Number(v) / total) * 100).toFixed(1)}%)`, t('tft.matches')]}
              />
              <Bar dataKey="count" fill="var(--accent-tft)" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <MiniStat label={t('tft.avgLevel')}        value={avgs.level.toFixed(2)} />
        <MiniStat label={t('tft.avgGoldLeft')}     value={avgs.goldLeft.toFixed(1)} />
        <MiniStat label={t('tft.avgEliminations')} value={avgs.eliminations != null ? avgs.eliminations.toFixed(2) : '—'} />
        <MiniStat label={t('tft.avgDamage')}       value={avgs.damage != null ? Math.round(avgs.damage).toString() : '—'} />
        <MiniStat label={t('tft.avgLastRound')}    value={formatStage(avgs.lastRound)} />
      </div>
    </>
  );
}

function MiniStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="bg-surface-sunken border border-border-subtle rounded px-2 py-1.5" title={title}>
      <div className={`text-fg-secondary text-[9px] uppercase tracking-widest${title ? ' cursor-help' : ''}`}>{label}</div>
      <div className="text-white text-sm font-medium mt-0.5">{value}</div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface-sunken border border-border-subtle rounded px-3 py-2">
      <div className="text-fg-secondary text-[10px] uppercase tracking-widest">{label}</div>
      <div className="text-white text-lg sm:text-xl font-semibold mt-0.5">{value}</div>
    </div>
  );
}

function ProBadge({ pro }: { pro: ProPlayer }) {
  // Fallback badge — name-matched against the LoL-Liquipedia list. Used
  // only when the puuid-verified TFT list has nothing for this account.
  const { t } = useI18n();
  return (
    <span
      title={`${t('tft.player.verifiedPro')} · ${pro.team} ${pro.role}`}
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-a15 text-accent text-[10px] uppercase tracking-widest font-medium border border-accent-a40"
    >
      {t('tft.player.verifiedProBadge')}
    </span>
  );
}

function TftProBadge({ pro }: { pro: TftProRecord }) {
  // TFT-native badge — the puuid is itself the verification (the crawler
  // resolves Liquipedia's lolchess field against Riot's account-v1).
  const { t } = useI18n();
  return (
    <span
      title={`${t('tft.player.verifiedTftPro')} · ${pro.team || 'Free Agent'} ${pro.role || ''}`.trim()}
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#3ecf8e]/15 text-[#3ecf8e] text-[10px] uppercase tracking-widest font-medium border border-[#3ecf8e]/40"
    >
      {t('tft.player.verifiedTftProBadge')}
    </span>
  );
}

/** Ab Diamant II gibt es einen Marktwert — darunter muss die Box nicht rechnen. */
function hasMarketValueRank(r: SummonerData['ranked']): boolean {
  if (!r?.tier) return false;
  return ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(r.tier) || (r.tier === 'DIAMOND' && (r.rank === 'I' || r.rank === 'II'));
}

function RankBlock({ ranked, ladder, rankedSet, seasonRanks }: { ranked: SummonerData['ranked']; ladder: SummonerData['ladder']; rankedSet: number | null; seasonRanks?: SeasonRank[] }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  // Je Set: Rang am Set-Ende + hoechste LP (Regel in tft-rank-kind.ts).
  // Laufendes Set der Region (rankedSet): der Live-Rang ist der aktuelle Stand.
  const live = { tier: ranked?.tier ?? null, rank: ranked?.rank ?? null, lp: ranked?.leaguePoints ?? null };
  const rows = [...(seasonRanks || [])];
  if (live.tier && rankedSet != null && !rows.some(s => s.set_number === rankedSet)) {
    rows.push({ set_number: rankedSet, set_label: `TFTSet${rankedSet}`, queue_id: 1100, peak_tier: null, peak_division: null, peak_lp: null, peak_rating_label: null, total_games: null, source: 'riot' });
  }
  // Je Set zwei Werte (User 2026-10-07): hoechste LP und Rang am Set-Ende.
  // Laufendes Set: Ende noch offen ("—"), hoechste LP inkl. Live-Rang.
  const pastSeasons = rows
    .map(s => {
      const current = s.set_number === rankedSet;
      return { s, max: setMaxLp(s, current ? live : undefined), end: current ? null : setEndRank(s) };
    })
    .filter(x => x.end != null || x.max != null)
    .sort((a, b) => b.s.set_number - a.s.set_number || (b.s.set_label || '').localeCompare(a.s.set_label || ''));
  const showMaxLp = pastSeasons.some(x => x.max != null);

  const inner = !ranked || !ranked.tier ? (
    <>
      <div className="text-fg-secondary text-xs uppercase tracking-widest">{t('tft.player.standardRanked')}</div>
      <div className="text-fg-secondary text-sm mt-1">{t('tft.player.unranked')}</div>
    </>
  ) : (
    <>
      <div className="text-fg-secondary text-xs uppercase tracking-widest">{t('tft.player.standardRanked')}</div>
      <div className="text-lg font-medium mt-1" style={{ color: TIER_COLORS[ranked.tier] || 'var(--fg-secondary)' }}>
        {formatTier(ranked.tier, ranked.rank)} <span className="text-white">{ranked.leaguePoints ?? 0} LP</span>
      </div>
      {ladder && (
        <div className="text-white text-xs tabular-nums mb-0.5">
          {t('tft.player.place').replace('{n}', ladder.place.toLocaleString(LOCALE_MAP[lang]))}
          {ladder.total != null && (
            <span className="text-fg-secondary"> · {t('tft.player.top').replace('{p}', topPercent(ladder.place, ladder.total).toLocaleString(LOCALE_MAP[lang]))}</span>
          )}
        </div>
      )}
      <div className="text-fg-secondary text-xs">
        {/* Riot zaehlt in TFT jede Top-4-Platzierung als "win" — daher Top 4 / Bottom 4. */}
        {ranked.wins ?? 0} {t('tft.top4')} · {ranked.losses ?? 0} {t('tft.bottom4')}
        {(ranked.wins ?? 0) + (ranked.losses ?? 0) > 0 && (
          <> · {Math.round(((ranked.wins ?? 0) / ((ranked.wins ?? 0) + (ranked.losses ?? 0))) * 100)}% {t('tft.top4')}</>
        )}
      </div>
    </>
  );

  return (
    <div className="basis-full sm:basis-auto text-left sm:text-right relative" data-banner-text="right">
      {inner}
      {pastSeasons.length > 0 && (
        <>
          <button
            onClick={() => setOpen(o => !o)}
            className="mt-2 text-[10px] text-accent hover:text-[#a892ff] uppercase tracking-widest"
          >
            {t('tft.player.allSeasons').replace('{n}', String(pastSeasons.length))} {open ? '▲' : '▼'}
          </button>
          {open && (
            <div className="absolute left-0 sm:left-auto sm:right-0 mt-1 z-20 bg-surface-base border border-border-subtle rounded-lg shadow-lg p-3 min-w-[280px] max-w-[calc(100vw-2rem)] text-left">
              <div className={`grid ${showMaxLp ? 'grid-cols-[auto_auto_auto_auto]' : 'grid-cols-[auto_auto_auto]'} gap-x-3 gap-y-1.5 items-end text-xs`}>
                <div className={RANK_HEAD}>{t('tft.player.setColumn')}</div>
                {showMaxLp && <div className={RANK_HEAD}>{t('tft.player.maxLpPerSet')}</div>}
                <div className={RANK_HEAD}>{t('tft.player.rankAtSetEnd')}</div>
                <div className={`${RANK_HEAD} text-right`}>{t('tft.gamesShort')}</div>
                {pastSeasons.map(({ s, max, end }) => (
                  <Fragment key={s.set_label || s.set_number}>
                    <div className="text-fg-secondary whitespace-nowrap">{formatSetLabel(s.set_label, s.set_number)}</div>
                    {showMaxLp && <RankCell tier={max?.tier ?? null} div={null} lp={max?.lp ?? null} />}
                    <RankCell tier={end?.tier ?? null} div={end?.div ?? null} lp={end?.lp ?? null} />
                    <div className="text-fg-muted text-[10px] text-right">{s.total_games ?? ''}</div>
                  </Fragment>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const RANK_HEAD = 'text-fg-secondary text-[10px] uppercase tracking-widest leading-tight pb-0.5';
// Kurzformen nur in dieser Tabelle: ausgeschrieben passt die Zeile am Handy
// nicht (User 2026-10-07, gemessen ~389 px bei 302 px Platz).
const SHORT_TIER: Record<string, string> = { GRANDMASTER: 'GM', CHALLENGER: 'CHALL' };

function RankCell({ tier, div, lp }: { tier: string | null; div: string | null; lp: number | null }) {
  if (!tier) return <div className="text-fg-muted">—</div>;
  // formatTier laesst bei Master/GM/Challenger die falsche "I"-Division weg.
  const text = [SHORT_TIER[tier] ?? formatTier(tier, div), lp != null ? `${lp} LP` : ''].filter(Boolean).join(' ');
  return <div style={{ color: TIER_COLORS[tier] || 'var(--fg-secondary)' }} className="font-medium whitespace-nowrap">{text}</div>;
}

// "TFTSet9_2" → "Set 9.2", "TFTSet16" → "Set 16"
function formatSetLabel(rawLabel: string | null, setNumber: number): string {
  if (!rawLabel) return `Set ${setNumber}`;
  const m = /^TFTSet(\d+)(?:_(\d+))?/i.exec(rawLabel);
  if (!m) return `Set ${setNumber}`;
  return m[2] ? `Set ${m[1]}.${m[2]}` : `Set ${m[1]}`;
}

function costToColor(cost: number) {
  return cost === 1 ? '#9aa6b2' : cost === 2 ? '#3a8' : cost === 3 ? '#3a8ddc' : cost === 4 ? '#c39bff' : '#e0c75a';
}
function round1(n: number) { return Math.round(n * 10) / 10; }

// Pro-Specialty + Pro-Build-Drift (Sprint 3.2 + 3.3). Fetches the new
// /api/tft/pros/specialty endpoint and renders the pro's top comps + their
// signature item builds per carry. Only mounted for verified TFT pros.
interface SpecialtyComp {
  clusterKey: string;
  carryUnit: string;
  games: number;
  share: number;
  avgPlacement: number | null;
  top4Rate: number | null;
}
interface SpecialtyBuild { items: string[]; count: number; avgPlacement: number | null }
interface SpecialtyUnit {
  unitId: string;
  games: number;
  tiers: Record<string, SpecialtyBuild[]>;
}
function ProSpecialty({ puuid, setNumber, assets, t }: {
  puuid: string;
  setNumber: number | null | undefined;
  assets: TftAssetsBundle | null;
  t: (k: any) => string;
}) {
  const { withLang, lang } = useI18n();
  const [data, setData] = useState<{ comps: SpecialtyComp[]; unitBuilds: SpecialtyUnit[]; classifiedGames: number } | null>(null);
  // Cluster keys that actually resolve to a comp page. The detail page only
  // shows data for euw1/master_plus clusters, so we mirror that exact query and
  // link conditionally: matching clusters → comp page, the rest stay on the
  // carry's unit page (no "no data" dead-ends). The specialty API classifies
  // with the new num_units≥2 logic while the aggregator still uses the old one,
  // so today only the overlap (e.g. Dark Star · Kai'Sa) matches; once the
  // aggregator is realigned (Task #18) more keys resolve here automatically.
  const [compKeys, setCompKeys] = useState<Set<string> | null>(null);
  useEffect(() => {
    const setParam = setNumber != null ? `&set=${setNumber}` : '';
    fetch(`/api/tft/pros/specialty?puuid=${encodeURIComponent(puuid)}${setParam}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d && (d.comps?.length || d.unitBuilds?.length)) setData(d); })
      .catch(() => {});
  }, [puuid, setNumber]);
  useEffect(() => {
    fetch(`/api/tft/comps?region=euw1&bucket=${TFT_DEFAULT_BUCKET}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (Array.isArray(d?.comps)) setCompKeys(new Set(d.comps.map((c: any) => c.clusterKey))); })
      .catch(() => {});
  }, []);
  if (!data) return null;
  return (
    <section className="mt-4 bg-gradient-to-br from-surface-base to-[#1a0e26] border border-[#a892ff]/30 rounded p-4">
      <h2 className="text-[#a892ff] text-xs uppercase tracking-widest mb-3">{t('tft.player.proSpecialty')}</h2>
      {data.comps.length > 0 && (
        <div className="mb-4">
          <div className="text-fg-muted text-[10px] uppercase tracking-widest mb-2">
            {t('tft.player.signatureComps')} · {data.classifiedGames} {t('tft.gamesShort')}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {data.comps.slice(0, 6).map(c => {
              const m = /^(.+)@(\d+)_(.+)$/.exec(c.clusterKey);
              const trait = m ? m[1] : '';
              const carry = m ? m[3] : c.carryUnit;
              const traitName = tftLabel(assets?.traits[trait], lang) || trait.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
              const carryAsset = assets?.champions[carry];
              // Comp page if this cluster resolves there, else the carry's unit page.
              const href = compKeys?.has(c.clusterKey)
                ? compPath(c.clusterKey)
                : `/tft/units/${encodeURIComponent(c.carryUnit)}`;
              return (
                <AppLink
                  key={c.clusterKey}
                  href={withLang(href)}
                  className="flex items-center gap-2 bg-surface-raised border border-border-subtle rounded p-2 hover:border-[#a892ff]/40 transition-colors"
                >
                  {tftChampionTileUrl(assets, carryAsset) && (
                    <UnitLockFrame assets={assets} id={carry}>
                      <img src={tftChampionTileUrl(assets, carryAsset)!} alt="" className="w-8 h-8 rounded border border-[#c39bff]/60 flex-shrink-0" {...tipAttrs('unit', carry)} />
                    </UnitLockFrame>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-white text-[11px] font-medium truncate">
                      {traitName} · {tftLabel(carryAsset, lang) || carry.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '')}
                    </div>
                    <div className="text-fg-muted text-[10px] tabular-nums">
                      {(c.share * 100).toFixed(0)}% · Ø {c.avgPlacement?.toFixed(2) ?? '—'} · {c.games} {t('tft.gamesShort')}
                    </div>
                  </div>
                  <div className="text-[10px] tabular-nums text-[#3ecf8e]">
                    {c.top4Rate != null ? `${(c.top4Rate * 100).toFixed(0)}% Top 4` : ''}
                  </div>
                </AppLink>
              );
            })}
          </div>
        </div>
      )}
      {data.unitBuilds.length > 0 && (
        <div>
          <div className="text-fg-muted text-[10px] uppercase tracking-widest mb-2">{t('tft.player.signatureBuilds')}</div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
            {data.unitBuilds.slice(0, 4).map(u => {
              const unitAsset = assets?.champions[u.unitId];
              const tierKeys = Object.keys(u.tiers).sort();
              return (
                <div key={u.unitId} className="bg-surface-raised border border-border-subtle rounded p-2.5">
                  <AppLink
                    href={withLang(`/tft/units/${encodeURIComponent(u.unitId)}`)}
                    className="flex items-center gap-2 mb-2 hover:opacity-90 transition-opacity group"
                  >
                    {tftChampionTileUrl(assets, unitAsset) && (
                      <UnitLockFrame assets={assets} id={u.unitId}>
                        <img src={tftChampionTileUrl(assets, unitAsset)!} alt={tftLabel(unitAsset, lang) || u.unitId} className="w-8 h-8 rounded border border-[#c39bff]/60 group-hover:border-[#c39bff]" {...tipAttrs('unit', u.unitId)} />
                      </UnitLockFrame>
                    )}
                    <span className="text-white text-[11px] group-hover:text-accent transition-colors">{tftLabel(unitAsset, lang) || u.unitId.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '')}</span>
                    <span className="text-fg-muted text-[10px] tabular-nums ml-auto">{u.games} {t('tft.gamesShort')}</span>
                  </AppLink>
                  <div className="space-y-1">
                    {tierKeys.flatMap(tier => (u.tiers[tier] || []).map((build, i) => (
                      <div key={`${tier}-${i}`} className="flex items-center gap-1.5">
                        <span className="text-[10px] text-[#a892ff] w-5">{tier}★</span>
                        <div className="flex gap-0.5">
                          {build.items.map((it, j) => {
                            const iconUrl = tftIconUrl(assets, assets?.items[it]?.icon);
                            const itemName = tftLabel(assets?.items[it], lang) || it;
                            return iconUrl ? (
                              <AppLink
                                key={j}
                                href={withLang(`/tft/items/${encodeURIComponent(it)}`)}
                                {...tipAttrs('item', it, { title: itemName })}
                                className="hover:scale-110 transition-transform"
                              >
                                <img src={iconUrl} alt={itemName} className="w-5 h-5 rounded" />
                              </AppLink>
                            ) : (
                              <div key={j} className="w-5 h-5 rounded bg-surface-overlay" />
                            );
                          })}
                        </div>
                        <span className="text-[10px] text-fg-muted tabular-nums ml-auto">{build.count}× · Ø{build.avgPlacement?.toFixed(1) ?? '—'}</span>
                      </div>
                    )))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

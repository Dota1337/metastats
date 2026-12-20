'use client';
import { Suspense, use, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { calculateMarketValue, type BreakdownItem } from '../../lib/marketvalue';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import ChampionBreakdown from '../../components/ChampionBreakdown';
import MatchDetail from '../../components/MatchDetail';
import LiveGameDetail from '../../components/LiveGameDetail';
import ApiUnavailable from '../../components/ApiUnavailable';
import { useI18n, LOCALE_MAP, type TranslationKey } from '../../lib/i18n';
import { translateMvCategory, translateStatLabel, translateStatText } from '../../lib/lol-stat-labels';
import { loadProLookup, lookupPro, type ProPlayer } from '../../lib/pro-players';
import { formatTier } from '../../lib/rank-format';
import { isNonStandardMode, isRiftGame, MIN_RIFT_GAMES } from '../../lib/lol-queue';
import { getDdragonVersion } from '../../lib/ddragon-version';
import { regionLabel } from '../../lib/regions';
import { calculateStatsOverview } from '../../lib/stats-categories';
import { parseLolPlayerSlug } from '../../lib/og/slugs';
import type { ExtendedMatchData } from '../../lib/match-processor';
import { roleShares } from '../../lib/lol-role-assignment';
import type { PlayerHead } from '../../lib/player-lookup';
import { bannerIdFor, type BannerId } from '../../lib/profile-banners';
import ProfileBanner, { bannerRow } from '../../components/profile/ProfileBanner';
import ProfileEditButton from '../../components/profile/ProfileEditButton';
import ProfileRefreshButton from '../../components/profile/ProfileRefreshButton';
import { createLineSplitter, parseStreamLine } from '../../lib/ndjson-lines';

// Strom von /api/summoner: so lange ohne neue Zeile gilt er als abgerissen.
const STREAM_IDLE_MS = 45_000;

// Felder der /api/summoner-Antwort (JSON, Strom-Kopf oder „done“), die hier gelesen werden.
type SummonerData = {
  summoner: { name?: string; puuid: string; [key: string]: unknown };
  ranked?: unknown[];
  storedMarketValue?: number | null;
  matches?: unknown[];
  extended?: unknown;
  matchesNextStart?: number;
  matchesMissing?: number;
  statsOverview?: unknown;
  rateLimited?: boolean;
  /** Gewaehltes Banner; fehlt = unbekannt, null = keins. */
  banner?: string | null;
  /** Nur bei refresh=1: neuestes Spiel laut Riot, und ob der Rang frisch ist. */
  latestMatchId?: string | null;
  refreshed?: boolean;
};
type StreamBatch = { matches: { matchId?: string }[]; extended: unknown; nextStart: number; missing: number };

const PerformanceCharts = dynamic(() => import('../../components/PerformanceCharts'), { ssr: false });
const RadarStats = dynamic(() => import('../../components/RadarStats'), { ssr: false });
const MarketValueChart = dynamic(() => import('../../components/MarketValueChart'), { ssr: false });
import AICoach from '../../components/AICoach';
import AppLink from '../../components/AppLink';

// Kopf aus unseren Quellen, solange das Profil laedt (SEO-Plan Schritt 7): der
// Name steht als h1 schon im ersten HTML. Markup wie die obere Zeile des fertigen
// Kopfs unten (Kasten, Icon-Platz, Name#Tag) — bei Aenderungen beide anpassen.
// Ohne Treffer nichts: dann bleibt es bei der Ladeanzeige wie bisher.
function LoadingHead({ head }: { head: Promise<PlayerHead> }) {
  const h = use(head);
  if (!h?.known) return null;
  return (
    <div className="bg-surface-base border border-border-subtle rounded p-4 sm:p-6 mb-4">
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6">
        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-surface-overlay animate-pulse" />
        <div className="flex-1 min-w-0">
          <h1 className="text-white text-xl sm:text-2xl font-medium flex flex-wrap items-center gap-2 sm:gap-3">
            <span className="truncate">{h.gameName}#{h.tagLine}</span>
          </h1>
          <div className="mt-1 h-5 w-40 rounded bg-surface-overlay animate-pulse" />
          <div className="mt-1.5 h-6 w-28 rounded-full bg-surface-overlay animate-pulse" />
        </div>
      </div>
    </div>
  );
}

// `head`: Abfrage der Server-Huelle (page.tsx), nicht abgewartet.
export default function PlayerPage({ head = null }: { head?: Promise<PlayerHead> | null }) {
  // Erstes Versprechen festhalten: router.replace(?region=) liefert ein neues,
  // dessen Ergebnis nicht von der Region abhaengt — sonst wartete der Wechsel darauf.
  const [headOnce] = useState(head);
  const { slug } = useParams();
  const router = useRouter();
  // Sprung auf den richtigen Server hoechstens einmal je Spieler — sonst
  // koennten zwei widerspruechliche Antworten die Seite im Kreis schicken.
  const regionJump = useRef('');
  const searchParams = useSearchParams();
  const [player, setPlayer] = useState<any>(null);
  const [matches, setMatches] = useState<any[]>([]);
  const [statsOverview, setStatsOverview] = useState<any>(null);
  // Rohwerte je matchId (aus /api/summoner und /api/matches), damit die
  // Analyse nach „mehr laden" ueber alle geladenen Spiele neu rechnet.
  const [extendedById, setExtendedById] = useState<Record<string, ExtendedMatchData>>({});
  const [storedMarketValue, setStoredMarketValue] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  // Profil steht, die erste Spielliste kommt noch (Strom oder /api/matches):
  // Analyse, Coach, Verlauf und „mehr laden“ warten, sonst springen sie je Paket.
  const [listLoading, setListLoading] = useState(false);
  // Strom offen: der Marktwert kann sich bei „fertig“ noch aendern.
  const [streaming, setStreaming] = useState(false);
  // Banner als eigener Wert, nicht Teil von `player`: die Schlusszeile des Stroms
  // ersetzt das ganze Profil und kann bis zu zwei Minuten alt sein — ein eben
  // gespeichertes Banner spraenge sonst zurueck. undefined = noch unbekannt.
  const [banner, setBanner] = useState<BannerId | null | undefined>(undefined);
  const [error, setError] = useState('');
  // Nur echtes „gibt es nicht" (Riot 404) — nicht Ueberlast oder Netzfehler.
  const [notFound, setNotFound] = useState(false);
  const [ddVersion, setDdVersion] = useState('14.1.1');
  const [masteries, setMasteries] = useState<any[]>([]);
  const [liveGame, setLiveGame] = useState<{ inGame: boolean; gameData?: any }>({ inGame: false });
  const [liveGameUnavailable, setLiveGameUnavailable] = useState<'' | 'feature' | 'down'>('');
  const [championMap, setChampionMap] = useState<Record<number, { id: string; name: string }>>({});
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
  const [expandedMatch, setExpandedMatch] = useState<number | null>(null);
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [proInfo, setProInfo] = useState<ProPlayer | null>(null);
  const [isPremium] = useState(false); // TODO: connect to auth system
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedSmurfs, setExpandedSmurfs] = useState(false);
  const [hasMoreMatches, setHasMoreMatches] = useState(true);
  // Versatz der naechsten Seite laut Server; null = Erstliste noch nicht geladen
  const [matchesNextStart, setMatchesNextStart] = useState<number | null>(null);
  const [matchesError, setMatchesError] = useState<'' | 'rate' | 'down'>('');
  // Nach „Riot ueberlastet" 10 s keinen neuen Versuch: jeder Klick kostet bis zu 30 Abrufe.
  const [retryCooldown, setRetryCooldown] = useState(false);
  const flagRate = () => {
    setMatchesError('rate');
    setRetryCooldown(true);
    window.setTimeout(() => setRetryCooldown(false), 10_000);
  };
  const [seasonStats, setSeasonStats] = useState<any>(null);
  const [seasonPeriod, setSeasonPeriod] = useState('');
  const [seasonLoading, setSeasonLoading] = useState(false);
  const seasonReq = useRef(0);
  const loadReq = useRef(0);
  // Laufende Profil-Anfrage (Strom): beim Spielerwechsel abbrechen.
  const loadAbort = useRef<AbortController | null>(null);
  const region = searchParams.get('region') || 'euw1';
  const { t, lang, withLang } = useI18n();
  const numLocale = LOCALE_MAP[lang];

  // Spieler- oder Regionwechsel: Werte des vorigen Profils schon beim Rendern
  // verwerfen (React-Muster „State bei Prop-Wechsel anpassen"), damit sie nie
  // unter dem neuen Namen aufblitzen. Beim ersten Rendern stimmen die Startwerte.
  const profileKey = `${slug}|${region}`;
  const [shownProfile, setShownProfile] = useState(profileKey);
  if (shownProfile !== profileKey) {
    setShownProfile(profileKey);
    setLoading(true);
    setListLoading(false);
    setStreaming(false);
    setError('');
    setNotFound(false);
    setBanner(undefined);
    setStoredMarketValue(null);
    setProInfo(null);
    setMatches([]);
    setStatsOverview(null);
    setExtendedById({});
    setSeasonStats(null);
    setSeasonLoading(false);
    setHasMoreMatches(true);
    setMatchesNextStart(null);
    setMatchesError('');
    setMasteries([]);
    setRoleFilter('all');
    setExpandedMatch(null);
    setLiveGame({ inGame: false });
    setLiveGameUnavailable('');
  }
  // Alte Anfragen schon beim Uebernehmen des Wechsels ungueltig machen, nicht
  // erst im Lade-Effekt: eine Antwort, die dazwischen ankommt, wuerde sonst die
  // Rueckstellung oben mit dem vorigen Profil ueberschreiben.
  useLayoutEffect(() => {
    loadReq.current++;
    seasonReq.current++;
    // Wechsel oder Verlassen: offenen Strom des vorigen Profils schliessen.
    return () => loadAbort.current?.abort();
  }, [profileKey]);

  // Live-Spiel getrennt, damit „Erneut versuchen“ nur diesen Teil neu holt.
  // 403 = Schluessel ohne Spectator-Recht (Funktion fehlt), alles andere = kurz weg.
  const loadLive = (puuid: string, stale: () => boolean) => {
    fetch(`/api/live-game?puuid=${encodeURIComponent(puuid)}&region=${region}`)
      .then(async liveRes => {
        if (!liveRes.ok) {
          if (stale()) return;
          setLiveGameUnavailable(liveRes.status === 403 || liveRes.status === 401 ? 'feature' : 'down');
          return;
        }
        const liveData = await liveRes.json();
        if (stale()) return;
        setLiveGame(liveData);
        setLiveGameUnavailable('');
      })
      .catch(() => { if (!stale()) setLiveGameUnavailable('down'); });
  };
  const loadMastery = (puuid: string, stale: () => boolean) => {
    fetch(`/api/mastery?puuid=${encodeURIComponent(puuid)}&region=${region}`)
      .then(async masteryRes => {
        if (!masteryRes.ok) return;
        const masteryData = await masteryRes.json();
        if (stale()) return;
        setMasteries(masteryData.masteries || []);
      })
      .catch(() => {});
  };
  const retryLive = () => {
    const puuid = player?.summoner?.puuid;
    if (!puuid) return;
    const req = loadReq.current;
    // Hinweis ausblenden, solange neu geladen wird — kein Doppelklick moeglich.
    setLiveGameUnavailable('');
    loadLive(puuid, () => req !== loadReq.current);
  };

  const loadPlayer = async (name: string, tag: string) => {
    // Spieler- oder Regionwechsel: Werte des vorigen Profils verwerfen und
    // verspaetete Antworten eines alten Aufrufs ignorieren.
    // Die Werte des vorigen Profils setzt der Wechsel-Block oben schon beim Rendern zurueck.
    const req = ++loadReq.current;
    loadAbort.current?.abort();
    const abort = new AbortController();
    loadAbort.current = abort;
    // Abgebrochen (Spielerwechsel) zaehlt sofort als veraltet — nicht erst,
    // wenn das naechste Laden beginnt. Sonst fragt der alte Spieler noch
    // Meisterschaft und Live-Spiel bei Riot ab.
    const stale = () => req !== loadReq.current || abort.signal.aborted;
    // Spaete Saison-Antwort des vorigen Spielers verwerfen.
    seasonReq.current++;
    // Steht das Profil schon, gehoert ein spaeterer Fehler zur Spielliste —
    // nie „Spieler nicht gefunden“ ueber einem geladenen Profil.
    let profileShown = false;
    const showProfile = (data: SummonerData, version: string | null) => {
      profileShown = true;
      applySummary(data);
      setLoading(false);
      // Check if this player is a pro
      loadProLookup().then(lookup => {
        if (stale()) return;
        const pro = lookupPro(lookup, data.summoner?.name || '');
        if (pro) setProInfo(pro);
      });
      // Saison-Analyse kommt aus der eigenen Ablage (keine Riot-Abrufe).
      loadSeasonStats(data.summoner.puuid);
      // Champion map from ddragon (nur Meisterschaft und Live-Detail)
      if (version) {
        fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/champion.json`)
          .then(async champRes => {
            if (!champRes.ok) return;
            const champData = await champRes.json();
            if (stale()) return;
            const map: Record<number, { id: string; name: string }> = {};
            Object.values(champData.data).forEach((c: any) => { map[Number(c.key)] = { id: c.id, name: c.name }; });
            setChampionMap(map);
          })
          .catch(() => {});
      }
    };
    try {
      const version = await getDdragonVersion();
      if (version) setDdVersion(version);

      const res = await fetch(`/api/summoner?name=${encodeURIComponent(name + '#' + tag)}&region=${region}&stream=1`, { signal: abort.signal });
      if (stale()) return;
      // Strom nur bei voller Neuberechnung; Fehler, falscher Server und
      // gespeicherter Stand kommen als JSON (auch bei Notschalter LOL_PLAYER_STREAM=0).
      let extras: { puuid: string; rateLimited: boolean } | null;
      if (res.headers.get('x-summoner-stream') === 'ndjson' && res.body) {
        extras = await readProfileStream(res.body, stale, (head) => showProfile(head, version));
        if (stale()) return;
        if (!extras) throw new Error(t('player.riotUnavailable'));
      } else {
        extras = await loadProfileJson(res, stale, (data) => showProfile(data, version));
        if (!extras) return;
      }

      // Meisterschaft und Live-Spiel erst nach der Spielliste: sie laufen ueber
      // denselben knappen Riot-Schluessel. Bei gespeichertem Stand wegen
      // Riot-Ueberlast gar nicht — sie wuerden nur warten lassen.
      if (stale() || extras.rateLimited) return;
      loadMastery(extras.puuid, stale);
      loadLive(extras.puuid, stale);
    } catch (e: any) {
      if (stale()) return;
      if (profileShown) setMatchesError('down');
      else setError(e.message || t('player.notFound'));
    } finally {
      if (!stale()) {
        setLoading(false);
        setListLoading(false);
        setStreaming(false);
      }
    }
  };

  // Gemeinsame Auswertung der fertigen Antwort (JSON und Strom-„done“).
  function applySummary(data: SummonerData) {
    setPlayer(data);
    if (data.storedMarketValue) setStoredMarketValue(data.storedMarketValue);
    if (data.banner !== undefined) {
      const id = bannerIdFor('lol', data.banner);
      setBanner(now => (now === undefined ? id : now));
    }
  }
  function applyListMeta(data: SummonerData, fallbackNextStart: number) {
    setMatchesNextStart(typeof data.matchesNextStart === 'number' ? data.matchesNextStart : fallbackNextStart);
    // Einzelne Spiele fehlen (Riot ueberlastet): Hinweis + „Erneut" holt sie nach.
    if ((data.matchesMissing ?? 0) > 0) flagRate();
    if (data.statsOverview) setStatsOverview(data.statsOverview);
  }

  // Erste Spielliste ueber /api/matches (gespeicherter Stand oder keine
  // Anzeige-Spiele in der Antwort).
  async function loadFirstMatchPage(puuid: string, stale: () => boolean) {
    setListLoading(true);
    const page = await fetchMatchPage(puuid, 0, stale);
    if (stale()) return;
    if (page) showFirstPage(page);
    setListLoading(false);
  }
  function showFirstPage(page: NonNullable<Awaited<ReturnType<typeof fetchMatchPage>>>) {
    setMatches(page.matches);
    setMatchesNextStart(page.nextStart);
    setHasMoreMatches(page.hasMore);
    if (page.statsOverview) setStatsOverview(page.statsOverview);
    addExtended(page.extended);
    if (page.missing > 0) flagRate();
  }

  // Aktualisieren-Knopf: Rang frisch von Riot; die Spielliste wird nur ersetzt, wenn
  // ein neues Spiel da ist. Die Saison-Analyse fuellt allein der Sammler, sie bleibt.
  const refreshing = useRef(false);
  const refreshPlayer = async (): Promise<boolean> => {
    const puuid = player?.summoner?.puuid;
    if (!puuid) return false;
    const req = loadReq.current;
    const signal = loadAbort.current?.signal;
    const stale = () => req !== loadReq.current || !!signal?.aborted;
    refreshing.current = true;
    try {
      const { name, tag } = parseLolPlayerSlug(slug as string);
      const res = await fetch(`/api/summoner?name=${encodeURIComponent(name + '#' + tag)}&region=${region}&stream=1&refresh=1`, { signal });
      if (!res.ok) return false;
      const data: SummonerData = await res.json();
      // Riot ueberlastet: die Antwort ist nur der gespeicherte Stand, nichts uebernehmen.
      if (stale() || data.summoner?.puuid !== puuid || data.rateLimited) return false;
      applySummary(data);
      if (data.latestMatchId && !matches.some(m => m.matchId === data.latestMatchId)) {
        if (data.matches?.length) {
          setExpandedMatch(null);
          setMatches(data.matches);
          setHasMoreMatches(true);
          setMatchesError('');
          applyListMeta(data, data.matches.length);
          addExtended(data.extended);
        } else {
          const page = await fetchMatchPage(puuid, 0, stale);
          if (stale()) return false;
          if (page) { setExpandedMatch(null); showFirstPage(page); }
        }
      }
      loadMastery(puuid, stale);
      loadLive(puuid, stale);
      return data.refreshed !== false;
    } finally {
      refreshing.current = false;
    }
  };

  // JSON-Antwort (heutiger Weg): Profil sofort, Spielliste danach.
  async function loadProfileJson(
    res: Response,
    stale: () => boolean,
    show: (data: SummonerData) => void,
  ): Promise<{ puuid: string; rateLimited: boolean } | null> {
    const data = await res.json();
    if (stale()) return null;
    if (!res.ok) {
        // Servertext ist deutsch — ueber den Code uebersetzen.
        const code = data?.code;
        // Konto liegt auf einem anderen Server: dorthin wechseln (gleicher Link).
        if (code === 'wrong_region' && typeof data.region === 'string' && regionJump.current !== String(slug)) {
          regionJump.current = String(slug);
          // Ladeanzeige stehen lassen bis zum neuen Aufruf (finally prueft stale).
          loadReq.current++;
          router.replace(`${window.location.pathname}?region=${encodeURIComponent(data.region)}`);
          return null;
        }
        if (code === 'not_found' || res.status === 404) setNotFound(true);
        throw new Error(code === 'riot_rate_limit' ? t('player.rateLimited')
          : code === 'not_found' || res.status === 404 ? t('player.notFound')
          : t('player.riotUnavailable'));
      }
      // Profil sofort, auch beim gespeicherten Stand (die Liste kommt danach).
      show(data);

      // Use matches from summoner response (fresh), fallback to /api/matches (cached)
      if (data.matches && data.matches.length > 0) {
        setMatches(data.matches);
        applyListMeta(data, data.matches.length);
        addExtended(data.extended);
      } else {
        await loadFirstMatchPage(data.summoner.puuid, stale);
        if (stale()) return null;
      }
      return { puuid: data.summoner.puuid, rateLimited: !!data.rateLimited };
  }

  // Strom der vollen Neuberechnung: head → Profil sofort; matches → Liste
  // waechst (nur hinten anhaengen, nie sortieren: aufgeklappte Spiele haengen
  // am Index); done → Analyse, Marktwert, Versatz. Bricht der Strom ab, bleibt
  // das Gezeigte und „Erneut versuchen“ erscheint. null = kein Kopf angekommen.
  async function readProfileStream(
    body: ReadableStream<Uint8Array>,
    stale: () => boolean,
    show: (head: SummonerData) => void,
  ): Promise<{ puuid: string; rateLimited: boolean } | null> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const lines = createLineSplitter();
    let puuid: string | null = null;
    let summary: SummonerData | null = null;
    let nextStart: number | null = null;
    let shown = 0;
    let ended = false;
    try {
      while (!ended) {
        let timer: number | undefined;
        const chunk = await Promise.race([
          reader.read(),
          new Promise<'idle'>((resolve) => { timer = window.setTimeout(() => resolve('idle'), STREAM_IDLE_MS); }),
        ]).finally(() => window.clearTimeout(timer));
        if (stale()) { reader.cancel().catch(() => {}); return null; }
        if (chunk === 'idle') { reader.cancel().catch(() => {}); break; }
        if (chunk.done) break;
        for (const text of lines.push(decoder.decode(chunk.value, { stream: true }))) {
          const line = parseStreamLine(text);
          if (!line) continue;
          if (line.t === 'head' && !puuid) {
            const head = line as unknown as SummonerData;
            puuid = head.summoner.puuid;
            setStreaming(true);
            setListLoading(true);
            show({ summoner: head.summoner, ranked: head.ranked, storedMarketValue: head.storedMarketValue, banner: head.banner });
          } else if (line.t === 'matches' && puuid) {
            const batch = line as unknown as StreamBatch;
            nextStart = batch.nextStart;
            shown += batch.matches.length;
            setMatches(prev => {
              const seen = new Set(prev.map((m: { matchId?: string }) => m.matchId));
              return [...prev, ...batch.matches.filter((m: { matchId?: string }) => !m.matchId || !seen.has(m.matchId))];
            });
            addExtended(batch.extended);
          } else if (line.t === 'done' && puuid) {
            summary = (line as unknown as { body: SummonerData }).body;
            ended = true;
          } else if (line.t === 'error') {
            ended = true;
          }
        }
      }
    } catch {
      // Netz weg oder Abbruch: wie ein Strom ohne „done“
    }
    if (stale()) return null;
    if (!puuid) return null;
    setStreaming(false);
    if (summary) {
      applySummary(summary);
      if (shown > 0) {
        applyListMeta(summary, nextStart ?? shown);
      } else {
        // Keine Anzeige-Spiele in der Rechnung: Liste wie beim gespeicherten Stand.
        await loadFirstMatchPage(puuid, stale);
        if (stale()) return null;
      }
      setListLoading(false);
      return { puuid, rateLimited: !!summary.rateLimited };
    }
    // Abgerissen: Gezeigtes bleibt, Versatz aus der letzten Zeile (nie aus matches.length).
    setMatchesNextStart(nextStart);
    setMatchesError('down');
    setListLoading(false);
    return { puuid, rateLimited: false };
  }

  // Saison-/Split-Analyse aus der eigenen Match-Ablage. Solange der Spieler
  // dort noch keine Saison mit genug Spielen hat, bleibt die Analyse ueber die
  // letzten Spiele (statsOverview) stehen.
  const loadSeasonStats = async (puuid: string, period?: string) => {
    const req = ++seasonReq.current;
    setSeasonLoading(true);
    try {
      const qs = `puuid=${encodeURIComponent(puuid)}${period ? `&period=${encodeURIComponent(period)}` : ''}`;
      const res = await fetch(`/api/player-season-stats?${qs}`);
      const data = await res.json();
      if (req !== seasonReq.current) return;
      if (res.ok && data.enabled) {
        setSeasonStats(data);
        setSeasonPeriod(data.period || '');
      }
    } catch {
      // Ohne Saison-Daten bleibt die bisherige Analyse stehen.
    } finally {
      if (req === seasonReq.current) setSeasonLoading(false);
    }
  };

  function addExtended(list: unknown) {
    if (!Array.isArray(list) || list.length === 0) return;
    setExtendedById(prev => {
      const next = { ...prev };
      for (const m of list) if (m?.matchId) next[m.matchId] = m;
      return next;
    });
  }

  // Neu rechnen nur, wenn zu JEDEM geladenen Spiel Rohwerte da sind — sonst
  // (gespeicherter Stand ohne Rohwerte) bleibt der Serverwert. Folgt bewusst
  // nicht dem Rollen-Filter: die Rollen-Erkennung braucht alle Rollen.
  const recentOverview = useMemo(() => {
    if (matches.length === 0) return statsOverview;
    const list: ExtendedMatchData[] = [];
    for (const m of matches) {
      const ext = m?.matchId ? extendedById[m.matchId] : null;
      if (!ext) return statsOverview;
      list.push(ext);
    }
    try {
      return calculateStatsOverview(list, null);
    } catch {
      return statsOverview;
    }
  }, [matches, extendedById, statsOverview]);

  const seasonMode = (seasonStats?.periods?.length || 0) > 0;
  const shownOverview = seasonMode ? seasonStats.overview : recentOverview;
  const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(numLocale, { day: '2-digit', month: '2-digit' });
  const coverageText = seasonStats?.coverage
    ? t('stats.coverage')
        .replace('{n}', String(seasonStats.coverage.games))
        .replace('{from}', fmtDay(seasonStats.coverage.from))
        .replace('{to}', fmtDay(seasonStats.coverage.to))
    : '';

  // Eine Seite der Spielliste. Bei Riot-Ueberlast der Liste einmal nach
  // Retry-After (hoechstens 5 s) neu versuchen; danach Fehler im State und null.
  // Fehlende Einzel-Details holt nur der Knopf nach, kein Automatismus.
  async function fetchMatchPage(puuid: string, start: number, stale: () => boolean) {
    setMatchesError('');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`/api/matches?puuid=${encodeURIComponent(puuid)}&region=${region}&start=${start}&count=30`);
        const data = await res.json().catch(() => ({}));
        if (stale()) return null;
        if (res.ok) {
          const list = data.matches || [];
          return {
            matches: list as any[],
            nextStart: typeof data.nextStart === 'number' ? data.nextStart : start + list.length,
            hasMore: typeof data.hasMore === 'boolean' ? data.hasMore : list.length >= 30,
            statsOverview: data.statsOverview,
            extended: Array.isArray(data.extended) ? data.extended : [],
            missing: typeof data.missing === 'number' ? data.missing : 0,
          };
        }
        if (res.status === 404) return { matches: [], nextStart: start, hasMore: false, statsOverview: null, extended: [], missing: 0 };
        if (res.status === 503 && attempt === 0) {
          const wait = Math.min(Number(res.headers.get('Retry-After')) || 2, 5);
          await new Promise(r => setTimeout(r, wait * 1000));
          if (stale()) return null;
          continue;
        }
        if (data?.code === 'rate_limited') flagRate(); else setMatchesError('down');
        return null;
      } catch {
        if (stale()) return null;
        setMatchesError('down');
        return null;
      }
    }
    return null;
  }

  useEffect(() => {
    if (!slug) return;
    // Name--Tag, alte Adressen Name-Tag — gleiche Auslese wie Titel und Vorschaubild.
    const { name, tag } = parseLolPlayerSlug(slug as string);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Fehlalarm: setState erst nach await
    loadPlayer(name, tag);
  }, [slug, region]);

  const loadMoreMatches = async () => {
    // Waehrend die erste Liste noch kommt: sonst Doppelte und falscher Versatz.
    if (!player?.summoner?.puuid || loadingMore || listLoading || refreshing.current) return;
    const req = loadReq.current;
    const stale = () => req !== loadReq.current;
    setLoadingMore(true);
    try {
      const page = await fetchMatchPage(player.summoner.puuid, matchesNextStart ?? matches.length, stale);
      if (stale() || !page) return;
      setMatches(prev => {
        const seen = new Set(prev.map((m: any) => m.matchId));
        const merged = [...prev, ...page.matches.filter((m: any) => !m.matchId || !seen.has(m.matchId))];
        // Nachgeholte Luecken-Spiele sind aelter als die schon gezeigten danach:
        // neueste zuerst halten (stabil, Spiele ohne Zeit bleiben am Platz).
        return merged.sort((a: { gameCreation?: number }, b: { gameCreation?: number }) => (b.gameCreation || 0) - (a.gameCreation || 0));
      });
      setMatchesNextStart(page.nextStart);
      if (!page.hasMore) setHasMoreMatches(false);
      if (matches.length === 0 && page.statsOverview) setStatsOverview(page.statsOverview);
      addExtended(page.extended);
      if (page.missing > 0) flagRate();
    } finally {
      if (!stale()) setLoadingMore(false);
    }
  };

  const ranked = Array.isArray(player?.ranked)
    ? player.ranked.find((r: any) => r.queueType === 'RANKED_SOLO_5x5')
    : null;

  const flex = Array.isArray(player?.ranked)
    ? player.ranked.find((r: any) => r.queueType === 'RANKED_FLEX_SR')
    : null;

  // Format tier display: hide rank (I) for Challenger, Grandmaster, Master
  const formatRankedQueue = (q: any) => {
    if (!q) return null;
    return formatTier(q.tier, q.rank);
  };

  // Arena und Swarm sind nicht mit 5-gegen-5 vergleichbar (lol-queue.ts).
  const headerMatches = matches.filter(m => !isNonStandardMode(m));
  // Primaer-/Sekundaerrolle/Autofill der geladenen Ranked-Solo-Spiele, null unter 10 Spielen.
  const roleSplit = roleShares(matches);
  // Coach vergleicht mit Ranglisten-Schwellen: nur Spiele auf der Kluft.
  // Gemerkt, sonst haelt AICoach jedes Neuzeichnen fuer neue Spiele und fragt neu an.
  const riftMatches = useMemo(() => matches.filter(isRiftGame), [matches]);

  // Use stored market value from Supabase when available (cached responses),
  // only recalculate when we have fresh match data
  const calculatedMarketValue = calculateMarketValue(
    ranked ? {
      tier: ranked.tier,
      rank: ranked.rank,
      leaguePoints: ranked.leaguePoints,
      wins: ranked.wins,
      losses: ranked.losses,
    } : null,
    headerMatches
  );

  const marketValue = storedMarketValue
    ? {
        ...calculatedMarketValue,
        value: storedMarketValue,
        formatted: '$' + storedMarketValue.toLocaleString('de-DE'),
        rated: true,
      }
    // Ohne gespeicherten Wert hat der Server bewusst keinen vergeben (zu wenige
    // Split-Spiele, kein Rang) — der Browser rechnet dann keinen eigenen aus.
    : { ...calculatedMarketValue, rated: false };

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const winrate = headerMatches.length > 0
    ? Math.round((headerMatches.filter(m => m.win).length / headerMatches.length) * 100)
    : null;

  const kda = headerMatches.length > 0
    ? ((headerMatches.reduce((s, m) => s + m.kills + m.assists, 0)) /
      Math.max(headerMatches.reduce((s, m) => s + m.deaths, 0), 1)).toFixed(2)
    : null;

  // Kopfwerte aus den Spielen erst, wenn die Liste steht — sonst springen
  // Siegquote, Rolle und Schaden mit jedem nachgeladenen Paket.
  const valuePulse = <div className="h-5 w-12 mx-auto rounded bg-surface-overlay animate-pulse" />;

  const timeAgo = (timestamp: number) => {
    if (!timestamp) return '';
    const now = Date.now();
    const diff = now - timestamp;
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);
    const weeks = Math.floor(diff / 604800000);
    const months = Math.floor(days / 30);
    const n = (key: TranslationKey, v: number) => t(key).replace('{n}', String(v));
    if (minutes < 1) return t('time.justNow');
    if (minutes < 60) return n('time.minutesAgo', minutes);
    if (hours < 24) return n('time.hoursAgo', hours);
    if (days === 1) return t('time.dayAgo');
    if (days < 7) return n('time.daysAgo', days);
    if (weeks <= 4) return weeks > 1 ? n('time.weeksAgo', weeks) : t('time.weekAgo');
    if (months === 1) return t('time.monthAgo');
    if (months < 12) return n('time.monthsAgo', months);
    return t('time.overYearAgo');
  };

  const roleLabels: Record<string, string> = {
    TOP: 'Top', JUNGLE: 'Jungle', MIDDLE: 'Mid',
    BOTTOM: 'ADC', SUPPORT: 'Support', UTILITY: 'Support', UNKNOWN: '-'
  };

  const queueLabels: Record<number, string> = {
    420: 'Solo/Duo',
    440: 'Flex',
    450: 'ARAM',
    400: 'Normal Draft',
    430: 'Normal Blind',
    480: 'Swiftplay',
    490: 'Normal (Quickplay)',
    700: 'Clash',
    720: 'ARAM: Clash',
    900: 'ARURF',
    1020: 'One for All',
    1300: 'Nexus Blitz',
    1400: 'Ultimate Spellbook',
    1700: 'Arena',
    1710: 'Arena',
    1900: 'Pick URF',
    2000: 'Tutorial 1',
    2010: 'Tutorial 2',
    2020: 'Tutorial 3',
    1090: 'TFT Normal',
    1100: 'TFT Ranked',
    1130: 'TFT Hyper Roll',
    1160: 'TFT Double Up',
  };

  const getQueueName = (match: any) => {
    if (match.queueId && queueLabels[match.queueId]) return queueLabels[match.queueId];
    if (match.gameMode === 'ARAM') return 'ARAM';
    if (match.gameMode === 'CHERRY') return 'Arena';
    if (match.gameMode === 'CLASSIC') return 'Normal';
    return match.gameMode || '-';
  };

  const filteredMatches = useMemo(() => {
    if (roleFilter === 'all') return matches;
    return matches.filter(m => m.role === roleFilter);
  }, [matches, roleFilter]);

  const availableRoles = useMemo(() => {
    const roles = new Set(matches.map(m => m.role).filter(r => r && r !== 'UNKNOWN'));
    return ['all', ...Array.from(roles)];
  }, [matches]);

  const iconUrl = player ? 'https://ddragon.leagueoflegends.com/cdn/' + ddVersion + '/img/profileicon/' + player.summoner.profileIconId + '.png' : undefined;

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav />

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 sm:py-8">
        {loading && headOnce && (
          <Suspense fallback={null}><LoadingHead head={headOnce} /></Suspense>
        )}
        {loading && (
          <div className="text-center text-fg-secondary mt-20">{t('player.loading')}</div>
        )}

        {error && (
          <div className="text-center text-red-400 mt-20">{error}</div>
        )}
        {/* URL fuehrt zu keinem Konto: nicht indexieren. React hebt das Tag in den head. */}
        {notFound && <meta name="robots" content="noindex" />}

        {player && !loading && (
          <>
            {/* Header */}
            <div className="bg-surface-base border border-border-subtle rounded p-4 sm:p-6 mb-4">
              <div className={`flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6 mb-6 ${bannerRow(banner)}`}>
                <ProfileBanner id={banner} game="lol" />
                {/* Bild und „Bearbeiten“ (nur im eigenen Profil) in einer Spalte */}
                <div className="w-16 sm:w-20 shrink-0 space-y-1.5">
                  <img
                    src={iconUrl}
                    alt="icon"
                    className="w-16 h-16 sm:w-20 sm:h-20 rounded-full border-2 border-accent"
                  />
                  <ProfileEditButton
                    game="lol"
                    profile={{ puuid: player.summoner.puuid, name: player.summoner.name, region }}
                    iconUrl={iconUrl}
                    onSaved={setBanner}
                  />
                </div>
                <div className="flex-1 min-w-0 max-w-full" data-banner-text="left">
                  <h1 className="text-white text-xl sm:text-2xl font-medium flex flex-wrap items-center gap-2 sm:gap-3">
                    <span className="truncate">{player.summoner.name}</span>
                    {proInfo && (
                      <span className="inline-flex items-center gap-1.5 bg-accent-a15 text-accent text-xs font-bold px-2.5 py-0.5 rounded-full border border-accent-a40">
                        PRO
                      </span>
                    )}
                    {liveGame.inGame && (
                      <span className="inline-flex items-center gap-1 bg-green-500/20 text-green-400 text-xs font-bold px-2 py-0.5 rounded-full border border-green-500/40">
                        <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                        LIVE
                      </span>
                    )}
                  </h1>
                  <div className="text-fg-secondary text-sm mt-1">
                    {proInfo ? (
                      <span><span className="text-accent">{proInfo.proName}</span> · {proInfo.team}{proInfo.league ? ` · ${proInfo.league}` : ''} · </span>
                    ) : null}
                    Level {player.summoner.summonerLevel} · {regionLabel(region)} · {listLoading
                      ? <span className="inline-block align-middle h-3.5 w-10 rounded bg-surface-overlay animate-pulse" />
                      : (roleLabels[marketValue.role] || '-')}
                  </div>
                  <div className="mt-1.5">
                    <ProfileRefreshButton
                      key={`${player.summoner.puuid}|${region}`}
                      onRefresh={refreshPlayer}
                      disabled={loading || listLoading || streaming || loadingMore}
                    />
                  </div>
                </div>
                <div className="sm:text-right" data-banner-text="right">
                  <div className="text-fg-secondary text-xs mb-1">{t('player.aiMarketValue')}</div>
                  {marketValue.rated ? (
                    <div className="text-accent text-2xl sm:text-3xl font-medium">{marketValue.formatted}</div>
                  ) : streaming ? (
                    // Wert wird noch gerechnet: unbekannt ist nicht „nicht bewertet“.
                    <div className="h-8 sm:h-9 w-32 sm:ml-auto rounded bg-surface-overlay animate-pulse" />
                  ) : (
                    <div className="text-fg-muted text-lg">{t('player.notRated')}</div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {proInfo && (
                  <div className="bg-surface-raised rounded p-4 text-center">
                    <div className="text-fg-secondary text-xs mb-1">Team</div>
                    <div className="text-accent font-medium text-sm">{proInfo.team}</div>
                    <div className="text-fg-muted text-xs mt-1">{proInfo.role || ''}{proInfo.league ? ` · ${proInfo.league}` : ''}</div>
                  </div>
                )}
                <div className="bg-surface-raised rounded p-4 text-center">
                  <div className="text-fg-secondary text-xs mb-1">Solo/Duo</div>
                  <div className="text-white font-medium text-sm">
                    {ranked ? formatRankedQueue(ranked) : t('player.unranked')}
                  </div>
                  {ranked && <div className="text-accent text-xs mt-1">{ranked.leaguePoints} LP</div>}
                  {ranked && (
                    <div className="text-fg-muted text-xs mt-1">
                      {t('player.gamesCount').replace('{n}', String(ranked.wins + ranked.losses))}
                      <span className="text-green-400/70 ml-1">{ranked.wins}W</span>
                      <span className="text-red-400/70 ml-1">{ranked.losses}L</span>
                    </div>
                  )}
                </div>
                <div className="bg-surface-raised rounded p-4 text-center">
                  <div className="text-fg-secondary text-xs mb-1">Flex</div>
                  <div className="text-white font-medium text-sm">
                    {flex ? formatRankedQueue(flex) : t('player.unranked')}
                  </div>
                  {flex && <div className="text-accent text-xs mt-1">{flex.leaguePoints} LP</div>}
                  {flex && (
                    <div className="text-fg-muted text-xs mt-1">
                      {t('player.gamesCount').replace('{n}', String(flex.wins + flex.losses))}
                      <span className="text-green-400/70 ml-1">{flex.wins}W</span>
                      <span className="text-red-400/70 ml-1">{flex.losses}L</span>
                    </div>
                  )}
                </div>
                <div className="bg-surface-raised rounded p-4 text-center">
                  <div className="text-fg-secondary text-xs mb-1">{listLoading ? t('mv.winrate') : t('player.winrate30').replace('{n}', String(headerMatches.length))}</div>
                  {listLoading ? valuePulse : (
                    <div className={`font-medium text-sm ${winrate && winrate >= 50 ? 'text-green-400' : 'text-red-400'}`}>
                      {winrate !== null ? winrate + '%' : '-'}
                    </div>
                  )}
                </div>
                <div className="bg-surface-raised rounded p-4 text-center">
                  <div className="text-fg-secondary text-xs mb-1">{t('player.avgKDA')}</div>
                  {listLoading ? valuePulse : <div className="text-white font-medium text-sm">{kda || '-'}</div>}
                </div>
                <div className="bg-surface-raised rounded p-4 text-center">
                  <div className="text-fg-secondary text-xs mb-1">{t('player.mainRole')}</div>
                  {listLoading ? valuePulse : <div className="text-white font-medium text-sm">{roleLabels[marketValue.role] || '-'}</div>}
                  {!listLoading && roleSplit && (
                    <div className="text-fg-muted text-xs mt-1 leading-snug">
                      <div>{t('player.rolePrimary')} {roleSplit.primary}%</div>
                      <div>{t('player.roleSecondary')} {roleSplit.secondary}%</div>
                      <div>{t('player.roleAutofill')} {roleSplit.autofill}%</div>
                    </div>
                  )}
                </div>
                {(listLoading || headerMatches.length > 0) && (
                  <div className="bg-surface-raised rounded p-4 text-center">
                    <div className="text-fg-secondary text-xs mb-1">DMG/Min</div>
                    {listLoading ? valuePulse : <div className="text-white font-medium text-sm">
                      {Math.round(headerMatches.reduce((s: number, m: any) => s + m.damageDealt, 0) / Math.max(headerMatches.reduce((s: number, m: any) => s + m.gameDuration, 0) / 60, 1)).toLocaleString(numLocale)}
                    </div>}
                  </div>
                )}
              </div>
            </div>

            {/* Pro Accounts Box */}
            {proInfo && (proInfo.smurfs?.length || 0) > 0 && (
              <div className="bg-surface-base border border-border-subtle rounded p-4 sm:p-6 mb-4">
                <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
                  Pro Accounts
                </div>
                <div className="space-y-2">
                  {/* Main Account */}
                  {proInfo.mainAccount && (
                    <div className="flex items-center gap-3 bg-surface-raised border border-accent-a30 rounded p-3">
                      <div className="text-[10px] text-accent font-bold uppercase tracking-wider w-10 shrink-0">Main</div>
                      <AppLink
                        href={withLang(`/player/${encodeURIComponent(proInfo.mainAccount.name)}--${encodeURIComponent(proInfo.mainAccount.tag)}?region=${proInfo.mainAccount.region === 'kr' ? 'kr' : proInfo.mainAccount.region === 'na' ? 'na1' : 'euw1'}`)}
                        className="text-white hover:text-accent font-medium text-sm transition-colors"
                      >
                        {proInfo.mainAccount.name}<span className="text-fg-muted">#{proInfo.mainAccount.tag}</span>
                      </AppLink>
                      {proInfo.mainAccount.rank && proInfo.mainAccount.rank !== 'Unknown' && proInfo.mainAccount.rank !== 'Unranked' && (
                        <span className="text-fg-secondary text-xs ml-auto">{proInfo.mainAccount.rank}</span>
                      )}
                      <span className="text-fg-muted text-[10px] uppercase">{proInfo.mainAccount.region?.toUpperCase()}</span>
                    </div>
                  )}
                  {/* Smurf Accounts */}
                  {proInfo.smurfs?.slice(0, expandedSmurfs ? undefined : 5).map((smurf, i) => (
                    <div key={i} className="flex items-center gap-3 bg-surface-raised rounded p-3">
                      <div className="text-[10px] text-fg-muted font-bold uppercase tracking-wider w-10 shrink-0">Smurf</div>
                      <AppLink
                        href={withLang(`/player/${encodeURIComponent(smurf.name)}--${encodeURIComponent(smurf.tag)}?region=${smurf.region === 'kr' ? 'kr' : smurf.region === 'na' ? 'na1' : 'euw1'}`)}
                        className="text-fg-secondary hover:text-white text-sm transition-colors"
                      >
                        {smurf.name}<span className="text-fg-muted">#{smurf.tag}</span>
                      </AppLink>
                      {smurf.rank && smurf.rank !== 'Unknown' && smurf.rank !== 'Unranked' && (
                        <span className="text-fg-muted text-xs ml-auto">{smurf.rank}</span>
                      )}
                      <span className="text-fg-muted text-[10px] uppercase">{smurf.region?.toUpperCase()}</span>
                    </div>
                  ))}
                  {(proInfo.smurfs?.length || 0) > 5 && !expandedSmurfs && (
                    <button
                      onClick={() => setExpandedSmurfs(true)}
                      className="w-full text-center text-fg-muted hover:text-fg-secondary text-xs py-2 transition-colors"
                    >
                      + {(proInfo.smurfs?.length || 0) - 5} weitere Accounts anzeigen
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Market Value Breakdown */}
            {!listLoading && marketValue.rated && marketValue.breakdown.length > 0 && (
              <div className="bg-surface-base border border-border-subtle rounded p-4 sm:p-6 mb-4">
                <div className="text-fg-secondary text-xs uppercase tracking-widest mb-4">
                  {t('player.marketBreakdown')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
                  <div className="bg-surface-raised rounded p-3 text-center">
                    <div className="text-fg-secondary text-xs mb-1">{t('player.baseValue')} ({ranked ? formatRankedQueue(ranked) : '-'})</div>
                    <div className="text-white text-lg font-medium">
                      ${marketValue.baseValue.toLocaleString('de-DE')}
                    </div>
                  </div>
                  <div className="bg-surface-raised rounded p-3 text-center">
                    <div className="text-fg-secondary text-xs mb-1">{t('player.multiplier')}</div>
                    <div className={`text-lg font-medium ${marketValue.multiplier >= 1 ? 'text-green-400' : 'text-red-400'}`}>
                      x{marketValue.multiplier.toFixed(3)}
                    </div>
                  </div>
                  <div className="bg-surface-raised rounded p-3 text-center">
                    <div className="text-fg-secondary text-xs mb-1">{t('player.finalValue')}</div>
                    <div className="text-accent text-lg font-medium">{marketValue.formatted}</div>
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  {[...marketValue.breakdown]
                    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
                    .map((item: BreakdownItem, i: number) => (
                    <div key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 py-1.5 px-2 rounded hover:bg-surface-raised">
                      <div className="w-16 text-xs text-fg-muted">{translateMvCategory(t, item.category)}</div>
                      <div className="w-full sm:w-36 text-xs text-white">{translateStatLabel(t, item.label)}</div>
                      <div className="flex-1 h-2 bg-surface-raised rounded overflow-hidden min-w-[60px]">
                        {item.positive ? (
                          <div className="h-full bg-green-500/60 rounded" style={{ width: `${Math.min(Math.abs(item.impact) / 0.175 * 100, 100)}%` }} />
                        ) : (
                          <div className="h-full bg-red-500/60 rounded" style={{ width: `${Math.min(Math.abs(item.impact) / 0.175 * 100, 100)}%` }} />
                        )}
                      </div>
                      <div className={`w-14 text-xs font-medium text-right ${item.positive ? 'text-green-400' : 'text-red-400'}`}>
                        {item.positive ? '+' : ''}{(item.impact * 100).toFixed(1)}%
                      </div>
                      <div className="hidden sm:block w-36 text-xs text-fg-secondary text-right">{translateStatText(t, item.stat)}</div>
                    </div>
                  ))}
                </div>
                {marketValue.stats.gamesAnalyzed > 0 && (
                  <div className="mt-4 pt-3 border-t border-border-subtle grid grid-cols-3 sm:grid-cols-6 gap-2">
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">{t('player.games')}</div>
                      <div className="text-white text-sm">{marketValue.stats.gamesAnalyzed}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">Winrate</div>
                      <div className="text-white text-sm">{marketValue.stats.winrate.toFixed(1)}%</div>
                    </div>
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">KDA</div>
                      <div className="text-white text-sm">{marketValue.stats.kda.toFixed(2)}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">CS/Min</div>
                      <div className="text-white text-sm">{marketValue.stats.csPerMin.toFixed(1)}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">DMG/Min</div>
                      <div className="text-white text-sm">{marketValue.stats.damagePerMin.toFixed(0)}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-fg-secondary text-xs">Vision</div>
                      <div className="text-white text-sm">{marketValue.stats.visionScore.toFixed(1)}</div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Market Value History Chart */}
            {/* Erst nach der Rechnung: sonst fehlt der eben geschriebene Verlaufspunkt. */}
            {!listLoading && marketValue.rated && player?.summoner?.puuid && (
              <MarketValueChart puuid={player.summoner.puuid} currentValue={marketValue.value} />
            )}

            {/* AI Coach — einmal je Laden, nicht je Paket */}
            {!listLoading && riftMatches.length >= MIN_RIFT_GAMES && (
              <div className="mb-4">
                <AICoach
                  matches={riftMatches}
                  tier={player?.ranked?.find((r: any) => r.queueType === 'RANKED_SOLO_5x5')?.tier || player?.summoner?.tier || player?.tier}
                  role={recentOverview?.role}
                />
              </div>
            )}

            {/* 20 Stat Categories */}
            {(seasonMode || (!listLoading && recentOverview && recentOverview.categories && recentOverview.categories.length > 0)) && (
              <div className="bg-surface-base border border-border-subtle rounded p-3 sm:p-6 mb-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-fg-secondary text-xs uppercase tracking-widest">
                      {t('stats.title')}
                    </div>
                    {seasonMode ? (
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <select
                          value={seasonPeriod}
                          disabled={seasonLoading}
                          onChange={e => loadSeasonStats(player.summoner.puuid, e.target.value)}
                          aria-label={t('stats.period')}
                          className="bg-surface-raised border border-border-subtle rounded px-3 py-1.5 text-xs text-fg-secondary focus:outline-none focus:border-accent-a50"
                        >
                          {seasonStats.periods.map((p: any) => (
                            <option key={p.id} value={p.id}>{p.label}</option>
                          ))}
                        </select>
                        {coverageText && (
                          <span className="text-fg-muted text-xs">{coverageText}</span>
                        )}
                      </div>
                    ) : (
                      <div className="text-fg-muted text-xs mt-1 truncate">
                        {t('stats.subtitle')} {recentOverview.gamesAnalyzed} {t('stats.games')}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-fg-secondary text-xs">{t('stats.overallScore')}</div>
                    {shownOverview ? (
                      <div className="text-2xl font-medium" style={{
                        color: shownOverview.overallScore >= 70 ? '#4ade80' :
                               shownOverview.overallScore >= 50 ? '#c89b3c' :
                               shownOverview.overallScore >= 30 ? '#f59e0b' : '#ef4444'
                      }}>
                        {shownOverview.overallScore}
                      </div>
                    ) : (
                      <div className="text-2xl font-medium text-fg-muted">—</div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(shownOverview?.categories || []).map((cat: any) => (
                    <div
                      key={cat.id}
                      className="bg-surface-raised rounded p-3 cursor-pointer hover:bg-[#1a2540] transition-colors"
                      onClick={() => setExpandedCategory(expandedCategory === cat.id ? null : cat.id)}
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-lg w-7 text-center">{cat.icon}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-white text-sm font-medium truncate">{(() => { const k = `statCat.${cat.id}` as TranslationKey; const s = t(k); return s === k ? cat.name : s; })()}</span>
                            {cat.trend > 5 && <span className="text-green-400 text-xs">&#9650;</span>}
                            {cat.trend < -5 && <span className="text-red-400 text-xs">&#9660;</span>}
                          </div>
                          <div className="text-fg-faint text-xs truncate">{(() => {
                            // Vorlage statSum.<id> + Zahlen aus summaryVals; aeltere Antworten ohne summaryVals behalten den fertigen Satz.
                            const k = `statSum.${cat.id}` as TranslationKey; const s = t(k);
                            if (!Array.isArray(cat.summaryVals) || s === k) return lang === 'de' ? cat.summary : (cat.summaryEn ?? cat.summary);
                            return s.replace(/\{(\d+)\}/g, (m: string, i: string) => cat.summaryVals[Number(i)] ?? m);
                          })()}</div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <div className="w-16 h-2 bg-surface-base rounded overflow-hidden">
                            <div
                              className="h-full rounded transition-all"
                              style={{
                                width: `${cat.score}%`,
                                backgroundColor: cat.score >= 70 ? '#4ade80' :
                                                 cat.score >= 50 ? '#c89b3c' :
                                                 cat.score >= 30 ? '#f59e0b' : '#ef4444',
                              }}
                            />
                          </div>
                          <span className="text-white text-sm font-medium w-8 text-right">{cat.score}</span>
                        </div>
                      </div>

                      {/* Expanded: Premium detail stats */}
                      {expandedCategory === cat.id && (
                        <div className="mt-3 pt-3 border-t border-border-subtle">
                          {isPremium ? (
                            <div className="grid grid-cols-2 gap-2">
                              {cat.details.map((d: any, j: number) => (
                                <div key={j} className="flex justify-between items-baseline">
                                  <span className="text-fg-faint text-xs">{translateStatLabel(t, d.name)}</span>
                                  <span className="text-white text-xs font-medium">
                                    {typeof d.value === 'number' ? d.value.toLocaleString(numLocale) : d.value}{d.unit ? ` ${translateStatText(t, d.unit)}` : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="text-center py-2">
                              <div className="flex items-center justify-center gap-2 mb-2">
                                {cat.details.slice(0, 2).map((d: any, j: number) => (
                                  <span key={j} className="text-fg-faint text-xs">
                                    {translateStatLabel(t, d.name)}: <span className="text-white">{typeof d.value === 'number' ? d.value.toLocaleString(numLocale) : d.value}{d.unit ? ` ${translateStatText(t, d.unit)}` : ''}</span>
                                  </span>
                                ))}
                              </div>
                              {cat.details.length > 2 && (
                                <div className="relative">
                                  <div className="grid grid-cols-2 gap-1 opacity-20 blur-[2px] select-none pointer-events-none">
                                    {cat.details.slice(2, 6).map((d: any, j: number) => (
                                      <div key={j} className="flex justify-between">
                                        <span className="text-fg-faint text-xs">{translateStatLabel(t, d.name)}</span>
                                        <span className="text-white text-xs">***</span>
                                      </div>
                                    ))}
                                  </div>
                                  <div className="absolute inset-0 flex items-center justify-center">
                                    <span className="bg-accent-a10 border border-accent-a30 text-accent text-xs px-3 py-1 rounded-full">
                                      +{cat.details.length - 2} Stats — {t('stats.premiumBadge')}
                                    </span>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {!isPremium && (
                  <div className="mt-4 pt-3 border-t border-border-subtle text-center">
                    <div className="text-fg-faint text-xs mb-2">{t('stats.premiumHint')}</div>
                    <button className="bg-gradient-to-r from-accent to-[#a07830] text-black text-xs font-bold px-6 py-2 rounded hover:brightness-110 transition">
                      {t('stats.unlockDetails')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Radar Stats */}
            {(seasonMode || !listLoading) && shownOverview?.categories?.length >= 4 && (
              <RadarStats categories={shownOverview.categories} />
            )}

            {/* Champion Mastery */}
            {masteries.length > 0 && (
              <div className="bg-surface-base border border-border-subtle rounded p-3 sm:p-6 mb-4">
                <div className="text-fg-secondary text-xs uppercase tracking-widest mb-4">
                  Champion Mastery
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-3">
                  {masteries.slice(0, 5).map((m: any, i: number) => {
                    const champ = championMap[m.championId];
                    const champId = champ?.id || 'Unknown';
                    const champDisplayName = champ?.name || champId;
                    return (
                      <div key={i} className="bg-surface-raised rounded p-4 flex flex-col items-center gap-2">
                        <img
                          src={`https://ddragon.leagueoflegends.com/cdn/${ddVersion}/img/champion/${champId}.png`}
                          alt={champDisplayName}
                          className="w-12 h-12 rounded-full border-2 border-accent"
                        />
                        <div className="text-white text-sm font-medium">{champDisplayName}</div>
                        <div className="text-accent text-xs font-bold">Level {m.championLevel}</div>
                        <div className="text-fg-secondary text-xs">{t('player.masteryPoints').replace('{n}', (m.championPoints ?? 0).toLocaleString(numLocale))}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Live Game Detail */}
            {liveGame.inGame && liveGame.gameData && (
              <LiveGameDetail
                gameData={liveGame.gameData}
                ddVersion={ddVersion}
                championMap={championMap}
                region={region}
              />
            )}

            {/* Live-Spiel: Schluessel ohne Spectator-Recht vs. Riot gerade nicht erreichbar */}
            {liveGameUnavailable === 'feature' && !liveGame.inGame && (
              <ApiUnavailable />
            )}
            {liveGameUnavailable === 'down' && !liveGame.inGame && (
              <div className="mb-4">
                <ApiUnavailable compact badge={false} messageKey="error.temporarilyUnavailable" onRetry={retryLive} />
              </div>
            )}

            {/* Performance Charts */}
            {!listLoading && matches.length > 0 && (
              <PerformanceCharts matches={matches} ddVersion={ddVersion} />
            )}

            {/* Champion Breakdown */}
            {!listLoading && matches.length > 0 && (
              <ChampionBreakdown matches={matches} ddVersion={ddVersion} />
            )}

            {/* Erste Spielliste kommt noch: Platzhalter wie der Icon-Platz im Lade-Kopf */}
            {listLoading && matches.length === 0 && (
              <div className="bg-surface-base border border-border-subtle rounded p-3 sm:p-6 space-y-2">
                {[0, 1, 2].map(i => (
                  <div key={i} className="h-16 rounded bg-surface-overlay animate-pulse" />
                ))}
              </div>
            )}

            {/* Match History with Role Filter */}
            {matches.length > 0 && (
              <div className="bg-surface-base border border-border-subtle rounded p-3 sm:p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                  <div className="text-fg-secondary text-xs uppercase tracking-widest">
                    Match History ({t('player.lastGames')} {filteredMatches.length} {t('player.gamesLabel')})
                  </div>
                  {/* Role Filter */}
                  <div className="flex flex-wrap gap-1">
                    {availableRoles.map(r => (
                      <button
                        key={r}
                        onClick={() => setRoleFilter(r)}
                        className={`px-2.5 py-1 rounded text-xs transition-colors ${
                          roleFilter === r
                            ? 'bg-accent-a20 text-accent border border-accent-a30'
                            : 'text-fg-muted hover:text-fg-secondary'
                        }`}
                      >
                        {r === 'all' ? t('common.all') : roleLabels[r] || r}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  {filteredMatches.map((match, i) => (
                    <MatchDetail
                      key={match.matchId || i}
                      match={match}
                      ddVersion={ddVersion}
                      isExpanded={expandedMatch === i}
                      onToggle={() => setExpandedMatch(expandedMatch === i ? null : i)}
                      formatDuration={formatDuration}
                      timeAgo={timeAgo}
                      getQueueName={getQueueName}
                      roleLabels={roleLabels}
                    />
                  ))}
                </div>
                {matchesError && roleFilter === 'all' && (
                  <div className="mt-4 text-center text-fg-muted text-xs">
                    {matchesError === 'rate' ? t('player.rateLimited') : t('player.riotUnavailable')}
                  </div>
                )}
                {(hasMoreMatches || matchesError) && roleFilter === 'all' && (
                  <button
                    onClick={loadMoreMatches}
                    disabled={loadingMore || listLoading || (matchesError === 'rate' && retryCooldown)}
                    className="mt-4 w-full py-2.5 rounded bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a50 text-xs transition-colors disabled:opacity-50"
                  >
                    {loadingMore || listLoading ? t('common.loading') : matchesError ? t('error.retry') : t('player.loadMoreMatches')}
                  </button>
                )}
              </div>
            )}

            {/* Spielliste nicht ladbar (Riot-Ueberlast): Meldung + Erneut versuchen */}
            {matches.length === 0 && matchesError && (
              <div className="bg-surface-base border border-border-subtle rounded p-3 sm:p-6 text-center">
                <div className="text-fg-muted text-xs">
                  {matchesError === 'rate' ? t('player.rateLimited') : t('player.riotUnavailable')}
                </div>
                <button
                  onClick={loadMoreMatches}
                  disabled={loadingMore || (matchesError === 'rate' && retryCooldown)}
                  className="mt-4 w-full py-2.5 rounded bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a50 text-xs transition-colors disabled:opacity-50"
                >
                  {loadingMore ? t('common.loading') : t('error.retry')}
                </button>
              </div>
            )}
          </>
        )}

        {!player && !loading && (
          <div className="text-center text-fg-muted text-sm mt-12">
            {t('player.enterName')}
          </div>
        )}

        <Footer />
      </div>
    </main>
  );
}
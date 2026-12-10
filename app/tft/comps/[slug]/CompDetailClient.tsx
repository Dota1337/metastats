'use client';
import { useEffect, useRef, useState } from 'react';
import { withAlpha } from '../../../lib/color';
import { CURRENT_SET } from '../../../lib/current-set';
import { useSearchParams, usePathname } from 'next/navigation';
import { compDetailTarget } from '../../../lib/tft-comp-path';
import { compDetailKey, detailFiltersFrom, listQuery } from '../../../lib/tft-detail-filters';
import { DETAIL_DAYS, DETAIL_MIN_GAMES } from '../../../lib/snapshot-matrix';
import { FILTER_DEFAULTS, persistDays } from '../../../lib/tft-filters';
import type { CompDetailInitial } from '../../../lib/seo/comp-detail-data';
import dynamic from 'next/dynamic';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import { tierBucketFromParam, type TierBucket } from '../../../components/tft/TierFilter';
import EmptyData from '../../../components/tft/EmptyData';
import ApiUnavailable from '../../../components/ApiUnavailable';
import CompCard from '../../../components/tft/CompCard';
import { useI18n, type TranslationKey } from '../../../lib/i18n';
import { loadTftAssets, tftIconUrl, tftChampionTileUrl, findChampion, findItem, tftLabel, traitTierLabel, type TftAssetsBundle } from '../../../lib/tft-cdragon';
import CompBoardPanel, { type CompBoardParams } from '../../../components/tft/CompBoardPanel';
import VariantsSwitcher from '../../../components/tft/VariantsSwitcher';
import CompActiveTraits from '../../../components/tft/CompActiveTraits';
import CompLevelActiveTraits from '../../../components/tft/CompLevelActiveTraits';
import { GuideAugments, GuideTraitAugments, GuideCarouselPicks, GuideLevelPlan } from '../../../components/tft/CompGuide';
import CompJumpBar from '../../../components/tft/CompJumpBar';
import CompFlexUnits from '../../../components/tft/CompFlexUnits';
import { CompEndUnits, OutcomePlacement, OutcomeItems, OutcomeUnitEffect, OutcomeEndLevel, hasUnitEffect, hasItemsPerUnit } from '../../../components/tft/CompOutcome';
import CompDna, { hasCompDna } from '../../../components/tft/CompDna';
import { perfectShare, perfectStats, readPerfectMode, writePerfectMode, type CompPerfect } from '../../../lib/tft-comp-perfect';
import { computeActiveTraits } from '../../../lib/tft-active-traits';

// Recharts-Komponenten lazy via next/dynamic — sparen ~95 KB Bundle aus
// initial-Load der Detail-Page (perf-critic-Verdict 2026-06-21). Skeleton
// matched die Chart-Höhe damit kein Layout-Shift entsteht. ssr:false weil
// Recharts ResizeObserver braucht — kein Server-Render möglich.
const CompTrendChart = dynamic(() => import('../../../components/tft/CompTrendChart'), {
  ssr: false,
  loading: () => <ChartSkeleton height={220} className="mt-5 rounded-lg" />,
});
const CompEconChart = dynamic(() => import('../../../components/tft/CompEconChart'), {
  ssr: false,
  loading: () => <ChartSkeleton height={260} className="mt-5 rounded" />,
});
const CompDeathChart = dynamic(() => import('../../../components/tft/CompDeathChart'), {
  ssr: false,
  loading: () => <ChartSkeleton height={220} className="rounded" />,
});

function ChartSkeleton({ height, className = '' }: { height: number; className?: string }) {
  return (
    <div
      className={`bg-surface-base border border-border-subtle ${className}`}
      style={{ height }}
      aria-hidden="true"
    />
  );
}
import { formatStage } from '../../../lib/tft-stage';
import { aggregateComponents } from '../../../lib/tft-components';
import { compDefiningAugmentApiNameFromSlug, shownAugmentSlug } from '../../../lib/tft-comp-defining-augments';
import { dedupeByPrimaryCluster, primaryClusterKey, parseClusterKey } from '../../../lib/tft-cluster';
import { loadCompGuidesBundle, findCompGuide, guideStyleFromUnits, compAugmentSections } from '../../../lib/tft-comp-guides';
import { loadAugmentStages, type AugmentStagesOverride } from '../../../lib/tft-augment-stages';
import { descriptorTag } from '../../../lib/tft-comp-descriptor';
import { computeRoles, namedCarries, shownItems, componentCheckFromItems, sortUnitsByImportance } from '../../../lib/tft-comp-roles';
import { compPath } from '../../../lib/tft-comp-path';
import { TFT_HOME } from '../../../lib/games';
import { TFT_DEFAULT_BUCKET } from '../../../lib/tft-tier-bucket';
import { DayOptions, RankOptions, RegionOptions } from '../../../components/tft/StatsFilterBar';
import { tipAttrs, tipEnabled } from '../../../lib/tft-tip';
import UnitUnlockLock, { UnitLockFrame } from '../../../components/tft/UnitUnlockLock';
import UnitHeroBadge from '../../../components/tft/UnitHeroBadge';
import AppLink from '../../../components/AppLink';

// Sample-Validity-Gate: Cards unter dieser Games-Schwelle werden dezent
// grayed-out + Low-Sample-Badge bekommen (data-skeptic-Befund 2026-06-21:
// Section-Gate ≥2 Rows reicht NICHT — pro Card-Sample-Validität auch nötig
// damit der User Noise-Cards visuell unterscheidet von belastbaren).
const MIN_GAMES_PER_OUTCOME_CARD = 30;

// Endtag einer Detail-Antwort (volle Tage, filters.dataEnd) oder null.
function dataEndOf(filters: unknown): string | null {
  const v = (filters as { dataEnd?: unknown } | null | undefined)?.dataEnd;
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

// `initial`: Startdaten der Server-Huelle (page.tsx) — die Antwort, die
// /api/tft/comps fuer die Filter der Adresse gaebe, oder null (dann fragt die
// Seite wie bisher selbst). `routeKey`: interne Kennung der Adresse (page.tsx,
// lesbarer Name schon aufgeloest — Familien-Kennung oder Cluster-Kennung).
// `fallbackTitle`: Name der Comp fuer ein unsichtbares h1, solange die Kopfzone
// (CompCard, traegt das h1) fehlt — ohne Startdaten hatte das erste HTML sonst
// keine Ueberschrift (03.12.2026: bodyguard-yuumi). Es bleibt immer genau eines.
export default function TftCompDetailPage({ initial, routeKey, fallbackTitle = null }: {
  initial: CompDetailInitial | null; routeKey: string; fallbackTitle?: string | null;
}) {
  const { t, withLang, lang } = useI18n();
  const search = useSearchParams();
  const pathname = usePathname();
  // Region, Rang und Zeitraum aus der Adresse — dieselbe Funktion wie die
  // Startdaten (tft-detail-filters.ts), sonst passt deren Schluessel nie.
  // Zeitraum 1–7 wie in der Liste (Standard 3), damit Liste und Detail
  // dieselben Zahlen zeigen; die Auswahl auf der Seite bietet die
  // vorgerechneten Zeitraeume (DETAIL_DAYS, User 07.12.2026).
  const urlFilters = detailFiltersFrom(search);
  const [days, setDays] = useState<number>(urlFilters.days);
  const [region, setRegion] = useState<string>(urlFilters.region);
  const [bucket, setBucket] = useState<TierBucket>(urlFilters.bucket);
  // Variant-Mode: family (default — alle Sub-Cluster der Family aggregiert) oder
  // exact (Single-Sub-Cluster, ?variant=exact oder ?variant=<Kennung>). Wird
  // live aus searchParams gelesen, damit der Toggle im VariantsSwitcher ohne
  // Page-Reload reagiert; dieselbe Auslese wie die Startdaten (comp-detail-data.ts).
  // `slug` = Kennung, mit der die Seite /api/tft/comps fragt.
  const { apiSlug: slug, mode: variantMode } = compDetailTarget(routeKey, search.get('variant'));
  const dataKey = compDetailKey(slug, { region, bucket, days }, variantMode);

  // Adresse nachfuehren (teilbare Links). history.replaceState statt
  // router.replace: Next haelt useSearchParams synchron, rechnet die
  // Server-Seite (Startdaten) aber nicht bei jedem Rangwechsel neu. Nur bei
  // geaenderter Adresse — beim Aufruf stimmt sie schon.
  useEffect(() => {
    if (!pathname) return;
    const next = new URLSearchParams(search.toString());
    if (region === 'all') next.delete('region'); else next.set('region', region);
    if (bucket === TFT_DEFAULT_BUCKET) next.delete('bucket'); else next.set('bucket', bucket);
    if (days === FILTER_DEFAULTS.days) next.delete('days'); else next.set('days', String(days));
    const q = next.toString();
    const url = q ? `${pathname}?${q}` : pathname;
    if (window.location.pathname + window.location.search === url) return;
    // Sprungmarke (#abschnitt) behalten — sonst verliert ein geteilter Link sie
    // beim ersten Abgleich der Filter mit der URL.
    window.history.replaceState(null, '', url + window.location.hash);
  }, [region, bucket, days, pathname, search]);

  // Startdaten nur, wenn sie zu dieser Adresse gehoeren (Zurueck-Knopf nach
  // einem Rangwechsel: die Huelle kann aeltere Startdaten mitbringen).
  const [start] = useState(() => (initial && initial.key === dataKey ? initial : null));
  // Endtag der gezeigten Seite (volle Tage). Folgeabfragen — genaue Ansicht,
  // Varianten, Brett, Tageskurve, Pro-Vergleich — haengen ihn als &end= an und
  // rechnen so ueber dieselben Tage, auch wenn der Server inzwischen einen
  // neueren Endtag kennt. Ref fuer die Abruf-Effekte, State fuers Rendern.
  const [pageEnd, setPageEnd] = useState<string | null>(() => dataEndOf(start?.detail.filters));
  const pageEndRef = useRef<string | null>(pageEnd);
  const [comp, setComp] = useState<any | null | undefined>(() => (start ? start.detail.comp ?? null : undefined));
  // Filterstand, zu dem `comp` geladen wurde. Beim Filterwechsel bleibt die alte
  // Comp stehen, bis die neue da ist — das Aufstellungsbrett fragt mit diesem
  // Stand ab, nie mit neuen Filtern und alten Carries (perf-critic 2026-10-10),
  // und bleibt dabei stehen statt kurz zu verschwinden.
  const [compFilters, setCompFilters] = useState<{ slug: string; region: string; bucket: string; days: number } | null>(
    () => (start ? { slug, region, bucket, days } : null));
  const [proComp, setProComp] = useState<any | null>(null);
  // Schalter „Alle Spiele | Perfekt getroffen“ (Comp-Katalog Phase 3). Erst
  // nach dem ersten Zeichnen aus dem Tab-Speicher, sonst wiche der Browser
  // von der Server-Seite ab.
  const [perfectMode, setPerfectMode] = useState(false);
  useEffect(() => { setPerfectMode(readPerfectMode()); }, []);
  // Drei Zustaende statt boolean: 'empty' heisst "es gibt wirklich keine Daten",
  // 'error' heisst "die Antwort ist ausgeblieben" (RPC-Timeout, 5xx). Vorher
  // wurde beides zu hasData:false und die Seite behauptete "Keine Daten",
  // obwohl der Datensatz existiert.
  const [dataState, setDataState] = useState<'loading' | 'ok' | 'empty' | 'error'>(
    () => (start ? (start.detail.hasData ? 'ok' : 'empty') : 'loading'));
  const [reloadKey, setReloadKey] = useState(0);
  // Ausschnitt der Startdaten, bis das volle Bundle da ist.
  const [assets, setAssets] = useState<TftAssetsBundle | null>(() => start?.assets ?? null);
  // Schluessel der gezeigten Comp: gleich → kein Abruf. Geladene Staende je
  // Schluessel, Startdaten zaehlen mit: zurueck auf einen schon gezeigten Rang
  // → keine neue Abfrage, und nicht die Kopie der API, die bis zu 6 h aelter
  // sein kann als die Startdaten (Zahlen sprangen).
  type Loaded = { hasData: boolean; comp: unknown; filters: { slug: string; region: string; bucket: string; days: number } };
  const shownKey = useRef<string | null>(start ? start.key : null);
  const loaded = useRef(new Map<string, Loaded>(
    start ? [[start.key, { hasData: !!start.detail.hasData, comp: start.detail.comp ?? null, filters: { slug, region, bucket, days } }]] : []));
  // Rang- und Regionswechsel: schon geladene Staende gleich beim Klick zeigen;
  // fuer den Rest fragt der Effekt unten.
  const showLoaded = (k: string) => {
    const v = loaded.current.get(k);
    if (!v || shownKey.current === k) return;
    shownKey.current = k;
    setDataState(v.hasData ? 'ok' : 'empty');
    setComp(v.comp);
    setCompFilters(v.filters);
  };
  const selectBucket = (next: TierBucket) => {
    showLoaded(compDetailKey(slug, { region, bucket: next, days }, variantMode));
    setBucket(next);
  };
  const selectRegion = (next: string) => {
    showLoaded(compDetailKey(slug, { region: next, bucket, days }, variantMode));
    setRegion(next);
  };
  // Zeitraum: wie Rang und Region, dazu in den gemeinsamen Filter-Speicher —
  // „← Comps“ fuehrt bei „Alle Raenge“ ohne Parameter zur Liste, die dann den
  // gespeicherten Zeitraum nimmt. Nur beim Klick, nie beim Oeffnen eines Links.
  const selectDays = (next: number) => {
    showLoaded(compDetailKey(slug, { region, bucket, days: next }, variantMode));
    setDays(next);
    persistDays(next);
  };
  // Vorgerechnete Zeitraeume; kommt die Seite mit einem anderen (Listen-Link
  // mit days=5), steht er zusaetzlich drin, sonst zeigte die Auswahl falsch an.
  const dayChoices: number[] = (DETAIL_DAYS as readonly number[]).includes(days)
    ? [...DETAIL_DAYS] : [...DETAIL_DAYS, days].sort((a, b) => a - b);
  const [compGuidesBundle, setCompGuidesBundle] = useState<Awaited<ReturnType<typeof loadCompGuidesBundle>> | null>(null);
  const [trendDays, setTrendDays] = useState<14 | 30>(14);
  const [trendPoints, setTrendPoints] = useState<Array<{
    day: string; games: number; avgPlacement: number | null; top4Rate: number | null; top1Rate: number | null; patch?: string | null;
  }>>([]);

  // Das volle Bundle ersetzt den Ausschnitt der Startdaten; scheitert der
  // Abruf, bleibt der Ausschnitt stehen.
  useEffect(() => { loadTftAssets().then(b => { if (b) setAssets(b); }); }, []);
  useEffect(() => { loadCompGuidesBundle().then(setCompGuidesBundle); }, []);
  // Stages der Augments (undefined = laedt, null = fehlgeschlagen). Die
  // Augments erscheinen erst danach: ohne sie stuenden Trait-Augments kurz in
  // den Reihen und sprangen dann in die Trait-Zeile (compAugmentSections).
  const [augStages, setAugStages] = useState<AugmentStagesOverride | null | undefined>(undefined);
  useEffect(() => { loadAugmentStages().then(setAugStages); }, []);

  // Trend fragt mit einer echten Cluster-Kennung (Familien-Kennungen kennt die
  // Trend-RPC nicht) — der gezeigten Comp, also erst nach dem Laden.
  const trendSlug = typeof comp?.clusterKey === 'string' ? comp.clusterKey : null;
  useEffect(() => {
    if (!trendSlug) return;
    let cancelled = false;
    const familySlugs = variantMode === 'family' && comp?.aliasedFromFamily?.mergedFrom?.length > 1
      ? `&familySlugs=${[...comp.aliasedFromFamily.mergedFrom].sort().map((s: string) => encodeURIComponent(s)).join(',')}`
      : '';
    const endQ = pageEnd ? `&end=${pageEnd}` : '';
    fetch(`/api/tft/comps/trend?slug=${encodeURIComponent(trendSlug)}&region=${region}&bucket=${bucket}&days=${trendDays}&variant=${variantMode}${familySlugs}${endQ}`)
      .then(r => r.ok ? r.json() : { points: [] })
      .then(d => { if (!cancelled) setTrendPoints(d.points || []); })
      .catch(() => { if (!cancelled) setTrendPoints([]); });
    return () => { cancelled = true; };
  }, [trendSlug, region, bucket, trendDays, variantMode, comp, pageEnd]);

  useEffect(() => {
    // Schon geladene Staende zeigt showLoaded beim Klick. Ein Fehlschlag wird
    // nicht gemerkt (Schluessel null): „Erneut versuchen" und der naechste
    // Wechsel auf diesen Stand fragen neu.
    if (shownKey.current === dataKey) return;
    // Wechsel ueber die Adresse (Varianten-Knopf, Zurueck/Vor): schon
    // geladene Staende ohne neue Abfrage zeigen.
    const known = loaded.current.get(dataKey);
    if (known) {
      shownKey.current = dataKey;
      setDataState(known.hasData ? 'ok' : 'empty');
      setComp(known.comp);
      setCompFilters(known.filters);
      return;
    }
    // cancelled-Guard vor JEDEM Setter: der Detail-RPC laeuft je nach Bucket
    // zwischen 0,1 s (Snapshot) und ~19 s (live). Ohne Guard ueberschreibt die
    // spaete Antwort des alten Buckets den bereits geladenen neuen.
    let cancelled = false;
    setDataState('loading');
    // Schwelle = DETAIL_MIN_GAMES, sonst greift kein vorgerechneter Stand.
    const endQ = pageEndRef.current ? `&end=${pageEndRef.current}` : '';
    fetch(`/api/tft/comps?region=${region}&bucket=${bucket}&slug=${encodeURIComponent(slug)}&days=${days}&minGames=${DETAIL_MIN_GAMES}&variant=${variantMode}${endQ}`)
      .then(r => { if (!r.ok) throw new Error(`comps ${r.status}`); return r.json(); })
      .then(normal => {
        if (cancelled) return;
        const end = dataEndOf(normal.filters);
        if (end && end !== pageEndRef.current) {
          pageEndRef.current = end;
          setPageEnd(end);
        }
        const v: Loaded = { hasData: !!normal.hasData, comp: normal.comp || null, filters: { slug, region, bucket, days } };
        loaded.current.set(dataKey, v);
        shownKey.current = dataKey;
        setDataState(v.hasData ? 'ok' : 'empty');
        setComp(v.comp);
        setCompFilters(v.filters);
      })
      .catch(() => {
        if (cancelled) return;
        shownKey.current = null;
        setDataState('error');
        setComp(null);
      });
    return () => { cancelled = true; };
  }, [dataKey, bucket, slug, region, days, variantMode, reloadKey]);

  // Pro-Vergleich: nie vorgerechnet und unabhaengig von Rang und Region —
  // eigener Abruf, damit ein Rangwechsel ihn nicht neu anstoesst.
  useEffect(() => {
    let cancelled = false;
    const endQ = pageEndRef.current ? `&end=${pageEndRef.current}` : '';
    fetch(`/api/tft/comps?region=all&bucket=pro_pool&slug=${encodeURIComponent(slug)}&days=${days}&minGames=5&variant=${variantMode}&lean=pro${endQ}`)
      .then(r => r.ok ? r.json() : { comp: null })
      .catch(() => ({ comp: null }))
      .then(pro => { if (!cancelled) setProComp(pro.comp || null); });
    return () => { cancelled = true; };
  }, [slug, days, variantMode]);

  // Patch-Drop-Erkennung im Trend: wenn die Reihe einen Patch-Wechsel enthält,
  // setze eine ReferenceLine an dem Tag wo der Wechsel passiert. Visualisiert
  // dem User dass ein Knick in der Trend-Kurve aus Pre-Patch-Daten kommt und
  // KEINE echte Comp-Schwankung ist (data-skeptic-Verdict 2026-06-21).
  const patchBoundary = (() => {
    if (!trendPoints || trendPoints.length < 2) return null;
    let prev: string | null | undefined = null;
    for (const p of trendPoints) {
      const cur = (p as any).patch;
      if (prev != null && cur != null && cur !== prev) {
        return { day: p.day, patch: cur };
      }
      if (cur != null) prev = cur;
    }
    return null;
  })();

  // Carries an den Items erkannt (tft-comp-roles), wie Liste und Kopfzeile —
  // der Key-Carry lag bei Zwei-Carry-Comps oft auf der falschen Unit.
  const compIsComponent = componentCheckFromItems(assets?.items);
  const compRoles = comp
    ? computeRoles(comp.typicalUnits, comp.games, { set: assets?.set, isComponent: compIsComponent, keyCarry: parseClusterKey(comp.clusterKey)?.carry })
    : null;
  const namedCompCarries: string[] = compRoles ? namedCarries(compRoles, parseClusterKey(comp.clusterKey)?.carry) : [];
  const leadCarry: string | null = namedCompCarries[0] || null;

  // Guide (MetaTFT) zur Comp: Augments, Early Game, Carousel-Picks, Levelplan.
  // Die Teile stehen seit 2026-10-10 an verschiedenen Orten der Seite.
  const guideParts = comp ? parseClusterKey(comp.clusterKey) : null;
  const guideMatch = comp && guideParts
    ? findCompGuide(compGuidesBundle, { trait: guideParts.trait, carry: guideParts.carry },
        (comp.typicalUnits || []).map((u: { characterId: string }) => u.characterId), namedCompCarries,
        guideStyleFromUnits(guideParts.carry, comp.typicalUnits))
    : null;
  const guide = guideMatch?.guide ?? null;

  // Aufstellungsbrett oben (wie Liste und App, /api/tft/comps/board). Dieselbe
  // MetaTFT-Comp wie Augments, Early Game und Levelplan der Seite — sonst
  // stammten Brett und Levelplan aus verschiedenen Comps. Erst abfragen, wenn
  // die Anleitungen geladen sind (sonst zwei Abrufe: erst ohne, dann mit Guide),
  // und immer mit dem Filterstand, zu dem `comp` gehoert.
  const boardParams: CompBoardParams | null = comp && compRoles && compGuidesBundle && compFilters
    ? {
        slug: compFilters.slug, patch: 'current', bucket: compFilters.bucket, days: compFilters.days, region: compFilters.region,
        carries: [...new Set([...compRoles.carries, ...(compRoles.itemCarriers || [])])].filter(Boolean).slice(0, 6),
        // Wie CompRow: ohne Anleitungs-Datei ordnet die Route selbst zu.
        guide: compGuidesBundle.bundle ? guideMatch?.slug ?? null : undefined,
        // Fruehe Boards der Anleitung als Reiter „Aufbau“ (frueher eigene Box).
        early: true,
        end: pageEnd,
      }
    : null;
  const hasOutcomeItems: boolean = hasItemsPerUnit(comp?.outcome);
  // Gleiche Bedingung wie der Level-Board-Block „In der Runde".
  const hasLiveBoards: boolean = Array.isArray(comp?.levelOutcome) && comp.levelOutcome.length >= 2
    && (comp.levelOutcome as { games: number }[]).some(x => x.games > 0);
  // Drei Spalten ab 1600 px (User 2026-10-10: „links und rechts noch Platz“):
  // Unit-Wirkung neben den Items, Seite bis 1920 breit. Nur wenn die Unit-
  // Wirkung etwas zeigt — sonst bliebe die dritte Spalte leer. Darunter passt
  // sie nicht daneben (gemessen: Item-Tabelle braucht ~580 px, Unit-Wirkung
  // ~430, Positionierung ~420) und bleibt in der Detail-Analyse.
  const wide: boolean = hasUnitEffect(comp?.outcome);
  // Varianten-Umschalter oben in der Items-Box (User 18.10.2026: er aendert
  // Units, Items usw. — vorher stand er unter diesen Werten). Ohne Items-Box
  // an seinem alten Platz, sonst fehlte der Rueckweg „Alle“.
  const hasItemsBox: boolean = hasOutcomeItems || (comp?.carryItems?.length ?? 0) > 0;
  // Nur mit bewerteten Spielen (Katalog-Tage im Fenster), sonst kein Schalter.
  const perfect: CompPerfect | null = comp?.perfect ?? null;
  const hasPerfect = !!perfect && perfect.base > 0;
  const perfectOn = perfectMode && hasPerfect;
  const share = perfectShare(perfect);
  const choosePerfect = (on: boolean) => { setPerfectMode(on); writePerfectMode(on); };
  const variantsSwitcher = (bare: boolean) => comp ? (
    <>
      <VariantsSwitcher
        clusterKey={comp.clusterKey}
        region={region}
        bucket={bucket}
        days={days}
        patch={null}
        assets={assets}
        familyMergeActive={variantMode === 'family'}
        // switchFamilies: auch die genaue Ansicht nennt alle
        // zusammengelegten Familien, sonst schrumpft die Knopfreihe
        // nach dem Klick (mergedFamilies ist dort nur die eigene).
        families={comp?.switchFamilies ?? comp?.mergedFamilies ?? null}
        variants={comp?.variants ?? null}
        activeKey={variantMode === 'exact' ? slug : null}
        end={pageEnd}
        bare={bare}
        perfectMode={perfectOn}
      />
      {!perfectOn && <CompEndUnits units={comp.unitOutcomes} assets={assets} bare={bare} t={t} />}
    </>
  ) : null;
  // Detail-Analyse bei drei Spalten: die Boxen ohne Unit-Wirkung nebeneinander,
  // so viele Spalten wie Boxen (keine leere Spalte). Gleiche Bedingungen wie
  // die Boxen unten. Die Comp-DNA zaehlt nicht: ab 1440 px steht sie im Kopf.
  const analysisCount = comp ? [
    !!(comp.deathStory && comp.roundHistogram && comp.roundHistogram.length > 0),
    !!(comp.counters && ((comp.counters.beats?.length ?? 0) + (comp.counters.losesTo?.length ?? 0)) > 0),
  ].filter(Boolean).length : 0;
  const analysisWideCols = analysisCount >= 3
    ? 'min-[100rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)]'
    : analysisCount === 2 ? 'min-[100rem]:grid-cols-2' : 'min-[100rem]:grid-cols-1';

  // Carry-Star-Outcome — Reroll-Entscheidung Stage 3-5/3-6. Wird zweimal
  // gerendert: am Handy oben ueber den Spalten, am PC oben in der rechten Spalte.
  const carryStarBox = comp && comp.carryStarOutcome && comp.carryStarOutcome.length >= 2 ? (() => {
    const rows = comp.carryStarOutcome as { star: number; games: number; avgPlacement: number; top4Rate: number; top1Rate: number }[];
    if (rows.reduce((s, x) => s + x.games, 0) === 0) return null;
    return (
      <OutcomeRowsBox
        title={t('tft.comp.carryStarOutcome')}
        t={t}
        rows={rows.map((row) => ({
          key: row.star,
          label: '★'.repeat(row.star),
          labelClass: 'text-base font-medium',
          // Star-Color: 1=grau, 2=gold, 3=prismatic, 4=chromatic
          // (Set-14-Mechanik: Sona Command Mods + Aurelion Sol Quest Rewards)
          color: row.star === 4 ? '#e75480'
            : row.star === 3 ? '#c39bff'
            : row.star === 2 ? '#e0c75a'
            : '#9ab0bf',
          games: row.games,
          avgPlacement: row.avgPlacement,
          top4Rate: row.top4Rate,
          top1Rate: row.top1Rate,
        }))}
      />
    );
  })() : null;

  // Bauteil-Prioritaet aus den Carry-Items plus die Carousel-Picks der ersten
  // Runde und die empfohlenen Augments aus dem Guide — frueher drei Boxen
  // (User 2026-10-10: zusammenlegen). Antwortet: „was greife ich frueh?"
  // Rechts daneben die aktiven Synergien untereinander (User 2026-10-10), ab
  // 1440 px. Gemessen: eine Synergie-Zeile braucht 235–291 px (EN–FR), die
  // Augment-Reihe 344 px — die Liste bekommt ihre volle Breite, hoechstens
  // 18.5rem (sonst wuerde eine aufgeklappte Synergie sie verbreitern; keine
  // abgeschnittenen Namen), links bricht notfalls ein Augment um. Schmaler
  // stehen die Synergien als Kacheln unter den Augments. Bei drei
  // Spalten steht die Liste genau ueber der Unit-Wirkung (Subgrid).
  const componentsBox = comp ? (() => {
    const components = comp.carryItems && comp.carryItems.length > 0 && assets
      ? aggregateComponents(comp.carryItems, assets, 6)
      : [];
    const picks = guide && guide.carousel.length > 0 ? guide : null;
    const augSections = guide && augStages !== undefined
      ? compAugmentSections(guide, assets, augStages?.stages ?? null)
      : null;
    const augRows = augSections?.rarityRows ?? [];
    const traitAugs = augSections?.traitAugments ?? [];
    const hasAugs = augRows.length > 0 || traitAugs.length > 0;
    const hasTraits = computeActiveTraits(comp.typicalUnits, comp.clusterKey, assets).length > 0;
    const traitProps = { typicalUnits: comp.typicalUnits, clusterKey: comp.clusterKey, assets, bucket };
    const span = wide ? 'min-[100rem]:col-span-2 min-[100rem]:row-start-1' : '';
    if (components.length === 0 && !picks && !hasAugs) {
      return hasTraits ? <div className={span}><CompActiveTraits {...traitProps} variant="list" /></div> : null;
    }
    return (
      <section className={`mt-5 bg-surface-base border border-border-subtle rounded p-4 ${span} ${hasTraits
        ? `min-[90rem]:grid min-[90rem]:grid-cols-[minmax(0,1fr)_fit-content(18.5rem)] min-[90rem]:gap-x-5 ${wide ? 'min-[100rem]:grid-cols-subgrid min-[100rem]:gap-x-6' : ''}`
        : ''}`}>
        <div className="min-w-0">
          <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.componentPriority')}</h2>
          {components.length > 0 && assets && (
            <div className="flex flex-wrap gap-2">
              {components.map((c, i) => {
                const meta = assets.items[c.component];
                const url = tftIconUrl(assets, meta?.icon);
                const pct = (c.weight * 100).toFixed(0);
                const fromItemsTitle = c.fromItems
                  .slice(0, 4)
                  .map(it => tftLabel(assets.items[it], lang) || it.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?(?:Item_)?/, ''))
                  .join(' · ');
                return (
                  <AppLink
                    key={c.component}
                    href={withLang(`/tft/items/${encodeURIComponent(c.component)}?bucket=${bucket}`)}
                    {...tipAttrs('item', c.component, { title: `${tftLabel(meta, lang) || c.component} — ${t('tft.comp.componentInItems')}: ${fromItemsTitle}` })}
                    className="flex flex-col items-center w-12 hover:scale-105 transition-transform"
                  >
                    <div className="relative">
                      {url ? (
                        <img src={url} alt={tftLabel(meta, lang) || ''} className="w-8 h-8 rounded border-2" style={{ borderColor: i === 0 ? '#e0c75a' : 'var(--border-subtle)' }} />
                      ) : (
                        <div className="w-8 h-8 rounded bg-surface-overlay" />
                      )}
                      {i === 0 && (
                        <span className="absolute -top-1 -right-1 text-[9px] bg-[#e0c75a] text-surface-base px-1 rounded font-bold">1</span>
                      )}
                    </div>
                    <div className="text-white text-[11px] mt-1 truncate max-w-full">
                      {/* Kurzname (letztes Wort) nur auf Englisch, sonst der volle Name. */}
                      {(lang === 'en' ? meta?.name?.split(' ').pop() : tftLabel(meta, lang)) || c.component.split('_').pop()}
                    </div>
                    <div className="w-full h-1 bg-surface-overlay rounded mt-1 overflow-hidden">
                      <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="text-fg-secondary text-[11px] tabular-nums">{pct}%</div>
                  </AppLink>
                );
              })}
            </div>
          )}
          {picks && (
            <div className={components.length > 0 ? 'mt-4' : ''}>
              <div className="text-fg-muted text-[11px] uppercase tracking-widest mb-2">{t('tft.comp.carousel')}</div>
              <GuideCarouselPicks guide={picks} assets={assets} />
            </div>
          )}
          {hasAugs && (
            <div id="cj-augments" data-jump="augments" className={`scroll-mt-16 ${components.length > 0 || picks ? 'mt-4' : ''}`}>
              {traitAugs.length > 0 && (
                <>
                  <div className="text-fg-muted text-[11px] uppercase tracking-widest mb-2">{t('tft.comp.augments.trait')}</div>
                  <GuideTraitAugments augments={traitAugs} assets={assets} stages={augStages ?? null} />
                </>
              )}
              {augRows.length > 0 && (
                <div className={traitAugs.length > 0 ? 'mt-4' : ''}>
                  <div className="text-fg-muted text-[11px] uppercase tracking-widest mb-2">{t('tft.comp.augments')}</div>
                  <GuideAugments rows={augRows} assets={assets} stages={augStages ?? null} />
                </div>
              )}
            </div>
          )}
          {hasTraits && (
            <div className="mt-4 min-[90rem]:hidden">
              <div className="text-fg-muted text-[11px] uppercase tracking-widest mb-2">{t('tft.comp.activeTraits')}</div>
              <CompActiveTraits {...traitProps} bare />
            </div>
          )}
        </div>
        {hasTraits && (
          <div className="hidden min-[90rem]:block min-w-0">
            <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.activeTraits')}</h2>
            <CompActiveTraits {...traitProps} variant="list" bare />
          </div>
        )}
      </section>
    );
  })() : null;

  // Leveln in einer Box (User 2026-10-10: vorher vier Boxen) — Levelplan aus dem
  // Guide, Kennzahlen, Endlevel der Boards in Stage 5, Level-ROI (offen).
  const levelingBox = comp ? (() => {
    const lt = (comp.levelingTempo || []) as { level: number; share: number | null; avgLastRound: number | null; games: number }[];
    const validLt = lt.filter(p => p.share != null && p.games >= 10);
    const capLevel = validLt.length > 0
      ? validLt.reduce((b, p) => (p.share ?? 0) > (b.share ?? 0) ? p : b)
      : null;
    const parts = parseClusterKey(comp.clusterKey);
    const carryChamp = leadCarry && assets ? assets.champions[leadCarry] : null;
    const tag = descriptorTag({
      avgLevel: comp.avgLevel,
      top1Rate: comp.top1Rate,
      top4Rate: comp.top4Rate,
      carryCost: carryChamp?.cost,
      carryStar: parts?.carryStar,
    });
    const hasStats = comp.avgLevel != null || comp.avgLastRound != null || lt.length >= 2;
    const roiData = lt.length >= 2
      ? validLt.map(p => ({
          label: `Lvl ${p.level}`,
          share: Math.round((p.share || 0) * 100),
          avgRound: p.avgLastRound,
          avgStage: p.avgLastRound != null ? formatStage(p.avgLastRound) : '—',
        }))
      : [];
    const hasEndLevel = (comp.outcome?.levelsStage5?.length ?? 0) >= 2;
    if (!hasStats && !hasEndLevel && !guide && roiData.length === 0) return null;
    return (
      <section id="cj-leveling" data-jump="leveling" className="mt-5 scroll-mt-16 bg-surface-base border border-border-subtle rounded p-4">
        <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.leveling')}</h2>
        <div className="space-y-4">
          {guide && <GuideLevelPlan guide={guide} />}
          {hasStats && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
              <Stat label={t('tft.comp.avgLevel')} value={comp.avgLevel != null ? comp.avgLevel.toFixed(1) : '—'} />
              <Stat label={t('tft.comp.avgLastRound')} value={comp.avgLastRound != null ? formatStage(comp.avgLastRound) : '—'} />
              <Stat label={t('tft.comp.tempo')} value={tag?.label ?? '—'} />
              {capLevel && (
                <Stat label={t('tft.comp.capLevel')} value={`Lvl ${capLevel.level}`} />
              )}
              {capLevel?.avgLastRound != null && (
                <Stat label={t('tft.comp.capReach')} value={formatStage(capLevel.avgLastRound)} />
              )}
              {comp.avgGoldLeft != null && (
                <Stat label={t('tft.avgGoldLeft')} value={comp.avgGoldLeft.toFixed(1)} />
              )}
            </div>
          )}
          {comp.outcome && <OutcomeEndLevel outcome={comp.outcome} t={t} bare />}
          {roiData.length > 0 && <RoiDetails chartData={roiData} label={t('tft.comp.econRoi')} />}
        </div>
      </section>
    );
  })() : null;

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="comps" />
      {/* wide: Rand waechst bis 3 cm (auf 1920 px / 53–54 cm ≈ 108 px, User
          2026-10-10), aber nur so weit, dass 1552 px Inhalt fuer die drei
          Spalten bleiben (Unit-Wirkung ≥ 460, Items ≥ 580). Prozent statt vw,
          damit die Scrollleiste nicht mitzaehlt. */}
      <div className={`max-w-[1400px] ${wide ? 'min-[100rem]:max-w-[1920px] min-[100rem]:px-[clamp(1.5rem,calc((100%_-_1552px)_/_2),108px)]' : ''} mx-auto px-4 sm:px-6 py-6`}>
        {/* Eine Kopfzeile (User 07.12.2026): links Rueckweg, Vergleich und die
            Filter (Rang als Auswahlfeld wie in der Liste, sonst passt die Zeile
            bei 1440 px nicht), rechts Anteil + „Alle Spiele | Perfekt getroffen“.
            Anteil und Umschalter brechen nur gemeinsam um. */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <AppLink href={withLang(`${TFT_HOME}${listQuery({ region, bucket, days })}`)} className="mr-2 inline-flex items-center py-1.5 text-accent text-sm font-bold hover:underline">← {t('nav.comps')}</AppLink>
          <AppLink
            href={withLang(`/tft/comps?compareA=${encodeURIComponent(trendSlug ?? slug)}`)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a50 text-xs transition-colors"
            title={t('tft.compare.fromDetail')}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
            <span className="hidden sm:inline">{t('tft.compare.fromDetail')}</span>
          </AppLink>
          <select
            value={bucket}
            onChange={e => selectBucket(tierBucketFromParam(e.target.value))}
            className="bg-surface-raised border border-border-subtle rounded text-white text-xs px-2 py-1.5"
            aria-label={t('tft.filter.bucket')}
          >
            <RankOptions />
          </select>
          <select
            value={region}
            onChange={e => selectRegion(e.target.value)}
            className="bg-surface-raised border border-border-subtle rounded text-white text-xs px-2 py-1.5"
            aria-label={t('tft.filter.region')}
          >
            <RegionOptions />
          </select>
          <select
            value={String(days)}
            onChange={e => selectDays(Number(e.target.value))}
            className="bg-surface-raised border border-border-subtle rounded text-white text-xs px-2 py-1.5"
            aria-label={t('tft.filter.days')}
          >
            <DayOptions values={dayChoices} />
          </select>
          {comp && hasPerfect && (
            <div className="ml-auto flex items-center gap-2">
              {share != null && (
                <span className="text-xs text-fg-muted tabular-nums">
                  {t('tft.comp.perfect.share').replace('{n}', String(Math.round(share * 100)))}
                </span>
              )}
              <div className="flex gap-1 bg-surface-raised border border-border-subtle rounded p-0.5" role="group" aria-label={t('tft.comp.perfect.aria')}>
                {[false, true].map(on => (
                  <button
                    key={on ? 'perfect' : 'all'}
                    type="button"
                    aria-pressed={perfectOn === on}
                    onClick={() => choosePerfect(on)}
                    className={`px-2.5 py-0.5 text-xs rounded ${
                      perfectOn === on
                        ? 'bg-accent-fill text-white'
                        : 'text-fg-secondary hover:text-white'
                    }`}
                  >
                    {t(on ? 'tft.comp.perfect.on' : 'tft.comp.perfect.all')}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {!comp && fallbackTitle && <h1 className="sr-only">{fallbackTitle}</h1>}
        {dataState === 'empty' && <EmptyData />}
        {dataState === 'error' && (
          <ApiUnavailable
            messageKey="error.temporarilyUnavailable"
            onRetry={() => setReloadKey(k => k + 1)}
          />
        )}
        {comp === null && dataState === 'ok' && (
          <div className="text-fg-secondary text-center py-8">{t('tft.comp.notFound')}</div>
        )}

        {comp && (
          <div id="cj-root">
            {/* ═══════════════════════════════════════════════════════════
                Kopf, volle Breite: Name + Board mit Core/Flex (CompCard).
                Direkt darunter das Wichtigste wie in der App (User
                2026-10-10, „Positionen, Itemization etc. weiter nach oben"):
                links Aufstellung + Leveln, rechts Bauteile (mit Synergien)
                und Items; am Handy Aufstellung, Bauteile, Items, Leveln. Die
                Varianten stehen oben in der Items-Box (User 18.10.2026), ohne
                Items-Box hier. Dann zwei Spalten (Variante D): links „In der Runde",
                rechts „Strategie" mit 3★-Ergebnis oben, danach die Analyse.
                Am Handy erst links, dann rechts — das 3★-Ergebnis steht dort
                deshalb zusaetzlich vor dem Raster.
                ═══════════════════════════════════════════════════════════ */}
            <CompCard
              comp={comp}
              assets={assets}
              dna={hasCompDna(comp) ? <CompDna comp={comp} variant="header" /> : undefined}
              stats={perfectOn ? perfectStats(perfect) : null}
              nameSuffix={variantMode === 'family' ? start?.nameSuffix ?? null : null}
            />

            <CompJumpBar rootId="cj-root" />

            {/* Unterkanten buendig (User 2026-10-10, „beide Boxen
                abschliessen"): die letzte Box jeder Spalte waechst bis zur
                gemeinsamen Unterkante. Ab 1600 px (wide) drei Spalten:
                #cj-items ueber Spalte 2–3 als Subgrid — Bauteil-Box ueber
                beiden, darunter Items | Unit-Wirkung. Kein `hidden`/`contents`
                auf Elementen mit id/data-jump (Sprungleiste, geteilte Links).
                Items je Unit und Unit-Wirkung fuellen den Platz bis zur
                Unterkante selbst mit Zeilen auf (useFillToBottom in
                CompOutcome.tsx) — dafuer muessen ihre Wrapper weiter wachsen. */}
            <div className={`lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-6 ${wide ? 'min-[100rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)]' : ''}`}>
              <div id="cj-positioning" data-jump="positioning" className="scroll-mt-16 min-w-0 lg:col-start-1 lg:row-start-1">
                {boardParams && (
                  <CompBoardPanel id="cj-board" params={boardParams} assets={assets} framed showPlan={false} hideWhenEmpty />
                )}
              </div>

              <div
                id="cj-items"
                data-jump="items"
                className={`scroll-mt-16 min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:flex lg:flex-col lg:[&>*:last-child]:grow ${wide
                  ? 'min-[100rem]:col-[2/4] min-[100rem]:grid min-[100rem]:grid-cols-subgrid min-[100rem]:grid-rows-[auto_1fr]'
                  : ''}`}
              >
                {componentsBox}
                {/* Unit-Wirkung neben den Items nur bei drei Spalten; darunter
                    steht sie in der Detail-Analyse. Vor den Items im DOM, damit
                    die Items-Box unter 1600 die letzte (wachsende) bleibt. */}
                {wide && (
                  <div className="hidden min-[100rem]:flex min-[100rem]:flex-col min-[100rem]:col-start-2 min-[100rem]:row-start-2 min-w-0 [&>section]:grow">
                    <OutcomeUnitEffect outcome={comp.outcome} assets={assets} bucket={bucket} t={t} />
                  </div>
                )}
                {hasItemsBox && (
                  <div className={`min-w-0 lg:flex lg:flex-col [&>section]:grow ${wide ? 'min-[100rem]:col-start-1 min-[100rem]:row-start-2' : ''}`}>
                    {/* Items je Unit — der erste Reiter ist der Carry. Die fruehere
                        Box „Item-Sets am Carry" steht nur noch da, wenn es keine
                        Items je Unit gibt. */}
                    {hasOutcomeItems && (
                      <OutcomeItems
                        outcome={comp.outcome} assets={assets} bucket={bucket} t={t}
                        leadUnits={leadCarry ? [leadCarry] : []}
                        itemCarriers={[...namedCompCarries, ...(compRoles?.carries || []), ...(compRoles?.itemCarriers || [])]}
                        header={variantsSwitcher(true)}
                      />
                    )}
                    {/* Top Item-Sets pro Carry — Item-Build für Carousels Stage 2-4+. */}
                    {!hasOutcomeItems && comp.carryItems && comp.carryItems.length > 0 && (
                      <section className="mt-5 bg-surface-base border border-border-subtle rounded p-4">
                        {variantsSwitcher(true)}
                        <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.topItemSets')}</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          {comp.carryItems.slice(0, 3).map((set: { items: string[]; count: number }, i: number) => {
                            const totalCount = comp.carryItems.reduce((s: number, c: any) => s + (Number(c.count) || 0), 0);
                            const pct = totalCount > 0 ? (Number(set.count) / totalCount) * 100 : 0;
                            return (
                              <div key={i} className="bg-surface-raised border border-border-subtle rounded p-3">
                                <div className="flex items-center justify-between mb-2">
                                  <span className="text-fg-secondary text-[11px] uppercase tracking-widest">
                                    {t('tft.comp.itemSet')} {i + 1}
                                  </span>
                                  <span className="text-accent text-xs font-medium tabular-nums">
                                    {pct.toFixed(0)}%
                                  </span>
                                </div>
                                <div className="flex gap-1.5">
                                  {set.items.map((it, j) => {
                                    const meta = findItem(assets, it);
                                    const url = tftIconUrl(assets, meta?.icon);
                                    return (
                                      <AppLink
                                        key={j}
                                        href={withLang(`/tft/items/${encodeURIComponent(it)}?bucket=${bucket}`)}
                                        {...tipAttrs('item', it, { title: tftLabel(meta, lang) || it })}
                                        className="hover:scale-110 transition"
                                      >
                                        {url ? (
                                          <img src={url} alt={tftLabel(meta!, lang)} className="w-8 h-8 rounded border border-surface-base" />
                                        ) : (
                                          <div className="w-8 h-8 rounded bg-surface-overlay" />
                                        )}
                                      </AppLink>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}
                  </div>
                )}
              </div>

              <div className="min-w-0 lg:col-start-1 lg:row-start-2 lg:flex lg:flex-col [&>section]:grow">
                {levelingBox}
              </div>
            </div>

            {carryStarBox && <div className="lg:hidden">{carryStarBox}</div>}

            {!hasItemsBox && variantsSwitcher(false)}

            {/* „In der Runde" (Level-Boards) steht ueber die volle Breite, nur
                wenn es Boards gibt; darunter „Strategie" in zwei Spalten mit
                buendigen Unterkanten (User 2026-10-10). Neben der Strategie-
                Spalte waere die Boards-Box sonst bis zu 1000 px leer gestreckt
                (gemessen Ezreal: Inhalt ~400 px, Strategie 1541 px). */}
            <div>
              <div className={hasLiveBoards ? 'min-w-0' : 'hidden'}>
                <BlockHeadline label={t('tft.comp.block.live')} />

                {/* Boards by Activation-Level — End-Board pro Trait-Aktivierungs-
                    Stufe mit Stats. Kritisch für Cap-Decision Stage 4-5+. */}
                {(comp.levelOutcome && comp.levelOutcome.length >= 2) && (() => {
                  const rows = comp.levelOutcome as Array<{
                    level: number; games: number; share: number; avgPlacement: number;
                    top4Rate: number; top1Rate: number; star3Games: number;
                    typicalUnits: Array<{
                      characterId: string; count: number; cooccurrence: number;
                      topItems: Array<{ apiName: string; count: number }>;
                    }>;
                  }>;
                  const totalGames = rows.reduce((s, x) => s + x.games, 0);
                  if (totalGames === 0) return null;
                  const bestAvg = Math.min(...rows.map(x => x.avgPlacement));
                  const carryCid = leadCarry;
                  const isComponent = componentCheckFromItems(assets?.items);
                  // Stufe → Unit-Zahl („7 Riftbeast“ statt „Tier 3“, User 18.10.2026).
                  const levelTrait = parseClusterKey(comp.clusterKey)?.trait;
                  return (
                    <section className="mt-5 bg-surface-base border border-border-subtle rounded p-4">
                      <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.levelOutcome')}</h2>
                      <div className="space-y-3">
                        {rows.map(row => {
                          // Anteil an ALLEN Spielen der Comp, auch denen ohne Karte.
                          const share = row.share * 100;
                          const star3Share = row.games > 0 ? (row.star3Games / row.games) * 100 : 0;
                          const isBest = row.avgPlacement === bestAvg;
                          const accentColor = isBest ? '#3ecf8e' : '#7B61FF';
                          // Schrift heller als der Rahmen: #7B61FF ist als Text zu dunkel.
                          const labelColor = isBest ? '#3ecf8e' : 'var(--brand-text)';
                          const lowSample = row.games < MIN_GAMES_PER_OUTCOME_CARD;
                          const rowRoles = computeRoles(row.typicalUnits, row.games, { set: assets?.set, isComponent });
                          // Nach Wichtigkeit wie im Kopf (User 18.10.2026);
                          // genannte Carries der Familie zuerst.
                          const sortedUnits = sortUnitsByImportance(row.typicalUnits, rowRoles, namedCompCarries, {
                            set: assets?.set,
                            isComponent,
                            costOf: cid => assets?.champions[cid]?.cost ?? 1,
                            nameOf: cid => (assets?.champions[cid]?.name || cid).toLowerCase(),
                          });
                          return (
                            <div
                              key={row.level}
                              className="bg-surface-raised border rounded p-3"
                              style={{ borderColor: `${withAlpha(accentColor, 0x60)}`, borderWidth: isBest ? 2 : 1, opacity: lowSample ? 0.55 : 1 }}
                            >
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-2">
                                <span className="text-base font-semibold" style={{ color: labelColor }}>
                                  {traitTierLabel(t('tft.trait.breakpoint') as string, assets, levelTrait, row.level, lang, t)
                                    ?? (t('tft.comp.levelOutcome.activation') as string).replace('{n}', String(row.level))}
                                </span>
                                <span className="text-fg-secondary text-xs tabular-nums">
                                  {row.typicalUnits.length} {t('tft.comp.levelOutcome.units')}
                                </span>
                                {lowSample && (
                                  <span
                                    className="text-[10px] uppercase tracking-wider px-1 py-[1px] rounded"
                                    style={{ color: '#e0a040', backgroundColor: 'rgba(224,160,64,0.12)', border: '1px solid rgba(224,160,64,0.35)' }}
                                    title={`${row.games} ${t('tft.gamesShort')} < ${MIN_GAMES_PER_OUTCOME_CARD}`}
                                  >
                                    {t('tft.comp.lowSample')}
                                  </span>
                                )}
                                <div className="ml-auto flex items-center gap-3 text-xs tabular-nums">
                                  <span className="text-fg-muted">{row.games} {t('tft.gamesShort')} · {share.toFixed(0)}%</span>
                                  <span><span className="text-fg-muted">{t('tft.avgPlacement')} </span><span className="text-white font-semibold">{row.avgPlacement.toFixed(2)}</span></span>
                                  <span className="hidden sm:inline"><span className="text-fg-muted">{t('tft.top4')} </span><span className="text-white font-medium">{(row.top4Rate * 100).toFixed(0)}%</span></span>
                                  <span className="hidden md:inline"><span className="text-fg-muted">{t('tft.top1')} </span><span className="text-white font-medium">{(row.top1Rate * 100).toFixed(0)}%</span></span>
                                </div>
                              </div>
                              {sortedUnits.length > 0 && (
                                <div className="flex flex-wrap items-start gap-1.5">
                                  {sortedUnits.map(u => {
                                    const ch = findChampion(assets, u.characterId);
                                    const url = tftChampionTileUrl(assets, ch);
                                    const cost = ch?.cost ?? 1;
                                    const isCarry = u.characterId === carryCid;
                                    const items = shownItems(u, rowRoles, isComponent, 3);
                                    return (
                                      <div key={u.characterId} className="flex flex-col items-center gap-1 flex-shrink-0">
                                        <AppLink
                                          href={withLang(`/tft/units/${encodeURIComponent(u.characterId)}?bucket=${bucket}`)}
                                          className="w-10 h-10 rounded-md border-2 overflow-hidden block hover:scale-110 transition-transform shadow-sm relative"
                                          style={{ borderColor: isCarry ? '#c39bff' : costColor(cost) }}
                                          {...tipAttrs('unit', u.characterId, { title: tftLabel(ch, lang) || u.characterId })}
                                        >
                                          {url && <img src={url} alt={tftLabel(ch, lang) || ''} className="w-full h-full object-cover" />}
                                          <UnitUnlockLock assets={assets} id={u.characterId} />
                                          <UnitHeroBadge assets={assets} unit={u} items={items.map(it => it.apiName)} />
                                        </AppLink>
                                        {items.length > 0 && (
                                          <div className="flex items-center gap-[2px]">
                                            {items.map(it => {
                                              const meta = findItem(assets, it.apiName);
                                              const iconUrl = tftIconUrl(assets, meta?.icon);
                                              return (
                                                <AppLink
                                                  key={it.apiName}
                                                  href={withLang(`/tft/items/${encodeURIComponent(it.apiName)}`)}
                                                  className="w-[14px] h-[14px] rounded-sm bg-surface-sunken border border-border-subtle overflow-hidden block hover:border-[#c39bff]/60"
                                                  {...tipAttrs('item', it.apiName, { title: tftLabel(meta, lang) || it.apiName })}
                                                >
                                                  {iconUrl && <img src={iconUrl} alt={tftLabel(meta, lang) || it.apiName} className="w-full h-full object-cover" />}
                                                </AppLink>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                              {star3Share >= 10 && (
                                <div className="text-[#c39bff] text-[11px] mt-2 tabular-nums">
                                  {(t('tft.comp.levelOutcome.star3Share') as string).replace('{pct}', star3Share.toFixed(0))}
                                </div>
                              )}
                              <CompLevelActiveTraits
                                typicalUnits={row.typicalUnits}
                                clusterKey={comp.clusterKey}
                                assets={assets}
                              />
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })()}
              </div>

              <div className="min-w-0 lg:flex lg:flex-col">
                <BlockHeadline label={t('tft.comp.block.strategy')} />
                {/* Zwei Gruppen nebeneinander: 3★-Ergebnis + Platzverteilung,
                    Contested + Flex; die letzte Box jeder Gruppe waechst bis
                    zur Unterkante. 3★ und Contested: OutcomeRowsBox. */}
                <div className={!(carryStarBox || comp.outcome)
                  ? 'lg:flex lg:flex-col lg:grow'
                  : 'lg:grid lg:grid-cols-2 lg:gap-x-6 lg:grow'}>
                  <div className="min-w-0 lg:flex lg:flex-col lg:[&>*:last-child]:grow">
                    {carryStarBox && <div className="hidden lg:flex lg:flex-col [&>section]:grow">{carryStarBox}</div>}
                    {comp.outcome && <OutcomePlacement outcome={comp.outcome} t={t} />}
                  </div>

                  <div className="min-w-0 lg:flex lg:flex-col lg:grow lg:[&>*:last-child]:grow">
                    {/* Contested-Penalty — Solo/Duo/Triple Outcome-Cards. */}
                    {(comp.contestedOutcome && comp.contestedOutcome.length >= 2) && (() => {
                      const rows = comp.contestedOutcome as { contested: number; games: number; avgPlacement: number; top4Rate: number; top1Rate: number }[];
                      const solo = rows.find((c) => c.contested === 1);
                      if (rows.reduce((s, x) => s + x.games, 0) === 0) return null;
                      return (
                        <OutcomeRowsBox
                          title={t('tft.comp.contestedPenalty')}
                          t={t}
                          rows={rows.map((row) => ({
                            key: row.contested,
                            label: row.contested === 1 ? t('tft.comp.contestedSolo')
                              : row.contested === 2 ? t('tft.comp.contestedDuo')
                              : t('tft.comp.contestedTriple'),
                            labelClass: 'text-xs font-medium uppercase tracking-widest',
                            color: row.contested === 1 ? '#3ecf8e' : row.contested === 2 ? '#e0c75a' : '#e44040',
                            textColor: row.contested > 2 ? 'var(--pos-loss-text)' : undefined,
                            games: row.games,
                            avgPlacement: row.avgPlacement,
                            top4Rate: row.top4Rate,
                            top1Rate: row.top1Rate,
                            delta: solo && solo.games > 0 && row.contested !== 1 ? row.avgPlacement - solo.avgPlacement : null,
                          }))}
                        />
                      );
                    })()}

                    <CompFlexUnits
                      units={comp.flexUnits || []}
                      assets={assets}
                      bucket={bucket}
                      t={t}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* ═══════════════════════════════════════════════════════════
                Detail-Analyse: Unit-Wirkung, Matchups, Comp-DNA, Spielverlauf
                in zwei Spalten, Unterkanten buendig; bei drei Spalten (wide)
                steht die Unit-Wirkung oben neben den Items, die uebrigen
                Boxen hier nebeneinander. Pro vs Solo und Trend voll breit.
                ═══════════════════════════════════════════════════════════ */}
            <div id="cj-analysis" data-jump="analysis" className="scroll-mt-16">
              <BlockHeadline label={t('tft.comp.block.deep')} />
            </div>

            {/* Der Block 'Pros Playing this Comp' (ProsByCompSection) ist am
                2026-09-01 auf Wunsch des Users entfernt worden. Die
                Pro-Datensammlung ist seit demselben Tag stillgelegt, der Kader
                friert also ein — siehe app/lib/feature-flags.ts. Die Komponente
                und der Endpoint bleiben liegen, Zurueckholen ist ein Import
                plus dieser eine Aufruf. */}

            <div className={`lg:grid lg:grid-cols-2 lg:gap-x-6 ${wide ? analysisWideCols : ''}`}>
              <div className={`min-w-0 lg:flex lg:flex-col [&>section]:grow ${wide ? 'min-[100rem]:hidden' : ''}`}>
                {comp.outcome && <OutcomeUnitEffect outcome={comp.outcome} assets={assets} bucket={bucket} t={t} />}
              </div>
              <div className={`min-w-0 lg:flex lg:flex-col lg:[&>*:last-child]:grow ${wide ? 'min-[100rem]:contents' : ''}`}>
                {/* Comp-DNA: ab 1440 px im Kopf (CompCard), darunter hier. */}
                <CompDna comp={comp} variant="box" className="min-[90rem]:hidden" />

                {/* Death-Round + Survival */}
                {comp.deathStory && comp.roundHistogram && comp.roundHistogram.length > 0 && (() => {
                  const story = comp.deathStory as {
                    mostCommonRound: { round: number; share: number; phase: 'early'|'mid'|'late'|'end'; top4Rate: number | null } | null;
                    top4ThresholdRound: { round: number; top4Rate: number; share: number } | null;
                    stableRound: { round: number; top4Rate: number; share: number } | null;
                    phaseBreakdown: { phase: 'early'|'mid'|'late'|'end'; games: number; share: number; top4InPhase: number | null; cumTop4AfterPhase: number | null; survivorsAfterPhase: number | null }[];
                  };
                  const phaseLabel = (p: 'early'|'mid'|'late'|'end') => t(`tft.comp.phase.${p}` as TranslationKey) as string;
                  const storyParts: string[] = [];
                  if (story.mostCommonRound) {
                    storyParts.push(
                      (t('tft.comp.death.story.dies') as string)
                        .replace('{phase}', phaseLabel(story.mostCommonRound.phase))
                        .replace('{stage}', formatStage(story.mostCommonRound.round)),
                    );
                  }
                  if (story.stableRound) {
                    storyParts.push(
                      (t('tft.comp.death.story.stable') as string)
                        .replace('{stage}', formatStage(story.stableRound.round))
                        .replace('{pct}', String(Math.floor(story.stableRound.top4Rate * 100))),
                    );
                  } else if (story.top4ThresholdRound) {
                    storyParts.push(
                      (t('tft.comp.death.story.threshold') as string)
                        .replace('{stage}', formatStage(story.top4ThresholdRound.round))
                        .replace('{pct}', String(Math.floor(story.top4ThresholdRound.top4Rate * 100))),
                    );
                  }
                  return (
                    <section className="mt-5 bg-surface-base border border-border-subtle rounded p-4">
                      <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
                        {t('tft.comp.death.title')}
                      </h2>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                        <DeathKpi
                          label={t('tft.comp.modeRound') as string}
                          value={story.mostCommonRound ? formatStage(story.mostCommonRound.round) : '—'}
                          sub={story.mostCommonRound
                            ? (t('tft.comp.death.commonSub') as string)
                                .replace('{share}', (story.mostCommonRound.share * 100).toFixed(0))
                                .replace('{phase}', phaseLabel(story.mostCommonRound.phase))
                            : ''}
                          accent="#e44040"
                        />
                        <DeathKpi
                          label={t('tft.comp.survivalInflection') as string}
                          value={story.top4ThresholdRound
                            ? `${formatStage(story.top4ThresholdRound.round)} · ${(story.top4ThresholdRound.top4Rate * 100).toFixed(0)}%`
                            : '—'}
                          sub={t('tft.comp.death.thresholdSub') as string}
                          accent="#f0c040"
                        />
                        <DeathKpi
                          label={t('tft.comp.death.stable') as string}
                          value={story.stableRound
                            ? `${formatStage(story.stableRound.round)} · ${(story.stableRound.top4Rate * 100).toFixed(0)}%`
                            : '—'}
                          sub={t('tft.comp.death.stableSub') as string}
                          accent="#3ecf8e"
                        />
                      </div>
                      {storyParts.length > 0 && (
                        <div className="bg-surface-raised border border-border-subtle rounded p-3 mb-3 text-[#c5d0e0] text-[13px] leading-relaxed">
                          {storyParts.join(' ')}
                        </div>
                      )}
                      <details className="mt-3 group">
                        <summary className="cursor-pointer text-xs text-fg-muted hover:text-white select-none">
                          {t('tft.comp.death.detailsToggle')}
                        </summary>
                        <div className="mt-2 bg-surface-raised border border-border-subtle rounded p-3">
                          <CompDeathChart
                            roundHistogram={comp.roundHistogram as { round: number; games: number; top4: number }[]}
                            survivalToTop4={(comp.survivalToTop4 || []) as { round: number; atLeast: number; top4Rate: number | null }[]}
                          />
                        </div>
                      </details>
                    </section>
                  );
                })()}

                {/* Matchups */}
                {comp.counters && ((comp.counters.beats?.length ?? 0) + (comp.counters.losesTo?.length ?? 0)) > 0 && (
                  <section className="mt-5 bg-surface-base border border-border-subtle rounded p-4">
                    <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.comp.matchups')}</h2>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <MatchupColumn title={t('tft.comp.beats')}   color="#3ecf8e" edges={comp.counters.beats}   assets={assets} bucket={bucket} days={days} t={t} />
                      <MatchupColumn title={t('tft.comp.losesTo')} color="var(--pos-loss-text)" edges={comp.counters.losesTo} assets={assets} bucket={bucket} days={days} t={t} />
                    </div>
                  </section>
                )}
              </div>
            </div>

            {/* Pro vs Solo */}
            {proComp && proComp.games >= 5 && (
              <section className="mt-5 bg-gradient-to-br from-surface-base to-[#0a1c14] border border-[#3ecf8e]/30 rounded p-4">
                <h2 className="text-[#3ecf8e] text-xs uppercase tracking-widest mb-3">
                  {t('tft.comp.proVsSolo')}
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <DeltaStat
                    label={t('tft.avgPlacement')}
                    pro={proComp.avgPlacement}
                    solo={comp.avgPlacement}
                    lowerIsBetter
                    fmt={n => n.toFixed(2)}
                  />
                  <DeltaStat
                    label={t('tft.top4')}
                    pro={proComp.top4Rate}
                    solo={comp.top4Rate}
                    fmt={n => `${(n * 100).toFixed(1)}%`}
                  />
                  <DeltaStat
                    label={t('tft.top1')}
                    pro={proComp.top1Rate}
                    solo={comp.top1Rate}
                    fmt={n => `${(n * 100).toFixed(1)}%`}
                  />
                  <DeltaStat
                    label={t('tft.gamesShort')}
                    pro={proComp.games}
                    solo={null}
                    fmt={n => String(Math.round(n))}
                    rawOnly
                  />
                </div>
              </section>
            )}

            {/* Trend-Time-Series mit Patch-Drop-ReferenceLine */}
            <CompTrendChart
              trendPoints={trendPoints}
              trendDays={trendDays}
              onTrendDaysChange={setTrendDays}
              patchBoundary={patchBoundary}
            />
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

interface CounterEdge { opponent: string; games: number; winRate: number }

function dedupeMatchupEdges(edges: CounterEdge[] | undefined): CounterEdge[] {
  if (!edges || edges.length === 0) return [];
  return dedupeByPrimaryCluster(
    edges,
    e => e.opponent,
    e => e.games,
    group => {
      const totalGames = group.reduce((s, e) => s + e.games, 0);
      const weightedWin = totalGames > 0
        ? group.reduce((s, e) => s + e.winRate * e.games, 0) / totalGames
        : 0;
      const top = [...group].sort((a, b) => b.games - a.games)[0];
      return {
        opponent: primaryClusterKey(top.opponent),
        games: totalGames,
        winRate: weightedWin,
      };
    },
  );
}

function MatchupColumn({ title, color, edges, assets, bucket, days, t }: {
  title: string;
  color: string;
  edges?: CounterEdge[];
  assets: TftAssetsBundle | null;
  bucket: string;
  days: number;
  t: (k: any) => string;
}) {
  // Gegner-Seite mit demselben Zeitraum (Standard 3 bleibt aus der Adresse).
  const daysQ = days === FILTER_DEFAULTS.days ? '' : `&days=${days}`;
  const { withLang, lang } = useI18n();
  const merged = dedupeMatchupEdges(edges);
  return (
    <div className="bg-surface-raised border border-border-subtle rounded p-3">
      <div className="text-[11px] uppercase tracking-widest mb-2" style={{ color }}>{title}</div>
      {merged.length === 0 ? (
        <div className="text-fg-muted text-[11px] py-1">{t('tft.comp.noMatchupData')}</div>
      ) : (
        <div className="space-y-1.5">
          {merged.map(e => {
            const parts = parseClusterKey(e.opponent);
            const traitName = parts && assets
              ? (tftLabel(assets.traits[parts.trait], lang) || parts.trait.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''))
              : '';
            const carry = parts && assets ? assets.champions[parts.carry] : null;
            const carryName = tftLabel(carry, lang) || (parts ? parts.carry.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '') : e.opponent);
            const url = tftChampionTileUrl(assets, carry);
            const secondaryCh = parts?.secondary && assets ? assets.champions[parts.secondary] : null;
            const secondaryName = tftLabel(secondaryCh, lang) || (parts?.secondary ? parts.secondary.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '') : null);
            const augSlug = shownAugmentSlug(parts?.augmentSlug);
            const augApiName = augSlug ? compDefiningAugmentApiNameFromSlug(augSlug) : null;
            const augName = (augApiName && assets ? assets.items[augApiName]?.name : null) || augSlug;
            return (
              <AppLink
                key={e.opponent}
                href={withLang(`${compPath(e.opponent)}?bucket=${bucket}${daysQ}`)}
                title={tipEnabled() ? undefined : `${traitName} · ${carryName}`}
                className="flex items-start gap-2 hover:opacity-80 transition"
              >
                {url ? (
                  <UnitLockFrame assets={assets} id={parts?.carry}>
                    <img src={url} alt="" className="w-7 h-7 rounded border border-[#c39bff]/50 flex-shrink-0 mt-0.5" {...tipAttrs('unit', parts?.carry, { star: parts?.carryStar === 3 ? 3 : null })} />
                  </UnitLockFrame>
                ) : (
                  <div className="w-7 h-7 rounded bg-surface-overlay flex-shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-fg-secondary text-[11px] truncate">{traitName}</div>
                  <div className="text-white text-xs truncate flex items-center gap-1">
                    <span className="truncate">{carryName}</span>
                    {parts?.carryStar === 3 && (
                      <span
                        className="inline-flex items-center px-1 py-[1px] rounded text-[10px] font-semibold tabular-nums flex-shrink-0"
                        style={{ color: '#e0c75a', backgroundColor: 'rgba(224,199,90,0.15)', border: '1px solid rgba(224,199,90,0.4)' }}
                      >3★</span>
                    )}
                    {augName && (
                      <span
                        className="inline-flex items-center px-1 py-[1px] rounded text-[10px] font-medium flex-shrink-0"
                        style={{ color: '#c39bff', backgroundColor: 'rgba(123,97,255,0.12)', border: '1px solid rgba(123,97,255,0.4)' }}
                      >{augName}</span>
                    )}
                  </div>
                  {secondaryName && (
                    <div className="text-fg-muted text-[11px] truncate">+ {secondaryName}</div>
                  )}
                </div>
                <div className="flex flex-col items-end flex-shrink-0">
                  <span className="text-xs tabular-nums font-medium" style={{ color }}>{(e.winRate * 100).toFixed(0)}%</span>
                  <span className="text-fg-faint text-[11px] tabular-nums">{e.games}</span>
                </div>
              </AppLink>
            );
          })}
        </div>
      )}
    </div>
  );
}

function costColor(cost: number) {
  return cost === 1 ? '#9aa6b2'
    : cost === 2 ? '#3a8'
    : cost === 3 ? '#3a8ddc'
    : cost === 4 ? '#c39bff'
    : '#e0c75a';
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface-sunken border border-border-subtle rounded px-3 py-2">
      <div className="text-fg-secondary text-[11px] uppercase tracking-widest">{label}</div>
      <div className="text-white text-base font-semibold mt-0.5">{value}</div>
    </div>
  );
}

function DeltaStat({
  label, pro, solo, lowerIsBetter, fmt, rawOnly,
}: {
  label: string;
  pro: number | null | undefined;
  solo: number | null | undefined;
  lowerIsBetter?: boolean;
  fmt: (n: number) => string;
  rawOnly?: boolean;
}) {
  if (pro == null) {
    return (
      <div className="bg-surface-sunken border border-border-subtle rounded px-3 py-2">
        <div className="text-fg-secondary text-[11px] uppercase tracking-widest">{label}</div>
        <div className="text-fg-muted text-base font-semibold mt-0.5">—</div>
      </div>
    );
  }
  const delta = solo != null ? pro - solo : null;
  const betterColor = '#3ecf8e';
  const worseColor = 'var(--pos-loss-text)';
  const color = delta == null || delta === 0
    ? 'var(--fg-secondary)'
    : (lowerIsBetter ? (delta < 0 ? betterColor : worseColor)
                     : (delta > 0 ? betterColor : worseColor));
  const arrow = delta == null || delta === 0
    ? ''
    : (lowerIsBetter ? (delta < 0 ? '▲' : '▼')
                     : (delta > 0 ? '▲' : '▼'));
  return (
    <div className="bg-surface-sunken border border-border-subtle rounded px-3 py-2">
      <div className="text-fg-secondary text-[11px] uppercase tracking-widest">{label}</div>
      <div className="text-white text-base font-semibold mt-0.5 tabular-nums">{fmt(pro)}</div>
      {!rawOnly && delta != null && (
        <div className="text-[11px] tabular-nums mt-0.5" style={{ color }}>
          {arrow} {fmt(Math.abs(delta))} vs Solo-Queue
        </div>
      )}
    </div>
  );
}

function DeathKpi({ label, value, sub, accent }: { label: string; value: string; sub: string; accent: string }) {
  return (
    <div className="bg-surface-raised border border-border-subtle rounded p-3" style={{ borderLeft: `3px solid ${accent}` }}>
      <div className="text-fg-muted text-[11px] uppercase tracking-widest">{label}</div>
      <div className="text-white text-lg font-medium mt-1 tabular-nums">{value}</div>
      {sub && <div className="text-fg-muted text-xs mt-1">{sub}</div>}
    </div>
  );
}

// Carry-Sternstufe und Contested-Penalty: eine Zeile je Stufe, Spaltennamen
// einmal oben (User 2026-10-18: Boxen kleiner, kleine Schrift groesser).
// Wurzel muss <section> bleiben — die Strategie-Spalte streckt genau dieses
// Element bis zur Unterkante ([&>section]:grow bzw. last-child-grow).
interface OutcomeRow {
  key: number;
  label: string;
  labelClass: string;
  color: string;
  /** Schriftfarbe, falls sie vom Rahmen abweicht (Rot ist als Schrift heller). */
  textColor?: string;
  games: number;
  avgPlacement: number;
  top4Rate: number;
  top1Rate: number;
  delta?: number | null; // Ø-Platz gegen Solo, nur Contested
}

function OutcomeRowsBox({ title, rows, t }: { title: string; rows: OutcomeRow[]; t: (k: TranslationKey) => string }) {
  const totalGames = rows.reduce((s, r) => s + r.games, 0);
  return (
    <section className="mt-5 bg-surface-base border border-border-subtle rounded p-4">
      <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{title}</h2>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 gap-y-1.5 tabular-nums">
        <div className="col-span-4 grid grid-cols-subgrid px-3 text-fg-muted text-[11px] uppercase tracking-widest">
          <span />
          <span className="text-right">
            <span className="sm:hidden">{t('tft.comp.outcome.avgShort')}</span>
            <span className="hidden sm:inline">{t('tft.avgPlacement')}</span>
          </span>
          <span className="text-right">{t('tft.top4')}</span>
          <span className="text-right">{t('tft.top1')}</span>
        </div>
        {rows.map((row) => {
          const share = totalGames > 0 ? (row.games / totalGames) * 100 : 0;
          const lowSample = row.games < MIN_GAMES_PER_OUTCOME_CARD;
          return (
            <div
              key={row.key}
              className="col-span-4 grid grid-cols-subgrid items-center bg-surface-raised border rounded px-3 py-2"
              style={{ borderColor: `${withAlpha(row.color, 0x40)}`, opacity: lowSample ? 0.55 : 1 }}
            >
              <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className={row.labelClass} style={{ color: row.textColor ?? row.color }}>{row.label}</span>
                <span className="text-fg-muted text-xs">{share.toFixed(0)}% · {row.games}</span>
                {lowSample && (
                  <span
                    className="text-[10px] uppercase tracking-wider px-1 py-[1px] rounded whitespace-nowrap"
                    style={{ color: '#e0a040', backgroundColor: 'rgba(224,160,64,0.12)', border: '1px solid rgba(224,160,64,0.35)' }}
                    title={`${row.games} ${t('tft.gamesShort')} < ${MIN_GAMES_PER_OUTCOME_CARD}`}
                  >
                    {t('tft.comp.lowSample')}
                  </span>
                )}
              </div>
              <div className="text-right whitespace-nowrap">
                <span className="text-white text-base font-medium">{row.avgPlacement.toFixed(2)}</span>
                {row.delta != null && (
                  <span className="ml-1.5 text-xs" style={{ color: row.delta > 0 ? 'var(--pos-loss-text)' : '#3ecf8e' }}>
                    {row.delta > 0 ? '+' : ''}{row.delta.toFixed(2)}
                  </span>
                )}
              </div>
              <div className="text-right text-white text-sm">{(row.top4Rate * 100).toFixed(0)}%</div>
              <div className="text-right text-white text-sm">{(row.top1Rate * 100).toFixed(0)}%</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Block-Headline — dezenter Section-Trenner mit zentriertem Label, der die
// drei Workflow-Blöcke der Detail-Page (In der Runde / Strategie / Detail-
// Analyse) visuell trennt. Quelle: reference_tft_spielerworkflow.md.
function BlockHeadline({ label }: { label: string }) {
  return (
    <div className="mt-7 mb-1 flex items-center gap-3">
      <div className="h-px flex-1 bg-surface-overlay" />
      <span className="text-fg-muted text-[11px] uppercase tracking-widest font-medium">{label}</span>
      <div className="h-px flex-1 bg-surface-overlay" />
    </div>
  );
}
// Level-ROI in der Leveln-Box, beim Laden offen (User 2026-10-10). Das
// Diagramm wird nur gezeichnet, solange der Reiter offen ist — Recharts misst
// beim Start seine Breite, in einem geschlossenen <details> waere die 0.
function RoiDetails({ chartData, label }: {
  chartData: { label: string; share: number; avgRound: number | null; avgStage: string }[];
  label: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-fg-muted hover:text-white select-none">{label}</summary>
      {open && <div className="mt-2"><CompEconChart chartData={chartData} bare /></div>}
    </details>
  );
}

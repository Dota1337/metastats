'use client';
import { useEffect, useRef, useState } from 'react';
import { withAlpha } from '../../lib/color';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { TftAssetsBundle } from '../../lib/tft-cdragon';
import { tftIconUrl, tftChampionTileUrl, findChampion, findItem, tftLabel, tftTraitDisplayName, tftTraitDescription, tftChampionTooltip, formatTftDesc } from '../../lib/tft-cdragon';
import { costColor as costColorOf } from '../../lib/tft-ui';
import CoreFlexGroups from './CoreFlexGroups';
import { CURRENT_SET } from '../../lib/current-set';
import { useI18n } from '../../lib/i18n';
import BookmarkButton from '../BookmarkButton';
import PlanAheadButton from './PlanAheadButton';
import { compDefiningAugmentApiNameFromSlug, shownAugmentSlug } from '../../lib/tft-comp-defining-augments';
import { parseClusterKey, isThreeStarUnit } from '../../lib/tft-cluster';
import { loadCompGuidesBundle, findCompGuide, difficultyColor, guideStyleFromUnits } from '../../lib/tft-comp-guides';
import { tierLetterOf, TIER_COLORS, TIER_NONE_COLOR, TIER_TOOLTIP_KEY, type TierLetter } from '../../lib/tft-tier-letter';
import { descriptorTag } from '../../lib/tft-comp-descriptor';
import { computeRoles, namedCarries, shownItems, componentCheckFromItems, forcedCoreIds, sortUnitsByImportance, type CompRoles } from '../../lib/tft-comp-roles';
import type { PatchDelta, PatchDeltaPair } from '../../lib/tft-patch-delta';
import { deltaTooltip } from './PatchDeltaCell';
import CompDayDelta, { type DayDeltaView } from './CompDayDelta';
import { tipAttrs } from '../../lib/tft-tip';
import UnitUnlockLock from './UnitUnlockLock';
import UnitHeroBadge from './UnitHeroBadge';
import AppLink from '../AppLink';

// Dense, scannable row layout for /tft/comps. Replaces the narrative
// CompCard so pros can survey 20+ comps at a glance — avg-placement is
// the prominent column, everything else is auxiliary. CompCard is still
// used on the TFT landing page where the bigger format makes sense.

// Vergleichs-Spalte „vs Vorpatch": welches Paar, und ob die Zahlen noch laden
// (dann bleibt die Zelle leer). null = Spalte aus.
export interface DeltaView { pair: PatchDeltaPair; loading: boolean }

// Spaltenraster der Comp-Liste, gemeinsam fuer Zeile und Kopf
// (CompFamilyListHeader) — nur mit denselben Klassen stehen die Spaltennamen
// ueber den Werten. Woertliche Strings, sonst erzeugt Tailwind die Klassen nicht.
// Drei Stufen (User 19.10.2026, Liste bei mittlerer Breite repariert): unter
// 768 px Handy-Aufbau (Kopf aus); ab 768 px zwei Zeilen — Name und Werte oben,
// Units links und Knoepfe rechts darunter; ab 1366 px eine Zeile. Mit Δ-Spalte
// passt die eine Zeile nie in den Seitenrahmen (gemessen bis 1920 px: 28 von 56
// Zeilen umgebrochen), dann bleibt es bei zwei Zeilen. Umschaltpunkte in rem:
// px-Werte sortiert Tailwind 4 vor die Standard-Stufen.
// Spiele und Pickrate teilen sich seit 03.11.2026 eine Spalte (Spiele oben,
// Pickrate darunter, User). Die Knopf-Leiste belegt weiter drei Spalten
// (3 × 3.5rem + 2 Abstaende = 192 px; Comps-Reiter: 4 Knoepfe = 146 px), die
// gesparte Breite geht an den Namen — die Units-Flaeche bleibt gleich breit.
// Seit 03.11.2026 alle Werte-Spalten gleich breit und zentriert (User), Abstand
// der Spaltenmitten ueberall 68 px. Nicht ueber 3.5rem gehen: ab 768 px liegen
// drei dieser Spalten ueber den Knoepfen, jeder Pixel mehr fehlt den Units
// (Comps-Reiter 768 px mit Scrollbalken: 62 px = 37 von 117 Zeilen umgebrochen).
export function compListGrid(delta: boolean) {
  return delta
    ? {
        cols: 'md:grid-cols-[1.5rem_2.5rem_minmax(0,1fr)_3.5rem_3.5rem_3.5rem_3.5rem_3.5rem]',
        // Units eine Spalte breiter als ohne Δ: die Δ-Spalte nimmt dem Namen
        // Platz, sonst bricht Flex bei 768 px um (gemessen 38 von 56 Zeilen).
        units: 'md:col-[1/6] md:row-start-2',
        actions: 'md:col-[6/-1] md:row-start-2',
        oneLineOnly: 'hidden',
      }
    : {
        cols: 'md:grid-cols-[1.5rem_2.5rem_minmax(0,1fr)_3.5rem_3.5rem_3.5rem_3.5rem] min-[85.375rem]:grid-cols-[1.5rem_2.5rem_minmax(13rem,1fr)_minmax(0,auto)_3.5rem_3.5rem_3.5rem_3.5rem_9.125rem]',
        units: 'md:col-[1/5] md:row-start-2 min-[85.375rem]:col-auto min-[85.375rem]:row-auto',
        actions: 'md:col-[5/-1] md:row-start-2 min-[85.375rem]:col-auto min-[85.375rem]:row-auto',
        oneLineOnly: 'hidden min-[85.375rem]:block',
      };
}

interface Comp {
  source?: 'data' | 'editorial';
  slug: string;
  clusterKey: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  pickRate?: number | null;
  winShare?: number | null;
  top4Share?: number | null;
  avgLevel?: number | null;
  avgLastRound?: number | null;
  typicalUnits: {
    characterId: string;
    count: number | unknown;
    carryItemGames?: number | unknown;
    gamesWithUnit?: number | unknown;
    carryItemGamesAll?: number | unknown;
    tankItemGames?: number | unknown;
    topItems?: { apiName: string; count: number | unknown }[];
  }[];
  // Vorpatch-Vergleich (tft-comp-families attachPatchDeltas).
  delta?: PatchDelta | null;
  // Core/Flex je Unit, gerechnet in tft-comp-families.ts ueber die Build-Gruppe
  // des gezeigten Boards. Fehlt es, keine Rahmen (CoreFlexGroups).
  coreFlex?: Record<string, 'core' | 'flex'>;
}

const safeCount = (v: unknown): number => (typeof v === 'number' ? v : 1);


function prettyTrait(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''); }
function prettyChar(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''); }

function extractTraitVariant(traitApiName: string, traitDisplayName: string): string | null {
  const stripped = traitApiName.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
  if (!stripped.includes('_')) return null;
  const variant = stripped.split('_').slice(1).join(' ');
  if (!variant) return null;
  if (variant.toLowerCase() === traitDisplayName.toLowerCase()) return null;
  return variant;
}

// descriptorTag + rerollLevelForCost ausgelagert nach app/lib/tft-comp-descriptor.ts

export default function CompRow({
  comp, rank, assets, href, deltaView = null, dayDelta = null,
  expandToggle = null,
  compareSelected = false,
  onCompareToggle = null,
  roles: rolesProp = null,
  nameTrait = null,
  nameSuffix = null,
  boardToggle = null,
  onGuide,
}: {
  comp: Comp;
  rank: number;
  assets: TftAssetsBundle | null;
  href: string;
  deltaView?: DeltaView | null;
  // Tages-Pfeil unter der Ø-Zahl (nur Hauptzeilen des Comps-Reiters); null = keine
  // Pfeilzeile.
  dayDelta?: DayDeltaView | null;
  // Optional Drop-Down-Toggle (für CompFamilyRow). Wenn gesetzt, rendert
  // CompRow einen Pfeil-Button rechts. Click auf den Pfeil triggert onToggle
  // (mit stopPropagation), Click auf den Rest der Card navigiert weiterhin
  // zur Detail-Page wie gewohnt.
  expandToggle?: { expanded: boolean; onToggle: () => void } | null;
  // Compare-Selection (User-Flow für /tft/comps/compare): wenn
  // onCompareToggle gesetzt, rendert die Card einen Compare-Toggle-Button.
  // compareSelected steuert visuelles Highlight + Title-Text.
  compareSelected?: boolean;
  onCompareToggle?: (() => void) | null;
  // Rollen der ganzen Familie (CompFamilyRow reicht sie fuer die Hauptzeile
  // durch, weil deren Spielzahl die Familien-Summe ist). Fehlt es, rechnet die
  // Zeile ihre Rollen aus den eigenen Units.
  roles?: CompRoles | null;
  // Trait im Namen der Hauptzeile = Trait der Familie. Eine Katalog-Comp hat
  // Zeilen mit verschiedenen Traits; ohne das hiesse die Zeile nach dem Trait
  // ihrer Hauptvariante, die Detailseite aber nach der Comp. Fehlt es, der
  // Trait der eigenen Kennung.
  nameTrait?: string | null;
  // Key-Carry in Klammern, wenn eine andere Familie gleich heisst
  // (CompFamily.nameSuffix); nur Hauptzeilen.
  nameSuffix?: string | null;
  // Knopf fuer das Aufstellungsbrett (CompBoardPanel). Das Brett selbst rendert
  // CompFamilyRow unter der Zeile — ausserhalb des role=link-Containers.
  // onPrefetch laedt beim Zeigen/Fokussieren vor (150 ms Verzoegerung).
  boardToggle?: { expanded: boolean; onToggle: () => void; onPrefetch?: () => void; controlsId: string } | null;
  // Meldet die MetaTFT-Comp dieser Zeile (null = keine), sobald die
  // Anleitungen geladen sind — das Aufstellungsbrett nagelt sie fest.
  onGuide?: (guideId: string | null) => void;
}) {
  const { t, withLang, lang } = useI18n();
  const router = useRouter();
  const parts = parseClusterKey(comp.clusterKey);
  const shownTrait = nameTrait ?? parts?.trait ?? null;
  const traitMeta = shownTrait && assets ? assets.traits[shownTrait] : null;
  const traitName = traitMeta?.name || (shownTrait ? prettyTrait(shownTrait) : 'Unknown');
  const traitVariant = shownTrait ? extractTraitVariant(shownTrait, traitName) : null;

  // Curated guide indicator: tiny difficulty badge in the header when this
  // comp has an editorial slug-map entry pointing at a tftacademy guide.
  // Cached bundle load — runs once per page session despite N rows.
  const [guideBundle, setGuideBundle] = useState<Awaited<ReturnType<typeof loadCompGuidesBundle>> | null>(null);
  useEffect(() => { loadCompGuidesBundle().then(setGuideBundle); }, []);
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPrefetch = () => {
    if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
    prefetchTimer.current = null;
  };
  useEffect(() => cancelPrefetch, []);
  // Display-Name aus dem zentralen Helper (matched In-Game-Variant aus desc).
  // Plus tooltip-Text damit Mouse-over über den Comp-Header die Trait-
  // Beschreibung dieser Constellation zeigt.
  const traitDisplay = shownTrait ? tftTraitDisplayName(assets, shownTrait, lang) : traitName;
  const traitTooltip = shownTrait ? tftTraitDescription(assets, shownTrait, lang) : '';

  // Carries und Tank-Traeger an den Items erkannt (tft-comp-roles), nicht am
  // Cluster-Key — der traegt nur eine Unit und lag bei Zwei-Carry-Comps oft
  // daneben. Der Name nennt hoechstens zwei, staerkster zuerst.
  const isComponent = componentCheckFromItems(assets?.items);
  const roles: CompRoles = rolesProp
    ?? computeRoles(comp.typicalUnits, comp.games, { set: assets?.set, isComponent, keyCarry: parts?.carry });
  const named = namedCarries(roles, parts?.carry);
  const typicalUnits = (() => {
    const all = [...(comp.typicalUnits || [])].map(u => ({
      ...u,
      _c: safeCount(u.count),
      _carry: typeof (u as any).carryItemGames === 'number' ? (u as any).carryItemGames : 0,
    }));
    // Die 9 meistgespielten, nach Wichtigkeit (User 18.10.2026: „alle
    // Champions nach Priorität“): genannte Carries wie im Namen → weitere
    // Item-Traeger → Tanks → Rest nach Anteil, Gleichstand Kosten/Name.
    // Bis dahin Kosten aufsteigend (User 2026-06-20). Die Core- und
    // Flex-Rahmen (CoreFlexGroups) behalten die Reihenfolge je Gruppe.
    const costOf = (cid: string) => assets?.champions[cid]?.cost ?? 1;
    const nameOf = (cid: string) =>
      (assets?.champions[cid]?.name || cid.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '')).toLowerCase();
    const top = all.sort((a, b) => b._c - a._c).slice(0, 9);
    return sortUnitsByImportance(top, roles, named, { set: assets?.set, isComponent, costOf, nameOf });
  })();
  // Guide nur bei passendem Brett (resolveGuideId), Carries wie im Namen.
  const guideMatch = parts
    ? findCompGuide(guideBundle, { trait: parts.trait, carry: parts.carry }, (comp.typicalUnits || []).map(u => u.characterId), named,
        guideStyleFromUnits(parts.carry, comp.typicalUnits))
    : null;
  const guideSlug = guideBundle?.bundle ? guideMatch?.slug ?? null : undefined;
  useEffect(() => {
    if (onGuide && guideSlug !== undefined) onGuide(guideSlug);
  }, [onGuide, guideSlug]);
  // „(mit X)" nur, wenn X nicht schon im Namen steht.
  const secondaryCid = parts?.secondary && !named.includes(parts.secondary) ? parts.secondary : null;
  const secondaryChamp = secondaryCid && assets ? assets.champions[secondaryCid] : null;
  const secondaryName = tftLabel(secondaryChamp, lang) || (secondaryCid ? prettyChar(secondaryCid) : null);
  const carrySet = new Set(roles.carries.length > 0 ? roles.carries : named);
  const carryCid = named[0] || null;
  const carry = carryCid && assets ? assets.champions[carryCid] : null;
  const carryNameOf = (cid: string) => tftLabel(assets?.champions[cid], lang) || prettyChar(cid);
  const carryUrl = tftChampionTileUrl(assets, carry);

  // Tier nach Ø (tft-tier-letter.ts). Hauptzeile: comp traegt die Familienwerte
  // (tft-comp-families), Unterzeilen ihre eigenen. Ohne Buchstaben (unter der
  // Mindest-Spielzahl) neutral, damit die Ø-Zahl kein Tier vortaeuscht.
  const tierLetter: TierLetter | null = tierLetterOf({ avgPlacement: comp.avgPlacement, games: comp.games }, 'comps');
  const tierColor = tierLetter ? TIER_COLORS[tierLetter] : TIER_NONE_COLOR;
  const tier = { label: tierLetter ?? '—', color: tierColor };
  const winShareTip = comp.winShare != null
    ? t('tft.shares.winShareTooltip.comp').replace('{share}', (comp.winShare * 100).toFixed(1))
    : undefined;
  const top4ShareTip = comp.top4Share != null
    ? t('tft.shares.top4ShareTooltip.comp').replace('{share}', (comp.top4Share * 100).toFixed(1))
    : undefined;
  // Rate des Primary-Carry (aus cluster_key) für „Items Dep"-Descriptor.
  // 0 wenn die Primary-Unit < 5 Spiele hat (zu sparse für eine verlässliche Rate).
  const primaryUnit = typicalUnits.find(u => u.characterId === carryCid);
  const carryItemRate = primaryUnit && primaryUnit._c >= 5
    ? primaryUnit._carry / primaryUnit._c
    : 0;
  const descriptor = descriptorTag({
    avgLevel: comp.avgLevel,
    top1Rate: comp.top1Rate,
    top4Rate: comp.top4Rate,
    carryCost: carry?.cost,
    carryItemRate,
    carryStar: parts?.carryStar,
  });

  // Aufstellungs-Knopf: Desktop in der Aktions-Leiste, mobil links in der
  // Werte-Zeile. Tastatur-Ereignisse nicht an die Zeile weiterreichen, sonst
  // oeffnet Enter auf dem Knopf die Detailseite.
  const grid = compListGrid(!!deltaView);
  // Δ-Wert einmal gebaut: eigene Spalte ab 768 px, Werte-Zeile bei 640–767 px.
  const deltaValue = (() => {
    // Waehrend des Ladens leer: die Zeile steht schon, die Spalte fuellt sich.
    if (!deltaView || deltaView.loading) return null;
    const v = comp.delta ?? null;
    const tooltip = deltaTooltip(v, deltaView.pair, t, lang);
    // Kein „NEU" bei Comps (tft-patch-delta.ts deltaFromSums).
    if (v?.deltaAvgPlace == null) {
      return <span className="text-fg-faint" title={tooltip}>—</span>;
    }
    // Lower placement = improvement → green ▲; higher = regression → red ▼.
    const better = v.deltaAvgPlace < 0;
    return (
      <span style={{ color: better ? '#3ecf8e' : 'var(--pos-loss-text)' }} className="font-medium" title={tooltip}>
        {better ? '▲' : '▼'} {Math.abs(v.deltaAvgPlace).toFixed(2)}
      </span>
    );
  })();
  // Vergleich, Vorplanen, Merken — in der Aktions-Leiste und bei 640–767 px in
  // der Werte-Zeile (dort sonst nur der Brett-Knopf).
  const extraButtons = (
    <>
      {onCompareToggle && (
        <button
          type="button"
          onClick={e => { e.stopPropagation(); onCompareToggle(); }}
          className="w-8 h-8 flex items-center justify-center rounded-md transition-colors flex-shrink-0"
          style={{
            color: compareSelected ? 'var(--accent)' : 'var(--fg-secondary)',
            backgroundColor: compareSelected ? 'rgb(var(--accent-rgb) / 14%)' : 'var(--surface-overlay)',
            border: `1px solid ${compareSelected ? 'rgb(var(--accent-rgb) / 60%)' : 'var(--fg-faint)'}`,
          }}
          title={
            compareSelected
              ? t('tft.compare.tooltip.selected')
              : t('tft.compare.tooltip.toggle')
          }
          aria-pressed={compareSelected}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="17 1 21 5 17 9" />
            <path d="M3 11V9a4 4 0 0 1 4-4h14" />
            <polyline points="7 23 3 19 7 15" />
            <path d="M21 13v2a4 4 0 0 1-4 4H3" />
          </svg>
        </button>
      )}
      <PlanAheadButton
        characterIds={typicalUnits.slice(0, 10).map(u => u.characterId)}
        setNumber={assets?.set ?? CURRENT_SET}
        assets={assets}
        size="lg"
      />
      <BookmarkButton
        type="comp"
        bookmarkKey={comp.slug}
        label={`${traitDisplay}${named.length ? ` · ${named.map(carryNameOf).join(' & ')}` : ''}${nameSuffix ? ` (${carryNameOf(nameSuffix)})` : ''}`}
        size="lg"
      />
    </>
  );
  const boardButton = (mobile: boolean) => {
    if (!boardToggle) return null;
    const label = t(boardToggle.expanded ? 'tft.comps.positioning.hide' : 'tft.comps.positioning.show');
    return (
      <button
        type="button"
        onClick={e => { e.stopPropagation(); boardToggle.onToggle(); }}
        onKeyDown={e => e.stopPropagation()}
        onPointerEnter={e => {
          if (e.pointerType === 'touch' || !boardToggle.onPrefetch) return;
          if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
          prefetchTimer.current = setTimeout(boardToggle.onPrefetch, 150);
        }}
        onPointerLeave={cancelPrefetch}
        onFocus={() => {
          if (!boardToggle.onPrefetch) return;
          if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
          prefetchTimer.current = setTimeout(boardToggle.onPrefetch, 150);
        }}
        onBlur={cancelPrefetch}
        className={`${mobile ? 'w-9 h-9 mr-auto' : 'w-8 h-8'} flex items-center justify-center rounded-md transition-colors flex-shrink-0`}
        style={{
          color: boardToggle.expanded ? 'var(--accent)' : 'var(--fg-secondary)',
          backgroundColor: boardToggle.expanded ? 'rgb(var(--accent-rgb) / 14%)' : 'var(--surface-overlay)',
          border: `1px solid ${boardToggle.expanded ? 'rgb(var(--accent-rgb) / 60%)' : 'var(--fg-faint)'}`,
        }}
        title={label}
        aria-label={label}
        aria-expanded={boardToggle.expanded}
        aria-controls={boardToggle.controlsId}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 2.5l3.5 2v4L7 10.5l-3.5-2v-4z" />
          <path d="M17 2.5l3.5 2v4L17 10.5l-3.5-2v-4z" />
          <path d="M12 13.5l3.5 2v4L12 21.5l-3.5-2v-4z" />
        </svg>
      </button>
    );
  };

  // Outer wrapper used to be an <a href>, which produced invalid HTML
  // (nested <a> for the carry + 9 unit tiles inside). Replaced with a div that
  // mimics native anchor behavior: Cmd/Ctrl/Mid-click opens in a new tab,
  // Enter/Space activates, focus ring stays visible for keyboard nav.
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={(e) => {
        if (e.defaultPrevented) return;
        if (e.metaKey || e.ctrlKey) {
          window.open(withLang(href), '_blank', 'noopener');
          return;
        }
        router.push(withLang(href));
      }}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          window.open(withLang(href), '_blank', 'noopener');
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          router.push(withLang(href));
        }
      }}
      className="block px-2.5 sm:px-3.5 py-2.5 sm:py-3 rounded-md border border-border-subtle bg-surface-comp-row hover:bg-surface-comp-row-hover hover:border-accent-a40 transition-colors text-xs sm:text-sm cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-a60"
    >
      {/* Mobile: stacked. Desktop: tight horizontal row.
          Großes Carry-Portrait raus — der Carry erscheint sowieso in der
          typicalUnits-Strip mit lila Border + seinen Items. Doppelt =
          Augen-Lärm + verwirrend (Identifikation einmal über Portrait,
          einmal über Tile in Reihe). Grid-Spalte (vormals 2.5rem)
          entsprechend entfernt. */}
      <div className={`grid grid-cols-[1.5rem_2.5rem_minmax(7rem,1fr)_minmax(0,auto)_auto] ${grid.cols} items-center gap-2.5 md:gap-3`}>
        {/* Rang ist eine Ordnungszahl, kein Messwert — vorher trug er als
            einzige Zahl der Zeile font-medium, während top4/top1 in Regular
            standen. Die Hierarchie zeigte also auf die unwichtigste Zahl. */}
        <div className="text-fg-muted tabular-nums text-right text-[13px]">{rank > 0 ? rank : ''}</div>
        <div
          className="w-10 h-10 rounded-lg flex items-center justify-center font-bold text-lg leading-none shadow-sm"
          style={{ color: tier.color, backgroundColor: `${withAlpha(tier.color, 0x28)}`, border: `1.5px solid ${withAlpha(tier.color, 0x55)}` }}
          title={tierLetter ? t(TIER_TOOLTIP_KEY[tierLetter]) : t('tft.tier.tooltip.empty')}
        >
          {tier.label}
        </div>
        <div className="min-w-0 leading-tight flex items-center gap-2">
        <div className="min-w-0 flex-1 leading-tight">
          {/* Trait und Carry standen beide in font-semibold und unterschieden
              sich nur über zwei benachbarte Grautöne. Der Carry ist die
              Identität der Comp, das Trait der Kontext — deshalb Carry weiß +
              semibold, Trait eine Stufe leichter. Größen bleiben unverändert. */}
          <div className="text-fg-primary font-semibold text-sm sm:text-[15px] truncate">
            {/* Echter Link fuer Suchmaschinen, die der Zeile (div role=link)
                nicht folgen. Nur der Name, weil in den Unit-Kacheln schon
                Links stecken. Nicht fokussierbar, die Tastatur bedient die
                Zeile; stopPropagation, sonst oeffnet die Zeile das Ziel bei
                Strg-/Mittelklick ein zweites Mal. */}
            <Link
              href={withLang(href)}
              prefetch={false}
              tabIndex={-1}
              onClick={e => e.stopPropagation()}
              onAuxClick={e => e.stopPropagation()}
            >
              <span {...tipAttrs('trait', shownTrait, { title: traitTooltip || null })} className="text-fg-bright font-medium">{traitDisplay}</span>
              <span className="text-fg-faint mx-1">·</span>
              {named.map((cid, i) => (
                <span key={cid}>
                  {i > 0 && <span className="text-fg-faint mx-1">&amp;</span>}
                  <span {...tipAttrs('unit', cid, { title: tftChampionTooltip(assets, cid) || null })} className="text-fg-primary">
                    {carryNameOf(cid)}
                  </span>
                </span>
              ))}
            </Link>
            {parts?.carryStar === 3 && (
              <span
                className="ml-1 inline-flex items-center px-1 py-[1px] rounded text-[9px] font-semibold tabular-nums align-middle"
                style={{ color: '#e0c75a', backgroundColor: 'rgba(224,199,90,0.15)', border: '1px solid rgba(224,199,90,0.4)' }}
                title="3-Star Reroll-Variante"
              >
                3★
              </span>
            )}
            {shownAugmentSlug(parts?.augmentSlug) && (() => {
              const augSlug = shownAugmentSlug(parts?.augmentSlug)!;
              const apiName = compDefiningAugmentApiNameFromSlug(augSlug);
              const augMeta = apiName && assets ? assets.items[apiName] : null;
              const augName = augMeta?.name || augSlug;
              return (
                <span
                  className="ml-1 inline-flex items-center px-1.5 py-[1px] rounded text-[9px] font-medium align-middle"
                  style={{ color: '#c39bff', backgroundColor: 'rgba(123,97,255,0.12)', border: '1px solid rgba(123,97,255,0.4)' }}
                  title={formatTftDesc(augMeta?.desc) || undefined}
                >
                  {augName}
                </span>
              );
            })()}
            {secondaryName && (
              <span className="text-fg-secondary text-[11px] font-normal ml-1">
                {(t('tft.comp.withSecondary') as string).replace('{name}', secondaryName)}
              </span>
            )}
            {guideMatch?.guide?.difficulty && (
              <span
                className="ml-1 inline-flex items-center px-1.5 py-[1px] rounded text-[9px] font-medium align-middle"
                style={{
                  color: difficultyColor(guideMatch.guide.difficulty, true),
                  backgroundColor: `${withAlpha(difficultyColor(guideMatch.guide.difficulty), 0x1f)}`,
                  border: `1px solid ${withAlpha(difficultyColor(guideMatch.guide.difficulty), 0x40)}`,
                }}
              >
                {t(`tft.comp.difficulty.${guideMatch.guide.difficulty}` as any) || guideMatch.guide.difficulty}
              </span>
            )}
          </div>
          {(nameSuffix || descriptor || comp.avgLevel != null) && (
            <div className="flex items-center gap-1.5 mt-0.5 text-[10px] tabular-nums min-w-0">
              {/* Namens-Zusatz gleichnamiger Comps (User 06.12.2026: zweite
                  Zeile statt Klammer im Namen, der sonst abgeschnitten wurde). */}
              {nameSuffix && (
                <>
                  <span {...tipAttrs('unit', nameSuffix, { title: tftChampionTooltip(assets, nameSuffix) || null })} className="text-fg-secondary truncate">
                    {(t('tft.comp.withCarry') as string).replace('{name}', carryNameOf(nameSuffix))}
                  </span>
                  {(descriptor || comp.avgLevel != null) && <span className="text-fg-faint" aria-hidden="true">·</span>}
                </>
              )}
              {descriptor && (
                <span
                  className="px-1.5 py-[1px] rounded text-[10px] font-medium"
                  style={{ color: descriptor.color, backgroundColor: `${withAlpha(descriptor.color, 0x1f)}`, border: `1px solid ${withAlpha(descriptor.color, 0x40)}` }}
                >
                  {descriptor.label}
                </span>
              )}
              {comp.avgLevel != null && (
                <span className="text-fg-muted">Lvl Ø {comp.avgLevel.toFixed(1)}</span>
              )}
            </div>
          )}
        </div>
        {expandToggle && (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              expandToggle.onToggle();
            }}
            className="w-9 h-9 flex items-center justify-center rounded-md transition-all flex-shrink-0 hover:scale-110"
            aria-expanded={expandToggle.expanded}
            aria-label={expandToggle.expanded ? 'Varianten einklappen' : 'Varianten ausklappen'}
            style={{
              color: '#f97316',
              backgroundColor: expandToggle.expanded ? 'rgba(249,115,22,0.22)' : 'rgba(249,115,22,0.10)',
              border: '1.5px solid rgba(249,115,22,0.55)',
            }}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-5 h-5 transition-transform duration-200"
              style={{ transform: expandToggle.expanded ? 'rotate(180deg)' : 'rotate(0)' }}
              aria-hidden="true"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        )}
        </div>
        {/* Handy: Units als eigene Zeile ueber die volle Breite, unter Name und
            Werten (User 2026-10-10) — in der schmalen Spalte neben dem Namen
            passte mit Rahmen nur noch eine Unit je Zeile. Ab 768 px zweite
            Zeile links, ab 1366 px eigene Spalte (compListGrid). */}
        <CoreFlexGroups
          className={`col-span-full order-last md:order-none ${grid.units}`}
          units={typicalUnits}
          kinds={comp.coreFlex}
          forceCore={forcedCoreIds(typicalUnits, roles, named, isComponent)}
          renderUnit={u => {
            const ch = findChampion(assets, u.characterId);
            const isCarry = carrySet.has(u.characterId);
            const url = tftChampionTileUrl(assets, ch);
            const items = shownItems(u, roles, isComponent, 3);
            const showDouble = (((u as unknown) as { multiplicity?: number }).multiplicity ?? 1) >= 1.5;
            // 3★-Marker aus unseren eigenen Spieldaten (star3Games/gamesWithUnit).
            // Kein Platzhalter fuer Units ohne Marker: die Kachel hat feste
            // Groesse, das Badge sitzt absolut — es verschiebt nichts.
            const showThreeStar = isThreeStarUnit(u as unknown as { gamesWithUnit?: unknown; star3Games?: unknown });
            return (
              <div
                key={u.characterId}
                className="flex flex-col items-center gap-1 flex-shrink-0"
              >
                <AppLink
                  href={withLang(`/tft/units/${encodeURIComponent(u.characterId)}`)}
                  onClick={e => e.stopPropagation()}
                  className="w-10 h-10 rounded-md border-2 overflow-hidden block hover:scale-110 transition-transform relative shadow-sm focus-visible:ring-2 focus-visible:ring-accent-a60"
                  style={{ borderColor: isCarry ? '#c39bff' : (ch ? costColorOf(ch.cost) : 'var(--border-subtle)') }}
                  {...tipAttrs('unit', u.characterId, { star: showThreeStar ? 3 : null, title: tftLabel(ch, lang) || u.characterId })}
                >
                  {url && <img src={url} alt={tftLabel(ch, lang) || ''} className="w-full h-full object-cover" />}
                  <UnitUnlockLock assets={assets} id={u.characterId} />
                  <UnitHeroBadge assets={assets} unit={u} items={items.map(it => it.apiName)} />
                  {showThreeStar && (
                    <div className="absolute -top-1 -left-1 bg-star3-badge text-black text-[11px] font-bold rounded-full px-[4px] h-[18px] min-w-[18px] flex items-center justify-center shadow leading-none">
                      3★
                    </div>
                  )}
                  {showDouble && (
                    <div className="absolute -bottom-1 -right-1 bg-accent-fill text-white text-[8px] font-bold rounded-full w-4 h-4 flex items-center justify-center shadow leading-none">
                      ×2
                    </div>
                  )}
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
                          onClick={e => e.stopPropagation()}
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
          }}
        />

        {/* Stats: mobile = single column on the right; desktop = 4-5 columns */}
        <div className="hidden md:block text-center tabular-nums font-semibold text-lg" style={{ color: tier.color }}>
          {comp.avgPlacement != null ? comp.avgPlacement.toFixed(2) : '—'}
          {dayDelta && <CompDayDelta view={dayDelta} />}
        </div>
        {/* Drei Stufen statt vier fast gleicher Grautöne, alle in identischer
            Schriftgröße wie vorher:
            Entscheidungswerte (Top4/Top1) hell + semibold,
            Kontextwert (Pickrate) sekundär + medium,
            Stichprobe (Games) gedämpft + regular. */}
        <div className="hidden md:block text-center tabular-nums text-fg-bright font-semibold text-[13px]" title={top4ShareTip}>
          {comp.top4Rate != null ? `${(comp.top4Rate * 100).toFixed(0)}%` : '—'}
        </div>
        <div className="hidden md:block text-center tabular-nums text-fg-bright font-semibold text-[13px]" title={winShareTip}>
          {comp.top1Rate != null ? `${(comp.top1Rate * 100).toFixed(0)}%` : '—'}
        </div>
        {/* Spiele oben, Pickrate direkt darunter (User 03.11.2026), Groessen
            und Farben wie vorher in zwei eigenen Spalten. */}
        <div className="hidden md:flex flex-col items-center tabular-nums text-[13px] leading-tight">
          <span className="text-fg-bright">{comp.games}</span>
          <span className="text-fg-secondary font-medium">
            {comp.pickRate != null ? `${(comp.pickRate * 100).toFixed(2)}%` : '—'}
          </span>
        </div>
        {deltaView && (
          <div className="hidden md:block text-center tabular-nums">
            {deltaValue}
          </div>
        )}
        {/* Aktions-Leiste: alle drei Buttons gleich gross (32px) und mit
            derselben Flaeche/Border, damit sie als EINE Leiste lesbar sind —
            vorher waren es 28/24/20px in drei verschiedenen Behandlungen.
            Die gefuellte Accent-Flaeche bleibt allein dem Compare-Zustand
            "ausgewaehlt" vorbehalten; Copy traegt Accent nur als Kontur, sonst
            saehe es aus wie ein aktivierter Toggle. */}
        <div className={`hidden md:flex items-center justify-end gap-1.5 ${grid.actions}`}>
          {boardButton(false)}
          {extraButtons}
        </div>

        {/* Mobile-only inline stats; bei 640–767 px zusaetzlich Δ und die
            drei Knoepfe, die sonst nur in der Aktions-Leiste stehen. */}
        <div className="md:hidden flex items-center gap-2.5 col-span-full justify-end tabular-nums">
          {boardButton(true)}
          <span className={`font-semibold text-lg text-center ${dayDelta ? 'leading-tight' : ''}`} style={{ color: tier.color }}>
            {comp.avgPlacement != null ? comp.avgPlacement.toFixed(2) : '—'}
            {dayDelta && <CompDayDelta view={dayDelta} />}
          </span>
          {/* Gleiche drei Stufen wie Desktop. Die Pickrate stand mobil auf
              demselben Hellton wie Top4 und wirkte dadurch gleich wichtig. */}
          <span className="text-fg-bright font-semibold">
            {comp.top4Rate != null ? `${(comp.top4Rate * 100).toFixed(0)}%` : '—'}
          </span>
          {/* Spiele ueber Pickrate wie ab 768 px (User 03.11.2026). */}
          <span className="inline-flex flex-col items-end leading-tight">
            <span className="text-fg-muted">{comp.games}</span>
            <span className="text-fg-secondary font-medium">
              {comp.pickRate != null ? `${(comp.pickRate * 100).toFixed(1)}%` : '—'}
            </span>
          </span>
          {deltaView && <span className="hidden sm:inline">{deltaValue}</span>}
          <div className="hidden sm:flex items-center gap-1.5">{extraButtons}</div>
        </div>
      </div>
    </div>
  );
}

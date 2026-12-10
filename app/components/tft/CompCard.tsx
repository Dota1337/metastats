'use client';
import { useEffect, useState } from 'react';
import { withAlpha } from '../../lib/color';
import { useRouter } from 'next/navigation';
import type { TftAssetsBundle } from '../../lib/tft-cdragon';
import { tftIconUrl, tftChampionTileUrl, findChampion, findItem, tftLabel, tftTraitDisplayName, tftTraitDescription, tftChampionTooltip, formatTftDesc } from '../../lib/tft-cdragon';
import { costColor as costColorOf } from '../../lib/tft-ui';
import { tierLetterOf, TIER_COLORS } from '../../lib/tft-tier-letter';
import { CURRENT_SET } from '../../lib/current-set';
import { useI18n } from '../../lib/i18n';
import { compDefiningAugmentApiNameFromSlug, shownAugmentSlug } from '../../lib/tft-comp-defining-augments';
import PlanAheadButton from './PlanAheadButton';
import { isThreeStarUnit } from '../../lib/tft-cluster';
import { compCarryLabel, compHeading } from '../../lib/tft-comp-heading';
import { traitPath } from '../../lib/tft-trait-path';
import { loadCompGuidesBundle, findCompGuide, difficultyColor, guideStyleFromUnits } from '../../lib/tft-comp-guides';
import { shownItems, coreFlexMap, forcedCoreIds, sortUnitsByImportance } from '../../lib/tft-comp-roles';
import CoreFlexGroups from './CoreFlexGroups';
import { tipAttrs } from '../../lib/tft-tip';
import UnitUnlockLock from './UnitUnlockLock';
import UnitHeroBadge from './UnitHeroBadge';
import AppLink from '../AppLink';

interface CompVelocity {
  deltaAvgPlace: number | null;
  avgPlaceNow: number | null;
  avgPlacePrev: number | null;
  isNew: boolean;
  gamesNow: number;
  gamesPrev: number;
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
  typicalUnits: {
    characterId: string;
    count: number | unknown;
    carryItemGames?: number | unknown;
    topItems?: { apiName: string; count: number | unknown }[];
  }[];
  typicalAugments: { apiName: string; count: number | unknown; sumPlacement?: number | unknown }[];
  carryItems: { items: string[]; count: number | unknown }[];
  authorName?: string;
  velocity?: CompVelocity | null;
}

const safeCount = (v: unknown): number => (typeof v === 'number' ? v : 1);

// Dieselbe Regel wie Liste, Uebersicht und Companion (tft-tier-letter.ts) —
// bis 20.10.2026 rechnete der Kopf eigene Grenzen (Elder Dragon: Liste B,
// Kopf A). Ohne Buchstaben (Ø fehlt oder unter der Mindest-Spielzahl) „?".
function tierBadge(avgPlacement: number | null, games: number): { label: string; color: string; bg: string } {
  const letter = tierLetterOf({ avgPlacement, games }, 'comps');
  if (!letter) return { label: '?', color: 'var(--fg-faint)', bg: 'var(--surface-overlay)' };
  const color = TIER_COLORS[letter];
  return { label: letter, color, bg: withAlpha(color, 0x26) };
}

export default function CompCard({
  comp, rank, assets, href, showVelocity = false, velocityShift = 0, dna, stats, nameSuffix = null,
}: {
  comp: Comp;
  rank?: number;
  assets: TftAssetsBundle | null;
  href?: string;
  // When true the card renders an additional Δ pill at the end of the stats
  // strip. Drives the landing-page Δ-comparison feature so the StatsFilterBar's
  // velocity dropdown actually has a visible effect.
  showVelocity?: boolean;
  velocityShift?: number;
  // Comp-DNA rechts neben den Werten, nur ab 1440 px (User 2026-10-10);
  // darunter zeigt die Detailseite sie in der Analyse.
  dna?: React.ReactNode;
  // Detailseite „Perfekt getroffen“: Spiele, Avg, Top 4 und Sieg aus diesen
  // Zahlen. Rollen, Core/Flex, Pick und Tier-Farbe bleiben bei `comp`.
  stats?: { games: number; avgPlacement: number | null; top4Rate: number | null; top1Rate: number | null } | null;
  // Key-Carry, wenn eine andere Comp der Liste gleich heisst (Startdaten,
  // comp-detail-data.ts) — wie in der Liste, Form wie der zweite Carry.
  nameSuffix?: string | null;
}) {
  const { t, withLang, lang } = useI18n();
  const router = useRouter();
  // Carries an den Items erkannt (tft-comp-roles), wie in der Liste — der
  // Key traegt nur eine Unit und lag bei Zwei-Carry-Comps oft daneben.
  // Dieselbe Regel nennt der Seitentitel (compHeadingText, page.tsx).
  const { parts, isComponent, roles, named } = compHeading(comp, assets);
  const carrySet = new Set(roles.carries.length > 0 ? roles.carries : named);
  const carryNameOf = (cid: string) => compCarryLabel(assets, cid, lang);
  const traitMeta = parts && assets ? assets.traits[parts.trait] : null;
  // Curated guide indicator: tiny difficulty badge in the header when this
  // comp has an editorial slug-map entry pointing at a tftacademy guide.
  const [guideBundle, setGuideBundle] = useState<Awaited<ReturnType<typeof loadCompGuidesBundle>> | null>(null);
  useEffect(() => { loadCompGuidesBundle().then(setGuideBundle); }, []);
  // Guide: zuerst ueber die erkannten Carries, dann ueber den Key-Carry;
  // gilt nur bei passendem Brett (resolveGuideId).
  const guideMatch = parts
    ? findCompGuide(guideBundle, { trait: parts.trait, carry: parts.carry }, comp.typicalUnits.map(u => u.characterId), named,
        guideStyleFromUnits(parts.carry, comp.typicalUnits))
    : null;
  // Stargazer (and similar themed traits) ships seven constellation variants
  // — Mountain, Serpent, Huntress, Medallion, Fountain, Wolf, Shield — all of
  // which share the same `name`. The constellation suffix lives in the
  // apiName, so we surface it explicitly: "Stargazer · Mountain 6" instead
  // of the ambiguous "Stargazer 6".
  const traitName = traitMeta?.name || (parts ? prettyTrait(parts.trait) : 'Unknown');
  const traitVariant = parts ? extractTraitVariant(parts.trait, traitName) : null;
  // Authoritativer Trait-Display + Tooltip-Text aus desc (matched In-Game-
  // Display für Stargazer-Constellations: Wolf→Boar, Shield→Altar).
  const traitDisplay = parts ? tftTraitDisplayName(assets, parts.trait, lang) : traitName;
  const traitTooltip = parts ? tftTraitDescription(assets, parts.trait, lang) : '';
  const tier = tierBadge(comp.avgPlacement, comp.games);
  const shown = stats ?? comp;

  const typicalUnits = (() => {
    const all = [...(comp.typicalUnits || [])].map(u => ({
      ...u,
      _c: safeCount(u.count),
      // carryItemGames is a real number-or-missing field — DON'T fall back to
      // 1 via safeCount, because that would put every unit into the carry
      // selection pool on old aggregator rows and pick the unit with the
      // lowest count as the carry.
      _carry: typeof (u as any).carryItemGames === 'number' ? (u as any).carryItemGames : 0,
    }));
    // Die 9 meistgespielten, angezeigt wie in der Comp-Liste (User
    // 2026-10-10, Board mit Core/Flex im Kopf): je Gruppe nach Wichtigkeit
    // (User 18.10.2026, sortUnitsByImportance), Gleichstand Kosten/Name.
    const costOf = (cid: string) => assets?.champions[cid]?.cost ?? 1;
    const nameOf = (cid: string) =>
      (assets?.champions[cid]?.name || prettyChar(cid)).toLowerCase();
    const top = all.sort((a, b) => b._c - a._c).slice(0, 9);
    return sortUnitsByImportance(top, roles, named, { set: assets?.set, isComponent, costOf, nameOf });
  })();
  // Core/Flex wie in der Liste: Anteil aus typicalUnits/games dieser Ansicht;
  // genannte Carries, Item-Traeger und 3★-Units stehen immer in Core.
  const coreFlexKinds = coreFlexMap(comp.typicalUnits, comp.games);
  // Kein Zaehler „6 Core / 3 Flex" mehr (User 19.10.2026): jede Box traegt
  // ihre Beschriftung selbst, der Zaehler sagte dasselbe doppelt.
  const coreForced = forcedCoreIds(typicalUnits, roles, named, isComponent);

  // Sub-Cluster: zweiter damage-carry aus dem clusterKey-Suffix (#<unitId>).
  // Wird im Comp-Header als „(mit <Name>)" hinter den Carries angezeigt,
  // ausser er steht schon im Namen.
  const secondaryCid = parts?.secondary && !named.includes(parts.secondary) ? parts.secondary : null;
  const secondaryChamp = secondaryCid && assets ? assets.champions[secondaryCid] : null;
  const secondaryName = tftLabel(secondaryChamp, lang) || (secondaryCid ? prettyChar(secondaryCid) : null);

  // Wrapper used to be an <a href> which nested ~40 inner <a> tags (carry,
  // trait, name, 9 unit tiles, up to 27 item tiles) — invalid HTML. When href
  // is provided we render a div with link semantics + router.push, preserving
  // Cmd/Ctrl/Mid-click → new tab and Enter/Space keyboard activation.
  const linkProps = href
    ? {
        role: 'link' as const,
        tabIndex: 0,
        onClick: (e: React.MouseEvent) => {
          if (e.defaultPrevented) return;
          if (e.metaKey || e.ctrlKey) {
            window.open(withLang(href), '_blank', 'noopener');
            return;
          }
          router.push(withLang(href));
        },
        onAuxClick: (e: React.MouseEvent) => {
          if (e.button === 1) {
            e.preventDefault();
            window.open(withLang(href), '_blank', 'noopener');
          }
        },
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            router.push(withLang(href));
          }
        },
      }
    : {};
  const interactiveClass = href
    ? 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-a60'
    : '';
  return (
    <div
      {...linkProps}
      className={`block bg-surface-base border border-border-subtle rounded-lg p-3 hover:border-accent-a40 transition-colors ${interactiveClass}`}
    >
      {/* Mobile: stack the carry header → units row → stats column vertically.
          Desktop: original 3-column grid keeps it dense. Ab 1440 px (User
          2026-10-10): Core/Flex untereinander und die Werte direkt rechts
          neben dem Board, rechts davon die Comp-DNA (Rest der Breite). */}
      <div className="flex flex-col sm:grid sm:grid-cols-[auto_1fr_auto] min-[90rem]:grid-cols-[auto_auto_auto_minmax(0,1fr)] gap-3 sm:gap-4 sm:items-center">
        <div className="flex items-center gap-3">
          {rank != null && <div className="text-fg-muted text-sm font-medium w-6 text-center">{rank}</div>}
          <div className="flex items-center justify-center w-10 h-10 rounded-lg font-bold text-base"
               style={{ color: tier.color, backgroundColor: tier.bg, border: `1px solid ${withAlpha(tier.color, 0x40)}` }}>
            {tier.label}
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1.5">
            {/* Einzige Ueberschrift der Comp-Seite (CompCard steht nur dort).
                h1 statt span fuer Suchmaschinen; Groesse und Gewicht kommen
                weiter aus den Klassen, die Basis-Styles setzen h1 zurueck. */}
            <h1 className="text-white text-sm font-medium truncate">
              {parts ? (
                <AppLink
                  href={withLang(traitPath(assets?.traits, parts.trait))}
                  onClick={e => e.stopPropagation()}
                  className="hover:text-accent transition-colors"
                  {...tipAttrs('trait', parts.trait, { title: traitTooltip || null })}
                >
                  {traitDisplay}
                </AppLink>
              ) : traitDisplay}
              {named.length > 0 && ' · '}{named.map((cid, i) => (
                <span key={cid}>
                  {i > 0 && ' & '}
                  <AppLink
                    href={withLang(`/tft/units/${encodeURIComponent(cid)}`)}
                    onClick={e => e.stopPropagation()}
                    className="hover:text-accent transition-colors"
                    {...tipAttrs('unit', cid, { title: tftChampionTooltip(assets, cid) || null })}
                  >
                    {carryNameOf(cid)}
                  </AppLink>
                </span>
              ))}
              {parts?.carryStar === 3 && (
                <span
                  className="ml-1 inline-flex items-center px-1 py-[1px] rounded text-[10px] font-semibold tabular-nums"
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
                    className="ml-1 inline-flex items-center px-1.5 py-[1px] rounded text-[10px] font-medium"
                    style={{ color: '#c39bff', backgroundColor: 'rgba(123,97,255,0.12)', border: '1px solid rgba(123,97,255,0.4)' }}
                    {...tipAttrs('augment', apiName, { title: formatTftDesc(augMeta?.desc) || null })}
                  >
                    {augName}
                  </span>
                );
              })()}
              {secondaryName && (
                <span className="text-fg-secondary text-xs ml-1.5">
                  {(t('tft.comp.withSecondary') as string).replace(
                    '{name}',
                    secondaryName,
                  )}
                </span>
              )}
              {nameSuffix && nameSuffix !== secondaryCid && !named.includes(nameSuffix) && (
                <span className="text-fg-secondary text-xs ml-1.5" {...tipAttrs('unit', nameSuffix, { title: tftChampionTooltip(assets, nameSuffix) || null })}>
                  {(t('tft.comp.withSecondary') as string).replace('{name}', carryNameOf(nameSuffix))}
                </span>
              )}
              {guideMatch?.guide?.difficulty && (
                <span
                  className="ml-1.5 inline-flex items-center px-1.5 py-[1px] rounded text-[10px] font-medium align-middle"
                  style={{
                    color: difficultyColor(guideMatch.guide.difficulty, true),
                    backgroundColor: `${withAlpha(difficultyColor(guideMatch.guide.difficulty), 0x1f)}`,
                    border: `1px solid ${withAlpha(difficultyColor(guideMatch.guide.difficulty), 0x40)}`,
                  }}
                >
                  {t(`tft.comp.difficulty.${guideMatch.guide.difficulty}` as any) || guideMatch.guide.difficulty}
                </span>
              )}
            </h1>
          </div>

          <CoreFlexGroups
            className="mb-1.5"
            units={typicalUnits}
            kinds={coreFlexKinds}
            forceCore={coreForced}
            renderUnit={u => {
              const ch = findChampion(assets, u.characterId);
              const isCarry = carrySet.has(u.characterId);
              const url = tftChampionTileUrl(assets, ch);
              const items = shownItems(u, roles, isComponent, 3);
              // Multiplicity ≥ 1.5 → Two-Tanky-Variante (zweite 2★-Kopie via
              // Augment). Backward-Compat: alte Snapshots ohne multiplicity → 1.
              const showDouble = (((u as unknown) as { multiplicity?: number }).multiplicity ?? 1) >= 1.5;
              // 3★-Abzeichen wie in der Liste — sonst stuende eine Unit ohne
              // sichtbaren Grund im Core-Rahmen.
              const showThreeStar = isThreeStarUnit(u as unknown as { gamesWithUnit?: unknown; star3Games?: unknown });
              return (
                // Unit-Link und Item-Links sind Geschwister, nicht verschachtelt:
                // ein <a> im <a> ist ungültiges HTML und hat die Hydration
                // brechen lassen. Die Spalte bleibt der Hover-/Layout-Container,
                // verlinkt wird die Kachel selbst.
                <div
                  key={u.characterId}
                  className="flex flex-col items-center gap-0.5 hover:scale-105 transition"
                >
                  <AppLink
                    href={withLang(`/tft/units/${encodeURIComponent(u.characterId)}`)}
                    onClick={e => e.stopPropagation()}
                    className="block"
                    {...tipAttrs('unit', u.characterId, { star: showThreeStar ? 3 : null, title: tftLabel(ch, lang) || u.characterId })}
                  >
                    <div
                      className="w-11 h-11 rounded border-2 overflow-hidden relative"
                      style={{ borderColor: isCarry ? '#c39bff' : (ch ? costColorOf(ch.cost) : 'var(--border-subtle)') }}
                    >
                      {url && <img src={url} alt={tftLabel(ch, lang) || u.characterId} className="w-full h-full object-cover rounded-sm" />}
                      <UnitUnlockLock assets={assets} id={u.characterId} />
                      <UnitHeroBadge assets={assets} unit={u} items={items.map(it => it.apiName)} />
                      {showThreeStar && (
                        <div className="absolute -top-1 -left-1 bg-star3-badge text-black text-[11px] font-bold rounded-full px-[4px] h-[18px] min-w-[18px] flex items-center justify-center shadow leading-none">
                          3★
                        </div>
                      )}
                      {showDouble && (
                        <div
                          className="absolute -bottom-1 -right-1 bg-accent-fill text-white text-[8px] font-bold rounded-full w-4 h-4 flex items-center justify-center shadow"
                          title="Two-Tanky-Variante"
                        >
                          ×2
                        </div>
                      )}
                    </div>
                  </AppLink>
                  {items.length > 0 && (
                    <div className="flex items-center gap-[1px]">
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

          {/* typicalAugments-Block entfernt — Riot hat Augment-Stats untersagt.
              Daten kommen weiter in der API an (RPC unverändert), werden aber
              nicht mehr UI-seitig dargestellt. */}
        </div>

        {/* Stats: horizontal pills on mobile (wraps if needed),
            right-aligned column on desktop. */}
        <div className="flex items-stretch gap-2 sm:text-right flex-wrap sm:flex-nowrap">
          <Stat label="Avg" value={shown.avgPlacement?.toFixed(2) ?? '—'} accent={tier.color} />
          <Stat label="Top 4" value={shown.top4Rate != null ? `${(shown.top4Rate * 100).toFixed(0)}%` : '—'} />
          <Stat label={t('tft.win')} value={shown.top1Rate != null ? `${(shown.top1Rate * 100).toFixed(0)}%` : '—'} />
          <Stat label="Pick" value={comp.pickRate != null ? `${(comp.pickRate * 100).toFixed(2)}%` : '—'} />
          <div className="flex flex-col items-end justify-center pl-2 border-l border-border-subtle">
            <div className="text-fg-muted text-[11px] uppercase tracking-widest">{t('tft.games')}</div>
            <div className="text-fg-secondary text-sm">{shown.games}</div>
          </div>
          {showVelocity && <VelocityStat velocity={comp.velocity} shift={velocityShift} t={t} />}
          <div className="flex items-center pl-2 border-l border-border-subtle">
            <PlanAheadButton
              characterIds={typicalUnits.slice(0, 10).map(u => u.characterId)}
              setNumber={assets?.set ?? CURRENT_SET}
              assets={assets}
              size="md"
            />
          </div>
        </div>

        {dna && <div className="hidden min-[90rem]:block min-w-0">{dna}</div>}
      </div>
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="flex flex-col items-end justify-center min-w-[3.5rem]">
      <div className="text-fg-muted text-[11px] uppercase tracking-widest">{label}</div>
      <div className="text-base font-medium" style={{ color: accent || 'var(--fg-primary)' }}>{value}</div>
    </div>
  );
}

// Δ-Vergleich-Pille — sitzt am Ende der Stats-Strip, links abgesetzt durch eine
// lila Trennlinie (passt zum Filter-Akzent in der Bar). Zeigt ▲/▼ + Wert in
// grün/rot, NEU für frisch erschienene Comps und "—" wenn unter Sample-Größe.
function VelocityStat({
  velocity, shift, t,
}: {
  velocity?: CompVelocity | null;
  shift: number;
  t: (key: any) => string;
}) {
  const label = shift > 0
    ? (t('tft.velocity.deltaVs') as string).replace('{n}', String(shift))
    : (t('tft.velocity.delta') as string);
  if (!velocity) {
    return (
      <div className="flex flex-col items-end justify-center min-w-[3.5rem] pl-2 border-l border-[#c39bff]/30" title={t('tft.velocity.notEnough') as string}>
        <div className="text-[#c39bff] text-[11px] uppercase tracking-widest">{label}</div>
        <div className="text-fg-faint text-base">—</div>
      </div>
    );
  }
  if (velocity.isNew) {
    return (
      <div className="flex flex-col items-end justify-center min-w-[3.5rem] pl-2 border-l border-[#c39bff]/30">
        <div className="text-[#c39bff] text-[11px] uppercase tracking-widest">{label}</div>
        <div className="text-[#c39bff] text-base font-semibold">{t('tft.velocity.newComp')}</div>
      </div>
    );
  }
  if (velocity.deltaAvgPlace == null) {
    return (
      <div className="flex flex-col items-end justify-center min-w-[3.5rem] pl-2 border-l border-[#c39bff]/30" title={t('tft.velocity.notEnough') as string}>
        <div className="text-[#c39bff] text-[11px] uppercase tracking-widest">{label}</div>
        <div className="text-fg-faint text-base">—</div>
      </div>
    );
  }
  const better = velocity.deltaAvgPlace < 0;
  const color = better ? '#3ecf8e' : 'var(--pos-loss-text)';
  const arrow = better ? '▲' : '▼';
  const directionLabel = better ? (t('tft.velocity.better') as string) : (t('tft.velocity.worse') as string);
  const nowStr = velocity.avgPlaceNow != null ? velocity.avgPlaceNow.toFixed(2) : '—';
  const prevStr = velocity.avgPlacePrev != null ? velocity.avgPlacePrev.toFixed(2) : '—';
  const detail = (t('tft.velocity.tooltipDetail') as string)
    .replace('{now}', nowStr).replace('{prev}', prevStr);
  return (
    <div
      className="flex flex-col items-end justify-center min-w-[3.5rem] pl-2 border-l border-[#c39bff]/30"
      title={`${directionLabel} — ${detail}`}
    >
      <div className="text-[#c39bff] text-[11px] uppercase tracking-widest">{label}</div>
      <div className="text-base font-medium tabular-nums" style={{ color }}>
        {arrow} {Math.abs(velocity.deltaAvgPlace).toFixed(2)}
      </div>
    </div>
  );
}


// Pull a constellation/variant suffix out of trait apiNames that ship multiple
// flavours of the same name. Set 17 Stargazer has seven: Mountain, Serpent,
// Huntress, Medallion, Fountain, Wolf, Shield — all of which load with the
// display name "Stargazer". We extract the suffix after the canonical
// traitName so the UI can disambiguate them. Returns null when the apiName
// doesn't follow the variant pattern.
function extractTraitVariant(traitApiName: string, traitDisplayName: string): string | null {
  const stripped = traitApiName.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
  if (!stripped.includes('_')) return null;
  const variant = stripped.split('_').slice(1).join(' ');
  if (!variant) return null;
  // Skip the case where the suffix already matches the display name (e.g. a
  // trait whose apiName encodes the same word the asset bundle already shows).
  if (variant.toLowerCase() === traitDisplayName.toLowerCase()) return null;
  return variant;
}
function prettyTrait(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''); }
function prettyChar(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''); }

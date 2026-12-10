'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TRAIT_STYLE_COLOR, traitTierColor, traitTierFromBundle, type TraitTier } from '../../../lib/tft-trait-style';
import { withAlpha } from '../../../lib/color';
import { useParams, useSearchParams } from 'next/navigation';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import { useI18n } from '../../../lib/i18n';
import { loadTftAssets, tftIconUrl, tftChampionTileUrl, tftLabel, tftLocalTrait, tftTraitDisplayName, tftTraitLabelByName, findTrait, traitTierMinUnits, traitTierSuffix, type TftAssetsBundle, type TftTrait, type TftTraitTier } from '../../../lib/tft-cdragon';
import { buildExplorerUrl } from '../../../lib/tft-explorer-url';
import { compsOfTrait, detailKey, listQuery, traitFiltersFrom, traitIdsForParam } from '../../../lib/tft-detail-filters';
import type { TraitDetailInitial } from '../../../lib/seo/detail-data';
import {
  renderTraitDesc,
  findTraitItemPool,
  findTraitVariants,
  extractConstellationLabel,
  stripStargazerPreamble,
  findArbiterOptions,
} from '../../../lib/tft-trait-desc';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis,
  ReferenceLine, Tooltip as RechartsTooltip,
} from 'recharts';
import { compPath } from '../../../lib/tft-comp-path';
import { compLinkKey } from '../../../lib/tft-comp-families';
import { tipAttrs } from '../../../lib/tft-tip';
import { UnitLockFrame } from '../../../components/tft/UnitUnlockLock';
import AppLink from '../../../components/AppLink';

// Per-trait detail page. Combines three data sources:
//   1) /api/tft/traits — stat rows (1 per activation level)
//   2) /api/tft/units — units whose `traits` include this trait (from
//      the CommunityDragon asset bundle, joined client-side)
//   3) tft-assets.json — tiers (minUnits/style/variables) + raw desc.
// No new RPC needed; everything is filterable from existing endpoints.

interface TraitStat {
  name: string;
  activation: number;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  pickRate: number | null;
}

interface UnitStat {
  characterId: string;
  games: number;
  avgPlacement: number | null;
  top4Rate: number | null;
  top1Rate?: number | null;
  pickRate?: number | null;
}

// Beschriftung der Stufen; die Stufe kommt aus dem Bundle-Style (tft-trait-style.ts).
const TIER_LABEL_KEY = {
  bronze: 'tft.trait.tier.bronze',
  silver: 'tft.trait.tier.silver',
  unique: 'tft.trait.tier.unique',
  gold: 'tft.trait.tier.gold',
  prismatic: 'tft.trait.tier.prismatic',
} as const satisfies Record<TraitTier, string>;

// `initial`: Startdaten der Server-Huelle (page.tsx) — die Zeilen der drei
// Listen-Abrufe, schon auf diesen Trait gekuerzt, oder null je Block.
export default function TftTraitDetailPage({ initial }: { initial: TraitDetailInitial | null }) {
  const { t, lang, withLang } = useI18n();
  const params = useParams();
  const search = useSearchParams();
  const apiName = decodeURIComponent(String(params?.name || ''));
  const { bucket, region } = traitFiltersFrom(search);

  const [assets, setAssets] = useState<TftAssetsBundle | null>(() => initial?.assets ?? null);
  // Zeilen wie von der API (oder der Ausschnitt der Startdaten) — auf diesen
  // Trait gefiltert wird beim Zeichnen, weil die Kennungen erst mit dem
  // Bundle feststehen (E4).
  const [traitRows, setTraitRows] = useState<TraitStat[]>(() => (initial?.traits ?? []) as unknown as TraitStat[]);
  const [units, setUnits] = useState<UnitStat[]>(() => (initial?.units ?? []) as unknown as UnitStat[]);
  const [compRows, setCompRows] = useState<any[]>(() => initial?.comps ?? []);
  const [unitCount, setUnitCount] = useState<{ numUnits: number; games: number; avgPlacement: number | null; top4Rate: number | null }[]>([]);
  const [loading, setLoading] = useState(() => !(initial?.traits && initial.units && initial.comps));
  // Filter-Schluessel der gezeigten Daten je Block: gleich → kein Abruf.
  const shown = useRef({
    traits: initial?.traits ? initial.key : null as string | null,
    units: initial?.units ? initial.key : null as string | null,
    comps: initial?.comps ? initial.key : null as string | null,
  });

  // Bundle da (Ausschnitt der Startdaten oder volles) oder sein Abruf
  // gescheitert: erst dann steht fest, welche Kennungen der Pfad meint.
  const [bundleSettled, setBundleSettled] = useState(() => !!initial?.assets);

  // Das volle Bundle ersetzt den Ausschnitt der Startdaten; scheitert der
  // Abruf, bleibt der Ausschnitt stehen.
  useEffect(() => { loadTftAssets().then(b => { if (b) setAssets(b); setBundleSettled(true); }); }, []);

  // Der Pfad ist die Kennung (Comp-Seiten) oder der Anzeigename (Trait-Liste,
  // Unit-Seiten) — beides fuehrt auf dieselben Kennungen.
  const { ids, display, unitCountName } = useMemo(() => traitIdsForParam(assets?.traits, apiName), [assets, apiName]);

  useEffect(() => {
    let cancelled = false;
    const key = detailKey(apiName, { region, bucket });
    const need = {
      traits: shown.current.traits !== key,
      units: shown.current.units !== key,
      comps: shown.current.comps !== key,
    };
    // Alles bekannt (auch nach Hin- und Rueckwechsel, waehrend der Abruf fuer
    // den anderen Filter noch lief): Ladeanzeige weg, sonst bliebe sie stehen.
    if (!need.traits && !need.units && !need.comps) { setLoading(false); return; }
    setLoading(true);
    Promise.all([
      need.traits ? fetch(`/api/tft/traits?region=${region}&bucket=${bucket}`).then(r => r.json()).catch(() => ({ traits: [] })) : null,
      need.units ? fetch(`/api/tft/units?region=${region}&bucket=${bucket}`).then(r => r.json()).catch(() => ({ units: [] })) : null,
      // Comps derselben Region (vorher still EUW bei „alle Regionen").
      need.comps ? fetch(`/api/tft/comps?region=${region}&bucket=${bucket}&days=3&patch=current&source=data`).then(r => r.json()).catch(() => ({ comps: [] })) : null,
    ]).then(([traitData, unitData, compData]) => {
      if (cancelled) return;
      if (traitData) { setTraitRows((traitData.traits || []) as TraitStat[]); shown.current.traits = key; }
      // Filter to units that mention this trait in their CD bundle entry.
      // The asset bundle is needed for the join — without assets, no filter.
      if (unitData) { setUnits(unitData.units || []); shown.current.units = key; }
      if (compData) { setCompRows(compData.comps || []); shown.current.comps = key; }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [apiName, region, bucket]);

  // num_units-Kurve: die Route nimmt genau eine Kennung, die steht erst mit
  // dem Bundle fest (ohne Bundle: der Pfad, wie vorher).
  useEffect(() => {
    if (!bundleSettled) return;
    let cancelled = false;
    fetch(`/api/tft/trait-unitcount?name=${encodeURIComponent(unitCountName)}&region=${region}&bucket=${bucket}`)
      .then(r => r.json())
      .then(d => { if (!cancelled) setUnitCount(d?.points || []); })
      .catch(() => { if (!cancelled) setUnitCount([]); });
    return () => { cancelled = true; };
  }, [bundleSettled, unitCountName, region, bucket]);

  // Stufen-Zeilen und Comps genau dieses Traits (alle Kennungen des
  // Anzeigenamens) — vorher traf der Comp-Block per Praefix alle Traits des
  // Sets und die Stufen blieben bei einem Anzeigenamen im Pfad leer.
  const traitStats = useMemo(() => {
    const idSet = new Set(ids);
    return traitRows.filter(r => idSet.has(r.name)).sort((a, b) => a.activation - b.activation);
  }, [traitRows, ids]);
  const comps = useMemo(() => compsOfTrait(compRows, ids), [compRows, ids]);

  // URL param can be either a raw apiName ("TFT17_Stargazer_Wolf") or a
  // display name ("Stargazer", "Arbiter"). When it's a display name we
  // surface every variant together; when it's an apiName but the trait
  // belongs to a multi-variant family, we also fall through to the
  // grouped view so users land on the same page either way.
  const directMeta: TftTrait | undefined = assets?.traits[apiName];
  const matchByDisplayName = assets
    ? Object.entries(assets.traits).filter(([, m]) => m.name === apiName)
    : [];
  const displayName = directMeta?.name ?? apiName;
  const allVariants = assets
    ? findTraitVariants(displayName, assets.traits as any)
    : [];
  const isGroup = allVariants.length > 1;
  // For the header (icon + name + tiers) we prefer the "root" variant when
  // the family has one (TFT17_Stargazer w/o suffix), otherwise the first.
  const rootVariant = allVariants.find(v => !/_\w+$/.test(v.apiName.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''))) || allVariants[0];
  const traitMeta: TftTrait | undefined = directMeta
    ?? (matchByDisplayName[0]?.[1] as TftTrait | undefined)
    ?? rootVariant?.meta as TftTrait | undefined;
  const iconUrl = tftIconUrl(assets, traitMeta?.icon);
  const isArbiter = displayName === 'Arbiter';
  // Der Pfad kann der englische Name sein („Elderwood“), dann trifft die
  // Kennungs-Suche nichts: Anzeige zusaetzlich ueber den Namen aufloesen.
  const shownTraitName = tftTraitLabelByName(assets, tftTraitDisplayName(assets, apiName, lang), lang);

  // Join: which units have this trait? CD champions store `traits[]` as an
  // array of display names (not apiNames) — but our traits dict is keyed by
  // apiName. So we join through the asset bundle: champion.traits includes
  // either the apiName or the human name depending on CD set conventions.
  const traitNamesToMatch = new Set<string>([...ids, display]);
  const matchingUnits = assets
    ? units
        .filter(u => {
          const champion = assets.champions[u.characterId];
          if (!champion?.traits) return false;
          return champion.traits.some(tr => traitNamesToMatch.has(tr));
        })
        .sort((a, b) => (a.avgPlacement ?? 9) - (b.avgPlacement ?? 9))
    : [];

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="traits" />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        <AppLink href={withLang(`/tft/traits${listQuery({ region, bucket })}`)} className="inline-flex items-center py-1.5 -my-1.5 text-accent text-sm font-bold hover:underline">← {t('nav.traits')}</AppLink>

        {/* Header: icon + name + tier-pill row */}
        <div className="bg-surface-base border border-border-subtle rounded-lg p-5 mb-5 mt-2">
          <div className="flex items-start gap-4 flex-wrap">
            {iconUrl ? (
              <img src={iconUrl} alt={shownTraitName || apiName} className="w-16 h-16 rounded-lg border-2 border-accent" />
            ) : (
              <div className="w-16 h-16 rounded-lg bg-surface-overlay" />
            )}
            <div className="flex-1 min-w-0">
              <h1 className="text-white text-2xl font-medium">{shownTraitName || prettyTrait(apiName)}</h1>
              {traitMeta?.innate && (
                <p className="text-[#a892ff] text-xs mt-1">{traitMeta.innate}</p>
              )}
              {/* Tier breakpoint pills */}
              {traitMeta?.tiers && traitMeta.tiers.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {traitMeta.tiers.map((tier, i) => (
                    <TierPill key={i} tier={tier} newSection={i > 0 && (tier.section ?? 1) !== (traitMeta.tiers![i - 1].section ?? 1)} />
                  ))}
                </div>
              )}
            </div>
            <AppLink
              href={withLang(buildExplorerUrl({ traits: [unitCountName] }))}
              className="px-2.5 py-1.5 rounded text-xs bg-surface-raised border border-border-subtle text-fg-secondary hover:text-white hover:border-accent-a60 transition-colors flex items-center gap-1.5 self-start"
              title={t('tft.drill.openInExplorer')}
            >
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="4.5" cy="4.5" r="3" />
                <line x1="6.6" y1="6.6" x2="9.5" y2="9.5" strokeLinecap="round" />
              </svg>
              <span className="hidden sm:inline">{t('tft.drill.openInExplorer')}</span>
            </AppLink>
          </div>
          {(() => {
            // For multi-variant families we render the per-variant cards
            // further down; the header description is the "root" variant
            // (the one without the per-mechanic suffix) which carries the
            // generic blurb without the variant-specific body.
            const headerTrait = isGroup && rootVariant ? rootVariant.meta : traitMeta;
            const rendered = renderTraitDesc(headerTrait && tftLocalTrait(headerTrait as any, lang), lang);
            const effectiveApiName = directMeta ? apiName : (rootVariant?.apiName || apiName);
            const itemPool = findTraitItemPool(effectiveApiName, assets?.items)
              .map(item => ({ ...item, label: tftLabel(assets?.items[item.apiName], lang) || item.name }))
              .sort((a, b) => a.label.localeCompare(b.label, lang));
            // Logik am englischen Text; gezeigt wird die Sprache des Besuchers.
            const referencesRandomItem = renderTraitDesc(headerTrait as any).tiers.some(t => /random .* item/i.test(t.text));
            if (!rendered.generalDesc && rendered.tiers.length === 0) return null;
            return (
              <div className="mt-4 text-sm text-fg-secondary leading-relaxed space-y-2">
                {rendered.generalDesc && <p>{rendered.generalDesc}</p>}
                {rendered.tiers.length > 0 && (
                  <ul className="space-y-1.5">
                    {rendered.tiers.map((tier, i) => (
                      <li key={i} className="flex gap-2 items-start">
                        <span className="text-accent font-semibold tabular-nums shrink-0 min-w-7 text-right">({tier.minUnits}{tier.section ? ` ${String.fromCharCode(64 + tier.section)}` : ''})</span>
                        <span>{tier.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {referencesRandomItem && itemPool.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-border-subtle">
                    <div className="text-fg-secondary text-[10px] uppercase tracking-widest mb-2">
                      {t('tft.trait.possibleItems')}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {itemPool.map(item => (
                        <span
                          key={item.apiName}
                          className="inline-block px-2 py-0.5 rounded bg-surface-overlay text-fg-secondary text-xs"
                        >
                          {item.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Multi-variant family (e.g. Stargazer's 7 constellations) — one
           card per variant with the shared preamble stripped. Hidden when
           there's only a single variant. */}
        {isGroup && (
          <div className="bg-surface-base border border-border-subtle rounded-lg p-5 mb-5">
            <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
              {t('tft.trait.variants').replace('{n}', String(allVariants.filter(v => v.apiName !== rootVariant?.apiName).length))}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              {allVariants
                .filter(v => v.apiName !== rootVariant?.apiName)
                .map(v => {
                  const localMeta = tftLocalTrait(v.meta, lang);
                  const constellation = extractConstellationLabel(v.meta.desc) || localMeta.name;
                  const cleanedMeta = { ...localMeta, desc: stripStargazerPreamble(localMeta.desc) };
                  const r = renderTraitDesc(cleanedMeta as any, lang);
                  return (
                    <div key={v.apiName} className="bg-surface-sunken border border-border-subtle rounded p-3">
                      <div className="text-accent text-sm font-semibold mb-2">{constellation}</div>
                      {r.generalDesc && (
                        <p className="text-fg-secondary text-xs leading-relaxed mb-2">{r.generalDesc}</p>
                      )}
                      {r.tiers.length > 0 && (
                        <ul className="space-y-1 text-xs">
                          {r.tiers.map((tier, i) => (
                            <li key={i} className="flex gap-2 items-start">
                              <span className="text-accent font-semibold tabular-nums shrink-0 min-w-6 text-right">({tier.minUnits}{tier.section ? ` ${String.fromCharCode(64 + tier.section)}` : ''})</span>
                              <span className="text-fg-secondary">{tier.text}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* Arbiter — Cause × Effect pickable matrix. Set 17 Arbiters let
           you pair any cause from one column with any effect from the
           other; rendering them side-by-side makes the mechanic legible
           without reading prose. */}
        {isArbiter && (() => {
          const { causes, effects } = findArbiterOptions(
            assets?.items as any,
            traitMeta as any,
          );
          if (causes.length === 0 && effects.length === 0) return null;
          return (
            <div className="bg-surface-base border border-border-subtle rounded-lg p-5 mb-5">
              <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
                {t('tft.trait.arbiterPicker')}
              </div>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <div className="text-white text-xs font-semibold mb-2 uppercase tracking-wider">
                    {t('tft.trait.arbiterCauses')}
                  </div>
                  <ul className="space-y-1.5">
                    {causes.map(c => (
                      <li key={c.apiName} className="bg-surface-sunken border border-border-subtle rounded px-3 py-2 text-xs">
                        <div className="text-accent font-medium mb-0.5">{c.label}</div>
                        <div className="text-fg-secondary leading-snug">{c.desc}</div>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="text-white text-xs font-semibold mb-2 uppercase tracking-wider">
                    {t('tft.trait.arbiterEffects')}
                  </div>
                  <ul className="space-y-1.5">
                    {effects.map(e => (
                      <li key={e.apiName} className="bg-surface-sunken border border-border-subtle rounded px-3 py-2 text-xs">
                        <div className="text-accent font-medium mb-0.5">{e.label}</div>
                        <div className="text-fg-secondary leading-snug">{e.desc}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Activation curve — avg placement per breakpoint. The activation
            levels form a natural curve; Y is reversed so "up = better". */}
        {!loading && traitStats.length >= 2 && (() => {
          const chartData = traitStats
            .map(s => ({
              // `activation` ist die Stufe; gezeigt wird die Unit-Zahl (User 18.10.2026).
              label: (() => { const n = traitTierMinUnits(assets, s.name, s.activation); return n == null ? '—' : `${n}${traitTierSuffix(t, assets, s.name, s.activation, true)}`; })(),
              avgPlacement: s.avgPlacement,
              top4: s.top4Rate != null ? s.top4Rate * 100 : null,
              games: s.games,
            }))
            .filter(d => d.avgPlacement != null);
          if (chartData.length < 2) return null;
          return (
            <div className="bg-surface-base border border-border-subtle rounded p-4 mb-5">
              <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.trait.activationCurve')}</div>
              <div style={{ width: '100%', height: 200 }}>
                <ResponsiveContainer>
                  <LineChart data={chartData} margin={{ top: 8, right: 12, left: -8, bottom: 4 }}>
                    <XAxis dataKey="label" tick={{ fill: 'var(--fg-faint)', fontSize: 11 }} axisLine={{ stroke: 'var(--border-subtle)' }} tickLine={false} />
                    <YAxis domain={['dataMin - 0.2', 'dataMax + 0.2']} reversed tick={{ fill: 'var(--fg-faint)', fontSize: 10 }} axisLine={false} tickLine={false} width={36} tickFormatter={(v: any) => Number(v).toFixed(1)} />
                    <ReferenceLine y={4.5} stroke="var(--fg-faint)" strokeDasharray="3 3" strokeOpacity={0.4} />
                    <RechartsTooltip
                      contentStyle={{ backgroundColor: 'var(--surface-base)', border: '1px solid var(--border-subtle)', borderRadius: 4, fontSize: 11 }}
                      labelStyle={{ color: 'var(--fg-secondary)' }}
                      labelFormatter={(l: any) => `${t('tft.activation')}: ${l}`}
                      formatter={(v: any, _n: any, item: any) => {
                        const p = item?.payload;
                        return [`Ø ${Number(v).toFixed(2)}${p?.top4 != null ? ` · ${p.top4.toFixed(0)}% Top 4` : ''}${p?.games != null ? ` · ${p.games} ${t('tft.gamesShort')}` : ''}`, t('tft.avgPlacement')];
                      }}
                    />
                    <Line type="monotone" dataKey="avgPlacement" stroke="var(--accent-tft)" strokeWidth={2} dot={{ r: 4, fill: 'var(--accent-tft)' }} activeDot={{ r: 6, fill: 'var(--series-purple-soft)' }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          );
        })()}

        {/* num_units curve (migration 0025) — avg placement by ACTUAL unit
            count = "does overcapping this trait help?". Green line, reversed Y
            (up = better). Hidden until the crawl fills trait_unitcount_stats. */}
        {!loading && unitCount.length >= 2 && (
          <div className="bg-surface-base border border-border-subtle rounded p-4 mb-5">
            <div className="text-fg-secondary text-xs uppercase tracking-widest mb-1">{t('tft.trait.unitCountCurve')}</div>
            <div className="text-fg-muted text-[11px] mb-3">{t('tft.trait.unitCountHint')}</div>
            <div style={{ width: '100%', height: 200 }}>
              <ResponsiveContainer>
                <LineChart
                  data={unitCount.map(p => ({ label: String(p.numUnits), avgPlacement: p.avgPlacement, top4: p.top4Rate != null ? p.top4Rate * 100 : null, games: p.games }))}
                  margin={{ top: 8, right: 12, left: -8, bottom: 4 }}
                >
                  <XAxis dataKey="label" tick={{ fill: 'var(--fg-faint)', fontSize: 11 }} axisLine={{ stroke: 'var(--border-subtle)' }} tickLine={false} />
                  <YAxis domain={['dataMin - 0.2', 'dataMax + 0.2']} reversed tick={{ fill: 'var(--fg-faint)', fontSize: 10 }} axisLine={false} tickLine={false} width={36} tickFormatter={(v: any) => Number(v).toFixed(1)} />
                  <ReferenceLine y={4.5} stroke="var(--fg-faint)" strokeDasharray="3 3" strokeOpacity={0.4} />
                  <RechartsTooltip
                    contentStyle={{ backgroundColor: 'var(--surface-base)', border: '1px solid var(--border-subtle)', borderRadius: 4, fontSize: 11 }}
                    labelStyle={{ color: 'var(--fg-secondary)' }}
                    formatter={(v: any, _n: any, item: any) => {
                      const p = item?.payload;
                      return [`Ø ${Number(v).toFixed(2)}${p?.top4 != null ? ` · ${p.top4.toFixed(0)}% Top 4` : ''}${p?.games != null ? ` · ${p.games} ${t('tft.gamesShort')}` : ''}`, t('tft.avgPlacement')];
                    }}
                  />
                  <Line type="monotone" dataKey="avgPlacement" stroke="var(--pos-win)" strokeWidth={2} dot={{ r: 4, fill: 'var(--pos-win)' }} activeDot={{ r: 6, fill: '#6ee7b7' }} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Per-tier stats table */}
        {!loading && traitStats.length > 0 && (
          <div className="bg-surface-base border border-border-subtle rounded mb-5 overflow-hidden">
            <div className="px-4 py-2 bg-surface-sunken text-fg-secondary text-xs uppercase tracking-widest">
              {t('tft.trait.statsPerTier')}
            </div>
            <div className="grid grid-cols-[4rem_1fr_5rem_5rem_5rem_5rem] gap-2 px-4 py-2 text-[10px] uppercase text-fg-muted bg-surface-sunken border-t border-border-subtle">
              <div className="text-right">{t('tft.activation')}</div>
              <div></div>
              <div className="text-right">{t('tft.avgPlacement')}</div>
              <div className="text-right">{t('tft.pickRate')}</div>
              <div className="text-right">{t('tft.top4')}</div>
              <div className="text-right">{t('tft.gamesShort')}</div>
            </div>
            {traitStats.map(s => {
              // `activation` ist die Stufe (1-basiert): Abzeichen per Position,
              // vorher verglich der Vergleich die Stufe mit Unit-Zahlen.
              const units = traitTierMinUnits(assets, s.name, s.activation);
              const tier = units != null ? findTrait(assets, s.name)?.tiers?.[s.activation - 1] : undefined;
              const tierName = tier ? traitTierFromBundle(tier.style) : null;
              return (
                <div key={`${s.name}-${s.activation}`} className="grid grid-cols-[4rem_1fr_5rem_5rem_5rem_5rem] gap-2 px-4 py-2 items-center text-xs border-t border-border-subtle">
                  <div className="text-right text-accent font-medium">{units != null ? `${units}${traitTierSuffix(t, assets, s.name, s.activation, true)}` : '—'}</div>
                  <div>
                    {tierName && (
                      <span
                        className="px-2 py-0.5 rounded text-[10px] uppercase tracking-widest"
                        style={{ backgroundColor: `${withAlpha(TRAIT_STYLE_COLOR[tierName], 0x20)}`, color: TRAIT_STYLE_COLOR[tierName] }}
                      >
                        {t(TIER_LABEL_KEY[tierName])}
                      </span>
                    )}
                  </div>
                  <div className="text-right text-white">{s.avgPlacement?.toFixed(2) ?? '—'}</div>
                  <div className="text-right text-fg-secondary">{s.pickRate != null ? `${(s.pickRate * 100).toFixed(1)}%` : '—'}</div>
                  <div className="text-right text-fg-secondary">{s.top4Rate != null ? `${(s.top4Rate * 100).toFixed(1)}%` : '—'}</div>
                  <div className="text-right text-fg-muted">{s.games}</div>
                </div>
              );
            })}
          </div>
        )}

        {/* Best units with this trait */}
        {!loading && matchingUnits.length > 0 && (
          <div className="bg-surface-base border border-border-subtle rounded p-5 mb-5">
            <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.trait.bestUnits')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {matchingUnits.slice(0, 15).map(u => {
                const champion = assets?.champions[u.characterId];
                const champUrl = tftChampionTileUrl(assets, champion);
                const cost = champion?.cost ?? 1;
                return (
                  <AppLink
                    key={u.characterId}
                    href={withLang(`/tft/units/${encodeURIComponent(u.characterId)}?bucket=${bucket}`)}
                    {...tipAttrs('unit', u.characterId)}
                    className="flex flex-col items-center bg-surface-raised border border-border-subtle rounded p-2 hover:border-accent-a50 transition"
                  >
                    {champUrl ? (
                      <UnitLockFrame assets={assets} id={u.characterId}>
                        <img src={champUrl} alt={tftLabel(champion, lang)} className="w-12 h-12 rounded object-cover border-2" style={{ borderColor: costColor(cost) }} />
                      </UnitLockFrame>
                    ) : (
                      <div className="w-12 h-12 rounded bg-surface-overlay" />
                    )}
                    <div className="text-white text-[11px] mt-1 text-center truncate w-full">{tftLabel(champion, lang) || prettyChar(u.characterId)}</div>
                    <div className="text-fg-secondary text-[10px]">
                      {u.avgPlacement?.toFixed(2) ?? '—'} {t('tft.avgPlacementShort')}
                    </div>
                  </AppLink>
                );
              })}
            </div>
          </div>
        )}

        {/* Top comps using this trait family */}
        {!loading && comps.length > 0 && (
          <div className="bg-surface-base border border-border-subtle rounded p-5 mb-5">
            <div className="text-fg-secondary text-xs uppercase tracking-widest mb-3">{t('tft.compsWithTrait')}</div>
            <div className="space-y-1.5">
              {comps.map(c => {
                const m = /^(.+)@(\d+)_(.+)$/.exec(c.clusterKey || '');
                if (!m) return null;
                const [, traitApi, levelStr, carryId] = m;
                const variant = (() => {
                  const stripped = traitApi.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
                  if (!stripped.includes('_')) return null;
                  const v = stripped.split('_').slice(1).join(' ');
                  return v || null;
                })();
                const carry = assets ? assets.champions[carryId] : null;
                const carryUrl = tftChampionTileUrl(assets, carry);
                const traitName = tftLabel(traitMeta, lang) || prettyTrait(traitApi);
                // „7 Riftbeast“ statt „Riftbeast 3“ (Stufe), Rueckfall wie bisher.
                const units = traitTierMinUnits(assets, traitApi, Number(levelStr));
                return (
                  <AppLink
                    key={c.slug}
                    href={withLang(`${compPath(compLinkKey(c))}?bucket=${bucket}&region=${region}`)}
                    className="flex items-center gap-3 bg-surface-raised border border-border-subtle rounded p-2.5 hover:border-accent-a40 transition-colors"
                  >
                    {carryUrl && (
                      <UnitLockFrame assets={assets} id={carryId}>
                        <img src={carryUrl} alt="" className="w-9 h-9 rounded border border-[#c39bff]/60 object-cover flex-shrink-0" {...tipAttrs('unit', carryId)} />
                      </UnitLockFrame>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-white text-sm font-medium truncate">
                        {units != null
                          ? (t('tft.trait.breakpoint') as string).replace('{n}', String(units)).replace('{trait}', traitName) + traitTierSuffix(t, assets, traitApi, Number(levelStr))
                          : traitName}
                        {variant && <span className="text-[#a892ff]"> · {variant}</span>}
                        {units == null && <>{' '}{levelStr}</>} · {tftLabel(carry, lang) || prettyChar(carryId)}
                      </div>
                    </div>
                    <div className="text-right text-xs tabular-nums">
                      <div className="text-white">Ø {c.avgPlacement?.toFixed(2) ?? '—'}</div>
                      <div className="text-fg-muted">{c.games} {t('tft.gamesShort')}</div>
                    </div>
                  </AppLink>
                );
              })}
            </div>
          </div>
        )}

        {loading && (
          <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
            {t('tft.loading')}
          </div>
        )}

        {!loading && bundleSettled && traitStats.length === 0 && matchingUnits.length === 0 && comps.length === 0 && (
          <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
            {t('tft.trait.noData')}
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

function TierPill({ tier, newSection = false }: { tier: TftTraitTier; newSection?: boolean }) {
  const { t } = useI18n();
  const tierName = traitTierFromBundle(tier.style);
  const color = traitTierColor(tierName, 'var(--fg-muted)');
  return (
    <div
      className={`flex items-center gap-2 rounded px-2.5 py-1 text-xs font-medium tabular-nums${newSection ? ' ml-2' : ''}`}
      style={{ backgroundColor: `${withAlpha(color, 0x18)}`, color, border: `1px solid ${withAlpha(color, 0x40)}` }}
    >
      <span className="text-base font-bold">{tier.minUnits}</span>
      {tier.section ? <span className="text-[10px] opacity-80">{(t('tft.trait.side') as string).replace('{s}', String.fromCharCode(64 + tier.section))}</span> : null}
      {tierName && <span className="text-[10px] uppercase tracking-widest opacity-80">{t(TIER_LABEL_KEY[tierName])}</span>}
    </div>
  );
}

function prettyTrait(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '').replace(/Trait$/, ''); }
function prettyChar(s: string) { return s.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''); }
function costColor(cost: number) {
  return cost === 1 ? '#9aa6b2'
    : cost === 2 ? '#3a8'
    : cost === 3 ? '#3a8ddc'
    : cost === 4 ? '#c39bff'
    : '#e0c75a';
}

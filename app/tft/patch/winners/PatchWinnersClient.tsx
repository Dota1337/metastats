'use client';
import { useEffect, useMemo, useState } from 'react';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import { useI18n, type Lang, type TranslationKey } from '../../../lib/i18n';
import { loadTftAssets, tftChampionTileUrl, tftIconUrl, tftLabel, type TftAssetsBundle } from '../../../lib/tft-cdragon';
import { traitPath } from '../../../lib/tft-trait-path';
import { dedupeByPrimaryCluster, primaryClusterKey, parseClusterKey } from '../../../lib/tft-cluster';
import { shownAugmentSlug } from '../../../lib/tft-comp-defining-augments';
import {
  ResponsiveContainer, BarChart, Bar, Cell, XAxis, YAxis,
  ReferenceLine, Tooltip as RechartsTooltip,
} from 'recharts';
import { compPath } from '../../../lib/tft-comp-path';
import { TFT_DEFAULT_BUCKET } from '../../../lib/tft-tier-bucket';
import { patchWinnersQuery, queryString, sameQuery, PATCH_WINNERS_START } from '../../../lib/page-start-queries';
import type { PatchWinnersStart } from '../../../lib/seo/page-start-tft';
import { tipAttrs } from '../../../lib/tft-tip';
import { UnitLockFrame } from '../../../components/tft/UnitUnlockLock';

type Entity = 'unit' | 'item' | 'trait' | 'comp';
const ENTITIES: Entity[] = ['unit', 'item', 'trait', 'comp'];

// Same region set as /tft/onetricks — the regions where the daily-crawl
// has enough Master+ volume to make patch-deltas meaningful.
const REGIONS = [
  { value: '', label: 'tft.filter.allRegions' },
  { value: 'euw1', label: 'EUW' },
  { value: 'kr', label: 'KR' },
  { value: 'na1', label: 'NA' },
  { value: 'eun1', label: 'EUNE' },
  { value: 'br1', label: 'BR' },
  { value: 'jp1', label: 'JP' },
] as const;

// Trimmed tier filter — kein nackter Master/GM/Challenger weil oben
// herum die Patch-Delta-Samples zu dünn werden. master_plus rollt
// Master+GM+Challenger zusammen auf, grandmaster_plus GM+Challenger
// (einheitliche Rang-Gruppen in LoL und TFT, 2026-09-13).
type Tier = 'all' | 'diamond' | 'master_plus' | 'grandmaster_plus';
const TIERS: { value: Tier; key: string }[] = [
  { value: 'all',              key: 'tft.bucket.all' },
  { value: 'diamond',          key: 'tft.bucket.diamond' },
  { value: 'master_plus',      key: 'tft.bucket.master_plus' },
  { value: 'grandmaster_plus', key: 'tft.bucket.grandmaster_plus' },
];

interface DiffEntry {
  key: string;
  currentGames: number;
  previousGames: number;
  currentAvgPlacement: number;
  previousAvgPlacement: number;
  deltaAvgPlacement: number;
  currentPickRate: number;
  previousPickRate: number;
  deltaPickRate: number;
  currentTop4Rate: number;
  previousTop4Rate: number;
  deltaTop4Rate: number;
}

export default function PatchWinnersClient({ initial }: { initial: PatchWinnersStart | null }) {
  const { t, lang } = useI18n();
  const [entity, setEntity] = useState<Entity>('unit');
  const [region, setRegion] = useState<string>('');
  const [tier, setTier] = useState<Tier>(TFT_DEFAULT_BUCKET as Tier);
  const [fetchedWinners, setWinners] = useState<DiffEntry[]>([]);
  const [fetchedLosers, setLosers] = useState<DiffEntry[]>([]);
  const [fetchedInfo, setInfo] = useState<{ currentPatch: string | null; previousPatch: string | null }>({ currentPatch: null, previousPatch: null });
  const [fetchedLoading, setLoading] = useState(false);
  // Bis das volle Bundle da ist, reicht der Ausschnitt vom Server (nur die
  // Champions der Startliste) — sonst filterte isPlayableUnit alles weg.
  const [assets, setAssets] = useState<TftAssetsBundle | null>(() => initial?.assets ?? null);

  const query = patchWinnersQuery(entity, tier, region);
  const queryKey = queryString(query);
  const start = initial && sameQuery(query, PATCH_WINNERS_START) ? initial : null;
  const atStart = start !== null;

  useEffect(() => { loadTftAssets().then(b => { if (b) setAssets(b); }); }, []);

  // Case-insensitive lookup map for champion-ids: the DB sometimes stores
  // a lowercase variant (e.g. `tft17_bardfollower`) that the asset bundle
  // doesn't have under that casing. Build the map once per assets bundle
  // so we can map a raw key to the asset entry without exposing PvE-only
  // entities like Bard's follower (which isn't in the asset bundle at all).
  const champById = useMemo(() => {
    const m = new Map<string, { id: string; champ: any }>();
    if (!assets) return m;
    for (const [id, champ] of Object.entries(assets.champions)) {
      m.set(id.toLowerCase(), { id, champ });
    }
    return m;
  }, [assets]);

  // Strip non-playable units before they hit the winners/losers lists.
  // A unit is "playable" when (a) it resolves in the asset bundle case-
  // insensitively, (b) has at least one trait, and (c) the ID/name doesn't
  // match a known PvE/follower/helper pattern (Bard's follower, Mini Black
  // Hole, Apex Primordian etc.).
  const isPlayableUnit = (key: string): boolean => {
    if (/follower|helper|pet|minion|summon|enemy_|fakeunit/i.test(key)) return false;
    const hit = champById.get(key.toLowerCase());
    if (!hit) return false;
    const traits = (hit.champ as any)?.traits;
    return Array.isArray(traits) && traits.length > 0;
  };

  useEffect(() => {
    if (atStart) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/tft/patch-diff?${queryKey}`)
      .then(r => r.ok ? r.json() : { winners: [], losers: [] })
      .then(d => {
        if (cancelled) return;
        setWinners(d.winners || []);
        setLosers(d.losers || []);
        setInfo({ currentPatch: d.currentPatch || null, previousPatch: d.previousPatch || null });
        setLoading(false);
      })
      .catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [queryKey, atStart]);

  // Beim Zeichnen statt beim Eintreffen der Antwort: kam sie vor dem Bundle,
  // filterte isPlayableUnit frueher alle Units weg und die Seite meldete
  // „keine Daten“ (live gemessen 26.10.2026). Units: PvE-/Helfer-Kennungen
  // raus. Comps: Sub-Cluster-Varianten desselben (trait, carry, star, aug)
  // zusammenfuehren, damit keine gleich wirkenden Eintraege nebeneinander stehen.
  const prepare = (list: DiffEntry[]): DiffEntry[] => {
    const filtered = entity === 'unit' ? list.filter(e => isPlayableUnit(e.key)) : list;
    if (entity !== 'comp') return filtered;
    const merge = (group: DiffEntry[]) => {
      const top = [...group].sort((a, b) => b.currentGames - a.currentGames)[0];
      return { ...top, key: primaryClusterKey(top.key) };
    };
    return dedupeByPrimaryCluster(filtered, e => e.key, e => e.currentGames, merge);
  };

  // Standardansicht: Startdaten vom Server (Units), sonst die Antwort im Browser.
  const winners = prepare(start ? start.body.winners : fetchedWinners);
  const losers = prepare(start ? start.body.losers : fetchedLosers);
  const info = start ? { currentPatch: start.body.currentPatch, previousPatch: start.body.previousPatch } : fetchedInfo;
  // Units brauchen das Bundle fuer den Filter — bis dahin Ladeanzeige statt „keine Daten“.
  const loading = !start && (fetchedLoading || (entity === 'unit' && !assets));

  // Compute max-delta across both lists for proportional bar widths.
  const maxAbsDelta = Math.max(
    1,
    ...[...winners, ...losers].map(e => Math.abs(e.deltaAvgPlacement)),
  );

  const renderRow = (e: DiffEntry, idx: number, isWinner: boolean) => {
    const display = renderEntity(e.key, entity, assets, lang);
    const sign = e.deltaAvgPlacement < 0 ? '−' : '+';
    const barColor = isWinner ? '#3ecf8e' : '#e44040';
          const textColor = isWinner ? '#3ecf8e' : 'var(--pos-loss-text)';
    const barWidth = (Math.abs(e.deltaAvgPlacement) / maxAbsDelta) * 100;
    const pickRatePct = (e.currentPickRate * 100).toFixed(1);
    const Wrapper: any = display.href ? 'a' : 'div';
    return (
      <Wrapper
        key={e.key}
        {...(display.href ? { href: display.href } : {})}
        className={`block bg-surface-raised border border-border-subtle rounded p-2.5 ${display.href ? 'hover:border-accent-a40 transition-colors' : ''}`}
      >
        <div className="flex items-center gap-2">
          <span className="text-fg-muted text-[10px] w-4 tabular-nums">#{idx + 1}</span>
          {display.icon}
          <div className="flex-1 min-w-0">
            <div className="text-white text-[12px] truncate">{display.name}</div>
            <div className="text-fg-muted text-[10px] tabular-nums">
              Ø {e.previousAvgPlacement.toFixed(2)} → {e.currentAvgPlacement.toFixed(2)}
              <span className="text-fg-faint"> · {pickRatePct}% pick</span>
            </div>
          </div>
          <div className="text-sm tabular-nums font-medium" style={{ color: textColor }}>
            {sign}{Math.abs(e.deltaAvgPlacement).toFixed(2)}
          </div>
        </div>
        {/* Delta-bar: visualizes magnitude of avg-place swing */}
        <div className="mt-1.5 h-1 bg-surface-base rounded overflow-hidden">
          <div className="h-full transition-all" style={{ width: `${barWidth.toFixed(0)}%`, backgroundColor: barColor }} />
        </div>
      </Wrapper>
    );
  };

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="patch" />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        <h1 className="text-white text-2xl font-medium mb-1">{t('tft.patchWinners.title')}</h1>
        <p className="text-fg-secondary text-sm mb-4">
          {info.previousPatch && info.currentPatch
            ? `${info.previousPatch} → ${info.currentPatch}`
            : t('tft.patchWinners.subtitle')}
        </p>

        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="flex gap-1">
            {ENTITIES.map(e => (
              <button
                key={e}
                onClick={() => setEntity(e)}
                className={`px-3 py-1.5 text-xs uppercase tracking-widest rounded border ${
                  entity === e
                    ? 'bg-accent-fill border-accent-fill text-white'
                    : 'bg-surface-raised border-border-subtle text-fg-secondary hover:border-accent-a40'
                }`}
              >
                {t(`nav.${e === 'unit' ? 'units' : e === 'item' ? 'items' : e === 'comp' ? 'comps' : 'traits'}` as const)}
              </button>
            ))}
          </div>
          <div className="flex gap-1 ml-auto">
            {TIERS.map(tk => (
              <button
                key={tk.value}
                onClick={() => setTier(tk.value)}
                className={`px-3 py-1.5 text-xs rounded border ${
                  tier === tk.value
                    ? 'bg-accent-fill border-accent-fill text-white'
                    : 'bg-surface-raised border-border-subtle text-fg-secondary hover:border-accent-a40'
                }`}
              >
                {t(tk.key as TranslationKey)}
              </button>
            ))}
          </div>
          <select
            value={region}
            onChange={e => setRegion(e.target.value)}
            className="bg-surface-raised border border-border-subtle rounded text-white text-xs px-2 py-1.5"
            aria-label={t('tft.filter.region')}
          >
            {REGIONS.map(r => (
              <option key={r.value} value={r.value}>
                {r.value === '' ? t(r.label as TranslationKey) : r.label}
              </option>
            ))}
          </select>
        </div>

        {loading && <div className="text-fg-secondary text-center py-8">…</div>}

        {!loading && (winners.length > 0 || losers.length > 0) && (() => {
          // Diverging swing chart: top movers on a shared zero-axis. swing =
          // −Δavg-placement, so improvement (lower placement) points right/green
          // and regression points left/red — the at-a-glance "what shifted".
          const top = [...winners.slice(0, 8), ...losers.slice(0, 8)];
          const rows = top
            .map(e => ({ key: e.key, name: renderEntity(e.key, entity, assets, lang).name, swing: Number((-e.deltaAvgPlacement).toFixed(3)) }))
            .sort((a, b) => b.swing - a.swing);
          if (rows.length === 0) return null;
          const max = Math.max(0.05, ...rows.map(r => Math.abs(r.swing)));
          return (
            <div className="bg-surface-base border border-border-subtle rounded p-4 mb-4">
              <div className="text-fg-secondary text-[10px] uppercase tracking-widest mb-2">{t('tft.patchWinners.swingChart')}</div>
              <div style={{ width: '100%', height: rows.length * 22 + 12 }}>
                <ResponsiveContainer>
                  <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 12 }}>
                    <XAxis type="number" domain={[-max, max]} hide />
                    <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 10, fill: 'var(--fg-secondary)' }} axisLine={false} tickLine={false} />
                    <ReferenceLine x={0} stroke="#33445c" />
                    <RechartsTooltip
                      cursor={{ fill: 'rgba(123,97,255,0.08)' }}
                      contentStyle={{ backgroundColor: 'var(--surface-base)', border: '1px solid var(--border-subtle)', borderRadius: 6, fontSize: 12 }}
                      labelStyle={{ color: 'var(--fg-secondary)' }}
                      formatter={(v: any) => [`${Number(v) >= 0 ? '+' : '−'}${Math.abs(Number(v)).toFixed(2)} Ø`, t('tft.patchWinners.swing')]}
                    />
                    <Bar dataKey="swing" radius={[2, 2, 2, 2]} barSize={11}>
                      {rows.map(r => <Cell key={r.key} fill={r.swing >= 0 ? 'var(--pos-win)' : 'var(--pos-loss)'} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="text-fg-faint text-[9px] mt-1">{t('tft.patchWinners.swingHint')}</div>
            </div>
          );
        })()}

        {!loading && (winners.length > 0 || losers.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section>
              <h2 className="text-[#3ecf8e] text-xs uppercase tracking-widest mb-2">▲ {t('tft.patchWinners.winners')}</h2>
              <div className="space-y-1.5">
                {winners.slice(0, 12).map((e, i) => renderRow(e, i, true))}
              </div>
            </section>
            <section>
              <h2 className="text-pos-loss-text text-xs uppercase tracking-widest mb-2">▼ {t('tft.patchWinners.losers')}</h2>
              <div className="space-y-1.5">
                {losers.slice(0, 12).map((e, i) => renderRow(e, i, false))}
              </div>
            </section>
          </div>
        )}

        {!loading && winners.length === 0 && losers.length === 0 && (
          <div className="text-fg-secondary text-center py-8">{t('tft.patchWinners.empty')}</div>
        )}
      </div>
      <Footer />
    </main>
  );
}

function renderEntity(key: string, entity: Entity, assets: TftAssetsBundle | null, lang: Lang) {
  if (entity === 'unit') {
    // Case-insensitive lookup: the cache occasionally stores
    // `tft17_xxx` lowercase where assets keys are `TFT17_Xxx`. Try the
    // exact match first, then walk the keys once if needed.
    let champ = assets?.champions[key];
    let canonicalId = key;
    if (!champ && assets) {
      const lower = key.toLowerCase();
      for (const [id, c] of Object.entries(assets.champions)) {
        if (id.toLowerCase() === lower) { champ = c; canonicalId = id; break; }
      }
    }
    const url = tftChampionTileUrl(assets, champ);
    return {
      name: tftLabel(champ, lang) || key.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''),
      icon: url ? <UnitLockFrame assets={assets} id={canonicalId}><img src={url} alt="" className="w-8 h-8 rounded border border-[#c39bff]/60" {...tipAttrs('unit', canonicalId)} /></UnitLockFrame> :<div className="w-8 h-8 rounded bg-surface-overlay" />,
      href: `/tft/units/${encodeURIComponent(canonicalId)}`,
    };
  }
  if (entity === 'item') {
    const item = assets?.items[key];
    const url = tftIconUrl(assets, item?.icon);
    return {
      name: tftLabel(item, lang) || key.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?(?:Item_)?/, ''),
      icon: url ? <img src={url} alt="" className="w-7 h-7 rounded" {...tipAttrs('item', key)} /> :<div className="w-7 h-7 rounded bg-surface-overlay" />,
      href: `/tft/items/${encodeURIComponent(key)}`,
    };
  }
  if (entity === 'comp') {
    // cluster_key: <trait>@<level>_<carry>[*N][~aug][#sec] — parsen alle
    // Sub-Cluster-Suffixe und zeige sauber "Trait · Carry" (+ optionaler
    // Star/Augment Badge). Secondary-Carry-Suffix wird hier ignoriert; das
    // Listing ist eine Aggregat-Sicht und wird vorher per dedupeByPrimaryCluster
    // zusammengeführt.
    const parts = parseClusterKey(key);
    if (!parts) return { name: key, icon: <div className="w-7 h-7 rounded bg-surface-overlay" />, href: null as string | null };
    const trait = assets?.traits[parts.trait];
    // Case-insensitive champ lookup (same as the unit branch).
    let carry = assets?.champions[parts.carry];
    if (!carry && assets) {
      const lower = parts.carry.toLowerCase();
      for (const [id, c] of Object.entries(assets.champions)) {
        if (id.toLowerCase() === lower) { carry = c; break; }
      }
    }
    // The aggregator's carry-detection picks "unit with the most items" —
    // which mis-fires on tanks who routinely hold 3 defensive items
    // (Maokai/Cho'gath etc). If every trait of this "carry" is a known
    // tank/frontline trait, the cluster_key carry is almost certainly the
    // wrong attribution. Drop the carry name from the display so the user
    // sees just the trait theme instead of a misleading "Trait · Tank".
    const carryIsTanky = carry && (() => {
      const tk = (carry as any).traits;
      if (!Array.isArray(tk) || tk.length === 0) return false;
      const TANK_TRAITS = new Set(['Brawler', 'Bastion', 'Vanguard', 'Sentinel', 'Bulwark', 'Tank', 'Frontline']);
      return tk.every((tr: string) => TANK_TRAITS.has(tr));
    })();
    const url = !carryIsTanky ? tftChampionTileUrl(assets, carry) : null;
    const traitIcon = tftIconUrl(assets, trait?.icon);
    const traitDisplay = tftLabel(trait, lang) || parts.trait.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
    const carryDisplay = tftLabel(carry, lang) || parts.carry.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
    // Star/Augment-Suffix dem Display-Namen anhängen, damit Sub-Cluster
    // visuell unterscheidbar bleiben (Reroll-Variante etc.).
    const suffix = parts.carryStar === 3
      ? ' · 3★'
      : shownAugmentSlug(parts.augmentSlug)
        ? ` · ${shownAugmentSlug(parts.augmentSlug)}`
        : '';
    return {
      name: carryIsTanky ? traitDisplay : `${traitDisplay} · ${carryDisplay}${suffix}`,
      icon: url
        ? <UnitLockFrame assets={assets} id={parts.carry}><img src={url} alt="" className="w-7 h-7 rounded border border-[#c39bff]/60 object-cover" {...tipAttrs('unit', parts.carry, { star: parts.carryStar === 3 ? 3 : null })} /></UnitLockFrame>
        : traitIcon
          ? <img src={traitIcon} alt="" className="w-7 h-7 rounded bg-surface-overlay" {...tipAttrs('trait', parts.trait)} />
          : <div className="w-7 h-7 rounded bg-surface-overlay" />,
      href: compPath(key),
    };
  }
  // Trait entity: patch-diff collapses all activation tiers onto one row per
  // trait name (no `@activation` suffix), so we never split off an activation.
  // Earlier "(undefined)" came from .split('@') on a plain trait id.
  const trait = assets?.traits[key];
  const traitIcon = tftIconUrl(assets, trait?.icon);
  return {
    name: tftLabel(trait, lang) || key.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, ''),
    icon: traitIcon
      ? <img src={traitIcon} alt="" className="w-7 h-7 rounded bg-surface-overlay" {...tipAttrs('trait', key)} />
      : <div className="w-7 h-7 rounded bg-surface-overlay" />,
    href: traitPath(assets?.traits, key),
  };
}

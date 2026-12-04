'use client';
// Inhalt der Infokarte beim Drueberfahren (TftTipHost). Wird erst beim ersten
// Drueberfahren nachgeladen (dynamischer Import), damit keine TFT-Seite
// schwerer startet. Daten je Set: Bundle (Namen, Kosten, Synergien, Rezepte,
// Freischaltung), tft-unit-info-<set>.json (Faehigkeit, Werte, Rolle) und
// tft-item-texts-<set>.json (Item-Werte und -Texte in 6 Sprachen).
//
// Regeln (Reviews 03.12.2026): fehlt ein Wert, fehlt die Zeile — nie raten.
// Augments nur Name, Stufe und Text, keine Statistik (feedback_no_augment_stats).
import { useEffect, useState } from 'react';
import { useI18n, type TranslationKey } from '../../../lib/i18n';
import {
  findChampion, findItem, findTrait, formatTftDesc, loadTftAssetsForSet, tftAugmentLocalised, tftChampionTileUrl,
  tftIconUrl, tftLabel, tftTraitLabelByName, tftTraitRendered, tftUnlockBaseId, tftUnlockTexts, TFT_UNLOCK_ICON,
  type TftAssetsBundle, type TftChampion, type TftTrait,
} from '../../../lib/tft-cdragon';
import { loadUnitInfo, parseAbilityDesc, pickLang, unitDisplayStats, type UnitInfoFile } from '../../../lib/tft-unit-info';
import { itemTextFor, loadItemTexts, type ItemTexts } from '../../../lib/tft-item-texts';
import { itemCanonicalId } from '../../../lib/tft-item-path';
import { CURRENT_SET } from '../../../lib/current-set';
import { costColor } from '../../../lib/tft-ui';
import type { TipSpec } from '../../../lib/tft-tip';
import ItemStatLine from '../ItemStatLine';
import { Seg, StatCell } from '../unit/ability-parts';
import UnitUnlockLock, { UnitLockFrame } from '../UnitUnlockLock';

interface Data {
  assets: TftAssetsBundle | null;
  unitInfo: UnitInfoFile | null;
  itemTexts: ItemTexts | null;
  /** Bundle geladen (auch wenn null = fehlgeschlagen). */
  ready: boolean;
  /** Zusatzdatei geladen (unit-info / item-texts). */
  extraReady: boolean;
}

function useTipData(spec: TipSpec): Data {
  const [d, setD] = useState<Data>({ assets: null, unitInfo: null, itemTexts: null, ready: false, extraReady: false });
  // Kein Zuruecksetzen noetig: jede geoeffnete Karte ist eine neue Instanz
  // (TftTipHost, key je Oeffnen).
  useEffect(() => {
    let alive = true;
    loadTftAssetsForSet(spec.set, CURRENT_SET).then(assets => { if (alive) setD(s => ({ ...s, assets, ready: true })); });
    const unit = spec.kind === 'unit' ? loadUnitInfo(spec.set) : Promise.resolve(null);
    const item = spec.kind === 'item' ? loadItemTexts(spec.set) : Promise.resolve(null);
    Promise.all([unit, item]).then(([unitInfo, itemTexts]) => { if (alive) setD(s => ({ ...s, unitInfo, itemTexts, extraReady: true })); });
    return () => { alive = false; };
  }, [spec.kind, spec.set]);
  return d;
}

export default function TftTipCard({ spec, note }: { spec: TipSpec; note?: string | null }) {
  const data = useTipData(spec);
  let body: React.ReactNode = null;
  if (!data.ready) body = <Skeleton />;
  else if (!data.assets) body = null;
  else if (spec.kind === 'unit') body = <UnitTip spec={spec} data={data} />;
  else if (spec.kind === 'item') body = <ItemTip spec={spec} data={data} />;
  else if (spec.kind === 'trait') body = <TraitTip spec={spec} assets={data.assets} />;
  else body = <AugmentTip spec={spec} assets={data.assets} />;
  return (
    <>
      {body}
      {/* Werte der Kachel (Ø-Platz, Top 4, Spiele), die vorher im Browser-Titel standen. */}
      {note && (
        <>
          {body && <Divider />}
          <p className="text-[11px] leading-snug text-fg-secondary tabular-nums">{note}</p>
        </>
      )}
    </>
  );
}

// ─── Bausteine ──────────────────────────────────────────────────────────────

function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-1.5 py-1" aria-hidden>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="h-2.5 rounded bg-surface-overlay animate-pulse" style={{ width: `${92 - i * 18}%` }} />
      ))}
    </div>
  );
}

function Head({ img, border, name, right, sub, badge }: {
  img: string | null; border?: string; name: string; right?: React.ReactNode; sub?: React.ReactNode;
  /** Ueber dem Bild, z. B. das Schloss einer Unlock-Unit (oben rechts). */
  badge?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5">
      {img
        ? (
          <span className="relative flex flex-shrink-0">
            <img src={img} alt="" className="w-10 h-10 rounded-md object-cover flex-shrink-0 border-2" style={{ borderColor: border ?? 'var(--border-subtle)' }} />
            {badge}
          </span>
        )
        : <div className="w-10 h-10 rounded-md bg-surface-overlay flex-shrink-0" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-white text-[14px] font-semibold leading-tight truncate flex-1 min-w-0">{name}</span>
          {right}
        </div>
        {sub}
      </div>
    </div>
  );
}

function Lines({ raw, star }: { raw: string; star: number | null }) {
  const lines = parseAbilityDesc(raw);
  if (!lines.length) return null;
  return (
    <div className="text-[12px] leading-relaxed text-fg-secondary space-y-0.5">
      {lines.map((l, i) => (l.length === 0
        ? <div key={i} className="h-1.5" />
        : <p key={i}>{l.map((s, j) => <Seg key={j} seg={s} star={star} />)}</p>))}
    </div>
  );
}

const Divider = () => <div className="border-t border-border-subtle my-2.5" />;

function useStatLabel() {
  const { t } = useI18n();
  return (k: string) => {
    const key = `tft.stat.${k}` as TranslationKey;
    const v = t(key);
    return v && v !== key ? v : k;
  };
}

// ─── Unit ───────────────────────────────────────────────────────────────────

// Helden-Augment-Variante (DA_Elise19_HeroAugment_Override) und Verlaufs-Kennung
// (DA_Rakan19_UniqueTraitHistoryOverride) → Grund-Unit.
const HERO_OVERRIDE = /^(.+?)_?HeroAugment_?Override$/i;
const HISTORY_OVERRIDE = /^(.+?)_UniqueTraitHistoryOverride$/i;

function resolveUnit(assets: TftAssetsBundle, id: string): { shown: TftChampion | null; baseId: string; base: TftChampion | null; hero: boolean } {
  const shown = findChampion(assets, id);
  const hero = HERO_OVERRIDE.exec(id);
  const history = HISTORY_OVERRIDE.exec(id);
  const candidates = [shown?.aliasOf, hero?.[1], history?.[1], id].filter((x): x is string => !!x);
  const baseId = candidates.find(c => findChampion(assets, c)) ?? id;
  return { shown, baseId, base: findChampion(assets, baseId), hero: !!hero };
}

function UnitTip({ spec, data }: { spec: TipSpec; data: Data }) {
  const { t, lang } = useI18n();
  const statLabel = useStatLabel();
  const assets = data.assets!;
  const { shown, baseId, base, hero } = resolveUnit(assets, spec.id);
  const unit = shown ?? base;
  if (!unit) return null;
  // Synergien aus dem gezeigten Eintrag (Formen wie Sona tragen eigene), Kosten,
  // Faehigkeit, Werte und Freischaltung von der Grund-Unit.
  const traits = (unit.traits || []).filter(n => n && !/UniqueTrait/i.test(n));
  const costOf = base ?? unit;
  const showCost = costOf.shop !== false && costOf.cost > 0;
  const info = data.unitInfo;
  const entry = info?.units[baseId] ?? info?.units[spec.id] ?? null;
  const stats = hero ? null : unitDisplayStats(entry, info);
  const role = !hero && entry?.role ? info?.roles?.[entry.role] : undefined;
  // Rueckfall auf den englischen Bundle-Text erst, wenn feststeht, dass die
  // Sprachdatei die Unit nicht hat — sonst blitzt beim ersten Drueberfahren
  // Englisch auf, bis die Datei da ist. Nur ohne Platzhalter (Set 17: @ModifiedDamage@).
  const bundleDesc = data.extraReady && base?.ability?.desc && !/@\w+@/.test(base.ability.desc) ? base.ability.desc : null;
  const abilityName = entry ? pickLang(entry.ability.name, lang) : (data.extraReady ? base?.ability?.name : undefined);
  const abilityDesc = hero ? null : (entry ? pickLang(entry.ability.desc, lang) : bundleDesc);
  const heroAug = hero ? assets.augments?.[`${baseId}_HeroAugment`] : undefined;
  const heroLoc = heroAug ? tftAugmentLocalised(heroAug, lang) : null;
  // Dieselbe Aufloesung wie das Schloss auf der Kachel (tftUnlockBaseId): Kopien,
  // Verlaufs-Kennungen und Seraphines Formen zeigen die Freischaltung ihrer Unit.
  const unlockId = tftUnlockBaseId(assets, spec.id);
  const unlockCh = unlockId ? findChampion(assets, unlockId) : null;
  const unlock = unlockCh?.unlockInfo ? { level: unlockCh.unlockInfo.level, texts: tftUnlockTexts(unlockCh, lang) } : null;
  const star = spec.star;

  return (
    <div>
      <Head
        img={tftChampionTileUrl(assets, unit)}
        badge={<UnitUnlockLock assets={assets} id={spec.id} />}
        border={showCost ? costColor(costOf.cost) : undefined}
        name={tftLabel(unit, lang)}
        right={showCost ? <span className="text-[12px] font-semibold tabular-nums whitespace-nowrap" style={{ color: costColor(costOf.cost) }}>{costOf.cost}<span className="text-fg-muted font-normal"> {t('tft.cost')}</span></span> : null}
        sub={traits.length > 0 && (
          <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-1">
            {traits.map(name => {
              const tr = Object.values(assets.traits).find(x => x?.name === name);
              const icon = tr ? tftIconUrl(assets, tr.icon) : null;
              return (
                <span key={name} className="inline-flex items-center gap-1 text-[11px] text-fg-secondary">
                  {icon && <img src={icon} alt="" className="w-3.5 h-3.5 opacity-90" />}
                  {tftTraitLabelByName(assets, name, lang)}
                </span>
              );
            })}
          </div>
        )}
      />

      {role && (pickLang(role.name, lang) || pickLang(role.desc, lang)) && (
        <div className="mt-2 text-[11px] leading-snug">
          <span className="text-[#c39bff] font-semibold">{pickLang(role.name, lang)}</span>
          {pickLang(role.desc, lang) && <span className="text-fg-muted whitespace-pre-line"> · {pickLang(role.desc, lang)!.trim()}</span>}
        </div>
      )}

      {heroLoc && (
        <>
          <Divider />
          <div className="flex items-center gap-2 mb-1">
            {heroAug?.icon && <img src={tftIconUrl(assets, heroAug.icon) ?? ''} alt="" className="w-5 h-5 rounded" />}
            <span className="text-white text-[13px] font-semibold flex-1 min-w-0">{heroLoc.name}</span>
            <span className="text-[10px] uppercase tracking-wide text-fg-muted">{t('tft.tip.heroAugment')}</span>
          </div>
          <p className="text-[12px] leading-relaxed text-fg-secondary whitespace-pre-line">{heroLoc.desc}</p>
        </>
      )}

      {(abilityName || abilityDesc) && !hero && (
        <>
          <Divider />
          <div className="flex items-center gap-2 mb-1">
            <span className="text-white text-[13px] font-semibold flex-1 min-w-0 truncate">{abilityName}</span>
            {stats?.mana && (
              <span className="text-[12px] tabular-nums text-[#7cb7ff] whitespace-nowrap" title={statLabel('scaleMana')}>
                {stats.mana.start}<span className="text-fg-muted">/{stats.mana.max}</span>
              </span>
            )}
          </div>
          {abilityDesc ? <Lines raw={abilityDesc} star={star} /> : (!data.extraReady && <Skeleton lines={2} />)}
        </>
      )}
      {!entry && !data.extraReady && !hero && !abilityName && <><Divider /><Skeleton lines={2} /></>}

      {stats && (stats.hp || stats.ad || stats.attackSpeed || stats.armor != null || stats.range) && (
        <>
          <Divider />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <StatCell label={statLabel('scaleHealth')} values={stats.hp} star={star} />
            <StatCell label={statLabel('scaleAD')} values={stats.ad} star={star} />
            <StatCell label={statLabel('scaleAS')} text={stats.attackSpeed != null ? stats.attackSpeed.toFixed(2).replace(/0$/, '') : null} />
            <StatCell label={statLabel('scaleArmor')} text={stats.armor != null ? String(stats.armor) : null} />
            <StatCell label={statLabel('scaleMR')} text={stats.magicResist != null ? String(stats.magicResist) : null} />
            <StatCell label={t('tft.unit.range')} text={stats.range != null ? String(stats.range) : null} />
          </dl>
        </>
      )}

      {unlock && (unlock.texts.length > 0 || unlock.level != null) && (
        <>
          <Divider />
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-[#e0c75a] font-semibold mb-1">
            <img src={TFT_UNLOCK_ICON} alt="" className="w-4 h-4" />
            {t('tft.unlocks.unlock')}
          </div>
          <ul className="text-[12px] leading-snug text-fg-secondary space-y-0.5">
            {unlock.level != null && <li className="text-white">{t('tft.unlocks.level').replace('{n}', String(unlock.level))}</li>}
            {unlock.texts.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}

// ─── Item ───────────────────────────────────────────────────────────────────

function ItemTip({ spec, data }: { spec: TipSpec; data: Data }) {
  const { t, lang } = useI18n();
  const assets = data.assets!;
  const item = findItem(assets, spec.id);
  if (!item) return null;
  const canonical = itemCanonicalId(assets.items, spec.id);
  const text = itemTextFor(data.itemTexts, spec.id, lang) ?? itemTextFor(data.itemTexts, canonical, lang);
  // Rueckfall: englischer Text aus dem Bundle, nur ohne Platzhalter — und erst,
  // wenn die Sprachdatei geladen ist (sonst blitzt Englisch auf).
  const fallback = data.extraReady && !text && item.desc && !/@\w+@/.test(item.desc) ? formatTftDesc(item.desc) : null;
  const desc = text?.desc ?? fallback;
  const recipe = (item.composition || []).map(id => findItem(assets, id)).filter((x): x is NonNullable<typeof x> => !!x);

  return (
    <div>
      <Head img={tftIconUrl(assets, item.icon)} name={tftLabel(item, lang)} />
      {text?.stats && text.stats.length > 0 && <ItemStatLine stats={text.stats} className="mt-2 text-[12px]" />}
      {desc
        ? <p className="mt-2 text-[12px] leading-relaxed text-fg-secondary whitespace-pre-line">{desc}</p>
        : (!data.extraReady && <div className="mt-2"><Skeleton lines={2} /></div>)}
      {recipe.length === 2 && (
        <>
          <Divider />
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-fg-muted">
            <span className="mr-0.5">{t('tft.item.recipe')}</span>
            {recipe.map((r, i) => (
              <span key={i} className="inline-flex items-center gap-1">
                {i > 0 && <span className="text-fg-faint mr-0.5">+</span>}
                {tftIconUrl(assets, r.icon) && <img src={tftIconUrl(assets, r.icon)!} alt="" className="w-5 h-5 rounded-sm" />}
                <span className="text-fg-secondary">{tftLabel(r, lang)}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Synergie ───────────────────────────────────────────────────────────────

function findTraitAny(assets: TftAssetsBundle, id: string): [string, TftTrait] | null {
  const direct = findTrait(assets, id);
  if (direct) return [Object.keys(assets.traits).find(k => assets.traits[k] === direct) ?? id, direct];
  const byName = Object.entries(assets.traits).find(([, v]) => v?.name === id);
  return byName ?? null;
}

function TraitTip({ spec, assets }: { spec: TipSpec; assets: TftAssetsBundle }) {
  const { lang } = useI18n();
  const hit = findTraitAny(assets, spec.id);
  if (!hit) return null;
  const [apiName, trait] = hit;
  const r = tftTraitRendered(assets, apiName, lang);
  // Units mit dieser Synergie: nur Laden-Units (oder freischaltbare), ohne Kopien.
  const units = Object.entries(assets.champions)
    .filter(([, c]) => !c.aliasOf && (c.shop !== false || c.unlock === true) && c.cost > 0 && (c.traits || []).includes(trait.name))
    .sort(([, a], [, b]) => a.cost - b.cost || a.name.localeCompare(b.name));

  return (
    <div>
      <Head img={tftIconUrl(assets, trait.icon)} name={tftLabel(trait, lang)} />
      {r?.rendered.generalDesc && <p className="mt-2 text-[12px] leading-relaxed text-fg-secondary whitespace-pre-line">{r.rendered.generalDesc}</p>}
      {r && r.rendered.tiers.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[12px] leading-snug">
          {r.rendered.tiers.map((tier, i) => (
            <li key={i} className="flex gap-2">
              {/* True Damage A-/B-Seite: Buchstabe wie auf der Trait-Seite. */}
              <span className="text-white font-semibold tabular-nums min-w-5 text-right flex-shrink-0">{tier.minUnits}{tier.section ? ` ${String.fromCharCode(64 + tier.section)}` : ''}</span>
              <span className="text-fg-secondary">{tier.text}</span>
            </li>
          ))}
        </ul>
      )}
      {!r && trait.desc && <p className="mt-2 text-[12px] text-fg-secondary">{formatTftDesc(trait.desc)}</p>}
      {units.length > 0 && (
        <>
          <Divider />
          <div className="flex flex-wrap gap-1">
            {units.map(([id, c]) => {
              const url = tftChampionTileUrl(assets, c);
              return url
                ? (
                  <UnitLockFrame key={id} assets={assets} id={id}>
                    <img src={url} alt={tftLabel(c, lang)} className="w-7 h-7 rounded border" style={{ borderColor: costColor(c.cost) }} />
                  </UnitLockFrame>
                )
                : null;
            })}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Augment (nur Name, Stufe, Text — keine Statistik) ────────────────────────

const AUG_TIER_COLOR: Record<number, string> = { 1: '#9ab0bf', 2: '#e0c75a', 3: '#c39bff' };

function AugmentTip({ spec, assets }: { spec: TipSpec; assets: TftAssetsBundle }) {
  const { t, lang } = useI18n();
  const aug = assets.augments?.[spec.id]
    ?? Object.entries(assets.augments || {}).find(([k]) => k.toLowerCase() === spec.id.toLowerCase())?.[1];
  if (!aug) return null;
  const loc = tftAugmentLocalised(aug, lang);
  const tierKey = aug.tier >= 1 && aug.tier <= 3 ? (`tft.tip.augTier${aug.tier}` as TranslationKey) : null;
  return (
    <div>
      <Head
        img={tftIconUrl(assets, aug.icon)}
        border={AUG_TIER_COLOR[aug.tier]}
        name={loc.name}
        right={tierKey ? <span className="text-[11px] font-semibold whitespace-nowrap" style={{ color: AUG_TIER_COLOR[aug.tier] }}>{t(tierKey)}</span> : null}
      />
      {loc.desc && <p className="mt-2 text-[12px] leading-relaxed text-fg-secondary whitespace-pre-line">{loc.desc}</p>}
    </div>
  );
}

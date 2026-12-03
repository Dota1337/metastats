'use client';
import { useMemo, useState } from 'react';
import { withAlpha } from '../../lib/color';
import type { TftAssetsBundle } from '../../lib/tft-cdragon';
import { showUnlockLock, tftIconUrl, tftChampionTileUrl, findChampion, tftLabel, tftTraitDescription, tftTraitDisplayName } from '../../lib/tft-cdragon';
import { costColor as costColorOf } from '../../lib/tft-ui';
import { useI18n } from '../../lib/i18n';
import { tipAttrs } from '../../lib/tft-tip';
import UnitUnlockLock from './UnitUnlockLock';
import {
  computeActiveTraits,
  activeTraitStyleColor,
  type ActiveTrait,
} from '../../lib/tft-active-traits';

// CompActiveTraits — rendert die aktiven Synergien aus comp.typicalUnits
// gegen das Bundle gematcht. Eine Pill pro aktivem Trait mit Icon + Name +
// Count und Style-Color-Akzent. Click auf eine Pill expandiert eine Sub-
// Strip mit den Units die zur Trait-Aktivierung beitragen (multiplicity-
// aware mit ×2-Badge bei TwoTanky-Stacks).

interface TypicalUnit {
  characterId: string;
  count?: number | unknown;
  multiplicity?: number;
}

export default function CompActiveTraits({
  typicalUnits,
  clusterKey,
  assets,
  bucket,
  variant = 'pills',
  bare = false,
}: {
  typicalUnits: TypicalUnit[] | undefined | null;
  clusterKey: string;
  assets: TftAssetsBundle | null;
  bucket?: string;
  /** 'list' = eine Zeile je Synergie, fuer die schmale rechte Spalte der Detailseite. */
  variant?: 'pills' | 'list';
  /** Ohne eigene Box und Ueberschrift — Teil der Bauteil-Box der Detailseite
      (User 2026-10-10), die Ueberschrift setzt die Seite. */
  bare?: boolean;
}) {
  const { t } = useI18n();
  const traits = useMemo(
    () => computeActiveTraits(typicalUnits, clusterKey, assets),
    [typicalUnits, clusterKey, assets],
  );
  const [expanded, setExpanded] = useState<string | null>(null);

  if (traits.length === 0) return null;

  const Frame = bare ? 'div' : 'section';
  return (
    <Frame className={bare ? '' : 'mt-5 bg-surface-base border border-border-subtle rounded p-4'}>
      {!bare && (
        <h2 className="text-fg-secondary text-xs uppercase tracking-widest mb-3">
          {t('tft.comp.activeTraits')}
        </h2>
      )}
      <div className={variant === 'list' ? 'flex flex-col gap-1' : 'flex flex-wrap gap-2'}>
        {traits.map(tr => (
          <TraitPill
            key={tr.apiName}
            trait={tr}
            assets={assets}
            t={t}
            row={variant === 'list'}
            isExpanded={expanded === tr.apiName}
            onToggle={() => setExpanded(expanded === tr.apiName ? null : tr.apiName)}
          />
        ))}
      </div>
      {expanded && (() => {
        const tr = traits.find(x => x.apiName === expanded);
        if (!tr) return null;
        return (
          <TraitDrillDown
            trait={tr}
            assets={assets}
            t={t}
            bucket={bucket}
          />
        );
      })()}
    </Frame>
  );
}

function TraitPill({
  trait, assets, t, row = false, isExpanded, onToggle,
}: {
  trait: ActiveTrait;
  assets: TftAssetsBundle | null;
  t: (k: any) => string;
  /** Als volle Zeile statt Pill (Liste); der Hinweis steht dann rechts. */
  row?: boolean;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const { lang } = useI18n();
  const color = activeTraitStyleColor(trait.tier);
  const iconUrl = trait.icon ? tftIconUrl(assets, trait.icon) : null;
  const shownName = tftTraitDisplayName(assets, trait.apiName, lang);
  const tooltip = tftTraitDescription(assets, trait.apiName, lang) || shownName;
  const nextHint = trait.nextStyleMinUnits != null
    ? (t('tft.comp.activeTraits.nextHint') as string)
        .replace('{n}', String(trait.nextStyleMinUnits - trait.count))
    : null;
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`flex items-center gap-2 rounded-md border bg-surface-raised hover:bg-[#1a2238] transition-colors cursor-pointer ${row ? 'w-full px-2 py-1 text-left' : 'px-2.5 py-1.5'}`}
      style={{
        borderColor: isExpanded ? color : `${withAlpha(color, 0x66)}`,
        borderWidth: isExpanded ? 2 : 1,
      }}
      {...tipAttrs('trait', trait.apiName, { title: tooltip })}
      aria-expanded={isExpanded}
    >
      {iconUrl ? (
        <img
          src={iconUrl}
          alt={shownName}
          className="w-5 h-5"
          style={{ filter: `drop-shadow(0 0 2px ${color})` }}
        />
      ) : (
        <div className="w-5 h-5 rounded-sm" style={{ backgroundColor: `${withAlpha(color, 0x33)}` }} />
      )}
      <span
        className="text-xs font-bold tabular-nums w-5 text-center"
        style={{ color }}
      >
        {trait.count}
      </span>
      <span className={`text-white text-xs font-medium${row ? ' truncate min-w-0' : ''}`}>{shownName}</span>
      {nextHint && (
        <span className={`text-fg-muted text-[11px] tabular-nums${row ? ' ml-auto shrink-0 whitespace-nowrap' : ''}`}>{nextHint}</span>
      )}
    </button>
  );
}

// Drill-Down-Panel: zeigt die contributing Units für den ausgewählten Trait.
// Multiplicity-stack rendert als ×2-Badge auf der Unit-Tile. Lina zum
// jeweiligen /tft/units/[id]?bucket=… damit User direkt durchklickt.
function TraitDrillDown({
  trait, assets, t, bucket,
}: {
  trait: ActiveTrait;
  assets: TftAssetsBundle | null;
  t: (k: any) => string;
  bucket?: string;
}) {
  const { withLang, lang } = useI18n();
  const color = activeTraitStyleColor(trait.tier);
  return (
    <div
      className="mt-3 p-3 rounded-md border bg-surface-sunken"
      style={{ borderColor: `${withAlpha(color, 0x40)}` }}
    >
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[11px] uppercase tracking-widest font-semibold" style={{ color }}>
          {(t('tft.comp.activeTraits.contributors') as string).replace('{n}', String(trait.contributingUnits.length))}
        </span>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {trait.contributingUnits.map((u, idx) => {
          const ch = findChampion(assets, u.characterId);
          const url = tftChampionTileUrl(assets, ch);
          const cost = ch?.cost ?? 1;
          const href = bucket
            ? `/tft/units/${encodeURIComponent(u.characterId)}?bucket=${bucket}`
            : `/tft/units/${encodeURIComponent(u.characterId)}`;
          return (
            <a
              key={`${u.characterId}-${idx}`}
              href={withLang(href)}
              className="flex flex-col items-center gap-1 hover:scale-105 transition-transform"
              {...tipAttrs('unit', u.characterId, { title: tftLabel(ch, lang) || u.characterId })}
            >
              <div className="relative">
                {url ? (
                  <img
                    src={url}
                    alt={tftLabel(ch, lang) || u.characterId}
                    className="w-10 h-10 rounded-md border-2 object-cover"
                    style={{ borderColor: costColorOf(cost) }}
                  />
                ) : (
                  <div className="w-10 h-10 rounded-md bg-surface-overlay" />
                )}
                <UnitUnlockLock assets={assets} id={u.characterId} />
                {u.stack >= 2 && (
                  <div
                    className={`absolute ${showUnlockLock(assets, u.characterId) ? '-bottom-1' : '-top-1'} -right-1 bg-accent-fill text-white text-[8px] font-bold rounded-full w-4 h-4 flex items-center justify-center shadow leading-none`}
                    title={t('tft.comp.activeTraits.multiplicityStack')}
                  >
                    ×2
                  </div>
                )}
              </div>
              <div className="text-white text-[11px] text-center max-w-[55px] truncate">
                {tftLabel(ch, lang) || u.characterId.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '')}
              </div>
            </a>
          );
        })}
      </div>
    </div>
  );
}

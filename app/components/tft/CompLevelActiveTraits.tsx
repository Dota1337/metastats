'use client';
import { useMemo } from 'react';
import { withAlpha } from '../../lib/color';
import type { TftAssetsBundle } from '../../lib/tft-cdragon';
import { tftIconUrl, tftTraitDisplayName } from '../../lib/tft-cdragon';
import { useI18n } from '../../lib/i18n';
import { tipAttrs } from '../../lib/tft-tip';
import { computeActiveTraits, activeTraitStyleColor } from '../../lib/tft-active-traits';

// Active-Traits-Mini-Strip pro Boards-by-Activation-Card. Berechnet die
// Synergien aus den row-spezifischen typicalUnits — Spieler sieht „bei
// Aktivierungs-Stufe 6 sind diese Traits aktiv". Kompakt: nur Icon +
// Count + Style-Color, kein Name, kein Drill-Down (wäre zu dicht).

export default function CompLevelActiveTraits({
  typicalUnits,
  clusterKey,
  assets,
}: {
  typicalUnits: Array<{ characterId: string; count?: number | unknown }>;
  clusterKey: string;
  assets: TftAssetsBundle | null;
}) {
  const { lang } = useI18n();
  const traits = useMemo(
    () => computeActiveTraits(typicalUnits, clusterKey, assets),
    [typicalUnits, clusterKey, assets],
  );
  if (traits.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-2 border-t border-border-subtle">
      {traits.map(tr => {
        const color = activeTraitStyleColor(tr.tier);
        const iconUrl = tr.icon ? tftIconUrl(assets, tr.icon) : null;
        return (
          <div
            key={tr.apiName}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-sunken border"
            style={{ borderColor: `${withAlpha(color, 0x55)}` }}
            {...tipAttrs('trait', tr.apiName, { title: `${tr.count} ${tftTraitDisplayName(assets, tr.apiName, lang)}` })}
          >
            {iconUrl ? (
              <img
                src={iconUrl}
                alt=""
                className="w-3.5 h-3.5"
                style={{ filter: `drop-shadow(0 0 1px ${color})` }}
              />
            ) : (
              <div className="w-3.5 h-3.5 rounded-sm" style={{ backgroundColor: `${withAlpha(color, 0x33)}` }} />
            )}
            <span
              className="text-[11px] font-bold tabular-nums"
              style={{ color }}
            >
              {tr.count}
            </span>
          </div>
        );
      })}
    </div>
  );
}

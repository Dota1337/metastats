'use client';
// Karte "Fähigkeit | Werte" der Unit-Detailseite (wie MetaTFT: Umschalter,
// Knöpfe je Form, Werte je Stern). Text und Werte aus tft-unit-info.ts; die
// Sternknöpfe heben den Wert der gewählten Stufe hervor, ohne die anderen zu
// verstecken. Fehlt die Unit in der Datei, zeigt die Karte nichts.
import { useState } from 'react';
import { useI18n, type TranslationKey } from '../../../lib/i18n';
import type { TftAssetsBundle } from '../../../lib/tft-cdragon';
import { parseAbilityDesc, pickLang, type UnitInfoFile } from '../../../lib/tft-unit-info';
import {
  abilityFormButton, abilityForms, abilityShownId, abilityStarCount, abilityStats, unitStatCells,
} from '../../../lib/tft-unit-ability-view';
import { starColor } from '../../../lib/tft-ui';
import { Seg, StatCell } from './ability-parts';

type Tab = 'ability' | 'stats';

export default function UnitAbilityCard({ unitId, info, assets }: {
  unitId: string;
  info: UnitInfoFile | null;
  assets: TftAssetsBundle | null;
}) {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<Tab>('ability');
  const [star, setStar] = useState<number | null>(null);
  const base = info?.units[unitId];
  const { baseId, forms } = info ? abilityForms(info, unitId) : { baseId: unitId, forms: [] as string[] };
  const [form, setForm] = useState<string>(unitId);
  if (!info || !base) return null;
  // Formen, Werte und Sternknoepfe: tft-unit-ability-view.ts (auch fuer die Companion-Huelle).
  const shownId = abilityShownId(info, unitId, form);
  const entry = info.units[shownId]!;
  const stats = abilityStats(info, baseId, shownId);
  const name = pickLang(entry.ability.name, lang);
  const lines = parseAbilityDesc(pickLang(entry.ability.desc, lang));
  const starCount = abilityStarCount(lines);
  const statLabel = (k: string) => {
    const key = `tft.stat.${k}` as TranslationKey;
    const v = t(key);
    return v && v !== key ? v : k;
  };

  return (
    <div className="bg-surface-base border border-border-subtle rounded-lg overflow-hidden">
      <div role="tablist" className="grid grid-cols-2 border-b border-border-subtle">
        {(['ability', 'stats'] as Tab[]).map(k => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`py-2.5 text-[13px] font-medium transition-colors border-b-2 -mb-px ${
              tab === k ? 'text-white border-accent' : 'text-fg-muted border-transparent hover:text-fg-secondary'
            }`}
          >
            {t(k === 'ability' ? 'tft.unit.ability' : 'tft.unit.stats')}
          </button>
        ))}
      </div>

      <div className="p-4">
        <div className="flex items-center justify-center gap-1.5 mb-3" role="group" aria-label={t('tft.stars')}>
          {Array.from({ length: starCount }, (_, i) => i + 1).map(s => (
            <button
              key={s}
              type="button"
              aria-pressed={star === s}
              onClick={() => setStar(star === s ? null : s)}
              className={`px-2.5 py-1 rounded border text-[12px] leading-none transition-colors ${
                star === s ? 'border-accent bg-accent-a10' : 'border-border-subtle hover:border-accent-a40'
              }`}
              style={{ color: starColor(s) }}
            >
              {'★'.repeat(s)}
            </button>
          ))}
        </div>

        {tab === 'ability' && (
          <>
            {forms.length > 0 && (
              <div className="flex flex-wrap justify-center gap-1.5 mb-3">
                {[baseId, ...forms].map(id => {
                  const e = info.units[id];
                  const label = id === baseId ? t('tft.unit.formDefault') : (pickLang(e?.form, lang) ?? id);
                  const { icon, title } = abilityFormButton(assets, id, baseId, label, lang);
                  const active = shownId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setForm(id)}
                      title={title}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                        active ? 'border-accent-fill bg-accent-fill text-white' : 'border-border-subtle text-fg-secondary hover:border-accent-a40 hover:text-white'
                      }`}
                    >
                      {icon && <img src={icon} alt="" className="w-3.5 h-3.5" />}
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex items-center gap-2 mb-2">
              <span className="text-white text-[14px] font-semibold flex-1 min-w-0 truncate">{name}</span>
              {stats?.mana && (
                <span className="text-[12px] tabular-nums text-[#7cb7ff] whitespace-nowrap" title={statLabel('scaleMana')}>
                  {stats.mana.start}<span className="text-fg-muted">/{stats.mana.max}</span>
                </span>
              )}
            </div>
            <div className="text-[13px] leading-relaxed text-fg-secondary space-y-0.5">
              {lines.map((l, i) => (l.length === 0
                ? <div key={i} className="h-2" />
                : <p key={i}>{l.map((s, j) => <Seg key={j} seg={s} star={star} />)}</p>))}
            </div>
          </>
        )}

        {tab === 'stats' && stats && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[12px]">
            {unitStatCells(stats).map(c => (
              <StatCell
                key={c.key}
                label={c.key === 'range' ? t('tft.unit.range') : statLabel(c.key)}
                values={c.values}
                text={c.text}
                star={c.values ? star : null}
              />
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

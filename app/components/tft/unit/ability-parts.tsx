'use client';
// Bausteine fuer Faehigkeits-Text und Werte je Stern — gemeinsam fuer die Karte
// „Fähigkeit | Werte" der Unit-Seite (UnitAbilityCard) und die Infokarte beim
// Drueberfahren (tip/TftTipCard). Aus UnitAbilityCard herausgezogen, Aussehen
// unveraendert.
import type { AbilitySeg, AbilityStyle } from '../../../lib/tft-unit-info';

export const STYLE_CLASS: Record<AbilityStyle, string> = {
  bright: 'text-white font-semibold',
  magic: 'text-[#7cb7ff]',
  physical: 'text-[#ff9b5a]',
  health: 'text-[#3ecf8e]',
  stat: 'text-[#e0c75a]',
  keyword: 'text-[#c39bff]',
  dim: 'text-fg-muted',
  rules: 'text-fg-muted text-[11px] italic',
};

// Symbole im Text (%i:scaleAP%): kurzes Kürzel.
const ICON_SHORT: Record<string, string> = {
  scaleAP: 'AP', scaleAD: 'AD', scaleHealth: 'HP', scaleAS: 'AS', scaleDA: 'DA', scaleArmor: 'AR', scaleMR: 'MR',
};

export function Seg({ seg, star }: { seg: AbilitySeg; star: number | null }) {
  const cls = seg.style ? STYLE_CLASS[seg.style] : '';
  if (seg.k === 'text') return <span className={cls}>{seg.text}</span>;
  if (seg.k === 'icon') {
    return (
      <span className="inline-block align-[1px] mx-0.5 px-1 rounded bg-surface-overlay text-[9px] font-semibold text-fg-secondary leading-[14px]">
        {ICON_SHORT[seg.icon] ?? seg.icon.replace(/^scale/, '')}
      </span>
    );
  }
  return <StarValues values={seg.values} suffix={seg.suffix} star={star} className={cls || 'text-white'} />;
}

// "375/565/6500" mit hervorgehobener Stufe; ohne Wahl alle gleich hell.
export function StarValues({ values, suffix = '', star, className = '' }: {
  values: Array<string | number>; suffix?: string; star: number | null; className?: string;
}) {
  // Gewaehlter Stern ohne eigenen Wert (4★ bei Werten fuer 3 Stufen): alle normal zeigen.
  const shown = star != null && star > values.length ? null : star;
  return (
    <span className={`tabular-nums ${className}`}>
      {values.map((v, i) => (
        <span key={i}>
          {i > 0 && <span className="text-fg-faint">/</span>}
          <span className={shown == null ? 'font-semibold' : i + 1 === shown ? 'font-bold underline decoration-2 underline-offset-2' : 'opacity-45'}>
            {typeof v === 'number' ? v.toLocaleString('de-DE') : v}
          </span>
        </span>
      ))}
      {suffix}
    </span>
  );
}

export function StatCell({ label, values, text, star = null }: {
  label: string; values?: number[] | null; text?: string | null; star?: number | null;
}) {
  if (!values && !text) return null;
  return (
    <div>
      <dt className="text-fg-muted text-[11px]">{label}</dt>
      <dd className="text-white text-[13px] font-medium mt-0.5">
        {values ? <StarValues values={values} star={star} /> : <span className="tabular-nums">{text}</span>}
      </dd>
    </div>
  );
}

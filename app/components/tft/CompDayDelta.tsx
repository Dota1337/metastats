'use client';
import { useI18n } from '../../lib/i18n';
import type { DayDelta } from '../../lib/tft-comp-day-delta';

export interface DayDeltaView { loading: boolean; value: DayDelta | null }

// Tages-Pfeil unter dem Durchschnittsplatz (User 22.12.2026): gruen ▲ besser,
// rot ▼ schlechter; Unterschiede im Bereich des Zufalls blass. Die Zeile hat
// immer dieselbe Hoehe (beim Laden leer), damit die Liste nicht springt.
export default function CompDayDelta({ view }: { view: DayDeltaView }) {
  const { t, lang } = useI18n();
  const base = 'block h-4 text-xs leading-4 font-medium whitespace-nowrap tabular-nums';
  if (view.loading) return <span className={base} aria-hidden="true" />;
  const d = view.value;
  if (!d || d.deltaAvgPlace == null || d.avgPlaceNow == null || d.avgPlacePrev == null) {
    return <span className={`${base} text-fg-faint`} title={t('tft.velocity.notEnough')}>—</span>;
  }
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
    .toLocaleDateString(lang, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const detail = t('tft.delta.tooltipDetail')
    .replace('{now}', day(d.dayNow))
    .replace('{nowAvg}', d.avgPlaceNow.toFixed(2))
    .replace('{nowGames}', d.gamesNow.toLocaleString(lang))
    .replace('{prev}', day(d.dayPrev))
    .replace('{prevAvg}', d.avgPlacePrev.toFixed(2))
    .replace('{prevGames}', d.gamesPrev.toLocaleString(lang));
  // Aus den angezeigten Werten: „4.25 → 4.25“ darf nicht 0.01 heissen.
  const shown = Number(d.avgPlaceNow.toFixed(2)) - Number(d.avgPlacePrev.toFixed(2));
  const size = Math.abs(shown).toFixed(2);
  if (size === '0.00') {
    return <span className={`${base} text-fg-faint`} title={detail}>{size}</span>;
  }
  const better = shown < 0; // kleinerer Platz = besser
  const tone = better ? 'var(--pos-win)' : 'var(--pos-loss-text)';
  return (
    <span
      className={base}
      style={{ color: d.strong ? tone : `color-mix(in srgb, ${tone} 45%, var(--fg-faint))` }}
      title={`${t(better ? 'tft.velocity.better' : 'tft.velocity.worse')} — ${detail}`}
    >
      {better ? '▲' : '▼'} {size}
    </span>
  );
}

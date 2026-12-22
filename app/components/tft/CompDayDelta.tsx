'use client';
import { useI18n, type TranslationKey } from '../../lib/i18n';
import { shownDayDelta, type DayDelta } from '../../lib/tft-comp-day-delta';

export interface DayDeltaView { loading: boolean; value: DayDelta | null }

/** Aussehen eines Tages-Pfeils, geteilt von Liste und Uebersicht: Farbe (kleine
 *  Unterschiede blass), Betrag und Tooltip. null = kein Vergleich. */
export function dayDeltaLook(d: DayDelta | null, t: (k: TranslationKey) => string, lang: string):
  { better: boolean; size: string; color: string; title: string } | null {
  const shown = shownDayDelta(d);
  if (!d || shown == null || d.avgPlaceNow == null || d.avgPlacePrev == null) return null;
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
    .toLocaleDateString(lang, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const detail = t('tft.delta.tooltipDetail')
    .replace('{now}', day(d.dayNow))
    .replace('{nowAvg}', d.avgPlaceNow.toFixed(2))
    .replace('{nowGames}', d.gamesNow.toLocaleString(lang))
    .replace('{prev}', day(d.dayPrev))
    .replace('{prevAvg}', d.avgPlacePrev.toFixed(2))
    .replace('{prevGames}', d.gamesPrev.toLocaleString(lang));
  const size = Math.abs(shown).toFixed(2);
  const better = shown < 0; // kleinerer Platz = besser
  if (shown === 0) return { better, size, color: 'var(--fg-faint)', title: detail };
  const tone = better ? 'var(--pos-win)' : 'var(--pos-loss-text)';
  return {
    better, size,
    color: d.strong ? tone : `color-mix(in srgb, ${tone} 45%, var(--fg-faint))`,
    title: `${t(better ? 'tft.velocity.better' : 'tft.velocity.worse')} — ${detail}`,
  };
}

// Tages-Pfeil unter dem Durchschnittsplatz (User 22.12.2026): gruen ▲ besser,
// rot ▼ schlechter; Unterschiede im Bereich des Zufalls blass. Die Zeile hat
// immer dieselbe Hoehe (beim Laden leer), damit die Liste nicht springt.
export default function CompDayDelta({ view }: { view: DayDeltaView }) {
  const { t, lang } = useI18n();
  const base = 'block h-4 text-xs leading-4 font-medium whitespace-nowrap tabular-nums';
  if (view.loading) return <span className={base} aria-hidden="true" />;
  const look = dayDeltaLook(view.value, t, lang);
  if (!look) return <span className={`${base} text-fg-faint`} title={t('tft.velocity.notEnough')}>—</span>;
  return (
    <span className={base} style={{ color: look.color }} title={look.title}>
      {look.size === '0.00' ? look.size : `${look.better ? '▲' : '▼'} ${look.size}`}
    </span>
  );
}

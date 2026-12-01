'use client';
// „Stand HH:MM" neben dem Zeitraum der TFT-Listen (Plan Teil 3, 01.12.2026):
// nur wenn die Antwort einen Teiltag enthaelt (filters.partialAt, Schalter
// TFT_PARTIAL_DAY). Uhrzeit in der Ortszeit des Browsers — der Server kennt
// sie nicht, deshalb erst nach dem Hydrieren (Server-HTML ohne Zusatz, sonst
// Hydration-Fehler).
import { useSyncExternalStore } from 'react';
import { useI18n } from './i18n';

const noopSubscribe = () => () => {};

/** Nur die Uhrzeit „HH:MM" des Teiltags (schmale Felder); null ohne Teiltag oder vor dem Hydrieren. */
export function usePartialTime(partialAt: string | null | undefined): string | null {
  const client = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!client || !partialAt) return null;
  const ms = Date.parse(partialAt);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Text „Stand HH:MM" fuer den Teiltag; null ohne Teiltag oder vor dem Hydrieren. */
export function usePartialAsOf(partialAt: string | null | undefined): string | null {
  const { t } = useI18n();
  const time = usePartialTime(partialAt);
  return time ? t('tft.filter.asOf').replace('{time}', time) : null;
}

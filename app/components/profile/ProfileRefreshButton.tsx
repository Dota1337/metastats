'use client';
import { useEffect, useRef, useState } from 'react';
import { useI18n, type TranslationKey } from '../../lib/i18n';

// Aktualisieren-Knopf im Spielerkopf (TFT und LoL), fuer alle Besucher. Nur Anzeige
// und Sperre; was neu geladen wird, entscheidet die Seite. Beim Spielerwechsel mit
// key={Kennung} einhaengen, dann beginnt er von vorn.

type State = 'idle' | 'busy' | 'done' | 'failed';
const LABELS: Record<State, TranslationKey> = {
  idle: 'profile.refresh.button', busy: 'profile.refresh.busy', done: 'profile.refresh.done', failed: 'profile.refresh.failed',
};
const STATES = Object.keys(LABELS) as State[];
const LOCK_MS = { done: 60_000, failed: 5_000 };

export default function ProfileRefreshButton({ onRefresh, disabled = false }: {
  /** true = frische Daten von Riot uebernommen. */
  onRefresh: () => Promise<boolean>;
  /** Profil oder Spielliste laedt gerade selbst. */
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<State>('idle');
  const locked = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; window.clearTimeout(timer.current); };
  }, []);

  const click = async () => {
    if (locked.current || disabled) return;
    locked.current = true;
    setState('busy');
    const ok = await onRefresh().catch(() => false);
    if (!mounted.current) return;
    const next = ok ? 'done' : 'failed';
    setState(next);
    timer.current = window.setTimeout(() => { locked.current = false; setState('idle'); }, LOCK_MS[next]);
  };

  return (
    <button
      type="button"
      data-banner-skip
      onClick={click}
      disabled={disabled || state !== 'idle'}
      aria-busy={state === 'busy'}
      className="inline-grid items-center justify-items-center h-6 px-3 rounded-full border border-border-default bg-surface-raised text-fg-secondary text-xs transition-colors enabled:hover:text-white enabled:hover:border-accent disabled:cursor-default"
    >
      {/* Alle vier Zustaende uebereinander: der Knopf behaelt seine Breite. */}
      {STATES.map(s => (
        <span key={s} aria-hidden={s !== state} className={`[grid-area:1/1] inline-flex items-center gap-1.5 ${s === state ? '' : 'invisible'}`}>
          {s === 'done' ? <CheckIcon /> : <RefreshIcon spin={s === 'busy' && state === 'busy'} />}
          {t(LABELS[s])}
        </span>
      ))}
    </button>
  );
}

const ICON = { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

function RefreshIcon({ spin }: { spin: boolean }) {
  return (
    <svg {...ICON} className={spin ? 'animate-spin motion-reduce:animate-none' : ''}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

function CheckIcon() {
  return <svg {...ICON}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
}

'use client';
// Suchfeld der Filterzeile im Build- und Item-Bereich (Plan 02.01.2027).
// Reiter Items: nur Text. Reiter Builds: Vorschlaege, Klick oder Enter haelt ein
// Item fest, mehrere muessen alle im Build stecken. Bedienung wie CompSearchBox.
import { useId, useRef, useState } from 'react';
import { useI18n } from '../../../lib/i18n';
import type { TftAssetsBundle } from '../../../lib/tft-cdragon';
import { MAX_ITEM_PICKS, type ItemOption } from '../../../lib/tft-unit-item-search';
import TftItemIcon from '../TftItemIcon';

const MAX_SUGGESTIONS = 8;

export default function UnitItemSearch({ text, onText, picks, onPicks, matches, labelOf, picking, assets }: {
  text: string;
  onText: (v: string) => void;
  picks: string[];
  onPicks: (next: string[]) => void;
  /** Treffer zum Text, null ohne Text. */
  matches: ItemOption[] | null;
  labelOf: (id: string) => string;
  /** Items festhalten (Reiter Builds). */
  picking: boolean;
  assets: TftAssetsBundle | null;
}) {
  const { t } = useI18n();
  const listId = `unit-item-search-${useId().replace(/:/g, '')}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);

  const suggestions = picking && picks.length < MAX_ITEM_PICKS
    ? (matches ?? []).filter(o => !picks.includes(o.id)).slice(0, MAX_SUGGESTIONS) : [];
  const showDrop = open && suggestions.length > 0;
  const hiIdx = Math.min(hi, Math.max(suggestions.length - 1, 0));
  const optId = (i: number) => `${listId}-o${i}`;
  const chips = picking ? picks : [];

  const add = (id: string) => { onPicks([...picks, id]); setHi(0); inputRef.current?.focus(); };
  const remove = (id: string) => { onPicks(picks.filter(p => p !== id)); inputRef.current?.focus(); };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Waehrend der Eingabe koreanischer/chinesischer Zeichen gehoert Enter der Tastatur.
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setOpen(true);
      setHi(open ? Math.min(hiIdx + 1, suggestions.length - 1) : 0);
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setHi(Math.max(hiIdx - 1, 0));
    } else if (e.key === 'Enter' && suggestions.length) {
      e.preventDefault();
      add(suggestions[hiIdx].id);
    } else if (e.key === 'Escape' && showDrop) {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'Backspace' && text === '' && chips.length) {
      e.preventDefault();
      onPicks(picks.slice(0, -1));
    }
  };

  return (
    <div className="relative w-full sm:w-80">
      <div
        className={`flex flex-wrap items-center gap-1 bg-surface-raised border rounded pl-2 pr-1 py-1 ${open ? 'border-accent-a60' : 'border-border-subtle'}`}
        onMouseDown={e => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus(); } }}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none w-3.5 h-3.5 shrink-0 text-fg-secondary">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="m10.5 10.5 3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        {chips.map(id => (
          <span key={id} className="inline-flex items-center gap-1 rounded bg-surface-overlay border border-border-subtle pl-1 pr-0.5 py-0.5 text-white max-w-full">
            <TftItemIcon apiName={id} assets={assets} className="w-4 h-4" tip={false} />
            <span className="truncate max-w-[9rem]">{labelOf(id)}</span>
            <button
              type="button"
              onClick={() => remove(id)}
              aria-label={t('tft.search.removeChip').replace('{name}', labelOf(id))}
              className="w-6 h-6 -my-1 inline-flex items-center justify-center rounded text-fg-muted hover:text-white"
            >
              <svg aria-hidden="true" viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={text}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={e => { onText(e.target.value); setOpen(true); setHi(0); }}
          onKeyDown={onKey}
          placeholder={chips.length ? '' : t('tft.search.items')}
          aria-label={t('tft.search.items')}
          autoComplete="off"
          {...(picking ? {
            role: 'combobox', 'aria-expanded': showDrop, 'aria-controls': listId, 'aria-autocomplete': 'list' as const,
            'aria-activedescendant': showDrop ? optId(hiIdx) : undefined,
          } : {})}
          style={{ outline: 'none' }}
          // 16px auf dem Handy: darunter zoomt iOS beim Antippen hinein.
          className="flex-1 min-w-[6rem] bg-transparent px-1 py-0.5 text-[16px] sm:text-[12px] text-white placeholder:text-fg-faint"
        />
      </div>
      {picking && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('tft.search.items')}
          hidden={!showDrop}
          className="absolute left-0 right-0 top-full mt-1 z-30 max-h-80 overflow-y-auto rounded border border-border-subtle bg-surface-raised shadow-lg py-1"
        >
          {suggestions.map((o, i) => (
            <li
              key={o.id}
              id={optId(i)}
              role="option"
              aria-selected={i === hiIdx}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setHi(i)}
              onClick={() => add(o.id)}
              className={`flex items-center gap-2 px-2 py-1.5 cursor-pointer text-[13px] ${i === hiIdx ? 'bg-surface-overlay text-white' : 'text-fg-primary'}`}
            >
              <TftItemIcon apiName={o.id} assets={assets} className="w-6 h-6" tip={false} />
              <span className="truncate">{o.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

'use client';
import { useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import {
  tftChampionTileUrl, tftIconUrl, tftLabel, tftTraitDisplayName, tftTraitLabelByName, type TftAssetsBundle,
} from '../../lib/tft-cdragon';
import { costColor } from '../../lib/tft-ui';
import type { CompSearchChip } from '../../lib/tft-comp-families';

// Comp-Suche mit Kaertchen (User 06.12.2026: „bei der Suche mit Enter die Unit
// locken. Das möchte ich auch bei uns haben" — wie MetaTFT „Filter Comps").
// Tippen filtert wie bisher als Freitext und zeigt Vorschlaege (Units, Traits)
// mit Bild. Enter nimmt den markierten, sonst den ersten Vorschlag als
// Kaertchen; mehrere Kaertchen muessen alle passen (visibleFamilies).
// × oder die Ruecktaste im leeren Feld entfernen ein Kaertchen.

const MAX_SUGGESTIONS = 8;

interface Option {
  chip: CompSearchChip;
  label: string;
  // Zusatz bei gleichem Namen (zwei Units heissen „Akali").
  extra: string | null;
  img: string | null;
  border: string | null;
}

export default function CompSearchBox({
  text, onText, chips, onChips, options, assets, onFocus, className = '',
}: {
  text: string;
  onText: (v: string) => void;
  chips: CompSearchChip[];
  onChips: (next: CompSearchChip[]) => void;
  options: { units: string[]; traits: string[] };
  assets: TftAssetsBundle | null;
  onFocus?: () => void;
  className?: string;
}) {
  const { t, lang } = useI18n();
  const listId = `comp-search-${useId().replace(/:/g, '')}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);

  const optionOf = (chip: CompSearchChip): Option | null => {
    if (!assets) return null;
    if (chip.kind === 'unit') {
      const c = assets.champions?.[chip.id];
      if (!c) return null;
      return { chip, label: tftLabel(c, lang) || c.name, extra: null, img: tftChampionTileUrl(assets, c), border: costColor(c.cost ?? 1) };
    }
    const tr = assets.traits?.[chip.id];
    if (!tr) return null;
    return { chip, label: tftTraitDisplayName(assets, chip.id, lang), extra: null, img: tftIconUrl(assets, tr.icon), border: null };
  };

  // Alle waehlbaren Eintraege; gleiche Namen bekommen den ersten Trait dazu.
  const all = useMemo(() => {
    const list = [
      ...options.units.map(id => optionOf({ kind: 'unit', id })),
      ...options.traits.map(id => optionOf({ kind: 'trait', id })),
    ].filter((o): o is Option => !!o);
    const seen = new Map<string, number>();
    for (const o of list) seen.set(`${o.chip.kind}|${o.label}`, (seen.get(`${o.chip.kind}|${o.label}`) || 0) + 1);
    for (const o of list) {
      if (o.chip.kind !== 'unit' || (seen.get(`unit|${o.label}`) || 0) < 2) continue;
      const first = assets?.champions?.[o.chip.id]?.traits?.[0];
      o.extra = first ? tftTraitLabelByName(assets, first, lang) : null;
    }
    return list;
    // optionOf haengt nur an assets und lang.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, assets, lang]);

  const q = text.trim().toLowerCase();
  const suggestions = useMemo(() => {
    if (!q) return [];
    const taken = new Set(chips.map(c => `${c.kind}|${c.id}`));
    const scored: Array<{ o: Option; s: number }> = [];
    for (const o of all) {
      if (taken.has(`${o.chip.kind}|${o.chip.id}`)) continue;
      const en = (o.chip.kind === 'unit' ? assets?.champions?.[o.chip.id]?.name : assets?.traits?.[o.chip.id]?.name) || '';
      const names = [o.label.toLowerCase(), en.toLowerCase()];
      const s = names.some(n => n.startsWith(q)) ? 0 : names.some(n => n.includes(q)) ? 1 : -1;
      if (s >= 0) scored.push({ o, s });
    }
    scored.sort((a, b) => a.s - b.s || (a.o.chip.kind === b.o.chip.kind ? 0 : a.o.chip.kind === 'unit' ? -1 : 1)
      || a.o.label.localeCompare(b.o.label, lang));
    return scored.slice(0, MAX_SUGGESTIONS).map(x => x.o);
  }, [q, all, chips, assets, lang]);

  const shownChips = chips.map(optionOf).filter((o): o is Option => !!o);
  const showDrop = open && suggestions.length > 0;
  const hiIdx = Math.min(hi, Math.max(suggestions.length - 1, 0));
  const optId = (i: number) => `${listId}-o${i}`;

  const add = (o: Option) => {
    onChips([...chips, o.chip]);
    onText('');
    setHi(0);
    inputRef.current?.focus();
  };
  const remove = (chip: CompSearchChip) => {
    onChips(chips.filter(c => !(c.kind === chip.kind && c.id === chip.id)));
    inputRef.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (!suggestions.length) return;
      e.preventDefault();
      setOpen(true);
      setHi(open ? Math.min(hiIdx + 1, suggestions.length - 1) : 0);
    } else if (e.key === 'ArrowUp') {
      if (!suggestions.length) return;
      e.preventDefault();
      setHi(Math.max(hiIdx - 1, 0));
    } else if (e.key === 'Enter') {
      if (!suggestions.length) return;
      e.preventDefault();
      add(suggestions[hiIdx]);
    } else if (e.key === 'Escape') {
      if (showDrop) { e.preventDefault(); setOpen(false); }
    } else if (e.key === 'Backspace' && text === '' && chips.length) {
      e.preventDefault();
      onChips(chips.slice(0, -1));
    }
  };

  const Img = ({ o, size }: { o: Option; size: string }) => (o.img ? (
    <img
      src={o.img}
      alt=""
      className={`${size} shrink-0 object-cover ${o.chip.kind === 'unit' ? 'rounded border' : ''}`}
      style={o.border ? { borderColor: o.border } : undefined}
    />
  ) : null);

  return (
    <div className={`relative w-full sm:w-96 ${className}`}>
      <div
        className={`flex flex-wrap items-center gap-1 bg-surface-raised border rounded px-1.5 py-1 ${open ? 'border-accent-a60' : 'border-border-subtle'}`}
        onMouseDown={e => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus(); } }}
      >
        {shownChips.map(o => (
          <span key={`${o.chip.kind}|${o.chip.id}`} className="inline-flex items-center gap-1 rounded bg-surface-overlay border border-border-subtle pl-1 pr-0.5 py-0.5 text-xs text-fg-primary max-w-full">
            <Img o={o} size="w-4 h-4" />
            <span className="truncate">{o.label}</span>
            <button
              type="button"
              onClick={() => remove(o.chip)}
              aria-label={(t('tft.search.removeChip') as string).replace('{name}', o.label)}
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
          onFocus={() => { setOpen(true); onFocus?.(); }}
          onBlur={() => setOpen(false)}
          onChange={e => { onText(e.target.value); setOpen(true); setHi(0); }}
          onKeyDown={onKey}
          placeholder={chips.length ? '' : (t('tft.search.comps') as string)}
          aria-label={t('tft.search.comps') as string}
          role="combobox"
          aria-expanded={showDrop}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showDrop ? optId(hiIdx) : undefined}
          style={{ outline: 'none' }}
          className="flex-1 min-w-[8rem] bg-transparent px-1.5 py-0.5 text-sm text-white placeholder:text-fg-faint"
        />
      </div>
      <ul
        id={listId}
        role="listbox"
        hidden={!showDrop}
        className="absolute left-0 right-0 top-full mt-1 z-30 max-h-80 overflow-y-auto rounded border border-border-subtle bg-surface-raised shadow-lg py-1"
      >
        {suggestions.map((o, i) => (
          <li
            key={`${o.chip.kind}|${o.chip.id}`}
            id={optId(i)}
            role="option"
            aria-selected={i === hiIdx}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => setHi(i)}
            onClick={() => add(o)}
            className={`flex items-center gap-2 px-2 py-1.5 cursor-pointer text-sm ${i === hiIdx ? 'bg-surface-overlay text-white' : 'text-fg-primary'}`}
          >
            <Img o={o} size="w-6 h-6" />
            <span className="truncate">{o.label}</span>
            {o.extra && <span className="truncate text-xs text-fg-muted">{o.extra}</span>}
            <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-fg-muted">
              {t(o.chip.kind === 'unit' ? 'tft.search.kindUnit' : 'tft.search.kindTrait')}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

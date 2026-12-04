'use client';
import { useMemo, useRef, useState } from 'react';
import { useI18n, type TranslationKey } from '../../../lib/i18n';
import { costColor } from '../../../lib/tft-ui';
import type { TftAssetsBundle } from '../../../lib/tft-cdragon';
import { regionShortLabel } from '../StatsFilterBar';
import {
  EXPLORER_LIMITS, EXPLORER_OVERCAP_TOP, EXPLORER_RANKS, EXPLORER_TABS, filterCount, focusApplies, isWeakRow, roundLabel, showTop1, showTop4,
  type ExplorerQuery, type ExplorerRank, type ExplorerResponse, type ExplorerRow, type ExplorerTab,
} from '../../../lib/tft-explorer-query';
import {
  fmtAvg, fmtDelta, fmtPct, itemImg, itemName, traitImg, traitMin, traitName, unitImg, unitName,
  type ExplorerOptions,
} from './explorer-options';
import { deltaClass } from './ExplorerSummary';
import { RANK_LABEL } from './ExplorerScope';
import { tipAttrs } from '../../../lib/tft-tip';
import { UnitLockFrame } from '../UnitUnlockLock';
import ExplorerGames from './ExplorerGames';

const TAB_LABEL: Record<ExplorerTab, TranslationKey> = {
  units: 'tft.explorer.x.tab.units', items: 'tft.explorer.x.tab.items', builds: 'tft.explorer.x.tab.builds',
  traits: 'tft.explorer.x.tab.traits', comps: 'tft.explorer.x.tab.comps', level: 'tft.explorer.x.tab.level',
  round: 'tft.explorer.x.tab.round', gold: 'tft.explorer.x.tab.gold', region: 'tft.explorer.x.tab.region',
  rank: 'tft.explorer.x.tab.rank', games: 'tft.explorer.x.tab.games',
};

type SortKey = 'games' | 'avg' | 'top4' | 'top1' | 'delta' | 'star3' | 'key';
const MIN_GAMES = [5, 30, 100, 500, 2000];
const GOLD_ORDER = ['0', '1-9', '10-19', '20-29', '30-49', '50+'];

const STARS = [1, 2, 3, 4];

const seg = (on: boolean) =>
  `px-2 py-0.5 rounded text-sm border ${on ? 'bg-accent-a20 border-accent-a50 text-fg-bright' : 'border-border-subtle text-fg-secondary hover:text-fg-primary'}`;

// Natuerliche Reihenfolge der Zahlen-Reiter (Level, Runde, Gold).
function orderKey(tab: ExplorerTab, r: ExplorerRow): number {
  if (tab === 'gold') return GOLD_ORDER.indexOf(r.key);
  if (tab === 'level' || tab === 'round') return Number(r.key);
  if (tab === 'rank') { const i = EXPLORER_RANKS.indexOf(r.key as ExplorerRank); return i < 0 ? 99 : i; }
  return 0;
}
const NUMERIC_TABS: ExplorerTab[] = ['level', 'round', 'gold', 'rank'];
// Runde: wann man ausscheidet, bestimmt den Platz — ein Delta sagt nichts.
// Region: die Abweichung misst, wie viele Spieler je Lobby wir erfassen.
// Level: Ergebnis-Groesse wie die Runde (hoeheres Level = laenger ueberlebt).
const NO_DELTA_TABS: ExplorerTab[] = ['round', 'region', 'level', 'games'];

export default function ExplorerResults({
  query, setQuery, backToUnits, data, dataQuery, options, assets,
}: {
  query: ExplorerQuery;
  /** Auswahl, zu der data gehoert (null = noch nichts geladen). */
  dataQuery: ExplorerQuery | null;
  setQuery: (q: ExplorerQuery, opts?: { push?: boolean }) => void;
  backToUnits: () => void;
  data: ExplorerResponse | null;
  options: ExplorerOptions;
  assets: TftAssetsBundle | null;
}) {
  const { t, lang } = useI18n();
  const tab = query.tab;
  // Sortierung je Reiter merken, damit sie nach dem Zurueckspringen noch stimmt.
  const [sorts, setSorts] = useState<Partial<Record<ExplorerTab, { key: SortKey; dir: 1 | -1 }>>>({});
  const sort = sorts[tab] ?? null;
  const setSort = (s: { key: SortKey; dir: 1 | -1 }) => setSorts(p => ({ ...p, [tab]: s }));
  const boxRef = useRef<HTMLDivElement>(null);
  const [minGames, setMinGames] = useState(30);
  const refGames = data?.refGames ?? 0;
  const num = (v: number) => v.toLocaleString(lang === 'de' ? 'de-DE' : lang);

  // Passen die geladenen Zeilen zum gezeigten Reiter? Beim Umschalten liegen
  // sonst kurz Unit-Zeilen unter dem Items-Kopf — dann Platzhalter-Zeilen.
  const starData = !!dataQuery && dataQuery.tab === 'units' && dataQuery.stars.length > 0;
  const rowsFit = !!dataQuery && dataQuery.tab === tab && (
    tab === 'units' ? starData === query.stars.length > 0
    : tab === 'items' ? dataQuery.focus === query.focus && dataQuery.combo === query.combo
    : tab === 'builds' ? dataQuery.focus === query.focus
    : tab === 'traits' ? (dataQuery.split === 'over') === (query.split === 'over')
    : true);
  const stars = rowsFit && starData ? query.stars : [];
  // Ab zwei Sternstufen: je Unit eine Gesamt-Zeile, darunter die Stufen.
  const grouped = stars.length > 1;

  // Δ = Boards mit der Zeile gegen die Boards der Auswahl ohne sie (Plan 19.10.2026, C3).
  const dOf = (r: ExplorerRow) => r.dOut;
  const dhOf = (r: ExplorerRow) => r.dOutHalf;

  // Anzeigename je Zeile.
  const labelOf = (r: ExplorerRow): string => {
    switch (tab) {
      case 'units': return unitName(options, assets, r.key) + (r.sub && !grouped ? ` ${r.sub}★` : '');
      case 'items': case 'builds': return r.key.split('|').map(i => itemName(options, assets, i)).join(' + ');
      case 'traits': {
        const m = r.sub ? traitMin(options, assets, r.key, r.sub) : null;
        // Oberste Uebercap-Gruppe fasst alles ab EXPLORER_OVERCAP_TOP zusammen (Bau deckelt).
        const over = !r.sub2 ? '' : r.sub2 >= EXPLORER_OVERCAP_TOP
          ? ` ${t('tft.explorer.x.overTop').replace('{n}', String(EXPLORER_OVERCAP_TOP))}` : ` +${r.sub2}`;
        const tag = r.sub ? options.traitById.get(r.key)?.tags[r.sub - 1] ?? '' : '';
        return `${traitName(options, assets, r.key)}${m != null ? ` ${m}` : ''}${tag}${over}`;
      }
      case 'comps': {
        const [trait, carry] = r.key.split('__');
        return [trait ? traitName(options, assets, trait) : '', carry ? unitName(options, assets, carry) : ''].filter(Boolean).join(' · ');
      }
      case 'round': return roundLabel(Number(r.key));
      case 'gold': return r.key;
      case 'region': return regionShortLabel(r.key);
      case 'rank': return (EXPLORER_RANKS as readonly string[]).includes(r.key) ? t(RANK_LABEL[r.key as ExplorerRank]) : r.key;
      default: return r.key;
    }
  };

  const showDelta = !NO_DELTA_TABS.includes(tab);
  const showStar3 = tab === 'units' && query.stars.length === 0;
  // Platzspanne 1-4 o. ae.: Top 4 / Sieg sind dann fest und sagen nichts.
  const place = (dataQuery ?? query).place;
  const t4 = showTop4(place);
  const t1 = showTop1(place);

  const rows = useMemo(() => {
    if (!rowsFit) return [];
    const all = data?.rows ?? [];
    // Stern-Daten: sub = Stufe, sub=null = Unit gesamt.
    const list = (stars.length ? all.filter(r => r.sub != null && stars.includes(r.sub)) : all)
      .filter(r => r.games >= minGames);
    const shown = sort && !((sort.key === 'top4' && !t4) || (sort.key === 'top1' && !t1)) ? sort : null;
    const s = shown ?? (NUMERIC_TABS.includes(tab) ? { key: 'key' as SortKey, dir: 1 as const } : { key: 'games' as SortKey, dir: -1 as const });
    // Namens-Reiter alphabetisch nach Anzeigename, bei gleichem Namen nach Stufe.
    if (s.key === 'key' && !NUMERIC_TABS.includes(tab)) {
      const coll = new Intl.Collator(lang);
      return [...list].sort((a, b) =>
        (coll.compare(labelOf(a), labelOf(b)) || (a.sub ?? 0) - (b.sub ?? 0) || (a.sub2 ?? 0) - (b.sub2 ?? 0)) * s.dir);
    }
    const val = (r: ExplorerRow): number => {
      switch (s.key) {
        case 'games': return r.games;
        case 'avg': return r.avg;
        case 'top4': return r.top4;
        case 'top1': return r.top1;
        case 'delta': return dOf(r) ?? 0;
        case 'star3': return r.star3 ?? -1;
        case 'key': return orderKey(tab, r) * 100 + (r.sub ?? 0) * 10 + (r.sub2 ?? 0);
      }
    };
    const cmp = (a: ExplorerRow, b: ExplorerRow) => (val(a) - val(b)) * s.dir || b.games - a.games;
    if (!grouped) return [...list].sort(cmp);
    // Gruppen als Ganzes nach der Gesamt-Zeile sortieren, Stufen darin aufsteigend.
    const members = new Map<string, ExplorerRow[]>();
    for (const r of list) members.set(r.key, [...(members.get(r.key) ?? []), r]);
    const heads = all.filter(r => r.sub == null && members.has(r.key));
    const coll = new Intl.Collator(lang);
    heads.sort(s.key === 'key' ? (a, b) => coll.compare(labelOf(a), labelOf(b)) * s.dir : cmp);
    return heads.flatMap(h => [h, ...members.get(h.key)!.sort((a, b) => a.sub! - b.sub!)]);
    // labelOf haengt an options/assets/lang
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, rowsFit, stars.join(), minGames, sort, tab, options, assets, lang, t4, t1]);

  // Ohne Traeger nimmt der Wechsel auf Items/Builds die erste Unit der
  // Hauptliste (followFocus in setQuery).
  const setTab = (next: ExplorerTab) => setQuery({ ...query, tab: next });

  // Kopf der ersten Spalte = worum es im Reiter geht (Item-Paare/-Trios mit Traeger).
  const keyHeader: TranslationKey = tab === 'items' && query.focus && query.combo > 1
    ? (query.combo === 2 ? 'tft.explorer.x.combo.2' : 'tft.explorer.x.combo.3')
    : TAB_LABEL[tab];

  // Klick auf eine Zeile nimmt sie als Filter auf (Gesamtgrenze beachten).
  const left = EXPLORER_LIMITS.total - filterCount(query);
  const rowAction = (r: ExplorerRow): (() => void) | null => {
    switch (tab) {
      case 'units':
        if (query.units.some(u => u.id === r.key) || query.units.length >= 9 || left < 1) return null;
        return () => setQuery({ ...query, units: [...query.units, r.sub ? { id: r.key, s: r.sub, sx: r.sub } : { id: r.key }] });
      case 'items': case 'builds': {
        const ids = r.key.split('|');
        if (query.focus) {
          const f = query.focus;
          const cur = query.units.find(u => u.id === f);
          const it = [...new Set([...(cur?.it ?? []), ...ids])].slice(0, 3);
          const units = cur ? query.units.map(u => (u.id === f ? { ...u, it } : u)) : [...query.units, { id: f, it }];
          // Im Items-Reiter bleiben: die Liste zeigt dann, was zu diesem Item passt.
          if (units.length > 9 || (!cur && left < 1) || it.length === (cur?.it ?? []).length) return null;
          return () => setQuery({ ...query, units, combo: 1 });
        }
        if (query.items.some(i => i.id === r.key) || query.items.length >= 6 || left < 1) return null;
        return () => setQuery({ ...query, items: [...query.items, { id: r.key }] });
      }
      case 'traits':
        if (query.traits.some(x => x.id === r.key) || query.traits.length >= 6 || left < 1) return null;
        return () => setQuery({ ...query, traits: [...query.traits, r.sub ? { id: r.key, l: r.sub, le: true } : { id: r.key }] });
      case 'comps': {
        // Comp = Trait + Carry → beides als Filter.
        const [trait, carry] = r.key.split('__');
        const addT = !!trait && !query.traits.some(x => x.id === trait);
        const addU = !!carry && !query.units.some(u => u.id === carry);
        if ((!addT && !addU) || query.traits.length + (addT ? 1 : 0) > 6 || query.units.length + (addU ? 1 : 0) > 9
          || (addT ? 1 : 0) + (addU ? 1 : 0) > left) return null;
        return () => setQuery({
          ...query,
          traits: addT ? [...query.traits, { id: trait }] : query.traits,
          units: addU ? [...query.units, { id: carry }] : query.units,
        });
      }
      case 'region':
        return query.region === r.key ? null : () => setQuery({ ...query, region: r.key });
      case 'rank':
        return (EXPLORER_RANKS as readonly string[]).includes(r.key) ? () => setQuery({ ...query, ranks: [r.key as ExplorerRank] }) : null;
      default:
        return null;
    }
  };

  // sub = zweite, kleinere Kopfzeile; der Pfeil steht dann dort.
  const th = (key: SortKey, label: string, cls = '', sub?: string) => {
    const active = sort?.key === key;
    const arrow = active ? (sort!.dir === 1 ? ' ▲' : ' ▼') : '';
    return (
      <th className={`px-2 py-2 font-medium text-center whitespace-nowrap ${cls}`}>
        <button type="button" onClick={() => setSort({ key, dir: active && sort!.dir === -1 ? 1 : active ? -1 : key === 'avg' || key === 'delta' ? 1 : -1 })}
          className={`hover:text-fg-primary ${active ? 'text-fg-primary' : ''} ${sub ? 'inline-flex flex-col items-center leading-tight' : ''}`}>
          {sub ? <><span>{label}</span><span className="text-[11px]">{sub}{arrow}</span></> : `${label}${arrow}`}
        </button>
      </th>
    );
  };

  // Wert genau auf der Spaltenmitte, ± rechts daneben: die leere linke Spalte ist so breit wie das ±.
  const withHalf = (value: string, half: number | null) => (
    <span className="inline-grid grid-cols-[1fr_auto_1fr] items-baseline">
      <span />
      <span>{value}</span>
      {half != null ? <span className="justify-self-start text-fg-muted text-xs ml-1 hidden lg:inline">{'±'}{half.toFixed(2)}</span> : <span />}
    </span>
  );

  const nameCell = (r: ExplorerRow) => {
    const label = labelOf(r);
    // Stufen-Zeile unter der Gesamt-Zeile: nur die Sterne, eingerueckt.
    if (grouped && r.sub != null) {
      return <span className="pl-10 text-fg-primary">{`${r.sub}★`}</span>;
    }
    let icons: React.ReactNode = null;
    if (tab === 'units') {
      const cost = options.unitById.get(r.key)?.cost ?? 1;
      const src = unitImg(options, assets, r.key);
      icons = src ? <UnitLockFrame assets={assets} id={r.key}><img src={src} alt="" loading="lazy" className="w-8 h-8 shrink-0 rounded object-cover" style={{ boxShadow: `inset 0 0 0 1.5px ${costColor(cost)}` }} {...tipAttrs('unit', r.key)} /></UnitLockFrame> : null;
    } else if (tab === 'items' || tab === 'builds') {
      icons = <span className="flex gap-0.5 shrink-0">{r.key.split('|').map((i, n) => { const s = itemImg(options, assets, i); return s ? <img key={`${i}${n}`} src={s} alt="" loading="lazy" className="w-7 h-7 rounded" {...tipAttrs('item', i)} /> : null; })}</span>;
    } else if (tab === 'traits' || tab === 'comps') {
      const id = tab === 'traits' ? r.key : r.key.split('__')[0];
      const s = traitImg(options, assets, id);
      icons = s ? <img src={s} alt="" loading="lazy" className="w-6 h-6 shrink-0" {...tipAttrs('trait', id)} /> : null;
      if (tab === 'comps') {
        const carry = r.key.split('__')[1];
        const cs = carry ? unitImg(options, assets, carry) : null;
        icons = <span className="flex items-center gap-1 shrink-0">{icons}{cs && <UnitLockFrame assets={assets} id={carry}><img src={cs} alt="" loading="lazy" className="w-7 h-7 rounded object-cover" {...tipAttrs('unit', carry)} /></UnitLockFrame>}</span>;
      }
    }
    return (
      <span className="flex items-center gap-2 min-w-0">
        {icons}
        <span className="truncate text-fg-primary">{label}</span>
      </span>
    );
  };

  return (
    <div ref={boxRef} className="rounded-xl border border-border-subtle bg-surface-base scroll-mt-4">
      <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-border-subtle p-2">
        {/* Gleiche Box wie die Reiter der Comps-Seite (CompsTabs). */}
        <div className="inline-flex items-center gap-1 p-1 rounded-lg border border-accent-a40 bg-surface-raised">
          {EXPLORER_TABS.map(k => {
            const on = tab === k;
            return (
              <button key={k} type="button" onClick={() => setTab(k)} aria-pressed={on}
                className={`px-3 sm:px-4 py-2 rounded-md text-base font-semibold whitespace-nowrap transition-colors ${
                  on ? 'bg-accent-fill text-white' : 'text-fg-secondary hover:text-white hover:bg-accent-a20'
                }`}
                style={on ? { boxShadow: '0 0 12px rgb(var(--accent-rgb) / 35%)' } : undefined}>
                {t(TAB_LABEL[k])}
              </button>
            );
          })}
        </div>
      </div>

      {tab !== 'games' && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 border-b border-border-subtle">
        {tab === 'units' && (
          <div className="flex items-center gap-1">
            <span className="text-sm text-fg-muted mr-1">{t('tft.explorer.x.split.star')}</span>
            {STARS.map(n => {
              const on = query.stars.includes(n);
              return (
                <button key={n} type="button" className={seg(on)} aria-pressed={on}
                  onClick={() => {
                    const next = on ? query.stars.filter(x => x !== n) : [...query.stars, n].sort();
                    setQuery({ ...query, stars: next, split: next.length ? 'star' : null });
                  }}>
                  {`${n}★`}
                </button>
              );
            })}
          </div>
        )}
        {tab === 'traits' && (
          <button type="button" className={seg(query.split === 'over')} onClick={() => setQuery({ ...query, split: query.split === 'over' ? null : 'over' })}>
            {t('tft.explorer.x.split.over')}
          </button>
        )}
        {tab === 'items' && query.focus && (
          <button type="button" onClick={backToUnits}
            className="px-2.5 py-1 rounded-md border border-border-subtle text-sm text-fg-secondary hover:text-fg-primary hover:border-accent-a40">
            {'←'} {t('tft.explorer.x.tab.units')}
          </button>
        )}
        {focusApplies(tab) && (
          <label className="flex items-center gap-2">
            <span className="text-sm text-fg-muted">{t('tft.explorer.x.focus')}</span>
            <select value={query.focus ?? ''} onChange={e => setQuery({ ...query, focus: e.target.value || null, combo: 1 })}
              className="bg-surface-page border border-border-subtle rounded text-sm text-fg-primary px-2 py-1 max-w-[12rem]">
              <option value="">{'—'}</option>
              {options.units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </label>
        )}
        {tab === 'items' && query.focus && (
          <div className="flex gap-1">
            {([1, 2, 3] as const).map(c => (
              <button key={c} type="button" className={seg(query.combo === c)} onClick={() => setQuery({ ...query, combo: c })}>
                {t(c === 1 ? 'tft.explorer.x.combo.1' : c === 2 ? 'tft.explorer.x.combo.2' : 'tft.explorer.x.combo.3')}
              </button>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2">
          <span className="text-sm text-fg-muted">{t('tft.explorer.minGames')}</span>
          <select value={minGames} onChange={e => setMinGames(Number(e.target.value))}
            className="bg-surface-page border border-border-subtle rounded text-sm text-fg-primary px-2 py-1">
            {MIN_GAMES.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      </div>}

      {tab === 'games' ? (
        <ExplorerGames games={rowsFit ? (data?.games ?? []) : null} options={options} assets={assets} />
      ) : <div className="overflow-x-auto">
        <table className="w-full text-xs sm:text-sm tabular-nums">
          <thead className="text-fg-secondary">
            <tr className="border-b border-border-subtle">
              <th className="px-3 py-2 font-medium text-left">
                <button type="button" onClick={() => setSort({ key: 'key', dir: sort?.key === 'key' && sort.dir === 1 ? -1 : 1 })}
                  className={`hover:text-fg-primary ${sort?.key === 'key' ? 'text-fg-primary' : ''}`}>
                  {t(keyHeader)}{sort?.key === 'key' ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </button>
              </th>
              {showDelta && th('delta', t('tft.explorer.x.delta'))}
              {th('avg', t('tft.explorer.sort.avg'))}
              {t1 && th('top1', t('tft.explorer.sort.top1'), 'hidden md:table-cell')}
              {t4 && th('top4', t('tft.explorer.sort.top4'), 'hidden sm:table-cell')}
              {/* Anteil und Spiele sortieren gleich: eine Spalte, Anteil oben, Zahl darunter. */}
              {th('games', t('tft.explorer.x.share'), '', t('tft.explorer.sort.games'))}
              {showStar3 && th('star3', '3★', 'hidden md:table-cell')}
              {tab === 'units' && <th className="px-2 py-2 w-8" />}
            </tr>
          </thead>
          <tbody>
            {!rowsFit && Array.from({ length: 8 }, (_, i) => (
              <tr key={`sk${i}`} className="border-b border-border-subtle last:border-0">
                <td colSpan={8} className="px-3 py-1.5"><div className="h-8 rounded bg-surface-raised animate-pulse" /></td>
              </tr>
            ))}
            {rows.map(r => {
              const head = grouped && r.sub == null;
              const act = rowAction(r);
              const d = dOf(r);
              const dh = dhOf(r);
              const weak = isWeakRow(r, showDelta ? dh : null);
              return (
                <tr key={`${r.key}|${r.sub ?? ''}|${r.sub2 ?? ''}`}
                  onClick={act ?? undefined}
                  className={`border-b border-border-subtle last:border-0 ${act ? 'cursor-pointer hover:bg-surface-raised' : ''} ${weak ? 'opacity-50' : ''} ${head ? 'bg-surface-raised' : ''}`}>
                  <td className="px-3 py-1.5 max-w-[14rem] sm:max-w-none">{nameCell(r)}</td>
                  {showDelta && (
                    <td className={`px-2 py-1.5 text-center ${deltaClass(d, dh, 'text-fg-secondary')}`}>
                      {withHalf(fmtDelta(d), dh)}
                    </td>
                  )}
                  <td className="px-2 py-1.5 text-center text-fg-primary">
                    {withHalf(fmtAvg(r.avg), r.half)}
                  </td>
                  {t1 && <td className="px-2 py-1.5 text-center text-fg-primary hidden md:table-cell">{fmtPct(r.top1)}</td>}
                  {t4 && <td className="px-2 py-1.5 text-center text-fg-primary hidden sm:table-cell">{fmtPct(r.top4)}</td>}
                  <td className="px-2 py-1.5 text-center whitespace-nowrap">
                    {/* Anteil mittig ueber der Leiste, beides auf der Spaltenmitte, Querstrich dazwischen. */}
                    <div className="mx-auto flex w-fit flex-col items-center">
                      <span className="text-fg-primary leading-tight">{refGames ? fmtPct(r.games / refGames) : '—'}</span>
                      <span aria-hidden className="my-0.5 h-px w-full bg-border-default" />
                      {/* Gleich breite Leiste je Zeile, auch wenn die Spalte in Reitern mit wenigen Spalten breit wird; Schrift wie der Anteil. */}
                      <span className="min-w-[3.75rem] sm:min-w-[4.5rem] rounded-full bg-pos-win-a40 px-1.5 py-0.5 text-center text-fg-primary text-xs sm:text-sm leading-none">{num(r.games)}</span>
                    </div>
                  </td>
                  {showStar3 && (
                    <td className="px-2 py-1.5 text-center text-fg-primary hidden md:table-cell">{r.star3 != null ? fmtPct(r.star3) : '—'}</td>
                  )}
                  {tab === 'units' && (grouped && !head ? <td /> :
                    <td className="px-2 py-1.5 text-right">
                      <button type="button" title={t('tft.explorer.items')}
                        onClick={e => {
                          e.stopPropagation();
                          setQuery({ ...query, tab: 'items', focus: r.key, combo: 1 }, { push: true });
                          // Knopf sitzt oft weit unten: Ergebnis-Kopf wieder ins Bild holen.
                          if ((boxRef.current?.getBoundingClientRect().top ?? 0) < 0) boxRef.current?.scrollIntoView({ block: 'start' });
                        }}
                        className="px-1.5 py-0.5 rounded border border-border-subtle text-fg-muted hover:text-fg-primary hover:border-accent-a40 whitespace-nowrap">
                        {t('tft.explorer.items')} {'→'}
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {data && rowsFit && rows.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-fg-muted">{t('tft.explorer.noResults')}</td></tr>
            )}
          </tbody>
        </table>
      </div>}
    </div>
  );
}

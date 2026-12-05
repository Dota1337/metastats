'use client';
import { createContext, useCallback, useContext, useState } from 'react';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import { useI18n } from '../../../lib/i18n';
import { withAlpha } from '../../../lib/color';
import { tftGameAssetUrl, tftLabel } from '../../../lib/tft-cdragon';
import type { LootTableNames } from '../../../lib/tft-loot-names';
import {
  lootCondText as condText, lootHasTile as hasTile, lootRewardText as rewardText, lootRowLabel as rowLabel,
  lootSubLabel as subLabel, lootTileBorder, lootTileCount, type LootNamer as Namer,
} from '../../../lib/tft-loot-text';
import type {
  LootTablesData, LootTable, LootSectionKey, LootSub, LootRow, LootReward, LootCond,
} from '../../../lib/tft-loot-tables';

// Loot-Tabellen, je Abschnitt ein Reiter (Augments, Synergie-Belohnungen, Beutekugeln).
// Daten und Herkunft: app/lib/tft-loot-tables.ts und scripts/import-tft-tables.mjs.

const COST_COLORS: Record<number, string> = {
  1: 'var(--fg-secondary)', 2: '#3ecf8e', 3: '#3a8ddc', 4: '#c39bff', 5: '#e0c75a',
};
const GOLD = '#e0c75a';

type T = ReturnType<typeof useI18n>['t'];
type Key = Parameters<T>[0];

// Item- und Unit-Namen in den Tabellendateien sind Englisch (Import). Uebersetzt
// wird ueber die Kennung (page.tsx liefert die Namen); ohne Uebersetzung bleibt
// der Name der Datei.
const NamerContext = createContext<Namer>((_, fallback) => fallback);

export default function TablesView({ loot, names }: { loot: LootTablesData | null; names: LootTableNames }) {
  const { t, lang } = useI18n();
  const sections = loot?.sections ?? [];
  const [view, setView] = useState<LootSectionKey | undefined>(sections[0]?.key);
  const current = sections.find(s => s.key === view) ?? sections[0];
  const nameOf = useCallback<Namer>((api, fallback) => (
    tftLabel({ name: fallback, names: api ? names.byApi[api] : undefined }, lang)
  ), [names, lang]);

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="tools" />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        {/* Umschalter mittig in der Leiste: ab lg drei Spalten (Titel | Umschalter | leer), darunter mittig unter dem Titel. */}
        <div className="bg-surface-base border border-border-subtle rounded-lg p-5 mb-5 flex flex-col gap-3 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-center">
          <h1 className="text-white text-xl font-medium">{t('tft.tables.title')}</h1>
          {current && sections.length > 1 && (
            <ViewTabs
              value={current.key}
              onChange={setView}
              options={sections.map(s => [s.key, t(`tft.tables.section.${s.key}` as Key)] as [LootSectionKey, string])}
            />
          )}
        </div>

        <NamerContext.Provider value={nameOf}>
          {current && (
            <div className="space-y-2">
              {current.tables.map(tb => <LootCard key={tb.key} table={tb} t={t} />)}
            </div>
          )}
        </NamerContext.Provider>

        {loot && loot.sources.length > 0 && (
          <div className="mt-5 text-fg-faint text-[11px]">
            {t('tft.tables.source')}{' '}
            {loot.sources.map((s, i) => (
              <span key={s.url}>
                {i > 0 && ' · '}
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:text-fg-secondary underline-offset-2 hover:underline">
                  {s.name}
                </a>
              </span>
            ))}
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

// Haupt-Umschalter der Seite, gleicher Stil wie Liste/Uebersicht bei den Comps
// (app/components/tft/CompsTabs.tsx).
function ViewTabs<V extends string>({ value, onChange, options }: { value: V; onChange: (v: V) => void; options: [V, string][] }) {
  return (
    // Handy: 2×2, sonst ragen vier Reiter aus der Seite (de 430 von 375 px). Ab sm eine Reihe, Umbruch bei langen Sprachen.
    <div className="grid grid-cols-2 self-stretch sm:inline-flex sm:flex-wrap sm:justify-center sm:self-center items-stretch sm:items-center gap-1 p-1 rounded-lg border border-accent-a40 bg-surface-raised">
      {options.map(([v, label]) => {
        const on = value === v;
        return (
          <button
            key={v}
            type="button"
            onClick={() => onChange(v)}
            aria-pressed={on}
            className={`px-3 sm:px-5 py-2 rounded-md text-sm font-semibold transition-colors ${
              on ? 'bg-accent-fill text-white' : 'text-fg-secondary hover:text-white hover:bg-accent-a20'
            }`}
            style={on ? { boxShadow: '0 0 12px rgb(var(--accent-rgb) / 35%)' } : undefined}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function Icon({ path, size = 20, className = '' }: { path?: string | null; size?: number; className?: string }) {
  if (!path) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={tftGameAssetUrl(path)} alt="" width={size} height={size} loading="lazy" className={`shrink-0 rounded-sm ${className}`} style={{ width: size, height: size }} />
  );
}

function Badge({ children }: { children: React.ReactNode }) {
  return <span className="text-[10px] px-1.5 py-0.5 rounded border border-border-subtle text-fg-muted tabular-nums whitespace-nowrap">{children}</span>;
}

function CardHead({ name, icon, patch, stage, t }: { name: string; icon?: string | null; patch: string; stage?: string; t: T }) {
  return (
    <div className="flex items-center gap-2.5 mb-3">
      <Icon path={icon} size={32} />
      <h2 className="text-white text-base font-medium flex-1 min-w-0">{name}</h2>
      {stage && <Badge>{t('tft.tables.stage')} {stage}</Badge>}
      <Badge>{t('tft.tables.patch')} {patch}</Badge>
    </div>
  );
}

// Jede Loot-Tabelle klappt einzeln auf; anfangs sind alle zu.
function LootCard({ table, t }: { table: LootTable; t: T }) {
  const nameOf = useContext(NamerContext);
  const [open, setOpen] = useState(false);
  return (
    <section className="bg-surface-base border border-border-subtle rounded-lg">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-2.5 p-4 text-left hover:bg-surface-raised/40 rounded-lg transition-colors"
      >
        {table.icon ? <Icon path={table.icon} size={32} /> : <span className="w-8 h-8 shrink-0" />}
        <h2 className="text-white text-base font-medium flex-1 min-w-0">{table.nameKey ? t(`tft.tables.${table.nameKey}` as Key) : nameOf(table.api, table.name)}</h2>
        {table.stage && <Badge>{t('tft.tables.stage')} {table.stage}</Badge>}
        <Badge>{t('tft.tables.patch')} {table.patch}</Badge>
        <svg
          viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"
          className={`shrink-0 text-fg-muted transition-transform ${open ? 'rotate-180' : ''}`}
        >
          <path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <LootBody table={table} t={t} />}
    </section>
  );
}

// Ein einzelner Block mit mehr Zeilen als das wird ab lg in zwei Spalten geteilt;
// bis drei Bloecke stehen ab lg nebeneinander. Nur bei drei Spalten ist es zu eng fuer
// die Beschriftung neben den Symbolen. Ab vier Bloecken (Set 19: eine Box je Bling-Stufe)
// zwei Spalten, von oben nach unten gefuellt — links die ersten, rechts die restlichen
// Boxen, geteilt dort, wo beide Spalten etwa gleich hoch sind (columnCut).
const SPLIT_AT = 10;
const COL_CLASS: Record<number, string> = { 1: '', 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3' };

// Teilt nur zwischen zwei verschiedenen Bedingungen, nie mitten in einer Gruppe
// (z. B. „8 Traits" mit 57 % und 43 % bleibt zusammen).
function splitAtGroup(sub: LootSub): LootSub[] {
  const rows = sub.rows;
  const key = (r: LootRow) => JSON.stringify(r.cond ?? null);
  let cut = -1;
  for (let i = 1; i < rows.length; i++) {
    if (key(rows[i]) === key(rows[i - 1])) continue;
    if (cut < 0 || Math.abs(i - rows.length / 2) < Math.abs(cut - rows.length / 2)) cut = i;
  }
  if (cut < 0) return [sub];
  return [{ ...sub, rows: rows.slice(0, cut) }, { ...sub, label: undefined, rows: rows.slice(cut) }];
}

function leftWidth(rows: LootRow[]): string | null {
  return rows.some(r => r.cond) ? 'w-24' : rows.some(r => r.chance != null) ? 'w-11' : null;
}

// Teilstelle fuer zwei Spalten: Zeilen + Ueberschrift je Box links und rechts
// moeglichst gleich, bei Gleichstand die laengere linke Spalte.
function columnCut(blocks: LootSub[]): number {
  const size = blocks.map(b => b.rows.length + (b.label ? 1 : 0));
  const total = size.reduce((a, b) => a + b, 0);
  let best = 1;
  let bestDiff = Infinity;
  let left = 0;
  for (let k = 1; k < blocks.length; k++) {
    left += size[k - 1];
    const diff = Math.abs(total - 2 * left);
    if (diff <= bestDiff) { best = k; bestDiff = diff; }
  }
  return best;
}

function LootBody({ table, t }: { table: LootTable; t: T }) {
  const whole = table.subs.length === 1 ? table.subs[0] : null;
  const blocks = whole && whole.rows.length > SPLIT_AT ? splitAtGroup(whole) : table.subs;
  if (blocks.length === 1) {
    return <div className="px-4 pb-4"><SubTable sub={blocks[0]} t={t} /></div>;
  }
  if (blocks.length > 3) {
    const cut = columnCut(blocks);
    const left = leftWidth(blocks.flatMap(b => b.rows));
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-4 items-start px-4 pb-4">
        {[blocks.slice(0, cut), blocks.slice(cut)].map((col, c) => (
          <div key={c} className="flex flex-col gap-4">
            {col.map((s, i) => <SubTable key={i} sub={s} t={t} left={left} />)}
          </div>
        ))}
      </div>
    );
  }
  const cols = blocks.length;
  // Gleiche Zeilenzahl in allen Bloecken (Expected Unexpectedness: gleiche Chancen je Zeile)
  // → Zeilen ueber die Spalten auf gleicher Hoehe.
  const aligned = cols === blocks.length && blocks.every(b => b.rows.length === blocks[0].rows.length);
  const left = leftWidth(blocks.flatMap(b => b.rows));
  return (
    <div className={`grid grid-cols-1 ${COL_CLASS[cols]} gap-x-4 ${aligned ? 'gap-y-0' : 'gap-y-4 items-start'} px-4 pb-4`}>
      {blocks.map((s, i) => <SubTable key={i} sub={s} t={t} left={left} compact={cols === 3} aligned={aligned} />)}
    </div>
  );
}

function SubTable({ sub, t, extra, labels = true, left: leftOverride, compact = false, aligned = false }: {
  sub: LootSub; t: T; extra?: React.ReactNode; labels?: boolean; left?: string | null; compact?: boolean; aligned?: boolean;
}) {
  const nameOf = useContext(NamerContext);
  const label = subLabel(sub, t, nameOf);
  const left = leftOverride !== undefined ? leftOverride : leftWidth(sub.rows);
  const n = sub.rows.length;
  // aligned: Zeilen haengen per Subgrid am Raster der Karte, damit sie spaltenuebergreifend gleich hoch sind.
  return (
    <div
      className={aligned ? 'grid grid-rows-subgrid mb-4 last:mb-0 lg:mb-0' : ''}
      style={aligned ? { gridRow: `span ${n + (label ? 1 : 0)}` } : undefined}
    >
      {label && (
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-white text-sm font-semibold">{label}</span>
          {extra}
        </div>
      )}
      <div
        className={`divide-y divide-border-subtle/50 border border-border-subtle rounded ${aligned ? 'grid grid-rows-subgrid' : ''}`}
        style={aligned ? { gridRow: `span ${n}` } : undefined}
      >
        {sub.rows.map((r, i) => <Row key={i} row={r} left={left} labels={labels} compact={compact} t={t} />)}
      </div>
    </div>
  );
}

// Wie bei Little Buddy Bot: links Bedingung/Chance, dann die Belohnungen als
// Symbole, bei Loot-Tabellen rechts daneben eine kurze Beschriftung.
// compact (drei schmale Spalten ab lg): Beschriftung klein unter den Symbolen statt daneben.
function Row({ row, left, labels, compact, t }: { row: LootRow; left: string | null; labels: boolean; compact: boolean; t: T }) {
  const nameOf = useContext(NamerContext);
  return (
    <div className="flex items-center gap-3 px-2.5 py-2">
      {left && (
        <div className={`${left} shrink-0 text-[11px] leading-5 tabular-nums`}>
          {/* Umbruch auch ohne Leerzeichen („111/222/333/444/555/666“ lief sonst in die Symbole). */}
          {row.cond && <div className="text-fg-secondary [overflow-wrap:anywhere]">{condText(row.cond, t)}</div>}
          {row.chance != null && <div className="text-white font-medium">{row.chance}%</div>}
        </div>
      )}
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 flex-1 min-w-0 ${compact ? 'lg:flex-col lg:flex-nowrap lg:items-start lg:gap-1' : ''}`}>
        {row.rewards.some(hasTile) && (
          <div className="flex flex-wrap items-center gap-1 pt-1.5">
            {row.rewards.map((r, i) => <RewardTile key={i} r={r} t={t} />)}
          </div>
        )}
        {labels && (
          <div className={`text-fg-secondary leading-snug min-w-0 text-[12px] ${compact ? 'lg:text-[11px]' : ''}`}>{rowLabel(row.rewards, t, nameOf)}</div>
        )}
      </div>
    </div>
  );
}

// Fertiges Item und Emblem haben auf CDragon kein eigenes „?"-Symbol; der blaue
// Komponenten-„?" wird wie bei LBB gruen bzw. grau eingefaerbt.
const TINT: Partial<Record<LootReward['k'], string>> = {
  fullItem: 'hue-rotate(-95deg) saturate(1.3)',
  emblem: 'grayscale(1) brightness(1.35)',
};
const OVERLAY_SHADOW = '0 0 3px rgb(0 0 0), 0 0 2px rgb(0 0 0)';

function RewardTile({ r, t }: { r: LootReward; t: T }) {
  const nameOf = useContext(NamerContext);
  if (r.k === 'specialEgg') {
    return (
      <span className="inline-flex flex-wrap items-center gap-1 p-0.5 rounded border" style={{ borderColor: withAlpha(GOLD, 0x99) }} title={rewardText(r, t, nameOf)}>
        {(r.contents ?? []).map((x, i) => <RewardTile key={i} r={x} t={t} />)}
      </span>
    );
  }
  if (r.k === 'choice') {
    const opts = (r.options ?? []).filter(hasTile);
    return (
      <span className="inline-flex items-center gap-1" title={rewardText(r, t, nameOf)}>
        {opts.map((x, i) => (
          <span key={i} className="inline-flex items-center gap-1">
            {i > 0 && <span className="text-fg-muted text-[11px]">/</span>}
            <RewardTile r={x} t={t} />
          </span>
        ))}
      </span>
    );
  }
  const text = rewardText(r, t, nameOf);
  if (!hasTile(r)) return null;
  const edge = lootTileBorder(r);
  const border = edge === 'gold' ? GOLD : edge ? COST_COLORS[edge.cost] : null;
  const count = lootTileCount(r);
  return (
    <span className="relative inline-block shrink-0" title={text}>
      {r.icon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={tftGameAssetUrl(r.icon)}
          alt={text}
          width={36}
          height={36}
          loading="lazy"
          className="block rounded-sm"
          style={{ width: 36, height: 36, filter: TINT[r.k], border: border ? `2px solid ${border}` : undefined }}
        />
      ) : (
        <span role="img" aria-label={text} className="flex items-center justify-center w-9 h-9 rounded-sm bg-surface-raised border border-border-subtle text-fg-secondary text-base font-medium">?</span>
      )}
      {r.stars && r.stars > 1 && (
        <span className="absolute -top-2 left-1/2 -translate-x-1/2 text-[10px] leading-none whitespace-nowrap" style={{ color: GOLD, textShadow: OVERLAY_SHADOW }}>
          {'★'.repeat(r.stars)}
        </span>
      )}
      {count && (
        <span className="absolute bottom-0 right-0.5 text-[11px] font-bold leading-none text-white tabular-nums" style={{ textShadow: OVERLAY_SHADOW }}>
          {count}
        </span>
      )}
    </span>
  );
}

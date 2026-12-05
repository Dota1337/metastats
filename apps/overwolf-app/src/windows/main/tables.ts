// Reiter Tables (ab 0.10) wie /tft/tools/tables: Loot-Tabellen je Bereich,
// aufklappbare Karten, Bloecke nebeneinander bzw. in zwei Spalten wie die Seite.
// Texte kommen fertig in der App-Sprache vom Server (tables?lang=).
import type { CompanionLootRow, CompanionLootTable, CompanionLootTile } from '../../../../../app/lib/companion-types.ts';
import { read } from '../../lib/store.ts';
import { t } from '../../lib/i18n.ts';
import { openExternal } from '../../lib/ow.ts';
import { lootBlocks, lootColumnCut, lootLeft, type LootBlock } from '../../lib/stats-view.ts';
import { h } from '../../lib/dom.ts';
import { rerender, loadState, listFallback } from './ctx.ts';
import { apiLang } from '../../lib/api.ts';

const ui = { section: '', open: new Set<string>() };

function lootTile(x: CompanionLootTile): HTMLElement {
  if (x.kind !== 'icon') {
    const parts = x.tiles.flatMap((c, i) => (x.kind === 'choice' && i ? [h('span', { class: 'loot-or' }, '/'), lootTile(c)] : [lootTile(c)]));
    return h('span', { class: x.kind === 'egg' ? 'loot-group egg' : 'loot-group', title: x.text }, parts);
  }
  const cls = ['loot-tile', x.cost ? `lc${Math.min(x.cost, 5)}` : '', x.gold ? 'gold' : ''].filter(Boolean).join(' ');
  return h('span', { class: cls, title: x.text },
    x.stars && x.stars > 1 ? h('span', { class: 'loot-stars' }, '★'.repeat(x.stars)) : null,
    x.icon
      ? h('img', { src: x.icon, alt: x.text, loading: 'lazy', class: x.tint === 'full' ? 'tint-full' : x.tint === 'emblem' ? 'tint-emblem' : '' })
      : h('span', { class: x.tint ? `loot-q tint-${x.tint}` : 'loot-q' }, '?'),
    x.count ? h('span', { class: 'loot-count' }, x.count) : null,
  );
}

function lootRow(r: CompanionLootRow, left: 'cond' | 'chance' | null): HTMLElement {
  return h('div', { class: 'loot-row' },
    left ? h('div', { class: 'loot-left' },
      r.cond ? h('div', { class: 'loot-cond' }, r.cond) : null,
      r.chance != null ? h('div', { class: 'loot-chance' }, `${r.chance}%`) : null,
    ) : null,
    // Wie die Seite: Symbole und Beschriftung umbrechen gemeinsam, Beschriftung links daneben bzw. darunter.
    h('div', { class: 'loot-main' },
      r.tiles.length ? h('div', { class: 'loot-tiles' }, r.tiles.map(lootTile)) : null,
      r.label ? h('div', { class: 'loot-label' }, r.label) : null,
    ),
  );
}

function block(b: LootBlock): HTMLElement {
  const left = lootLeft(b.rows);
  return h('div', { class: 'loot-block' },
    b.label ? h('div', { class: 'loot-sub muted' }, b.label) : null,
    b.rows.map(r => lootRow(r, left)),
  );
}

function tableCard(tb: CompanionLootTable): HTMLElement {
  const open = ui.open.has(tb.key);
  const blocks = open ? lootBlocks(tb.subs) : [];
  const body = !open ? null
    : blocks.length > 3
      ? (() => {
        const cut = lootColumnCut(blocks);
        return h('div', { class: 'loot-body cols' }, h('div', {}, blocks.slice(0, cut).map(block)), h('div', {}, blocks.slice(cut).map(block)));
      })()
      : h('div', { class: blocks.length > 1 ? 'loot-body side' : 'loot-body' }, blocks.map(block));
  return h('div', { class: 'card loot-card' },
    h('button', {
      class: 'loot-head', type: 'button', 'aria-expanded': open ? 'true' : 'false',
      onclick: () => { if (open) ui.open.delete(tb.key); else ui.open.add(tb.key); rerender(); },
    },
      tb.icon ? h('img', { class: 'loot-icon', src: tb.icon, alt: '' }) : h('span', { class: 'loot-icon' }),
      h('span', { class: 'loot-name' }, tb.name),
      tb.badges.map(b => h('span', { class: 'loot-badge' }, b)),
      h('span', { class: 'caret' }, open ? '▴' : '▾'),
    ),
    body,
  );
}

export function tablesTab(): HTMLElement {
  const e = read('ms.tables');
  const lang = apiLang();
  // Andere Sprache: der alte Stand bleibt sichtbar, bis der neue da ist.
  const data = e?.data ?? null;
  if (!data) return h('section', { class: 'panel' }, h('h2', {}, t('tables.title')), listFallback('tables', lang));
  const section = data.sections.find(s => s.key === ui.section) ?? data.sections[0];
  if (section) ui.section = section.key;
  return h('section', { class: 'panel' },
    h('h2', {}, t('tables.title')),
    data.sections.length > 1 ? h('div', { class: 'seg-tabs', role: 'tablist' }, data.sections.map(s => h('button', {
      class: s.key === section?.key ? 'seg-tab active' : 'seg-tab', type: 'button', role: 'tab',
      onclick: () => { ui.section = s.key; rerender(); },
    }, s.label))) : null,
    e?.sig !== lang && loadState('tables')?.failed === lang ? listFallback('tables', lang) : null,
    section ? h('div', { class: 'loot-list' }, section.tables.map(tableCard)) : h('div', { class: 'empty' }, '—'),
    data.sources.length ? h('div', { class: 'loot-foot muted' }, `${data.sourceLabel} `,
      data.sources.flatMap((s, i) => [i ? ', ' : '', h('button', { class: 'link-btn', type: 'button', onclick: () => openExternal(s.url) }, s.name)])) : null,
  );
}

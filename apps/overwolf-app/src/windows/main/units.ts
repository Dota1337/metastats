// Reiter Units (ab 0.10) wie /tft/units: Liste mit Tier, Items je Unit,
// Artefakten und Emblemen (Server-Zeilen, Reihenfolge der Seite), Kosten- und
// Synergie-Filter, Suche, Δ zum Vorpatch. Detail wie /tft/units/[id]: Kopf,
// Faehigkeit, Sterne, Item-Plaetze, Verlauf, Empfehlungen, Build-/Item-Tabelle
// (Explorer, sonst Tages-Statistik) und die Comps mit der Unit.
// Alles Inhaltliche kommt fertig vom Server; geladen wird nur im Hintergrund.
import type {
  CompanionAbilitySeg, CompanionLookups, CompanionStarDistRow, CompanionUnitAbility, CompanionUnitBuildRow, CompanionUnitBuildSort,
  CompanionUnitBuildsTable, CompanionUnitDetailV2, CompanionUnitItem, CompanionUnitListRow, CompanionUnitTimelinePoint,
} from '../../../../../app/lib/companion-types.ts';
import { read } from '../../lib/store.ts';
import { t, lang } from '../../lib/i18n.ts';
import { apiLang } from '../../lib/api.ts';
import { openExternal } from '../../lib/ow.ts';
import { filterBar, type ExtraMenu } from '../../lib/filter-bar.ts';
import {
  BUILD_MORE, BUILD_PAGE, buildSort, buildTableRows, buildsSig, detailSig, filterUnits, fmtSigned, rowDelta, unitCostOptions, unitLabel,
  unitTraitIds, unitTraitOptions, type DeltaCell,
} from '../../lib/stats-view.ts';
import { h, clear, unitIcon, itemIcon, tierLetter, fmtAvg, fmtPct1, costClass } from '../../lib/dom.ts';
import {
  nav, go, lookups, comps, backBtn, rerender, syncView, filterNow, staleEntry, loadState, listFallback, statsSigNow, deltaSide, itemName, tellBg,
} from './ctx.ts';

const ui = { cost: 0, trait: null as string | null, query: '' };

// Detail: Zustand je Unit, springt beim Wechsel zurueck.
const du = {
  unit: '',
  tab: 'builds' as 'builds' | 'items',
  sort: null as CompanionUnitBuildSort | null,
  kind: 'all',
  withItem: null as string | null,
  shown: BUILD_PAGE,
  abilityTab: 'ability' as 'ability' | 'stats',
  abilityStar: null as number | null,
  form: null as string | null,
};

const num = (n: number) => n.toLocaleString(lang());

// ---- Δ ----------------------------------------------------------------------

export function deltaCell(d: DeltaCell): HTMLElement {
  if (d.kind === 'new') return h('span', { class: 'delta new' }, t('delta.new'));
  if (d.kind === 'none') return h('span', { class: 'delta none' }, '—');
  const r = Number(d.d.toFixed(2));
  if (r === 0) return h('span', { class: 'delta none' }, '0.00');
  return h('span', { class: r < 0 ? 'delta up' : 'delta down' }, `${r < 0 ? '▲' : '▼'} ${Math.abs(r).toFixed(2)}`);
}

export function deltaHead(side: { pair: { prev: string } | null } | null): string {
  return t('delta.vs', { p: side?.pair?.prev ?? '' });
}

// ---- Liste --------------------------------------------------------------------

function itemCell(it: CompanionUnitItem, lk: CompanionLookups | null, unitGames: number): HTMLElement {
  const name = itemName(it.id, lk);
  const tip = [name, it.avg != null ? `${t('comps.avg')}: ${it.avg.toFixed(2)}` : null, it.top4 != null ? `${t('comps.top4')}: ${fmtPct1(it.top4)}` : null,
    unitGames > 0 ? `${t('comps.pick')}: ${fmtPct1(it.games / unitGames)}` : null, `${t('comps.games')}: ${num(it.games)}`].filter(Boolean).join('\n');
  return h('div', { class: 'uitem', title: tip },
    itemIcon(it.id, lk, 'md'),
    h('span', { class: it.tone === 'b' ? 'uitem-v tone-b' : it.tone === 'w' ? 'uitem-v tone-w' : 'uitem-v' }, it.avg != null ? it.avg.toFixed(2) : ''),
  );
}

function itemsRow(u: CompanionUnitListRow, lk: CompanionLookups | null): HTMLElement | null {
  if (!u.items.length && !u.artifacts?.length && !u.emblems?.length) return null;
  return h('div', { class: 'uitems' },
    u.items.map(it => itemCell(it, lk, u.games)),
    u.artifacts?.length ? h('div', { class: 'uitems-block art' }, u.artifacts.map(it => itemCell(it, lk, u.games))) : null,
    u.emblems?.length ? h('div', { class: 'uitems-block' }, u.emblems.map(it => itemCell(it, lk, u.games))) : null,
  );
}

function costMenu(rows: CompanionUnitListRow[], lk: CompanionLookups | null): HTMLElement {
  return h('div', { class: 'chips' },
    [0, ...unitCostOptions(rows, lk)].map(c => h('button', {
      class: c === ui.cost ? 'chip active' : 'chip', type: 'button', onclick: () => { ui.cost = c; rerender(); },
    }, c === 0 ? t('common.all') : t('units.cost', { n: c }))),
  );
}

export function traitMenu(rows: Array<{ id: string }>, lk: CompanionLookups | null, cur: string | null, onPick: (v: string | null) => void, ids?: string[]): ExtraMenu {
  const opts = ids
    ? ids.map(id => ({ value: id, label: lk?.traits[id]?.label || lk?.traits[id]?.name || id })).sort((a, b) => a.label.localeCompare(b.label, lang()))
    : unitTraitOptions(rows, lk, lang());
  const all = { value: '', label: t('units.allTraits') };
  return {
    id: 'trait', title: t('units.trait'), label: cur ? opts.find(o => o.value === cur)?.label ?? cur : all.label,
    options: [all, ...opts], current: cur ?? '', onPick: v => onPick(v || null),
  };
}

function listView(): HTMLElement {
  const lk = lookups();
  const sig = statsSigNow();
  const entry = read('ms.unitList');
  const data = staleEntry(entry);
  const all = data?.units ?? [];
  const bar = filterBar(rerender, {
    wide: true, basic: true,
    menus: [traitMenu(all, lk, ui.trait, v => { ui.trait = v; })],
  });
  const input = h('input', { class: 'search', type: 'search', 'data-keep': 'units', placeholder: t('units.search'), value: ui.query });
  const side = data?.setStart ? null : deltaSide('unit');
  const showDelta = !!side?.pair;
  const tbody = h('tbody', {});
  const fill = () => {
    const rows = filterUnits(all, ui, lk);
    clear(tbody, rows.map(u => {
      const d = showDelta ? rowDelta(side, u.id) : null;
      const none = u.games <= 0;
      return h('tr', { class: 'click', onclick: () => go('units', { unitId: u.id }) },
        h('td', { class: 'c-tier' }, tierLetter(u.tier)),
        h('td', { class: 'c-icon' }, unitIcon(u.id, lk, { size: 'md', lock: true })),
        h('td', { class: 'c-name' },
          h('div', { class: 'uname' }, unitLabel(u.id, u.twin, lk)),
          itemsRow(u, lk),
        ),
        h('td', { class: 'c-num strong' }, none ? '—' : fmtAvg(u.avg)),
        h('td', { class: 'c-num' }, none ? '—' : fmtPct1(u.pick)),
        h('td', { class: 'c-num' }, none ? '—' : fmtPct1(u.top4)),
        h('td', { class: 'c-num' }, none ? '—' : fmtPct1(u.win)),
        h('td', { class: 'c-num muted' }, none ? '—' : num(u.games)),
        showDelta ? h('td', { class: 'c-num' }, d ? deltaCell(d) : '') : null,
      );
    }));
  };
  fill();
  input.addEventListener('input', () => { ui.query = input.value; fill(); });
  const stale = !!data && entry?.sig !== sig;
  return h('section', { class: 'panel' },
    bar,
    h('div', { class: 'toolbar' }, input),
    costMenu(all, lk),
    !data ? listFallback('unitList', sig) : stale && loadState('unitList')?.failed === sig ? listFallback('unitList', sig) : null,
    data ? h('div', { class: stale ? 'card flush stale' : 'card flush' },
      h('table', { class: 'table slist' },
        h('thead', {}, h('tr', {},
          h('th', {}, ''), h('th', {}, ''), h('th', { class: 'c-left' }, t('col.champion')),
          h('th', { class: 'c-num' }, t('comps.avg')), h('th', { class: 'c-num' }, t('comps.pick')),
          h('th', { class: 'c-num' }, t('comps.top4')), h('th', { class: 'c-num' }, t('comps.win')),
          h('th', { class: 'c-num' }, t('comps.games')),
          showDelta ? h('th', { class: 'c-num delta-head' }, deltaHead(side)) : null,
        )),
        tbody,
      ),
    ) : null,
  );
}

// ---- Detail: Seitenspalte ---------------------------------------------------

function segEl(seg: CompanionAbilitySeg, star: number | null): HTMLElement {
  const cls = seg.style ? `seg seg-${seg.style}` : 'seg';
  if (seg.k === 'text') return h('span', { class: cls }, seg.text);
  if (seg.k === 'icon') return h('span', { class: `${cls} seg-chip`, title: seg.icon }, seg.short);
  return h('span', { class: cls },
    seg.values.flatMap((v, i) => [
      i ? h('span', { class: 'seg-slash' }, '/') : null,
      h('span', { class: star == null ? '' : star === i + 1 ? 'star-on' : 'star-off' }, v),
    ]),
    seg.suffix);
}

function abilityCard(ab: CompanionUnitAbility | null): HTMLElement | null {
  if (!ab) return null;
  const formId = du.form && ab.forms[du.form] ? du.form : ab.selected;
  const form = ab.forms[formId];
  if (!form) return null;
  const star = du.abilityStar;
  const starBtns = Array.from({ length: form.starCount }, (_, i) => i + 1).map(s => h('button', {
    class: star === s ? `star-btn s${s} active` : `star-btn s${s}`, type: 'button',
    onclick: () => { du.abilityStar = star === s ? null : s; rerender(); },
  }, '★'.repeat(s)));
  return h('div', { class: 'card' },
    h('div', { class: 'ab-tabs' },
      (['ability', 'stats'] as const).map(tb => h('button', {
        class: du.abilityTab === tb ? 'ab-tab active' : 'ab-tab', type: 'button', onclick: () => { du.abilityTab = tb; rerender(); },
      }, t(tb === 'ability' ? 'unit.ability' : 'unit.stats'))),
      h('div', { class: 'ab-stars' }, starBtns),
    ),
    ab.buttons.length ? h('div', { class: 'chips ab-forms' }, ab.buttons.map(b => h('button', {
      class: b.id === formId ? 'chip active' : 'chip', type: 'button', title: b.title, onclick: () => { du.form = b.id; rerender(); },
    }, b.icon ? h('img', { class: 'chip-icon', src: b.icon, alt: '' }) : null, b.label))) : null,
    du.abilityTab === 'ability'
      ? h('div', { class: 'ab-body' },
        form.name || form.mana ? h('div', { class: 'ab-head' },
          form.name ? h('b', {}, form.name) : null,
          form.mana ? h('span', { class: 'ab-mana' }, String(form.mana.start), h('span', { class: 'muted' }, `/${form.mana.max}`)) : null,
        ) : null,
        form.lines.map(line => line.length ? h('p', { class: 'ab-line' }, line.map(s => segEl(s, star))) : h('div', { class: 'ab-gap' })),
      )
      : form.stats?.length ? h('div', { class: 'ab-stats' }, form.stats.map(s => h('div', { class: 'ab-stat' },
        h('span', { class: 'muted' }, s.label),
        h('span', {}, s.values
          ? s.values.flatMap((v, i) => [i ? h('span', { class: 'seg-slash' }, '/') : null, h('span', { class: star == null ? '' : star === i + 1 ? 'star-on' : 'star-off' }, v)])
          : s.text ?? '—'),
      ))) : h('div', { class: 'empty' }, '—'),
  );
}

function unlockCard(owner: string | undefined, lk: CompanionLookups | null): HTMLElement | null {
  const info = owner ? lk?.unlocks?.[owner] : null;
  if (!info || !info.texts.length) return null;
  return h('div', { class: 'card' },
    h('h3', {}, t('unit.unlock'), info.level != null ? h('span', { class: 'lvl-pill' }, t('unit.levelN', { n: info.level })) : null),
    h('ul', { class: 'unlock-texts' }, info.texts.map(x => h('li', {}, x))),
  );
}

function starCard(dist: CompanionStarDistRow[] | null, clickable: boolean): HTMLElement | null {
  if (!dist?.length) return null;
  return h('div', { class: 'card' },
    h('h3', {}, t('unit.starDist')),
    h('div', { class: 'star-rows' }, dist.map(r => {
      const on = nav.star === r.star;
      return h(clickable ? 'button' : 'div', {
        class: on ? 'star-row active' : clickable ? 'star-row click' : 'star-row', type: clickable ? 'button' : null,
        onclick: clickable ? () => setBuilds({ star: on ? null : r.star }) : null,
      },
        h('span', { class: `stars-t s${r.star}` }, '★'.repeat(r.star)),
        h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${Math.max(2, r.share * 100)}%` })),
        h('span', { class: 'star-share' }, r.label),
        r.avg != null ? h('span', { class: 'star-sub muted' }, `${t('comps.avg')} ${r.avg.toFixed(2)}${r.top4Pct != null ? ` · ${r.top4Pct}% ${t('comps.top4')}` : ''}`) : null,
      );
    })),
  );
}

function slotsCard(d: CompanionUnitDetailV2, lk: CompanionLookups | null): HTMLElement | null {
  const s = d.itemSlots[String(nav.star ?? 0)] ?? d.itemSlots['0'];
  if (!s?.slots.length) return null;
  const labels = [t('unit.slot1'), t('unit.slot2'), t('unit.slot3')];
  return h('div', { class: 'card' },
    h('h3', { class: 'h3-row' }, t('unit.slots'), h('span', { class: `stars-t s${s.star}` }, '★'.repeat(s.star))),
    s.slots.map(sl => h('div', { class: 'slot' },
      h('div', { class: 'slot-label muted' }, labels[sl.slot] ?? ''),
      sl.items.map(it => h('div', { class: 'slot-item', title: itemName(it.id, lk) },
        itemIcon(it.id, lk, 'sm'),
        h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${Math.max(2, it.w * 100)}%` })),
        h('span', { class: 'slot-pct' }, `${it.pct}%`),
      )),
    )),
  );
}

// Verlauf wie die Seite: Ø-Platz je Patch, Achse umgedreht (oben = besser),
// gestrichelte Linie bei 4,5. Kleines SVG statt Diagramm-Bibliothek.
function timelineCard(points: CompanionUnitTimelinePoint[]): HTMLElement | null {
  if (points.length < 2) return null;
  const W = 260; const H = 160; const L = 34; const R = 18; const T = 10; const B = 22;
  const vals = points.map(p => p.avg);
  const lo = Math.min(4.5, ...vals) - 0.1; const hi = Math.max(4.5, ...vals) + 0.1;
  const x = (i: number) => L + (i * (W - L - R)) / (points.length - 1);
  const y = (v: number) => T + ((v - lo) * (H - T - B)) / (hi - lo); // kleiner Ø = oben
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text != null) e.textContent = text;
    return e;
  };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'timeline', role: 'img' });
  svg.append(el('line', { x1: L, x2: W - R, y1: y(4.5), y2: y(4.5), class: 'tl-ref' }));
  svg.append(el('text', { x: L - 4, y: y(4.5) + 3, class: 'tl-axis', 'text-anchor': 'end' }, '4.50'));
  svg.append(el('polyline', { points: points.map((p, i) => `${x(i)},${y(p.avg)}`).join(' '), class: 'tl-line' }));
  points.forEach((p, i) => {
    const g = el('g', {});
    g.append(el('title', {}, `${p.label}: ${t('comps.avg')} ${p.avg.toFixed(2)} · ${t('comps.top4')} ${fmtPct1(p.top4)} · ${num(p.games)} ${t('comps.games')}`));
    g.append(el('circle', { cx: x(i), cy: y(p.avg), r: 4, class: 'tl-dot' }));
    g.append(el('circle', { cx: x(i), cy: y(p.avg), r: 12, class: 'tl-hit' }));
    svg.append(g);
    svg.append(el('text', { x: x(i), y: H - 6, class: 'tl-axis', 'text-anchor': 'middle' }, p.label));
    svg.append(el('text', { x: x(i), y: y(p.avg) - 8, class: 'tl-val', 'text-anchor': 'middle' }, p.avg.toFixed(2)));
  });
  const box = h('div', { class: 'card' }, h('h3', {}, t('unit.timeline')));
  box.append(svg as unknown as Node);
  return box;
}

// ---- Detail: Builds ---------------------------------------------------------

function setBuilds(p: { star?: number | null; n?: number | null }): void {
  if ('star' in p) nav.star = p.star ?? null;
  if ('n' in p) nav.n = p.n ?? null;
  du.shown = BUILD_PAGE;
  syncView();
  rerender();
}

const pcClass = (r: CompanionUnitBuildRow) => (r.pc == null ? 'muted' : r.tone === 'b' ? 'tone-b' : r.tone === 'w' ? 'tone-w' : '');

function highlightCard(title: string, rows: CompanionUnitBuildRow[], lk: CompanionLookups | null, showName: boolean): HTMLElement | null {
  if (!rows.length) return null;
  return h('div', { class: 'card hl' },
    h('h3', {}, title),
    rows.map(r => h('div', { class: 'hl-row' },
      h('div', { class: 'hl-icons' }, r.items.map(id => h('button', {
        class: 'icon-btn', type: 'button', title: itemName(id, lk),
        onclick: () => { du.withItem = id; du.tab = 'builds'; du.shown = BUILD_PAGE; rerender(); },
      }, itemIcon(id, lk, 'lg')))),
      showName ? h('span', { class: 'hl-name' }, itemName(r.items[0], lk)) : null,
      h('div', { class: 'hl-metrics' },
        h('span', {}, h('b', {}, r.avg.toFixed(2)), h('small', { class: 'muted' }, t('comps.avg'))),
        r.pc != null
          ? h('span', {}, h('b', { class: pcClass(r) }, fmtSigned(r.pc, '±0.00')), h('small', { class: 'muted', title: t('unit.placeChange') }, t('delta.title')))
          : h('span', {}, h('b', {}, fmtPct1(r.top4)), h('small', { class: 'muted' }, t('comps.top4'))),
        h('span', {}, h('b', {}, fmtPct1(r.share)), h('small', { class: 'muted' }, t('unit.playRate'))),
      ),
    )),
  );
}

function sortTh(label: string, key: CompanionUnitBuildSort, table: CompanionUnitBuildsTable, sort: CompanionUnitBuildSort, cls = 'c-num'): HTMLElement {
  if (!table.sorts.includes(key)) return h('th', { class: cls }, label);
  return h('th', { class: key === sort ? `${cls} sortable sorted` : `${cls} sortable`, onclick: () => { du.sort = key; du.shown = BUILD_PAGE; rerender(); } },
    label, key === sort ? ' ▾' : '');
}

function chipGroup<T>(label: string, opts: T[], cur: T, render: (v: T) => string, pick: (v: T) => void): HTMLElement {
  return h('div', { class: 'chip-group' },
    h('span', { class: 'muted' }, label),
    opts.map(o => h('button', { class: o === cur ? 'chip active' : 'chip', type: 'button', onclick: () => pick(o) }, render(o))),
  );
}

function buildsCard(id: string, table: CompanionUnitBuildsTable, opts: { explorer: boolean; starOptions: number[]; url: { builds: string; items: string } | null; stale: boolean }, lk: CompanionLookups | null): HTMLElement {
  const tab = table.tabs.includes(du.tab) ? du.tab : table.tabs[0] ?? 'items';
  const sort = buildSort(table, du.sort);
  const idx = buildTableRows(table, tab, sort, { kind: du.kind, withItem: tab === 'builds' ? du.withItem : null });
  const rows = table[tab];
  const sum = table.summary[tab];
  const basic = table.basic;
  const shown = idx.slice(0, du.shown);
  const unitName = lk?.champions[id]?.label || lk?.champions[id]?.name || id;
  const kindLabel = (k: string) => (k === 'all' ? t('common.all') : t(`items.kind.${k as 'standard' | 'artifact' | 'emblem' | 'radiant'}`));
  return h('div', { class: opts.stale ? 'card flush stale' : 'card flush' },
    h('div', { class: 'b-tabs', role: 'tablist' }, table.tabs.map(v => h('button', {
      class: v === tab ? 'b-tab active' : 'b-tab', type: 'button', role: 'tab',
      onclick: () => { du.tab = v; du.shown = BUILD_PAGE; rerender(); },
    }, t(v === 'builds' ? 'unit.tabBuilds' : 'unit.tabItems')))),
    h('div', { class: 'b-filters' },
      opts.explorer ? chipGroup(t('unit.stars'), [null, ...opts.starOptions], nav.star, v => (v == null ? t('unit.starAll') : '★'.repeat(v)), v => setBuilds({ star: v })) : null,
      opts.explorer ? chipGroup(t('unit.itemsShort'), [null, 1, 2, 3], nav.n, v => (v == null ? t('unit.starAll') : String(v)), v => setBuilds({ n: v })) : null,
      tab === 'items' && table.kinds.length > 1
        ? chipGroup(t('unit.itemKind'), ['all', ...table.kinds], du.kind, kindLabel, v => { du.kind = v; du.shown = BUILD_PAGE; rerender(); })
        : null,
      tab === 'builds' && du.withItem ? h('button', { class: 'chip active', type: 'button', onclick: () => { du.withItem = null; rerender(); } },
        itemIcon(du.withItem, lk, 'xs'), ' ', itemName(du.withItem, lk), ' ✕') : null,
      opts.url ? h('button', { class: 'link-btn', type: 'button', onclick: () => openExternal(opts.url![tab]) }, t('unit.openExplorer'), ' →') : null,
    ),
    h('table', { class: 'table btable' },
      h('thead', {}, h('tr', {},
        h('th', {}, t(tab === 'builds' ? 'unit.build' : 'unit.item')),
        basic ? null : sortTh(t('unit.tier'), 'score', table, sort, 'c-mid'),
        sortTh(t('comps.avg'), 'avg', table, sort),
        basic ? null : sortTh(t('unit.placeChange'), 'pc', table, sort),
        sortTh(t('comps.top4'), 'top4', table, sort),
        basic ? null : sortTh(t('comps.win'), 'top1', table, sort),
        sortTh(t('unit.frequency'), 'games', table, sort),
      )),
      h('tbody', {},
        h('tr', { class: 'ref' },
          h('td', {}, t('unit.allBoards', { unit: unitName })),
          basic ? null : h('td', { class: 'c-mid' }, ''),
          h('td', { class: 'c-num strong' }, fmtAvg(sum.avg)),
          basic ? null : h('td', { class: 'c-num muted' }, '—'),
          h('td', { class: 'c-num' }, fmtPct1(sum.top4)),
          basic ? null : h('td', { class: 'c-num' }, fmtPct1(sum.top1)),
          h('td', { class: 'c-num' }, num(sum.games)),
        ),
        shown.map(i => {
          const r = rows[i];
          return h('tr', { class: r.weak ? 'weak' : '' },
            h('td', {}, h('div', { class: 'b-items' },
              r.items.map(it => h('span', { title: itemName(it, lk) }, itemIcon(it, lk, 'md'))),
              tab === 'items' ? h('span', { class: 'b-name' }, itemName(r.items[0], lk)) : null,
            )),
            basic ? null : h('td', { class: 'c-mid' }, h('span', { class: `bt bt-${(r.tier ?? 'none').toLowerCase()}` }, r.tier ?? '—')),
            h('td', { class: 'c-num strong' }, r.avg.toFixed(2)),
            basic ? null : h('td', { class: `c-num ${pcClass(r)}` }, r.pc == null ? '—' : fmtSigned(r.pc, '±0.00')),
            h('td', { class: 'c-num' }, fmtPct1(r.top4)),
            basic ? null : h('td', { class: 'c-num' }, fmtPct1(r.top1)),
            h('td', { class: 'c-num' }, num(r.games), ' ', h('small', { class: 'muted' }, fmtPct1(r.share))),
          );
        }),
      ),
    ),
    idx.length > BUILD_PAGE ? h('div', { class: 'more-row' }, h('button', {
      class: 'btn', type: 'button',
      onclick: () => { du.shown = du.shown >= idx.length ? BUILD_PAGE : du.shown + BUILD_MORE; rerender(); },
    }, du.shown >= idx.length ? t('common.showLess') : t('common.showMore', { n: Math.min(BUILD_MORE, idx.length - du.shown) }))) : null,
  );
}

// Woher die Tabellen kommen: Explorer (part=builds) oder Tages-Statistik des Details.
function buildsSource(id: string, d: CompanionUnitDetailV2 | null, lk: CompanionLookups | null) {
  const want = buildsSig(id, filterNow(), nav.star, nav.n);
  const e = read('ms.unitBuilds');
  const s = loadState('unitBuilds');
  const basic = d?.basic ? { kind: 'basic' as const, table: d.basic.table, starDist: d.basic.starDist } : { kind: 'none' as const };
  if (!d) return { kind: 'loading' as const };
  if (!d.explorer || lk?.features?.unitBuilds === false) return basic;
  if (e?.sig === want) return e.data.empty || e.data.tooThin ? basic : { kind: 'explorer' as const, data: e.data, stale: false };
  if (s?.failed === want) {
    if (s.code === 'no_explorer' || s.code === 'disabled') return basic;
    if (!(s.retryAt && s.retryAt > Date.now())) return { kind: 'error' as const };
  }
  // Waehrend des Ladens: der letzte Stand derselben Unit (andere Sterne/Itemzahl) blass.
  if (e && e.data.id === id && !e.data.empty && !e.data.tooThin) return { kind: 'explorer' as const, data: e.data, stale: true };
  return { kind: 'loading' as const };
}

function compsCard(id: string, lk: CompanionLookups | null): HTMLElement | null {
  const keys = read('ms.compList')?.data?.unitComps?.[id] ?? [];
  const byKey = new Map(comps().map(c => [c.key, c]));
  const list = keys.map(k => byKey.get(k)).filter(c => !!c);
  if (!list.length) return null;
  return h('div', { class: 'card flush' },
    h('h3', { class: 'pad' }, t('unit.compsWith')),
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, t('tab.comps')), h('th', { class: 'c-num' }, t('comps.avg')),
        h('th', { class: 'c-num' }, t('comps.top4')), h('th', { class: 'c-num' }, t('comps.win')), h('th', { class: 'c-num' }, t('comps.games')))),
      h('tbody', {}, list.map((c, i) => h('tr', { class: 'click', onclick: () => go('comps', { compKey: c.key }) },
        h('td', { class: 'muted' }, String(i + 1)),
        h('td', {}, h('div', { class: 'name-cell' }, tierLetter(c.tier),
          (c.carries[0] ?? c.units[0]?.id) ? unitIcon(c.carries[0] ?? c.units[0].id, lk, { size: 'sm', lock: true }) : null, h('span', {}, c.name))),
        h('td', { class: 'c-num strong' }, fmtAvg(c.avg)), h('td', { class: 'c-num' }, fmtPct1(c.top4)),
        h('td', { class: 'c-num' }, fmtPct1(c.win)), h('td', { class: 'c-num muted' }, num(c.games)),
      ))),
    ),
  );
}

function statBox(label: string, value: string): HTMLElement {
  return h('div', { class: 'stat-box' }, h('b', {}, value), h('span', { class: 'muted' }, label));
}

function detailView(id: string): HTMLElement {
  const lk = lookups();
  if (du.unit !== id) Object.assign(du, { unit: id, tab: 'builds', sort: null, kind: 'all', withItem: null, shown: BUILD_PAGE, abilityTab: 'ability', abilityStar: null, form: null });
  const want = detailSig(id, filterNow(), apiLang());
  const e = read('ms.unitDetail');
  // Waehrend ein neuer Filter laedt, bleibt der alte Stand derselben Unit stehen.
  const d = e && e.data.id === id ? e.data : null;
  const stale = !!d && e?.sig !== want;
  const ch = lk?.champions[id];
  const src = buildsSource(id, d, lk);
  const table = src.kind === 'explorer' ? src.data.table : src.kind === 'basic' ? src.table : null;
  const starDist = src.kind === 'explorer' ? src.data.starDist : src.kind === 'basic' ? src.starDist : d?.basic?.starDist ?? null;
  const explorerUrl = src.kind === 'explorer' ? src.data.explorerUrl : null;
  const stats = d?.stats ?? null;
  const pick = (ix: number[], from: CompanionUnitBuildRow[]) => ix.map(i => from[i]).filter(Boolean);

  return h('section', { class: 'panel' },
    filterBar(rerender, { wide: true, basic: true }),
    h('div', { class: 'card ud-head' },
      backBtn(() => go('units', { unitId: null })),
      h('div', { class: 'ud-face' },
        h('div', { class: `ud-icon ${costClass(ch?.cost)}` },
          ch?.icon ? h('img', { src: ch.icon, alt: '' }) : null,
          ch?.lock ? h('img', { class: 'unit-lock', src: 'https://www.metastats.gg/tft-extra/unlock.png', alt: '' }) : null,
          ch?.cost ? h('span', { class: `ud-cost ${costClass(ch.cost)}` }, String(ch.cost)) : null,
        ),
        h('div', { class: 'ud-title' },
          h('h2', {}, unitLabel(id, undefined, lk)),
          h('div', { class: 'trait-pills' }, unitTraitIds(lk, id).map(tr => lk?.traits[tr] ? h('span', { class: 'trait-pill' },
            lk.traits[tr].icon ? h('img', { src: lk.traits[tr].icon!, alt: '' }) : null, lk.traits[tr].label || lk.traits[tr].name) : null)),
        ),
      ),
      h('div', { class: 'stat-boxes' },
        statBox(t('comps.avg'), fmtAvg(stats?.avg ?? null)),
        statBox(t('comps.top4'), fmtPct1(stats?.top4)),
        statBox(t('comps.win'), fmtPct1(stats?.win)),
        statBox(t('comps.games'), stats ? num(stats.games) : '—'),
      ),
      explorerUrl ? h('button', { class: 'btn', type: 'button', onclick: () => openExternal(explorerUrl.builds) }, '⌕ ', t('unit.openExplorer')) : null,
    ),
    !d ? (loadState('unitDetail')?.failed === want ? listFallback('unitDetail', want) : h('div', { class: 'spinner' })) : null,
    d ? h('div', { class: stale ? 'ud-grid stale' : 'ud-grid' },
      h('aside', { class: 'ud-side' },
        unlockCard(d.unlockOwner, lk),
        abilityCard(d.ability),
        starCard(starDist, src.kind === 'explorer'),
        slotsCard(d, lk),
        timelineCard(d.timeline),
      ),
      h('div', { class: 'ud-main' },
        table ? h('div', { class: 'hl-grid' },
          highlightCard(t('unit.recommended'), pick(table.recommended, table.builds), lk, false),
          highlightCard(t('unit.topItems'), pick(table.topItems, table.items), lk, false),
          highlightCard(t('unit.topArtifacts'), pick(table.artifacts, table.items), lk, true),
          highlightCard(t('unit.topEmblems'), pick(table.emblems, table.items), lk, true),
        ) : null,
        src.kind === 'loading' ? h('div', { class: 'card' }, h('div', { class: 'spinner' })) : null,
        src.kind === 'error' ? h('div', { class: 'card empty' }, t('common.offline'), ' ', h('button', { class: 'btn', onclick: () => tellBg('refresh') }, t('common.retry'))) : null,
        table ? buildsCard(id, table, {
          explorer: src.kind === 'explorer', starOptions: src.kind === 'explorer' ? src.data.starOptions : [], url: explorerUrl,
          stale: src.kind === 'explorer' && src.stale,
        }, lk) : src.kind === 'none' ? h('div', { class: 'card empty' }, '—') : null,
        compsCard(id, lk),
      ),
    ) : null,
  );
}

export function unitsTab(): HTMLElement {
  return nav.unitId ? detailView(nav.unitId) : listView();
}

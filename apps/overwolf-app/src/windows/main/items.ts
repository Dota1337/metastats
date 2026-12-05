// Reiter Items (ab 0.10) wie /tft/items: Reihen S+ … C und „—" (Reihenfolge
// je Sortierung vom Server, Reihen mit dem Kern der Seite), Art-Knoepfe, Suche,
// Δ-Pfeile zum Vorpatch; Klick oeffnet das Item-Fenster mit Beschreibung,
// Rezept, Werten, Traegern und Platzverteilung. Dazu wie bisher Rezepte und die
// Shop-Chancen.
import type { CompanionItemListRow, CompanionLookups } from '../../../../../app/lib/companion-types.ts';
import { read } from '../../lib/store.ts';
import { t, lang } from '../../lib/i18n.ts';
import { compLevelling, compRecipes, groupRecipes } from '../../lib/plan.ts';
import { filterBar, type ExtraMenu } from '../../lib/filter-bar.ts';
import { ITEM_TREND_MIN, filterItems, fmtSigned, holderView, placeShares, rowDelta } from '../../lib/stats-view.ts';
import { itemTierRows, type ItemSort } from '../../lib/stats-rows.ts';
import { h, unitIcon, itemIcon, tierLetter, fmtAvg, fmtPct1, levellingText, costClass } from '../../lib/dom.ts';
import { go, lookups, itemName, unitName, rerender, staleEntry, loadState, listFallback, statsSigNow, deltaSide } from './ctx.ts';
import { recipeRow } from './comps.ts';

type View = 'tiers' | 'recipes' | 'odds';
const KINDS = ['standard', 'radiant', 'artifact', 'emblem', 'potion'] as const;
const SORTS: ItemSort[] = ['avg', 'top4', 'win', 'pick', 'games'];
const SORT_LABEL: Record<ItemSort, Parameters<typeof t>[0]> = {
  avg: 'comps.avg', top4: 'comps.top4', win: 'comps.win', pick: 'comps.pick', games: 'comps.games', velocity: 'sort.trending',
};

const ui = {
  view: 'tiers' as View,
  kinds: [] as string[],
  query: '',
  sort: 'avg' as ItemSort,
  item: null as string | null,
  holders: 'delta' as 'delta' | 'common',
  level: 7,
};

const num = (n: number) => n.toLocaleString(lang());

function kindButtons(): HTMLElement {
  const all = ui.kinds.length === 0;
  const toggle = (k: string) => {
    const next = ui.kinds.includes(k) ? ui.kinds.filter(x => x !== k) : [...ui.kinds, k];
    // Alle gewaehlt = „Alle" wie die Seite.
    ui.kinds = next.length >= KINDS.length ? [] : next;
    rerender();
  };
  return h('div', { class: 'chips' },
    h('button', { class: all ? 'chip active' : 'chip', type: 'button', 'aria-pressed': all ? 'true' : 'false', onclick: () => { ui.kinds = []; rerender(); } }, t('common.all')),
    KINDS.map(k => {
      const on = ui.kinds.includes(k);
      return h('button', { class: on ? 'chip active' : 'chip', type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: () => toggle(k) }, t(`items.kind.${k}`));
    }),
  );
}

function tile(r: CompanionItemListRow, lk: CompanionLookups | null, rated: boolean, d: number | null): HTMLElement {
  const arrow = rated && d != null && Math.abs(d) >= ITEM_TREND_MIN ? (d < 0 ? 'up' : 'down') : null;
  return h('button', {
    class: ui.item === r.id ? 'itile active' : 'itile', type: 'button', title: itemName(r.id, lk),
    onclick: () => { ui.item = ui.item === r.id ? null : r.id; ui.holders = 'delta'; rerender(); },
  },
    itemIcon(r.id, lk, 'lg'),
    r.avg != null ? h('span', { class: 'itile-avg' }, r.avg.toFixed(2)) : null,
    arrow ? h('span', { class: `itile-delta ${arrow}` }, arrow === 'up' ? '▲' : '▼') : null,
  );
}

function statBox(label: string, value: string): HTMLElement {
  return h('div', { class: 'stat-box' }, h('b', {}, value), h('span', { class: 'muted' }, label));
}

// Item-Fenster wie die Seite (ItemDetailPanel): Text in der App-Sprache (lookups v2).
function detailPanel(r: CompanionItemListRow, lk: CompanionLookups | null): HTMLElement {
  const text = lk?.itemTexts?.[r.id];
  const recipe = lk?.items[r.id]?.recipe;
  const hv = holderView(r, ui.holders);
  const shares = placeShares(r.win, r.top4);
  return h('aside', { class: 'card idetail' },
    h('div', { class: 'idetail-head' },
      itemIcon(r.id, lk, 'lg'),
      h('div', { class: 'idetail-title' },
        h('b', {}, itemName(r.id, lk)),
        h('div', { class: 'idetail-sub' }, tierLetter(r.tier), h('span', { class: 'muted' }, `${num(r.games)} ${t('comps.games')}`)),
      ),
      h('button', { class: 'win-btn', type: 'button', 'aria-label': '×', onclick: () => { ui.item = null; rerender(); } }, '×'),
    ),
    text?.desc ? h('p', { class: 'idetail-desc' }, text.desc) : null,
    text?.stats.length ? h('div', { class: 'idetail-stats' }, text.stats.map(s => h('span', {}, h('b', {}, s.value), ' ', s.label))) : null,
    recipe ? recipeRow(r.id, recipe, lk) : null,
    h('div', { class: 'stat-boxes three' },
      statBox(t('comps.avg'), fmtAvg(r.avg)), statBox(t('comps.top4'), fmtPct1(r.top4)), statBox(t('comps.win'), fmtPct1(r.win)),
    ),
    hv.list.length ? h('div', { class: 'idetail-block' },
      h('div', { class: 'h3-row' },
        h('h3', {}, t(hv.best ? 'items.bestHolders' : 'items.commonHolders')),
        hv.toggle ? h('div', { class: 'seg-tabs small' }, (['delta', 'common'] as const).map(v => h('button', {
          class: hv.view === v ? 'seg-tab active' : 'seg-tab', type: 'button', onclick: () => { ui.holders = v; rerender(); },
        }, t(v === 'delta' ? 'items.holdersDelta' : 'items.commonHolders')))) : null,
      ),
      h('div', { class: 'holders' }, hv.list.map(([id, avg, delta]) => h('button', {
        class: 'holder', type: 'button', title: unitName(id, lk), onclick: () => go('units', { unitId: id }),
      },
        h('span', { class: `holder-icon ${costClass(lk?.champions[id]?.cost)}` }, lk?.champions[id]?.icon ? h('img', { src: lk.champions[id].icon!, alt: '' }) : null),
        h('span', { class: 'holder-name' }, unitName(id, lk)),
        avg != null ? h('span', { class: 'holder-avg muted' }, `${t('comps.avg')} ${avg.toFixed(2)}`) : null,
        delta != null ? h('span', { class: Number(delta.toFixed(2)) < 0 ? 'holder-d tone-b' : Number(delta.toFixed(2)) > 0 ? 'holder-d tone-w' : 'holder-d muted' }, fmtSigned(delta)) : null,
      ))),
    ) : null,
    shares ? h('div', { class: 'idetail-block' },
      h('h3', {}, t('items.placeDist')),
      ([['items.place1', shares[0]], ['items.place24', shares[1]], ['items.place58', shares[2]]] as const).map(([k, v]) => h('div', { class: 'pd-row' },
        h('span', { class: 'muted' }, t(k)),
        h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${Math.max(1, v * 100)}%` })),
        h('span', { class: 'pd-pct' }, fmtPct1(v)),
      )),
    ) : null,
  );
}

function tiersView(): HTMLElement {
  const lk = lookups();
  const sig = statsSigNow();
  const entry = read('ms.itemList');
  const data = staleEntry(entry);
  const side = data?.setStart ? null : deltaSide('item');
  const trend = !!side?.pair;
  const sort: ItemSort = ui.sort === 'velocity' && !trend ? 'avg' : ui.sort;
  const sortMenu: ExtraMenu = {
    id: 'isort', title: t('filter.sort'), label: `${t('filter.sort')}: ${t(SORT_LABEL[sort])}`,
    options: [...SORTS, ...(trend ? ['velocity' as const] : [])].map(s => ({ value: s, label: t(SORT_LABEL[s]) })),
    current: sort, onPick: v => { ui.sort = v as ItemSort; },
  };
  const deltaOf = (id: string): number | null => {
    const d = rowDelta(side, id);
    return d?.kind === 'value' ? d.d : null;
  };
  const rows = data ? itemTierRows(filterItems(data.items, ui.kinds, ui.query, lk), sort, trend ? deltaOf : undefined) : [];
  const picked = ui.item ? data?.items.find(r => r.id === ui.item) ?? null : null;
  const input = h('input', { class: 'search', type: 'search', 'data-keep': 'items', placeholder: t('items.search'), value: ui.query });
  // Suche zeichnet neu (die Reihen haengen an der Suche); der Fokus bleibt ueber data-keep.
  input.addEventListener('input', () => { ui.query = input.value; rerender(); });
  const stale = !!data && entry?.sig !== sig;
  return h('div', { class: 'panel' },
    filterBar(rerender, { wide: true, basic: true, menus: [sortMenu] }),
    h('div', { class: 'toolbar' }, input),
    kindButtons(),
    !data || (stale && loadState('itemList')?.failed === sig) ? listFallback('itemList', sig) : null,
    data ? h('div', { class: picked ? 'items-grid with-detail' : 'items-grid' },
      h('div', { class: stale ? 'tier-rows stale' : 'tier-rows' },
        rows.length ? rows.map(row => {
          const rated = row.tier != null;
          const k = row.tier ? row.tier.toLowerCase().replace('+', 'plus') : 'none';
          return h('div', { class: rated ? `tier-row rated tr-${k}` : 'tier-row' },
            h('div', { class: `tier-row-letter tl-${k}` }, row.tier === 'S+' || row.tier === 'S' ? h('small', {}, '✦') : null, row.tier ?? '—'),
            h('div', { class: 'tier-row-items' }, row.items.map(r => tile(r, lk, rated, trend ? deltaOf(r.id) : null))),
            h('div', { class: 'tier-row-count muted' }, row.items.length === 1 ? t('items.countOne') : t('items.countN', { n: row.items.length })),
          );
        }) : h('div', { class: 'empty' }, '—'),
      ),
      picked ? detailPanel(picked, lk) : null,
    ) : null,
  );
}

function recipesView(): HTMLElement {
  const lk = lookups();
  const pin = read('ms.pin');
  const own = pin ? compRecipes(pin, lk) : [];
  return h('div', { class: 'panel' },
    pin && own.length ? h('div', { class: 'card' },
      h('h3', {}, t('tools.recipes'), ' · ', pin.name),
      h('div', { class: 'recipes' }, own.map(r => recipeRow(r.item, r.parts, lk))),
    ) : null,
    h('div', { class: 'card' },
      groupRecipes(lk).flatMap(g => [
        h('div', { class: 'recipe-group muted' }, t(`recipes.${g.kind}`)),
        h('div', { class: 'recipes grid' }, g.recipes.map(r => recipeRow(r.item, r.parts, lk))),
      ]),
    ),
  );
}

function oddsView(): HTMLElement {
  const lk = lookups();
  const pin = read('ms.pin');
  const levels = Object.keys(lk?.shopOdds ?? {}).map(Number).sort((a, b) => a - b);
  const odds = lk?.shopOdds[ui.level];
  // Levelplan wie ueberall: MetaTFT-Plan aus dem Detail der angehefteten Comp.
  const pd = read('ms.pinDetail');
  const plan = pin ? compLevelling(pin, pd && pd.key === pin.key ? pd.data : null) : null;
  return h('div', { class: 'card' },
    h('div', { class: 'level-pick' }, levels.map(l =>
      h('button', { class: l === ui.level ? 'chip active' : 'chip', onclick: () => { ui.level = l; rerender(); } }, String(l)),
    )),
    odds ? h('table', { class: 'odds' },
      h('tr', {}, h('th', {}, t('tools.cost')), [1, 2, 3, 4, 5].map(c => h('th', { class: `c${c}` }, String(c)))),
      h('tr', {}, h('th', {}, t('tools.odds')), odds.map((p, i) => h('td', { class: `c${i + 1}` }, `${p}%`))),
      h('tr', {}, h('th', {}, t('tools.copies')), [1, 2, 3, 4, 5].map(c => h('td', {}, lk?.bagSize[c] != null ? String(lk.bagSize[c]) : '—'))),
    ) : null,
    plan && pin ? h('p', { class: 'plan', style: 'margin-top:12px' },
      pin.name, ': ', levellingText(plan),
    ) : null,
  );
}

export function itemsTab(): HTMLElement {
  const views: Array<[View, string]> = [['tiers', t('items.tierList')], ['recipes', t('tools.recipes')], ['odds', t('tools.odds')]];
  return h('section', { class: 'panel' },
    h('div', { class: 'seg-tabs', role: 'tablist' }, views.map(([v, label]) =>
      h('button', { class: v === ui.view ? 'seg-tab active' : 'seg-tab', type: 'button', role: 'tab', onclick: () => { ui.view = v; rerender(); } }, label),
    )),
    ui.view === 'recipes' ? recipesView() : ui.view === 'odds' ? oddsView() : tiersView(),
  );
}

// Reiter Unlocks (ab 0.10) wie /tft/unlocks: Unlock-Units in der Reihenfolge des
// Servers mit Mindeststufe, Bedingungen (lookups v2, App-Sprache), Werten ueber
// alle Formen und bis zu drei Comps je Unit. Filter: Kosten und Synergie.
import type { CompanionLookups, CompanionUnlockRow } from '../../../../../app/lib/companion-types.ts';
import { read } from '../../lib/store.ts';
import { t, lang } from '../../lib/i18n.ts';
import { filterBar } from '../../lib/filter-bar.ts';
import { unitLabel } from '../../lib/stats-view.ts';
import { h, unitIcon, fmtAvg, fmtPct1 } from '../../lib/dom.ts';
import { go, lookups, comps, rerender, staleEntry, loadState, listFallback, statsSigNow } from './ctx.ts';
import { traitMenu } from './units.ts';

const ui = { cost: 0, trait: null as string | null };

function compsCell(id: string): HTMLElement {
  const keys = read('ms.compList')?.data?.unlockComps?.[id] ?? [];
  const byKey = new Map(comps().map(c => [c.key, c]));
  const list = keys.map(k => byKey.get(k)).filter(c => !!c).slice(0, 3);
  if (!list.length) return h('span', { class: 'muted' }, '—');
  return h('div', { class: 'unl-comps' }, list.map(c => h('button', {
    class: 'link-btn', type: 'button', onclick: (e: Event) => { e.stopPropagation(); go('comps', { compKey: c.key }); },
  }, h('span', {}, c.name), ' ', h('span', { class: 'muted' }, fmtAvg(c.avg)))));
}

function row(u: CompanionUnlockRow, lk: CompanionLookups | null): HTMLElement {
  const info = lk?.unlocks?.[u.id];
  const none = u.games <= 0;
  return h('tr', { class: 'click', onclick: () => go('units', { unitId: u.id }) },
    h('td', { class: 'c-icon' }, unitIcon(u.id, lk, { size: 'md', lock: true })),
    h('td', { class: 'c-name' },
      h('div', { class: 'uname' }, unitLabel(u.id, u.twin, lk)),
      info?.level != null ? h('span', { class: 'lvl-pill' }, t('unit.levelN', { n: info.level })) : null,
    ),
    h('td', { class: 'unl-cond' }, info?.texts.length ? info.texts.map(x => h('div', {}, x)) : h('span', { class: 'muted' }, '—')),
    h('td', { class: 'c-num strong' }, none ? '—' : fmtAvg(u.avg)),
    h('td', { class: 'c-num' }, none ? '—' : fmtPct1(u.top4)),
    h('td', { class: 'c-num' }, none ? '—' : fmtPct1(u.pick)),
    h('td', { class: 'c-num muted' }, none ? '—' : u.games.toLocaleString(lang())),
    h('td', { class: 'c-left' }, compsCell(u.id)),
  );
}

export function unlocksTab(): HTMLElement {
  const lk = lookups();
  const sig = statsSigNow();
  const entry = read('ms.unitList');
  const data = staleEntry(entry);
  const all = data?.unlocks ?? [];
  const traitIds = [...new Set(all.flatMap(u => lk?.unlocks?.[u.id]?.keys ?? []))].filter(id => lk?.traits[id]);
  const costs = [...new Set(all.map(u => u.cost))].sort((a, b) => a - b);
  const rows = all.filter(u => (!ui.cost || u.cost === ui.cost) && (!ui.trait || (lk?.unlocks?.[u.id]?.keys ?? []).includes(ui.trait)));
  const stale = !!data && entry?.sig !== sig;
  return h('section', { class: 'panel' },
    filterBar(rerender, { wide: true, basic: true, menus: [traitMenu(all, lk, ui.trait, v => { ui.trait = v; }, traitIds)] }),
    h('div', { class: 'chips' },
      [0, ...costs].map(c => h('button', {
        class: c === ui.cost ? 'chip active' : 'chip', type: 'button', onclick: () => { ui.cost = c; rerender(); },
      }, c === 0 ? t('common.all') : t('units.cost', { n: c }))),
    ),
    !data || (stale && loadState('unitList')?.failed === sig) ? listFallback('unitList', sig) : null,
    data ? h('div', { class: stale ? 'card flush stale' : 'card flush' },
      h('table', { class: 'table slist unl' },
        h('thead', {}, h('tr', {},
          h('th', {}, ''), h('th', { class: 'c-left' }, t('col.champion')), h('th', { class: 'c-left' }, t('unl.condition')),
          h('th', { class: 'c-num' }, t('comps.avg')), h('th', { class: 'c-num' }, t('comps.top4')),
          h('th', { class: 'c-num' }, t('comps.pick')), h('th', { class: 'c-num' }, t('comps.games')), h('th', { class: 'c-left' }, t('tab.comps')),
        )),
        h('tbody', {}, rows.length ? rows.map(u => row(u, lk)) : h('tr', {}, h('td', { colspan: 8, class: 'empty' }, '—'))),
      ),
    ) : null,
  );
}

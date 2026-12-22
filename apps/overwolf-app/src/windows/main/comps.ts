// Reiter Comps: Liste wie /tft/comps (ab 0.9 mit Filterleiste, lib/comp-list.ts)
// mit zwei Aufklapp-Bereichen je Comp (Positioning wie auf der Homepage, Early
// Game), Klick auf Details oeffnet die Detailansicht mit Aufstellung, Items je
// Traeger, Stufenplan und Matchups (Matchups erst beim Oeffnen geladen).
import type { CompanionComp, CompanionCompDetail, CompanionCompsVsResponse, CompanionLookups } from '../../../../../app/lib/companion-types.ts';
import { read, write } from '../../lib/store.ts';
import { t, lang } from '../../lib/i18n.ts';
import { loadCompDetail, loadCompVs, siteUrl } from '../../lib/api.ts';
import { openExternal, tellBackground } from '../../lib/ow.ts';
import { visibleComps, pinFrom, filterSig } from '../../lib/comp-list.ts';
import { filterBar } from '../../lib/filter-bar.ts';
import { compLevelling, positioningView } from '../../lib/plan.ts';
import { boardView } from '../../lib/board-view.ts';
import { compDelta } from '../../lib/stats-view.ts';
import { atlasTileRows, dayTileDeltas, type TileDelta } from '../../lib/stats-rows.ts';
import type { AtlasGroup } from '../../../../../app/lib/tft-atlas-core.ts';
import { h, clear, unitIcon, itemIcon, tierBadge, fmtAvg, fmtPct, compUnits, levelTabs, levellingText, costClass, LOCK_ICON } from '../../lib/dom.ts';
import { nav, go, lookups, comps, backBtn, fetchSlot, slotFallback, itemName, rerender, dayTiles, deltaSide } from './ctx.ts';
import { earlyPanel } from './early.ts';

type PanelKind = 'pos' | 'early';
// open: der eine aufgeklappte Bereich der Liste (auch in der Detailansicht
// derselben Comp offen). Liegt im Modul, damit Neuzeichnen und Suche ihn
// nicht schliessen.
export const listState = {
  query: '',
  open: null as { key: string; kind: PanelKind } | null,
};
// Gewaehlte Stufe der Aufstellung (Detailansicht) und des Positioning-Bereichs
// (Liste); 0 = noch nicht gewaehlt, dann der Startreiter. Springt beim
// Wechsel der Comp zurueck.
const boardUi = { key: '', level: 0 };
const posUi = { key: '', level: 0 };

export function recipeRow(item: string, parts: [string, string], lk: CompanionLookups | null, size: 'sm' | 'xs' = 'sm'): HTMLElement {
  return h('div', { class: 'recipe', title: itemName(item, lk) },
    itemIcon(parts[0], lk, size), h('span', { class: 'op' }, '+'), itemIcon(parts[1], lk, size),
    h('span', { class: 'op' }, '='), itemIcon(item, lk, size === 'xs' ? 'sm' : 'md'),
  );
}

export function statLine(s: { avg: number | null; top4: number | null; win: number | null; games: number }): HTMLElement {
  return h('div', { class: 'stat-line' },
    h('span', {}, h('b', {}, fmtAvg(s.avg)), ' ', t('comps.avg')),
    h('span', {}, h('b', {}, fmtPct(s.top4)), ' ', t('comps.top4')),
    h('span', {}, h('b', {}, fmtPct(s.win)), ' ', t('comps.win')),
    h('span', {}, h('b', {}, s.games.toLocaleString(lang())), ' ', t('comps.games')),
  );
}

function pinBtn(c: CompanionComp, pinnedKey: string | null): HTMLElement {
  const pinned = c.key === pinnedKey;
  const set = read('ms.compList')?.data?.set ?? null;
  return h('button', { class: pinned ? 'btn primary' : 'btn', onclick: () => write('ms.pin', pinned ? null : pinFrom(c, set, c.slug)) }, pinned ? t('comps.unpin') : t('comps.pin'));
}

const isOpen = (c: CompanionComp, kind: PanelKind) => listState.open?.key === c.key && listState.open.kind === kind;

// Auf- und Zuklappen ohne go(): go() springt an den Listenanfang. Einmal in
// Sicht scrollen, nur beim Klick, nie beim Neuzeichnen durch ankommende Daten.
function togglePanel(c: CompanionComp, kind: PanelKind): void {
  listState.open = isOpen(c, kind) ? null : { key: c.key, kind };
  rerender();
  if (listState.open) document.getElementById('comp-open')?.scrollIntoView({ block: 'nearest' });
}

function panelToggle(c: CompanionComp, kind: PanelKind, label: string): HTMLElement {
  const open = isOpen(c, kind);
  const btn = h('button', { class: open ? 'btn toggle open' : 'btn toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', onclick: () => togglePanel(c, kind) },
    label, h('span', { class: 'caret' }, open ? '▴' : '▾'));
  // Vorladen nach 150 ms Zeigen wie auf der Homepage; ein Abruf fuer beide Bereiche.
  let timer: ReturnType<typeof setTimeout> | null = null;
  btn.addEventListener('pointerenter', () => { timer = setTimeout(() => compDetailSlot(c, true), 150); });
  btn.addEventListener('pointerleave', () => { if (timer) clearTimeout(timer); timer = null; });
  return btn;
}

// Positioning wie auf der Homepage (CompBoardPanel): Reiter Stufe 7-9 mit
// Anteil, Brett mit Namen, Levelplan und Stufen-Zeitpunkte. Beim Laden ein
// leeres Brett in voller Groesse, damit nichts springt.
function positioningPanel(c: CompanionComp): HTMLElement {
  const lk = lookups();
  const slot = compDetailSlot(c);
  if (slot.state === 'error') return h('div', { class: 'comp-panel' }, slotFallback(detailSlotKey(c), slot));
  const d = slot.state === 'ok' ? slot.data : null;
  if (posUi.key !== c.key) { posUi.key = c.key; posUi.level = 0; }
  const v = positioningView(c, d, posUi.level);
  const timing = d ? d.positioning?.levelTiming ?? d.levelTiming : [];
  return h('div', { class: 'comp-panel pos' },
    h('h3', {}, t('comps.board')),
    v.levels.length ? levelTabs(v.levels, v.level, v.share, l => { posUi.level = l; rerender(); }) : null,
    !d ? boardView([], lk, 'md', { pulse: true })
      : v.board.length ? boardView(v.board.map(b => ({ cell: b.cell, unit: b.unit })), lk, 'md', { names: true })
        : h('div', { class: 'empty' }, '—'),
    d ? h('div', { class: 'pos-plan' }, h('span', { class: 'muted' }, t('tools.levelPlan'), ': '), h('b', {}, levellingText(compLevelling(c, d)))) : null,
    timing.length ? h('div', { class: 'timing' }, timing.map(x => h('span', {}, `${t('tools.level')} ${x.level} · ${x.stage}`))) : null,
  );
}

function openPanel(c: CompanionComp): HTMLElement | null {
  if (isOpen(c, 'pos')) return h('div', { id: 'comp-open' }, positioningPanel(c));
  if (isOpen(c, 'early') && c.hasEarly) return h('div', { id: 'comp-open' }, earlyPanel(c));
  return null;
}

function compRow(c: CompanionComp, lk: CompanionLookups | null, pinnedKey: string | null, delta: HTMLElement | null = null): HTMLElement {
  return h('article', { class: c.key === pinnedKey ? 'comp pinned' : 'comp' },
    h('div', { class: 'comp-head' },
      tierBadge(c.tier),
      h('div', { class: 'comp-name' }, c.name),
      h('div', { class: 'comp-stats' },
        delta,
        h('span', {}, h('b', {}, fmtAvg(c.avg)), ' ', t('comps.avg')),
        h('span', {}, h('b', {}, fmtPct(c.top4)), ' ', t('comps.top4')),
        h('span', {}, h('b', {}, fmtPct(c.win)), ' ', t('comps.win')),
        h('span', { class: 'muted' }, c.games.toLocaleString(lang()), ' ', t('comps.games')),
        c.pick != null ? h('span', { class: 'muted' }, `${(c.pick * 100).toFixed(2)}%`, ' ', t('comps.pick')) : null,
      ),
      h('div', { class: 'comp-actions' },
        h('button', { class: 'btn', onclick: () => go('comps', { compKey: c.key }) }, t('comps.details')),
        pinBtn(c, pinnedKey),
      ),
    ),
    // Aufklapp-Knoepfe rechts neben den Units; reicht der Platz nicht, rutschen
    // sie in eine eigene Zeile.
    h('div', { class: 'comp-body' },
      compUnits(c, lk),
      h('div', { class: 'comp-toggles' },
        panelToggle(c, 'pos', t('comps.board')),
        c.hasEarly ? panelToggle(c, 'early', t('tab.early')) : null,
      ),
    ),
    openPanel(c),
  );
}

// Liste zum aktuellen Filter (nicht die alte, waehrend die neue laedt).
function currentList() {
  const cl = read('ms.compList');
  const sig = filterSig(read('ms.compFilter'));
  return { cl, data: cl?.data && cl.sig === sig ? cl.data : null, sig };
}

// Ansicht des Reiters: Uebersicht (Kacheln) wie die Seite zuerst (F3), dann Liste.
export const viewState = { mode: 'overview' as 'overview' | 'list', group: 'cost' as AtlasGroup };

// Δ zum Vorpatch je Comp der Liste; null = kein Paar oder zu wenig Spiele.
function deltaOfComps(): ((c: CompanionComp) => number | null) | undefined {
  const side = deltaSide('comp');
  return side?.pair ? c => compDelta(side, c) : undefined;
}

function modeTabs(): HTMLElement {
  return h('div', { class: 'seg-tabs', role: 'tablist' },
    (['overview', 'list'] as const).map(m => h('button', {
      class: viewState.mode === m ? 'seg-tab active' : 'seg-tab', type: 'button', role: 'tab', 'aria-selected': viewState.mode === m ? 'true' : 'false',
      onclick: () => { viewState.mode = m; rerender(); },
    }, t(m === 'overview' ? 'comps.overview' : 'comps.list'))));
}

function deltaChip(d: number | null): HTMLElement | null {
  if (d == null) return null;
  const r = Number(d.toFixed(2));
  if (r === 0) return null;
  return h('span', { class: r < 0 ? 'delta up' : 'delta down', title: t('delta.title') }, `${r < 0 ? '▲' : '▼'} ${Math.abs(r).toFixed(2)}`);
}

function listView(): HTMLElement {
  const lk = lookups();
  const pin = read('ms.pin');
  const { data } = currentList();
  const deltaOf = deltaOfComps();
  const input = h('input', { class: 'search', type: 'search', 'data-keep': 'comps', placeholder: t('comps.search'), value: listState.query });
  const renderList = () => visibleComps(data, read('ms.compFilter'), listState.query, lk, deltaOf).map(c => compRow(c, lk, pin?.key ?? null, deltaOf ? deltaChip(deltaOf(c)) : null));
  input.addEventListener('input', () => {
    listState.query = input.value;
    const body = document.getElementById('comp-list');
    if (body) clear(body, renderList());
  });
  const rows = renderList();
  return h('section', { class: 'panel' },
    filterBar(rerender, { wide: true, trend: !!deltaOf, lead: [modeTabs()] }),
    h('div', { class: 'toolbar' }, input),
    rows.length === 0 ? compsEmpty() : null,
    h('div', { id: 'comp-list', class: 'comp-list' }, rows),
  );
}

// Kachel wie die Seite (AtlasClient): Sechseck in der Kostenfarbe des Carrys,
// Ø unten rechts, Δ oben links, Name darunter; Klick oeffnet die Comp.
function compTile(c: CompanionComp, lk: CompanionLookups | null, d: TileDelta | null): HTMLElement {
  const lead = c.carries[0] ?? c.units[0]?.id ?? '';
  const ch = lk?.champions[lead];
  const r = d?.shown ?? 0;
  return h('button', { class: 'atlas-tile', type: 'button', title: c.name, onclick: () => go('comps', { compKey: c.key }) },
    h('span', { class: `hex ${costClass(ch?.cost)}` }, h('span', { class: 'hex-in' }, ch?.icon ? h('img', { src: ch.icon, alt: '', loading: 'lazy' }) : null)),
    ch?.lock ? h('img', { class: 'tile-lock', src: LOCK_ICON, alt: '' }) : null,
    c.avg != null ? h('span', { class: 'tile-avg' }, c.avg.toFixed(2)) : null,
    r !== 0 ? h('span', { class: `tile-delta ${r < 0 ? 'up' : 'down'}${d?.strong ? '' : ' weak'}` }, r < 0 ? '▲' : '▼') : null,
    h('span', { class: 'tile-name' }, c.name),
  );
}

const COST_PLAN: Record<number, Parameters<typeof t>[0]> = { 5: 'comps.fast9', 4: 'comps.fast8', 3: 'comps.reroll', 2: 'comps.reroll', 1: 'comps.reroll' };

function overviewView(): HTMLElement {
  const lk = lookups();
  const { data } = currentList();
  const f = read('ms.compFilter');
  // Tages-Pfeile wie die Uebersicht der Website (User 22.12.2026); „Trending“
  // sortiert hier danach, in der Liste weiter nach dem Vorpatch.
  const tileDelta = dayTileDeltas(dayTiles(), data?.filters.dataEnd, f.days, visibleComps(data, f, '', lk));
  const shown = visibleComps(data, f, '', lk, tileDelta ? c => tileDelta(c)?.d ?? null : undefined);
  const rows = data ? atlasTileRows(shown, data, viewState.group) : [];
  const groupTabs = h('div', { class: 'seg-tabs small', role: 'tablist' },
    (['cost', 'tier'] as const).map(g => h('button', {
      class: viewState.group === g ? 'seg-tab active' : 'seg-tab', type: 'button', role: 'tab', 'aria-selected': viewState.group === g ? 'true' : 'false',
      onclick: () => { viewState.group = g; rerender(); },
    }, t(g === 'cost' ? 'comps.byCost' : 'comps.byTier'))));
  return h('section', { class: 'panel' },
    filterBar(rerender, { wide: true, trend: !!tileDelta, lead: [modeTabs(), groupTabs] }),
    rows.length === 0 ? compsEmpty() : null,
    h('div', { class: 'atlas' }, rows.map(row => h('div', { class: 'atlas-row' },
      row.kind === 'cost'
        ? h('div', { class: 'atlas-label' },
          h('span', { class: `atlas-cost ${costClass(row.cost)}` }, String(row.cost)),
          h('span', { class: 'atlas-sub' }, t('comps.costN', { n: row.cost }), h('br', {}), t(COST_PLAN[row.cost] ?? 'comps.reroll')))
        : h('div', { class: 'atlas-label' }, h('span', { class: `atlas-letter tl-${row.tier ? row.tier.toLowerCase().replace('+', 'plus') : 'none'}` }, row.tier ?? '—')),
      h('div', { class: 'atlas-tiles' }, row.items.map(c => compTile(c, lk, tileDelta ? tileDelta(c) : null))),
    ))),
  );
}

// Keine Comps: laedt noch, Abruf fehlgeschlagen oder nichts passt zum Filter
// (dann nicht ewig drehen). Laden macht immer das Hintergrundfenster.
export function compsEmpty(): HTMLElement {
  const { data, sig } = currentList();
  if (data) return h('div', { class: 'empty' }, '—');
  if (read('ms.loadState').compList?.failed === sig) {
    return h('div', { class: 'empty' }, t('common.offline'), ' ', h('button', { class: 'btn', onclick: () => tellBackground('refresh') }, t('common.retry')));
  }
  return h('div', { class: 'spinner' });
}

// Die MetaTFT-Comp der Liste gehoert zum Schluessel: wechselt sie (neue
// Generation), ist es ein anderes Detail. Ebenso die Filter (ab 0.9).
export function detailSlotKey(c: CompanionComp): string {
  return `comp|${filterSig(read('ms.compFilter'))}|${c.slug}|${c.guideId ?? 'none'}`;
}

export function compDetailSlot(c: CompanionComp, quiet = false) {
  const filter = read('ms.compFilter');
  return fetchSlot<CompanionCompDetail>(detailSlotKey(c),
    () => loadCompDetail(c.slug, c.units.map(u => u.id), [...new Set([...c.carries, ...c.itemCarriers])], c.guideId ?? null, filter),
    { quiet });
}

// Matchups zur Liste: ein Abruf je Filter, erst wenn eine Comp offen ist.
function vsSlot() {
  const filter = read('ms.compFilter');
  return fetchSlot<CompanionCompsVsResponse>(`vs|${filterSig(filter)}`, () => loadCompVs(filter));
}

// Aufstellung mit den Items und 3-Sternen der Comp-Liste; ohne Felder vom
// Server die schlichte Unit-Reihe. `board` ersetzt die Gesamt-Aufstellung
// (Brett einer Spielerstufe).
export function compBoard(c: CompanionComp, d: CompanionCompDetail | null, lk: CompanionLookups | null, size: 'md' | 'sm' = 'md', board = d?.board ?? []): HTMLElement {
  if (!d || board.length === 0) return compUnits(c, lk, size);
  const byId = new Map(c.units.map(u => [u.id, u]));
  return boardView(board.map(b => ({
    cell: b.cell, unit: b.unit,
    star: byId.get(b.unit)?.star3 ? 3 : undefined,
    items: byId.get(b.unit)?.items,
  })), lk, size);
}

function matchupList(c: CompanionComp, strong: boolean, lk: CompanionLookups | null): HTMLElement | null {
  const byKey = new Map(comps().map(x => [x.key, x]));
  const vs = vsSlot();
  const rows = Object.entries((vs.state === 'ok' ? vs.data.vs[c.key] : c.vs) ?? {})
    .filter(([k, v]) => byKey.has(k) && k !== c.key && (strong ? v[1] > 0.5 : v[1] < 0.5))
    .sort((a, b) => strong ? b[1][1] - a[1][1] : a[1][1] - b[1][1])
    .slice(0, 5);
  if (rows.length === 0) return null;
  return h('div', { class: 'mu-list' },
    h('div', { class: 'recipe-group muted' }, strong ? t('comps.strongVs') : t('comps.weakVs')),
    rows.map(([k, [games, ahead]]) => {
      const o = byKey.get(k)!;
      const face = o.carries[0] ?? o.units[0]?.id;
      return h('div', { class: 'mu', onclick: () => go('comps', { compKey: o.key }) },
        face ? unitIcon(face, lk, { size: 'sm' }) : null,
        tierBadge(o.tier),
        h('span', { class: 'comp-name' }, o.name),
        h('span', { class: strong ? 'good' : 'bad' }, t('comps.ahead', { n: Math.round(ahead * 100) })),
        h('span', { class: 'muted' }, games.toLocaleString(lang()), ' ', t('comps.games')),
      );
    }),
  );
}

function detailView(c: CompanionComp): HTMLElement {
  const lk = lookups();
  const pin = read('ms.pin');
  const slot = compDetailSlot(c);
  const d = slot.state === 'ok' ? slot.data : null;
  // Reiter, Startstufe und Levelplan wie auf der Homepage (positioningView,
  // compLevelling) — dieselbe Regel wie Liste und Overlay.
  if (boardUi.key !== c.key) { boardUi.key = c.key; boardUi.level = 0; }
  const v = positioningView(c, d, boardUi.level);
  const levelling = compLevelling(c, d);
  const timing = d ? d.positioning?.levelTiming ?? d.levelTiming : [];
  const carriers = c.units.filter(u => u.items?.length);
  const strong = matchupList(c, true, lk);
  const weak = matchupList(c, false, lk);

  return h('section', { class: 'panel' },
    h('div', { class: 'detail-head' },
      backBtn(() => go('comps', { compKey: null })),
      tierBadge(c.tier),
      h('div', { class: 'comp-name' }, c.name),
      pinBtn(c, pin?.key ?? null),
      c.hasEarly ? panelToggle(c, 'early', t('tab.early')) : null,
      h('button', { class: 'btn ghost', onclick: () => openExternal(siteUrl(`/tft/comps/${encodeURIComponent(c.slug)}`)) }, t('comps.open')),
    ),
    statLine(c),
    isOpen(c, 'early') && c.hasEarly ? h('div', { id: 'comp-open', class: 'card' }, earlyPanel(c)) : null,
    h('div', { class: 'detail-grid' },
      h('div', { class: 'card' },
        h('h3', {}, t('comps.board')),
        v.levels.length ? levelTabs(v.levels, v.level, v.share, l => { boardUi.level = l; rerender(); }) : null,
        slot.state === 'loading' ? h('div', { class: 'spinner' }) : compBoard(c, d, lk, 'md', v.board),
      ),
      carriers.length ? h('div', { class: 'card' },
        h('h3', {}, t('comps.carriers')),
        carriers.map(u => h('div', { class: 'carrier' },
          unitIcon(u.id, lk, { star3: !!u.star3, size: 'md' }),
          h('div', { class: 'recipes' }, (u.items ?? []).map(it => {
            const r = lk?.items[it]?.recipe;
            return r ? recipeRow(it, r, lk, 'xs') : itemIcon(it, lk, 'md');
          })),
        )),
      ) : null,
    ),
    h('div', { class: 'detail-grid' },
      h('div', { class: 'card' },
        h('h3', {}, t('tools.levelPlan')),
        // Bis das Detail da ist, nicht den eigenen Plan zeigen und dann
        // umspringen (MetaTFT-Plan weicht bei rund der Haelfte der Comps ab).
        slot.state === 'loading' ? h('div', { class: 'spinner' }) : h('p', { class: 'plan' },
          levellingText(levelling),
          c.avgLevel != null ? h('span', { class: 'muted' }, ` · ${t('plan.avgLevel')} ${c.avgLevel.toFixed(1)}`) : null,
        ),
        levelling.kind === 'reroll' && c.reroll?.targets.length
          ? h('div', { class: 'plan-targets' }, h('span', { class: 'muted' }, t('plan.threeStar')), c.reroll.targets.map(id => unitIcon(id, lk, { star3: true, size: 'sm' })))
          : null,
        timing.length ? h('div', {},
          h('div', { class: 'recipe-group muted' }, t('comps.reach')),
          h('div', { class: 'timing' }, timing.map(x => h('span', {}, `${t('tools.level')} ${x.level} · ${x.stage}`))),
        ) : null,
        d?.levels.length ? h('div', {},
          h('div', { class: 'recipe-group muted' }, t('comps.endLevel')),
          h('table', { class: 'table' },
            h('tr', {}, h('th', {}, t('tools.level')), h('th', {}, t('comps.share')), h('th', {}, t('comps.avg')), h('th', {}, t('comps.top4')), h('th', {}, t('comps.games'))),
            d.levels.map(l => h('tr', {},
              h('td', {}, String(l.level)), h('td', {}, fmtPct(l.share)), h('td', {}, fmtAvg(l.avg)), h('td', {}, fmtPct(l.top4)),
              h('td', {}, l.games.toLocaleString(lang())),
            )),
          ),
        ) : null,
      ),
      strong || weak ? h('div', { class: 'card' }, h('h3', {}, t('comps.matchups')), strong, weak) : null,
    ),
    slot.state === 'error' ? slotFallback(detailSlotKey(c), slot) : null,
  );
}

export function compsTab(): HTMLElement {
  const c = nav.compKey ? comps().find(x => x.key === nav.compKey) : null;
  return c ? detailView(c) : viewState.mode === 'overview' ? overviewView() : listView();
}

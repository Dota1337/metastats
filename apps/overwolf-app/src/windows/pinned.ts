// Overlay der angehefteten Comp: Aufstellung je Spielerstufe (Umschalter),
// Rezepte, Shop-Chancen auf der aktuellen Stufe und Stufenplan.
//
// Ohne angeheftete Comp (oder nach ⇄) zeigt es ab 0.9 die Comp-Liste wie
// /tft/comps: Filterleiste, Liste zum Scrollen mit dem Mausrad, Suche nach
// Comps und Units (lib/comp-list.ts). Keine Vorschlaege nach dem eigenen Brett
// mehr. Ein Klick ins Suchfeld holt die Tastatur ins Overlay, Escape gibt sie ab.
// × blendet das Overlay fuer diese Partie aus, die Comp bleibt angeheftet.
// Liest nur aus dem gemeinsamen Speicher.
import '../styles/app.css';
import { read, write, subscribe, patchSettings } from '../lib/store.ts';
import { t, lang } from '../lib/i18n.ts';
import { boot } from '../lib/boot.ts';
import { makeDraggable, fitSelf, tellBackground, requestOverlayFocus } from '../lib/ow.ts';
import { compLevelling, positioningView, compRecipes } from '../lib/plan.ts';
import { visibleComps, pinFrom, filterSig } from '../lib/comp-list.ts';
import { filterBar, closeFilterMenu } from '../lib/filter-bar.ts';
import { h, clear, unitIcon, itemIcon, compUnits, tierBadge, levelTabs, levellingText, fmtAvg, fmtPct } from '../lib/dom.ts';
import { boardView } from '../lib/board-view.ts';
import type { CompanionComp } from '../../../../app/lib/companion-types.ts';

const root = document.getElementById('app')!;
const WIDTH = 340;
const PICKER_WIDTH = 380;
// Eingeklappte Auswahl (nur die Suchleiste): 2 cm schmaler als aufgeklappt, User 05.12.2026
// („nur die Leiste für das Drop-down … 2 cm kleiner"; 1920 px auf 54 cm = 71 px).
const PICKER_BAR_WIDTH = 310;

// Fensterhoehe folgt dem Inhalt, damit unter dem Overlay nichts Klicks schluckt.
function fit(): void {
  const el = root.firstElementChild as HTMLElement | null;
  const w = el?.classList.contains('picker') ? (read('ms.settings').collapsed ? PICKER_BAR_WIDTH : PICKER_WIDTH) : WIDTH;
  if (el) fitSelf(w, el.getBoundingClientRect().bottom + 2);
  else fitSelf(w, 1);
}

function collapseBtn(collapsed: boolean): HTMLElement {
  return h('button', { class: 'win-btn', onclick: () => patchSettings({ collapsed: !collapsed }) }, collapsed ? '▾' : '▴');
}

function closeBtn(): HTMLElement {
  return h('button', { class: 'win-btn close', 'aria-label': '×', onclick: () => tellBackground('dismiss', 'pinned') }, '×');
}

// Gewaehlte Stufe der Aufstellung; springt beim Wechsel der Comp auf deren Start-Stufe.
// picking: Auswahl offen, obwohl eine Comp angeheftet ist.
const ui = { key: '', level: 0, picking: false, query: '', listSig: '' };

// ---- Comp-Liste ----------------------------------------------------------
// Suchfeld wird einmal gebaut und bleibt stehen, damit Fokus und Cursor beim
// Tippen und bei neuen Daten erhalten bleiben; Filterleiste und Liste werden
// neu gefuellt.
const search = h('input', { class: 'picker-search', type: 'search', spellcheck: 'false' });
search.addEventListener('mousedown', () => requestOverlayFocus());
search.addEventListener('input', () => { ui.query = search.value; fillList(true); });
search.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (search.value) { search.value = ''; ui.query = ''; fillList(true); return; }
  search.blur();
  if (read('ms.pin')) { ui.picking = false; render(); }
});
const body = h('div', { class: 'picker-body' });
const list = h('div', { class: 'picker-list' });

function pick(c: CompanionComp): void {
  ui.picking = false;
  ui.query = '';
  search.value = '';
  search.blur();
  write('ms.pin', pinFrom(c, read('ms.compList')?.data?.set ?? null, c.slug));
}

// Wert der gewaehlten Sortierung rechts in der Zeile (bei Ø der Ø-Platz).
function sortValue(c: CompanionComp): string {
  switch (read('ms.compFilter').sort) {
    case 'top4': return fmtPct(c.top4);
    case 'win': return fmtPct(c.win);
    case 'pick': return c.pick == null ? '—' : `${(c.pick * 100).toFixed(2)}%`;
    case 'games': return c.games.toLocaleString(lang());
    default: return fmtAvg(c.avg);
  }
}

// resetScroll: neue Auswahl (Filter, Suche) beginnt oben; ein Nachladen
// derselben Liste laesst den Scroll-Stand stehen.
function fillList(resetScroll = false): void {
  const cl = read('ms.compList');
  const filter = read('ms.compFilter');
  const lk = read('ms.lookups')?.data ?? null;
  const sig = `${filterSig(filter)}|${filter.sort}|${JSON.stringify(filter.adv)}|${ui.query}`;
  const top = resetScroll || sig !== ui.listSig ? 0 : list.scrollTop;
  ui.listSig = sig;
  const data = cl?.data && cl.sig === filterSig(filter) ? cl.data : null;
  const rows = visibleComps(data, filter, ui.query, lk);
  // Ab 0.10 steht der Ladezustand in ms.loadState (die Liste wird nur mit Daten geschrieben).
  const ls = read('ms.loadState').compList;
  const loading = !data && ls?.loading != null;
  const failed = !data && ls?.failed === filterSig(filter);
  clear(list, rows.length ? rows.map(c => {
    const targets = new Set(c.reroll?.targets ?? []);
    return h('button', { class: 'picker-row', type: 'button', onclick: () => pick(c) },
      tierBadge(c.tier),
      h('span', { class: 'picker-carries' }, c.carries.map(id => unitIcon(id, lk, { star3: targets.has(id), size: 'xs' }))),
      h('span', { class: 'picker-text' }, h('span', { class: 'picker-name', title: c.name }, c.name)),
      h('span', { class: 'picker-value' }, sortValue(c)),
    );
  }) : [
    failed ? h('div', { class: 'empty' }, t('common.offline'), ' ',
      h('button', { class: 'btn', type: 'button', onclick: () => tellBackground('refresh') }, t('common.retry')))
      : loading || !cl ? h('div', { class: 'spinner' })
        : h('div', { class: 'empty' }, '—'),
  ]);
  list.scrollTop = top;
  fit();
}

function fillBody(): void {
  clear(body, filterBar(() => { fillBody(); }), list);
  fillList();
}

function pickerView(collapsed: boolean): void {
  // Vor dem Bau der Kopfzeile merken: das Umhaengen des Suchfelds nimmt ihm
  // den Fokus, danach Cursor zurueckgeben.
  const focused = document.activeElement === search;
  const [s0, s1] = [search.selectionStart, search.selectionEnd];
  const pin = read('ms.pin');
  // Erst hier: beim Laden des Moduls steht die Sprache noch nicht fest.
  search.placeholder = t('picker.search');
  const head = h('header', { class: 'ov-head' },
    search,
    pin ? h('button', { class: 'win-btn', title: t('picker.switch'), onclick: () => { ui.picking = false; render(); } }, '⇄') : null,
    collapseBtn(collapsed),
    closeBtn(),
  );
  makeDraggable(head);
  clear(root, h('div', { class: 'overlay picker' }, head, collapsed ? null : body));
  if (focused) {
    search.focus();
    if (s0 != null) search.setSelectionRange(s0, s1 ?? s0);
  }
  if (collapsed) fit();
  else fillBody();
}

// ---- angeheftete Comp ----------------------------------------------------
function render(): void {
  const pin = read('ms.pin');
  const lk = read('ms.lookups')?.data ?? null;
  const live = read('ms.live');
  const settings = read('ms.settings');
  const collapsed = settings.collapsed;
  if (!pin || ui.picking) {
    if (!settings.compPicker) { ui.picking = false; clear(root); fit(); return; }
    pickerView(collapsed);
    return;
  }

  const head = h('header', { class: 'ov-head' },
    tierBadge(pin.tier),
    h('div', { class: 'ov-title' }, pin.name),
    settings.compPicker ? h('button', { class: 'win-btn', title: t('picker.switch'), onclick: () => { ui.picking = true; closeFilterMenu(); render(); } }, '⇄') : null,
    collapseBtn(collapsed),
    closeBtn(),
  );
  makeDraggable(head);
  if (collapsed) { clear(root, h('div', { class: 'overlay' }, head)); fit(); return; }

  const recipes = compRecipes(pin, lk);
  const odds = live.level != null ? lk?.shopOdds[live.level] : undefined;
  // Aufstellung und fruehes Board laedt das Hintergrundfenster; ohne sie
  // bleibt es bei der Unit-Reihe.
  const pd = read('ms.pinDetail');
  const detail = pd && pd.key === pin.key ? pd.data : null;
  const byId = new Map(pin.units.map(u => [u.id, u]));
  // Reiter, Startstufe und Levelplan wie auf der Homepage und im Hauptfenster
  // (positioningView, compLevelling). ui.level 0 = noch nicht gewaehlt.
  if (ui.key !== pin.key) { ui.key = pin.key; ui.level = 0; }
  const view = positioningView(pin, detail, ui.level);
  const board = view.board;
  const levelling = compLevelling(pin, detail);
  const early = live.level != null && live.level >= 4 && live.level <= 7 ? detail?.early[String(live.level)]?.[0] : undefined;

  clear(root, h('div', { class: 'overlay' },
    head,
    detail && board.length
      ? h('div', {},
        view.levels.length
          ? levelTabs(view.levels, view.level, view.share, l => { ui.level = l; render(); })
          : h('div', { class: 'ov-label' }, t('overlay.target')),
        boardView(board.map(b => ({ cell: b.cell, unit: b.unit, star: byId.get(b.unit)?.star3 ? 3 : undefined, items: byId.get(b.unit)?.items })), lk, 'sm'),
      )
      : compUnits(pin, lk, 'sm'),
    early ? h('div', { class: 'ov-row' },
      h('span', { class: 'ov-label' }, `${t('tab.early')} · ${t('tools.level')} ${live.level}`),
      h('span', { class: 'units' }, early.units.filter(u => !lk || lk.champions[u]).map(u => unitIcon(u, lk, { size: 'sm' }))),
    ) : null,
    h('div', { class: 'ov-row' },
      h('span', { class: 'ov-label' }, t('tools.levelPlan')),
      h('span', {}, levellingText(levelling)),
      levelling.kind === 'reroll' && pin.reroll?.targets.length
        ? h('span', { class: 'plan-targets' }, pin.reroll.targets.map(id => unitIcon(id, lk, { star3: true, size: 'sm' })))
        : null,
    ),
    odds ? h('div', { class: 'ov-row' },
      h('span', { class: 'ov-label' }, `${t('tools.level')} ${live.level}`),
      h('span', { class: 'odds-inline' }, odds.map((p, i) => h('span', { class: `c${i + 1}` }, `${p}%`))),
    ) : null,
    recipes.length ? h('div', { class: 'recipes compact' }, recipes.map(r =>
      h('div', { class: 'recipe', title: lk?.items[r.item]?.label || lk?.items[r.item]?.name || r.item },
        itemIcon(r.parts[0], lk, 'xs'), h('span', { class: 'op' }, '+'), itemIcon(r.parts[1], lk, 'xs'),
        h('span', { class: 'op' }, '='), itemIcon(r.item, lk, 'sm'),
      ),
    )) : null,
  ));
  fit();
}

const picking = () => !read('ms.pin') || ui.picking;
let lastLevel = read('ms.live').level;
let lastCollapsed = read('ms.settings').collapsed;
let lastPicker = read('ms.settings').compPicker;

void boot(render);
let lastListState = JSON.stringify(read('ms.loadState').compList ?? null);
subscribe(['ms.pin', 'ms.pinDetail', 'ms.lookups', 'ms.compList', 'ms.compFilter', 'ms.live', 'ms.settings', 'ms.loadState'], key => {
  if (key === 'ms.loadState') {
    // Nur der Zustand der Comp-Liste zaehlt hier (andere Listen laden fuer das Hauptfenster).
    const s = JSON.stringify(read('ms.loadState').compList ?? null);
    if (s === lastListState) return;
    lastListState = s;
  }
  if (key === 'ms.compList' || key === 'ms.compFilter' || key === 'ms.loadState') {
    // Filterleiste und Liste nur in der Auswahl; das Suchfeld bleibt stehen.
    if (picking() && !read('ms.settings').collapsed && root.firstElementChild?.classList.contains('picker')) fillBody();
    return;
  }
  if (key === 'ms.live') {
    // Nur die Stufe zaehlt (Chancen, fruehes Brett); in der Auswahl nichts.
    if (picking()) return;
    const l = read('ms.live').level;
    if (l === lastLevel) return;
    lastLevel = l;
  }
  if (key === 'ms.settings') {
    const s = read('ms.settings');
    if (s.collapsed === lastCollapsed && s.compPicker === lastPicker) return;
    lastCollapsed = s.collapsed;
    lastPicker = s.compPicker;
  }
  if (key === 'ms.lookups' && picking()) { fillList(); return; }
  render();
});

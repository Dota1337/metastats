// Hauptfenster: Seitenleiste mit Reitern links, Inhalt in der Mitte, rechts die
// Live-Spalte mit dem eigenen Profil. Die Reiter-Inhalte kommen aus ./main/.
//
// Dasselbe Fenster laeuft als main_overlay ueber dem Spiel (ein Bildschirm,
// Alt+D). Die Comp-Liste (ms.compList) laedt ab 0.9 immer das
// Hintergrundfenster, „Erneut laden“ fragt es per Nachricht. Ab 0.10 laedt es
// auch alle anderen Listen (Units, Items, Tables, What to build, Nachschlage-
// werte); das Fenster meldet nur, was es zeigt (ms.view).
//
// Ab 0.11 unten rechts die Werbung (./main/ad.ts, nur Desktop-Hauptfenster,
// ausserhalb von #app) und in den Einstellungen die Karte „Werbefrei".
import '../styles/app.css';
import { read, subscribe, type StoreKey } from '../lib/store.ts';
import { t } from '../lib/i18n.ts';
import { boot } from '../lib/boot.ts';
import { makeDraggable, minimizeSelf, closeSelf, toggleMaximizeSelf, tellBackground } from '../lib/ow.ts';
import { h, clear } from '../lib/dom.ts';
import { nav, TABS, IS_OVERLAY, setRender, go, syncView, tabEnabled, type Tab } from './main/ctx.ts';
import { compsTab } from './main/comps.ts';
import { unitsTab } from './main/units.ts';
import { unlocksTab } from './main/unlocks.ts';
import { itemsTab } from './main/items.ts';
import { tablesTab } from './main/tables.ts';
import { buildTab } from './main/build.ts';
import { historyTab, onProfileChanged, openPlayer } from './main/history.ts';
import { settingsTab } from './main/settings.ts';
import { ingameTab } from './main/ingame.ts';
import { liveColumn } from './main/live.ts';
import { initAd, syncAd } from './main/ad.ts';

const root = document.getElementById('app')!;

function header(): HTMLElement {
  const bar = h('header', { class: 'titlebar' },
    h('div', { class: 'brand' }, h('img', { src: '../images/IconMouseOver.png', alt: '' }), 'metastats.gg'),
    h('div', { class: 'titlebar-fill' }),
    h('div', { class: 'win-buttons' },
      IS_OVERLAY ? null : h('button', { class: 'win-btn', 'aria-label': '–', onclick: minimizeSelf }, '–'),
      IS_OVERLAY ? null : h('button', { class: 'win-btn', 'aria-label': '□', onclick: toggleMaximizeSelf }, '□'),
      h('button', { class: 'win-btn close', 'aria-label': '×', onclick: closeSelf }, '×'),
    ),
  );
  // Gezogen: der Hintergrund prueft, ob das Fenster jetzt neben dem Spiel liegt.
  makeDraggable(bar, IS_OVERLAY ? undefined : () => tellBackground('main-moved'));
  return bar;
}

const inGame = () => read('ms.live').inTft;

function sidebar(): HTMLElement {
  const btn = (tab: Tab) =>
    // Ein Klick auf den aktiven Reiter fuehrt zurueck zur Liste.
    h('button', { class: tab === nav.tab ? 'side-tab active' : 'side-tab', onclick: () => go(tab, { compKey: null, unitId: null, itemId: null }) },
      tab === 'ingame' ? h('span', { class: 'live-dot' }) : null, t(`tab.${tab}`));
  const tabs = TABS.filter(tab => tab !== 'settings' && (tab !== 'ingame' || inGame()) && tabEnabled(tab));
  return h('nav', { class: 'sidebar' }, tabs.map(btn), h('div', { class: 'sidebar-fill' }), btn('settings'));
}

const openFromLive = (name: string) => { go('history'); void openPlayer(name); };

function body(): HTMLElement {
  switch (nav.tab) {
    case 'ingame': return ingameTab();
    case 'comps': return compsTab();
    case 'units': return unitsTab();
    case 'unlocks': return unlocksTab();
    case 'items': return itemsTab();
    case 'build': return buildTab();
    case 'tables': return tablesTab();
    case 'history': return historyTab();
    default: return settingsTab();
  }
}

function render(): void {
  if (nav.tab === 'ingame' && !inGame()) nav.tab = 'comps';
  // Vom Server abgeschalteter Reiter (lookups features): zurueck zu den Comps.
  if (!tabEnabled(nav.tab)) nav.tab = 'comps';
  syncView();
  const content = body();
  // Scroll-Stand halten, wenn nur nachgeladene Daten neu gezeichnet werden.
  const top = document.querySelector('.content')?.scrollTop ?? 0;
  // Ebenso Fokus und Cursor eines Suchfelds (data-keep), falls Daten waehrend
  // des Tippens ankommen.
  const active = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
  const keep = active?.dataset.keep;
  const sel = active && keep ? [active.selectionStart, active.selectionEnd] as const : null;
  clear(root, header(), h('div', { class: 'shell' },
    sidebar(),
    h('main', { class: 'content' }, content),
    liveColumn(openFromLive),
  ));
  document.querySelector('.content')?.scrollTo(0, top);
  if (keep) {
    const el = root.querySelector<HTMLInputElement>(`input[data-keep="${keep}"]`);
    el?.focus();
    if (el && sel?.[0] != null) el.setSelectionRange(sel[0], sel[1] ?? sel[0]);
  }
  // Reiter (Einstellungen ohne Werbung) und Spalte stehen fest: Werbung abgleichen.
  syncAd();
}

// Nur die Live-Spalte tauschen (sie allein zeigt das Profil); der Inhalt mit
// Eingaben und offenen Auswahlfeldern bleibt stehen.
function swapLive(): void {
  const old = root.querySelector('.live-col');
  const next = liveColumn(openFromLive);
  if (old && next) old.replaceWith(next);
  else if (old) old.remove();
  else if (next) root.querySelector('.shell')?.append(next);
}

// Daten jedes Reiters (ab 0.10): nur neu zeichnen, wenn der sichtbare Reiter sie zeigt.
const TAB_KEYS: Partial<Record<Tab, StoreKey[]>> = {
  comps: ['ms.delta', 'ms.loadState'],
  units: ['ms.unitList', 'ms.unitDetail', 'ms.unitBuilds', 'ms.delta', 'ms.loadState'],
  unlocks: ['ms.unitList', 'ms.loadState'],
  items: ['ms.itemList', 'ms.delta', 'ms.loadState'],
  tables: ['ms.tables', 'ms.loadState'],
  build: ['ms.buildOptions', 'ms.buildAnswer', 'ms.buildData', 'ms.buildState', 'ms.buildBoxes'],
};

// Beginnt eine Partie, springt das Fenster einmal auf „Im Spiel“; endet sie,
// zurueck zu den Comps.
let wasInGame = inGame();
function onLive(): void {
  const now = inGame();
  if (now !== wasInGame) {
    wasInGame = now;
    if (now) go('ingame');
    else if (nav.tab === 'ingame') go('comps');
    else render();
    return;
  }
  // Waehrend der Partie zeichnet nur der Reiter „Im Spiel“ mit.
  if (nav.tab === 'ingame') render();
}

if (IS_OVERLAY) {
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSelf(); });
}

if (inGame()) nav.tab = 'ingame';
setRender(render);
// „Werbung entfernen" unter dem Kasten: zur Karte „Werbefrei" in den Einstellungen.
initAd({
  onLayout: swapLive,
  openSettings: () => { go('settings'); document.querySelector('.adfree')?.scrollIntoView({ block: 'nearest' }); },
});
void boot(render).then(() => render());
// ms.pinDetail: Levelplan der angehefteten Comp (Reiter Items).
const BASE_KEYS: StoreKey[] = ['ms.compList', 'ms.compFilter', 'ms.lookups', 'ms.pin', 'ms.pinDetail', 'ms.settings', 'ms.me', 'ms.profile', 'ms.lobby', 'ms.live'];
const DATA_KEYS = [...new Set(Object.values(TAB_KEYS).flat())] as StoreKey[];
subscribe([...BASE_KEYS, ...DATA_KEYS], key => {
  if (key === 'ms.live') { onLive(); return; }
  if (key === 'ms.profile') { swapLive(); onProfileChanged(); return; }
  if (key === 'ms.lobby' && nav.tab !== 'ingame') return;
  if (DATA_KEYS.includes(key) && !BASE_KEYS.includes(key) && !TAB_KEYS[nav.tab]?.includes(key)) return;
  // Die Einstellungen lesen nur ms.settings und werden nie neu gebaut, sonst
  // schliesst ein offenes Auswahlfeld; den Sprachwechsel zeichnet boot().
  if (nav.tab === 'settings') { if (key === 'ms.lookups') swapLive(); return; }
  render();
});

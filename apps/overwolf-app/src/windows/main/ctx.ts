// Gemeinsamer Zustand der Reiter im Hauptfenster. Jeder Reiter zeichnet sich
// komplett neu ueber rerender(); Daten aus dem Netz landen hier, damit ein
// Reiterwechsel nichts neu laedt.
import type { CompanionComp, CompanionDayTiles, CompanionDeltaSide, CompanionLookups } from '../../../../../app/lib/companion-types.ts';
import { read, write, type DeltaEntity, type LoadName, type LoadState } from '../../lib/store.ts';
import { t } from '../../lib/i18n.ts';
import { h } from '../../lib/dom.ts';
import { tellBackground } from '../../lib/ow.ts';
import { withVariant } from '../../lib/comp-list.ts';
import { deltaSig, statsSig, type StatsFilter } from '../../lib/stats-view.ts';

export type Tab = 'ingame' | 'comps' | 'units' | 'unlocks' | 'items' | 'build' | 'tables' | 'history' | 'settings';
// „Im Spiel“ steht nur waehrend einer TFT-Partie in der Seitenleiste. Early
// Game klappt seit 0.8.1 bei der Comp auf (Reiter Comps). Ab 0.10 die Reiter
// der Website: Units, Unlocks, Items, What to build, Tables.
export const TABS: Tab[] = ['ingame', 'comps', 'units', 'unlocks', 'items', 'build', 'tables', 'history', 'settings'];

// Dasselbe Fenster laeuft auch als main_overlay ueber dem Spiel; dort laedt es
// nie selbst (das Hintergrundfenster haelt ms.compList/ms.lookups aktuell).
export const IS_OVERLAY = document.body.dataset.window === 'main_overlay';

export const nav = {
  tab: 'comps' as Tab,
  compKey: null as string | null,   // offene Comp-Detailansicht
  unitId: null as string | null,
  itemId: null as string | null,    // ab 0.10: gewaehltes Item (Seitenfeld im Reiter Items)
  star: null as number | null,      // ab 0.10: Builds der offenen Unit, Sterne-Wahl (null = alle)
  n: 3 as number | null,            // ab 0.10: Builds, Itemzahl (null = alle, Standard 3 wie die Seite)
};

let renderFn: () => void = () => {};
export function setRender(fn: () => void): void { renderFn = fn; }
export function rerender(): void { renderFn(); }

// Was das Fenster zeigt, fuer das Hintergrundfenster (ms.view): es laedt danach
// die Liste des sichtbaren Reiters. Nur bei Aenderung schreiben.
export function syncView(): void {
  const next = { tab: nav.tab, unitId: nav.tab === 'units' ? nav.unitId : null, star: nav.star, n: nav.n };
  if (JSON.stringify(read('ms.view')) !== JSON.stringify(next)) write('ms.view', next);
}

export function go(tab: Tab, p: Partial<Omit<typeof nav, 'tab'>> = {}): void {
  // Neue Unit: Sterne- und Itemzahl-Wahl wie beim Oeffnen der Seite.
  if ('unitId' in p && p.unitId !== nav.unitId && !('star' in p)) { nav.star = null; nav.n = 3; }
  nav.tab = tab;
  Object.assign(nav, p);
  syncView();
  rerender();
  document.querySelector('.content')?.scrollTo(0, 0);
}

export function lookups(): CompanionLookups | null {
  return read('ms.lookups')?.data ?? null;
}

/** Reiter, die der Server gerade bedient (lookups v2 `features`); ohne Angabe an. */
export function tabEnabled(tab: Tab): boolean {
  const f = lookups()?.features;
  if (!f) return true;
  if (tab === 'units') return f.units !== false;
  if (tab === 'unlocks') return f.unlocks !== false;
  if (tab === 'tables') return f.tables !== false;
  if (tab === 'build') return f.build !== false;
  return true;
}

export function filterNow(): StatsFilter {
  const f = read('ms.compFilter');
  return { bucket: f.bucket, days: f.days, region: f.region };
}

/** Geladene Antwort zum aktuellen Filter, sonst null (nicht die alte waehrend des Ladens). */
export function entryFor<T>(e: { sig: string; data: T } | null | undefined, sig: string): T | null {
  return e && e.sig === sig ? e.data : null;
}

/** Zuletzt geladene Antwort (auch zu einem alten Filter) — bleibt stehen, bis die neue da ist. */
export function staleEntry<T>(e: { data: T } | null | undefined): T | null {
  return e?.data ?? null;
}

export function loadState(name: LoadName): LoadState | null {
  return read('ms.loadState')[name] ?? null;
}

const deltaNow = (entity: DeltaEntity) => entryFor(read('ms.delta')[entity], deltaSig(entity, filterNow()));

/** Δ-Seite einer Art zum aktuellen Filter (Rang, Region); null = noch nicht geladen. */
export const deltaSide = (entity: DeltaEntity): CompanionDeltaSide | null => deltaNow(entity)?.list ?? null;

/** Tageswerte der Comp-Uebersicht zum aktuellen Filter; null = keine oder noch nicht geladen. */
export const dayTiles = (): CompanionDayTiles | null => deltaNow('comp')?.dayTiles ?? null;

/**
 * Ladekreis, Fehler mit „Erneut laden" oder „—" fuer eine Liste des
 * Hintergrunds. sig = Signatur, zu der die Daten passen muessten.
 */
export function listFallback(name: LoadName, sig: string): HTMLElement {
  const s = loadState(name);
  if (s?.failed === sig) {
    return h('div', { class: 'empty' }, t('common.offline'), ' ',
      h('button', { class: 'btn', onclick: () => tellBg('refresh') }, t('common.retry')));
  }
  return h('div', { class: 'spinner' });
}

export const statsSigNow = (): string => statsSig(filterNow());

/** Nachricht an das Hintergrundfenster (Erneut laden: der sichtbare Reiter neu). */
export function tellBg(id: string): void { tellBackground(id); }

// Alle Comps der geladenen Liste (ab 0.9 zum Filter, ms.compList), mit der
// Variante der gewaehlten Sortierung.
export function comps(): CompanionComp[] {
  const sort = read('ms.compFilter').sort;
  return (read('ms.compList')?.data?.comps ?? []).map(c => withVariant(c, sort));
}

export function unitName(id: string, lk: CompanionLookups | null): string {
  // label = Name in der App-Sprache (lookups v=2&lang), name = Englisch fuer die Logik.
  const c = lk?.champions[id];
  return c?.label || c?.name || id.replace(/^(?:TFT\d*|DA)_(?:\d+_)?/, '').replace(/\d+$/, '');
}

export function itemName(id: string, lk: CompanionLookups | null): string {
  const it = lk?.items[id];
  return it?.label || it?.name || id.replace(/^(?:TFT\d*|DA)_(?:Item_|Component_)?/, '');
}

export function backBtn(onclick: () => void): HTMLElement {
  return h('button', { class: 'btn ghost', onclick }, '← ', t('common.back'));
}

// Abruf mit Ladezustand: Ergebnis wird je Schluessel gemerkt, der Reiter
// zeichnet bei Ankunft neu. Fehler bleiben stehen, bis neu versucht wird.
// quiet = Vorladen: bei Ankunft nur neu zeichnen, wenn der Slot inzwischen
// gezeigt wird — sonst ersetzt das Neuzeichnen den Knopf unter der Maus.
type Slot<T> = { state: 'loading' } | { state: 'ok'; data: T } | { state: 'error'; status: number | null };
const slots = new Map<string, Slot<unknown>>();
const quiet = new Set<string>();

export function fetchSlot<T>(key: string, load: () => Promise<T>, opts: { quiet?: boolean } = {}): Slot<T> {
  const s = slots.get(key) as Slot<T> | undefined;
  if (!opts.quiet) quiet.delete(key);
  if (s) return s;
  if (opts.quiet) quiet.add(key);
  slots.set(key, { state: 'loading' });
  const done = () => { if (!quiet.delete(key)) rerender(); };
  load().then(
    data => { slots.set(key, { state: 'ok', data }); done(); },
    e => { slots.set(key, { state: 'error', status: (e as { status?: number }).status ?? null }); done(); },
  );
  return { state: 'loading' };
}

export function retrySlot(key: string): void {
  slots.delete(key);
  rerender();
}

export function slotFallback(key: string, s: Slot<unknown>): HTMLElement {
  if (s.state === 'loading') return h('div', { class: 'spinner' });
  return h('div', { class: 'empty' },
    s.state === 'error' && s.status === 404 ? t('common.noData') : t('common.offline'), ' ',
    h('button', { class: 'btn', onclick: () => retrySlot(key) }, t('common.retry')),
  );
}

export function sortHead(label: string, key: string, current: string, onSort: (k: string) => void): HTMLElement {
  return h('th', { class: key === current ? 'sortable sorted' : 'sortable', onclick: () => onSort(key) }, label, key === current ? ' ▾' : '');
}

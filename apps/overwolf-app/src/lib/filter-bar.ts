// Filterleiste der Comp-Liste wie /tft/comps (ab 0.9): Rang, Zeitraum, Region,
// Sortierung, Kosten, Vorlagen und erweiterte Filter. Fuer das Hauptfenster und
// das Comp-Overlay. Ab 0.10 ohne Patch-Wahl (immer der aktuelle Patch) und als
// schlichte Leiste (Rang, Zeitraum, Region + eigene Auswahlen) fuer die Reiter
// Units, Unlocks, Items und What to build — derselbe Filter gilt ueberall.
//
// Auswahlen klappen IN der Leiste auf (keine <select>, keine schwebenden
// Menues): im Overlay passt die Fenstergroesse dem Inhalt, ein schwebendes
// Menue laege ausserhalb. Jede Wahl schreibt ms.compFilter; die Fenster
// zeichnen danach neu. Die Auswahllisten (Raenge, Regionen) kommen mit der
// Liste vom Server, damit sie zur Seite passen.
import { ADV_DEFAULT, ADV_PRESETS, COST_GROUPS, isAdvActive, sameThresholds, type AdvancedFilters, type CostGroup } from '../../../../app/lib/tft-comp-adv-core.ts';
import { COMPANION_LIST_SORTS, type CompanionCompsResponse } from '../../../../app/lib/companion-types.ts';
import { read, write } from './store.ts';
import { requestOverlayFocus } from './ow.ts';
import { t } from './i18n.ts';
import { h } from './dom.ts';
import { DAY_OPTIONS, normalizeFilter, type CompFilter, type CompSort } from './comp-list.ts';

type Menu = string;
export interface Opt { value: string; label: string }

/** Eigene Auswahl eines Reiters in derselben Leiste (z. B. Sortierung der Items). */
export interface ExtraMenu { id: string; title: string; label: string; options: Opt[]; current: string; onPick: (v: string) => void }

// Offenes Menue je Fenster; ueberlebt das Neuzeichnen.
const ui = { open: null as Menu | null };

const BUCKETS_FALLBACK = ['all', 'challenger', 'grandmaster_plus', 'master_plus', 'diamond_plus', 'emerald_plus', 'platinum_plus', 'gold', 'silver', 'bronze'];
const BUCKET_KEYS: Record<string, Parameters<typeof t>[0]> = {
  all: 'bucket.all', challenger: 'bucket.challenger', grandmaster_plus: 'bucket.grandmaster_plus', master_plus: 'bucket.master_plus',
  diamond_plus: 'bucket.diamond_plus', emerald_plus: 'bucket.emerald_plus', platinum_plus: 'bucket.platinum_plus',
  gold: 'bucket.gold', silver: 'bucket.silver', bronze: 'bucket.bronze',
};
export const SORT_KEYS: Record<CompSort, Parameters<typeof t>[0]> = {
  avg: 'comps.avg', top4: 'comps.top4', win: 'comps.win', pick: 'comps.pick', games: 'comps.games', velocity: 'sort.trending',
};
const COST_KEYS: Record<CostGroup, Parameters<typeof t>[0]> = {
  all: 'cost.all', reroll: 'cost.reroll', mid: 'cost.mid', fast8: 'cost.fast8',
};

function setFilter(patch: Partial<CompFilter>): void {
  const cur = read('ms.compFilter');
  write('ms.compFilter', normalizeFilter({ ...cur, ...patch }));
}

function setAdv(patch: Partial<AdvancedFilters>): void {
  const cur = read('ms.compFilter');
  setFilter({ adv: { ...cur.adv, ...patch } });
}

const toggleMenu = (m: Menu, rerender: () => void) => { ui.open = ui.open === m ? null : m; rerender(); };

// resp = geladene Liste, einmal je Aufbau gelesen (ms.compList ist gross).
type Resp = CompanionCompsResponse | null | undefined;

function bucketOpts(resp: Resp): Opt[] {
  const list = resp?.filterOptions?.buckets ?? BUCKETS_FALLBACK;
  return list.map(b => ({ value: b, label: BUCKET_KEYS[b] ? t(BUCKET_KEYS[b]) : b }));
}

function regionOpts(resp: Resp): Opt[] {
  const list = resp?.filterOptions?.regions ?? [{ value: 'all' }];
  return list.map(r => ({ value: r.value, label: r.label ?? (r.value === 'all' ? t('filter.allRegions') : r.value.toUpperCase()) }));
}

const dayLabel = (n: number) => (n === 1 ? t('filter.dayOne') : t('filter.dayN', { n }));
const dayOpts = (): Opt[] => DAY_OPTIONS.map(n => ({ value: String(n), label: dayLabel(n) }));
const sortOpts = (trend: boolean): Opt[] => [...COMPANION_LIST_SORTS, ...(trend ? ['velocity' as const] : [])].map(s => ({ value: s, label: t(SORT_KEYS[s]) }));

function dropBtn(menu: Menu, title: string, label: string, rerender: () => void): HTMLElement {
  const open = ui.open === menu;
  return h('button', {
    class: open ? 'fb-btn open' : 'fb-btn', type: 'button', title, 'aria-expanded': open ? 'true' : 'false',
    onclick: () => toggleMenu(menu, rerender),
  }, h('span', { class: 'fb-label' }, label), h('span', { class: 'caret' }, open ? '▴' : '▾'));
}

function optionGrid(opts: Opt[], current: string, onPick: (v: string) => void): HTMLElement {
  return h('div', { class: 'fb-grid', role: 'listbox' }, opts.map(o =>
    h('button', {
      class: o.value === current ? 'fb-opt active' : 'fb-opt', type: 'button', role: 'option',
      'aria-selected': o.value === current ? 'true' : 'false', onclick: () => onPick(o.value),
    }, o.label)));
}

// Zahlenfeld der erweiterten Filter. Uebernommen bei Enter oder beim
// Verlassen des Felds — so verliert das Feld beim Tippen nie den Fokus.
function numField(label: string, value: number | null, step: string, onSet: (v: number | null) => void): HTMLElement {
  const input = h('input', { class: 'fb-num', type: 'number', step, min: '0', value: value == null ? '' : String(value) });
  // Im Spiel braucht das Overlay die Tastatur (nur nach Klick).
  input.addEventListener('mousedown', () => requestOverlayFocus());
  const commit = () => {
    const raw = input.value.trim().replace(',', '.');
    const n = raw === '' ? null : Number(raw);
    onSet(n == null || !Number.isFinite(n) ? null : n);
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') commit(); });
  return h('label', { class: 'fb-field' }, h('span', {}, label), input);
}

function advPanel(f: CompFilter): HTMLElement {
  const a = f.adv;
  return h('div', { class: 'fb-adv' },
    h('div', { class: 'fb-fields' },
      numField(t('adv.avgMax'), a.avgPlaceMax, '0.01', v => setAdv({ avgPlaceMax: v })),
      numField(t('adv.top4Min'), a.top4MinPct, '1', v => setAdv({ top4MinPct: v })),
      numField(t('adv.top1Min'), a.top1MinPct, '1', v => setAdv({ top1MinPct: v })),
      numField(t('adv.pickMax'), a.pickMaxPct, '0.01', v => setAdv({ pickMaxPct: v })),
      numField(t('adv.gamesMin'), a.gamesMin, '1', v => setAdv({ gamesMin: v })),
    ),
    h('button', { class: 'fb-reset', type: 'button', onclick: () => setFilter({ adv: { ...ADV_DEFAULT, costGroup: a.costGroup } }) }, t('adv.reset')),
  );
}

// opts.wide = Hauptfenster (eine Zeile, wenn Platz ist); sonst Overlay.
// opts.basic = nur Rang, Zeitraum, Region (+ opts.menus) — Reiter ausser Comps.
// opts.trend = Trending in der Sortierung anbieten (es gibt ein Vergleichspaar).
// opts.lead = Elemente vor den Auswahlen (z. B. Uebersicht/Liste der Comps).
// opts.noDays = ohne Zeitraum (What to build: immer der neueste Patch, Tage zaehlen nicht).
export function filterBar(rerender: () => void, opts: { wide?: boolean; basic?: boolean; trend?: boolean; noDays?: boolean; buckets?: readonly string[]; menus?: ExtraMenu[]; lead?: HTMLElement[] } = {}): HTMLElement {
  const f = read('ms.compFilter');
  const resp = read('ms.compList')?.data;
  // `buckets`: nur diese Raenge anbieten (What to build); ein anderer gemeinsamer Rang zeigt sich als „all".
  const buckets = bucketOpts(resp).filter(o => !opts.buckets || opts.buckets.includes(o.value));
  const bucketNow = !opts.buckets || opts.buckets.includes(f.bucket) ? f.bucket : 'all';
  const regions = regionOpts(resp);
  const labelOf = (list: Opt[], v: string) => list.find(o => o.value === v)?.label ?? v;
  const advCount = [f.adv.avgPlaceMax, f.adv.top4MinPct, f.adv.top1MinPct, f.adv.pickMaxPct, f.adv.gamesMin].filter(v => v != null).length;
  const menus = opts.menus ?? [];
  // Trending ohne Vergleichspaar: wie die Seite nach Ø (die Wahl bleibt gespeichert).
  const sort: CompSort = f.sort === 'velocity' && !opts.trend ? 'avg' : f.sort;

  const menu = (() => {
    const extra = menus.find(m => `x:${m.id}` === ui.open);
    if (extra) return optionGrid(extra.options, extra.current, v => { ui.open = null; extra.onPick(v); rerender(); });
    switch (ui.open) {
      case 'bucket': return optionGrid(buckets, bucketNow, v => { ui.open = null; setFilter({ bucket: v }); });
      case 'days': return optionGrid(dayOpts(), String(f.days), v => { ui.open = null; setFilter({ days: Number(v) }); });
      case 'region': return optionGrid(regions, f.region, v => { ui.open = null; setFilter({ region: v }); });
      case 'sort': return opts.basic ? null : optionGrid(sortOpts(!!opts.trend), sort, v => { ui.open = null; setFilter({ sort: v as CompSort }); });
      case 'adv': return opts.basic ? null : advPanel(f);
      default: return null;
    }
  })();

  const first = h('div', { class: 'fb-row' },
    opts.lead ?? null,
    dropBtn('bucket', t('filter.rank'), labelOf(buckets, bucketNow), rerender),
    opts.noDays ? null : dropBtn('days', t('filter.days'), dayLabel(f.days), rerender),
    dropBtn('region', t('filter.region'), labelOf(regions, f.region), rerender),
    opts.basic ? null : dropBtn('sort', t('filter.sort'), `${t('filter.sort')}: ${t(SORT_KEYS[sort])}`, rerender),
    menus.map(m => dropBtn(`x:${m.id}`, m.title, m.label, rerender)),
  );
  if (opts.basic) return h('div', { class: opts.wide ? 'filter-bar wide' : 'filter-bar' }, first, menu);

  return h('div', { class: opts.wide ? 'filter-bar wide' : 'filter-bar' },
    first,
    h('div', { class: 'fb-row' },
      COST_GROUPS.map(g => h('button', {
        class: f.adv.costGroup === g ? 'fb-chip active' : 'fb-chip', type: 'button', 'aria-pressed': f.adv.costGroup === g ? 'true' : 'false',
        onclick: () => setAdv({ costGroup: g }),
      }, t(COST_KEYS[g]))),
      h('button', {
        class: ui.open === 'adv' || advCount ? 'fb-chip active' : 'fb-chip', type: 'button', 'aria-expanded': ui.open === 'adv' ? 'true' : 'false',
        onclick: () => toggleMenu('adv', rerender),
      }, `${ui.open === 'adv' ? '−' : '+'} ${t('adv.title')}${advCount ? ` (${advCount})` : ''}`),
      ADV_PRESETS.map(p => {
        const on = isAdvActive(f.adv) && sameThresholds(f.adv, p.filters);
        return h('button', {
          class: on ? 'fb-chip preset active' : 'fb-chip preset', type: 'button', 'aria-pressed': on ? 'true' : 'false',
          // Vorlagen behalten die Kosten-Wahl (wie die Seite); zweiter Klick nimmt sie zurueck.
          onclick: () => setFilter({ adv: on ? { ...ADV_DEFAULT, costGroup: f.adv.costGroup } : { ...p.filters, costGroup: f.adv.costGroup } }),
        }, t(`adv.preset.${p.key}`));
      }),
    ),
    menu,
  );
}

export function closeFilterMenu(): boolean {
  if (!ui.open) return false;
  ui.open = null;
  return true;
}

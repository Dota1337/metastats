// Reiter „What to build" (ab 0.10) wie /tft/meta-pulse/what-to-build: Suchleiste
// („Unit und Items"), bis maxBoxes Boxen je Unit mit Stern, Synergie, Itemzahl,
// Item-Sorte, festen Items, Vergleich und Urteil, dazu das Plus-Feld.
// Der Server rechnet alles (build?…); das Fenster haelt nur die Einstellungen
// (ms.buildBoxes, ms.buildAsk), der Hintergrund laedt eine Box nach der anderen.
import type {
  CompanionBuildBox, CompanionBuildBoxState, CompanionBuildKind, CompanionBuildOptions, CompanionBuildQuestion, CompanionBuildRow, CompanionBuildStar,
} from '../../../../../app/lib/companion-types.ts';
import { read, write } from '../../lib/store.ts';
import { t, lang } from '../../lib/i18n.ts';
import { apiLang, buildScopeNow } from '../../lib/api.ts';
import { tellBackground, requestOverlayFocus } from '../../lib/ow.ts';
import { filterBar } from '../../lib/filter-bar.ts';
import {
  BUILD_BUCKETS, BUILD_KINDS, applyQuestionBoxes, boxCombo, boxCompare, boxEntryFits, boxFixRow, boxFromPick, boxKind, boxStar, boxTrait, boxUnfix, buildAskSig,
  buildBoxSig, minComboOf, pctRound, questionHasAny, rowGamesText, rowLabel, verdictText, type BuildBoxEntry,
} from '../../lib/build-view.ts';
import { h, costClass, LOCK_ICON } from '../../lib/dom.ts';
import { rerender, loadState } from './ctx.ts';

const ui = {
  text: '',
  choices: {} as Record<string, string>,
  pending: null as CompanionBuildQuestion['pending'],
  submitWhenReady: false,
  plusOpen: false,
  traitOpen: null as string | null,
};

const num = (n: number) => n.toLocaleString(lang() === 'de' ? 'de-DE' : lang());

type Opts = CompanionBuildOptions | null;
const unitOf = (o: Opts, id: string) => o?.units.find(u => u.id === id) ?? null;
const itemOf = (o: Opts, id: string) => o?.items.find(i => i.id === id) ?? null;
const itemLabel = (o: Opts, id: string) => itemOf(o, id)?.label ?? id;

function icon(src: string | null | undefined, alt: string, cls: string, cost?: number | null): HTMLElement {
  return src
    ? h('img', { class: `${cls} ${costClass(cost)}`.trim(), src, alt, title: alt, loading: 'lazy' })
    : h('span', { class: `${cls} ph ${costClass(cost)}`.trim(), title: alt });
}

const itemIconB = (o: Opts, id: string, cls = 'bi') => icon(itemOf(o, id)?.img, itemLabel(o, id), cls);

function unitIconB(o: Opts, id: string, cls: string): HTMLElement {
  const u = unitOf(o, id);
  return h('span', { class: `bu-wrap ${cls}` },
    icon(u?.img, u?.label ?? id, `bu ${cls}`, u?.cost),
    u?.locked ? h('img', { class: 'unit-lock', src: LOCK_ICON, alt: '' }) : null,
  );
}

// ---- Boxen schreiben ----------------------------------------------------------

function setBoxes(next: CompanionBuildBoxState[]): void {
  write('ms.buildBoxes', next);
}

function updateBox(unit: string, next: CompanionBuildBoxState): void {
  setBoxes(read('ms.buildBoxes').map(b => (b.unit === unit ? next : b)));
}

// ---- Suchleiste ---------------------------------------------------------------

let askTimer: ReturnType<typeof setTimeout> | null = null;
function sendAsk(now = false): void {
  if (askTimer) clearTimeout(askTimer);
  const go = () => {
    askTimer = null;
    const next = ui.text.trim() ? { text: ui.text, choices: ui.choices } : null;
    if (JSON.stringify(read('ms.buildAsk')) !== JSON.stringify(next)) write('ms.buildAsk', next);
  };
  if (now) go();
  else askTimer = setTimeout(go, 300);
}

function answer(): CompanionBuildQuestion | null {
  if (!ui.text.trim()) return null;
  const e = read('ms.buildAnswer');
  return e && e.sig === buildAskSig({ text: ui.text, choices: ui.choices }, apiLang()) ? e.data : null;
}

function clearAsk(): void {
  ui.text = '';
  ui.choices = {};
  ui.pending = null;
  ui.submitWhenReady = false;
  sendAsk(true);
}

function submit(max: number): void {
  const q = answer();
  if (!q) { if (ui.text.trim()) { ui.submitWhenReady = true; sendAsk(true); } return; }
  ui.submitWhenReady = false;
  if (q.ambiguous.length) return;
  if (!q.units.length) {
    // Items ohne Unit: Vorlage fuer die naechste Unit aus dem Plus-Feld.
    if (q.pending) { ui.pending = q.pending; rerender(); }
    return;
  }
  setBoxes(applyQuestionBoxes(read('ms.buildBoxes'), q.boxes, max));
  clearAsk();
  rerender();
}

function searchBar(o: Opts, max: number): HTMLElement {
  const q = answer();
  const input = h('input', { class: 'search build-search', type: 'search', 'data-keep': 'build', placeholder: t('build.placeholder'), 'aria-label': t('build.placeholder'), value: ui.text });
  input.addEventListener('mousedown', () => requestOverlayFocus());
  input.addEventListener('input', () => {
    ui.text = input.value;
    ui.pending = null;
    ui.submitWhenReady = false;
    sendAsk();
  });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(max); });
  const chip = (cls: string, id: string, isUnit = false) => h('span', { class: `bq-chip ${cls}` },
    isUnit ? unitIconB(o, id, 'xs') : itemIconB(o, id, 'bi xs'), isUnit ? unitOf(o, id)?.label ?? id : itemLabel(o, id));
  return h('div', { class: 'build-ask' },
    h('div', { class: 'build-ask-row' },
      h('span', { class: 'build-ask-glass', 'aria-hidden': 'true' }, '⌕'),
      input,
      questionHasAny(q) ? h('button', {
        class: 'btn primary small', type: 'button', disabled: !!q?.ambiguous.length, onclick: () => submit(max),
      }, `${t('build.apply')} ↵`) : null,
    ),
    q && ui.text.trim() && !q.found ? h('div', { class: 'build-notfound' }, t('build.notFound')) : null,
    q && questionHasAny(q) ? h('div', { class: 'bq-chips' },
      q.units.map(id => chip('', id, true)),
      q.fixed.map(id => chip('fixed', id)),
      q.compare.flatMap((id, i) => [i ? h('span', { class: 'muted' }, t('build.or')) : null, chip('cmp', id)]),
      q.ambiguous.flatMap(a => [
        h('span', { class: 'muted' }, `${a.term}:`),
        ...a.ids.map(id => h('button', {
          class: 'bq-chip choice', type: 'button',
          onclick: () => { ui.choices = { ...ui.choices, [a.term]: id }; sendAsk(true); rerender(); },
        }, itemIconB(o, id, 'bi xs'), itemLabel(o, id))),
      ]),
    ) : null,
  );
}

// ---- Plus-Feld ------------------------------------------------------------------

function plusBox(o: Opts, boxes: CompanionBuildBoxState[]): HTMLElement {
  const used = new Set(boxes.map(b => b.unit));
  const pending = !!ui.pending;
  if (!ui.plusOpen || !o) {
    return h('div', { class: pending ? 'build-plus pending' : 'build-plus' },
      h('button', {
        class: 'build-plus-btn', type: 'button', 'aria-label': t('build.addUnit'), title: t('build.addUnit'), disabled: !o,
        onclick: () => { ui.plusOpen = true; rerender(); },
      }, '+'),
    );
  }
  return h('div', { class: 'build-plus open' },
    h('div', { class: 'build-plus-head' },
      h('button', { class: 'win-btn', type: 'button', 'aria-label': '×', onclick: () => { ui.plusOpen = false; rerender(); } }, '×'),
    ),
    o.unitRows.map(row => h('div', { class: 'build-plus-group' },
      h('div', { class: 'build-plus-cost' }, t('build.costGroup', { n: row.cost })),
      h('div', { class: 'build-plus-tiles' }, row.units.map(id => {
        const u = unitOf(o, id);
        const off = used.has(id);
        return h('button', {
          class: off ? 'build-plus-tile off' : 'build-plus-tile', type: 'button', disabled: off, title: u?.label ?? id,
          onclick: () => {
            const box = boxFromPick(id, ui.pending);
            setBoxes([...read('ms.buildBoxes'), box]);
            ui.plusOpen = false;
            if (ui.pending) clearAsk();
            rerender();
          },
        }, unitIconB(o, id, 'md'));
      })),
    )),
  );
}

// ---- Box ------------------------------------------------------------------------

function pill(label: string | HTMLElement, active: boolean, onclick: () => void, disabled = false): HTMLElement {
  return h('button', {
    class: disabled ? 'bpill off' : active ? 'bpill active' : 'bpill', type: 'button', disabled, 'aria-pressed': active ? 'true' : 'false', onclick,
  }, label);
}

const KIND_LABEL: Record<CompanionBuildKind, Parameters<typeof t>[0]> = {
  standard: 'build.kind.standard', artifact: 'build.kind.artifact', emblem: 'build.kind.emblem', radiant: 'build.kind.radiant',
};

function errorText(code: string | null | undefined): string {
  switch (code) {
    case 'busy': case 'rateLimited': return t('build.err.busy');
    case 'timeout': return t('build.err.timeout');
    case 'notReady': return t('build.err.notReady');
    default: return t('build.err.unavailable');
  }
}

function rowView(r: CompanionBuildRow, eff: CompanionBuildBoxState, d: CompanionBuildBox, o: Opts, live: boolean): HTMLElement {
  const label = rowLabel(r.items, id => itemLabel(o, id));
  const compared = eff.compare.includes(r.key);
  const names = r.items.length === 1
    ? h('span', { class: 'brow-name' }, r.copies && r.copies > 1 ? h('span', { class: 'gold' }, `${r.copies}×`) : null, label)
    : h('span', { class: 'brow-name multi' }, label);
  const items = [h('span', { class: 'brow-icons' }, r.items.map(id => itemIconB(o, id, 'bi sm'))), names];
  return h('li', { class: compared ? 'brow compared' : 'brow' },
    r.canFix && live
      ? h('button', { class: 'brow-items', type: 'button', title: `${t('build.fix')}: ${label}`, onclick: () => updateBox(eff.unit, boxFixRow(eff, r)) }, items)
      : h('span', { class: 'brow-items', title: label }, items),
    h('span', { class: r.faint ? 'brow-n faint' : 'brow-n bright' }, r.avg == null ? '—' : r.avg.toFixed(2),
      r.half != null ? h('small', { class: 'muted' }, ` ±${r.half.toFixed(2)}`) : null),
    h('span', { class: r.faint ? 'brow-n faint' : 'brow-n' }, pctRound(r.top4)),
    h('span', { class: r.faint ? 'brow-n faint wide-only' : 'brow-n wide-only' }, pctRound(r.top1)),
    h('span', { class: 'brow-n muted small' }, rowGamesText(r, d.capped, num)),
    r.canCompare && live
      ? h('button', {
        class: compared ? 'brow-cmp active' : 'brow-cmp', type: 'button', 'aria-pressed': compared ? 'true' : 'false',
        title: t('build.compare'), 'aria-label': `${t('build.compare')}: ${label}`, onclick: () => updateBox(eff.unit, boxCompare(eff, r.key)),
      }, '⇄')
      : h('span', {}),
  );
}

function boxCard(box: CompanionBuildBoxState, o: Opts, entry: BuildBoxEntry | undefined): HTMLElement {
  const sig = buildBoxSig(box, buildScopeNow());
  const fits = boxEntryFits(entry, sig);
  // Antwort zur Box: deren bereinigte Einstellung gilt; sonst die gespeicherte.
  const eff = fits && entry ? entry.data.box : box;
  const st = read('ms.buildState')[box.unit];
  const failed = !fits && st?.failed === sig;
  // Waehrend eine neue Antwort laedt, bleibt die alte derselben Unit blass stehen (wie die Seite).
  const shown = fits ? entry!.data : entry && !failed ? entry.data : null;
  const u = unitOf(o, box.unit);
  const starOn: CompanionBuildStar | null = fits && entry ? ((entry.data.star ?? 'all') as CompanionBuildStar) : box.star === 'auto' ? null : box.star;
  const minCombo = fits && entry ? entry.data.minCombo : minComboOf(eff.fixed.length);
  const traits = shown?.traits ?? [];
  const traitLabel = (id: string | null) => {
    const tr = traits.find(x => x.id === id);
    return tr ? (tr.count != null ? `${tr.count} ${tr.label}` : tr.label) : t('build.allTraits');
  };
  const verdict = fits && entry ? verdictText(entry.data, id => itemLabel(o, id), {
    few: t('build.few'), tie: t('build.tie'), better: (a, b, d) => t('build.better', { a, b, d }),
  }) : null;
  const rows = shown ? shown.rows.filter(r => r.kind === eff.kind) : [];

  return h('section', { class: 'card build-box' },
    h('div', { class: 'bb-head' },
      unitIconB(o, box.unit, 'md'),
      h('h3', { class: 'bb-name' }, u?.label ?? box.unit),
      h('button', {
        class: 'win-btn', type: 'button', 'aria-label': t('build.remove'), title: t('build.remove'),
        onclick: () => setBoxes(read('ms.buildBoxes').filter(b => b.unit !== box.unit)),
      }, '×'),
      shown ? h('span', { class: 'bb-games muted' }, `${num(shown.games)} ${t('comps.games')}`) : null,
    ),
    h('div', { class: 'bb-row' },
      h('div', { class: 'bb-stars', role: 'group', 'aria-label': t('build.starLevel') },
        pill(t('build.allStars'), starOn === 'all', () => updateBox(box.unit, boxStar(eff, 'all'))),
        ([1, 2, 3] as const).map(s => pill(h('span', { class: 'gold' }, '★'.repeat(s)), starOn === s, () => updateBox(box.unit, boxStar(eff, s)))),
      ),
      h('button', {
        class: ui.traitOpen === box.unit ? 'bpill trait open' : 'bpill trait', type: 'button', 'aria-label': t('build.allTraits'),
        'aria-expanded': ui.traitOpen === box.unit ? 'true' : 'false',
        onclick: () => { ui.traitOpen = ui.traitOpen === box.unit ? null : box.unit; rerender(); },
      }, traitLabel(eff.trait), ' ▾'),
    ),
    ui.traitOpen === box.unit ? h('div', { class: 'fb-grid bb-traits', role: 'listbox' },
      [{ id: null as string | null }, ...traits].map(tr => h('button', {
        class: tr.id === eff.trait ? 'fb-opt active' : 'fb-opt', type: 'button', role: 'option',
        onclick: () => { ui.traitOpen = null; updateBox(box.unit, boxTrait(eff, tr.id)); },
      }, traitLabel(tr.id)))) : null,
    h('div', { class: 'bb-row' },
      ([1, 2, 3] as const).map(c => pill(t(c === 1 ? 'build.single' : c === 2 ? 'build.duo' : 'build.trio'), eff.combo === c,
        () => updateBox(box.unit, boxCombo(eff, c)), c < minCombo)),
      h('span', { class: 'bb-gap' }),
      BUILD_KINDS.map(k => pill(t(KIND_LABEL[k]), eff.kind === k, () => updateBox(box.unit, boxKind(eff, k)))),
    ),
    eff.fixed.length ? h('div', { class: 'bb-fixed' }, eff.fixed.map(id => h('span', { class: 'bq-chip fixed' },
      itemIconB(o, id, 'bi xs'), h('span', { class: 'trunc' }, itemLabel(o, id)),
      h('button', { class: 'chip-x', type: 'button', 'aria-label': t('build.remove'), title: t('build.remove'), onclick: () => updateBox(box.unit, boxUnfix(eff, id)) }, '×'),
    ))) : null,
    verdict ? h('div', { class: 'bb-verdict' }, verdict) : null,
    failed && !st?.retryAt && (st?.code === 'unknown_unit' || st?.code === 'bad_unit')
      ? h('div', { class: 'empty' }, '—')
      : failed && !(st?.retryAt && st.retryAt > Date.now())
        ? h('div', { class: 'bb-error' },
          h('span', {}, errorText(st?.code)),
          st?.code === 'no_explorer' ? null : h('button', { class: 'btn primary small', type: 'button', onclick: () => tellBackground('build-retry') }, t('build.retry')))
        : !shown
          ? h('div', { class: 'bb-skeleton' }, Array.from({ length: 8 }, () => h('span', {})))
          : h('div', { class: fits ? 'bb-body' : 'bb-body stale' },
            h('div', { class: 'brow head' },
              h('span', {}), h('span', {}, t('build.avgPlace')), h('span', {}, t('comps.top4')), h('span', { class: 'wide-only' }, t('comps.win')),
              h('span', {}, t('comps.games')), h('span', {})),
            rows.length
              ? h('ul', { class: 'bb-rows' }, rows.map(r => rowView(r, eff, shown, o, fits)))
              : h('div', { class: 'empty' }, '—'),
          ),
  );
}

// Antwort mit bereinigter Box (der Server hebt z. B. combo auf das Minimum):
// diese Einstellung speichern, wie die Seite. Danach passt die Antwort wieder
// zur gespeicherten Box (kein zweiter Abruf).
function storeCleaned(boxes: CompanionBuildBoxState[], data: Record<string, BuildBoxEntry>): void {
  const scope = buildScopeNow();
  let changed = false;
  const next = boxes.map(b => {
    const e = data[b.unit];
    const sig = buildBoxSig(b, scope);
    if (e && e.asked === sig && e.sig !== sig) { changed = true; return e.data.box; }
    return b;
  });
  if (changed) queueMicrotask(() => setBoxes(next));
}

export function buildTab(): HTMLElement {
  const o = read('ms.buildOptions')?.data ?? null;
  const max = o?.maxBoxes ?? 6;
  const boxes = read('ms.buildBoxes');
  const data = read('ms.buildData');
  storeCleaned(boxes, data);
  // Enter vor der Antwort: einsetzen, sobald sie da ist.
  if (ui.submitWhenReady && answer()) queueMicrotask(() => submit(max));
  const optFailed = !o && loadState('buildOptions')?.failed;
  return h('section', { class: 'panel' },
    h('h2', {}, t('tab.build')),
    searchBar(o, max),
    filterBar(rerender, { wide: true, basic: true, noDays: true, buckets: BUILD_BUCKETS }),
    optFailed ? h('div', { class: 'empty' }, t('common.offline'), ' ', h('button', { class: 'btn', onclick: () => tellBackground('refresh') }, t('common.retry'))) : null,
    h('div', { class: 'build-grid' },
      boxes.map(b => boxCard(b, o, data[b.unit])),
      boxes.length < max ? plusBox(o, boxes) : null,
    ),
  );
}

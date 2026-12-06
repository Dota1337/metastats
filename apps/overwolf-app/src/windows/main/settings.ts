// Reiter Einstellungen. Ab 0.11 unten die Karte „Werbefrei" (Abo ueber Tebex).
import { TEBEX_PAYMENT_HISTORY, TEBEX_STORE_TOKEN, type AdFreePlan } from '../../../../../app/lib/companion-monetization.ts';
import { read, patchSettings, subscribe, type Settings, type DisplayMode } from '../../lib/store.ts';
import { t, lang, LANGS, type Lang } from '../../lib/i18n.ts';
import { h } from '../../lib/dom.ts';
import { tellBackground, openExternal } from '../../lib/ow.ts';
import { clampNudge, NUDGE_DEFAULT, NUDGE_RANGE, type Nudge } from '../../lib/placement.ts';
import { checkoutLocked, formatPrice, isAdFree, subsFailed, CHECKOUT_LOCK_MS, type Price } from '../../lib/subs.ts';
import { IS_OVERLAY } from './ctx.ts';

// Region der Comp-Liste waehlt ab 0.9 die Filterleiste (ms.compFilter).
const MODES: DisplayMode[] = ['auto', 'overlay', 'desktop'];

type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

function toggleRow(label: string, key: BoolKey): HTMLElement {
  const s = read('ms.settings');
  const box = h('input', { type: 'checkbox', checked: s[key] });
  box.addEventListener('change', () => patchSettings({ [key]: box.checked } as Partial<Settings>));
  return h('label', { class: 'setting' }, h('span', {}, label), box);
}

function selectRow(label: string, options: Array<{ value: string; label: string }>, current: string, onPick: (v: string) => void): HTMLElement {
  const sel = h('select', {}, options.map(o => h('option', { value: o.value, selected: o.value === current }, o.label)));
  sel.addEventListener('change', () => onPick(sel.value));
  return h('label', { class: 'setting' }, h('span', {}, label), sel);
}

// Tastenkuerzel aus Overwolf (der Nutzer kann es dort aendern), sonst der Standard.
function hotkeyKbd(name: string, fallback: string): HTMLElement {
  const kbd = h('kbd', {}, fallback);
  try {
    overwolf.settings.hotkeys.get(r => {
      const all = [...((r as { globals?: Array<{ name: string; binding: string }> })?.globals ?? [])];
      for (const g of Object.values((r as { games?: Record<string, Array<{ name: string; binding: string }>> })?.games ?? {})) all.push(...g);
      const hk = all.find(x => x.name === name);
      if (hk?.binding) kbd.textContent = hk.binding;
    });
  } catch { /* ausserhalb von Overwolf */ }
  return kbd;
}

// Feinregler der Gegner-Markierung (ab 0.9, ersetzt das Ziehen mit Alt+M):
// waagrecht und senkrecht in Anteilen der Bildhoehe, Groesse als Faktor. Das
// Hintergrundfenster setzt das Overlay bei jeder Aenderung neu — im Spiel
// sieht man die Wirkung sofort (Alt+D). Hoechstens alle 120 ms gespeichert.
function nudgeRows(): HTMLElement {
  let cur: Nudge = clampNudge(read('ms.settings').matchupNudge);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; patchSettings({ matchupNudge: cur }); }, 120);
  };
  const fmtShift = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} %`;
  const fmtScale = (v: number) => `${Math.round(v * 100)} %`;
  const slider = (label: string, key: keyof Nudge, min: number, max: number, step: number, fmt: (v: number) => string) => {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(cur[key]) });
    const out = h('output', {}, fmt(cur[key]));
    input.addEventListener('input', () => {
      cur = clampNudge({ ...cur, [key]: Number(input.value) });
      out.textContent = fmt(cur[key]);
      save();
    });
    return [h('span', {}, label), input, out];
  };
  const reset = h('button', { class: 'btn ghost', type: 'button' }, t('settings.resetPos'));
  const box = h('div', { class: 'nudge' },
    ...slider(t('settings.nudgeX'), 'dx', -NUDGE_RANGE.shift, NUDGE_RANGE.shift, 0.001, fmtShift),
    ...slider(t('settings.nudgeY'), 'dy', -NUDGE_RANGE.shift, NUDGE_RANGE.shift, 0.001, fmtShift),
    ...slider(t('settings.nudgeScale'), 'scale', NUDGE_RANGE.scaleMin, NUDGE_RANGE.scaleMax, 0.01, fmtScale),
  );
  reset.addEventListener('click', () => {
    cur = { ...NUDGE_DEFAULT };
    patchSettings({ matchupNudge: cur });
    const inputs = box.querySelectorAll('input');
    const outs = box.querySelectorAll('output');
    (['dx', 'dy', 'scale'] as const).forEach((k, i) => {
      inputs[i].value = String(cur[k]);
      outs[i].textContent = k === 'scale' ? fmtScale(cur[k]) : fmtShift(cur[k]);
    });
  });
  return h('div', { class: 'setting column' },
    h('div', { class: 'setting-head' }, h('span', {}, t('settings.nudge')), reset),
    box,
  );
}

// ---- Karte „Werbefrei" (ab 0.11) -------------------------------------------
//
// Nur im Desktop-Hauptfenster und nur mit Store-Token. Die Einstellungen
// zeichnen nie neu (main.ts), deshalb tauscht die Karte ihren Inhalt selbst
// (eigenes subscribe, nur bei geaendertem Zustand — ms.live kommt im Spiel
// mehrmals pro Sekunde). Kauf, Status und Preise laufen ueber das
// Hintergrundfenster; die Karte schickt nur Nachrichten.
//
// Keine Kaufknoepfe ohne geladenen Preis, bei unbekanntem Status, in den
// 5 min nach einem Kauf-Klick und waehrend einer Partie, solange das
// Hauptfenster nicht nachweislich neben dem Spiel liegt (Riot: keine
// Abo-Knoepfe ueber dem Spiel) — dann ist die Karte aus.

// Status beim Oeffnen der Einstellungen neu fragen, hoechstens alle 60 s
// (die Knoepfe „Status pruefen" und „Erneut laden" duerfen immer).
const SUBS_ASK_MIN_MS = 60_000;
let subsAskedAt = 0;
function askSubs(): void {
  if (IS_OVERLAY || !TEBEX_STORE_TOKEN || Date.now() - subsAskedAt < SUBS_ASK_MIN_MS) return;
  subsAskedAt = Date.now();
  tellBackground('subs-refresh');
}

type CardState = 'off' | 'active' | 'signin' | 'failed' | 'locked' | 'buy';

function cardState(now: number): CardState {
  const s = read('ms.subs');
  const live = read('ms.live');
  if (isAdFree(s, now)) return 'active';
  // Noch nie gefragt (erster Start): kein Anmelde-Knopf fuer ein angemeldetes Konto.
  if (!s.currentUuid && !s.lastCheckedAt && !s.failedAt) return 'off';
  if (!s.currentUuid) return 'signin';
  if (subsFailed(s)) return 'failed';
  if (live.inTft && !live.mainOffGame) return 'off';
  if (checkoutLocked(s, now)) return 'locked';
  return s.prices.month || s.prices.year ? 'buy' : 'off';
}

function buyBtn(plan: AdFreePlan, p: Price | null): HTMLElement | null {
  if (!p) return null;
  const label = t(plan === 'month' ? 'ads.perMonth' : 'ads.perYear', { price: formatPrice(p, lang()) });
  const btn = h('button', { class: 'btn', type: 'button' }, label);
  btn.addEventListener('click', () => {
    // Doppelklick = ein Kauf; der Hintergrund sperrt danach selbst (checkoutAt).
    btn.disabled = true;
    tellBackground('subs-checkout', plan);
    setTimeout(() => { btn.disabled = false; }, 10_000);
  });
  return btn;
}

function cardRow(state: CardState): HTMLElement {
  const s = read('ms.subs');
  const ask = () => tellBackground('subs-refresh');
  const actions: Array<HTMLElement | null> = [];
  if (state === 'active') {
    actions.push(h('span', { class: 'muted' }, t('ads.active')),
      h('button', { class: 'btn', type: 'button', onclick: () => openExternal(TEBEX_PAYMENT_HISTORY) }, t('ads.manage')));
  } else if (state === 'signin') {
    actions.push(h('button', {
      class: 'btn', type: 'button',
      onclick: () => { try { overwolf.profile.openLoginDialog(); } catch { /* ausserhalb von Overwolf */ } },
    }, t('ads.signIn')));
  } else if (state === 'failed') {
    actions.push(h('span', { class: 'muted' }, t('ads.unavailable')),
      h('button', { class: 'btn', type: 'button', onclick: ask }, t('common.retry')));
  } else if (state === 'locked') {
    actions.push(h('button', { class: 'btn', type: 'button', onclick: ask }, t('ads.check')));
  } else if (state === 'buy') {
    actions.push(buyBtn('month', s.prices.month), buyBtn('year', s.prices.year));
  }
  return h('div', { class: 'setting' }, h('span', {}, t('ads.title')), h('div', { class: 'setting-actions' }, actions));
}

function adFreeCard(): HTMLElement | null {
  if (IS_OVERLAY || !TEBEX_STORE_TOKEN) return null;
  const card = h('div', { class: 'card settings adfree' });
  let key = '';
  let lockTimer: ReturnType<typeof setTimeout> | null = null;
  const paint = () => {
    const now = Date.now();
    const state = cardState(now);
    const s = read('ms.subs');
    const next = `${state}|${lang()}|${JSON.stringify(s.prices.month)}|${JSON.stringify(s.prices.year)}`;
    if (next === key) return;
    key = next;
    card.hidden = state === 'off';
    card.replaceChildren(cardRow(state));
    // Sperre laeuft ab: Kaufknoepfe zurueck, ohne dass sich der Speicher aendert.
    if (lockTimer) { clearTimeout(lockTimer); lockTimer = null; }
    if (state === 'locked') lockTimer = setTimeout(paint, Math.max(0, s.checkoutAt + CHECKOUT_LOCK_MS - now) + 50);
  };
  paint();
  const off = subscribe(['ms.subs', 'ms.live'], () => {
    if (!card.isConnected) { off(); if (lockTimer) clearTimeout(lockTimer); return; }
    paint();
  });
  return card;
}

export function settingsTab(): HTMLElement {
  const s = read('ms.settings');
  askSubs();
  const modeLabel = (m: DisplayMode) => m === 'auto' ? t('settings.modeAuto') : m === 'overlay' ? t('settings.modeOverlay') : t('settings.modeDesktop');
  return h('section', { class: 'panel' },
    h('div', { class: 'card settings' },
      selectRow(t('settings.mode'), MODES.map(m => ({ value: m, label: modeLabel(m) })), s.mode, v => patchSettings({ mode: v as DisplayMode })),
      toggleRow(t('settings.autoMove'), 'autoMove'),
      toggleRow(t('settings.startWithClient'), 'startWithClient'),
      toggleRow(t('settings.popupOnEnd'), 'popupOnEnd'),
      h('div', { class: 'setting' }, h('span', {}, t('settings.hotkey')), hotkeyKbd('toggle_main', 'Alt+D')),
    ),
    h('div', { class: 'card settings' },
      toggleRow(t('settings.pinned'), 'pinned'),
      toggleRow(t('settings.compPicker'), 'compPicker'),
      toggleRow(t('settings.shop'), 'shop'),
      toggleRow(t('settings.matchups'), 'opponent'),
      toggleRow(t('settings.scout'), 'scout'),
      toggleRow(t('settings.items'), 'items'),
      nudgeRows(),
    ),
    h('div', { class: 'card settings' },
      // Ohne Wahl (lang null) ist die App Englisch.
      selectRow(t('settings.language'), LANGS.map(l => ({ value: l.code, label: l.label })),
        s.lang ?? 'en', v => patchSettings({ lang: v as Lang })),
      toggleRow(t('settings.share'), 'share'),
    ),
    adFreeCard(),
  );
}

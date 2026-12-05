// Reiter Einstellungen.
import { read, patchSettings, type Settings, type DisplayMode } from '../../lib/store.ts';
import { t, LANGS, type Lang } from '../../lib/i18n.ts';
import { h } from '../../lib/dom.ts';
import { clampNudge, NUDGE_DEFAULT, NUDGE_RANGE, type Nudge } from '../../lib/placement.ts';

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

export function settingsTab(): HTMLElement {
  const s = read('ms.settings');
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
  );
}

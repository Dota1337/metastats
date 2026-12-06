// Duenne Huelle um overwolf.windows, als Promises.

import type { WindowName } from './windows.ts';
export type { WindowName };

export function obtain(name: WindowName): Promise<overwolf.windows.WindowInfo | null> {
  return new Promise(res => {
    overwolf.windows.obtainDeclaredWindow(name, r => res(r?.success && r.window ? r.window : null));
  });
}

export async function show(name: WindowName): Promise<string | null> {
  const w = await obtain(name);
  if (!w) return null;
  await new Promise<void>(res => overwolf.windows.restore(w.id, () => res()));
  return w.id;
}

export async function close(name: WindowName): Promise<void> {
  const w = await obtain(name);
  if (!w) return;
  await new Promise<void>(res => overwolf.windows.close(w.id, () => res()));
}

export async function isVisible(name: WindowName): Promise<boolean> {
  const w = await obtain(name);
  if (!w) return false;
  return new Promise(res => {
    overwolf.windows.getWindowState(w.id, r => {
      const s = String(r?.window_state_ex || r?.window_state || '');
      res(s === 'normal' || s === 'maximized');
    });
  });
}

export async function minimize(name: WindowName): Promise<void> {
  const w = await obtain(name);
  if (w) await new Promise<void>(res => overwolf.windows.minimize(w.id, () => res()));
}

// Fenster nach vorn. grabFocus = auch die Tastatur uebernehmen — nur nach einem
// Klick des Nutzers, nie ueber dem laufenden Spiel (das wuerde es minimieren).
export async function front(name: WindowName, grabFocus: boolean): Promise<void> {
  const w = await obtain(name);
  if (w) await new Promise<void>(res => overwolf.windows.bringToFront(w.id, grabFocus, () => res()));
}

// Wiederherstellen allein holt ein Desktop-Fenster nicht sicher vor das Spiel.
export async function toggle(name: WindowName, grabFocus = false): Promise<void> {
  if (await isVisible(name)) {
    await minimize(name);
  } else if (await show(name)) {
    await front(name, grabFocus);
  }
}

// Durchklickbar an/aus. Die Overlays sind laut Manifest durchklickbar; zum
// Verschieben muss das Gegner-Overlay die Maus kurz annehmen.
// Liefert, ob Overwolf die Aenderung bestaetigt hat (fuers Log).
export async function setPassThrough(name: WindowName, on: boolean): Promise<boolean> {
  const w = await obtain(name);
  if (!w) return false;
  // Ambientes const enum: mit isolatedModules nur als Typ nutzbar.
  const style = 'InputPassThrough' as overwolf.windows.enums.WindowStyle;
  return new Promise(res => {
    const cb = (r: overwolf.windows.WindowIdResult) => res(!!r?.success);
    if (on) overwolf.windows.setWindowStyle(w.id, style, cb);
    else overwolf.windows.removeWindowStyle(w.id, style, cb);
  });
}

export async function setTopmost(name: WindowName, on: boolean): Promise<void> {
  const w = await obtain(name);
  if (w) await new Promise<void>(res => overwolf.windows.setTopmost(w.id, on, () => res()));
}

// Hoehe des eigenen Fensters an den Inhalt anpassen (Overlays ohne Rahmen).
export function fitSelf(width: number, height: number): void {
  overwolf.windows.getCurrentWindow(r => {
    if (r?.window) overwolf.windows.changeSize({ window_id: r.window.id, width: Math.ceil(width), height: Math.ceil(height), auto_dpi_resize: true }, () => {});
  });
}

// Groesse in derselben Form wie fitSelf (auto_dpi_resize): bis 0.8.5 lief sie
// ueber die alte Form changeSize(id, w, h), die Overwolf als veraltet fuehrt.
export async function moveTo(name: WindowName, left: number, top: number, width?: number, height?: number): Promise<boolean> {
  const w = await obtain(name);
  if (!w) return false;
  let ok = true;
  if (width && height) {
    ok = await new Promise<boolean>(res => overwolf.windows.changeSize(
      { window_id: w.id, width: Math.round(width), height: Math.round(height), auto_dpi_resize: true }, r => res(r?.success !== false)));
  }
  const moved = await new Promise<boolean>(res => overwolf.windows.changePosition(w.id, Math.round(left), Math.round(top), r => res(r?.success !== false)));
  return ok && moved;
}

// Tastatur fuer das eigene Overlay (Suchfeld): nur nach einem Klick des
// Spielers. Escape gibt sie ans Spiel zurueck (blurSelf).
export function requestOverlayFocus(): void {
  try { overwolf.windows.requestOverlayFocus(() => {}); } catch { /* ausserhalb von Overwolf */ }
}

// Ziehen am Kopf des eigenen Fensters. onMoved (ab 0.11): nach dem Loslassen,
// das Hauptfenster meldet so dem Hintergrund, dass es den Bildschirm gewechselt
// haben kann (Werbung waehrend der Partie nur neben dem Spiel).
export function makeDraggable(handle: HTMLElement, onMoved?: () => void): void {
  handle.addEventListener('mousedown', e => {
    if ((e.target as HTMLElement).closest('button, input, select, a')) return;
    overwolf.windows.getCurrentWindow(r => {
      if (r?.window) overwolf.windows.dragMove(r.window.id, onMoved ? () => onMoved() : undefined);
    });
  });
}

// Eigenes Fenster mit der Maus ziehen. Danach: Verschiebung laut Overwolf und
// die neue Fensterlage (beides fuers Log, bis feststeht, welche Angabe stimmt).
// Loslassen ohne Ziehen meldet Overwolf als Fehler („Left mouse released“):
// dann null, sonst gaelte die gerundete Fensterlage als neue Lage.
export interface DragDone { dx: number | null; dy: number | null; after: overwolf.windows.WindowInfo | null }

// Eigene Fenster-ID, einmal geholt: dragMove muss starten, solange die Taste
// noch gedrueckt ist — ohne Umweg ueber getCurrentWindow.
let ownId: string | null = null;

export function rememberSelf(): void {
  overwolf.windows.getCurrentWindow(r => { if (r?.window) ownId = r.window.id; });
}

export function dragSelf(done: (d: DragDone | null) => void): void {
  const drag = (id: string) => overwolf.windows.dragMove(id, m => {
    if (m && m.success === false) { done(null); return; }
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    overwolf.windows.getCurrentWindow(a => done({
      dx: num(m?.HorizontalChange), dy: num(m?.VerticalChange), after: a?.window ?? null,
    }));
  });
  if (ownId) { drag(ownId); return; }
  overwolf.windows.getCurrentWindow(r => {
    if (!r?.window) { done(null); return; }
    ownId = r.window.id;
    drag(r.window.id);
  });
}

export function closeSelf(): void {
  overwolf.windows.getCurrentWindow(r => { if (r?.window) overwolf.windows.close(r.window.id, () => {}); });
}

// Maximieren und zurueck (Knopf in der Kopfleiste des Hauptfensters).
export function toggleMaximizeSelf(): void {
  overwolf.windows.getCurrentWindow(r => {
    const w = r?.window;
    if (!w) return;
    const maxed = String(w.stateEx || w.state || '') === 'maximized';
    if (maxed) overwolf.windows.restore(w.id, () => {});
    else overwolf.windows.maximize(w.id, () => {});
  });
}

// Nachricht an das Hintergrundfenster (× an Overlays, Neu laden).
export function tellBackground(id: string, content = ''): void {
  try { overwolf.windows.sendMessage('background', id, content, () => {}); } catch { /* ausserhalb von Overwolf */ }
}

export function minimizeSelf(): void {
  overwolf.windows.getCurrentWindow(r => { if (r?.window) overwolf.windows.minimize(r.window.id, () => {}); });
}

export function openExternal(url: string): void {
  overwolf.utils.openUrlInDefaultBrowser(url);
}

'use client';
// Infokarte beim Drueberfahren fuer alle TFT-Seiten (Wunsch 03.12.2026: „bei
// Mouse-Over immer alle Infos zu einer Unit, Item etc." wie MetaTFT).
//
// EINE Karte im TFT-Layout statt einer je Kachel: die Kacheln tragen nur
// `data-tft-tip` (tipAttrs, app/lib/tft-tip.ts), hier hoeren wenige Listener am
// document mit (Ereignis-Weitergabe). Keine Huelle um die Kachel → keine
// Layout-Verschiebung; kein Context → oeffnen rendert keine Liste neu.
//
// Verhalten:
// - Maus: nach 350 ms oeffnen, beim Weiterziehen zur naechsten Kachel schneller;
//   Verlassen, Klick, Scrollen, Ziehen (Builder) und Seitenwechsel schliessen.
// - Tastatur: Fokus per Tab oeffnet sofort, Esc schliesst.
// - Handy: lange druecken (500 ms) oeffnet, der folgende Klick wird geschluckt;
//   kurz tippen folgt wie bisher dem Link. Bewegung > 8 px bricht ab (Scrollen).
//   Zieh-Quellen (data-drag-source, draggable) bleiben beim Ziehen.
// - Inhalt (TftTipCard) und Daten werden erst beim ersten Drueberfahren geladen.
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { parseTip, tipEnabled, TIP_ATTR, TIP_NOTE_ATTR, TIP_OPEN_EVENT, TIP_SELECTOR, type TipSpec } from '../../../lib/tft-tip';

const loadCard = () => import('./TftTipCard');
const TftTipCard = lazy(loadCard);

const OPEN_DELAY = 350;
const WARM_DELAY = 120;
const WARM_WINDOW = 500;
const LONG_PRESS = 500;
const SLOP = 8;
const CARD_ID = 'tft-tip-card';

interface OpenState { spec: TipSpec; rect: DOMRect; key: number; note: string | null }

export default function TftTipHost() {
  // `open` wird nur in Ereignissen im Browser gesetzt — auf dem Server bleibt es
  // null, das Portal entsteht also nie beim Server-Rendern.
  const [open, setOpen] = useState<OpenState | null>(null);
  const pathname = usePathname();
  const closeRef = useRef<() => void>(() => {});

  useEffect(() => { closeRef.current(); }, [pathname]);

  useEffect(() => {
    if (!tipEnabled()) return;
    let anchor: Element | null = null;
    let isOpen = false;
    let timer = 0;
    let warmUntil = 0;
    let press: { x: number; y: number; el: Element; timer: number } | null = null;
    let swallowClick = false;
    let watch = 0;
    let seq = 0;
    let prevDescribedBy: string | null = null;

    const clear = () => { if (timer) { window.clearTimeout(timer); timer = 0; } };
    const cancelPress = () => { if (press) { window.clearTimeout(press.timer); press = null; } };
    const release = () => {
      if (anchor && isOpen) {
        if (prevDescribedBy) anchor.setAttribute('aria-describedby', prevDescribedBy);
        else anchor.removeAttribute('aria-describedby');
      }
      prevDescribedBy = null;
    };
    const close = () => {
      clear();
      cancelPress();
      if (isOpen) { warmUntil = Date.now() + WARM_WINDOW; release(); isOpen = false; setOpen(null); }
      if (watch) { window.clearInterval(watch); watch = 0; }
      anchor = null;
    };
    closeRef.current = close;

    const show = (el: Element) => {
      const spec = parseTip(el.getAttribute(TIP_ATTR));
      if (!spec || !el.isConnected) return;
      if (isOpen) release();
      anchor = el;
      isOpen = true;
      prevDescribedBy = el.getAttribute('aria-describedby');
      el.setAttribute('aria-describedby', prevDescribedBy ? `${prevDescribedBy} ${CARD_ID}` : CARD_ID);
      setOpen({ spec, rect: el.getBoundingClientRect(), key: ++seq, note: el.getAttribute(TIP_NOTE_ATTR) });
      // Element verschwindet (Filterwechsel) ohne pointerout → Karte zu.
      if (!watch) watch = window.setInterval(() => { if (anchor && !anchor.isConnected) close(); }, 400);
    };
    const schedule = (el: Element, delay: number) => {
      clear();
      void loadCard();
      timer = window.setTimeout(() => { timer = 0; show(el); }, delay);
    };
    const tipOf = (t: EventTarget | null): Element | null =>
      t instanceof Element ? t.closest(TIP_SELECTOR) : null;

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = tipOf(e.target);
      if (!el || el === anchor) return;
      if (isOpen) release();
      anchor = el;
      schedule(el, isOpen || Date.now() < warmUntil ? WARM_DELAY : OPEN_DELAY);
    };
    const onOut = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !anchor) return;
      const to = e.relatedTarget as Node | null;
      if (to && anchor.contains(to)) return;
      if (!(e.target instanceof Node) || !anchor.contains(e.target)) return;
      close();
    };
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      let visible = false;
      try { visible = t.matches(':focus-visible'); } catch { visible = false; }
      if (!visible) return;
      const el = t.closest(TIP_SELECTOR) ?? t.querySelector(TIP_SELECTOR);
      if (!el) return;
      clear();
      void loadCard();
      show(el);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!anchor || !(e.target instanceof Node)) return;
      if (anchor.contains(e.target) || (e.target as Element).contains?.(anchor)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && (isOpen || timer)) close(); };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') { if (isOpen || timer) close(); return; }
      if (isOpen) close();
      const el = tipOf(e.target);
      if (!el) return;
      if ((e.target as Element).closest('[data-drag-source], [draggable="true"]')) return;
      cancelPress();
      void loadCard();
      press = {
        x: e.clientX, y: e.clientY, el,
        timer: window.setTimeout(() => { const p = press; press = null; if (!p) return; swallowClick = true; show(p.el); }, LONG_PRESS),
      };
    };
    const onMove = (e: PointerEvent) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) cancelPress();
    };
    const onUp = () => {
      cancelPress();
      // Der Klick nach dem Loslassen gehoert zum langen Druecken, nicht zum Link.
      if (swallowClick) window.setTimeout(() => { swallowClick = false; }, 400);
    };
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const onContext = (e: Event) => {
      if (swallowClick || press || (isOpen && tipOf(e.target))) e.preventDefault();
    };
    const onScroll = () => { if (isOpen || timer) close(); };
    // Von der Seite geoeffnet (openTip, z. B. Builder nach Antippen): wie langes
    // Druecken, schliesst zusaetzlich nach 4 s.
    const onOpenRequest = (e: Event) => {
      const el = tipOf(e.target);
      if (!el) return;
      clear();
      void loadCard();
      show(el);
      timer = window.setTimeout(() => { timer = 0; if (anchor === el) close(); }, 4000);
    };

    const doc = document;
    const opt = { capture: true } as const;
    const passive = { capture: true, passive: true } as const;
    doc.addEventListener('pointerover', onOver, passive);
    doc.addEventListener('pointerout', onOut, passive);
    doc.addEventListener('focusin', onFocusIn, opt);
    doc.addEventListener('focusout', onFocusOut, opt);
    doc.addEventListener('keydown', onKey, opt);
    doc.addEventListener('pointerdown', onDown, passive);
    doc.addEventListener('pointermove', onMove, passive);
    doc.addEventListener('pointerup', onUp, passive);
    doc.addEventListener('pointercancel', onUp, passive);
    doc.addEventListener('click', onClick, opt);
    doc.addEventListener('contextmenu', onContext, opt);
    doc.addEventListener('dragstart', close, opt);
    doc.addEventListener(TIP_OPEN_EVENT, onOpenRequest);
    window.addEventListener('scroll', onScroll, passive);
    window.addEventListener('resize', close);
    return () => {
      close();
      doc.removeEventListener('pointerover', onOver, passive);
      doc.removeEventListener('pointerout', onOut, passive);
      doc.removeEventListener('focusin', onFocusIn, opt);
      doc.removeEventListener('focusout', onFocusOut, opt);
      doc.removeEventListener('keydown', onKey, opt);
      doc.removeEventListener('pointerdown', onDown, passive);
      doc.removeEventListener('pointermove', onMove, passive);
      doc.removeEventListener('pointerup', onUp, passive);
      doc.removeEventListener('pointercancel', onUp, passive);
      doc.removeEventListener('click', onClick, opt);
      doc.removeEventListener('contextmenu', onContext, opt);
      doc.removeEventListener('dragstart', close, opt);
      doc.removeEventListener(TIP_OPEN_EVENT, onOpenRequest);
      window.removeEventListener('scroll', onScroll, passive);
      window.removeEventListener('resize', close);
    };
  }, []);

  if (!open) return null;
  return createPortal(
    <Positioned key={open.key} rect={open.rect}>
      <Suspense fallback={null}>
        <TftTipCard spec={open.spec} note={open.note} />
      </Suspense>
    </Positioned>,
    document.body,
  );
}

// Rechts neben der Kachel, sonst links, sonst darunter/darueber — immer ganz im
// Bild. Misst nach jeder Groessenaenderung neu (Daten kommen nach).
function Positioned({ rect, children }: { rect: DOMRect; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const w = el.offsetWidth, h = el.offsetHeight;
      const vw = window.innerWidth, vh = window.innerHeight;
      const gap = 8, edge = 6;
      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
      let x: number, y: number;
      if (rect.right + gap + w <= vw - edge) {
        x = rect.right + gap;
        y = clamp(rect.top, edge, vh - h - edge);
      } else if (rect.left - gap - w >= edge) {
        x = rect.left - gap - w;
        y = clamp(rect.top, edge, vh - h - edge);
      } else {
        x = clamp(rect.left + rect.width / 2 - w / 2, edge, vw - w - edge);
        y = rect.bottom + gap + h <= vh - edge ? rect.bottom + gap : clamp(rect.top - gap - h, edge, vh - h - edge);
      }
      setPos(p => (p && p.x === x && p.y === y ? p : { x, y }));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rect]);

  return (
    <div
      ref={ref}
      id={CARD_ID}
      role="tooltip"
      className="fixed z-[200] w-[300px] max-w-[calc(100vw-12px)] max-h-[85vh] overflow-hidden rounded-lg border border-border-subtle bg-surface-base p-3 shadow-2xl pointer-events-none empty:hidden"
      style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  );
}

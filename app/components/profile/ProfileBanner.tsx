'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BannerGame, BannerId } from '../../lib/profile-banners';
import { BANNER_IMAGES } from './banner-images';

// Banner hinter dem Spielerkopf. Erstes Kind der Kopfzeile (Icon, Name, Rang);
// die Zeile bekommt dazu bannerRow(). Der Kasten selbst bleibt unveraendert:
//   - Die negativen Raender heben genau seinen Innenabstand auf. Aendert sich
//     p-3/sm:p-5 (TFT) oder p-4/sm:p-6 + mb-6 (LoL), hier mitziehen.
//   - Kein overflow-hidden am Kasten und kein z-index an den Geschwistern, sonst
//     wird das Ausklappfeld „Alle Saisons“ abgeschnitten oder verdeckt.
// Ohne Banner rendert das hier nichts, und der Kopf ist wie ohne die Funktion.
//
// Die Abdunklung folgt der Schrift: gemessen wird, wo der Text links endet und
// rechts beginnt (Klasse .profile-banner-scrim in globals.css). So bleibt jeder
// Name lesbar, und das Motiv bekommt immer allen freien Platz dazwischen.
// Textbloecke markieren: data-banner-text="left" | "right".

const SHAPE: Record<BannerGame, string> = {
  tft: '-inset-3 sm:-inset-5 rounded-[7px]',
  lol: '-inset-x-4 -top-4 -bottom-6 sm:-inset-x-6 sm:-top-6 rounded-t-[3px]',
};

export function bannerRow(id: BannerId | null | undefined): string {
  return id ? 'relative [&>*:not([data-banner],[data-banner-skip])]:relative' : '';
}

/** Rechte Kante der Schrift in el (Textzeilen und Knoepfe, nicht der Kasten).
 *  Ohne data-banner-skip: der Bearbeiten-Knopf hat eigenen Grund, und der
 *  Besitzer soll sein Banner genau so sehen wie jeder Besucher. */
function textEdge(el: Element): number {
  let edge = 0;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (walker.currentNode.parentElement?.closest('[data-banner-skip]')) continue;
    range.selectNodeContents(walker.currentNode);
    for (const r of range.getClientRects()) edge = Math.max(edge, r.right);
  }
  for (const b of el.querySelectorAll('button:not([data-banner-skip])')) edge = Math.max(edge, b.getBoundingClientRect().right);
  return Math.min(edge, el.getBoundingClientRect().right); // gekuerzte Namen zaehlen nur bis zum „…“
}

function fitScrim(layer: HTMLElement) {
  const row = layer.parentElement;
  const left = row?.querySelector('[data-banner-text="left"]');
  if (!row || !left) return;
  const box = layer.getBoundingClientRect();
  const right = row.querySelector<HTMLElement>('[data-banner-text="right"]');
  let edge = textEdge(left);
  let gap = 0;
  if (right?.offsetWidth) {
    const r = right.getBoundingClientRect();
    // Am Handy steht der rechte Block darunter: dann zaehlt die laengste Zeile.
    if (r.top >= left.getBoundingClientRect().bottom) edge = Math.max(edge, textEdge(right));
    else gap = Math.max(0, box.right - r.left) + 12;
  }
  const start = Math.max(0, edge - box.left) + 12;
  // Wenig Platz zwischen den Bloecken (kleine Tablets): kuerzer auslaufen, sonst
  // deckt die eine Abdunklung das Motiv der anderen zu. Unter 160 px bleibt nur
  // ein Streifen frei — der wird gedaempft, statt hell zwischen der Schrift zu stehen.
  const free = box.width - start - gap;
  const fade = Math.max(48, Math.min(170, free * 0.55));
  const dim = gap ? Math.max(0, Math.min(0.8, (160 - free) / 160)) : 0;
  layer.style.setProperty('--pb-l', `${Math.round(start)}px`);
  layer.style.setProperty('--pb-r', `${Math.round(gap)}px`);
  layer.style.setProperty('--pb-f', `${Math.round(fade)}px`);
  layer.style.setProperty('--pb-dim', dim.toFixed(2));
}

export default function ProfileBanner({ id, game }: { id: BannerId | null | undefined; game: BannerGame }) {
  return id ? <Layer key={id} id={id} game={game} /> : null;
}

function Layer({ id, game }: { id: BannerId; game: BannerGame }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const img = BANNER_IMAGES[id];

  // Nach jedem Rendern des Kopfs neu messen: Profi-Zeile, LIVE und Raenge kommen
  // nach, ohne dass sich die Breite der Spalten aendert.
  useLayoutEffect(() => { if (ref.current) fitScrim(ref.current); });
  useEffect(() => {
    const layer = ref.current;
    if (!layer?.parentElement) return;
    const fit = () => fitScrim(layer);
    const watch = new ResizeObserver(fit);
    watch.observe(layer.parentElement);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => watch.disconnect();
  }, []);

  return (
    <div ref={ref} data-banner={game} aria-hidden="true" className={`absolute overflow-hidden pointer-events-none select-none ${SHAPE[game]}`}>
      <picture>
        <source media="(max-width: 639px)" srcSet={img.mobile} />
        <img
          src={img.wide}
          alt=""
          decoding="async"
          draggable={false}
          ref={el => { if (el?.complete && el.naturalWidth) setShown(true); }}
          onLoad={() => setShown(true)}
          className={`absolute inset-0 w-full h-full object-cover object-[50%_25%] sm:object-center transition-opacity duration-500 motion-reduce:transition-none ${shown ? 'opacity-100' : 'opacity-0'}`}
        />
      </picture>
      <div className={`profile-banner-scrim absolute inset-0 transition-opacity duration-500 motion-reduce:transition-none ${shown ? 'opacity-100' : 'opacity-0'}`} />
    </div>
  );
}

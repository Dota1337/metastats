// Kennzeichen fuer die Infokarte beim Drueberfahren (TftTipHost, app/tft/layout.tsx).
//
// Eine Kachel (Unit, Item, Synergie, Augment) bekommt nur ein Attribut
// `data-tft-tip`; EINE Karte im TFT-Layout reagiert darauf (Ereignis-Weitergabe am
// document, keine Huelle um die Kachel, keine Layout-Verschiebung). Wie MetaTFT:
// Faehigkeit, Werte, Freischaltung bzw. Wirkung, Werte, Rezept.
//
// Format kurz, weil es an tausenden Kacheln steht: `u:DA_Jinx19*2@18`
// (Art:Kennung, *Stern ab 2, @Set nur ausserhalb des laufenden Sets).
//
// Notschalter NEXT_PUBLIC_TFT_HOVER_CARD=0 (+ Redeploy): kein Kennzeichen, die
// Kachel bekommt wieder ihren Browser-Titel. Nie Titel UND Kennzeichen am selben
// Element — sonst stehen zwei Hinweise uebereinander.
import { CURRENT_SET } from './current-set';

export type TipKind = 'unit' | 'item' | 'trait' | 'augment';
export const TIP_ATTR = 'data-tft-tip';
export const TIP_SELECTOR = `[${TIP_ATTR}]`;

const CODE: Record<TipKind, string> = { unit: 'u', item: 'i', trait: 't', augment: 'a' };
const KIND: Record<string, TipKind> = { u: 'unit', i: 'item', t: 'trait', a: 'augment' };

export interface TipSpec {
  kind: TipKind;
  id: string;
  /** Sternstufe der Kachel (nur Units), sonst null. */
  star: number | null;
  /** Set der Daten; laufendes Set, wenn nicht anders angegeben. */
  set: number;
}

export function tipEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TFT_HOVER_CARD !== '0';
}

export function tipValue(kind: TipKind, id: string, opts: { star?: number | null; set?: number | null } = {}): string {
  const star = opts.star != null && opts.star > 1 ? `*${Math.round(opts.star)}` : '';
  const set = opts.set != null && Number.isInteger(opts.set) && opts.set !== CURRENT_SET ? `@${opts.set}` : '';
  return `${CODE[kind]}:${id}${star}${set}`;
}

/**
 * Attribute fuer eine Kachel: Kennzeichen, oder bei abgeschalteter Karte der
 * Browser-Titel (`title`). Ohne Kennung: nichts.
 */
export function tipAttrs(
  kind: TipKind,
  id: string | null | undefined,
  opts: { star?: number | null; set?: number | null; title?: string | null; note?: string | null } = {},
): { 'data-tft-tip'?: string; 'data-tft-tip-note'?: string; title?: string } {
  if (!id) return opts.title ? { title: opts.title } : {};
  if (!tipEnabled()) return opts.title ? { title: opts.title } : {};
  const out: { 'data-tft-tip': string; 'data-tft-tip-note'?: string } = { [TIP_ATTR]: tipValue(kind, id, opts) };
  // Zusatzzeile unten in der Karte: Werte, die bisher nur im Browser-Titel der
  // Kachel standen (Ø-Platz, Top 4, Spiele) und sonst verloren gingen.
  if (opts.note) out[TIP_NOTE_ATTR] = opts.note;
  return out;
}

export const TIP_NOTE_ATTR = 'data-tft-tip-note';

/** Ereignis, mit dem eine Seite die Karte selbst oeffnet (Builder: Antippen = Item anlegen + Karte). */
export const TIP_OPEN_EVENT = 'tft-tip:open';

/** Karte fuer ein gekennzeichnetes Element oeffnen (schliesst nach 4 s oder beim naechsten Tippen). */
export function openTip(el: Element | null | undefined): void {
  if (!el || !tipEnabled()) return;
  el.dispatchEvent(new CustomEvent(TIP_OPEN_EVENT, { bubbles: true }));
}

const RE = /^([uita]):(.+?)(?:\*(\d))?(?:@(\d+))?$/;

export function parseTip(raw: string | null | undefined): TipSpec | null {
  const m = RE.exec(String(raw ?? ''));
  if (!m || !KIND[m[1]] || !m[2]) return null;
  return {
    kind: KIND[m[1]],
    id: m[2],
    star: m[3] ? Number(m[3]) : null,
    set: m[4] ? Number(m[4]) : CURRENT_SET,
  };
}

// Lage der Overlays im Spielbild. Reine Rechnung (placement.test.ts); die
// Fenster-Aufrufe stehen im Hintergrundfenster und im Gegner-Overlay.
//
// Das Spielbild ist eine zentrierte 16:9-Flaeche (Balken bei anderen
// Seitenverhaeltnissen). Alle Lagen sind Anteile dieser Flaeche, damit sie
// einen Aufloesungswechsel ueberstehen.
export interface GameRect { ox: number; oy: number; bw: number; bh: number }
export interface Frac { x: number; y: number }
export interface Box { left: number; top: number; width?: number; height?: number }

export function rectFromGame(width: number | null | undefined, height: number | null | undefined): GameRect | null {
  const W = Number(width);
  const H = Number(height);
  if (!(W > 0) || !(H > 0)) return null;
  const bw = Math.min(W, (H * 16) / 9);
  const bh = (bw * 9) / 16;
  return { ox: (W - bw) / 2, oy: (H - bh) / 2, bw, bh };
}

// Shop-Leiste: unten zwischen ca. 24 % und 77,5 % der Breite. [x, y, Breite, Hoehe]
export const SHOP_PLACE = [0.24, 0.80, 0.535, 0.11] as const;

// Bis 0.8.5: Gegner-Overlay als eigene Spalte neben der Spielerliste
// (matchupPos, Verschiebe-Modus). Ab 0.9 liegt es auf der Spielerliste
// (scoreboardBox); die Werte bleiben fuer den Rueckweg auf 0.8.5.
export const MATCHUP_DEFAULT: Frac = { x: 0.76, y: 0.15 };
export const MATCHUP_WIDTH = 0.105;
// Mindestens dieser Streifen der Hoehe bleibt im Spielbild sichtbar.
const MIN_VISIBLE_H = 0.05;

// Gespeicherte Lage auf den sichtbaren Bereich begrenzen; Unsinn (keine Zahl)
// faellt auf die Standardlage zurueck.
export function clampPos(p: Partial<Frac> | null | undefined): Frac {
  const x = Number(p?.x);
  const y = Number(p?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ...MATCHUP_DEFAULT };
  return {
    x: Math.min(Math.max(x, 0), 1 - MATCHUP_WIDTH),
    y: Math.min(Math.max(y, 0), 1 - MIN_VISIBLE_H),
  };
}

export function matchupFrac(saved: Partial<Frac> | null | undefined): Frac {
  return saved ? clampPos(saved) : { ...MATCHUP_DEFAULT };
}

export function toPixels(f: Frac, r: GameRect): { left: number; top: number } {
  return { left: r.ox + r.bw * f.x, top: r.oy + r.bh * f.y };
}

export function toFrac(left: number, top: number, r: GameRect): Frac {
  return { x: (left - r.ox) / r.bw, y: (top - r.oy) / r.bh };
}

// Fensterlage in Pixeln. Das Gegner-Overlay bekommt nur die Lage: Breite und
// Hoehe setzt es selbst nach seinem Inhalt (fitSelf rechnet die Bildschirm-
// Skalierung mit ein, die Spielfenster-Angaben hier tun das nicht).
// Item-Auswahl: Leiste ueber den Karten, unten mittig. Masse wie MetaTFT (im
// Paket 0.2.768 gemessen): 1320 x 375 bei 1080 Pixeln Bildhoehe.
export const ITEMS_SIZE = { w: 1320 / 1080, h: 375 / 1080 } as const;

export function overlayBox(name: 'shop' | 'matchup' | 'items', r: GameRect, saved: Partial<Frac> | null | undefined): Box {
  if (name === 'items') {
    const width = r.bh * ITEMS_SIZE.w;
    const height = r.bh * ITEMS_SIZE.h;
    return { left: r.ox + (r.bw - width) / 2, top: r.oy + r.bh - height, width, height };
  }
  if (name === 'shop') {
    const [x, y, w, h] = SHOP_PLACE;
    return { left: r.ox + r.bw * x, top: r.oy + r.bh * y, width: r.bw * w, height: r.bh * h };
  }
  return toPixels(matchupFrac(saved), r);
}

// ---- Riots Spielerliste (Gegner-Markierung ab 0.9) ------------------------
// Masse bei 1080 Pixeln Bildhoehe, wie MetaTFT (Paket 0.2.768): Liste am
// rechten Rand, 300 breit, erste Zeile bei 168, Zeilen 80 hoch, die eigene 91.
// Links davon ein Streifen fuer die Scout-Angaben (Rang, letzte Spiele).
export const SCOREBOARD = { base: 1080, top: 168, width: 300, row: 80, ownRow: 91, rows: 8, scout: 130 } as const;
export const SCOREBOARD_HEIGHT = (SCOREBOARD.rows - 1) * SCOREBOARD.row + SCOREBOARD.ownRow;

// Feinregler (Einstellungen): Verschiebung in Anteilen der Bildhoehe, Groesse
// als Faktor (Riots Oberflaechen-Skalierung).
export interface Nudge { dx: number; dy: number; scale: number }
export const NUDGE_DEFAULT: Nudge = { dx: 0, dy: 0, scale: 1 };
export const NUDGE_RANGE = { shift: 0.06, scaleMin: 0.7, scaleMax: 1.3 } as const;

export function clampNudge(n: Partial<Nudge> | null | undefined): Nudge {
  const lim = (v: unknown, lo: number, hi: number, d: number) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  return {
    dx: lim(n?.dx, -NUDGE_RANGE.shift, NUDGE_RANGE.shift, 0),
    dy: lim(n?.dy, -NUDGE_RANGE.shift, NUDGE_RANGE.shift, 0),
    scale: lim(n?.scale, NUDGE_RANGE.scaleMin, NUDGE_RANGE.scaleMax, 1),
  };
}

// Fenster ueber der Spielerliste samt Scout-Streifen, in Spielfenster-Pixeln.
// Die Liste haengt am rechten Rand des ganzen Spielfensters und skaliert mit
// dessen Hoehe (wie MetaTFT); bei Balken anderer Seitenverhaeltnisse hilft der
// Feinregler.
export function scoreboardBox(r: GameRect, nudge: Partial<Nudge> | null | undefined): Required<Box> {
  const n = clampNudge(nudge);
  const W = r.bw + 2 * r.ox;
  const H = r.bh + 2 * r.oy;
  const unit = (H / SCOREBOARD.base) * n.scale;
  const width = (SCOREBOARD.width + SCOREBOARD.scout) * unit;
  return {
    left: W - width + n.dx * H,
    top: (H * SCOREBOARD.top) / SCOREBOARD.base + n.dy * H,
    width,
    height: SCOREBOARD_HEIGHT * unit,
  };
}

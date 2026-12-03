// Faehigkeit und Grundwerte einer Unit, aus public/tft-unit-info-{set}.json
// (scripts/refresh-unit-info.mjs: Text von tactics.tools, Werte von
// CommunityDragon). Die Unit-Detailseite bekommt ihren Teil mit dem ersten
// HTML (tft-unit-info-server.ts); fehlt er, laedt der Browser die Datei.
// Erfundene Werte gibt es nie — fehlt etwas, zeigt die Karte es nicht.

import { CURRENT_SET } from './current-set';
import type { Lang } from './lang-path';

export interface UnitBaseStats {
  hp: number | null; mana: number | null; initialMana: number | null;
  armor: number | null; magicResist: number | null; attackSpeed: number | null;
  damage: number | null; critChance: number | null; critMultiplier: number | null;
  range: number | null;
}

export interface UnitInfoEntry {
  /** Name der Unit je Sprache (Suchleiste von „What to build"). */
  name?: Partial<Record<Lang, string>>;
  stats: UnitBaseStats | null;
  /** Rolle (Kennung in UnitInfoFile.roles), ab Set 19 aus MetaTFT. */
  role?: string;
  /** Angriffsschaden je Stern aus Riots Kurve; [grundwert] = nur 1★ gesichert. */
  adByStar?: number[];
  ability: { name: Partial<Record<Lang, string>>; desc: Partial<Record<Lang, string>> };
  /** Basis-Unit: IDs ihrer Formen (Lux). */
  forms?: string[];
  /** Form: ID der Basis und Name der Form je Sprache. */
  formOf?: string;
  form?: Partial<Record<Lang, string>>;
}

/** Ressource einer Rolle: Mana, Munition, Wut, Zeit oder keine. */
export type UnitResource = 'mana' | 'ammo' | 'rage' | 'time' | 'none';

export interface UnitRole {
  name: Partial<Record<Lang, string>>;
  desc: Partial<Record<Lang, string>>;
  resource: UnitResource | null;
}

export interface UnitInfoFile {
  set: number;
  source: string;
  fetchedAt: string;
  roles?: Record<string, UnitRole>;
  units: Record<string, UnitInfoEntry>;
}

// Ein Abruf je Set und Seitenaufruf (Infokarte, Unit-Seite, Builder teilen ihn).
const cached = new Map<number, Promise<UnitInfoFile | null>>();

export function loadUnitInfo(set: number = CURRENT_SET): Promise<UnitInfoFile | null> {
  let p = cached.get(set);
  if (!p) {
    p = fetch(`/tft-unit-info-${set}.json`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && typeof j === 'object' && j.units && Number(j.set) === set ? (j as UnitInfoFile) : null))
      .catch(() => null);
    cached.set(set, p);
  }
  return p;
}

/**
 * Werte fuer die Anzeige (Unit-Seite und Infokarte), ohne falsche Zahlen:
 * - 0 heisst „fehlt" (Sona hat kein Leben und keinen Angriff in der Quelle).
 * - Angriffsschaden je Stern aus Riots Kurve (adByStar), sonst x1,5 je Stern
 *   (aeltere Dateien ohne Kurve, Regel gegen MetaTFT geprueft).
 * - Mana Start/Max nur, wenn die Rolle Mana nutzt (Kennen/Olaf: keins,
 *   Gnar/Jhin: Munition, Smeech: Zeit) oder keine Rolle bekannt ist.
 * - Ohne Angriffsschaden auch kein Angriffstempo.
 */
export interface UnitDisplayStats {
  hp: number[] | null;
  ad: number[] | null;
  mana: { start: number; max: number } | null;
  attackSpeed: number | null;
  armor: number | null;
  magicResist: number | null;
  range: number | null;
  critChance: number | null;
  critMultiplier: number | null;
}

const positive = (v: number | null | undefined): number | null => (typeof v === 'number' && v > 0 ? v : null);

export function unitDisplayStats(entry: UnitInfoEntry | null | undefined, file: UnitInfoFile | null | undefined, fallback?: UnitBaseStats | null): UnitDisplayStats | null {
  const s = entry?.stats ?? fallback ?? null;
  if (!s) return null;
  const hp = positive(s.hp);
  const damage = positive(s.damage);
  const resource = entry?.role ? file?.roles?.[entry.role]?.resource ?? null : null;
  const manaUsed = resource == null || resource === 'mana';
  const ad = damage == null ? null
    : entry?.adByStar?.length ? entry.adByStar.map(v => Math.round(v))
    : statByStar(damage, STAR_AD);
  return {
    hp: statByStar(hp, STAR_HP),
    ad,
    mana: manaUsed && positive(s.mana) != null ? { start: s.initialMana ?? 0, max: s.mana! } : null,
    attackSpeed: damage == null ? null : positive(s.attackSpeed),
    armor: s.armor ?? null,
    magicResist: s.magicResist ?? null,
    range: positive(s.range),
    critChance: positive(s.critChance),
    critMultiplier: positive(s.critMultiplier),
  };
}

/** Text in der gewaehlten Sprache, sonst Englisch. */
export function pickLang<T>(m: Partial<Record<Lang, T>> | undefined, lang: Lang): T | undefined {
  return m?.[lang] ?? m?.en;
}

// ─── Werte je Stern ─────────────────────────────────────────────────────────
// Leben x1,8 und Angriffsschaden x1,5 je Stern (Spielregel; gegen MetaTFT
// geprueft: Lux 900/1620/2916 und 40/60/90). Alle anderen Werte bleiben.
export const STAR_HP = 1.8;
export const STAR_AD = 1.5;
export const statByStar = (base: number | null, factor: number, stars = 3): number[] | null =>
  base == null ? null : Array.from({ length: stars }, (_, i) => Math.round(base * factor ** i));

// ─── Faehigkeits-Text ───────────────────────────────────────────────────────
// Markup von tactics.tools: <bright>, <colormagic>/<colormagical>,
// <colorphysical>, <colorhealth>, <colorstat>, <keyword>, <dim>, <rules>,
// <row>, <br>, Symbole %i:scaleAP%. Unbekannte Tags fallen weg, ihr Text bleibt.

export type AbilityStyle = 'bright' | 'magic' | 'physical' | 'health' | 'stat' | 'keyword' | 'dim' | 'rules';

export type AbilitySeg =
  | { k: 'text'; text: string; style: AbilityStyle | null }
  // "375/565/6500": Werte je Stern, damit die Karte den gewaehlten hervorhebt.
  | { k: 'stars'; values: string[]; suffix: string; style: AbilityStyle | null }
  | { k: 'icon'; icon: string; style: AbilityStyle | null };

const TAG_STYLE: Record<string, AbilityStyle> = {
  bright: 'bright', colormagic: 'magic', colormagical: 'magic', colorphysical: 'physical',
  colorhealth: 'health', colorstat: 'stat', keyword: 'keyword', dim: 'dim', rules: 'rules',
};
// Die Regel-Erklaerung ("Burn: …") beginnt eine eigene Zeile. <row> steht
// bei tactics.tools mitten im Satz ("<row>Gain </row><row>2</row>") — inline.
const BLOCK_TAGS = new Set(['rules']);

const NUM = String.raw`\d+(?:[.,]\d+)?`;
const STARS_RE = new RegExp(String.raw`(${NUM}%?)((?:\s*\/\s*${NUM}%?){1,3})(%?)`, 'g');

function pushText(line: AbilitySeg[], text: string, style: AbilityStyle | null) {
  if (!text) return;
  let last = 0;
  for (const m of text.matchAll(STARS_RE)) {
    const values = [m[1], ...m[2].split('/').slice(1)].map(v => v.trim());
    if (m.index! > last) line.push({ k: 'text', text: text.slice(last, m.index), style });
    line.push({ k: 'stars', values, suffix: m[3] || '', style });
    last = m.index! + m[0].length;
  }
  if (last < text.length) line.push({ k: 'text', text: text.slice(last), style });
}

/** Zeilen aus Segmenten; leere Zeilen trennen Absaetze. */
export function parseAbilityDesc(raw: string | null | undefined): AbilitySeg[][] {
  const lines: AbilitySeg[][] = [[]];
  if (!raw) return [];
  const stack: AbilityStyle[] = [];
  const cur = () => lines[lines.length - 1];
  const newLine = () => { if (cur().length) lines.push([]); };
  const style = () => (stack.length ? stack[stack.length - 1] : null);
  const re = /<(\/?)([a-zA-Z]+)[^>]*>|%i:(\w+)%/g;
  const src = String(raw).replace(/\r/g, '').replace(/\\n/g, '\n');
  // Nach einem Block geht es in der naechsten Zeile weiter; ein <br> direkt
  // danach ist dieser Umbruch und keine Leerzeile.
  let breakNext = false;
  const text = (part: string) => {
    if (!part) return;
    if (breakNext && part.trim()) { newLine(); breakNext = false; }
    pushText(cur(), part, style());
  };
  let last = 0;
  for (const m of src.matchAll(re)) {
    src.slice(last, m.index).split('\n').forEach((part, i) => { if (i > 0) lines.push([]); text(part); });
    last = m.index! + m[0].length;
    if (m[3]) {
      if (breakNext) { newLine(); breakNext = false; }
      cur().push({ k: 'icon', icon: m[3], style: style() });
      continue;
    }
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag === 'br') {
      if (breakNext) { newLine(); breakNext = false; } else lines.push([]);
      continue;
    }
    if (BLOCK_TAGS.has(tag)) { if (closing) breakNext = true; else newLine(); }
    const st = TAG_STYLE[tag];
    if (st) {
      if (closing) { const at = stack.lastIndexOf(st); if (at >= 0) stack.splice(at, 1); }
      else stack.push(st);
    }
  }
  text(src.slice(last));
  // Leerraum an Zeilenraendern weg, mehrere Leerzeilen zu einer.
  const out: AbilitySeg[][] = [];
  for (const l of lines) {
    const segs = l.filter(s => s.k !== 'text' || s.text.length);
    if (segs[0]?.k === 'text') segs[0] = { ...segs[0], text: segs[0].text.replace(/^\s+/, '') };
    const end = segs[segs.length - 1];
    if (end?.k === 'text') segs[segs.length - 1] = { ...end, text: end.text.replace(/\s+$/, '') };
    const clean = segs.filter(s => s.k !== 'text' || s.text.length);
    if (!clean.length && (!out.length || !out[out.length - 1].length)) continue;
    out.push(clean);
  }
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

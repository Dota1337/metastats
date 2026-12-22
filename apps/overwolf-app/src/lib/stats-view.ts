// Reiter Units, Unlocks, Items, Tables und Kacheln (ab 0.10): Adressen,
// Signaturen und das, was die App mit den fertigen Server-Zeilen tun darf —
// filtern, in der gelieferten Reihenfolge zeigen, blaettern. Inhalt (Zeilen,
// Reihenfolge je Sortierung, Buchstaben, Farben, Texte) rechnet der Server.
// Reine Rechnung (stats-view.test.ts).
import type {
  CompanionDeltaSide, CompanionItemHolder, CompanionItemListRow, CompanionLookups, CompanionLootRow, CompanionUnitBuildSort,
  CompanionUnitBuildsTable,
} from '../../../../app/lib/companion-types.ts';
import { familyDeltaFromSums } from '../../../../app/lib/tft-patch-delta-core.ts';

/** Was der Server fuer Units/Items/Delta filtert: Rang, Tage, Region (Patch ist immer der aktuelle). */
export interface StatsFilter { bucket: string; days: number; region: string }

const enc = encodeURIComponent;

export const statsSig = (f: StatsFilter): string => `${f.bucket}|${f.days}|${f.region}`;
// Feste Reihenfolge der Parameter: gleiche Kombination = gleiche Edge-Kopie.
const statsQuery = (f: StatsFilter) => `list=2&bucket=${enc(f.bucket)}&days=${f.days}&region=${enc(f.region)}`;

export const unitListPath = (f: StatsFilter) => `/api/companion/v1/units?${statsQuery(f)}`;
export const itemListPath = (f: StatsFilter) => `/api/companion/v1/items?${statsQuery(f)}`;
export const unitDetailPath = (id: string, f: StatsFilter, lang: string) => `/api/companion/v1/units?${statsQuery(f)}&id=${enc(id)}&lang=${enc(lang)}`;
// star 0 = alle Sterne, n 0 = alle Itemzahlen (der Server nimmt 1–4 bzw. 1–3, sonst „alle").
export const unitBuildsPath = (id: string, f: StatsFilter, star: number | null, n: number | null) =>
  `/api/companion/v1/units?list=2&part=builds&id=${enc(id)}&star=${star ?? 0}&n=${n ?? 0}&bucket=${enc(f.bucket)}&region=${enc(f.region)}&days=${f.days}`;
// Δ ohne Tage: der ganze aktuelle Patch gegen den vorigen. Comps bringen dazu die
// Tageswerte der Uebersicht mit (tiles=days, alle sieben Zeitfenster in einer Antwort).
export const deltaPath = (entity: 'unit' | 'item' | 'comp', f: StatsFilter) => `/api/companion/v1/delta?entity=${entity}&bucket=${enc(f.bucket)}&region=${enc(f.region)}${entity === 'comp' ? '&tiles=days' : ''}`;
// Comps ab 0.11.2 mit eigener Kennung: eine gemerkte Antwort aus 0.11.1 traegt keine Tageswerte.
export const deltaSig = (entity: 'unit' | 'item' | 'comp', f: StatsFilter): string => `${f.bucket}|${f.region}${entity === 'comp' ? '|days' : ''}`;
export const tablesPath = (lang: string) => `/api/companion/v1/tables?lang=${enc(lang)}`;
export const lookupsPath = (lang: string) => `/api/companion/v1/lookups?v=2&lang=${enc(lang)}&plants=1`;
export const detailSig = (id: string, f: StatsFilter, lang: string): string => `${id}|${statsSig(f)}|${lang}`;
export const buildsSig = (id: string, f: StatsFilter, star: number | null, n: number | null): string => `${id}|${star ?? 0}|${n ?? 0}|${statsSig(f)}`;

export function isFresh(e: { sig: string; fetchedAt: number } | null | undefined, sig: string, ttlMs: number, now = Date.now()): boolean {
  return !!e && e.sig === sig && now - e.fetchedAt < ttlMs;
}

/** Retry-After (Sekunden oder HTTP-Datum) in Millisekunden, zwischen 2 s und 2 min. */
export function retryAfterMs(header: string | null | undefined, fallbackMs: number, now = Date.now()): number {
  const raw = (header ?? '').trim();
  let ms = fallbackMs;
  if (/^\d+(\.\d+)?$/.test(raw)) ms = Number(raw) * 1000;
  else if (raw) {
    const at = Date.parse(raw);
    if (Number.isFinite(at)) ms = at - now;
  }
  return Math.min(120_000, Math.max(2_000, ms));
}

// ---- Units-Liste -----------------------------------------------------------

/** Kosten-Knoepfe wie die Seite: 1–5 immer, dazu jede weitere Kosten der Zeilen (z. B. 7). */
export function unitCostOptions(rows: ReadonlyArray<{ id: string }>, lk: CompanionLookups | null): number[] {
  const set = new Set([1, 2, 3, 4, 5]);
  for (const r of rows) {
    const c = lk?.champions[r.id]?.cost;
    if (typeof c === 'number' && Number.isInteger(c) && c >= 1) set.add(c);
  }
  return [...set].sort((a, b) => a - b);
}

/** Trait-Auswahl: Synergien der Zeilen, nach Anzeigename. */
// Champions tragen ihre Synergien als englische Namen (wie das Bundle), die
// Synergie-Liste ist nach Kennung abgelegt und fuehrt denselben englischen Namen.
// Zuordnung ueber diesen Namen, nicht ueber ein Muster der Kennung.
const traitIdCache = new WeakMap<object, Map<string, string>>();
export function traitIdOf(lk: CompanionLookups | null, nameOrId: string): string | null {
  if (!lk) return null;
  if (lk.traits[nameOrId]) return nameOrId;
  let byName = traitIdCache.get(lk.traits);
  if (!byName) {
    byName = new Map();
    for (const [id, t] of Object.entries(lk.traits)) if (t?.name && !byName.has(t.name)) byName.set(t.name, id);
    traitIdCache.set(lk.traits, byName);
  }
  return byName.get(nameOrId) ?? null;
}

/** Synergie-Kennungen einer Unit (Reihenfolge wie im Bundle). */
export function unitTraitIds(lk: CompanionLookups | null, id: string): string[] {
  return (lk?.champions[id]?.traits ?? []).map(n => traitIdOf(lk, n)).filter((x): x is string => !!x);
}

export function unitTraitOptions(rows: ReadonlyArray<{ id: string }>, lk: CompanionLookups | null, lang: string): Array<{ value: string; label: string }> {
  const seen = new Map<string, string>();
  for (const r of rows) {
    for (const tr of unitTraitIds(lk, r.id)) {
      const name = lk?.traits[tr]?.name;
      if (!name || /^choose trait$/i.test(name.trim()) || seen.has(tr)) continue;
      seen.set(tr, lk?.traits[tr]?.label || name);
    }
  }
  return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, lang));
}

/** „Name (Synergie)" fuer gleich benannte Units (Akali). */
export function unitLabel(id: string, twin: string | undefined, lk: CompanionLookups | null): string {
  const c = lk?.champions[id];
  const name = c?.label || c?.name || id.replace(/^(?:TFT\d*|DA)_(?:\d+_)?/, '').replace(/\d+$/, '');
  return twin ? `${name} (${twin})` : name;
}

export interface UnitPick { cost: number; trait: string | null; query: string }

/** Kosten, Synergie und Suche (Name, Anzeigename, Kennung) — Reihenfolge bleibt die des Servers. */
export function filterUnits<T extends { id: string; twin?: string }>(rows: readonly T[], p: UnitPick, lk: CompanionLookups | null): T[] {
  const q = p.query.trim().toLowerCase();
  return rows.filter(r => {
    const ch = lk?.champions[r.id];
    if (p.cost && ch?.cost !== p.cost) return false;
    if (p.trait && !unitTraitIds(lk, r.id).includes(p.trait)) return false;
    if (!q) return true;
    return (ch?.name ?? '').toLowerCase().includes(q) || unitLabel(r.id, r.twin, lk).toLowerCase().includes(q) || r.id.toLowerCase().includes(q);
  });
}

// ---- Δ zum Vorpatch --------------------------------------------------------

export type DeltaCell = { kind: 'new' } | { kind: 'none' } | { kind: 'value'; d: number };

/** Δ einer Unit/eines Items; null = kein Vergleichspaar (Spalte/Pfeile aus). */
export function rowDelta(side: CompanionDeltaSide | null | undefined, key: string): DeltaCell | null {
  if (!side?.pair) return null;
  const r = side.rows?.[key];
  if (!r) return { kind: 'none' };
  if (r[1] === 1) return { kind: 'new' };
  return r[0] == null ? { kind: 'none' } : { kind: 'value', d: r[0] };
}

/**
 * Δ einer Comp aus den Seiten-Summen des Servers ueber die Familien-Schluessel dk
 * bzw. dkc — mit derselben Formel wie die Seite (familyDeltaFromSums aus
 * tft-patch-delta-core.ts, beide Seiten ab 150 Spielen). null = kein Paar oder zu wenig Spiele.
 */
export function compDelta(side: CompanionDeltaSide | null | undefined, c: { key: string; dk?: string[]; dkc?: string[] }): number | null {
  if (!side?.pair || !side.sums) return null;
  const keys = side.assign === 'catalog' ? c.dkc ?? [c.key] : c.dk ?? [c.key];
  return familyDeltaFromSums(side.sums, keys)?.deltaAvgPlace ?? null;
}

/** Vorzeichen mit echtem Minus (U+2212), zwei Stellen; zero = Text fuer 0. */
export function fmtSigned(v: number, zero = '0.00'): string {
  const r = Number(v.toFixed(2));
  if (r === 0) return zero;
  return r < 0 ? `−${Math.abs(r).toFixed(2)}` : `+${r.toFixed(2)}`;
}

/** Ab |Δ| 0,02 zeigt die Items-Seite einen Pfeil (TREND_MIN). */
export const ITEM_TREND_MIN = 0.02;

// ---- Items -----------------------------------------------------------------

/** Art-Auswahl (leer = alle) und Suche (Anzeigename oder Kennung). Reihen ordnet groupItemTierRows. */
export function filterItems(rows: readonly CompanionItemListRow[], kinds: readonly string[], query: string, lk: CompanionLookups | null): CompanionItemListRow[] {
  const q = query.trim().toLowerCase();
  const all = kinds.length === 0 || kinds.length >= 5;
  return rows.filter(r => (all || kinds.includes(r.kind))
    && (!q || `${lk?.items[r.id]?.label ?? ''} ${lk?.items[r.id]?.name ?? ''}`.toLowerCase().includes(q) || r.id.toLowerCase().includes(q)));
}

/** Traeger-Block wie die Seite: Umschalter nur mit holdersCommon; Ueberschrift „beste" nur, wenn ein Traeger ein Δ hat. */
export function holderView(row: CompanionItemListRow, choice: 'delta' | 'common'): { list: CompanionItemHolder[]; toggle: boolean; best: boolean; view: 'delta' | 'common' } {
  const toggle = (row.holdersCommon?.length ?? 0) > 0;
  const view = toggle ? choice : 'delta';
  const list = (view === 'common' ? row.holdersCommon ?? [] : row.holders).slice(0, 10);
  return { list, toggle, best: view === 'delta' && row.holders.some(x => x[2] != null), view };
}

/** Platzverteilung: Platz 1, Platz 2–4, Platz 5–8 als Anteile. */
export function placeShares(win: number | null, top4: number | null): [number, number, number] | null {
  if (win == null || top4 == null) return null;
  return [win, Math.max(0, top4 - win), Math.max(0, 1 - top4)];
}

// ---- Unit-Detail: Build- und Item-Tabelle ----------------------------------

export const BUILD_PAGE = 15;
export const BUILD_MORE = 30;

export function buildSort(table: CompanionUnitBuildsTable, chosen: CompanionUnitBuildSort | null): CompanionUnitBuildSort {
  return chosen && table.sorts.includes(chosen) ? chosen : table.sorts[0] ?? 'games';
}

/** Zeilen-Indizes in der Reihenfolge des Servers fuer die Sortierung, gefiltert nach Item bzw. Art. */
export function buildTableRows(
  table: CompanionUnitBuildsTable, tab: 'builds' | 'items', sort: CompanionUnitBuildSort,
  o: { kind: string; withItem: string | null },
): number[] {
  const rows = table[tab];
  const order = table.order[tab]?.[sort] ?? rows.map((_, i) => i);
  return order.filter(i => {
    const r = rows[i];
    if (!r) return false;
    if (tab === 'builds') return !o.withItem || r.items.includes(o.withItem);
    return o.kind === 'all' || r.kind === o.kind;
  });
}

// ---- Loot-Tabellen (Aufteilung wie TablesView der Seite) -------------------

export interface LootBlock { label: string | null; rows: CompanionLootRow[] }

const LOOT_SPLIT_AT = 10;

// Ein einzelner Block mit mehr als 10 Zeilen wird zwischen zwei verschiedenen
// Bedingungen geteilt, nahe der Mitte (splitAtGroup), nie mitten in einer Gruppe.
export function lootBlocks(subs: ReadonlyArray<{ label: string | null; rows: CompanionLootRow[] }>): LootBlock[] {
  if (subs.length !== 1 || subs[0].rows.length <= LOOT_SPLIT_AT) return subs.map(s => ({ label: s.label, rows: s.rows }));
  const { label, rows } = subs[0];
  const key = (r: CompanionLootRow) => r.cond ?? null;
  let cut = -1;
  for (let i = 1; i < rows.length; i++) {
    if (key(rows[i]) === key(rows[i - 1])) continue;
    if (cut < 0 || Math.abs(i - rows.length / 2) < Math.abs(cut - rows.length / 2)) cut = i;
  }
  if (cut < 0) return [{ label, rows }];
  return [{ label, rows: rows.slice(0, cut) }, { label: null, rows: rows.slice(cut) }];
}

/** Ab vier Bloecken zwei Spalten: Teilstelle, an der beide etwa gleich hoch sind (columnCut). */
export function lootColumnCut(blocks: readonly LootBlock[]): number {
  const size = blocks.map(b => b.rows.length + (b.label ? 1 : 0));
  const total = size.reduce((a, b) => a + b, 0);
  let best = 1;
  let bestDiff = Infinity;
  let left = 0;
  for (let k = 1; k < blocks.length; k++) {
    left += size[k - 1];
    const diff = Math.abs(total - 2 * left);
    if (diff <= bestDiff) { best = k; bestDiff = diff; }
  }
  return best;
}

/** Breite der linken Spalte: Bedingung > Chance > keine. */
export function lootLeft(rows: readonly CompanionLootRow[]): 'cond' | 'chance' | null {
  return rows.some(r => r.cond) ? 'cond' : rows.some(r => r.chance != null) ? 'chance' : null;
}

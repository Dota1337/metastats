// Startdaten der Comps-Liste und -Uebersicht (seo/initial-data.ts compsStart)
// schlank und gepackt. Sie machten ~80 % des HTML aus (gemessen 10.12.2026 an
// der Live-Seite: 1,2 MB roh / 154 KB br5; gekuerzt + gepackt 274 KB / 92 KB).
//
// 1. startCompRow: was die Standardansicht nicht liest, faellt weg — fuenf
//    Unit-Felder (rechnet nur die API), Komponenten in topItems (die Liste zeigt
//    nur fertige Items, shownItems) und carryItems (liest nur die Detailseite,
//    mit eigenem Abruf). tft-comps-start-pack.test.mjs prueft an echten
//    Startdaten, dass volle und schlanke Zeilen dieselbe Anzeige ergeben.
// 2. packCompsStart / unpackCompsStart: Units als Zahlen-Reihen, Namen ueber
//    ein Woerterbuch. Nur der Weg Server → Browser; die Seite selbst rechnet
//    mit den ausgepackten Zeilen. Passt eine Zeile nicht ins Schema (neues
//    Unit-Feld, Wert kein Zahl), geht die Liste ungepackt raus — richtig, nur
//    groesser — und das Server-Protokoll meldet es.

import type { StatsInitial } from './seo/initial-data';
import { leanCompRow, type CompApiRow } from './tft-comp-families';

// Liest nur die API (Ø/Top 4/Sieg je Unit fuer die Detailseite).
const DROPPED_UNIT_FIELDS = ['sumPlacement', 'games', 'gamesWithOutcome', 'top1', 'top4'] as const;

export function startCompRow<Row extends CompApiRow>(row: Row, isComponent: (apiName: string) => boolean): Row {
  const lean = leanCompRow(row);
  const slim = {
    ...lean,
    typicalUnits: lean.typicalUnits.map(u => {
      const unit: Record<string, unknown> = { ...u };
      for (const k of DROPPED_UNIT_FIELDS) delete unit[k];
      if (Array.isArray(u.topItems)) unit.topItems = u.topItems.filter(it => !isComponent(it.apiName));
      return unit as typeof u;
    }),
  } as Row & { carryItems?: unknown };
  delete slim.carryItems;
  return slim;
}

// Reihenfolge wie in den gespeicherten Zeilen (zwischen characterId und
// topItems); unpack baut die Unit in dieser Reihenfolge wieder auf.
const UNIT_FIELDS = ['count', 'carryItemGames', 'gamesWithUnit', 'star3Games', 'multiplicity', 'carryItemGamesAll', 'tankItemGames'] as const;
const KNOWN_UNIT_KEYS = new Set<string>(['characterId', 'topItems', ...UNIT_FIELDS]);

// [Name, …UNIT_FIELDS (null = Feld fehlt), topItems flach [Name, Anzahl, …] oder null]
type PackedUnit = Array<number | null | number[]>;

export interface PackedCompRows {
  fields: string[];
  names: string[];
  // Zeilen wie CompApiRow, nur typicalUnits (PackedUnit[]) und restUnits
  // (flach [Name, Anzahl, …]) gepackt — an ihrer Stelle, die Reihenfolge der
  // Felder bleibt.
  rows: Record<string, unknown>[];
}

/** null = eine Zeile passt nicht ins Schema; dann ungepackt senden. */
export function packCompRows(rows: readonly CompApiRow[]): PackedCompRows | null {
  const names: string[] = [];
  const index = new Map<string, number>();
  const nameId = (s: string) => {
    let i = index.get(s);
    if (i === undefined) { i = names.length; index.set(s, i); names.push(s); }
    return i;
  };
  const out: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (!Array.isArray(row.typicalUnits)) return null;
    const units: PackedUnit[] = [];
    for (const u of row.typicalUnits) {
      const rec = u as Record<string, unknown>;
      if (typeof rec.characterId !== 'string') return null;
      for (const k of Object.keys(rec)) if (!KNOWN_UNIT_KEYS.has(k)) return null;
      const packed: PackedUnit = [nameId(rec.characterId)];
      for (const f of UNIT_FIELDS) {
        const v = rec[f];
        if (v === undefined) packed.push(null);
        else if (typeof v === 'number' && Number.isFinite(v)) packed.push(v);
        else return null;
      }
      if (rec.topItems === undefined) packed.push(null);
      else if (Array.isArray(rec.topItems)) {
        const flat: number[] = [];
        for (const it of rec.topItems as unknown[]) {
          const item = it as Record<string, unknown> | null;
          if (!item || typeof item.apiName !== 'string' || typeof item.count !== 'number' || !Number.isFinite(item.count)
            || Object.keys(item).length !== 2) return null;
          flat.push(nameId(item.apiName), item.count);
        }
        packed.push(flat);
      } else return null;
      units.push(packed);
    }
    const packedRow: Record<string, unknown> = { ...row, typicalUnits: units };
    if (Array.isArray(row.restUnits)) {
      const flat: number[] = [];
      for (const r of row.restUnits) {
        if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'string' || typeof r[1] !== 'number' || !Number.isFinite(r[1])) return null;
        flat.push(nameId(r[0]), r[1]);
      }
      packedRow.restUnits = flat;
    } else if (row.restUnits !== undefined) return null;
    out.push(packedRow);
  }
  return { fields: [...UNIT_FIELDS], names, rows: out };
}

export function unpackCompRows(p: PackedCompRows): CompApiRow[] {
  const { fields, names } = p;
  return p.rows.map(r => {
    const row: Record<string, unknown> = { ...r };
    row.typicalUnits = (r.typicalUnits as PackedUnit[]).map(pu => {
      const unit: Record<string, unknown> = { characterId: names[pu[0] as number] };
      fields.forEach((f, i) => { const v = pu[i + 1]; if (v !== null) unit[f] = v; });
      const flat = pu[fields.length + 1] as number[] | null;
      if (flat !== null) {
        const items: Array<{ apiName: string; count: number }> = [];
        for (let i = 0; i < flat.length; i += 2) items.push({ apiName: names[flat[i]], count: flat[i + 1] });
        unit.topItems = items;
      }
      return unit;
    });
    if (Array.isArray(r.restUnits)) {
      const flat = r.restUnits as number[];
      const rest: Array<[string, number]> = [];
      for (let i = 0; i < flat.length; i += 2) rest.push([names[flat[i]], flat[i + 1]]);
      row.restUnits = rest;
    }
    return row as unknown as CompApiRow;
  });
}

type StartPayload = StatsInitial<CompApiRow>['payload'];
export interface PackedCompsStart extends Omit<StatsInitial<CompApiRow>, 'payload'> {
  payload: Omit<StartPayload, 'rows'> & { packed: PackedCompRows };
}
/** Was die Seiten an CompsClient/AtlasClient geben: gepackt oder (Rueckfall) wie bisher. */
export type CompsStartData = StatsInitial<CompApiRow> | PackedCompsStart;

// Die Zeilen eines Speicher-Eintrags (initial-data.ts cacheGet) sind dasselbe
// Feld fuer jede Anfrage und jede Sprache — einmal packen.
const packedOf = new WeakMap<readonly CompApiRow[], PackedCompRows | null>();

export function packCompsStart(data: StatsInitial<CompApiRow> | null): CompsStartData | null {
  if (!data) return null;
  const { rows, ...payload } = data.payload;
  let packed = packedOf.get(rows);
  if (packed === undefined) {
    packed = packCompRows(rows);
    if (!packed) console.warn('[seo] Comps-Startdaten: Zeile passt nicht in die Spaltenform — ungepackt gesendet');
    packedOf.set(rows, packed);
  }
  if (!packed) return data;
  return { ...data, payload: { ...payload, packed } };
}

export function unpackCompsStart(data: CompsStartData | null): StatsInitial<CompApiRow> | null {
  if (!data || !('packed' in data.payload)) return data as StatsInitial<CompApiRow> | null;
  const { packed, ...payload } = data.payload;
  return { ...data, payload: { ...payload, rows: unpackCompRows(packed) } };
}

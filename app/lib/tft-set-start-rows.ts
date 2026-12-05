// Listen zum Set-Start (User 02.12.2026: „Bei Units können wir diese zudem ebenfalls
// schon abbilden, halt nur noch ohne Stats, bis wir die ersten Daten von den API´s
// haben"). Solange ein neues Set noch keinen eigenen Patch in der Patch-Liste hat,
// zeigen Units, Items und Synergien alle Eintraege des Set-Pakets: erst die Zeilen mit
// Daten, dahinter alles ohne Zeile mit „—". Die Phase endet von selbst, sobald der
// erste Patch des Sets die Liste erreicht (PATCH_MIN_GAMES, snapshot-matrix.ts).
//
// Regeln (Review 02.12.2026: architect, data-skeptic, classification-reviewer):
//   - Ausloeser ist NICHT hasData === false. Das gibt es auch bei Ausfall/Zeitlimit,
//     bei gewaehltem Alt-Patch und bei engen Rang-Filtern. Ein Ausfall darf nie wie
//     ein Set-Start aussehen.
//   - Nur mit einem Bundle aus MetaTFT (sourceKind 'metatft'): shop/aliasOf gibt es nur
//     dort. Ein CDragon-Bundle (Set 18) ergaebe 0 Units und ~540 Items.
//   - Kopien (aliasOf) zaehlen fuer ihre Haupt-Kennung, ohne Gross/Klein — sonst
//     stuenden Datenzeile und „—"-Zeile doppelt da (Ahri: DA_19_Ahri / DA_Ahri19).
//   - Notschalter NEXT_PUBLIC_TFT_SET_START_ROWS=0 (wirkt nach einem Redeploy).
import type { PatchInfo } from './tft-filters';
import type { TftAssetsBundle } from './tft-cdragon';
import { isExcludedItem, isExcludedUnit } from './tft-excluded';
import { isListedItem, type ItemRow } from './tft-item-tier-rows';

export function setStartRowsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TFT_SET_START_ROWS !== '0';
}

/** Was die API zur gezeigten Antwort gesagt hat. */
export interface ServedMeta {
  /** Antwort kam an, ohne Fehler-Feld und mit HTTP 2xx. */
  ok: boolean;
  /** filters.set der Antwort. */
  set: number | null;
  /** filters.patchFilter der Antwort (gewaehlter Patch), sonst null. */
  patchFilter: string | null;
}

export function servedMetaOf(body: unknown, httpOk: boolean): ServedMeta {
  const b = body as { error?: unknown; filters?: { set?: unknown; patchFilter?: unknown } } | null | undefined;
  const set = Number(b?.filters?.set);
  const pf = b?.filters?.patchFilter;
  return {
    ok: httpOk && !!b && !b.error,
    set: Number.isInteger(set) && set > 0 ? set : null,
    patchFilter: typeof pf === 'string' && pf ? pf : null,
  };
}

/** Die Antwort gehoert zur Set-Start-Phase — ohne Blick aufs Bundle. */
export function isSetStartResponse(served: ServedMeta | null, patches: readonly PatchInfo[]): boolean {
  if (!setStartRowsEnabled() || !served?.ok || served.set == null || served.patchFilter) return false;
  return !patches.some(p => Number(p.set_number) === served.set);
}

/** Das Bundle gehoert zum Set der Antwort und traegt die Felder, an denen die Regeln haengen. */
export function bundleFitsSetStart(assets: TftAssetsBundle | null, served: ServedMeta | null): boolean {
  if (!assets || !served || served.set !== Number(assets.set)) return false;
  return (assets as { sourceKind?: unknown }).sourceKind === 'metatft';
}

/**
 * Units des Ladens: shop === true, keine Kopie, nicht ausgeschlossen (Set 19: 94, deckt
 * sich mit tactics.tools data19 und dem Pruefer in scripts/lib/tft-metatft-source.mjs,
 * `c.shop && !c.aliasOf`). Unlock-Units gehoeren dazu. Reihenfolge wie im Laden:
 * Kosten, dann Name.
 */
export function setStartUnitIds(assets: TftAssetsBundle): string[] {
  return Object.entries(assets.champions)
    .filter(([id, c]) => (c as { shop?: unknown }).shop === true && !c.aliasOf && !isExcludedUnit(id))
    .sort(([ai, a], [bi, b]) => (a.cost - b.cost) || (a.name || '').localeCompare(b.name || '', 'en') || ai.localeCompare(bi))
    .map(([id]) => id);
}

// Verbrauchs-Gegenstaende (Item Remover, Duplikatoren …), Prisma-Aufgaben und die
// Bias-Auswahl haelt niemand als Item auf der Unit; die Items-Liste mit Daten fuehrt sie
// nicht (Set 18: 0 Consumables in /api/tft/items).
const SKIP_ITEM_TAG = /(^|\.)(consumable|reusable)$|prismaticquestitem$/i;

/** Items der Liste: aktiv im Set, gelistet wie mit Daten, ohne Verbrauch/Mechanik. */
export function setStartItemIds(assets: TftAssetsBundle): string[] {
  return (assets.active?.items ?? []).filter(id => {
    const meta = assets.items[id];
    if (!meta || !isListedItem(id, assets) || isExcludedItem(id)) return false;
    return !(meta.tags ?? []).some(t => SKIP_ITEM_TAG.test(String(t)));
  });
}

/** Set-Start-Zeilen der Items-Liste (Seite und Companion-Huelle): Items des Sets ohne Zeile, Werte „—". */
export const itemSetStartRows = (assets: TftAssetsBundle, rows: ItemRow[]): ItemRow[] => withSetStartRows(
  rows, setStartItemIds(assets), r => r.apiName,
  id => ({ apiName: id, games: 0, avgPlacement: null, top4Rate: null, top1Rate: null, pickRate: null, topUsers: [] }),
);

/** Synergien mit Stufen (Set 19: 49 von 50; Mystical Instrument hat keine). */
export function setStartTraitIds(assets: TftAssetsBundle): string[] {
  return Object.entries(assets.traits)
    .filter(([, t]) => (t.tiers?.length ?? 0) > 0)
    .sort(([ai, a], [bi, b]) => (a.name || '').localeCompare(b.name || '', 'en') || ai.localeCompare(bi))
    .map(([id]) => id);
}

/**
 * Datenzeilen zuerst, dahinter jede Kennung aus `ids` ohne Zeile. Ohne Gross/Klein;
 * `mainOf` nennt die Haupt-Kennung einer Kopie, dann zaehlt die Zeile auch fuer sie.
 */
export function withSetStartRows<Row>(
  rows: readonly Row[],
  ids: readonly string[],
  idOf: (row: Row) => string,
  make: (id: string) => Row,
  mainOf: (id: string) => string | undefined = () => undefined,
): Row[] {
  const covered = new Set<string>();
  for (const r of rows) {
    const id = idOf(r);
    covered.add(id.toLowerCase());
    const main = mainOf(id);
    if (main) covered.add(main.toLowerCase());
  }
  const out = rows.slice();
  for (const id of ids) if (!covered.has(id.toLowerCase())) out.push(make(id));
  return out;
}

/** Haupt-Kennung einer Unit-Kopie, ohne Gross/Klein. */
export function unitMainOf(assets: TftAssetsBundle): (id: string) => string | undefined {
  const lower = new Map<string, string | undefined>();
  for (const [id, c] of Object.entries(assets.champions)) lower.set(id.toLowerCase(), c.aliasOf);
  return id => lower.get(id.toLowerCase());
}

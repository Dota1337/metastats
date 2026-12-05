// Comp-Liste der App wie /tft/comps (ab 0.9). Reine Rechnung (comp-list.test.ts).
//
// Patch, Rang, Tage und Region filtert der Server (companion/v1/comps?list=2,
// eine Adresse je Kombination). Kosten, „Erweitert", der Schnitt auf die 40
// meistgespielten, Sortierung und Suche laufen hier — mit derselben Regel wie
// die Seite (app/lib/tft-comp-adv-core.ts), damit ein Klick im Spiel nie aufs
// Netz wartet. Reihenfolge wie useTftCompsData: Erweitert-Filter, dann der
// Schnitt; eine Suche hebt den Schnitt auf.
import {
  ADV_DEFAULT, COST_GROUPS, isAdvActive, passesAdvanced, topKeysByGames, type AdvancedFilters, type CostGroup,
} from '../../../../app/lib/tft-comp-adv-core.ts';
import {
  COMPANION_LIST_SORTS, type CompanionComp, type CompanionCompsResponse, type CompanionListSort, type CompanionLookups,
} from '../../../../app/lib/companion-types.ts';
import { matchesQuery } from './comp-search.ts';

// 'velocity' = „Trending" wie die Seite (ab 0.10): nach dem Δ zum Vorpatch,
// nur waehlbar, wenn es ein Vergleichspaar gibt; sonst gilt Ø.
export type CompSort = CompanionListSort | 'velocity';

export interface CompFilter {
  patch: string;      // ab 0.10 immer current (die App hat keine Patch-Wahl mehr)
  bucket: string;     // Rang wie TIER_BUCKETS der Seite
  days: number;       // 1..7
  region: string;     // all oder Plattform (euw1 …)
  sort: CompSort;
  adv: AdvancedFilters;
}

export const FILTER_DEFAULT: CompFilter = { patch: 'current', bucket: 'all', days: 3, region: 'all', sort: 'avg', adv: ADV_DEFAULT };
export const DAY_OPTIONS = [1, 2, 3, 4, 5, 6, 7] as const;

const numIn = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

// Westen/Asien bot die App bis 0.8.5 an; die Liste der Seite kennt sie nicht.
export function listRegion(r: unknown): string {
  return typeof r === 'string' && /^[a-z0-9_]{2,20}$/.test(r) && r !== 'west' && r !== 'asia' ? r : 'all';
}

// Gespeicherten Stand pruefen: Unsinn faellt auf den Standard der Seite.
export function normalizeFilter(raw: unknown, fallbackRegion: unknown = 'all'): CompFilter {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof CompFilter, unknown>>;
  const a = (r.adv && typeof r.adv === 'object' ? r.adv : {}) as Partial<Record<keyof AdvancedFilters, unknown>>;
  return {
    // Kein Vorpatch in der App (User 05.12.): ein gespeicherter Patch aus 0.9 faellt weg.
    patch: 'current',
    bucket: typeof r.bucket === 'string' && /^[a-z_]{2,24}$/.test(r.bucket) ? r.bucket : 'all',
    days: typeof r.days === 'number' && Number.isInteger(r.days) && r.days >= 1 && r.days <= 7 ? r.days : 3,
    region: listRegion(r.region ?? fallbackRegion),
    sort: (COMPANION_LIST_SORTS as readonly unknown[]).includes(r.sort) || r.sort === 'velocity' ? r.sort as CompSort : 'avg',
    adv: {
      avgPlaceMax: numIn(a.avgPlaceMax, 1, 8),
      top4MinPct: numIn(a.top4MinPct, 0, 100),
      top1MinPct: numIn(a.top1MinPct, 0, 100),
      pickMaxPct: numIn(a.pickMaxPct, 0, 100),
      gamesMin: numIn(a.gamesMin, 0, 10_000_000),
      costGroup: (COST_GROUPS as readonly unknown[]).includes(a.costGroup) ? a.costGroup as CostGroup : 'all',
    },
  };
}

// Was der Server filtert — gleiche Signatur = gleiche Antwort.
export function filterSig(f: CompFilter): string {
  return `${f.patch}|${f.bucket}|${f.days}|${f.region}`;
}

// Feste Reihenfolge der Parameter: gleiche Kombination = gleiche Edge-Kopie.
function serverQuery(f: CompFilter): string {
  return `list=2&patch=${encodeURIComponent(f.patch)}&bucket=${encodeURIComponent(f.bucket)}&days=${f.days}&region=${encodeURIComponent(f.region)}`;
}
export const listPath = (f: CompFilter) => `/api/companion/v1/comps?${serverQuery(f)}&tiers=2`;
export const vsPath = (f: CompFilter) => `/api/companion/v1/comps?${serverQuery(f)}&part=vs`;
export const detailFilterQuery = (f: CompFilter) => serverQuery(f);

// Gezeigte Variante je Sortierung (bySort traegt nur abweichende Felder; null =
// bei dieser Variante nicht vorhanden).
export function withVariant(c: CompanionComp, sort: CompSort): CompanionComp {
  // Trending zeigt die Standard-Variante (die Seite waehlt dort die nach Ø).
  const d = sort === 'avg' || sort === 'velocity' ? null : c.bySort?.[sort];
  if (!d) return c;
  const out: Record<string, unknown> = { ...c };
  for (const [k, v] of Object.entries(d)) {
    if (v == null) delete out[k];
    else out[k] = v;
  }
  return out as unknown as CompanionComp;
}

// Wie compareFamilies der Seite: Ø aufsteigend, sonst absteigend; die Werte
// sind Familienwerte, haengen also nicht an der Variante.
export function compareComps(sort: CompSort, deltaOf?: (c: CompanionComp) => number | null) {
  return (a: CompanionComp, b: CompanionComp): number => {
    switch (sort) {
      // Staerkste Verbesserung zuerst, ohne Δ ans Ende (compareFamilies 'velocity').
      case 'velocity': {
        if (!deltaOf) return (a.avg ?? 9) - (b.avg ?? 9);
        const da = deltaOf(a) ?? Number.POSITIVE_INFINITY;
        const db = deltaOf(b) ?? Number.POSITIVE_INFINITY;
        return da === db ? 0 : da - db;
      }
      case 'top4': return (b.top4 ?? 0) - (a.top4 ?? 0);
      case 'win': return (b.win ?? 0) - (a.win ?? 0);
      case 'pick': return (b.pick ?? 0) - (a.pick ?? 0);
      case 'games': return b.games - a.games;
      case 'avg':
      default: return (a.avg ?? 9) - (b.avg ?? 9);
    }
  };
}

const advValues = (c: CompanionComp) => ({ avg: c.avg, top4: c.top4, top1: c.win, pick: c.pick, games: c.games, cost: c.cost ?? null });

// Kosten und Erweitert, in der Reihenfolge der Antwort (Ø wie die Seite).
export function filteredComps(resp: CompanionCompsResponse | null | undefined, f: CompFilter): CompanionComp[] {
  const all = resp?.comps ?? [];
  return isAdvActive(f.adv) ? all.filter(c => passesAdvanced(advValues(c), f.adv)) : all;
}

// Liste wie /tft/comps: gefiltert, die 40 meistgespielten (ohne Suche), sortiert.
// deltaOf: Δ je Comp fuer Trending (nur mit Vergleichspaar; ohne gilt Ø).
export function visibleComps(resp: CompanionCompsResponse | null | undefined, f: CompFilter, query: string, lk: CompanionLookups | null, deltaOf?: (c: CompanionComp) => number | null): CompanionComp[] {
  const filtered = filteredComps(resp, f).map(c => withVariant(c, f.sort));
  const q = query.trim();
  let shown: CompanionComp[];
  if (q) shown = filtered.filter(c => matchesQuery(c, q, lk));
  else {
    const top = topKeysByGames(filtered.map(c => ({ key: c.key, games: c.games })));
    shown = top ? filtered.filter(c => top.has(c.key)) : filtered;
  }
  return [...shown].sort(compareComps(f.sort, deltaOf));
}

// Kacheln der Uebersicht ohne Doppelungen (dedupeByCarry der Seite): in der
// Reihenfolge der Seite (dupRank: Ø, dann Spiele; ohne Feld die Reihenfolge der
// Antwort) behalten, wer keine bereits behaltene Comp als Doppel hat. Eingabe =
// die gezeigten Comps der Liste ohne Suche, schon mit der Variante der
// Sortierung (withVariant) — deren dupOf gilt.
export function atlasComps(comps: CompanionComp[], resp: CompanionCompsResponse | null | undefined): CompanionComp[] {
  const order = new Map((resp?.comps ?? []).map((c, i) => [c.key, c.dupRank ?? i]));
  const kept = new Set<string>();
  for (const c of [...comps].sort((a, b) => (order.get(a.key) ?? 1e9) - (order.get(b.key) ?? 1e9))) {
    if (!(c.dupOf ?? []).some(k => kept.has(k))) kept.add(c.key);
  }
  return comps.filter(c => kept.has(c.key));
}

// ---- Angeheftete Comp ------------------------------------------------------

export type PinnedComp = CompanionComp & { set?: number | null };

// Die Variante behalten, die angeheftet wurde (ihr Brett laedt das Overlay).
export function pinFrom(c: CompanionComp, set: number | null, slug?: string): PinnedComp {
  let v = withVariant(c, 'avg');
  if (slug && v.slug !== slug) {
    for (const s of COMPANION_LIST_SORTS) {
      const alt = withVariant(c, s);
      if (alt.slug === slug) { v = alt; break; }
    }
  }
  const { bySort: _b, dupOf: _d, ...rest } = v;
  return { ...rest, set };
}

export type PinVerdict =
  | { action: 'keep' }
  | { action: 'replace'; comp: CompanionComp }
  | { action: 'drop'; reason: 'set' }
  | { action: 'missing' };

// Was mit der angehefteten Comp nach einer neuen Liste geschieht:
// gefunden (Schluessel oder als zusammengelegter Teil) → frische Zahlen;
// anderes Set → weg; fehlt sie in der breiten Liste (alle Raenge, aktueller
// Patch, alle Regionen) → „fehlt" (der Hintergrund loescht erst beim zweiten
// Mal im Abstand von 30 min, nie im Spiel). Enge Filter sagen nichts.
export function pinVerdict(pin: PinnedComp, resp: CompanionCompsResponse): PinVerdict {
  if (resp.set != null && pin.set != null && resp.set !== pin.set) return { action: 'drop', reason: 'set' };
  const byKey = resp.comps.find(c => c.key === pin.key);
  if (byKey) return { action: 'replace', comp: byKey };
  const byMember = resp.comps.find(c => (c.members ?? []).includes(pin.key));
  if (byMember) return { action: 'replace', comp: byMember };
  const f = resp.filters;
  const broad = resp.full === true && f.bucket === 'all' && (f.patch ?? 'current') === 'current' && f.region === 'all';
  return broad ? { action: 'missing' } : { action: 'keep' };
}

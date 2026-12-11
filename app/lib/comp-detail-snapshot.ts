// Vorgerechnete Comp-Detail-Antwort lesen (SEO-Plan Schritt 5b, E2). EINE
// Funktion fuer alle Leser — Detail-Route, OG-Bild, Startdaten der Seite —,
// sonst bekommt dieselbe Adresse je nach Leser verschiedene Zahlen.
//
// Der Publisher legt je Comp-Familie einen Stand ab (compFamilySnapshotKey),
// dazu Zusatz-Eintraege fuer zusammengelegte Familien und den Slug, den er
// abgefragt hat (alter Schluessel, gleiche Blob-URL). Die Detail-Route
// antwortet im Familien-Modus fuer jeden Mitglieds-Slug gleich, bis auf
// `aliasedFromFamily.anchorSlug` (= angefragter Slug, route.ts). Mitglied heisst:
// eine eigene Zeile ab 30 Spielen im Fenster — genau `mergedFrom` bzw. bei einer
// Ein-Zeilen-Familie `clusterKey`. Slugs ohne eigene Zeile beantwortet die Route
// ueber den Geschwister-Rueckgriff mit anderem anchorSlug; die gehen hier am
// Familien-Stand vorbei (Slug-Schluessel oder live).
//
// Lesbare Adressen (L2) fragen mit der Familien-Kennung `<trait>__<carry>`.
// Die ist Mitglied, wenn sie in `mergedFamilies` steht (Zwei-Carry-Familien
// tragen beide Haelften). Fehlt ihr Familien-Eintrag (Vorrat noch nicht
// geschrieben, Ziel im Lauf gescheitert), reicht der Slug-Eintrag eines
// Mitglieds derselben Achse — im Familien-Modus sind die Zahlen gleich.
//
// Nur bei minGames 30 (DETAIL_MIN_GAMES): mit anderer Schwelle bildet die Route
// andere Familien. Alle Aufrufer der App senden 30.
//
// Comp-Katalog (tft-comp-catalog-resolver.ts): die Route zaehlt dann je Comp,
// mergedFamilies nennt alle klassischen Familien der Comp, und der Publisher
// legt den Stand unter jeder davon ab. Ein Stand gilt nur fuer denselben
// Katalog-Stand (comp.catalogId) und dieselbe Comp (comp.compKey); Staende von
// vor dem Katalog oder aus einem anderen Stand rechnet die Route neu. Ohne
// Katalog (Notschalter) gelten umgekehrt nur Staende ohne catalogId.
import { lookupSnapshot, lookupCompDetailMemberSlugs, type LookupHit, type LookupOptions } from './snapshot-lookup';
import { DETAIL_MIN_GAMES } from './snapshot-matrix';
import { familyKeyForMerge } from './tft-comp-family-merge';
import { parseFamilyKey } from './tft-cluster';
import { catalogIdOnBase } from './tft-comp-merge.mjs';

interface DetailComp {
  clusterKey?: unknown;
  mergedFamilies?: unknown;
  compKey?: unknown;
  catalogId?: unknown;
  aliasedFromFamily?: { anchorSlug?: unknown; mergedFrom?: unknown } | null;
  [k: string]: unknown;
}

/** Katalog-Stand der Anfrage: Kennung + Comp des Slugs (null = klassisch).
 *  `members`: alle Familien der Comp in dieser Sicht (membersOfComps), bei
 *  gescheiterter Zuordnung (`mergeFailed`) ohne Zuordnung. */
export interface DetailCatalog { id: string; compKey: string; members?: string[]; mergeFailed?: true }

/** Tag eines Vorrats-Treffers, der nur ueber die gescheiterte Zuordnung passt. */
export const COMP_DETAIL_MERGE_FAILED_TAG = 'comps-detail-family-merge-failed';
/** Tag eines Vorrats-Treffers mit anderer Zuordnung (Comp nicht beteiligt). */
export const COMP_DETAIL_MERGES_DIFFER_TAG = 'comps-detail-family-merges-differ';

/** Grund-Kennung (Kataloge des Fensters) ohne den Teil `|m…` der Zuordnung. */
function catalogBase(id: unknown): string | null {
  return typeof id === 'string' && id ? id.split('|')[0] : null;
}

/**
 * Gleicher Stand trotz anderer Zuordnung. Zuerst (10.12.2026) nur fuer die
 * gescheiterte Zuordnung (Sicht ohne `|m…`, Vorrat mit), seit Welle 1
 * (11.12.2026, architect) immer: neue Zusammenlegungen kommen mit jedem
 * Herausgeber-Lauf und aenderten die Kennung aller Comps (|m14 → |m20), auch
 * der unbeteiligten. Derselbe Stand ist es, wenn die Grund-Kennung gleich ist
 * und die Comp in beiden Staenden dieselben Familien hat: eine Zuordnung legt
 * nur ganze Comps um (tft-comp-merge.mjs applyMerges), eine unbeteiligte Comp
 * hat mit und ohne sie dieselben Familien, also dieselben Zahlen. Geprueft als
 * MENGE — die Route sortiert mergedFamilies nach Spielen. Zusammengelegte Comps
 * fallen durch (andere Familien) und rechnen live. Bekannte Unschaerfe bis zum
 * naechsten Lauf: Bloecke ueber ANDERE Comps (Gegner) zeigen deren alte
 * Gruppierung — dieselbe wie beim gescheiterten Zuordnen seit dem 10.12.
 */
function sameStandWithoutMerges(comp: DetailComp, catalog: DetailCatalog): boolean {
  if (!catalog.members) return false;
  const base = catalogBase(catalog.id);
  if (!base || catalogBase(comp.catalogId) !== base) return false;
  // Die gescheiterte Zuordnung kennt nur Staende MIT Zuordnung (wie bisher).
  if (catalog.mergeFailed && !catalogIdOnBase(comp.catalogId, catalog.id)) return false;
  if (!Array.isArray(comp.mergedFamilies)) return false;
  const want = new Set([catalog.compKey, ...catalog.members]);
  const have = new Set(comp.mergedFamilies as unknown[]);
  if (want.size !== have.size) return false;
  for (const f of want) if (!have.has(f)) return false;
  return true;
}

/** Familien-Stand fuer `slug` oder null, wenn der Slug kein Mitglied ist.
 *  Gibt eine Kopie zurueck — Staende werden zwischengespeichert und geteilt. */
export function familyPayloadFor(payload: unknown, slug: string, catalog: DetailCatalog | null = null): unknown | null {
  const p = payload as { comp?: DetailComp | null } | null;
  const comp = p?.comp;
  if (!comp) return null;
  if (catalog) {
    // Die Route hat den Slug schon seiner Comp zugeordnet; jeder Slug der Comp
    // bekommt dieselbe Antwort. anchorSlug wie die Route: der Slug selbst,
    // wenn er eine eigene Zeile hat, sonst der Anker (erste Zeile).
    if (comp.compKey !== catalog.compKey) return null;
    if (comp.catalogId !== catalog.id && !sameStandWithoutMerges(comp, catalog)) return null;
    const alias = comp.aliasedFromFamily;
    if (!alias || !Array.isArray(alias.mergedFrom) || alias.mergedFrom.length === 0) return payload;
    const anchorSlug = alias.mergedFrom.includes(slug) ? slug : alias.mergedFrom[0];
    if (alias.anchorSlug === anchorSlug) return payload;
    return { ...p, comp: { ...comp, aliasedFromFamily: { ...alias, anchorSlug } } };
  }
  if (comp.catalogId != null) return null;
  if (parseFamilyKey(slug)) {
    const families = Array.isArray(comp.mergedFamilies)
      ? comp.mergedFamilies
      : typeof comp.clusterKey === 'string' ? [familyKeyForMerge(comp.clusterKey)] : [];
    return families.includes(slug) ? payload : null;
  }
  const alias = comp.aliasedFromFamily;
  const members = alias && Array.isArray(alias.mergedFrom) ? alias.mergedFrom : [comp.clusterKey];
  if (!members.includes(slug)) return null;
  if (!alias) return payload;
  return { ...p, comp: { ...comp, aliasedFromFamily: { ...alias, anchorSlug: slug } } };
}

export async function lookupCompDetailSnapshot(
  opts: Omit<LookupOptions, 'family'> & { slug: string; catalog?: DetailCatalog | null },
  lookup: typeof lookupSnapshot = lookupSnapshot,
  memberLookup: typeof lookupCompDetailMemberSlugs = lookupCompDetailMemberSlugs,
): Promise<LookupHit | null> {
  if (opts.skip || opts.minGames !== DETAIL_MIN_GAMES) return null;
  const { catalog = null, ...lookupOpts } = opts;
  if (catalog) {
    // Eigene Familie des Slugs zuerst (der Publisher legt den Stand unter
    // jeder Familie der Comp ab), dann die Comp selbst.
    for (const family of [...new Set([familyKeyForMerge(opts.slug), catalog.compKey])]) {
      const hit = await lookup('comps-detail', { ...lookupOpts, family });
      const payload = hit ? familyPayloadFor(hit.payload, opts.slug, catalog) : null;
      if (hit && payload) {
        // Eigener Tag, wenn der Stand nur ueber die gescheiterte Zuordnung passt
        // (x-snapshot der Route) — zum Zaehlen in den Protokollen. Die Zahlen
        // sind der kanonische Stand, die Route haelt sie normal lange.
        const sameId = (hit.payload as { comp?: DetailComp | null } | null)?.comp?.catalogId === catalog.id;
        const tag = sameId ? 'comps-detail-family'
          : catalog.mergeFailed ? COMP_DETAIL_MERGE_FAILED_TAG : COMP_DETAIL_MERGES_DIFFER_TAG;
        return { ...hit, payload, tag };
      }
    }
    return null;
  }
  opts = lookupOpts;
  const fam = await lookup('comps-detail', { ...opts, family: familyKeyForMerge(opts.slug) });
  const payload = fam ? familyPayloadFor(fam.payload, opts.slug) : null;
  if (fam && payload) return { ...fam, payload, tag: 'comps-detail-family' };
  const family = parseFamilyKey(opts.slug);
  if (family) {
    const hit = await memberLookup(opts, family, p => familyPayloadFor(p, opts.slug) != null);
    return hit ? { ...hit, tag: 'comps-detail-member' } : null;
  }
  // Slug-Schluessel: der abgefragte Slug selbst (Zusatz-Eintrag des Publishers)
  // oder ein Stand aus der Zeit vor den Familien-Staenden — nicht aus dem
  // Katalog-Modus (catalogId), sonst zeigte der Notschalter Comp-Zahlen.
  const hit = await lookup('comps-detail', opts);
  const comp = (hit?.payload as { comp?: DetailComp | null } | null)?.comp;
  return comp && comp.catalogId != null ? null : hit;
}

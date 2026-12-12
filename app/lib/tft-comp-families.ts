// Familienbildung der Comp-Liste als reine Funktion. Liste (/tft/comps) und
// Uebersicht (/tft/comps/atlas) rechnen damit dieselben Familien mit denselben
// Zahlen — 1:1 aus app/tft/comps/page.tsx herausgezogen (2026-09-27).
import type { CompFamily, FamilyComp } from '../components/tft/CompFamilyRow';
import { compTraitFamilyKey, parseClusterKey, parseFamilyKey } from './tft-cluster';
import { tftAugmentLocalised, tftIsEmblem, tftLabel, type LocalizedNames, type TftAssetsBundle } from './tft-cdragon';
import type { Lang } from './lang-path';
import { computeRoles, componentCheckFromItems, coreFlexMap, jaccard, namedCarries, rerollPlan, resolveFamilies, shownItems, sumUnits, type CompRoles, type CoreFlexKind } from './tft-comp-roles';
import { heroAugmentIdOf, heroBadgeAugment } from './tft-hero-augments';
import { sumDeltaKeys, type PatchDelta, type PatchDeltaFamilySums, type PatchDeltaIndex } from './tft-patch-delta';
import type { CompAssign } from './snapshot-matrix';
import { sumMinorRows, type MinorCompRow } from './tft-comp-minor-rows';
import { boardGroups, boardJoinRule, sumBoardUnits, type BoardGroupOptions, type RestUnit } from './tft-comp-build-group';
import { familyKeyOf } from './tft-comp-path';
import { TOP_FAMILY_LIMIT, topKeysByGames } from './tft-comp-adv-core';

// 'velocity' = „Trending": nach dem Vorpatch-Vergleich der Familie
// (attachPatchDeltas); die Familienbildung selbst rechnet dann wie bei 'avg'.
export type CompSortBy = 'avg' | 'win' | 'top4' | 'pick' | 'velocity' | 'games';

// Zeile der Comp-API (/api/tft/comps) plus die Felder, die die Familienbildung
// unterwegs anhaengt (_mergedFrom usw.).
export interface CompApiRow extends FamilyComp {
  typicalAugments?: Array<{ apiName: string; count: number }>;
  _mergedFrom?: string[];
  _mainOrigSlug?: string;
  _mergedFromBuilds?: string[];
  // Alle Roh-Cluster der Variante (fuer ihren Vorpatch-Vergleich).
  _clusterKeys?: string[];
  coreFlex?: Record<string, CoreFlexKind>;
  delta?: PatchDelta | null;
  // Comp aus dem Katalog (tft-comp-catalog-resolver, gesetzt von der Comp-API):
  // string = gehoert zu dieser Comp, null = ohne Comp (erscheint nicht),
  // fehlt = klassisch (kein Katalog) → Familie aus dem Cluster-Schluessel.
  compKey?: string | null;
  // Namens-Zusatz der Familie (markNameSuffixes), ueber ALLE Zeilen gerechnet und
  // an die Zeilen einer Teilliste geschrieben (familyRowsFor): Startdaten tragen
  // nur die gezeigten Familien, der Zusatz haengt aber an gleichnamigen anderen.
  // string = Zusatz, null = keiner, fehlt = aus den Zeilen rechnen.
  nameSuffix?: string | null;
  // Adress-Kennung der Comp (label, compLinkOf): Links und canonical nennen sie.
  compLink?: string | null;
  // Zusammengelegte Comp (0109): Teil-Comp der Zeile und alle Teil-Comps.
  compPart?: string | null;
  compParts?: string[];
  // Kleine Zeilen der Comp (unter der Listen-Schwelle, ab COMP_ROW_FLOOR), nur
  // an der meistgespielten Zeile der Comp. Zaehlen nur in die Familien-Summen.
  minorRows?: MinorCompRow[];
  // Volle Zeile unter der Listen-Schwelle: Brett einer Comp, deren Zeilen alle
  // darunter liegen, deren Summe aber nicht. Seiten, die einzelne Zeilen
  // zeigen, lassen sie weg (tft-detail-filters.ts).
  listFill?: boolean;
  // Units ausserhalb des gezeigten Bretts (tft-comp-list-units.ts), nur fuer die
  // Anteile eines zusammengelegten Bretts. Fehlt in Staenden von vor dem 01.11.2026.
  restUnits?: RestUnit[];
}

// Gruppen-Schluessel einer Zeile: die Katalog-Comp, sonst die klassische
// Familie <trait>__<carry>. Liste, Startdaten und Detail-Vorrat gruppieren
// damit gleich.
export function rowFamilyKey(c: { compKey?: string | null; slug?: string | null; clusterKey?: string | null }): string {
  return c.compKey ?? compTraitFamilyKey(c.slug || c.clusterKey || '');
}

// Wie viele Comp-Familien die Liste hoechstens zeigt. Gemessen 2026-08-27:
// die 40 meistgespielten decken 62 % aller Spiele ab.
// Wert und Regel im importfreien Kern (auch die Overwolf-App nutzt sie).
export { TOP_FAMILY_LIMIT };

// Familien-Aggregation: gruppiert auf <trait>__<carry>. Pro Familie Aggregat
// (sum games, weighted avg-Placement/Top4/Top1) + Main-Comp = die nach
// aktueller Sort-Metrik beste Variante (architect-Verdict 2026-06-20: bei
// „Sort by Top1" zeigt Card-Headline die top-WR Variante, nicht die
// meistgespielte — sonst wirkt der Sort-Klick wirkungslos). Plus Most-Played
// Emblems: aggregiert aus topItems aller Family-Variants, gefiltert per
// set-aware Pattern (^TFT<set>_Item_*EmblemItem$).
export function buildCompFamilies(
  filteredComps: CompApiRow[],
  sortBy: CompSortBy,
  assets: TftAssetsBundle | null,
): CompFamily[] {
  // Zeilen ohne Katalog-Comp erscheinen nicht (compKey === null).
  filteredComps = filteredComps.filter(c => c.compKey !== null);
  if (filteredComps.length === 0) return [];
  // Sort-key Helper für Main-Pick + Family-Sort.
  const sortKey = (c: CompApiRow): number => {
    switch (sortBy) {
      case 'win':  return -(c.top1Rate ?? 0);
      case 'top4': return -(c.top4Rate ?? 0);
      case 'pick': return -(c.pickRate ?? 0);
      case 'games': return -(c.games ?? 0);
      case 'avg':
      default:     return c.avgPlacement ?? 9;
    }
  };
  // Stufe-1-Konsolidierung der API-Comp-Rows. Behält Level + Augment, strippt
  // Star und Secondary (User-Vorgabe Pre-Override: Star/Secondary identisch,
  // Level/Aug separat). Mit C-Konsolidierung 2026-06-21 ist die Stufe-2-
  // Gruppierung unten (compTraitFamilyKey) das Aggregat — Stufe-1 hilft nur
  // noch beim Backward-Compat-Merge der Rolling-30d-Window-Daten die noch
  // Star/Secondary-Suffixe tragen (Sunset nach Set-Bump oder 2026-07-20).
  const normalizeKey = (key: string): string => {
    const parts = parseClusterKey(key);
    if (!parts) return key;
    const aug = parts.augmentSlug ? `~${parts.augmentSlug}` : '';
    return `${parts.trait}@${parts.level}_${parts.carry}${aug}`;
  };
  const consolidated = new Map<string, CompApiRow>();
  for (const c of filteredComps) {
    const normKey = normalizeKey(c.slug || c.clusterKey);
    const existing = consolidated.get(normKey);
    if (!existing) {
      consolidated.set(normKey, {
        ...c,
        slug: normKey,
        clusterKey: normKey,
        _mergedFrom: [c.slug || c.clusterKey],
        _mainOrigSlug: c.slug || c.clusterKey,
      });
      continue;
    }
    // Merge: weighted Stats + games-sum + pickRate-sum
    const ag = existing.games || 0;
    const bg = c.games || 0;
    const total = ag + bg;
    const wAvg = (a: number | null | undefined, b: number | null | undefined) => total > 0
      ? ((a ?? 0) * ag + (b ?? 0) * bg) / total
      : null;
    existing.games = total;
    existing.avgPlacement = wAvg(existing.avgPlacement, c.avgPlacement);
    existing.top4Rate = wAvg(existing.top4Rate, c.top4Rate);
    existing.top1Rate = wAvg(existing.top1Rate, c.top1Rate);
    existing.pickRate = (existing.pickRate ?? 0) + (c.pickRate ?? 0);
    existing.avgLevel = wAvg(existing.avgLevel, c.avgLevel);
    // typicalUnits + topItems: take meistgespielte Source-Cluster
    if (bg > ag) {
      existing.typicalUnits = c.typicalUnits;
      existing.typicalAugments = c.typicalAugments;
      existing._mainOrigSlug = c.slug || c.clusterKey;
    }
    existing._mergedFrom!.push(c.slug || c.clusterKey);
  }
  // Slug auf Detail-Page-Variante zeigen die am meisten Games hat (sonst 404
  // weil normalizedKey nicht in DB ist)
  for (const v of consolidated.values()) {
    v.slug = v._mainOrigSlug!;
    v.clusterKey = v._mainOrigSlug!;
  }
  const consolidatedList = [...consolidated.values()];

  const rawGroups = new Map<string, CompApiRow[]>();
  for (const c of consolidatedList) {
    const k = rowFamilyKey(c);
    if (!rawGroups.has(k)) rawGroups.set(k, []);
    rawGroups.get(k)!.push(c);
  }
  // Zwei-Carry-Familien zusammenlegen (User 2026-09-27: „lege die Comps dann
  // zusammen wie bspw. Soraka + Zyra"). Regeln in tft-comp-roles; die
  // Detail-Route nutzt dieselbe Funktion, damit Liste und Detail gleich zaehlen.
  // Units aus den ROHEN API-Zeilen summieren: die Konsolidierung oben behaelt
  // je Gruppe nur die Units der groessten Zeile, die Spielzahl aber summiert —
  // daraus gerechnet waere die Praesenz jeder Unit zu klein.
  const rawByFamily = new Map<string, CompApiRow[]>();
  for (const c of filteredComps) {
    const k = rowFamilyKey(c);
    if (!rawByFamily.has(k)) rawByFamily.set(k, []);
    rawByFamily.get(k)!.push(c);
  }
  const familyUnits = (keys: string[]) =>
    sumUnits(keys.flatMap(k => (rawByFamily.get(k) || []).map(v => v.typicalUnits)));
  // Kleine Zeilen (tft-comp-minor-rows) je Gruppen-Schluessel ihrer Anker-Zeile.
  const minorByGroup = new Map<string, MinorCompRow[]>();
  for (const c of filteredComps) {
    if (!c.minorRows?.length) continue;
    const k = rowFamilyKey(c);
    if (!minorByGroup.has(k)) minorByGroup.set(k, []);
    minorByGroup.get(k)!.push(...c.minorRows);
  }
  const roleOpts = { set: assets?.set, isComponent: componentCheckFromItems(assets?.items) };
  const boardOpts: BoardGroupOptions<CompApiRow> = {
    keyOf: v => v.slug || v.clusterKey,
    gamesOf: v => v.games || 0,
    boardOf: v => ((v.typicalUnits || []) as Array<{ characterId: string }>).map(u => u.characterId),
    // Ohne Asset-Bundle ist Reroll nicht erkennbar: dann nur gleiche Units.
    canJoin: assets
      ? boardJoinRule<CompApiRow>({
        gamesOf: v => v.games || 0,
        unitsOf: v => v.typicalUnits || [],
        costOf: id => assets.champions[id]?.cost,
        isComponent: roleOpts.isComponent,
        partOf: v => v.compPart,
      })
      : () => false,
  };
  // Katalog-Modus: die Comps des Katalogs sind schon die zusammengelegte
  // Einheit, kein Zwei-Carry-Zusammenlegen (gemessen 20.10.2026: kein Paar von
  // Katalog-Comps erfuellt gleichen Trait + Kern-Jaccard >= 0,7 + gegenseitig
  // Carry; Aphelios + Nidalee und Soraka + Zyra liegen schon in je einer Comp).
  const catalogMode = filteredComps.some(c => typeof c.compKey === 'string');
  // Trait und Carry aus dem Gruppen-Schluessel, nicht aus der ersten Zeile: eine
  // Katalog-Comp hat Zeilen mit verschiedenen Traits (architect 20.10.2026).
  const anchorOf = catalogMode ? new Map<string, string>() : resolveFamilies([...rawGroups.entries()].map(([key, list]) => {
    const p = parseFamilyKey(key) ?? parseClusterKey(list[0].slug || list[0].clusterKey);
    return {
      key,
      trait: p?.trait ?? key,
      keyCarry: p?.carry ?? '',
      games: list.reduce((s, v) => s + (v.games || 0), 0),
      units: familyUnits([key]),
    };
  }), roleOpts);
  const membersOf = new Map<string, string[]>();
  for (const [k] of rawGroups) {
    const a = anchorOf.get(k) ?? k;
    if (!membersOf.has(a)) membersOf.set(a, []);
    membersOf.get(a)!.push(k);
  }
  const groups = new Map<string, CompApiRow[]>();
  for (const [k] of rawGroups) {
    const a = anchorOf.get(k) ?? k;
    if (!groups.has(a)) groups.set(a, []);
  }
  for (const [k, list] of rawGroups) groups.get(anchorOf.get(k) ?? k)!.push(...list);
  const out: CompFamily[] = [];
  for (const [familyKey, rawVariants] of groups) {
    // Trait + Carry aus dem Anker holen (architect F1: alter
    // `familyKey.split('@')[0]`-Pfad würde bei neuem Key-Format
    // `<trait>__<carry>` den Carry mit in den Trait-String packen).
    // Katalog-Comp: Trait + Carry aus ihrem Namen, Stufe aus der ersten Zeile
    // mit diesem Trait (Zeilen anderer Traits tragen deren Stufe).
    const anchorVariants = rawGroups.get(familyKey) ?? rawVariants;
    const named = parseFamilyKey(familyKey);
    const parts = parseClusterKey(anchorVariants[0].slug || anchorVariants[0].clusterKey);
    const trait = named?.trait ?? parts?.trait ?? familyKey;
    const carry = named?.carry ?? parts?.carry ?? '';
    const levelRow = named
      ? anchorVariants.map(v => parseClusterKey(v.slug || v.clusterKey)).find(x => x?.trait === named.trait)
      : parts;
    const level = levelRow?.level ?? 0;
    // Bretter der Comp (User-Override C 21.06.2026 + User 01.11.2026): gleiche
    // Units sind ein Brett, ein Brett, das ganz in einem groesseren steht, gehoert
    // dazu. Regel in tft-comp-build-group.ts, die Knoepfe der Detailseite nutzen sie auch.
    const groups = boardGroups(rawVariants, boardOpts);
    // Pro Gruppe: weighted Stats, Anker = meistgespielte Zeile des volleren Bretts.
    // Einzelne Zeile bleibt unverändert (keine Re-Aggregation nötig).
    const variants: CompApiRow[] = [];
    for (const { rows: group, boardRows } of groups) {
      const clusterKeys = group.flatMap(v => v._mergedFrom ?? [v.slug || v.clusterKey]);
      if (group.length === 1) {
        variants.push({ ...group[0], _clusterKeys: clusterKeys, coreFlex: coreFlexMap(group[0].typicalUnits, group[0].games || 0) });
        continue;
      }
      const gTotal = group.reduce((s, v) => s + (v.games || 0), 0);
      const w = (key: string) => gTotal > 0
        ? group.reduce((s, v) => s + ((v[key] ?? 0) as number) * (v.games || 0), 0) / gTotal
        : null;
      const anchor = boardRows[0];
      // Zaehler und Nenner aus denselben Zeilen: Units des Ankers, Zahlen der Gruppe.
      const typicalUnits = sumBoardUnits(group, anchor.typicalUnits || [], gTotal);
      const merged = {
        ...anchor,
        games: gTotal,
        avgPlacement: w('avgPlacement'),
        top4Rate: w('top4Rate'),
        top1Rate: w('top1Rate'),
        avgLevel: w('avgLevel'),
        pickRate: group.reduce((s, v) => s + (v.pickRate ?? 0), 0),
        typicalUnits,
        _mergedFromBuilds: group.map(v => v.slug || v.clusterKey),
        _clusterKeys: clusterKeys,
        coreFlex: coreFlexMap(typicalUnits, gTotal),
      };
      variants.push(merged);
    }
    // Main-Variante = sort-besten der konsolidierten Build-Groups.
    // CLONE statt Reference — Code-Analyzer-F3 2026-06-21: das spätere
    // mainComp.avgPlacement = weightedAvgPlacement würde sonst
    // das Original-Objekt in variants[] mutieren und beim Re-Render mit
    // anderem sortBy einen bereits-aggregierten Wert als Input für die
    // nächste Aggregation nutzen (Cascade-Drift).
    // Zusammengelegte Comp: das Brett kommt aus der meistgespielten Teil-Comp,
    // sonst zeigte die Zeile je Sortierung das Brett einer seltenen Endstufe.
    const compParts = rawVariants.find(v => v.compParts?.length)?.compParts ?? null;
    const partGames = new Map<string, number>();
    if (compParts) {
      for (const v of rawVariants) if (v.compPart) partGames.set(v.compPart, (partGames.get(v.compPart) ?? 0) + (v.games || 0));
    }
    const mainPart = [...partGames].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
    const mainPool = mainPart ? variants.filter(v => v.compPart === mainPart) : variants;
    const variantsBySort = [...(mainPool.length > 0 ? mainPool : variants)].sort((a, b) => sortKey(a) - sortKey(b));
    const mainComp = { ...variantsBySort[0] };
    // Weighted Family-Stats über alle Variants plus die kleinen Zeilen der
    // Gruppe (tft-comp-minor-rows) — die zaehlen nur hier, nicht in Varianten,
    // Brett oder Rollen. Rollen rechnen deshalb mit den Spielen der vollen
    // Zeilen (boardGames): Zaehler und Nenner aus denselben Zeilen.
    const groupKeys = membersOf.get(familyKey) || [familyKey];
    const fullKeys = new Set(groupKeys.flatMap(k => (rawByFamily.get(k) || []).map(v => v.slug || v.clusterKey)));
    const minor = sumMinorRows(groupKeys.flatMap(k => minorByGroup.get(k) || []), fullKeys);
    const boardGames = variants.reduce((s, v) => s + (v.games || 0), 0);
    const totalGames = boardGames + minor.games;
    const weightedAvgPlacement = totalGames > 0
      ? (variants.reduce((s, v) => s + (v.avgPlacement ?? 0) * (v.games || 0), 0) + minor.place) / totalGames
      : null;
    const weightedTop4Rate = totalGames > 0
      ? (variants.reduce((s, v) => s + (v.top4Rate ?? 0) * (v.games || 0), 0) + minor.top4) / totalGames
      : null;
    const weightedTop1Rate = totalGames > 0
      ? (variants.reduce((s, v) => s + (v.top1Rate ?? 0) * (v.games || 0), 0) + minor.top1) / totalGames
      : null;
    const familyPickRate = variants.reduce((s, v) => s + (v.pickRate ?? 0), 0) + minor.pick;
    // Emblem-Aggregation aus typicalUnits[].topItems aller Variants. Set-aware
    // Pattern (tftIsEmblem) gegen public/tft-assets-N.json verifiziert.
    const emblemMap = new Map<string, number>();
    // Augment-Aggregation aus typicalAugments aller Variants — User-Vorgabe
    // 2026-06-20: „most-played emblems sowie augments bleibt bestehen".
    const augmentMap = new Map<string, number>();
    for (const v of variants) {
      for (const u of v.typicalUnits || []) {
        for (const it of (u.topItems || [])) {
          if (!tftIsEmblem(assets, it.apiName)) continue;
          emblemMap.set(it.apiName, (emblemMap.get(it.apiName) || 0) + (it.count || 0));
        }
      }
      for (const a of (v.typicalAugments || [])) {
        if (!a?.apiName) continue;
        augmentMap.set(a.apiName, (augmentMap.get(a.apiName) || 0) + (a.count || 0));
      }
    }
    const emblems = [...emblemMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([apiName, count]) => ({ apiName, count }));
    const augments = [...augmentMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([apiName, count]) => ({ apiName, count }));
    // Family-Stats-Override (User-Entscheid 2026-06-21 / architect F1): die
    // Listing-Card zeigte heute mainComp-Stats (= eines Sub-Clusters). Mit
    // C-Konsolidierung (familyKeyForMerge auf <trait>__<carry>) mergt die
    // Detail-Page-API alle Sub-Cluster — das Card-Avg müsste sonst von der
    // Detail-Avg abweichen. Wir injizieren die weighted-Family-Stats in
    // mainComp damit CompRow die Aggregat-Werte rendert (Listing↔Detail-
    // Konsistenz). Single-Variant-Family: weighted = mainComp.avgPlacement
    // → keine sichtbare Änderung.
    if (variants.length > 1 || minor.games > 0) {
      mainComp.avgPlacement = weightedAvgPlacement;
      mainComp.top4Rate = weightedTop4Rate;
      mainComp.top1Rate = weightedTop1Rate;
      mainComp.games = totalGames;
      mainComp.pickRate = familyPickRate;
    }
    const famUnits = familyUnits(groupKeys);
    const familyRoles = computeRoles(famUnits, boardGames, { ...roleOpts, keyCarry: carry });
    // Core/Flex der Hauptzeile: die Einteilung ihrer Build-Gruppe (oben), also
    // des gezeigten Boards — User 2026-10-10 „Gezeigtes Board" statt Familie,
    // nachdem 23 von 40 Zeilen nach Familie dem Board widersprachen. Die
    // Comp-DNA der Detailseite misst weiter die ganze Familie.
    // Item-Traeger am gezeigten Board messen, nicht an der ganzen Familie:
    // Units, die nur in einer Level-Variante stehen, fielen sonst unter die
    // Praesenz-Schwelle, obwohl sie auf diesem Board die Items tragen.
    const boardRoles = computeRoles(sumUnits([variantsBySort[0].typicalUnits]),
      variantsBySort[0].games || 0, roleOpts);
    const linkKey = catalogMode
      ? (rawByFamily.get(familyKey) || []).find(v => typeof v.compLink === 'string')?.compLink ?? undefined
      : undefined;
    out.push({
      familyKey,
      ...(linkKey && linkKey !== familyKey ? { linkKey } : {}),
      // Katalog-Modus: alle klassischen Familien der Comp-Zeilen (der Δ-Vergleich
      // summiert ueber sie, attachPatchDeltas), die Comp zuerst.
      memberKeys: catalogMode
        ? [...new Set([familyKey, ...(rawByFamily.get(familyKey) || []).map(v => compTraitFamilyKey(v.slug || v.clusterKey || '')),
          ...minor.keys.map(k => compTraitFamilyKey(k))])]
        : membersOf.get(familyKey) || [familyKey],
      ...(compParts ? { partKeys: compParts } : {}),
      trait,
      carry,
      carries: familyRoles.carries,
      tanks: familyRoles.tanks,
      itemCarriers: boardRoles.itemCarriers,
      level,
      variants: variants as FamilyComp[],
      mainComp: mainComp as FamilyComp,
      totalGames,
      familyPickRate,
      weightedAvgPlacement,
      weightedTop4Rate,
      weightedTop1Rate,
      emblems,
      augments,
    });
  }
  out.sort(compareFamilies(sortBy));
  markNameSuffixes(out, filteredComps, assets);
  return out;
}

/** Genannte Carries im Namen der Hauptzeile (CompRow: Familien-Rollen, Key-Carry der Hauptvariante). */
export function familyNamedCarries(f: CompFamily): string[] {
  const key = parseClusterKey(f.mainComp?.clusterKey || f.mainComp?.slug || '')?.carry ?? f.carry;
  return namedCarries({ carries: f.carries, tanks: f.tanks, itemCarriers: f.itemCarriers }, key);
}

// Doppelte Namen (User 06.12.2026, Punkt 3): Familien mit gleichem Trait-Namen
// und denselben genannten Carries hiessen gleich (gemessen 06.12., alle Raenge:
// 12 Gruppen, u. a. „Ionic Spark · Jinx & Gwen" mit Miss Fortune bzw. Zeri). Ihr
// Key-Carry kommt in Klammern dazu (`nameSuffix`). Steht er bei genau einer
// Familie der Gruppe schon im Namen, behaelt sie den Namen ohne Zusatz. Ueber
// alle Familien gerechnet, vor „Erweitert" und Suche — der Zusatz springt nicht.
// Liefert der Key-Carry keine Unterscheidung, kein Zusatz. Tragen die Zeilen den
// Zusatz schon (Teilliste der Startdaten, familyRowsFor), gilt der.
export function markNameSuffixes(families: CompFamily[], rows: CompApiRow[], assets: TftAssetsBundle | null): void {
  const given = new Map<string, string | null>();
  for (const r of rows) if (r.nameSuffix !== undefined) given.set(rowFamilyKey(r), r.nameSuffix);
  if (given.size > 0) {
    for (const f of families) {
      const s = (f.memberKeys ?? [f.familyKey]).map(k => given.get(k)).find(v => v != null);
      if (s) f.nameSuffix = s;
    }
    return;
  }
  const groups = new Map<string, Array<{ f: CompFamily; named: string[] }>>();
  for (const f of families) {
    const named = familyNamedCarries(f);
    const k = `${assets?.traits[f.trait]?.name || f.trait}|${named.join('&')}`;
    const g = groups.get(k);
    if (g) g.push({ f, named }); else groups.set(k, [{ f, named }]);
  }
  for (const g of groups.values()) {
    if (g.length < 2 || new Set(g.map(x => x.f.carry)).size !== g.length) continue;
    const plain = g.filter(x => x.named.includes(x.f.carry));
    for (const x of g) if (plain.length !== 1 || x !== plain[0]) x.f.nameSuffix = x.f.carry;
  }
}

/** Reihenfolge der Familien nach Sort-Metrik (Familien-Aggregat): Ø aufsteigend, sonst
 *  absteigend. Geteilt von buildCompFamilies und dem sortierbaren Kopf der Item-Detailseite. */
export function compareFamilies(sortBy: CompSortBy) {
  return (a: CompFamily, b: CompFamily): number => {
    switch (sortBy) {
      case 'win':  return -(a.weightedTop1Rate ?? 0) - -(b.weightedTop1Rate ?? 0);
      case 'top4': return -(a.weightedTop4Rate ?? 0) - -(b.weightedTop4Rate ?? 0);
      case 'pick': return (b.familyPickRate ?? 0) - (a.familyPickRate ?? 0);
      case 'games': return (b.totalGames ?? 0) - (a.totalGames ?? 0);
      case 'avg':
      default: return (a.weightedAvgPlacement ?? 9) - (b.weightedAvgPlacement ?? 9);
    }
  };
}

// Nur Comps des laufenden Sets. Das rollierende Zeitfenster reicht ueber den
// Set-Wechsel hinweg (gemessen 2026-08-27: 32 der 40 meistgespielten Familien
// stammten aus Set 17), und die RPC filtert nicht nach Set — `p_set` ist ohne
// `?set=`-Parameter null. Kriterium ist die Trait-Existenz im aktuellen
// Asset-Bundle statt einer Set-Nummer-Regex: das Bundle IST die Set-Grenze
// und kennt keine Praefix-Sonderfaelle (TFT17_ vs DA_18_ vs DA_Juggernaut18).
export function currentSetFamilies(families: CompFamily[], assets: TftAssetsBundle | null): CompFamily[] {
  if (!assets) return families;
  return families.filter(f => !!assets.traits[f.trait]);
}

// Kosten einer Comp fuer die Uebersicht nach Kosten und den Kostenfilter der
// Liste: die des ersten genannten Carrys (User 2026-09-28: Spellweaver · Veigar
// & LeBlanc gehoert zu 1-Cost). Wird ein genannter Carry mit 1–3 Kosten ueber
// die Familie ueberwiegend auf 3 Sternen gespielt (rerollPlan, dieselbe Regel
// wie die Companion-App), zaehlen seine Kosten (User 22.10.2026: Reroll-Carry
// hinter einem teureren Carry). null, wenn das Bundle keine Kosten 1–5 kennt.
export function familyCost(f: CompFamily, assets: TftAssetsBundle): number | null {
  const named = namedCarries({ carries: f.carries, tanks: f.tanks }, f.carry);
  const costOf = (cid: string) => assets.champions[cid]?.cost;
  const reroll = rerollPlan(named, f.variants, costOf);
  const costs = (reroll ? reroll.targets : named)
    .map(costOf)
    .filter((c): c is number => typeof c === 'number' && c >= 1 && c <= 5);
  return costs[0] ?? null;
}

// Harter Schnitt auf die 40 meistgespielten Familien — unabhaengig von der
// gewaehlten Sortierung. Erst nach Spielvolumen auswaehlen, dann in der
// Sortier-Reihenfolge rendern; sonst waeren es „die 40 besten" statt „die 40
// meistgespielten". Die Suche hebt den Schnitt auf, damit eine existierende
// Comp jenseits von Rang 40 auffindbar bleibt.
// Gleichstand nach familyKey: sonst entschiede bei gleichen Spielen auf Platz
// 40/41 die Sortierung, wer drin ist — und Startdaten (gerechnet mit avg)
// zeigten andere Familien als die Uebersicht in einer anderen Sortierung.
export function topFamilyKeys(families: CompFamily[]): Set<string> | null {
  return topKeysByGames(families.map(f => ({ key: f.familyKey, games: f.totalGames })), TOP_FAMILY_LIMIT);
}

/**
 * Kennung, auf die eine Familie verlinkt (Liste, Atlas, Sitemap) und die der
 * Publisher abfragt: die Hauptvariante, wenn sie in der Anker-Haelfte
 * (`familyKey`) liegt, sonst deren meistgespielte Variante. Bei zusammengelegten
 * Familien kann die Hauptvariante (beste Platzierung) in der anderen Haelfte
 * liegen — dann truege die lesbare Adresse einen anderen Carry als der erste
 * Name der Karte, und der Vorrat laege unter der falschen Haelfte (L2).
 */
type LinkVariant = { slug?: string | null; clusterKey?: string | null; games?: number | null };
// Katalog-Comp: bevorzugt eine Zeile, deren klassische Familie der Comp-Name
// ist; sonst die Hauptvariante — ihre Familie fuehrt die Detail-Route ueber den
// Katalog auf dieselbe Comp.
export function familyLinkSlug(f: { familyKey: string; mainComp: LinkVariant; variants?: LinkVariant[] }): string {
  const slugOf = (v: LinkVariant) => v.slug || v.clusterKey || '';
  const main = slugOf(f.mainComp);
  if (main && compTraitFamilyKey(main) === f.familyKey) return main;
  const own = (f.variants || [])
    .filter(v => compTraitFamilyKey(slugOf(v)) === f.familyKey)
    .sort((a, b) => (b.games ?? 0) - (a.games ?? 0));
  return own.length > 0 ? slugOf(own[0]) : main;
}

/**
 * Link-Ziel einer Familie (Liste, Unterzeilen, Atlas, Unit-/Item-Seiten,
 * Sitemap): im Katalog-Modus die Adress-Kennung der Comp (linkKey = ihr label,
 * Plan 03.12.2026 Punkt 2), sonst ihr Gruppen-Schluessel (Comp oder
 * Anker-Familie). Genau diese Kennung nennt die Seite als canonical
 * (compCanonicalKey, tft-comp-path.ts). familyLinkSlug bleibt fuer den
 * Publisher und den Waechter expectCompRedirect (braucht eine Kennung mit @),
 * ist als Link-Ziel aber falsch: hat keine Zeile die Familie der Comp, zeigte
 * er auf eine Seite, die eine ANDERE Comp als canonical nennt.
 */
export function familyLinkKey(f: { familyKey: string; linkKey?: string }): string {
  return f.linkKey ?? f.familyKey;
}

/**
 * Namens-Zusatz je Kennung (Link-Ziel, Familie, Teil-Familien) ueber alle
 * Zeilen eines Listen-Stands — fuer die Detailseite, die ihre Nachbarn nicht
 * kennt (comp-detail-data.ts). Nur Familien mit Zusatz.
 */
export function compNameSuffixes(rows: CompApiRow[], assets: TftAssetsBundle | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of buildCompFamilies(rows, 'games', assets)) {
    if (!f.nameSuffix) continue;
    for (const k of [familyLinkKey(f), f.familyKey, ...(f.memberKeys ?? [])]) if (!out.has(k)) out.set(k, f.nameSuffix);
  }
  return out;
}

/**
 * Link-Ziel einer einzelnen Zeile aus /api/tft/comps (Trait-Seite): die
 * Adress-Kennung ihrer Katalog-Comp (compLink), sonst ihre Familie. Zeilen ohne
 * Comp (compKey === null, Seite steht auf noindex) behalten ihren bisherigen Link.
 */
export function compLinkKey(c: { compKey?: string | null; compLink?: string | null; slug?: string | null; clusterKey?: string | null }): string {
  if (typeof c.compKey === 'string') return typeof c.compLink === 'string' ? c.compLink : c.compKey;
  const key = c.slug || c.clusterKey || '';
  return c.compKey === null ? key : familyKeyOf(key) ?? key;
}

// Die Familien der Standardliste (laufendes Set, 40 meistgespielte, ohne Suche)
// mit dem Slug, den der Detail-Vorrat des Publishers abfragt (familyLinkSlug,
// /api/tft/comps/families), und dem Link-Ziel (linkKey = familyLinkKey) fuer
// die Sitemap. Beide aus derselben Auswahl — sonst verlinkt die Sitemap Seiten,
// fuer die nichts vorgerechnet ist.
// `familyKey` ist der Schluessel des Detail-Vorrats (familyKeyForMerge).
export function listFamilyTargets(
  rows: CompApiRow[],
  assets: TftAssetsBundle | null,
): { slug: string; familyKey: string; linkKey: string }[] {
  // Vorrat-Schluessel = Gruppen-Schluessel (Katalog-Comp oder klassische
  // Familie), nicht die Familie des verlinkten Slugs — bei Katalog-Comps kann
  // der Slug aus einem anderen Trait stammen.
  return standardListFamilies(rows, assets)
    .map(f => ({ slug: familyLinkSlug(f), familyKey: f.familyKey, linkKey: familyLinkKey(f) }))
    .filter(t => typeof t.slug === 'string' && t.slug.length > 0);
}

// Die Standardansicht der Liste: laufendes Set, 40 meistgespielte Familien,
// ohne Suche. EINE Stelle fuer Sitemap, Detail-Vorrat (listFamilyTargets) und
// die Startdaten der Liste (shownFamilyRows) — liefen sie auseinander,
// verlinkte die Sitemap andere Comps, als vorgerechnet sind.
export function standardListFamilies(rows: CompApiRow[], assets: TftAssetsBundle | null): CompFamily[] {
  const families = currentSetFamilies(buildCompFamilies(rows, 'avg', assets), assets);
  return visibleFamilies(families, topFamilyKeys(families), '', assets);
}

// Endtag einer /api/tft/comps-Antwort (volle Tage, filters.dataEnd).
// Folgeabfragen (Aufstellungsbrett) rechnen damit ueber dieselben Tage.
export function dataEndOf(filters: unknown): string | null {
  const v = (filters as { dataEnd?: unknown } | null | undefined)?.dataEnd;
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

// Unit-Detailseite (User 19.10.2026: „Comps with this unit genau so wie auf dem
// Comps-Reiter"): die Familien der Standardansicht der Liste, deren gezeigtes
// Brett die Unit traegt. Gezeigt wird in CompRow die Hauptvariante mit ihren
// 9 meistgespielten Units — dieselbe Regel hier, sonst stuende eine Comp in
// der Liste ohne die Unit auf dem Brett.
export const SHOWN_BOARD_UNITS = 9;
export function familyShowsUnit(f: CompFamily, unitId: string): boolean {
  return [...(f.mainComp.typicalUnits || [])]
    .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
    .slice(0, SHOWN_BOARD_UNITS)
    .some(u => u.characterId === unitId);
}
export function unitListFamilies(rows: CompApiRow[], assets: TftAssetsBundle | null, unitId: string): CompFamily[] {
  return standardListFamilies(rows, assets).filter(f => familyShowsUnit(f, unitId));
}

// Item-Detailseite (User 02.11.2026: „zeige die Comps, bei denen die Carries am
// häufigsten das Item tragen -> mit den meisten Spielen"): die Familien der
// Standardansicht der Liste, nach den Kopien des Items auf ihren Item-Traegern
// (die Units, die in der Zeile Items tragen, auch Tanks — mit nur den genannten
// Carries haette Gargoyle keine Comp, gemessen 02.11.: 0 von 40), ueber alle
// Zeilen der Familie. Ab 30 Kopien, sonst landen Einzeltreffer in der Liste
// (Elderwood-Emblem: 1 Kopie in 23.308 Spielen Blossom·Zyra). Meiste zuerst,
// hoechstens 10. `topItems` traegt keine Platzierung: das Ø der Zeile bleibt
// das der ganzen Comp.
export const ITEM_COMP_MIN_COPIES = 30;
export const ITEM_COMP_LIMIT = 10;
export function itemListFamilies(rows: CompApiRow[], assets: TftAssetsBundle | null, itemId: string): CompFamily[] {
  const byKey = new Map<string, CompApiRow[]>();
  for (const r of rows) {
    const k = rowFamilyKey(r);
    const list = byKey.get(k);
    if (list) list.push(r); else byKey.set(k, [r]);
  }
  const copiesOf = (f: CompFamily) => {
    const holders = new Set(f.itemCarriers ?? [...f.carries, ...f.tanks]);
    let n = 0;
    for (const key of new Set(f.memberKeys ?? [f.familyKey])) {
      for (const r of byKey.get(key) || []) {
        for (const u of r.typicalUnits || []) {
          if (!holders.has(u.characterId)) continue;
          for (const it of u.topItems || []) if (it.apiName === itemId) n += Number(it.count) || 0;
        }
      }
    }
    return n;
  };
  return standardListFamilies(rows, assets)
    .map(f => ({ f, copies: copiesOf(f) }))
    .filter(x => x.copies >= ITEM_COMP_MIN_COPIES)
    .sort((a, b) => b.copies - a.copies || (a.f.familyKey < b.f.familyKey ? -1 : a.f.familyKey > b.f.familyKey ? 1 : 0))
    .slice(0, ITEM_COMP_LIMIT)
    .map(x => x.f);
}

// Helden-Augmente, deren Abzeichen eine Zeile der Familie zeigt (UnitHeroBadge):
// Hauptzeile mit den Familien-Rollen wie CompFamilyRow, Unterzeilen mit ihren
// eigenen wie CompRow, je die 9 meistgespielten Units.
const heroBadgeCache = new WeakMap<CompFamily, { assets: TftAssetsBundle; ids: string[] }>();
export function familyHeroBadges(f: CompFamily, assets: TftAssetsBundle | null): string[] {
  if (!assets) return [];
  const hit = heroBadgeCache.get(f);
  if (hit && hit.assets === assets) return hit.ids;
  const isComponent = componentCheckFromItems(assets.items);
  const ids = new Set<string>();
  const check = (c: FamilyComp, roles: CompRoles) => {
    const shown = [...(c.typicalUnits || [])]
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, SHOWN_BOARD_UNITS);
    for (const u of shown) {
      if (!heroAugmentIdOf(assets, u.characterId)) continue;
      const id = heroBadgeAugment(assets, u, shownItems(u, roles, isComponent, 3).map(it => it.apiName));
      if (id) ids.add(id);
    }
  };
  if (f.mainComp) check(f.mainComp, { carries: f.carries, tanks: f.tanks, itemCarriers: f.itemCarriers });
  for (const v of f.variants || []) {
    if (v.clusterKey === f.mainComp?.clusterKey) continue;
    check(v, computeRoles(v.typicalUnits, v.games, { set: assets.set, isComponent, keyCarry: parseClusterKey(v.clusterKey)?.carry }));
  }
  const out = [...ids];
  heroBadgeCache.set(f, { assets, ids: out });
  return out;
}

// Suche (User 06.12.2026: „Wenn ich bspw. nach Annie suche, finde ich keine
// Comp mit dem Annie Hero Augment"): zuerst Treffer im Namen (Trait, Carries),
// danach Comps mit der Unit auf dem gezeigten Brett oder mit einem passenden
// Helden-Augment-Abzeichen. Innerhalb jeder Gruppe die gewaehlte Sortierung.
// Gezeigter und englischer Name zaehlen, dazu die Kennung.
export function visibleFamilies(
  families: CompFamily[],
  topKeys: Set<string> | null,
  search: string,
  assets: TftAssetsBundle | null,
  lang: Lang = 'en',
  chips: readonly CompSearchChip[] = [],
): CompFamily[] {
  const q = search.trim().toLowerCase();
  if ((!q && chips.length === 0) || !assets) {
    return topKeys ? families.filter(f => topKeys.has(f.familyKey)) : families;
  }
  // Gezeigter und englischer Name zaehlen beide, auch auf Deutsch sagt man „Elderwood“.
  const hit = (meta: { name: string; names?: LocalizedNames } | undefined, id: string) => {
    const en = (meta?.name || id.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '')).toLowerCase();
    return en.includes(q) || !!tftLabel(meta, lang)?.toLowerCase().includes(q) || id.toLowerCase().includes(q);
  };
  const unitChips = chips.filter(c => c.kind === 'unit').map(c => c.id);
  const traitChips = chips.filter(c => c.kind === 'trait').map(c => c.id);
  const nameHits: CompFamily[] = [];
  const boardHits: CompFamily[] = [];
  for (const f of families) {
    // Alle Carries der Familie durchsuchen — nach dem Zusammenlegen steht
    // z. B. Soraka nicht mehr im Familien-Key, ist aber zweiter Carry.
    const carryIds = [...new Set([f.carry, ...f.carries].filter(Boolean))];
    const shown = () => [...(f.mainComp?.typicalUnits || [])]
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, SHOWN_BOARD_UNITS)
      .map(u => u.characterId);
    // Kaertchen (User 06.12.2026, „mit Enter die Unit locken" wie MetaTFT):
    // jedes muss passen — Unit unter den gezeigten oder genannter Carry, Trait
    // der Comp. Danach Freitext wie bisher.
    if (traitChips.some(id => id !== f.trait)) continue;
    if (unitChips.length) {
      const board = new Set(shown());
      if (unitChips.some(id => !carryIds.includes(id) && !board.has(id))) continue;
    }
    const chipName = unitChips.some(id => carryIds.includes(id));
    if (!q) {
      (chipName || unitChips.length === 0 ? nameHits : boardHits).push(f);
      continue;
    }
    if (hit(assets.traits[f.trait], f.trait) || carryIds.some(cid => hit(assets.champions[cid], cid))) {
      (chipName || unitChips.length === 0 ? nameHits : boardHits).push(f);
      continue;
    }
    const onBoard = shown().some(id => hit(assets.champions[id], id));
    if (onBoard || familyHeroBadges(f, assets).some(id => {
      const a = assets.augments[id];
      return hit(a, id) || tftAugmentLocalised(a, lang).name.toLowerCase().includes(q);
    })) boardHits.push(f);
  }
  return [...nameHits, ...boardHits];
}

/** Kaertchen der Comp-Suche: Unit oder Trait (Kennung aus dem Bundle). */
export interface CompSearchChip {
  kind: 'unit' | 'trait';
  id: string;
}

const CHIP_PARAM: Record<CompSearchChip['kind'], string> = { unit: 'units', trait: 'traits' };
const CHIP_ID = /^[A-Za-z0-9_]{1,64}$/;

/**
 * Kaertchen aus der Adresse (`?units=DA_Annie19,DA_Gwen19&traits=…`), in der
 * Reihenfolge der Adresse, ohne Doppel und ohne fremde Zeichen. Kennungen,
 * die das Bundle nicht kennt, faellt erst die Anzeige weg (knownChips).
 */
export function chipsFromParams(sp: { get(name: string): string | null }): CompSearchChip[] {
  const out: CompSearchChip[] = [];
  for (const kind of ['unit', 'trait'] as const) {
    for (const id of (sp.get(CHIP_PARAM[kind]) || '').split(',')) {
      if (CHIP_ID.test(id) && !out.some(c => c.kind === kind && c.id === id)) out.push({ kind, id });
    }
  }
  return out.slice(0, 12);
}

/** Adress-Teil der Kaertchen (`&units=…&traits=…`), leer ohne Kaertchen. */
export function chipsToQuery(chips: readonly CompSearchChip[]): string {
  let qs = '';
  for (const kind of ['unit', 'trait'] as const) {
    const ids = chips.filter(c => c.kind === kind).map(c => c.id);
    if (ids.length) qs += `&${CHIP_PARAM[kind]}=${ids.join(',')}`;
  }
  return qs;
}

/** Nur Kaertchen, die das Bundle kennt (alte Adresse aus einem frueheren Set). */
export function knownChips(chips: readonly CompSearchChip[], assets: TftAssetsBundle | null): CompSearchChip[] {
  if (!assets) return [];
  return chips.filter(c => (c.kind === 'unit' ? !!assets.champions?.[c.id] : !!assets.traits?.[c.id]));
}

/**
 * Vorschlaege fuer die Kaertchen: Units auf den Brettern und Traits der Comps
 * der geladenen Liste — andere ergaeben keinen Treffer.
 */
export function compSearchOptions(families: CompFamily[], assets: TftAssetsBundle | null): { units: string[]; traits: string[] } {
  if (!assets) return { units: [], traits: [] };
  const units = new Set<string>();
  const traits = new Set<string>();
  for (const f of families) {
    if (assets.traits?.[f.trait]) traits.add(f.trait);
    for (const v of f.variants || []) {
      for (const u of v.typicalUnits || []) if (assets.champions?.[u.characterId]) units.add(u.characterId);
    }
  }
  return { units: [...units].sort(), traits: [...traits].sort() };
}

// Die API-Zeilen, aus denen die Standardansicht der Liste und der Uebersicht
// entsteht: alle Zeilen der gezeigten Familien (laufendes Set, 40
// meistgespielte, ohne Suche). Die Server-Seite schickt nur diese als
// Startdaten (app/lib/seo/initial-data.ts), in der Form von `transform`.
// Gemessen 2026-10-14: 111 von 293 Zeilen; buildCompFamilies darauf ergibt fuer
// avg/top4/win/pick dieselben 40 Familien mit denselben Zahlen wie auf allen
// Zeilen. Die Auswahl der 40 (nach Spielen) haengt nicht an der Sortierung.
// Das gilt nur, solange die Familienregeln familien-lokal rechnen. Deshalb
// prueft die Funktion es bei jedem Aufruf nach (Standard-Sortierung, auf den
// Zeilen, wie sie ausgeliefert werden) und gibt null zurueck, wenn die
// Teildaten etwas anderes zeigen wuerden — dann gibt es keine Startdaten und
// die Seite laedt wie frueher alles im Browser.
export function shownFamilyRows<T extends CompApiRow>(
  rows: T[],
  assets: TftAssetsBundle | null,
  transform: (row: T) => T = row => row,
): T[] | null {
  return familyRowsFor(rows, list => standardListFamilies(list, assets), transform);
}

// Wie shownFamilyRows, fuer eine beliebige Auswahl von Familien (view): die
// Zeilen genau dieser Familien, oder null, wenn die Teildaten etwas anderes
// zeigen wuerden.
export function familyRowsFor<T extends CompApiRow>(
  rows: T[],
  view: (list: T[]) => CompFamily[],
  transform: (row: T) => T = row => row,
): T[] | null {
  const shown = view(rows);
  // Alle Zeilen der gezeigten Gruppen (inkl. Zwei-Carry-Mitglieder) — gleich,
  // ob die Gruppe eine klassische Familie oder eine Katalog-Comp ist.
  // Den Namens-Zusatz (ueber alle Zeilen gerechnet) an die Zeilen schreiben —
  // in der Teilliste fehlen gleichnamige andere Familien.
  const suffixOf = new Map<string, string | null>();
  for (const f of shown) for (const k of f.memberKeys ?? [f.familyKey]) suffixOf.set(k, f.nameSuffix ?? null);
  const subset = rows
    .filter(r => suffixOf.has(rowFamilyKey(r)))
    .map(r => ({ ...transform(r), nameSuffix: suffixOf.get(rowFamilyKey(r)) ?? null }));
  return familiesSignature(view(subset)) === familiesSignature(shown) ? subset : null;
}

// Alles, was eine Zeile der Liste oder eine Kachel der Uebersicht zeigt
// (Hauptzeile, Varianten, Rollen, welche Familien die Uebersicht nach dem
// Entdoppeln behaelt). Der Vorpatch-Vergleich kommt aus einer eigenen Abfrage
// (attachPatchDeltas), nicht aus diesen Zeilen.
function familiesSignature(families: CompFamily[]): string {
  return JSON.stringify([
    families.map(f => [
      f.familyKey, f.carries, f.tanks, f.itemCarriers, f.totalGames, f.familyPickRate,
      f.weightedAvgPlacement, f.weightedTop4Rate, f.weightedTop1Rate, f.emblems,
      f.mainComp.slug, f.mainComp.games, f.mainComp.avgPlacement, f.mainComp.coreFlex,
      f.variants.map(v => [v.slug, v.games, v.avgPlacement, v.top4Rate, v.top1Rate, v.pickRate, (v as CompApiRow).coreFlex]),
      f.memberKeys, f.nameSuffix ?? null,
    ]),
    dedupeByCarry(families).map(f => f.familyKey),
  ]);
}

// Startdaten-Zeile: ohne Mitspiel-Anteil je Unit (cooccurrence) — die Liste
// zeigt ihn in der Standardansicht nicht. Ein altes Trend-Feld (gespeicherte
// Staende von vor dem 18.10.2026) faellt weg: den Vergleich liefert seitdem
// /api/tft/patch-diff?full=1.
export function leanCompRow<Row extends CompApiRow>(row: Row): Row {
  const lean: CompApiRow = {
    ...row,
    typicalUnits: (row.typicalUnits || []).map(u => {
      const unit: typeof u & { cooccurrence?: unknown } = { ...u };
      delete unit.cooccurrence;
      return unit;
    }),
  };
  delete (lean as { velocity?: unknown }).velocity;
  return lean as Row;
}

// Uebersicht ohne Doppelungen (User 2026-09-28: „Nimm immer nur die Comp mit
// dem höchsten AVP", Option C + Nachtrag in .claude/plan-current.md). Zwei
// Familien gelten als dieselbe Comp, wenn
//  a) jeder benannte Carry der einen in der anderen Carry oder Item-Traeger ist
//     und umgekehrt — Hunter und Juggernaut Ashe & Sivir sind dieselbe Comp mit
//     anderer Frontline (nur 33 % gleiche Units), oder
//  b) sie einen benannten Carry teilen UND ihre Kern-Units
// zu >= 60 % gleich sind (die 8 meistgespielten Units des gezeigten Boards —
// nicht die Praesenz-Schwelle aus resolveFamilies: mainComp.games ist nach dem
// Familien-Override die Summe der Familie, die Units stammen aber aus EINER
// Variante, dann faellt fast jede Unit unter 50 %). Behalten wird die mit der
// besten Ø-Platzierung. Verglichen wird nur gegen bereits behaltene Familien, nie verkettet — sonst
// schluckt ein Knoten-Carry wie Sivir (9 von 40 Familien) fremde Boards.
// Reihenfolge der Rueckgabe = Reihenfolge der Eingabe.
export const DEDUPE_MIN_JACCARD = 0.6;
const DEDUPE_BOARD_UNITS = 8;

const unitGames = (u: object): number => Number((u as { gamesWithUnit?: unknown }).gamesWithUnit) || 0;

function boardUnitIds(f: CompFamily): Set<string> {
  return new Set([...(f.mainComp.typicalUnits || [])]
    .sort((a, b) => (unitGames(b) || b.count || 0) - (unitGames(a) || a.count || 0))
    .slice(0, DEDUPE_BOARD_UNITS)
    .map(u => u.characterId));
}

type DedupeInfo = { f: CompFamily; named: string[]; core: Set<string>; carriers: Set<string> };
const dedupeInfo = (f: CompFamily): DedupeInfo => ({
  f,
  named: namedCarries({ carries: f.carries, tanks: f.tanks }, f.carry),
  core: boardUnitIds(f),
  carriers: new Set([...(f.carries || []), ...(f.itemCarriers || [])]),
});
// x ist ein Doppel der (besseren, behaltenen) k.
const isDedupeDup = (k: DedupeInfo, x: DedupeInfo): boolean =>
  (k.named.length > 0 && k.named.every(c => x.carriers.has(c)) && x.named.every(c => k.carriers.has(c)))
  || (k.named.some(c => x.named.includes(c)) && jaccard(k.core, x.core) >= DEDUPE_MIN_JACCARD);
const dedupeAvp = (f: CompFamily) => f.weightedAvgPlacement ?? Number.POSITIVE_INFINITY;
const dedupeFamilyOrder = (a: CompFamily, b: CompFamily) => dedupeAvp(a) - dedupeAvp(b) || (b.totalGames ?? 0) - (a.totalGames ?? 0);
const dedupeOrder = (a: DedupeInfo, b: DedupeInfo) => dedupeFamilyOrder(a.f, b.f);

export function dedupeByCarry(families: CompFamily[]): CompFamily[] {
  const info = families.map(dedupeInfo);
  const kept: DedupeInfo[] = [];
  for (const x of [...info].sort(dedupeOrder)) {
    if (!kept.some(k => isDedupeDup(k, x))) kept.push(x);
  }
  const keep = new Set(kept.map(k => k.f));
  return families.filter(f => keep.has(f));
}

/**
 * Dieselbe Regel als Beziehung: je Familie die Schluessel der Familien davor
 * (bessere Ø), als deren Doppel sie gilt. Wer die Familien vorher filtert (App:
 * Kosten, Erweitert), bekommt mit dupOfKeep exakt dedupeByCarry der gefilterten.
 */
export function dedupeDupOf(families: CompFamily[]): Map<string, string[]> {
  const info = [...families.map(dedupeInfo)].sort(dedupeOrder);
  const out = new Map<string, string[]>();
  info.forEach((x, i) => {
    const dup = info.slice(0, i).filter(k => isDedupeDup(k, x)).map(k => k.f.familyKey);
    if (dup.length) out.set(x.f.familyKey, dup);
  });
  return out;
}

/**
 * Reihenfolge, in der dedupeByCarry behaelt (Ø, bei Gleichstand mehr Spiele
 * zuerst), als Rang je Familie. Die App behaelt damit in derselben Reihenfolge
 * statt in der Reihenfolge der Antwort (die hat keine Gleichstandsregel).
 */
export function dedupeRank(families: CompFamily[]): Map<string, number> {
  return new Map([...families].sort(dedupeFamilyOrder).map((f, i) => [f.familyKey, i]));
}

// Vorpatch-Vergleich (User 18.10.2026) an Familien und Varianten haengen.
// Familie: alle Cluster ihrer Teil-Familien (memberKeys, inkl. Zwei-Carry-
// Merge) im ganzen Patch, jede Seite fuer sich summiert — so zaehlen Cluster mit,
// die im gewaehlten Tage-Fenster nicht vorkommen. Die Hauptzeile zeigt den Wert
// der Familie (wie ihre uebrigen Zahlen), Unterzeilen den ihrer Variante.
// sortByDelta (Trending): beste Verbesserung zuerst, ohne Wert ans Ende,
// Gleichstand nach Ø-Platz. Ohne Index unveraendert.
/**
 * Familien-Schluessel, ueber deren Cluster das Δ einer Familie summiert wird.
 * Beide Seiten je Katalog-Comp gezaehlt: ihre Zeilen tragen schon den
 * Comp-Schluessel, die klassischen Mitglieder wuerden fremde Comps mitzaehlen.
 * Zusammengelegte Comp: alle Teil-Comps zaehlen, sonst stuende die Summe gegen
 * nur eine Teil-Comp des Vorpatches.
 */
export function compDeltaKeysOf(f: Pick<CompFamily, 'familyKey' | 'memberKeys' | 'partKeys'>, assign?: CompAssign): string[] {
  return assign === 'catalog' || assign === 'catalog2'
    ? (f.partKeys ?? [f.familyKey])
    : [...new Set([...(f.memberKeys ?? [f.familyKey]), ...(f.partKeys ?? [])])];
}

/** Beide Seiten je Familien-Schluessel summiert (Companion-Huelle, familyDeltaFromSums). */
export function compDeltaFamilySums(index: PatchDeltaIndex): PatchDeltaFamilySums {
  const out: PatchDeltaFamilySums = {};
  const add = (k: string, i: 0 | 2, g: number, s: number) => {
    const fk = compTraitFamilyKey(k);
    const x = (out[fk] ??= [0, 0, 0, 0]);
    x[i] += g; x[i + 1] += s;
  };
  for (const [k, v] of index.now) add(k, 0, v.g, v.s);
  for (const [k, v] of index.prev) add(k, 2, v.g, v.s);
  return out;
}

export function attachPatchDeltas(
  families: CompFamily[],
  index: PatchDeltaIndex | null,
  sortByDelta: boolean,
): CompFamily[] {
  if (!index) return families;
  const byFamily = new Map<string, string[]>();
  for (const k of new Set([...index.now.keys(), ...index.prev.keys()])) {
    const fk = compTraitFamilyKey(k);
    const list = byFamily.get(fk);
    if (list) list.push(k); else byFamily.set(fk, [k]);
  }
  const keysOf = (f: CompFamily) => compDeltaKeysOf(f, index.assign);
  const out = families.map(f => {
    const delta = sumDeltaKeys(index, keysOf(f).flatMap(m => byFamily.get(m) ?? []));
    return {
      ...f,
      delta,
      mainComp: { ...f.mainComp, delta },
      variants: f.variants.map(v => ({
        ...v,
        delta: sumDeltaKeys(index, (v as CompApiRow)._clusterKeys ?? [v.slug || v.clusterKey]),
      })),
    };
  });
  if (sortByDelta) {
    const d = (f: CompFamily) => f.delta?.deltaAvgPlace ?? Number.POSITIVE_INFINITY;
    out.sort((a, b) => d(a) - d(b) || (a.weightedAvgPlacement ?? 9) - (b.weightedAvgPlacement ?? 9));
  }
  return out;
}

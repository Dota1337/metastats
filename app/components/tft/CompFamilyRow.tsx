'use client';
import { useId, useMemo, useState } from 'react';
import type { TftAssetsBundle } from '../../lib/tft-cdragon';
import CompRow from './CompRow';
import CompBoardPanel, { prefetchCompBoard, type CompBoardParams } from './CompBoardPanel';
import { useI18n } from '../../lib/i18n';
import { compPath } from '../../lib/tft-comp-path';
import { familyLinkKey } from '../../lib/tft-comp-families';
import type { PatchDelta } from '../../lib/tft-patch-delta';
import type { DeltaView } from './CompRow';
import type { DayDeltaView } from './CompDayDelta';

// CompFamilyRow — Trait+Carry-Family-Card mit Drop-Down (MetaTFT-Style).
// Hauptcomp rendert als reguläre CompRow mit Toggle-Pfeil zwischen Trait+
// Carry-Header und Champion-Strip. Beim Aufklappen werden die Sub-Variants
// als reguläre CompRows drunter gerendert — identisches Layout, Stats-
// Spalten sauber untereinander. Singletons rendern direkt als CompRow ohne
// Toggle.

export interface FamilyComp {
  slug: string;
  clusterKey: string;
  games: number;
  avgPlacement: number | null;
  avgLevel?: number | null;
  top4Rate: number | null;
  top1Rate: number | null;
  pickRate: number | null;
  typicalUnits: Array<{ characterId: string; count: number; topItems?: Array<{ apiName: string; count: number }> }>;
  [key: string]: unknown;
}

export interface CompFamily {
  familyKey: string;           // <trait>__<carry> (bei zusammengelegten Familien der Anker)
  // Adress-Kennung der Katalog-Comp (label, compLinkOf), fehlt = familyKey.
  linkKey?: string;
  // Alle Teil-Familien (<trait>__<carry>), bei zusammengelegten der Anker zuerst.
  memberKeys?: string[];
  // Zusammengelegte Comp (0109): alle Teil-Comps, Grund-Comp zuerst.
  partKeys?: string[];
  trait: string;
  carry: string;
  // Aus den Items der ganzen Familie erkannt (tft-comp-roles), staerkster Carry zuerst.
  carries: string[];
  tanks: string[];
  itemCarriers?: string[];
  level: number;
  variants: FamilyComp[];
  mainComp: FamilyComp;
  totalGames: number;
  familyPickRate: number | null;
  weightedAvgPlacement: number | null;
  weightedTop4Rate: number | null;
  weightedTop1Rate: number | null;
  emblems: Array<{ apiName: string; count: number }>;
  augments: Array<{ apiName: string; count: number }>;
  // Vorpatch-Vergleich (attachPatchDeltas); fehlt ohne Vergleich.
  delta?: PatchDelta | null;
  // Key-Carry in Klammern hinter dem Namen, wenn eine andere Familie gleich
  // heisst (buildCompFamilies, markNameSuffixes); fehlt sonst.
  nameSuffix?: string;
}

// Haupt- UND Unterzeilen zeigen auf die Adresse, die die Comp-Seite als
// canonical nennt (familyLinkKey, wie die Sitemap). Bis 09.11.2026 verlinkten
// Unterzeilen ihre eigene Variante — deren Seite nannte eine andere Comp als
// eigentliche Adresse (Search Console: „Duplikat – Google hat eine andere Seite
// … bestimmt“). Inhalt gleich: die Seite der Variante zeigt ihre Comp.
function familyHref(key: string, region: string, bucket: string, days?: number): string {
  return `${compPath(key)}?bucket=${bucket}&region=${region}${days ? `&days=${days}` : ''}`;
}

export default function CompFamilyRow({
  family,
  rank,
  assets,
  region,
  bucket,
  days,
  patch,
  deltaView = null,
  dayDelta = null,
  compareSelected = false,
  onCompareToggle = null,
  end = null,
}: {
  family: CompFamily;
  rank: number;
  assets: TftAssetsBundle | null;
  region: string;
  bucket: string;
  days?: number;
  // Patch-Filter der Seite (auch Alias wie "current") fuer das Aufstellungsbrett.
  patch: string;
  // Vergleichs-Spalte „vs Vorpatch" (Werte in family.delta / variant.delta).
  deltaView?: DeltaView | null;
  // Tages-Pfeil der Comp (tft-comp-day-delta.ts), nur an der Hauptzeile.
  dayDelta?: DayDeltaView | null;
  // Compare-Toggle (User-Flow für /tft/comps/compare). Listing-Page hält den
  // Selection-State + reicht hier mit dem Family-Main-Slug durch.
  compareSelected?: boolean;
  onCompareToggle?: (() => void) | null;
  // Endtag der Liste (volle Tage) fuer das Aufstellungsbrett.
  end?: string | null;
}) {
  const { withLang } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  // MetaTFT-Comp der Hauptzeile (CompRow meldet sie); undefined bis die
  // Anleitungen geladen sind, dann ordnet die Board-Route selbst zu.
  const [guide, setGuide] = useState<string | null | undefined>(undefined);
  const boardId = `comp-board-${useId().replace(/:/g, '')}`;
  const familyRoles = { carries: family.carries, tanks: family.tanks, itemCarriers: family.itemCarriers };

  // Aufstellungsbrett der ganzen Familie. Abgefragt wird die meistgespielte
  // Variante: fuer genau die gibt es den vorberechneten Detail-Stand
  // (publish-snapshot-bundle, Top-N nach Spielen), und das Ergebnis ist
  // familienweit, also fuer jede Variante gleich.
  const boardParams = useMemo<CompBoardParams>(() => {
    const key = [...family.variants].sort((a, b) => (b.games || 0) - (a.games || 0))[0] ?? family.mainComp;
    const carries = [...new Set([...(family.carries || []), ...(family.itemCarriers || [])])].filter(Boolean).slice(0, 6);
    return { slug: key.slug, patch, bucket, days: days ?? 3, region, carries, guide, end };
  }, [family.variants, family.mainComp, family.carries, family.itemCarriers, patch, bucket, days, region, guide, end]);
  const boardToggle = {
    expanded: boardOpen,
    onToggle: () => setBoardOpen(o => !o),
    onPrefetch: () => prefetchCompBoard(boardParams),
    controlsId: boardId,
  };
  const boardPanel = boardOpen ? <CompBoardPanel id={boardId} params={boardParams} assets={assets} /> : null;

  // Single-Variant-Family: regular CompRow ohne Toggle.
  if (family.variants.length === 1) {
    return (
      <div>
        <CompRow
          comp={family.mainComp as Parameters<typeof CompRow>[0]['comp']}
          rank={rank}
          assets={assets}
          href={withLang(familyHref(familyLinkKey(family), region, bucket, days))}
          deltaView={deltaView}
          dayDelta={dayDelta}
          compareSelected={compareSelected}
          onCompareToggle={onCompareToggle}
          roles={familyRoles}
          nameTrait={family.trait} nameSuffix={family.nameSuffix ?? null}
          boardToggle={boardToggle}
          onGuide={setGuide}
        />
        {boardPanel}
      </div>
    );
  }

  // Sub-Variants ohne Main — sortiert by games desc.
  const subVariants = [...family.variants]
    .filter(v => v.clusterKey !== family.mainComp.clusterKey)
    .sort((a, b) => (b.games || 0) - (a.games || 0));

  // Family-Wrapper grenzt Hauptcomp + Sub-Variants als visuelle Einheit von
  // der nachfolgenden Comp ab — linke orange Akzent-Border (matched Pfeil-
  // Farbe), leichter Background-Tint, mb-4 Abstand zur nächsten Family-Card.
  return (
    <div
      className="mb-4 pl-2 rounded-md overflow-hidden"
      style={{
        borderLeft: '4px solid rgba(249,115,22,0.55)',
        backgroundColor: 'rgba(249,115,22,0.07)',
      }}
    >
      <CompRow
        comp={family.mainComp as Parameters<typeof CompRow>[0]['comp']}
        rank={rank}
        assets={assets}
        href={withLang(familyHref(familyLinkKey(family), region, bucket, days))}
        deltaView={deltaView}
        dayDelta={dayDelta}
        expandToggle={{ expanded, onToggle: () => setExpanded(e => !e) }}
        compareSelected={compareSelected}
        onCompareToggle={onCompareToggle}
        roles={familyRoles}
        nameTrait={family.trait} nameSuffix={family.nameSuffix ?? null}
        boardToggle={boardToggle}
        onGuide={setGuide}
      />
      {boardPanel}

      {/* Drop-Down — Sub-Variants als reguläre CompRows rendern (identisches
          Layout zur Hauptcomp, Stats-Spalten sauber untereinander). rank=0
          → CompRow rendert die rank-Spalte leer als visueller Indent.
          grid-rows-Animation: aufgeklappt = 1fr, zugeklappt = 0fr → max-height
          ungebunden bei Aufklappen, gleichzeitig sauber animiertes Ein-/Aus-
          schieben. */}
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out"
        style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
      >
        <div className="overflow-hidden">
          {subVariants.length > 0 && (
            <div className="mt-1.5 mb-0.5 space-y-1 pl-1 relative">
              {/* Indent-Marker: dünne vertikale Linie als visueller „gehört zur Familie"-Indikator */}
              <div
                className="absolute left-0 top-1 bottom-1 w-px"
                style={{ backgroundColor: 'rgba(249,115,22,0.35)' }}
                aria-hidden="true"
              />
              {subVariants.map(v => (
                <CompRow
                  key={v.clusterKey}
                  comp={v as Parameters<typeof CompRow>[0]['comp']}
                  rank={0}
                  assets={assets}
                  href={withLang(familyHref(familyLinkKey(family), region, bucket, days))}
                  deltaView={deltaView}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

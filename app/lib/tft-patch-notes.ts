// Patch-Notes-Reader. Quelle seit 16.12.2026: Riots offizielle Notes, tactics.tools
// nur als Ersatz (Quelle je Patch im Feld `source`), gebaut von
// scripts/refresh-patch-notes.mjs nach public/tft-patch-notes-{set}.json.
// Sets 17/18 stammen ganz von tactics.tools (Datei-Feld `source`).
//
// Pattern analog zu tft-augment-stages.ts / tft-augment-tiers-Override —
// scraped third-party constants per Set + Patch, gerendert auf der
// /tft/patch/[version] Detail-Page als zusätzliche „Was hat sich
// geändert"-Sektion.
//
// Datenquellen-Doku: reference_tft_patch_notes_source.md

import { CURRENT_SET } from './current-set';
import { traitPath } from './tft-trait-path';
import type { TftAssetsBundle } from './tft-cdragon';

export type PatchNoteKind = 'unit' | 'trait' | 'item' | 'augment';

export interface PatchNoteEntry {
  apiName: string | null;   // null bei nicht-aufgelöstem Entity
  kind?: PatchNoteKind;     // ab Riot-Quelle: Art der Detailseite
  displayName: string;
  change: string;
}

export interface PatchNoteSection {
  category: string;          // z.B. „LARGE CHANGES · TRAITS" / „BUG FIXES"
  day?: string;              // Mid-Patch-Update: Tag (YYYY-MM-DD)
  patch?: string;            // Mid-Patch-Update: B-Patch, zu dem der Tag gehört (19.1b)
  entries: PatchNoteEntry[];
}

export interface PatchNoteOverride {
  set: number;
  source: string;
  fetchedAt: string;
  patches: Record<string, {
    source?: string;         // 'riot' | 'tactics.tools'; fehlt bei Set 17/18 (Datei-source)
    url?: string;
    scrapedAt: string;
    sections: PatchNoteSection[];
    counts: { totalEntries: number; withApiName: number };
  }>;
}

// Riot-Patch-Notes-URL je Locale. KORRIGIERT 2026-06-21 nach classification-
// reviewer Spot-Check: richtige Subdomain ist `teamfighttactics.leagueof
// legends.com` (NICHT www.leagueoflegends.com), und das `-notes`-Suffix
// gehört NICHT mehr in den URL-Pfad (Set 17 hat `patch-X-Y/`, nicht
// `patch-X-Y-notes/`). Konsistent mit dem existing tftPatchUrl()-Helper
// in app/api/tft/patch-notes/route.ts.
// B-Patches (18.5b) haben keine eigene Seite (Riot: 404 auf patch-18-5b,
// 200 auf patch-18-5, gemessen 26.10.2026) — sie stehen in den Notes des
// Hauptpatches, also ohne den Buchstaben verlinken.
export function riotPatchNotesUrl(patch: string, lang: string): string {
  const localeMap: Record<string, string> = {
    de: 'de-de', en: 'en-us', ko: 'ko-kr', zh: 'zh-cn', es: 'es-es', fr: 'fr-fr',
  };
  const locale = localeMap[lang] || 'en-us';
  const slug = patch.replace(/[a-z]+$/i, '').replace(/\./g, '-');
  return `https://teamfighttactics.leagueoflegends.com/${locale}/news/game-updates/teamfight-tactics-patch-${slug}/`;
}

const cached = new Map<number, Promise<PatchNoteOverride | null>>();

/** Set eines Patches („18.7“ → 18); ohne lesbare Zahl das laufende Set. */
export function setOfPatch(patch: string): number {
  const n = Number.parseInt(patch, 10);
  return Number.isFinite(n) && n > 0 ? n : CURRENT_SET;
}

// Datei des Sets, zu dem der Patch gehört — alte Sets behalten ihre Notes
// (bis 16.12.2026 lud die Seite nur das laufende Set, 18.x zeigte nichts).
export function loadPatchNotes(set: number = CURRENT_SET): Promise<PatchNoteOverride | null> {
  let p = cached.get(set);
  if (!p) {
    p = fetch(`/tft-patch-notes-${set}.json`)
      .then(r => r.ok ? r.json() : null)
      .catch(() => null);
    cached.set(set, p);
  }
  return p;
}

// Notes eines Patches oder null. Ein B-Patch (19.1b) hat keine eigene Seite bei
// Riot: er zeigt die Mid-Patch-Updates seiner Basis, die ihm zugeordnet sind.
export function patchNotesFor(
  override: PatchNoteOverride | null,
  patch: string,
): { sections: PatchNoteSection[]; scrapedAt: string; source: string } | null {
  if (!override?.patches) return null;
  const base = patch.replace(/[a-z]+$/i, '');
  const entry = override.patches[base];
  if (!entry) return null;
  const source = entry.source ?? override.source;
  if (base === patch) return { sections: entry.sections, scrapedAt: entry.scrapedAt, source };
  const sections = entry.sections.filter(s => s.patch === patch);
  return sections.length ? { sections, scrapedAt: entry.scrapedAt, source } : null;
}

/** Quelle eines Patches ist Riot (sonst tactics.tools). */
export const isRiotSource = (source: string | undefined) => source === 'riot';

// Detailseite eines Eintrags. Mit `kind` (Riot-Quelle) eindeutig; ohne (Set 17/18,
// tactics.tools) über das Kennungs-Muster wie bisher.
export function patchEntityHref(
  entry: Pick<PatchNoteEntry, 'apiName' | 'kind'>,
  traits?: TftAssetsBundle['traits'] | null,
): string | null {
  const { apiName, kind } = entry;
  if (!apiName) return null;
  if (kind === 'unit') return `/tft/units/${encodeURIComponent(apiName)}`;
  if (kind === 'trait') return traitPath(traits, apiName);
  if (kind === 'item') return `/tft/items/${encodeURIComponent(apiName)}`;
  if (kind === 'augment') return `/tft/augments/${encodeURIComponent(apiName)}`;
  if (/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?Augment_/i.test(apiName)) return `/tft/augments/${encodeURIComponent(apiName)}`;
  if (/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?Item_/i.test(apiName)) return `/tft/items/${encodeURIComponent(apiName)}`;
  // Champion + Trait teilen sich das gleiche TFT<N>_<Name>-Pattern.
  // Pragmatic-Default: wir linken auf /tft/units — die Detail-Page wird ein
  // 404 zeigen wenn es ein Trait war. UI-Polish-Iteration: später disambi-
  // guieren via Bundle-Lookup.
  return `/tft/units/${encodeURIComponent(apiName)}`;
}

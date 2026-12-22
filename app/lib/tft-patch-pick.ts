// Welche Patches das Auswahlfeld der Statistik-Listen anbietet — eine Regel fuer
// das Feld (StatsFilterBar) und fuer Links/gespeicherte Filter (Comp-Seiten).
//
// Anlass 22.12.2026: die Comp-Listen aelterer Patches werden nicht vorgerechnet,
// ein alter Link oder gespeicherter Patch (19.1c) endete in „Daten nicht
// erreichbar“. User: solche Links zeigen den aktuellen Patch.
import { previousPatchOf } from './snapshot-matrix';
import type { PatchInfo } from './tft-filters';

/** Neuester Patch, uebersprungene Kurz-Patches (zu wenig Datentage), Vorpatch. */
export function patchChoices(patches: readonly PatchInfo[]): { newest: PatchInfo | null; skipped: PatchInfo[]; previous: PatchInfo | null } {
  const newest = patches[0] ?? null;
  const previous = previousPatchOf(patches, newest?.patch);
  return { newest, skipped: patches.slice(1, previous ? patches.indexOf(previous) : patches.length), previous };
}

/**
 * Patch eines Links oder Speichers als waehlbarer Wert: `current`, `previous`
 * oder ein Kurz-Patch; alles andere wird `current`. Ohne Patch-Liste
 * unveraendert (dann laesst sich nichts entscheiden).
 */
export function selectablePatch(patch: string, patches: readonly PatchInfo[]): string {
  const { newest, skipped, previous } = patchChoices(patches);
  if (!newest) return patch;
  if (previous && (patch === 'previous' || patch === previous.patch)) return 'previous';
  // Ohne Vorpatch (Set-Start) reichte `skipped` ueber die ganze Liste, auch fruehere Sets.
  return skipped.some(p => p.patch === patch && p.set_number === newest.set_number) ? patch : 'current';
}

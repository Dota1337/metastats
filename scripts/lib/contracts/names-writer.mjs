// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefart names-writer.
// Importiert nie contracts.mjs (kein Ring).

import { isOnBox } from './core.mjs';
import { supaGet } from './supabase.mjs';

// --- Namensverzeichnis je Region (names-writer, 10.12.2026) ----------------
// Bewertung in scripts/lib/tft-player-names-writer.mjs. Liest die
// Statusdateien des Tageslaufs und prueft eine Stichprobe per Primaerschluessel
// gegen tft_player_names — die fruehere Zaehlung ueber last_seen hatte keinen
// Index, lief selbst in die 20-s-Grenze und mass nichts mehr.
export async function checkNamesWriter(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  if (process.env.TFT_NAMES_WRITE === '0') return r('skipped', 'Namens-Schreiben abgeschaltet (TFT_NAMES_WRITE=0)');
  const nw = await import('../tft-player-names-writer.mjs');
  const { ACTIVE_REGIONS } = await import('../active-regions.mjs');
  const dir = c.dir || nw.NAMES_STATUS_DIR;
  const files = new Map(ACTIVE_REGIONS.map((rg) => [rg, nw.readStatusFile(dir, rg)]));
  const now = Date.now();
  const samples = nw.collectSamples(files, now);
  let missing = [];
  if (samples.length) {
    const list = samples.map((x) => x.puuid).join(',');
    const res = await supaGet(`tft_player_names?select=puuid,last_seen&puuid=in.(${list})`);
    missing = nw.missingSamples(samples, await res.json());
  }
  const v = nw.evaluateNamesStatus({
    regions: ACTIVE_REGIONS, files, cursor: nw.newestCursor(c.cursorDir || '/etc/metastats-crawler'), now, missing,
  });
  return r(v.status, v.detail);
}

// Rang-Auswahl der TFT-Detailseiten (TierFilter). Eigenes Modul ohne
// 'use client', damit die Server-Seiten (SEO-Plan Schritt 5) denselben
// Start-Rang aus der Adresse lesen wie der Browser.
import { tftStatsBucket } from './rank-groups';

export type TierBucket = 'all' | 'challenger' | 'grandmaster_plus' | 'master_plus' | 'diamond_plus' | 'emerald_plus' | 'platinum_plus'
  | 'gold' | 'silver' | 'bronze';

// Rang beim Aufruf jeder TFT-Seite (User 02.12.2026: „immer erst mal auf Alle
// Ränge"). EINE Stelle fuer Listen, Detailseiten, API, Sitemap und Vorrat; die
// importfreien Dateien (snapshot-matrix, route-mirror, comp-trend-files,
// explorer-unit-warm) haelt tft-tier-bucket.test.mjs gleich.
export const TFT_DEFAULT_BUCKET: TierBucket = 'all';

// Rangfolge von oben, Einzel-Master/-GM/-Diamond/-Emerald/-Platinum gibt es
// nicht mehr (2026-09-13). `all` und die X+-Gruppen stehen in DETAIL_BUCKETS
// (app/lib/snapshot-matrix.ts), Gold/Silber/Bronze rechnen live. Die Filterleiste
// der Listen (StatsFilterBar) baut ihre Auswahl aus dieser Reihe: eine Auswahl,
// die nur eine Seite kennt, zeigte dort bis 02.12.2026 „Noch keine Daten".
export const TIER_BUCKETS: readonly TierBucket[] = [
  'all', 'challenger', 'grandmaster_plus', 'master_plus', 'diamond_plus', 'emerald_plus', 'platinum_plus',
  'gold', 'silver', 'bronze',
];

/** ?bucket= aus der URL lesen; alte Einzelraenge (master, diamond …) auf die Gruppe biegen. */
export function tierBucketFromParam(raw: string | null | undefined, fallback: TierBucket = TFT_DEFAULT_BUCKET): TierBucket {
  if (!raw) return fallback;
  const v = tftStatsBucket(raw.toLowerCase());
  return TIER_BUCKETS.includes(v as TierBucket) ? (v as TierBucket) : fallback;
}

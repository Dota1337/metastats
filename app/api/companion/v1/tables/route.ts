// Loot-Tabellen fuer die Overwolf-App (ab 0.10): ?lang=de|en|ko|zh|es|fr,
// Texte fertig (companion-tables.ts). Datei und Namen kommen ueber den eigenen
// Ursprung wie in lookups, nicht per Dateizugriff: public/ liegt in
// Vercel-Functions nicht sicher bei (current-set.ts). Abschalter COMPANION_TABLES=0.
import { NextRequest } from 'next/server';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import { CURRENT_SET } from '../../../../lib/current-set';
import { isLang, type Lang } from '../../../../lib/lang-path';
import { normalizeLootTables } from '../../../../lib/tft-loot-tables';
import { lootTableNames } from '../../../../lib/tft-loot-names';
import { companionTables } from '../../../../lib/companion-tables';
import { COMPANION_API_VERSION, companionJson, companionPreflight } from '../../../../lib/companion-api';

const FAIL = { cdn: 'public, s-maxage=10, stale-while-revalidate=60', browser: 'no-store' };

export function OPTIONS() {
  return companionPreflight();
}

export async function GET(request: NextRequest) {
  if (process.env.COMPANION_TABLES === '0') {
    return companionJson({ v: COMPANION_API_VERSION, error: 'disabled' }, { status: 404, cdn: 'no-store', browser: 'no-store' });
  }
  const raw = request.nextUrl.searchParams.get('lang');
  const lang: Lang = raw && isLang(raw) ? raw : 'en';
  const origin = trustedSelfOrigin(request.nextUrl);
  const get = <T,>(path: string) => fetch(`${origin}${path}`).then(r => (r.ok ? r.json() as Promise<T> : null)).catch(() => null);
  const [file, assets] = await Promise.all([
    get<Parameters<typeof normalizeLootTables>[0]>(`/tft-loot-tables-${CURRENT_SET}.json`),
    get<TftAssetsBundle>('/tft-assets.json'),
  ]);
  if (!file) return companionJson({ v: COMPANION_API_VERSION, error: 'tables_unavailable' }, { status: 503, ...FAIL });
  let loot;
  try {
    loot = normalizeLootTables(file);
  } catch {
    return companionJson({ v: COMPANION_API_VERSION, error: 'tables_unavailable' }, { status: 503, ...FAIL });
  }
  // Ohne Bundle bleiben die englischen Namen der Datei stehen; nicht zwischenspeichern.
  const out = companionTables(loot, lootTableNames(loot, assets), lang);
  return companionJson(out, assets
    ? { cdn: 'public, s-maxage=21600, stale-while-revalidate=86400', browser: 'public, max-age=3600' }
    : FAIL);
}

// Namen, Bilder, Item-Rezepte und Shop-Wahrscheinlichkeiten des laufenden Sets
// fuer die Overwolf-App. Aendert sich nur mit Set bzw. Patch.
// Ab App 0.10 (?v=2&lang=): dazu Schloss, Item-Art, Text des Item-Fensters und
// Unlock-Bedingungen in der Sprache, Reiter-Schalter (toCompanionLookupsV2).
import { NextRequest } from 'next/server';
import type { TftAssetsBundle } from '../../../../lib/tft-cdragon';
import { trustedSelfOrigin } from '../../../../lib/self-origin';
import {
  COMPANION_API_VERSION, companionJson, companionPreflight, toCompanionLookups, toCompanionLookupsV2,
} from '../../../../lib/companion-api';
import type { CompanionFeatures } from '../../../../lib/companion-types';
import type { ItemTexts } from '../../../../lib/tft-item-texts';
import { isLang, type Lang } from '../../../../lib/lang-path';
import { TFT_WHAT_TO_BUILD_ENABLED } from '../../../../lib/feature-flags';

/** Reiter, die der Server gerade bedient (Abschalter der Huellen); ab App 0.11 auch die Werbung. */
function companionFeatures(): CompanionFeatures {
  const stats = process.env.COMPANION_STATS_V2 !== '0';
  return {
    units: stats,
    items: stats,
    unlocks: stats,
    tables: process.env.COMPANION_TABLES !== '0',
    build: TFT_WHAT_TO_BUILD_ENABLED && process.env.COMPANION_BUILD !== '0',
    unitBuilds: process.env.COMPANION_UNIT_BUILDS !== '0',
    // Notschalter der Werbung im Hauptfenster; wirkt nach Redeploy und bis zu
    // 6 h Zwischenspeicher (s-maxage unten, LOOKUPS_TTL der App).
    ads: process.env.COMPANION_ADS !== '0',
  };
}

export function OPTIONS() {
  return companionPreflight();
}

export async function GET(request: NextRequest) {
  const origin = trustedSelfOrigin(request.nextUrl);
  const assets = await fetch(`${origin}/tft-assets.json`)
    .then(r => (r.ok ? r.json() as Promise<TftAssetsBundle> : null))
    .catch(() => null);
  if (!assets) {
    return companionJson(
      { v: COMPANION_API_VERSION, error: 'assets_unavailable' },
      { status: 503, cdn: 'no-store', browser: 'no-store' },
    );
  }
  // ?plants=1 ab App 0.8.4 (eigener Cache-Eintrag; aeltere Apps bekommen die
  // Antwort unveraendert).
  const sp = request.nextUrl.searchParams;
  const plants = sp.get('plants') === '1';
  if (sp.get('v') === '2') {
    const raw = sp.get('lang');
    const lang: Lang = raw && isLang(raw) ? raw : 'en';
    const texts = await fetch(`${origin}/tft-item-texts-${assets.set}.json`)
      .then(r => (r.ok ? r.json() as Promise<ItemTexts> : null))
      .catch(() => null);
    // Ohne Item-Texte nur kurz zwischenspeichern: die Beschreibung aus dem Bundle
    // ist der Rueckfall der Seite, die Werte-Zeile fehlte sonst 6 h.
    return companionJson(toCompanionLookupsV2(assets, { plants, lang, texts, features: companionFeatures() }), texts
      ? { cdn: 'public, s-maxage=21600, stale-while-revalidate=86400', browser: 'public, max-age=3600' }
      : { cdn: 'public, s-maxage=60, stale-while-revalidate=300', browser: 'no-store' });
  }
  return companionJson(toCompanionLookups(assets, { plants }), {
    cdn: 'public, s-maxage=21600, stale-while-revalidate=86400',
    browser: 'public, max-age=3600',
  });
}

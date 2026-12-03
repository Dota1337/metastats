import { compOgData, compNameFromSlug } from '../../../lib/og/data';
import { compImage } from '../../../lib/og/cards';
import { decodeSlug } from '../../../lib/og/slugs';
import { compCanonicalKey, compRouteKey } from '../../../lib/tft-comp-path';
import { compLinkForDefaultView } from '../../../lib/tft-comp-catalog-resolver';
import { CURRENT_SET } from '../../../lib/current-set';

// Node statt Edge: das Asset-Bundle wird von der Platte gelesen, und der
// Zwischenspeicher-Lookup teilt sich den Manifest-Cache mit den API-Routen.
export const runtime = 'nodejs';
export const alt = 'metastats.gg — TFT Comp';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  // Laeuft an der Middleware vorbei (Matcher): lesbare und Kennungs-Adressen loesen hier selbst auf.
  const slug = compRouteKey(decodeSlug((await params).slug));
  // Bild der canonical-Kennung (label der Comp, Plan 03.12.2026 Punkt 2): eine
  // alte Adresse wie pentakill-locke zeigt Name und Carry wie die neue.
  const link = await compLinkForDefaultView(slug, CURRENT_SET).catch(() => undefined);
  const shown = compCanonicalKey(slug, link);
  const data = await compOgData(shown).catch(() => null);
  return compImage(data, compNameFromSlug(shown) || 'TFT Comp');
}

import type { ReactNode } from 'react';
import { pageMetadata } from '../../lib/seo/metadata';

// Titel, Beschreibung und canonical: app/lib/seo/copy.ts. Ohne Unlock-Units im
// laufenden Set antwortet die Adresse 404 (middleware.ts, app/lib/tft-unlocks.ts).
export function generateMetadata() {
  return pageMetadata('tft.unlocks', '/tft/unlocks');
}

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}

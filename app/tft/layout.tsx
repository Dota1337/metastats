import type { Metadata } from 'next';
import { Suspense } from 'react';
import { getServerLang } from '../lib/server-lang';
import { ogCardPath } from '../lib/og/card-copy';
import RiotStatusBanner from '../components/tft/RiotStatusBanner';
import TftTipHost from '../components/tft/tip/TftTipHost';

// Ohne diesen Block erbt der komplette /tft-Baum den Titel des Wurzel-Layouts
// — und der spricht von League of Legends. Gemessen am 2026-09-01:
// `curl -s https://www.metastats.gg/tft/comps | grep -o '<title>[^<]*'`
// lieferte 'metastats.gg — League of Legends Statistiken & Marktwerte'.
//
// Text einsprachig wie die beiden bereits bestehenden TFT-Metadaten
// (app/tft/onetricks/layout.tsx:3, app/tft/patch/winners/layout.tsx:3); Seiten mit
// pageMetadata() ersetzen ihn durch ihren Text in der Besuchersprache. Das Bild
// folgt der Sprache, seit es die Datei app/tft/opengraph-image nicht mehr gibt.
//
// Unterordner mit eigener `metadata` (onetricks, patch/winners) ueberschreiben
// das hier weiterhin; Next nimmt die naechstliegende Angabe.
export async function generateMetadata(): Promise<Metadata> {
  const lang = await getServerLang();
  return {
    title: 'TFT Meta — Comps, Units, Items & Traits · metastats.gg',
    description: 'Teamfight Tactics meta stats from ranked games: comps, units, items, traits and augments with average placement, top-4 share and pick rate by patch, rank and region.',
    openGraph: {
      title: 'TFT Meta — Comps, Units, Items & Traits',
      description: 'Teamfight Tactics meta stats from ranked games: comps, units, items and traits by patch, rank and region.',
      siteName: 'metastats.gg',
      type: 'website',
      images: [{ url: ogCardPath(lang, 'tft'), width: 1200, height: 630, alt: 'metastats.gg' }],
    },
  };
}

// Anker für den Game-Accent (Design-Update Welle 1).
//
// CSS-Custom-Properties vererben nur abwärts. Der frühere Override auf
// `nav[data-game="tft"]` erreichte deshalb nur den Nav-Subtree: <Nav> wird
// zwar innerhalb von <main> gerendert, aber seine Geschwister dort erben
// nichts von ihm. Dieser Wrapper umschließt den kompletten /tft-Baum und ist
// damit der gemeinsame Vorfahre, den [data-game="tft"] in globals.css braucht.
//
// `display: contents` (Tailwind `contents`) hält die Änderung layout-neutral:
// das Element bleibt für die Vererbung im Baum, erzeugt aber keine Box und
// wird damit kein Flex-Item von <body className="min-h-full flex flex-col">.
//
// Server-Component ohne State — kein Client-JS, kein Flash beim First Paint.
// Bewusst NICHT über den metastats-game-Cookie: das Styling-Game ist eine
// reine Funktion des Pfads (siehe Kommentar in globals.css).
export default function TftLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div data-game="tft" className="contents">
      {/* Stoerungs-Banner. Rendert nichts, solange Riot fuer die angesehene
          Region nichts Ernstes meldet — deshalb steht hier auch kein
          Platzhalter. Suspense, weil die Komponente die Adresszeile liest
          (useSearchParams) und Next sonst den ganzen /tft-Baum dynamisch
          machen wuerde. Breite wie die Seiten darunter (max-w-[1400px]). */}
      <Suspense fallback={null}>
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pt-2 empty:hidden">
          <RiotStatusBanner />
        </div>
      </Suspense>
      {children}
      {/* Infokarte beim Drueberfahren (Unit/Item/Synergie/Augment), eine fuer
          alle TFT-Seiten; Kacheln tragen nur data-tft-tip (app/lib/tft-tip.ts). */}
      <TftTipHost />
    </div>
  );
}

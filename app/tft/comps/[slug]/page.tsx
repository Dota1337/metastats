import { cache } from 'react';
import { compDetailStart } from '../../../lib/seo/comp-detail-data';
import { toSearchParams } from '../../../lib/seo/initial-data';
import { pageMetadata } from '../../../lib/seo/metadata';
import { tftKnownInBundle } from '../../../lib/seo/names';
import { decodeSlug } from '../../../lib/og/slugs';
import { compNameFromSlug, tftAssets } from '../../../lib/og/data';
import { compCanonicalKey, compPath, compRouteKey } from '../../../lib/tft-comp-path';
import { compLinkForDefaultView } from '../../../lib/tft-comp-catalog-resolver';
import { getServerLang } from '../../../lib/server-lang';
import { compCarryLabel, compHeading, compHeadingText, type HeadingComp } from '../../../lib/tft-comp-heading';
import { CURRENT_SET } from '../../../lib/current-set';
import type { Lang } from '../../../lib/lang-path';
import CompDetailClient from './CompDetailClient';

// Server-Huelle der Comp-Detailseite (SEO-Plan Schritt 5b): Name, Zahlen und
// Links kommen mit dem ersten HTML, die Seite selbst bleibt die
// Client-Komponente von vorher. Ohne vorgerechneten Stand (oder nach 1,5 s)
// laedt sie wie bisher im Browser.
//
// Der Pfadteil ist ein lesbarer Name (/tft/comps/lunar-aphelios → Familien-
// Kennung, tft-comp-path.ts) oder eine Kennung; die Seite bekommt die interne
// Kennung als Prop. key={routeKey}: ein Wechsel auf eine andere Comp (Gegner)
// baut die Seite mit deren Startdaten neu auf, statt die alte stehen zu lassen.

// Startdaten je Anfrage nur einmal lesen: Titel (Standardansicht) und Seite
// ohne Filter in der Adresse fragen dasselbe ab. cache() vergleicht die
// Argumente nach Identitaet — deshalb die Abfrage als Text, nie URLSearchParams.
const startFor = cache((routeKey: string, query: string) => compDetailStart(routeKey, new URLSearchParams(query)));
// Adress-Kennung der Comp (label, sonst Name; null = ohne Comp) — Titel,
// canonical und h1-Ersatz fragen sie je Anfrage nur einmal ab.
const linkFor = cache((routeKey: string) => compLinkForDefaultView(routeKey, CURRENT_SET));

function headingComp(value: unknown): HeadingComp | null {
  const c = value as Partial<HeadingComp> | null | undefined;
  return c && typeof c.clusterKey === 'string' && typeof c.games === 'number' ? (c as HeadingComp) : null;
}

// Titel + canonical (bis 09.11.2026 in layout.tsx). canonical und noindex aus
// der Katalog-Zuordnung (hoechstens 400 ms), nie aus den Startdaten — die
// fehlen bei Zeitlimit, grossem Stand oder ?variant=exact. canonical = die
// Adress-Kennung der Comp (ihr label seit 0131, Plan 03.12.2026 Punkt 2): alte
// Adressen wie pentakill-locke liefern weiter 200 und nennen die neue. Der
// NAME kommt aus den Startdaten der Standardansicht mit derselben Regel wie die
// Ueberschrift (compHeadingText), sonst Trait + Carry der canonical-Kennung. Fuer
// Googlebot wartet der Kopf darauf (htmlLimitedBots, next.config.ts), Besucher
// bekommen ihn nachgestreamt.
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const key = compRouteKey(decodeSlug((await params).slug));
  const [link, start] = await Promise.all([linkFor(key), startFor(key, '')]);
  const shown = compCanonicalKey(key, link);
  const heading = headingComp(start?.detail.comp);
  const bundle = tftAssets();
  // Namens-Zusatz wie in der Liste (User 06.12.2026): zwei Comps hiessen sonst
  // gleich, auch fuer Google. Neutral in Klammern; nicht, wenn der Carry schon
  // im Namen steht.
  const suffix = start?.nameSuffix && !(heading && compHeading(heading, bundle).named.includes(start.nameSuffix))
    ? start.nameSuffix : null;
  const name = (lang: Lang) => {
    const base = (heading ? compHeadingText(heading, bundle, lang) : null) || compNameFromSlug(shown, lang) || shown;
    return suffix ? `${base} (${compCarryLabel(bundle, suffix, lang)})` : base;
  };
  return pageMetadata('tft.comp', compPath(shown), name, {
    noindex: tftKnownInBundle('comp', key) === false || link === null,
  });
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const routeKey = compRouteKey(decodeSlug((await params).slug));
  const initial = await startFor(routeKey, toSearchParams(await searchParams).toString());
  // Ohne Startdaten fehlt die Kopfzone mit dem h1 im ersten HTML: Name wie im
  // Titel ohne Startdaten (Trait + Carry der canonical-Kennung), unsichtbar.
  let fallbackTitle: string | null = null;
  if (!initial) {
    const [link, lang] = await Promise.all([linkFor(routeKey), getServerLang()]);
    fallbackTitle = compNameFromSlug(compCanonicalKey(routeKey, link), lang);
  }
  return <CompDetailClient key={routeKey} routeKey={routeKey} initial={initial} fallbackTitle={fallbackTitle} />;
}

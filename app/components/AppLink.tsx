'use client';

// Interner Link ohne Neuladen der ganzen Seite (Plan 10.12.2026, User: „Erst
// Links, dann eine Sprache"). Vorher war fast jeder Link ein normales <a>, und
// jeder Klick lud HTML, Programmcode und Woerterbuch komplett neu.
//
// - Die Sprache baut der Aufrufer weiter selbst ein (href={withLang(…)}), damit
//   die ESLint-Regel gegen feste interne Adressen (eslint.config.mjs) greift.
// - prefetch ist standardmaessig AUS: alle Seiten sind dynamisch (das Wurzel-
//   Layout liest die Sprache), Vorab-Laden haette je sichtbarem Link eine
//   Server-Funktion gestartet — auf Spieler-Seiten mit Datenbank-Abfrage.
// - Notschalter NEXT_PUBLIC_CLIENT_NAV=0 (wirkt nach Redeploy): wieder normale
//   <a>-Links mit vollem Neuladen.
// - Bewusst <a> geblieben (Waechter app/lib/app-link.test.mjs): Fehlerseite,
//   Schublade, GameStrip, /auth-Ziele, target=_blank.
import Link from 'next/link';
import type { ComponentProps } from 'react';

const CLIENT_NAV = process.env.NEXT_PUBLIC_CLIENT_NAV !== '0';

// href darf fehlen: withLang(undefined) liefert undefined, und einige Zeilen
// (Pros ohne Profil, Rising ohne Namen) waren schon vorher <a> ohne Ziel.
type Props = Omit<ComponentProps<typeof Link>, 'href'> & { href?: string };

export default function AppLink({ href, prefetch = false, ...rest }: Props) {
  if (!CLIENT_NAV || href === undefined) {
    // Nur-Link-Eigenschaften gehoeren nicht an ein <a>.
    const { replace: _r, scroll: _s, shallow: _sh, locale: _l, legacyBehavior: _lb, passHref: _p, onNavigate: _n, ...anchor } = rest;
    void _r; void _s; void _sh; void _l; void _lb; void _p; void _n;
    return <a href={href} {...anchor} />;
  }
  return <Link href={href} prefetch={prefetch} {...rest} />;
}

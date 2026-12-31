// Gemeinsame Sentry-Optionen — Source-of-Truth für beide Init-Punkte:
// sentry.server.config.ts (Node) und sentry.edge.config.ts (Edge).
//
// Warum zentral statt gespiegelt: driften die Optionen auseinander, ist der
// Edge-Stream anders gefiltert als der Node-Stream und beide nicht mehr
// vergleichbar. Das ist exakt das Mirror-Drift-Muster aus
// reference_dual_module_patterns.md — hier von vornherein vermieden.
//
// BEWUSST server-only: eine instrumentation-client.ts kostet gemessen ~223 kB
// roh / ~70 kB gzip im First Load JEDER Seite, weil das Tree-Shaking-Flag
// __SENTRY_TRACING__ von @sentry/nextjs nur im Webpack-Pfad gesetzt wird
// (build/cjs/config/webpack.js) und dieses Projekt mit Turbopack baut. Browser-
// Fehler bleiben damit unerfasst — bewusste Entscheidung, nachruestbar.
//
// Diese Datei importiert aus @sentry/* nur Typen (`import type` faellt beim
// Bauen weg), damit sie in beiden Bundles ohne Laufzeit-Kosten liegt.
import type { ExhaustiveDataCollection, NodeOptions } from '@sentry/nextjs';

// Bewusst OHNE NEXT_PUBLIC_-Präfix. Gemessen am 2026-08-05: mit dem Präfix
// wird der Wert zur BUILD-Zeit einkompiliert — ein Server, der ohne die
// Variable startet, sendet dann trotzdem weiter (verifiziert gegen eine lokale
// Envelope-Senke). Ohne Präfix wird er zur Laufzeit gelesen und der Kill-Switch
// unten stimmt auch wirklich. Sentry läuft hier ausschliesslich server-seitig,
// der Client braucht den Wert also ohnehin nicht.
export const SENTRY_DSN = process.env.SENTRY_DSN;

// Kill-Switch. Rollback über `git revert` allein genügt nicht: bereits gebaute
// Vercel-Deployments sind immutable und würden mit eingebackenem DSN
// weitersenden. DSN aus den Env-Vars entfernen + Restart schaltet ab, ohne
// dass Code angefasst oder neu gebaut werden muss.
export const SENTRY_ENABLED =
  process.env.NODE_ENV === 'production' && !!SENTRY_DSN;

export const sentryBaseOptions = {
  dsn: SENTRY_DSN,
  enabled: SENTRY_ENABLED,
  environment:
    process.env.NEXT_PUBLIC_VERCEL_ENV || process.env.VERCEL_ENV || process.env.NODE_ENV,

  // Error-Only, kein Performance-Tracing. Web-Vitals und Page-Views deckt
  // @vercel/analytics ab (app/layout.tsx) — ein zweiter Sampler würde dieselbe
  // Metrik doppelt instrumentieren, ohne einen zweiten Erkenntnisgewinn.
  //
  // Aus-Schalter ist das WEGLASSEN von tracesSampleRate/tracesSampler, nicht 0:
  // Sentry prueft `tracesSampleRate != null` (@sentry/core hasSpansEnabled) —
  // mit 0 zeichnet es Spans auf und laedt rund 34 Tracing-Integrationen mehr
  // (Postgres, Redis, OpenAI …; bis 12.12.2026 so live). Nicht „zur Klarheit"
  // wieder 0 eintragen. Achtung: die Umgebungsvariable SENTRY_TRACES_SAMPLE_RATE
  // wuerde Tracing still wieder einschalten (Sentry liest sie, wenn die Option
  // fehlt) — in Vercel ist sie nicht gesetzt. Waechter: sentry-options.test.mjs.

  // Datenschutz (User 10.12.2026: „Auf 11, Datenschutz wie heute"). Sentry 11
  // kennt sendDefaultPii nicht mehr; ohne diese Angabe sammelt es Nutzer-
  // angaben samt IP, Cookies, Anfrage-Inhalte und Datenbank-Werte. Gemessen
  // gegen eine lokale Senke (10.12.2026): schon Sentry 10 schickte trotz
  // sendDefaultPii:false Cookies (auch das Anmelde-Cookie) und den Inhalt von
  // POST-Anfragen mit, nur keine IP. Hier ist beides aus — strenger als vorher,
  // so wie die Datenschutzseite es beschreibt (i18n-dict.ts, „keine IP-Adressen").
  // `satisfies ExhaustiveDataCollection`: bringt ein Sentry-Update einen neuen
  // Schluessel mit, bricht tsc/Build, statt dass er still mit Vorgabe „an" sammelt.
  // Waechter: sentry-options.test.mjs.
  dataCollection: {
    userInfo: false,
    cookies: false,
    // Nur technische Kopfzeilen ohne Personenbezug (Sentry 10 schickte dazu
    // cookie und x-forwarded-*; auf Vercel kaemen Standort-Kopfzeilen dazu).
    httpHeaders: {
      request: { allow: ['host', 'accept', 'user-agent', 'content-type', 'content-length'] },
      response: false,
    },
    httpBodies: [],
    // Filter der Seite (Region, Patch …) helfen beim Nachstellen; Anmelde- und
    // Signatur-Parameter bleiben draussen (Sentry filtert Schluessel ohnehin).
    urlQueryParams: { deny: ['code', 'state', 'token', 'access_token', 'refresh_token', 'secret', 'sig', 'signature', 'email', 'next'] },
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    // Servername des Rechners wie bisher mitschicken (Feld neu seit Sentry 11.30).
    hostName: true,
    // Quelltext-Zeilen um die Fehlerstelle (Server-Code, kein Personenbezug);
    // Sentry 10 schickte 7.
    frameContextLines: 7,
  } satisfies ExhaustiveDataCollection,

  // Wie Sentry 10: captureMessage ohne angehaengten Stack.
  attachStacktrace: false,
} satisfies NodeOptions;

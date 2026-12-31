// Haelt den Datenschutz von Sentry fest (User 10.12.2026: „Auf 11, Datenschutz
// wie heute"). Gelesen wird, was Sentry selbst als wirksame Einstellung
// ausrechnet (client.getDataCollectionOptions), nicht nur unser Objekt: bringt
// ein Update einen neuen Schluessel mit Vorgabe „an", taucht er hier auf und
// der Vergleich unten schlaegt an. Der Typ-Riegel in sentry-options.ts
// (`satisfies ExhaustiveDataCollection`) faengt dasselbe schon beim Bauen.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Sentry from '@sentry/nextjs';
import { sentryBaseOptions } from './sentry-options.ts';

// Eigener Client je Aufruf statt Sentry.init: init laesst sich in einem Prozess
// nur einmal wirksam aufrufen. Ohne DSN und mit enabled:false sendet er nichts.
function effective(options) {
  const client = new Sentry.NodeClient({
    ...options,
    dsn: undefined,
    enabled: false,
    integrations: [],
    stackParser: Sentry.defaultStackParser,
    transport: () => ({ send: async () => ({}), flush: async () => true }),
  });
  return client.getDataCollectionOptions();
}

test('Gegenprobe: ohne eigene Einstellung sammelt Sentry 11 Nutzerangaben und Cookies', () => {
  const dc = effective({});
  assert.equal(dc.userInfo, true);
  assert.equal(dc.cookies, true);
  assert.ok(dc.httpBodies.length > 0);
});

test('wirksame Datenschutz-Einstellung ist genau die beschlossene', () => {
  assert.deepEqual(effective(sentryBaseOptions), {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: { allow: ['host', 'accept', 'user-agent', 'content-type', 'content-length'] },
      response: false,
    },
    httpBodies: [],
    urlQueryParams: { deny: ['code', 'state', 'token', 'access_token', 'refresh_token', 'secret', 'sig', 'signature', 'email', 'next'] },
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    hostName: true,
    frameContextLines: 7,
  });
});

test('keine Kopfzeile mit Personen- oder Standortbezug erlaubt', () => {
  const allow = sentryBaseOptions.dataCollection.httpHeaders.request.allow;
  for (const h of allow) {
    assert.doesNotMatch(h, /cookie|forwarded|real-ip|x-vercel|authorization|^via$|-ip|-user/i, h);
  }
});

test('alte Schalter und Grundeinstellungen', () => {
  assert.equal('sendDefaultPii' in sentryBaseOptions, false, 'sendDefaultPii gibt es in Sentry 11 nicht mehr');
  assert.equal(sentryBaseOptions.attachStacktrace, false);
});

// Tracing aus = Option WEGLASSEN (12.12.2026). Sentry prueft `!= null`: mit 0
// zeichnete es Spans auf und lud 62 statt 28 Integrationen (gemessen 12.12.).
// Gefragt wird Sentry selbst, nicht unser Objekt allein.
test('Tracing aus: keine Sampler-Option, Integrationen wie ohne Einstellung', () => {
  assert.equal('tracesSampleRate' in sentryBaseOptions, false, '0 schaltet Tracing EIN — weglassen');
  assert.equal('tracesSampler' in sentryBaseOptions, false);
  const names = (o) => Sentry.getDefaultIntegrations(o).map((i) => i.name).sort();
  assert.deepEqual(names(sentryBaseOptions), names({}));
  // Gegenprobe: mit 0 kommen die Tracing-Integrationen dazu (z. B. Postgres).
  const mitNull = names({ ...sentryBaseOptions, tracesSampleRate: 0 });
  assert.ok(mitNull.length > names({}).length, `mit 0: ${mitNull.length}`);
  assert.ok(mitNull.includes('Postgres'));
  assert.equal(names(sentryBaseOptions).includes('Postgres'), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ADFREE_PACKAGES, AD_CONTAINER_ID, COMPANION_APP_ID, TEBEX_STORE_TOKEN,
} from '../../../../app/lib/companion-monetization.ts';
import {
  ADFREE_GRACE_MS, CHECKOUT_LOCK_MS, CHECKOUT_RECHECK_MS, SUBS_DEFAULT, appIdFrom, checkoutLocked, checkoutUrl, formatPrice, isAdFree,
  normalizeSubs, parseDeeplink, parsePrices, parseSubsResponse, pricesUrl, statusUrl, subsFailed, type SubsState,
} from './subs.ts';

const T = 1_796_000_000_000;
const U = 'uuid-a';
const confirmed = (p: Partial<SubsState> = {}): SubsState => ({ ...SUBS_DEFAULT, currentUuid: U, adFreeUuid: U, adFreeConfirmedAt: T, lastCheckedAt: T, ...p });

test('Werbefrei: bestaetigt gilt 3 Tage, danach Werbung', () => {
  assert.equal(isAdFree(confirmed(), T), true);
  assert.equal(isAdFree(confirmed(), T + ADFREE_GRACE_MS - 1), true);
  assert.equal(isAdFree(confirmed(), T + ADFREE_GRACE_MS), false);
});

test('Werbefrei: negatives Alter (Uhr zurueck, Zeitstempel aus der Zukunft) = abgelaufen', () => {
  assert.equal(isAdFree(confirmed(), T - 1), false);
});

test('Werbefrei: anderes Konto angemeldet zaehlt nicht', () => {
  assert.equal(isAdFree(confirmed({ currentUuid: 'uuid-b' }), T), false);
});

test('Werbefrei: leere Kennung = abgemeldet = Werbung, auch mit gespeicherter Bestaetigung', () => {
  assert.equal(isAdFree(confirmed({ currentUuid: '' }), T), false);
  assert.equal(isAdFree(confirmed({ currentUuid: '', adFreeUuid: '' }), T), false);
  assert.equal(isAdFree(SUBS_DEFAULT, T), false);
});

test('Antwort als Liste: nur eigene Pakete zaehlen, fremdes Paket nicht', () => {
  assert.deepEqual(parseSubsResponse([{ packageId: 123, state: 'ACTIVE' }]), { adFree: false, unknown: [] });
  assert.deepEqual(parseSubsResponse([{ packageId: ADFREE_PACKAGES.month, state: 'ACTIVE' }]), { adFree: true, unknown: [] });
  // Paket-Kennung als Text.
  assert.equal(parseSubsResponse([{ packageId: String(ADFREE_PACKAGES.year), state: 'active' }])?.adFree, true);
  assert.deepEqual(parseSubsResponse([]), { adFree: false, unknown: [] });
});

test('Antwort als Objekt { subscriptions } oder { data }', () => {
  assert.equal(parseSubsResponse({ subscriptions: [{ packageId: ADFREE_PACKAGES.year, state: 'PENDING_CANCELLATION' }] })?.adFree, true);
  assert.equal(parseSubsResponse({ data: [{ package_id: ADFREE_PACKAGES.month, status: 'active' }] })?.adFree, true);
  assert.equal(parseSubsResponse({ data: [{ package: { id: ADFREE_PACKAGES.month }, status: 'expired' }] })?.adFree, false);
  // Unbekanntes Format: Fehler, nicht „nicht werbefrei".
  assert.equal(parseSubsResponse({ foo: 1 }), null);
  assert.equal(parseSubsResponse(null), null);
  assert.equal(parseSubsResponse('nope'), null);
});

test('Zustand ohne Gross/Klein, Leer- oder Bindestrich; beendete Abos zaehlen nicht', () => {
  for (const state of ['active', 'Active', 'pending_cancellation', 'Pending Cancellation', 'pending-cancellation', 'PENDING CANCELLATION']) {
    assert.equal(parseSubsResponse([{ packageId: ADFREE_PACKAGES.month, state }])?.adFree, true, state);
  }
  for (const state of ['EXPIRED', 'cancelled', 'Canceled']) {
    assert.deepEqual(parseSubsResponse([{ packageId: ADFREE_PACKAGES.month, state }]), { adFree: false, unknown: [] }, state);
  }
});

test('Unbekannter Zustand: nicht werbefrei, wird gemeldet; ohne Zustandsfeld aktiv wie die Beispiel-App', () => {
  assert.deepEqual(parseSubsResponse([{ packageId: ADFREE_PACKAGES.month, state: 'ON_HOLD' }]), { adFree: false, unknown: ['ON_HOLD'] });
  assert.equal(parseSubsResponse([{ userId: 'x', recurringPaymentId: 'r', packageId: ADFREE_PACKAGES.month }])?.adFree, true);
  // Ein aktives und ein unbekanntes Abo: werbefrei, Unbekanntes trotzdem gemeldet.
  assert.deepEqual(parseSubsResponse([{ packageId: ADFREE_PACKAGES.month, state: 'weird' }, { packageId: ADFREE_PACKAGES.year, state: 'ACTIVE' }]),
    { adFree: true, unknown: ['weird'] });
});

test('Deeplink: dekodiert oder roh, sonst null', () => {
  assert.equal(parseDeeplink(undefined), null);
  assert.equal(parseDeeplink(''), null);
  assert.equal(parseDeeplink('%'), null);                                        // kaputte Kodierung: Rohtext, kein Treffer
  assert.equal(parseDeeplink('metastats-companion://result=success'), 'success');
  assert.equal(parseDeeplink('?result=cancel'), 'cancel');
  assert.equal(parseDeeplink('metastats-companion%3A%2F%2F%3Fresult%3Dsuccess'), 'success');
  assert.equal(parseDeeplink('metastats-companion://?foo=1&result=CANCEL'), 'cancel');
  assert.equal(parseDeeplink('metastats-companion://?result=successful'), null);   // nur ganze Werte
  assert.equal(parseDeeplink('metastats-companion://?myresult=success'), null);
  assert.equal(parseDeeplink('%E0%A4%A&result=success'), 'success');              // kaputt kodiert, Rohtext traegt das Ergebnis
});

test('Adressen fuer Status, Kauf und Preise', () => {
  const app = COMPANION_APP_ID;
  assert.equal(checkoutUrl(TEBEX_STORE_TOKEN, 'month', app, 'u 1'),
    `https://subscriptions-api.overwolf.com/checkout/${TEBEX_STORE_TOKEN}/${ADFREE_PACKAGES.month}?extensionId=${app}&userId=u%201`);
  assert.equal(checkoutUrl(TEBEX_STORE_TOKEN, 'year', app, U).split('?')[0].endsWith(`/${ADFREE_PACKAGES.year}`), true);
  assert.equal(statusUrl(TEBEX_STORE_TOKEN, app), `https://subscriptions-api.overwolf.com/subscriptions/${TEBEX_STORE_TOKEN}?extensionId=${app}`);
  assert.equal(pricesUrl(TEBEX_STORE_TOKEN), `https://headless.tebex.io/api/accounts/${TEBEX_STORE_TOKEN}/categories?includePackages=1`);
});

test('Preise aus Tebex Headless (Antwort wie gemessen 06.12.)', () => {
  const body = { data: [
    { id: 1, packages: [] },
    { id: 2, packages: [{ id: ADFREE_PACKAGES.month, base_price: 3.49, sales_tax: 0, total_price: 3.49, currency: 'EUR' }] },
    { id: 3, packages: [{ id: ADFREE_PACKAGES.year, total_price: '29.99', currency: 'eur' }, { id: 999, total_price: 1, currency: 'EUR' }] },
  ] };
  assert.deepEqual(parsePrices(body), { month: { amount: 3.49, currency: 'EUR' }, year: { amount: 29.99, currency: 'EUR' } });
  assert.equal(parsePrices({ data: [{ packages: [{ id: 999, total_price: 1, currency: 'EUR' }] }] }), null);
  assert.equal(parsePrices({ data: [{ packages: [{ id: ADFREE_PACKAGES.month, total_price: 'x', currency: 'EUR' }] }] }), null);
  assert.equal(parsePrices(null), null);
});

test('Preisformat je Sprache', () => {
  const nb = (s: string) => s.replace(/ | /g, ' ');
  assert.equal(nb(formatPrice({ amount: 3.49, currency: 'USD' }, 'de')), '3,49 $');
  assert.equal(formatPrice({ amount: 3.49, currency: 'USD' }, 'en'), '$3.49');
  assert.equal(nb(formatPrice({ amount: 29.99, currency: 'EUR' }, 'de')), '29,99 €');
  assert.equal(formatPrice({ amount: 29.99, currency: 'EUR' }, 'en'), '€29.99');
  assert.equal(nb(formatPrice({ amount: 3.49, currency: 'EUR' }, 'fr')), '3,49 €');
});

test('Kauf-Sperre 5 Minuten, Nachpruefen bis 5 Minuten', () => {
  assert.equal(CHECKOUT_LOCK_MS, 5 * 60_000);
  assert.equal(checkoutLocked({ ...SUBS_DEFAULT, checkoutAt: T }, T + CHECKOUT_LOCK_MS - 1), true);
  assert.equal(checkoutLocked({ ...SUBS_DEFAULT, checkoutAt: T }, T + CHECKOUT_LOCK_MS), false);
  assert.equal(checkoutLocked({ ...SUBS_DEFAULT, checkoutAt: T }, T - 1), false);
  assert.equal(checkoutLocked(SUBS_DEFAULT, T), false);
  assert.deepEqual(CHECKOUT_RECHECK_MS.slice(0, 4), [0, 15_000, 45_000, 120_000]);
  assert.equal(CHECKOUT_RECHECK_MS.at(-1), CHECKOUT_LOCK_MS);
});

test('Fehlerzustand nur, solange keine spaetere gelungene Pruefung', () => {
  assert.equal(subsFailed({ ...SUBS_DEFAULT, failedAt: T, lastCheckedAt: T - 1 }), true);
  assert.equal(subsFailed({ ...SUBS_DEFAULT, failedAt: T - 1, lastCheckedAt: T }), false);
  assert.equal(subsFailed(SUBS_DEFAULT), false);
});

test('Gespeicherter Stand: kaputte Felder auf den Ausgangswert', () => {
  assert.deepEqual(normalizeSubs(null), SUBS_DEFAULT);
  assert.deepEqual(normalizeSubs({ currentUuid: 5, prices: { month: { amount: 'x', currency: 'EUR' }, year: { amount: 1, currency: 'EURO' } } }), SUBS_DEFAULT);
  const ok = confirmed({ prices: { month: { amount: 3.49, currency: 'EUR' }, year: null, fetchedAt: T } });
  assert.deepEqual(normalizeSubs(JSON.parse(JSON.stringify(ok))), ok);
});

test('App-Kennung: aus der Adresse, sonst fest; fest = install-shortcuts.ps1', () => {
  assert.equal(appIdFrom('abcdefghijklmnopabcdefghijklmnopabcdefgh'), 'abcdefghijklmnopabcdefghijklmnopabcdefgh');
  assert.equal(appIdFrom('localhost'), COMPANION_APP_ID);
  assert.equal(appIdFrom(''), COMPANION_APP_ID);
  const ps = readFileSync(new URL('../../tools/install-shortcuts.ps1', import.meta.url), 'utf8');
  assert.equal(/^\$Uid = '([a-z]+)'/m.exec(ps)?.[1], COMPANION_APP_ID);
});

test('Werbe-Kennung hoechstens 20 Zeichen (Overwolf Ads SDK)', () => {
  assert.ok(AD_CONTAINER_ID.length > 0 && AD_CONTAINER_ID.length <= 20);
});

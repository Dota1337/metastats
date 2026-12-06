// Abo „Werbefrei" (ab 0.11): reine Logik ohne Overwolf und DOM (subs.test.ts).
// Das Hintergrundfenster fragt den Status bei Overwolf ab und schreibt ms.subs;
// Hauptfenster und Werbekasten lesen nur.
//
// Gnadenfrist: ein zuletzt bestaetigtes „werbefrei" gilt 3 Tage weiter, auch
// wenn die Abfrage scheitert (Overwolf haengt, offline). Gebunden an die
// Overwolf-Kennung: meldet sich ein anderes Konto an, zaehlt es nicht.
import {
  ADFREE_PACKAGES, COMPANION_APP_ID, SUBS_API, TEBEX_HEADLESS, type AdFreePlan,
} from '../../../../app/lib/companion-monetization.ts';

export const ADFREE_GRACE_MS = 3 * 24 * 60 * 60_000;
// Nach dem Klick auf einen Kaufknopf (User 06.12.: 5 statt 15 min): solange
// keine Kaufknoepfe, statt ihrer „Status pruefen" — kein Doppel-Abo.
export const CHECKOUT_LOCK_MS = 5 * 60_000;
// Nachpruefen nach Kauf-Klick bzw. Rueckkehr aus dem Browser: Tebex meldet das
// Abo erst nach der Zahlung, Overwolf etwas spaeter.
export const CHECKOUT_RECHECK_MS = [0, 15_000, 45_000, 120_000, 180_000, 240_000, 300_000];
export const PRICES_TTL_MS = 24 * 60 * 60_000;

export interface Price { amount: number; currency: string }
export interface SubsPrices { month: Price | null; year: Price | null; fetchedAt: number }

// ms.subs. Zeitstempel 0 = nie. Kein Token, kein „pruefe gerade"-Merker: beides
// waere nach einem Absturz der App falsch.
export interface SubsState {
  currentUuid: string;        // angemeldetes Overwolf-Konto ('' = abgemeldet oder unbekannt)
  adFreeUuid: string;         // Konto, fuer das „werbefrei" zuletzt bestaetigt wurde
  adFreeConfirmedAt: number;
  failedAt: number;           // letzte gescheiterte Abfrage
  lastCheckedAt: number;      // letzte gelungene Abfrage (auch „abgemeldet")
  checkoutAt: number;         // letzter Klick auf einen Kaufknopf
  prices: SubsPrices;
}

export const SUBS_DEFAULT: SubsState = {
  currentUuid: '', adFreeUuid: '', adFreeConfirmedAt: 0, failedAt: 0, lastCheckedAt: 0, checkoutAt: 0,
  prices: { month: null, year: null, fetchedAt: 0 },
};

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const str = (x: unknown) => (typeof x === 'string' ? x : '');

function price(x: unknown): Price | null {
  const p = x as { amount?: unknown; currency?: unknown } | null;
  if (!p || typeof p !== 'object') return null;
  const amount = Number(p.amount);
  const currency = String(p.currency ?? '').toUpperCase();
  return Number.isFinite(amount) && amount >= 0 && /^[A-Z]{3}$/.test(currency) ? { amount, currency } : null;
}

/** Gespeicherten Stand lesen: fehlende oder kaputte Felder auf den Ausgangswert. */
export function normalizeSubs(raw: unknown): SubsState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const p = (r.prices && typeof r.prices === 'object' ? r.prices : {}) as Record<string, unknown>;
  return {
    currentUuid: str(r.currentUuid), adFreeUuid: str(r.adFreeUuid), adFreeConfirmedAt: num(r.adFreeConfirmedAt),
    failedAt: num(r.failedAt), lastCheckedAt: num(r.lastCheckedAt), checkoutAt: num(r.checkoutAt),
    prices: { month: price(p.month), year: price(p.year), fetchedAt: num(p.fetchedAt) },
  };
}

/** Werbefrei: angemeldet, fuer genau dieses Konto bestaetigt, juenger als die Frist (negatives Alter = abgelaufen). */
export function isAdFree(s: SubsState, now: number): boolean {
  if (!s.currentUuid || s.adFreeUuid !== s.currentUuid) return false;
  const age = now - s.adFreeConfirmedAt;
  return s.adFreeConfirmedAt > 0 && age >= 0 && age < ADFREE_GRACE_MS;
}

/** Letzte Abfrage gescheitert (spaeter als die letzte gelungene). */
export function subsFailed(s: SubsState): boolean {
  return s.failedAt > 0 && s.failedAt > s.lastCheckedAt;
}

/** Kaufknoepfe gesperrt: Klick vor weniger als 5 min (Uhr zurueckgestellt = nicht gesperrt). */
export function checkoutLocked(s: SubsState, now: number): boolean {
  const age = now - s.checkoutAt;
  return s.checkoutAt > 0 && age >= 0 && age < CHECKOUT_LOCK_MS;
}

export interface SubsVerdict { adFree: boolean; unknown: string[] }

// Zustaende aus Overwolf/Tebex, ohne Gross/Klein, Leer- und Bindestriche.
const ACTIVE = new Set(['active', 'pending_cancellation']);
const INACTIVE = new Set(['expired', 'cancelled', 'canceled', 'ended', 'inactive']);

/**
 * Antwort von subscriptions-api …/subscriptions/<store> auswerten. Das Format
 * ist ungeprueft (Overwolfs Beispiel-App kennt nur userId, recurringPaymentId,
 * packageId): Liste oder { subscriptions | data: [...] }. Ein Eintrag ohne
 * Zustandsfeld gilt als aktiv wie in der Beispiel-App, die jeden gelieferten
 * Eintrag als laufendes Abo zeigt. null = Format unbekannt (zaehlt als Fehler,
 * nicht als „nicht werbefrei").
 */
export function parseSubsResponse(body: unknown, packages: number[] = Object.values(ADFREE_PACKAGES)): SubsVerdict | null {
  const b = body as { subscriptions?: unknown; data?: unknown } | null;
  const list = Array.isArray(body) ? body
    : b && typeof b === 'object' && Array.isArray(b.subscriptions) ? b.subscriptions
      : b && typeof b === 'object' && Array.isArray(b.data) ? b.data : null;
  if (!list) return null;
  const own = new Set(packages.map(Number));
  const unknown: string[] = [];
  let adFree = false;
  for (const e of list as Array<Record<string, unknown>>) {
    if (!e || typeof e !== 'object') continue;
    const pkg = e.packageId ?? e.package_id ?? (e.package as { id?: unknown } | undefined)?.id;
    if (!own.has(Number(pkg))) continue;
    const raw = e.state ?? e.status;
    if (raw == null || raw === '') { adFree = true; continue; }
    const state = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (ACTIVE.has(state)) adFree = true;
    else if (!INACTIVE.has(state)) unknown.push(String(raw));
  }
  return { adFree, unknown };
}

/**
 * Ergebnis der Rueckkehr aus dem Browser (onAppLaunchTriggered.parameter oder
 * Startadresse). Erst dekodieren, sonst Rohtext; null = nichts erkannt.
 */
export function parseDeeplink(param: unknown): 'success' | 'cancel' | null {
  if (typeof param !== 'string' || !param) return null;
  let txt = param;
  try { txt = decodeURIComponent(param); } catch { /* kaputte Kodierung: Rohtext */ }
  const m = /(?:^|[?&/])result=(success|cancel)\b/i.exec(txt);
  return m ? (m[1].toLowerCase() as 'success' | 'cancel') : null;
}

/** App-Kennung aus overwolf-extension://<id>/, sonst die feste (Browser-Test, localhost). */
export function appIdFrom(hostname: string | null | undefined): string {
  const h = String(hostname ?? '').toLowerCase();
  return /^[a-z]{32,64}$/.test(h) ? h : COMPANION_APP_ID;
}

const enc = encodeURIComponent;

export function statusUrl(store: string, appId: string): string {
  return `${SUBS_API}/subscriptions/${enc(store)}?extensionId=${enc(appId)}`;
}

export function checkoutUrl(store: string, plan: AdFreePlan, appId: string, uuid: string): string {
  return `${SUBS_API}/checkout/${enc(store)}/${ADFREE_PACKAGES[plan]}?extensionId=${enc(appId)}&userId=${enc(uuid)}`;
}

export function pricesUrl(store: string): string {
  return `${TEBEX_HEADLESS}/api/accounts/${enc(store)}/categories?includePackages=1`;
}

/**
 * Preise aus Tebex Headless (…/categories?includePackages=1): data[].packages[]
 * mit id, total_price (inkl. Steuer), currency. null = keines der eigenen
 * Pakete gefunden (alte Preise bleiben).
 */
export function parsePrices(body: unknown): { month: Price | null; year: Price | null } | null {
  const cats = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(cats)) return null;
  const byId = new Map<number, Price>();
  for (const c of cats as Array<{ packages?: unknown }>) {
    for (const p of (Array.isArray(c?.packages) ? c.packages : []) as Array<Record<string, unknown>>) {
      const pr = price({ amount: p?.total_price, currency: p?.currency });
      if (pr && p?.id != null) byId.set(Number(p.id), pr);
    }
  }
  const month = byId.get(ADFREE_PACKAGES.month) ?? null;
  const year = byId.get(ADFREE_PACKAGES.year) ?? null;
  return month || year ? { month, year } : null;
}

const LOCALES: Record<string, string> = { de: 'de-DE', en: 'en-US', ko: 'ko-KR', zh: 'zh-CN', es: 'es-ES', fr: 'fr-FR' };

/** Preis in der App-Sprache, Waehrung wie von Tebex geliefert. */
export function formatPrice(p: Price, lang: string): string {
  try {
    return new Intl.NumberFormat(LOCALES[lang] ?? 'en-US', { style: 'currency', currency: p.currency }).format(p.amount);
  } catch {
    return `${p.amount.toFixed(2)} ${p.currency}`;
  }
}

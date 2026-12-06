// Werbung und Abo „Werbefrei" der Overwolf-App (ab 0.11). Feste Werte an einer
// Stelle; die App bundelt diese Datei direkt (ohne process.env und React,
// Waechter companion-app-imports.test.mjs).
//
// Der Store-Token ist oeffentlich: Tebex nennt ihn „public token", er steht in
// jeder Checkout-Adresse und in Overwolfs eigener Beispiel-App im Klartext.
// .gitleaks.toml nimmt ihn deshalb nur in dieser Datei aus.

export const TEBEX_STORE_TOKEN = '15hbl-9779a9418ba9431473acbba4f3ae84de637915d3';

// Pakete des Abos (je eigene Kategorie bei Tebex). Monat und Jahr laufen
// getrennt; gezaehlt werden nur diese zwei.
export const ADFREE_PACKAGES = { month: 7859296, year: 7859391 } as const;
export type AdFreePlan = keyof typeof ADFREE_PACKAGES;

// Rueckkehr aus dem Browser nach dem Kauf (manifest url_protocol). Derselbe
// Name muss bei Overwolf als deeplink_scheme des Stores hinterlegt sein.
export const DEEPLINK_SCHEME = 'metastats-companion';

// Kennung der App, Rueckfall fuer location.hostname. Overwolf bildet sie aus
// meta.name und meta.author; derselbe Wert steht in
// apps/overwolf-app/tools/install-shortcuts.ps1 (Test haelt beide gleich).
export const COMPANION_APP_ID = 'oicogphdbdfklkcmhipflepkdackclicbnjacmek';

// Werbekasten im Hauptfenster: 300x250 (Spalte 312 px statt 400x300 mit 412 px).
// containerId hoechstens 20 Zeichen (Overwolf Ads SDK).
export const AD_SIZE = { width: 300, height: 250 } as const;
export const AD_CONTAINER_ID = 'metastats_300x250_dt';

export const OWADS_SCRIPT = 'https://content.overwolf.com/libs/ads/latest/owads.min.js';
export const SUBS_API = 'https://subscriptions-api.overwolf.com';
// Preise mit Landeswaehrung inkl. Steuer nach Kunden-IP; sendet CORS * (gemessen 06.12.).
export const TEBEX_HEADLESS = 'https://headless.tebex.io';
export const TEBEX_PAYMENT_HISTORY = 'https://checkout.tebex.io/payment-history';

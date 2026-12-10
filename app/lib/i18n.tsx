'use client';
import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { DEFAULT_LANG, LANG_COOKIE, isLang, pathLangOf, switchLangPath, withLangPrefix, type Lang } from './lang-path';
// Nur Typen: das Woerterbuch kommt als Prop (eine Sprache, layout.tsx dictFor).
// Ein Wert-Import zoege alle sechs Sprachen in jede Seite (Waechter i18n-dict.test.mjs).
import type { Dict, TranslationKey } from './i18n-dict';

// Sprachcodes stehen in lang-path.ts (Blatt-Modul, auch fuer die Middleware).
export type { Lang };
export { LANG_COOKIE };
// Woerterbuch: i18n-dict.ts (neue Texte dort eintragen).
export type { TranslationKey };

export const LANGUAGES: { code: Lang; label: string; flag: string; flagUrl: string; country: string }[] = [
  { code: 'de', label: 'Deutsch', flag: '\uD83C\uDDE9\uD83C\uDDEA', flagUrl: 'https://flagcdn.com/w40/de.png', country: 'Deutschland' },
  { code: 'en', label: 'English', flag: '\uD83C\uDDEC\uD83C\uDDE7', flagUrl: 'https://flagcdn.com/w40/gb.png', country: 'United Kingdom' },
  { code: 'ko', label: '\uD55C\uAD6D\uC5B4', flag: '\uD83C\uDDF0\uD83C\uDDF7', flagUrl: 'https://flagcdn.com/w40/kr.png', country: '\uD55C\uAD6D' },
  { code: 'zh', label: '\u4E2D\u6587', flag: '\uD83C\uDDE8\uD83C\uDDF3', flagUrl: 'https://flagcdn.com/w40/cn.png', country: '\u4E2D\u56FD' },
  { code: 'es', label: 'Espa\u00F1ol', flag: '\uD83C\uDDEA\uD83C\uDDF8', flagUrl: 'https://flagcdn.com/w40/es.png', country: 'Espa\u00F1a' },
  { code: 'fr', label: 'Fran\u00E7ais', flag: '\uD83C\uDDEB\uD83C\uDDF7', flagUrl: 'https://flagcdn.com/w40/fr.png', country: 'France' },
];

export const LOCALE_MAP: Record<Lang, string> = {
  de: 'de-DE', en: 'en-US', ko: 'ko-KR', zh: 'zh-CN', es: 'es-ES', fr: 'fr-FR',
};

interface I18nContextType {
  lang: Lang;
  /** Sprache waehlen. true = die Seite laedt unter der Adresse der Zielsprache
   *  neu (Sprach-Adresse `/en/…`); der Aufrufer darf dann nichts mehr tun. */
  setLang: (lang: Lang) => boolean;
  t: (key: TranslationKey) => string;
  /** Sprache der Adresse: Vorsatz-Sprache, ohne Vorsatz 'de'. */
  pathLang: Lang;
  /** Internen Link in der Sprache der Adresse (`/tft/comps` → `/en/tft/comps`). */
  withLang: WithLang;
}

type WithLang = {
  (href: string): string;
  (href: string | undefined): string | undefined;
};

const I18nContext = createContext<I18nContextType>({
  lang: 'de',
  setLang: () => false,
  t: (key) => key,
  pathLang: 'de',
  withLang: ((href: string | undefined) => href) as WithLang,
});

export function I18nProvider({ children, initialLang = 'de', dict, addressFollowsLang = false }: {
  children: ReactNode;
  initialLang?: Lang;
  /** Woerterbuch von initialLang (layout.tsx, dictFor) — die einzige Sprache im Browser. */
  dict: Dict;
  /** langRedirectEnabled() vom Server: der Schalter ist im Browser nicht lesbar. */
  addressFollowsLang?: boolean;
}) {
  // Sprach-Adressen (lang-path.ts): unter `/en/…` gilt die Adresse, nicht
  // Cookie oder Speicher. Aus usePathname und nicht als Prop vom Layout, weil
  // das Layout beim Navigieren nicht neu rendert.
  const pathLang = pathLangOf(usePathname());
  const prefixed = pathLang !== DEFAULT_LANG;
  const [chosen, setChosen] = useState<Lang>(initialLang);
  const lang = prefixed ? pathLang : chosen;

  // Texte der gezeigten Sprache. Weicht sie vom Server-Woerterbuch ab (Wechsel
  // ohne Neuladen: Seiten ohne Sprach-Adresse, LANG_REDIRECT=0, Abgleich mit
  // dem Speicher), laedt der Browser das volle Woerterbuch einmal nach; bis
  // dahin bleiben die bisherigen Texte stehen, nie rohe Schluessel.
  const [shown, setShown] = useState<{ lang: Lang; dict: Dict }>({ lang: initialLang, dict });
  useEffect(() => {
    if (shown.lang === lang) return;
    let live = true;
    import('./i18n-dict')
      .then(m => { if (live) setShown({ lang, dict: m.dictFor(lang) }); })
      .catch(() => { /* Netzfehler: alte Texte bleiben, naechster Wechsel versucht es neu */ });
    return () => { live = false; };
  }, [lang, shown.lang]);

  useEffect(() => {
    // Keep <html lang="..."> in sync with current language (SEO + screen readers)
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
    }
  }, [lang]);

  useEffect(() => {
    // On first mount, reconcile with localStorage in case cookie was missing/stale.
    // Nicht unter einer Sprach-Adresse: dort entscheidet die Adresse.
    if (prefixed) return;
    try {
      const saved = localStorage.getItem(LANG_COOKIE);
      if (isLang(saved) && saved !== chosen) {
        // Ist das Cookie da, hat der Server schon danach entschieden.
        if (document.cookie.split('; ').some(c => c.startsWith(`${LANG_COOKIE}=`))) return;
        document.cookie = `${LANG_COOKIE}=${saved}; path=/; max-age=31536000; samesite=lax`;
        const here = window.location.pathname + window.location.search + window.location.hash;
        const target = switchLangPath(saved, here);
        if (addressFollowsLang && target !== here) {
          window.location.replace(target);
          return;
        }
        // eslint-disable-next-line react-hooks/set-state-in-effect -- Absicht: localStorage gibt es erst im Browser
        setChosen(saved);
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLang = (l: Lang): boolean => {
    try { localStorage.setItem(LANG_COOKIE, l); } catch {}
    // Persist as cookie so SSR can read it on next request
    if (typeof document !== 'undefined') {
      document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    }
    // Die Wahl fuehrt zur Adresse der Zielsprache (Deutsch = ohne Vorsatz), damit
    // ein kopierter Link dieselbe Sprache zeigt. Volle Ladung: Titel, <html lang>
    // und alle Server-Teile kommen so in der neuen Sprache. replace statt assign:
    // der Zurueck-Knopf liefe sonst auf die alte Adresse, und das Cookie schickte
    // ihn sofort wieder hierher. Seiten ohne Sprach-Adresse (/auth, /internal …)
    // bleiben, wo sie sind.
    if ((prefixed || addressFollowsLang) && typeof window !== 'undefined') {
      const here = window.location;
      const current = here.pathname + here.search + here.hash;
      const target = switchLangPath(l, current);
      if (target !== current) {
        window.location.replace(target);
        return true;
      }
      if (prefixed) return false;
    }
    setChosen(l);
    return false;
  };

  const t = (key: TranslationKey): string => shown.dict[key] ?? key;

  const withLang = ((href: string | undefined) =>
    href === undefined ? href : withLangPrefix(pathLang, href)) as WithLang;

  return (
    <I18nContext.Provider value={{ lang, setLang, t, pathLang, withLang }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}

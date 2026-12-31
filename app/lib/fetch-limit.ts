// Zeitlimits fuer Aufrufe an Supabase (22.12.2026). Ohne Limit haengt eine
// Funktion bis zu ihrer maxDuration, wenn die Datenbank nicht antwortet.
//
// Bewusst AbortController statt AbortSignal.timeout(): postgrest-js wiederholt
// GETs bei jedem Fehler ausser `AbortError` bis zu dreimal, ein `TimeoutError`
// wuerde das Limit also vervierfachen. Ohne Node-Teile, laeuft auch in der
// Middleware.

/** Groesste gemessene Dauer der Lesewege 4,4 s, der Schreibwege 5,9 s (pg_stat_statements 22.12.2026). */
export const SUPABASE_REST_LIMIT_MS = 10_000;
export const AUTH_FETCH_LIMIT_MS = 10_000;
/** Sitzung auffrischen in der Middleware: danach geht die Seite ohne weiter. */
export const MIDDLEWARE_AUTH_LIMIT_MS = 4_000;

/** fetch mit Zeitlimit; gilt auch fuer das Lesen des Rumpfs, ein eigenes Signal bleibt wirksam. */
export function limitedFetch(ms: number): typeof fetch {
  return (input, init) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms) as unknown as { unref?: () => void };
    timer.unref?.();
    const signal = init?.signal ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal;
    return fetch(input, { ...init, signal });
  };
}

/** Direkte Aufrufe von /rest/v1. */
export const supaFetch: typeof fetch = limitedFetch(SUPABASE_REST_LIMIT_MS);

const urlOf = (input: Parameters<typeof fetch>[0]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

/** Fuer createClient: nur Datenbank-Aufrufe begrenzen, Verwaltung der Konten nicht. */
export const supabaseClientFetch: typeof fetch = (input, init) =>
  (urlOf(input).includes('/rest/v1/') ? supaFetch(input, init) : fetch(input, init));

/**
 * Fuer Sitzungs-Clients. auth-js loescht die Sitzung, wenn das Auffrischen mit
 * einem Fehler endet, den es nicht als Netzfehler kennt (540, 544 …; 500 bis auth-js 2.106) — der
 * Besucher waere nach einem Ausfall ausgeloggt. Als geworfener Fehler zaehlt die
 * Antwort als Netzfehler, die Sitzung bleibt.
 */
export function authFetch(ms: number = AUTH_FETCH_LIMIT_MS): typeof fetch {
  const limited = limitedFetch(ms);
  return async (input, init) => {
    const res = await limited(input, init);
    if (res.status >= 500 && urlOf(input).includes('grant_type=refresh_token')) {
      throw new Error(`Anmeldedienst antwortet mit ${res.status}`);
    }
    return res;
  };
}

/** Wartet hoechstens `ms`; Fehler und Ablauf enden beide mit undefined. */
export async function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    p.then(() => undefined, () => undefined),
    new Promise<void>(resolve => { timer = setTimeout(resolve, ms); }),
  ]);
  clearTimeout(timer);
}

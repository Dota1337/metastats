// Zentraler Riot-Fetch. Einziger Zweck: der API-Key geht als Header raus,
// nicht als `?api_key=` im Query-String.
//
// Warum das ein Sicherheitsthema ist, nicht nur Stil: ein Key im Query-String
// landet in Proxy-Logs, in Referrer-Headern, in Vercel-/Riot-Zugriffslogs und
// in jeder Fehlermeldung, die die aufgerufene URL mitzitiert. Riot selbst
// dokumentiert `X-Riot-Token` als den vorgesehenen Weg; `?api_key=` ist nur
// fuer den Browser-Explorer gedacht.
//
// Regel: jeder Call gegen api.riotgames.com laeuft hierueber. Ein
// `api_key=`-Vorkommen im Repo ist ab jetzt ein Fund, kein Feature.

// 429 wird begrenzt nachgeholt. Riot schickt bei Ueberlast `Retry-After` in
// Sekunden; ohne Beachtung liefert eine Ladder-Seite mit 50 parallelen
// Namens-Calls im Zweifel halb leere Zeilen statt Namen. Zwei Versuche und
// hoechstens 5s Wartezeit, damit eine Anfrage nicht in der Funktion haengt.
const RETRY_ATTEMPTS = 2;
const RETRY_MAX_MS = 5000;

// Nennt Riot eine laengere Wartezeit, als alle Wiederholungen zusammen abwarten
// (RETRY_ATTEMPTS × RETRY_MAX_MS), sind sie zwecklos: das Fenster ist danach noch
// voll. `giveUpAboveRetryAfter` bricht dann sofort ab (Spielerseite im Strom-Modus,
// app/api/summoner). Die Auffuell-Zone des Box-Sammlers (Retry-After ≤ 8 s) bleibt
// darunter, siehe riot-limits-lol.test.mjs.
export const RETRY_GIVE_UP_AFTER_MS = 10000;

// retries: 0, wenn der Aufrufer einen gespeicherten Stand als Rueckfall hat —
// dann ist Warten teurer als der Rueckfall und belastet den Schluessel weiter.
export async function riotFetch(
  url: string,
  apiKey: string,
  init: RequestInit = {},
  retries: number = RETRY_ATTEMPTS,
  opts: { giveUpAboveRetryAfter?: boolean } = {},
): Promise<Response> {
  let res = await fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), 'X-Riot-Token': apiKey },
  });
  for (let attempt = 0; attempt < retries && res.status === 429; attempt++) {
    const header = parseFloat(res.headers.get('retry-after') || '');
    if (opts.giveUpAboveRetryAfter && Number.isFinite(header) && header * 1000 > RETRY_GIVE_UP_AFTER_MS) break;
    const waitMs = Math.min(Number.isFinite(header) && header > 0 ? header * 1000 : 1000, RETRY_MAX_MS);
    await new Promise(r => setTimeout(r, waitMs));
    res = await fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), 'X-Riot-Token': apiKey },
    });
  }
  return res;
}

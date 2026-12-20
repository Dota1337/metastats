/**
 * Single Source of Truth für Riot-Rate-Limits und ihre Aufteilung auf unsere
 * Prozesse. Vorher standen die Zahlen als nackte Literale in sechs Scripts —
 * eines davon (prewarm) driftete unbemerkt ein halbes Jahr auf einem Wert, der
 * an anderer Stelle längst gesenkt worden war.
 *
 * WICHTIG — zwei Dinge, die man hier leicht falsch macht:
 *
 * 1. **Limits gelten PRO REGIONAL-ROUTE, nicht global.** Gemessen 2026-08-04
 *    per Header-Probe auf allen vier Routes mit demselben Key: asia stand bei
 *    3096/600s, americas gleichzeitig bei 1/600s. Wer gegen ein globales Budget
 *    rechnet, verschenkt drei Viertel davon.
 *
 * 2. **Rechne Anzahl gegen Anzahl, nie in req/s.** Der Limiter feuert greedy:
 *    alle N Requests eines Fensters können innerhalb einer Sekunde landen. Eine
 *    Umrechnung von "N pro 10,5 s" in einen Mittelwert mittelt genau die Spitze
 *    weg, gegen die Riots 10-s-Fenster prüft.
 *
 * Bindend ist nicht das App-Limit (500:10, 30000:600), sondern das Method-Limit
 * von `/tft/match/v1/matches/{id}` — der Endpoint, den jeder Batch-Prozess in
 * der Schleife aufruft.
 */

// Method-Limit für /tft/match/v1/matches/{id}, je Regional-Route (gemessen).
export const MATCH_DETAIL_LIMIT = { asia: 250, sea: 250, europe: 200, americas: 200 };
const FALLBACK_ROUTE_LIMIT = 200;   // unbekannte Route → vorsichtigster Wert

// Unser Fenster ist bewusst 500 ms breiter als Riots 10 s: die Fenster laufen
// nicht synchron, an der Kante zählen wir sonst gegen ein volleres Fenster als
// wir glauben.
export const SHORT_WINDOW_MS = 10_500;
export const LONG_WINDOW = { requests: 28_000, ms: 605_000 };  // 93 % von 30000/600s, ebenfalls pro Route

// Feste Reservierungen für Prozesse, die NICHT über systemd `Conflicts=`
// ausgeschlossen sind und daher jederzeit dazwischenfunken können.
export const RESERVED = {
  // Läuft permanent, bedient interaktive Requests. Muss immer Luft haben.
  'refresh-api': 60,
  // Timer alle 10 min. Bis 2026-08-04 komplett ungedrosselt.
  'companion-backfill': 25,
  // GH-Action 06:00 UTC, also OFF-BOX und von keinem `Conflicts=` erfasst.
  // Gemessen am Lauf 2026-08-04 (kr, 11.200 Spieler + 45.654 Matches in
  // 14.243 s): ~42 Requests pro 10,5 s. Die 60 sind knapp das Anderthalbfache
  // davon — genug Luft für den Normalfall, aber eine echte Decke für den
  // Cold-Fill, der vorher mit 180 losrennen durfte und am 2026-07-29 einen
  // Sturm von 789 abgefangenen 429ern verursacht hat.
  prewarm: 60,
  // Aufsteiger-Sammler (collect-tft-ladder.mjs), taeglich. Holt Partien nur
  // fuer die rund 20 Spitzenkandidaten je Region und laeuft bewusst OHNE
  // `Conflicts=` neben dem Marktwert-Snapshot her — deshalb eine kleine feste
  // Decke statt des Batch-Budgets. Wie prewarm nicht im Batch abgezogen.
  ladder: 15,
  // 3-Stunden-Stuecke des TFT-Tagessammlers (collect-tft-slice.mjs, Teil 3,
  // 01.12.2026). Laufen tagsueber neben dem Marktwert-Lauf, ohne Conflicts=,
  // je Weltregion hoechstens ein Kind gleichzeitig. Wie ladder nicht im
  // Batch-Budget abgezogen. Anheben ueber TFT_SLICE_RIOT_CAP in der Box-Env.
  slice: 20,
};

const SAFETY = 0.9;

/**
 * Budget für die Batch-Prozesse auf der Box (Marktwert-Snapshot, All-Ranks-
 * Crawl, Cold-Sweep). Die schließen sich per `Conflicts=` gegenseitig aus, es
 * ist also immer höchstens einer davon aktiv.
 *
 * BEWUSSTE ENTSCHEIDUNG: `prewarm` ist hier NICHT abgezogen, obwohl es
 * überlappen kann. Zöge man es ab, bliebe auf asia statt 148 nur noch 94 —
 * mehr als ein Drittel weniger, um einen Verbraucher abzusichern, der real 42
 * braucht und dessen Decke jetzt bei 60 liegt. Die Summe der DECKEN liegt
 * damit über dem Method-Limit, die Summe der gemessenen VERBRÄUCHE deutlich
 * darunter. Absicherung ist der 429-Backoff in riot-client.mjs, der seit
 * 2026-08-04 alle Worker gemeinsam anhält statt nur den betroffenen.
 */
// LoL-Dev-Key (RIOT_API_KEY), NICHT die TFT-Routen oben: 20 Anfragen pro 1 s und
// 100 pro 120 s fuer ALLES, was den Key nutzt — auch die Live-Seite
// (/api/summoner, /api/matches auf Vercel). Bis 2026-10-01 liefen die Box-Skripte
// mit dem Client-Standard 95/18, und die Live-Seite bekam stundenlang 429. Eine
// ungecachte Spielerseite braucht bis zu 63 Abrufe (app/api/summoner/route.ts),
// ihre Match-Details gehen in 10er-Paketen raus. 35 + 8 lassen ihr 65 pro 2 min
// und 12 pro Sekunde. Gilt fuer jeden Box-Prozess mit dem LoL-Key.
export const LOL_DEV_KEY_BATCH = { shortWindowRequests: 8, longWindowRequests: 35 };

// Freies Kontingent auffuellen (riot-client.mjs `fill`, nur collect-lol-matches.mjs,
// User-Freigabe 08.11.2026): je Riot-Fenster 35 wie oben, in den letzten 8 s bis
// `maxRequests`, solange niemand sonst den Key nutzt. Gesteuert ueber
// LOL_RIOT_FILL_MAX in /etc/metastats-crawler/env — leer = 85, 35 oder weniger = aus.
// Der Sammler liest den Wert vor jedem Rang-Zyklus neu: senken ohne Neustart.
//   - 85 laesst immer 15 frei: die ersten Abrufe der Spielerseite (Konto, Liste,
//     Summoner, ohne Wiederholung) finden stets Platz.
//   - 8 s Zone: die Spielerseite wiederholt Details 2× nach Retry-After (je ≤5 s),
//     „mehr laden" 1× — in den ersten 3 s der Zone schafft der Sammler hoechstens
//     8/1,1 s × 3 = 24 Abrufe, es bleiben ≥ 41 frei (Test riot-limits-lol.test.mjs).
export const LOL_FILL_HARD_MAX = 85;

/** Optionen fuer createRiotClient({ fill }) aus dem Env-Wert, null = aus. */
export function lolFillOptions(raw) {
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  const v = text === '' ? LOL_FILL_HARD_MAX : Number(text);
  if (!Number.isInteger(v) || v <= LOL_DEV_KEY_BATCH.longWindowRequests) return null;
  return {
    maxRequests: Math.min(v, LOL_FILL_HARD_MAX),
    baseRequests: LOL_DEV_KEY_BATCH.longWindowRequests,
    endZoneMs: 8_000,
    windowMs: 120_000,
    foreignMax: 3,
    quietMs: 240_000,
  };
}

// Woechentlicher EUW-Champion-Sammler (collect-highelo.mjs, GitHub-Job mit
// 360-min-Grenze). ~6085 Abrufe: mit 35 waeren es ~354 min, zu knapp. 50 sind
// ~247 min (gemessen vorher 138 min mit 95) und lassen der Live-Seite 50 pro
// 2 min. Das Sammel-Tor wartet deshalb hoechstens 90 min (weekly-crawl.yml).
// collect-kr-cn.mjs bleibt beim Standard: es nutzt nur die asia-Route, und das
// Limit gilt je Route.
export const LOL_DEV_KEY_CRAWL = { shortWindowRequests: 10, longWindowRequests: 50 };

export function batchBudget(cluster) {
  const limit = MATCH_DETAIL_LIMIT[cluster] ?? FALLBACK_ROUTE_LIMIT;
  const reserved = RESERVED['refresh-api'] + RESERVED['companion-backfill'];
  return Math.floor((limit - reserved) * SAFETY);
}

/**
 * Fertiges Options-Objekt für `createRiotClient`.
 *
 * @param {'batch'|'refresh-api'|'companion-backfill'|'prewarm'|'ladder'|'slice'} consumer
 * @param {string} [cluster] Regional-Route — nur für 'batch' relevant.
 */
export function riotWindowFor(consumer, cluster) {
  const shortWindowRequests = consumer === 'batch'
    ? batchBudget(cluster)
    : RESERVED[consumer];
  if (!shortWindowRequests) {
    throw new Error(`riotWindowFor: unbekannter Consumer "${consumer}"`);
  }
  return {
    shortWindowRequests,
    shortWindowMs: SHORT_WINDOW_MS,
    longWindowRequests: LONG_WINDOW.requests,
    longWindowMs: LONG_WINDOW.ms,
  };
}

// Liga-Listen (/tft/league/v1/*) laufen ueber die Plattform-Hosts (euw1, kr,
// …), nicht ueber die Regional-Routen — eigene Zaehler, unabhaengig von
// MATCH_DETAIL_LIMIT. Gemessen 20.12.2026 (Antwort-Header, euw1 und vn2):
// Divisionsseiten (entries/{tier}/{div}) 250 je 10 s, die drei Spitzenlisten
// 30 je 10 s und 500 je 600 s. 20 je 10,5 s pro Plattform ist bewusst
// vorsichtig, mehrere Laeufe holen dieselben Listen parallel. Ein 429 haelt
// den Client ohnehin an.
export const LEAGUE_PER_PLATFORM = 20;
// Taegliche Zaehlung Platin–Eisen (collect-tft-low.mjs --count): nur
// Divisionsseiten, vn2 allein 5.222 (20.12.2026). Mit 20 waeren das 46 min.
export const LEAGUE_COUNT_PER_PLATFORM = 40;

export function leagueWindow(perPlatform = LEAGUE_PER_PLATFORM) {
  return {
    shortWindowRequests: perPlatform,
    shortWindowMs: SHORT_WINDOW_MS,
    longWindowRequests: LONG_WINDOW.requests,
    longWindowMs: LONG_WINDOW.ms,
  };
}

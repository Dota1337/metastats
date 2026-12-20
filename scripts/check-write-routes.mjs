#!/usr/bin/env node
// Waechter ueber Routen, die mit dem Allmachts-Schluessel in die Datenbank
// schreiben.
//
// Warum: app/lib/supabase.ts gibt einen Client heraus, der an jeder
// Zeilen-Schutzregel vorbeigeht (SUPABASE_SERVICE_ROLE_KEY). Wer ihn hat, darf
// alles. Lesen damit ist Absicht — der halbe oeffentliche Teil der Seite haengt
// daran. Schreiben ist die gefaehrliche Haelfte: eine neue oeffentliche Route,
// die schreibt und niemanden fragt, ist ein offenes Scheunentor, und heute
// faellt das niemandem auf.
//
// Die Pruefung ist bewusst grob und rein textlich: sie sucht Schreib-Aufrufe
// (.insert/.upsert/.update/.delete) in app/api/**/route.ts und verlangt fuer
// jeden Fund EINEN von drei Nachweisen:
//   1. die Route liegt unter app/api/internal/ (durch die Sitzung geschuetzt)
//   2. sie ruft eine der unten gelisteten Zugangspruefungen auf
//   3. sie steht mit schriftlicher Begruendung in AUSNAHMEN
// Alles andere ist rot.
//
// Grob heisst: sie kann eine Route melden, die in Wahrheit sicher ist. Das ist
// die gewollte Richtung — ein Eintrag mit Begruendung kostet zwei Minuten, eine
// uebersehene offene Schreibroute kostet die Datenbank. Die Liste steht hier
// im Code und schreibt sich nie selbst fort: sie erlaubt etwas. Anders die
// Zaehl-Deckel (scripts/lib/cap-ratchet.mjs), die sich nur nach unten bewegen.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep, basename } from 'node:path';

const WURZEL = join('app', 'api');
const BIBLIOTHEKEN = join('app', 'lib');

// Schreib-Aufrufe auf dem Supabase-Client. Datenbank-Funktionen (.rpc / callRpc)
// prueft schreibRpc() unten nach Namen.
//
// .delete zaehlt nur ohne Argument oder mit Options-Objekt — so ruft Supabase
// es auf (`.delete()` / `.delete({ count })`). Ein Map-/Set-Zwischenspeicher
// loescht mit Schluessel (`memo.delete(key)`) und ist kein DB-Schreiben; das
// hat am 03.10.2026 die Comp-Route faelschlich rot gemacht.
const SCHREIBT = /\.(insert|upsert|update)\s*\(|\.delete\s*\(\s*(\)|\{)/;

// Schreibende Bibliotheken (seit 24.10.2026): vorher meldete der Waechter
// player-stats als nicht-schreibend, obwohl die Route ueber
// tft-player-cache.ts und tft-rank-history.ts in vier Tabellen schreibt. Eine
// Route, die eine solche Bibliothek aus app/lib einbindet, zaehlt jetzt als
// schreibend. .update( steht auch in createHmac(...).update(...) — Client-
// Schreiben zaehlt deshalb nur, wenn die Datei den Supabase-Client benutzt.
// Rohes Schreiben: POST/PATCH/DELETE hoechstens 8 Zeilen nach einer Adresse
// /rest/v1/<Tabelle>; /rest/v1/rpc/ ist ein Funktionsaufruf und zaehlt nicht.
const NUTZT_CLIENT = /supabaseAdmin|from\s+['"]\.\/supabase['"]/;
const ROHE_METHODE = /method:\s*['"](POST|PATCH|DELETE|PUT)['"]/;
const REST_TABELLE = /\/rest\/v1\/(?!rpc\/)[a-z_]/;

// Box-Endpunkte, die schreiben (scripts/refresh-api-server.mjs: /refresh-player
// legt Match-Cache, Saison- und Marktwert-Zeilen an). Eine Route, die sie
// aufruft, schreibt mittelbar.
const BOX_SCHREIBT = /\/refresh-player\b/;

// Datenbank-Funktionen: lesend sind nur get_* und search_*, jeder andere Name
// zaehlt als Schreiben (seit 09.11.2026). Umgekehrt geprueft, damit eine neue
// Funktion wie bump_… oder refresh_… nicht durchrutscht. Vorher zaehlte .rpc()
// gar nicht — so blieb unbemerkt, dass /api/summoner ins LoL-Namensverzeichnis
// schreibt (upsert_lol_player_names / delete_lol_player_name, damals die
// einzigen Schreib-RPCs in app/; callRpc in tft-supabase-reader.ts ruft nur get_*).
const RPC_NAME = /(?:\.rpc|\bcallRpc(?:<[^>]*>)?)\(\s*['"`]([A-Za-z0-9_]+)/g;
function schreibRpc(src) {
  return [...src.matchAll(RPC_NAME)].some((m) => !/^(get|search)_/.test(m[1]));
}

function bibliothekSchreibt(src) {
  if (schreibRpc(src)) return true;
  if (NUTZT_CLIENT.test(src) && SCHREIBT.test(src)) return true;
  const zeilen = src.split('\n');
  return zeilen.some((z, i) => ROHE_METHODE.test(z)
    && zeilen.slice(Math.max(0, i - 8), i + 1).some((v) => REST_TABELLE.test(v)));
}

// Anerkannte Zugangspruefungen. Erweitern ist erlaubt — aber nur um etwas, das
// den Aufrufer wirklich prueft, nicht um ein selbst ausgestelltes Cookie.
const PRUEFUNGEN = [
  { muster: /cronAuthFailure\s*\(/, name: 'cronAuthFailure() — Vercel-Cron-Geheimnis' },
  // Bewusst die benannte Funktion und NICHT mehr das blosse Vorkommen von
  // `timingSafeEqual(`: am 19.09.2026 stand in der Companion-Route zwar ein
  // Signatur-Vergleich, die ganze Pruefung hing aber an `if (APP_SECRET)` und
  // entfiel ohne gesetztes Geheimnis vollstaendig. Der Waechter sah trotzdem
  // Gruen. Eine Funktion mit Namen kann man pruefen, ein Wortvorkommen nicht.
  { muster: /companionAuthFailure\s*\(/, name: 'companionAuthFailure() — HMAC-Signatur + Zeitfenster' },
];

const AUSNAHMEN = {
  'app/api/summoner/route.ts':
    'Legt beim Abruf die Daten des angefragten Spielers ab (Cache-Fuellung): ' +
    'players-Zeile und ranked_stats dieses Spielers (eine Zeile je Warteschlange, ' +
    'ersetzt; weggefallene Warteschlangen geloescht). Haengt die Besucher-UUID aus ' +
    'dem Cookie an searched_by — nur UUID-Format, hoechstens die juengsten 100. ' +
    'Traegt Name und Server ins LoL-Namensverzeichnis ein (lol_player_names, 0122), ' +
    'nur mit Riots Antwort; loescht dort bei „Konto nicht gefunden“ die Zeile mit ' +
    'genau dieser Riot-ID (veraltete Namenszeile, ggf. eines anderen Kontos) und ' +
    'beim Eintragen aeltere Zeilen anderer puuids mit derselben Riot-ID. Sonst keine ' +
    'Zeilen anderer Spieler. Bremse je IP (checkRateLimit). Abschalter LOL_NAMES_WRITE=0. ' +
    'Mit stream=1 (Spielerseite) laufen dieselben Schreibschritte nach dem Kopf per ' +
    'after() zu Ende, auch wenn der Browser den Strom abbricht (LOL_PLAYER_STREAM=0 aus). ' +
    'refresh=1 (Aktualisieren-Knopf) schreibt dasselbe, nur mit frischerem Rang; eigene ' +
    'Bremse 5 je Minute und IP, PROFILE_REFRESH=0 aus.',
  'app/api/leaderboard/route.ts':
    'Oeffentliche LoL-Rangliste. Traegt die Riot-IDs, die Riot in DIESER Anfrage ' +
    'per account-v1 zu puuids der gezeigten Seite aufgeloest hat (puuid, Name, Tag, ' +
    'Server), ins LoL-Namensverzeichnis ein (lol_player_names, 0122, ueber ' +
    'lol-player-names-write.ts) — damit die Spielerseiten der Rangliste nicht ' +
    'noindex bekommen. Namen kommen nur von Riot, nie aus der Adresse oder aus ' +
    'players; nichts wird ueber Anfragen hinweg gemerkt (sonst kaeme eine von ' +
    '/api/summoner geloeschte Zeile wieder). Hoechstens 40 Zeilen je Anfrage ' +
    '(NAME_RESOLVE_BATCH), nach der Antwort, 3 s Frist. Keine anderen Tabellen. ' +
    'Abschalter LOL_NAMES_WRITE=0 (gilt auch fuer /api/summoner).',
  'app/api/player-season-stats/route.ts':
    'Legt die berechnete Saison-Zeile des angefragten Spielers ab. Gleiches ' +
    'Muster wie /api/summoner: Ergebnis-Cache, keine Fremddaten.',
  'app/api/tft/comps/share/route.ts':
    'Oeffentliches Einreichen von Comps ist gewollt. Gedrosselt ueber 5 Eintraege ' +
    'je Kennung in 24 h (Zaehlung gegen die Datenbank) plus Bremse je IP. Die ' +
    'Kennung stellt der Server aus (community-author.ts: unterschriebenes Cookie, ' +
    'sonst aus der IP abgeleitet) — ausgedachte Cookies zaehlen nicht.',
  'app/api/tft/comps/community/[id]/upvote/route.ts':
    'Oeffentliches Hochstimmen ist gewollt. Ein Primaerschluessel auf ' +
    '(comp_id, author_token) laesst genau eine Stimme je Kennung zu; die Kennung ' +
    'stellt der Server aus (community-author.ts), plus Bremse je IP.',
  'app/api/tft/player-stats/route.ts':
    'Fuellt ueber tft-player-cache.ts und tft-rank-history.ts den Match- und ' +
    'Rang-Zwischenspeicher des angefragten Spielers (nur dessen Zeilen). ' +
    'Geschrieben wird nur, was Riot fuer diese Kennung liefert: Kennung im ' +
    'Riot-Format, Riot-Fehler schreiben keine Zustandszeile, Bremse je IP. fresh=1 ' +
    '(Aktualisieren-Knopf) holt neue Spiele schon nach 1 Minute, PROFILE_REFRESH=0 aus.',
  'app/api/tft/marktwert/refresh/route.ts':
    'Knopf „Marktwert aktualisieren" auf der Spielerseite, oeffentlich gewollt. ' +
    'Die Box schreibt nur Zeilen des Spielers, den Riot zur Kennung kennt ' +
    '(refreshOnePlayer prueft das Konto vor dem ersten Schreiben). Kennung im ' +
    'Riot-Format, Region aus der Positivliste, Bremse je IP, Box sperrt je Spieler 60 s.',
  'app/api/account/profile/route.ts':
    'Nicht oeffentlich: PUT verlangt gleiche Herkunft (sameOriginRequest, sonst 403) ' +
    'und eine gueltige Supabase-Sitzung (auth.getUser(), sonst 401), Bremse je IP. ' +
    'Geschrieben wird nur das Banner-Feld der eigenen Zeile in user_riot_links ' +
    '(Nutzer-ID aus der Sitzung) mit einer Kennung aus der festen Liste ' +
    '(parseBannerUpdate) oder null; nie eine neue Zeile.',
  'app/api/account/riot/route.ts':
    'Nicht oeffentlich: GET und DELETE verlangen eine gueltige Supabase-Sitzung ' +
    '(auth.getUser(), sonst 401), DELETE zusaetzlich gleiche Herkunft ' +
    '(sameOriginRequest, sonst 403). Geschrieben wird nur die eigene Zeile in ' +
    'user_riot_links (Nutzer-ID aus der Sitzung, nie aus der Anfrage): DELETE loescht ' +
    'sie, GET frischt nach der Antwort hoechstens einmal am Tag Name, Server und ' +
    'LoL-Kennung von Riot auf (refreshLinkIfDue). Als schreibend gemeldet, weil riot-rso-server.ts eingebunden ' +
    'ist; das Anlegen der Zeile laeuft nur im Rueckweg /auth/riot/callback.',
};

function routen(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...routen(p));
    else if (e === 'route.ts') out.push(p);
  }
  return out;
}

function dateien(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...dateien(p));
    else if (/\.(ts|tsx|mjs)$/.test(e) && !/\.test\./.test(e)) out.push(p);
  }
  return out;
}

const schreibendeBibliotheken = dateien(BIBLIOTHEKEN)
  .filter((p) => bibliothekSchreibt(readFileSync(p, 'utf8')))
  .map((p) => basename(p).replace(/\.(ts|tsx|mjs)$/, ''));

// Import aus app/lib, mit oder ohne Endung: from '../../../lib/tft-player-cache'.
function bindetSchreibendeEin(src) {
  const importe = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  return importe.some((pfad) => {
    const teile = pfad.split('/');
    const name = teile.at(-1).replace(/\.(ts|tsx|mjs)$/, '');
    return teile.at(-2) === 'lib' && schreibendeBibliotheken.includes(name);
  });
}

const alle = routen(WURZEL).map((p) => p.split(sep).join('/'));
if (alle.length === 0) {
  console.error(`Keine Routen unter ${WURZEL} gefunden — Pfad falsch oder Baum leer.`);
  process.exit(1);
}

const offen = [];
const gedeckt = [];
const benutzteAusnahmen = new Set();

for (const p of alle) {
  const src = readFileSync(p, 'utf8');
  if (!SCHREIBT.test(src) && !schreibRpc(src) && !bindetSchreibendeEin(src) && !BOX_SCHREIBT.test(src)) continue;

  if (p.startsWith('app/api/internal/')) {
    gedeckt.push(`${p} — unter internal/`);
    continue;
  }
  const treffer = PRUEFUNGEN.find((c) => c.muster.test(src));
  if (treffer) {
    gedeckt.push(`${p} — ${treffer.name}`);
    continue;
  }
  if (AUSNAHMEN[p]) {
    benutzteAusnahmen.add(p);
    gedeckt.push(`${p} — Ausnahme`);
    continue;
  }
  offen.push(p);
}

const totAusnahmen = Object.keys(AUSNAHMEN).filter((p) => !benutzteAusnahmen.has(p));

let fehler = false;

if (offen.length) {
  fehler = true;
  console.error(`\nFEHLER: ${offen.length} oeffentliche Route(n) schreiben ohne erkennbare Zugangspruefung:`);
  for (const p of offen) console.error(`  ${p}`);
  console.error('  Entweder nach app/api/internal/ verschieben, eine Zugangspruefung');
  console.error('  einbauen, oder mit schriftlicher Begruendung in AUSNAHMEN in');
  console.error('  scripts/check-write-routes.mjs eintragen.');
}

if (totAusnahmen.length) {
  fehler = true;
  console.error(`\nFEHLER: ${totAusnahmen.length} Ausnahme(n) greifen nicht mehr:`);
  for (const p of totAusnahmen) console.error(`  ${p}`);
  console.error('  Route umgebaut oder geloescht? Dann den Eintrag aus AUSNAHMEN');
  console.error('  streichen, damit die Liste nicht zur Attrappe wird.');
}

if (fehler) process.exit(1);

console.log(`  Schreib-Routen geprueft (${gedeckt.length} von ${alle.length} schreiben, alle gedeckt; ` +
  `schreibende Bibliotheken: ${schreibendeBibliotheken.join(', ') || 'keine'}).`);

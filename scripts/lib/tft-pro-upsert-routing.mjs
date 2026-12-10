// Verteilt die Zeilen des Pro-Crawls (scripts/crawl-tft-pro-players.mjs) auf
// die beiden Conflict-Keys. Eigene Datei seit 10.12.2026, damit
// scripts/lib/tft-pro-upsert-routing.test.mjs (npm test) die Regeln pruefen kann,
// ohne den Treiber zu laden (der liest beim Import .env.local). Rein: kein Netz,
// keine Umgebung.
//
// VORGESCHICHTE (der Grund fuer die Umstellung): Der woechentliche Pro-Crawl
// starb ab 2026-06-28 fuenf Laeufe in Folge an
//   23505 duplicate key ... tft_pro_players_puuid_key
// Die alte Regel verglich NUR gegen den DB-Stand: eine Zeile ging auf den
// puuid-Key, wenn ihre puuid dort unter einer ANDEREN source_page bekannt war.
// Zwei Luecken blieben:
//
//   1) Reihenfolge. puuidKeyRows werden zuerst geschrieben. Aendert eine davon
//      die source_page der bestehenden Zeile, findet die nachfolgende
//      Seiten-Zeile ihr Ziel nicht mehr, versucht ein INSERT — und kollidiert
//      mit unique(puuid). Genau der Trikpi-Fall.
//   2) Duplikate INNERHALB eines Batches. Zwei Liquipedia-Seiten, die auf
//      dieselbe puuid aufloesen (Rename, Alias), landeten beide auf dem
//      source_page-Key und damit als zwei INSERTs auf dieselbe puuid.
//
// Neue Regel, robust gegen beides:
//   - keine source_page            -> puuid-Key (manueller Streamer-Pfad)
//   - keine puuid                  -> source_page-Key (CN-Zeilen)
//   - puuid im DB-Stand bekannt    -> puuid-Key (egal unter welcher Seite:
//                                     die puuid IST die Identitaet)
//   - sonst                        -> source_page-Key
// Zusaetzlich: pro puuid bleibt genau EINE Zeile im Batch. Die erste gewinnt,
// die weiteren werden verworfen und protokolliert statt den Lauf zu killen.
// `seenPuuid` kann von aussen durchgereicht werden, damit MEHRERE Batches sich
// eine Dedup-Sicht teilen. Genau daran starb der Lauf: die CN-Zeilen gingen als
// einziger Batch komplett am Routing vorbei (upsertGrouped(uniqueCn, ...)), also
// weder durch die Conflict-Key-Wahl noch durch die Dedup. Eine CN-Seite, die auf
// eine bereits existierende puuid aufloest, wurde damit als INSERT geschrieben
// und riss mit 23505 den ganzen Lauf ab — jede Woche, seit Wochen. Folge: von
// 247 geparsten CN-Zeilen war KEINE einzige in der DB.
export function routeUpsertRows(rows, sourcePageByPuuid, seenPuuid = new Map()) {
  const puuidKeyRows = [];
  const pageKeyRows = [];
  const dropped = [];

  for (const r of rows) {
    if (r.puuid) {
      if (seenPuuid.has(r.puuid)) {
        dropped.push({ puuid: r.puuid, source_page: r.source_page, keptPage: seenPuuid.get(r.puuid) });
        continue;
      }
      seenPuuid.set(r.puuid, r.source_page ?? null);
    }
    if (!r.source_page) { puuidKeyRows.push(r); continue; }
    if (r.puuid && sourcePageByPuuid.has(r.puuid)) { puuidKeyRows.push(r); continue; }
    pageKeyRows.push(r);
  }
  return { puuidKeyRows, pageKeyRows, dropped };
}

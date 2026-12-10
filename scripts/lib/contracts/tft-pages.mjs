// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten guide-coverage, live-standings und comp-board-buttons.
// Importiert nie contracts.mjs (kein Ring).

import { compsToCheck, evaluateCompBoardButtons } from '../comp-board-buttons.mjs';
import { evaluateGuideCoverage } from '../guide-coverage.mjs';
import { evaluateLiveStandings, liveTournamentsToCheck } from '../tft-live-standings.mjs';
import { readCurrentSet } from './core.mjs';
import { supaGet } from './supabase.mjs';

/**
 * Guide-Abdeckungs-Vertrag: welcher Anteil der gespielten Comps bekommt auf
 * der Comp-Liste eine MetaTFT-Anleitung?
 *
 * Beide Seiten driften unabhängig: MetaTFT clustert neu, unser Meta verschiebt
 * sich mit dem Patch. Sinkt der Schnitt, ist jeder Job grün und die
 * Anleitungen fehlen trotzdem auf einem wachsenden Teil der Comps. Die
 * `datei-frische` daneben sieht das strukturell nicht.
 *
 * Gemessen wird an der ausgelieferten Companion-Route, nicht an DB +
 * familyMap: die Route liefert je Comp das Ergebnis derselben Zuordnung wie
 * die Seite (`guideId` aus resolveGuideId — Familien-Treffer über alle
 * zusammengelegten Familien, sonst passendes MetaTFT-Brett). Die alte Messung
 * zählte nur exakte familyMap-Treffer, lag 08.10.2026 bei 68,2 % gegen 88,9 %
 * auf der Seite und hat an der 64-%-Grenze Fehlalarm-Mails ausgelöst (#19).
 * Die Bewertung steht in scripts/lib/guide-coverage.mjs, die auch
 * `npm run verify:coverage` nutzt.
 */
export async function checkGuideCoverage(c, r) {
  // Set aus der Single Source of Truth, nicht aus dem Vertrag: sonst wäre der
  // Vertrag beim Set-Wechsel genau der Ort, an dem niemand nachzieht.
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (!c.url) return r('error', 'Vertrag ohne url');

  // Ein frischer Aufbau rechnet die ganze Comp-Liste neu (08.10. 5,5 s, bei
  // zaeher DB deutlich mehr), deshalb 60 s und ein zweiter Versuch nach 30 s.
  let body = null;
  let lastErr = '';
  for (let attempt = 0; attempt < 2 && body == null; attempt++) {
    if (attempt > 0) await new Promise((ok) => setTimeout(ok, 30_000));
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(60_000) });
      if (res.ok) body = await res.json();
      else lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err.message;
    }
  }
  if (body == null) return r('broken', `Comp-Liste nicht erreichbar (2 Versuche, zuletzt ${lastErr}): ${c.url}`);

  const out = evaluateGuideCoverage(body, {
    set,
    minRatio: c.minRatio,
    warnRatio: c.warnRatio,
    minFamilies: c.minFamilies,
    maxAgeHours: c.maxAgeHours,
  });
  return r(out.status, out.detail);
}

/**
 * Turnier-Zwischenstand: bekommt jedes laufende Turnier mit Quelle frische Zeilen?
 * Ein Frische-Vertrag auf die Tabelle allein geht nicht, zwischen den Turnieren
 * sind null neue Zeilen der Normalfall. Regeln: tft-live-standings.mjs.
 */
export async function checkLiveStandings(c, r) {
  const now = Date.now();
  const tours = await (await supaGet('tft_tournaments?select=id,start_date,end_date&standings_sources=not.is.null')).json();
  const active = liveTournamentsToCheck(tours, now, c.skipTournaments ?? []);
  const rowsById = new Map();
  for (const t of active) {
    const res = await supaGet(`tft_tournament_live_standings?select=stage,fetched_at&tournament_id=eq.${encodeURIComponent(t.id)}&limit=1000`);
    rowsById.set(t.id, await res.json());
  }
  const out = evaluateLiveStandings(active, rowsById, { now, maxAgeHours: c.maxAgeHours, stageLagHours: c.stageLagHours });
  return r(out.status, out.detail);
}

/**
 * Knoepfe der Detailseite gegen die Unterzeilen der Liste (comp-board-buttons.mjs).
 * Holt die Liste und die Detailseiten der meistgespielten Comps von der echten Seite.
 */
export async function checkCompBoardButtons(c, r) {
  if (!c.url) return r('error', 'Vertrag ohne url');
  const getJson = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  let list;
  try {
    list = await getJson(c.url);
  } catch (err) {
    return r('broken', `Comp-Liste nicht erreichbar (${err.message}): ${c.url}`);
  }
  const comps = compsToCheck(list, c.comps ?? 8);
  const details = new Map();
  for (const comp of comps) {
    try {
      // Dieselbe Anfrage wie die Seite (DETAIL_MIN_GAMES), trifft den Vorrat.
      const d = await getJson(`${c.url}&slug=${encodeURIComponent(comp.slug)}&minGames=${c.detailMinGames ?? 30}`);
      // Liste und Detail aus verschiedenen Tagen sind kein Fehler, nur nicht vergleichbar.
      if (d?.filters?.endDay === list?.filters?.endDay) details.set(comp.key, d?.comp ?? null);
    } catch (err) {
      console.warn(`[contracts] comp-board-buttons ${comp.key}: ${err.message}`);
    }
  }
  const out = evaluateCompBoardButtons(comps, details, { minChecked: c.minChecked ?? 5 });
  return r(out.status, out.detail);
}

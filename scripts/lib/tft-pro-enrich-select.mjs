// Auswahlregel des Pro-Anreicherers (scripts/enrich-tft-pro-history.mjs): wer
// in einem Lauf angefasst wird und wer zusaetzlich die /Results-Seite bekommt.
// Eigene Datei seit 10.12.2026, damit npm test sie pruefen kann, ohne den
// Treiber zu laden (der liest beim Import .env.local und bricht ohne Schluessel
// ab). Rein: kein Netz, keine Umgebung; `now` nur ueber den Parameter.

// Staleness-Fenster. Wer aktiv Wettkaempfe spielt, aendert seine Historie
// woechentlich; wer seit ueber einem Jahr kein Turnier hatte, praktisch nie.
export const FRESH_WINDOW_ACTIVE_MS = 7 * 24 * 60 * 60 * 1000;
export const FRESH_WINDOW_DORMANT_MS = 30 * 24 * 60 * 60 * 1000;
export const ACTIVE_TOURNAMENT_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Waehlt aus, welche Pros dieser Lauf anfasst.
 *
 * Reine Funktion (keine Zeit-, Netz- oder DB-Zugriffe ausser den Parametern),
 * damit sie testbar bleibt — siehe scripts/lib/tft-pro-enrich-select.test.mjs.
 *
 * Regeln, absteigend nach Prioritaet:
 *   1. Noch nie angereichert (last_enriched_at IS NULL) → immer. Das sind neue
 *      Rows aus dem Crawler, die ohne Historie sonst als "inactive" gelten.
 *   2. Aktiv (tpc_verified ODER Turnier innerhalb 365 Tagen) → nach 7 Tagen.
 *   3. Ruhend → nach 30 Tagen.
 *
 * Sortierung ist immer "aelteste zuerst" (NULL ganz vorn). Zusammen mit dem
 * Deckel ergibt das ein Round-Robin: niemand verhungert dauerhaft, weil jeder
 * uebersprungene Pro mit jeder Woche weiter nach vorn rutscht.
 *
 * Bewusst NICHT server-seitig gefiltert: die OR-Verschachtelung waere in
 * PostgREST schwer lesbar, und 627 Zeilen mit vier Feldern sind ein einziger
 * billiger Request. Die Regel gehoert dorthin, wo man sie testen kann.
 */
export function selectProsToEnrich(rows, { now = Date.now(), maxCount = Infinity, force = false } = {}) {
  const withPage = rows.filter((p) => p.source_page);

  const isStale = (p) => {
    if (force) return true;
    if (!p.last_enriched_at) return true;
    const enrichedAt = Date.parse(p.last_enriched_at);
    // Unparsebarer Zeitstempel: lieber neu holen als still ueberspringen.
    if (Number.isNaN(enrichedAt)) return true;
    const age = now - enrichedAt;
    const lastTournament = p.last_tournament_at ? Date.parse(p.last_tournament_at) : NaN;
    const competesRecently = !Number.isNaN(lastTournament)
      && (now - lastTournament) <= ACTIVE_TOURNAMENT_WINDOW_MS;
    const active = p.tpc_verified === true || competesRecently;
    return age >= (active ? FRESH_WINDOW_ACTIVE_MS : FRESH_WINDOW_DORMANT_MS);
  };

  const stale = withPage.filter(isStale);

  stale.sort((a, b) => {
    const ta = a.last_enriched_at ? Date.parse(a.last_enriched_at) : -Infinity;
    const tb = b.last_enriched_at ? Date.parse(b.last_enriched_at) : -Infinity;
    if (ta !== tb) return ta - tb;
    // Stabiler Tie-Break, damit zwei Laeufe mit identischen Zeitstempeln nicht
    // in zufaellig unterschiedlicher Reihenfolge kappen.
    return String(a.pro_name || '').localeCompare(String(b.pro_name || ''));
  });

  return {
    selected: stale.slice(0, maxCount),
    totalWithPage: withPage.length,
    staleCount: stale.length,
    deferred: Math.max(0, stale.length - maxCount),
  };
}

/**
 * Bestimmt, wer in diesem Lauf zusaetzlich die /Results-Unterseite bekommt.
 *
 * Reine Funktion, testbar. Auswahl unter den ohnehin schon selektierten
 * Spielern, aelteste Historie zuerst (NULL = nie geholt ganz vorn). Der eigene
 * Deckel ist noetig, weil jeder tiefe Spieler den Lauf um 30 Sekunden
 * verlaengert — Liquipedia erlaubt nur 1 parse-Request alle 30 s.
 *
 * Gibt ein Set von source_page zurueck.
 */
export function markDeepTargets(pros, { maxDeep = 10, force = false, now = Date.now() } = {}) {
  if (force) return new Set(pros.map((p) => p.source_page).filter(Boolean));

  const sorted = pros
    .filter((p) => p.source_page)
    .slice()
    .sort((a, b) => {
      const ta = a.last_history_enriched_at ? Date.parse(a.last_history_enriched_at) : -Infinity;
      const tb = b.last_history_enriched_at ? Date.parse(b.last_history_enriched_at) : -Infinity;
      if (ta !== tb) return ta - tb;
      return String(a.pro_name || '').localeCompare(String(b.pro_name || ''));
    });

  return new Set(sorted.slice(0, maxDeep).map((p) => p.source_page));
}

// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Zusatzregeln des Tabellenpfads: Zeilenfilter und Tagessummen.
// Importiert nie contracts.mjs (kein Ring).


/**
 * Optionaler Zeilenfilter eines Vertrags: `"rowFilter": {"column": "rated", "eq": true}`
 * zaehlt nur Zeilen mit diesem Wert.
 *
 * Anlass Migration 0088: Marktwert-Platzhalter ("nicht bewertet", rated=false)
 * stehen in derselben Tabelle wie echte Werte. Ohne Filter hielte ein Tag aus
 * lauter Platzhaltern Frische- und Abdeckungsvertraege gruen, obwohl kein
 * einziger Wert berechnet wurde. Nur boolesche Gleichheit — mehr braucht es
 * nicht, und so bleibt der Text, der in SQL und PostgREST-Pfade wandert, auf
 * Kleinbuchstaben und true/false beschraenkt.
 *
 * Ausgewertet nur vom Standard-Frischecheck und von den Abdeckungsvertraegen;
 * jeder andere Modus lehnt einen Filter laut ab (rowFilterSupported), statt ihn
 * still zu ignorieren.
 * @returns {{supa: string, pg: string}} PostgREST-Anhang bzw. SQL-`and`-Anhang
 */
export function rowFilterParts(c) {
  const f = c.rowFilter;
  if (f == null) return { supa: '', pg: '' };
  if (typeof f.column !== 'string' || !/^[a-z_]+$/.test(f.column)) {
    throw new Error(`rowFilter.column ungueltig: ${JSON.stringify(f.column)}`);
  }
  if (typeof f.eq !== 'boolean') throw new Error('rowFilter.eq muss true oder false sein');
  return { supa: `&${f.column}=eq.${f.eq}`, pg: ` and ${f.column} = ${f.eq}` };
}

/** Wertet der Pruefpfad dieses Vertrags einen rowFilter ueberhaupt aus? */
export function rowFilterSupported(c) {
  if (c.type === 'coverage') return true;
  if (c.type) return false;
  if (c.totalRowsMin != null && !c.dateColumn) return false;
  return !c.windowDays && !c.noGapsInDays;
}

/**
 * Optionale Tages-Aggregate eines Vertrags, gemessen am selben abgeschlossenen
 * Tag wie minRows:
 *   `"minSum": {"column": "games", "min": 1500000}`      Summe einer Spalte
 *   `"minDistinct": {"column": "region", "min": 15}`     verschiedene Werte
 *
 * Anlass 2026-10-29: Seit dem Comp-Katalog (Sammeltag 24.10.) bildet der
 * Sammler viel weniger, groessere Familien. Die Duell-Tabellen hatten danach
 * ein Drittel der Zeilen bei gleich vielen Vergleichen — minRows schlug jeden
 * Abend an, ohne dass etwas fehlte. Die Summe misst die Spiele, die
 * Zeilenzahl nur die Gruppierung. Die Region-Zahl braucht es zusaetzlich: eine
 * kleine Region (me1 ~0,4 % der Summe) faellt in keiner Summe auf.
 *
 * PostgREST-Aggregate sind auf Supabase aus (PGRST123), deshalb laeuft die
 * Abfrage ueber eine direkte, nur lesende PG-Verbindung wie bei patch-axis.
 * Ausgewertet nur vom Standard-Frischecheck mit Datumsspalte auf Supabase; jeder
 * andere Modus lehnt die Felder laut ab (dayAggregatesSupported).
 * @returns {null | {sum: null | {column: string, min: number}, distinct: null | {column: string, min: number}}}
 */
export function dayAggregateParts(c) {
  if (c.minSum == null && c.minDistinct == null) return null;
  const part = (name) => {
    const f = c[name];
    if (f == null) return null;
    if (typeof f.column !== 'string' || !/^[a-z_]+$/.test(f.column)) {
      throw new Error(`${name}.column ungueltig: ${JSON.stringify(f.column)}`);
    }
    if (!Number.isFinite(f.min) || f.min < 1) throw new Error(`${name}.min muss eine Zahl >= 1 sein`);
    return { column: f.column, min: f.min };
  };
  return { sum: part('minSum'), distinct: part('minDistinct') };
}

/** Wertet der Pruefpfad dieses Vertrags minSum/minDistinct ueberhaupt aus? */
export function dayAggregatesSupported(c) {
  if (c.type) return false;
  if (c.backend !== 'supabase') return false;
  if (c.dateType === 'timestamp') return false;
  if (!c.dateColumn || c.totalRowsMin != null) return false;
  return !c.windowDays && !c.noGapsInDays;
}

/**
 * Bewertet gemessene Tages-Aggregate. Reine Funktion, damit der Test ohne DB
 * auskommt.
 * @param {{sum?: number|null, distinct?: number|null}} got
 * @returns {{ok: boolean, detail: string}}
 */
export function evaluateDayAggregates(parts, got) {
  const ok = [], bad = [];
  if (parts.sum) {
    const v = Number(got.sum ?? 0);
    const s = `sum(${parts.sum.column}) ${v} (min ${parts.sum.min})`;
    (v >= parts.sum.min ? ok : bad).push(s);
  }
  if (parts.distinct) {
    const v = Number(got.distinct ?? 0);
    const s = `${v} verschiedene ${parts.distinct.column} (min ${parts.distinct.min})`;
    (v >= parts.distinct.min ? ok : bad).push(s);
  }
  return bad.length
    ? { ok: false, detail: `zu wenig: ${bad.join(', ')}` }
    : { ok: true, detail: ok.join(', ') };
}

export async function supaPgDayAggregates(table, dateCol, day, parts, and = '') {
  if (!/^[a-z_][a-z0-9_]*$/.test(table) || !/^[a-z_][a-z0-9_]*$/.test(dateCol)) {
    throw new Error(`ungueltiger Tabellen-/Spaltenname ${table}.${dateCol}`);
  }
  const cols = [
    parts.sum ? `coalesce(sum(${parts.sum.column}), 0)::bigint::text as n_sum` : 'null as n_sum',
    parts.distinct ? `count(distinct ${parts.distinct.column})::int as n_distinct` : 'null as n_distinct',
  ];
  const [{ default: pg }, { supabasePgUrl, supabaseClientOptions, guardPgClient }] = await Promise.all([import('pg'), import('../pg-url.mjs')]);
  // Grenzen auf unserer Seite (pg-url.mjs): die Pruefung laeuft am Ende des
  // Nachtlaufs, ein stummer Socket hielte ihn sonst fest. 30 s = set local unten.
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: supabasePgUrl(process.env),
    statementMs: 30_000,
    queryMs: 45_000,
    application_name: 'contract-day-aggregates',
  })), { label: 'day-aggregates' });
  await client.connect();
  try {
    await client.query('begin transaction read only');
    await client.query(`set local statement_timeout = '30s'`);
    const q = await client.query(
      `select ${cols.join(', ')} from ${table} where ${dateCol} = $1::date${and}`, [day]);
    return { sum: q.rows[0].n_sum, distinct: q.rows[0].n_distinct };
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

// Pruefung fuer recount-comp-day.mjs als reine Funktion (Test ohne Box).

/**
 * Trifft das Nachgezaehlte genau, was der Nachtlauf gemeldet hat?
 * @param {{ agg: { matchesAnalyzed: number, participantsByBucket: Map<string, number> },
 *   meta: { bucket: string, matches_analyzed: unknown, participants: unknown }[],
 *   missing: number, orderSkipped: number }} o
 * @returns {string[]} Gruende, warum nicht; leer = ja
 */
export function compareWithMeta({ agg, meta, missing, orderSkipped }) {
  const bad = [];
  if (missing !== orderSkipped) bad.push(`${missing} Spiele fehlen in der Ablage, der Nachtlauf hat ${orderSkipped} uebersprungen`);
  const tiers = meta.filter(m => m.bucket !== 'pro_pool');
  if (tiers.length === 0) bad.push('keine crawl_meta-Zeilen');
  for (const m of tiers) {
    if (Number(m.matches_analyzed) !== agg.matchesAnalyzed) bad.push(`${m.bucket}: crawl_meta ${m.matches_analyzed} Spiele, gezaehlt ${agg.matchesAnalyzed}`);
    const got = agg.participantsByBucket.get(m.bucket) ?? 0;
    if (Number(m.participants) !== got) bad.push(`${m.bucket}: crawl_meta ${m.participants} Bretter, gezaehlt ${got}`);
  }
  // Eisen und die Pro-Spiele haben keine bzw. eine eigene Zeile.
  const want = new Set(tiers.map(m => m.bucket));
  for (const [b, n] of agg.participantsByBucket) {
    if (b !== 'pro_pool' && b !== 'iron' && n > 0 && !want.has(b)) bad.push(`${b}: ${n} Bretter ohne crawl_meta-Zeile`);
  }
  return bad;
}

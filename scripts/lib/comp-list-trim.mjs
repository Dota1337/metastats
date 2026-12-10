/**
 * Vorgerechnete Comp-Listen schlank speichern (10.12.2026).
 *
 * Die Liste (/api/tft/comps) liest je Comp-Zeile nur die Units mit den meisten
 * Kopien: listBoard → mergeJsonbCountArrays(..., COMP_LIST_UNIT_SLOTS)
 * (app/lib/tft-comp-list-units.ts, app/lib/tft-supabase-reader.ts). Gespeichert
 * wurden bis heute alle (Set 19: bis 92 je Comp, Zeilen bis 52 MB), und die
 * Besucher-DB stuerzte beim Bauen dieser Zeilen ab. Hier wird das innere Array
 * VOR dem aeusseren jsonb_agg auf genau die Eintraege gekuerzt, die der Code
 * liest — gleiche Sortierung wie im Code (count ?? games ?? 0 absteigend, dann
 * Kennung), leere Kennungen fliegen wie im Code raus.
 *
 * WICHTIG: gleichwertig NUR, solange vorgerechnete Zeilen einzeln durch
 * listBoard gehen. Wer sie je zusammenlegt (Familien, mehrere Zeilen
 * aneinanderhaengen), braucht die vollen Listen — die Top 18 einer Summe sind
 * nicht die Summe der Top 18.
 *
 * Kein Datenbankzugriff, kein main(): von Tests und Probe ladbar.
 */

// Muss gleich der Zahl in listBoard sein (Test bindet beide aneinander).
export const COMP_LIST_UNIT_SLOTS = 18;

function slotsOf(n) {
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error(`Plaetze ungueltig: ${n}`);
  return n;
}

/**
 * SQL-Ausdruck: die Comp-Zeile als jsonb, das innere Unit-Array gekuerzt.
 * row   – jsonb der ganzen Zeile (z. B. `to_jsonb(v)`)
 * units – jsonb der Spalte typical_units_merged (z. B. `v.typical_units_merged`)
 * Nur die Form [[...]] mit mehr Eintraegen als Plaetzen wird angefasst; '[]',
 * kurze Listen und alles Unerwartete bleiben unveraendert.
 */
export function trimmedCompRowSql({ row, units }, slots = COMP_LIST_UNIT_SLOTS) {
  const n = slotsOf(slots);
  const order = `coalesce((e ->> 'count')::numeric, (e ->> 'games')::numeric, 0) desc, (e ->> 'characterId') collate "C"`;
  return `case
      when jsonb_typeof(${units}) = 'array'
       and jsonb_array_length(${units}) = 1
       and jsonb_typeof(${units} -> 0) = 'array'
       and jsonb_array_length(${units} -> 0) > ${n}
      then ${row} || jsonb_build_object('typical_units_merged', jsonb_build_array(coalesce(
             (select jsonb_agg(t.e order by t.ord)
                from (select e, row_number() over (order by ${order}) as ord
                        from jsonb_array_elements(${units} -> 0) e
                       where coalesce(e ->> 'characterId', '') <> ''
                       order by ${order}
                       limit ${n}) t),
             '[]'::jsonb)))
      else ${row}
    end`;
}

/**
 * Derselbe Schnitt in JS — fuer Tests gegen listBoard. Spiegelt das SQL oben.
 */
export function trimUnitDays(unitDays, slots = COMP_LIST_UNIT_SLOTS) {
  const n = slotsOf(slots);
  if (!Array.isArray(unitDays) || unitDays.length !== 1 || !Array.isArray(unitDays[0]) || unitDays[0].length <= n) {
    return unitDays;
  }
  const val = e => Number(e?.count ?? e?.games ?? 0);
  const kept = unitDays[0]
    .filter(e => (e?.characterId ?? '') !== '')
    .map(e => [e, val(e), String(e.characterId)])
    .sort((a, b) => b[1] - a[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0))
    .slice(0, n)
    .map(x => x[0]);
  return [kept];
}

// Patch-Gleichlauf (10.12.2026, Analyse „Probe fuer Set-Start und leeren Patch"):
// Seite, Herausgeber und Vorab-Rechnung muessen fuer dieselben DB-Zeilen
// denselben aktuellen Patch und Vorpatch nennen — sonst rechnet die Vorab-
// Rechnung Fenster, die niemand liest, und die Seite liest Fenster, die es
// nicht gibt. Echte Funktionen, kein Nachbau:
//   Seite         patchListView + previousPatchOf (tft-supabase-reader.ts:229, :299)
//   Herausgeber   resolvePublisherPatches, DB-Stufe (scripts/lib/publish-patches.mjs)
//   Vorab-Rechnung Patch-Schluessel aus compPrecomputeJobs ueber
//                 establishedPatches(raw, undefined, Set) (precompute-comp-windows.mjs)
// Testdaten aus CURRENT_SET abgeleitet: bleibt beim naechsten Set gueltig.
// Einzelfaelle (leere Listen, fremdes Set) stehen bei ihren Funktionen
// (snapshot-matrix.test.mjs, tft-comp-catalog.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchListView } from './tft-supabase-reader.ts';
import { CURRENT_SET } from './current-set.ts';
import { compPrecomputeJobs, establishedPatches, previousPatchOf } from './snapshot-matrix.ts';
import { resolvePublisherPatches, setGapReason } from '../../scripts/lib/publish-patches.mjs';

const N = CURRENT_SET;
const TODAY = new Date('2026-12-10T08:00:00Z');
const NO_PROBE = { current: null, previous: null, previousKnown: false };
// pg liefert total_matches (int8) als Text.
const row = (patch, set, first, last, total) => ({ patch, set_number: set, first_day: first, last_day: last, total_matches: String(total) });
const OLD = [
  row(`${N - 1}.7`, N - 1, '2026-11-17', '2026-11-30', 2_760_000),
  row(`${N - 1}.6`, N - 1, '2026-11-03', '2026-11-16', 3_100_000),
];

const STATES = [
  {
    name: 'Set-Start: erster Patch, wenige Spiele, kein Vorpatch',
    raw: [row(`${N}.1`, N, '2026-12-09', '2026-12-09', 60_696), ...OLD],
    want: [`${N}.1`, null],
  },
  {
    name: 'zweiter Patch des Sets: Vorpatch aus demselben Set',
    raw: [row(`${N}.1b`, N, '2026-12-03', '2026-12-09', 3_498_072), row(`${N}.1`, N, '2026-12-01', '2026-12-02', 597_272), ...OLD],
    want: [`${N}.1b`, `${N}.1`],
  },
  {
    name: 'neuer Patch erst ein Tag mit wenig Spielen: bleibt bei den etablierten',
    raw: [
      row(`${N}.1c`, N, '2026-12-09', '2026-12-09', 40_000),
      row(`${N}.1b`, N, '2026-12-03', '2026-12-08', 3_498_072),
      row(`${N}.1`, N, '2026-12-01', '2026-12-02', 597_272),
      ...OLD,
    ],
    want: [`${N}.1b`, `${N}.1`],
  },
  {
    name: 'nur das neue Set in der DB',
    raw: [row(`${N}.1`, N, '2026-12-01', '2026-12-09', 1_200_000)],
    want: [`${N}.1`, null],
  },
];

for (const s of STATES) {
  test(`Gleichlauf: ${s.name}`, () => {
    const page = patchListView(s.raw);
    const pageCur = page[0]?.patch ?? null;
    const pagePrev = previousPatchOf(page, pageCur)?.patch ?? null;
    assert.deepEqual([pageCur, pagePrev], s.want, 'Seite');

    const pub = resolvePublisherPatches({ probe: NO_PROBE, dbRows: s.raw, setNumber: N });
    assert.deepEqual([pub.current, pub.previous], s.want, 'Herausgeber');

    const jobs = compPrecomputeJobs({ patches: establishedPatches(s.raw, undefined, N), setNumber: N, today: TODAY });
    const keys = [...new Set(jobs.map(j => j.patchKey))].filter(Boolean).sort();
    assert.deepEqual(keys, s.want.filter(Boolean).sort(), 'Vorab-Rechnung');
    assert.ok(jobs.some(j => j.patchKey === ''), 'ungefilterte Ansicht immer dabei');
  });
}

// Set-Luecke (User-Entscheid 10.12.2026): Set-Datei schon auf dem neuen Set,
// DB noch ohne Zeile davon. Seite und Herausgeber nennen dann den Patch des
// alten Sets (Rueckfall von establishedPatches), alle Abfragen filtern aber auf
// das neue Set → leer. Der Herausgeber bricht ab (setGapReason); die Seite
// verwirft alte Staende ohnehin (snapshot-lookup.ts Set-Pruefung).
test('Gleichlauf: Set-Datei neuer als die Daten → Herausgeber erkennt die Set-Luecke', () => {
  const raw = [...OLD];
  const page = patchListView(raw);
  const pageCur = page[0]?.patch ?? null;
  assert.equal(pageCur, `${N - 1}.7`, 'Seite nennt den Patch des alten Sets');
  const pub = resolvePublisherPatches({ probe: NO_PROBE, dbRows: raw, setNumber: N });
  assert.equal(pub.current, pageCur, 'Herausgeber nennt denselben alten Patch');
  const gap = setGapReason({ current: pageCur, siteSet: N });
  assert.equal(gap?.set, N);
  assert.equal(gap?.source, 'Seite');
  // Probe gescheitert: Herausgeber hat nur das Set der Box.
  assert.equal(setGapReason({ current: pub.current, boxSet: N })?.source, 'Box');
});

test('Gleichlauf: in keinem normalen Zustand eine Set-Luecke', () => {
  for (const st of STATES) {
    const page = patchListView(st.raw);
    assert.equal(setGapReason({ current: page[0]?.patch ?? null, siteSet: N }), null, st.name);
  }
});

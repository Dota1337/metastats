// Mindestzahl aus Bezug (minRowsRef, 06.12.2026): Marktwert-Waechter am Set-Start
// gegen Riots Rangliste, Lobbys gegen die bewerteten Marktwerte. Nur reine
// Funktionen und Ablehnung — DB und Netz werden nicht angefasst.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkContract, coverageExemptions, dayVolumeVerdict, effectiveMinRows, freshnessPause,
  minRowsRefParts, minRowsRefSupported,
} from './contracts.mjs';
import {
  computeBaseValue, D2PLUS_DIAMOND_DIVISIONS, D2PLUS_TIERS, diamond2PlusSql, isDiamond2Plus,
} from './tft-marketvalue.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LADDER = (count, day = '2026-12-05') => ({ count, label: `Diamant-II+-Spieler in der Rangliste ${day} (Set 19)` });
const day = (n, eff) => dayVolumeVerdict({ where: '2026-12-05', n, eff, lag: 0 });

test('effectiveMinRows: Rangliste ohne Diamant-II+-Spieler → Mindestzahl 0', () => {
  const eff = effectiveMinRows(2000, 0.5, LADDER(0));
  assert.equal(eff.min, 0);
  assert.equal(eff.fromRef, true);
  assert.equal(day(0, eff).status, 'ok', 'nichts zu bewerten, nichts geschrieben');
});

test('effectiveMinRows: Spieler gelistet, 0 Zeilen geschrieben → rot', () => {
  const eff = effectiveMinRows(2000, 0.5, LADDER(38));
  assert.equal(eff.min, 19);
  const v = day(0, eff);
  assert.equal(v.status, 'broken');
  assert.match(v.detail, /nur 0 Rows, erwartet mindestens 19 \(Bezug 38 Diamant-II\+-Spieler in der Rangliste 2026-12-05 \(Set 19\) × 0\.5\)/);
  assert.equal(day(53, eff).status, 'ok', 'gemessen 05.12.: 38 Spieler, 53 Zeilen');
});

test('effectiveMinRows: Rangliste fehlt oder nicht messbar → feste Schwelle, nie 0', () => {
  const missing = effectiveMinRows(2000, 0.5, { missing: 'Rangliste fehlt fuer 2026-12-05 (Set 19)' });
  assert.equal(missing.min, 2000);
  assert.equal(missing.fromRef, false);
  assert.match(missing.note, /Rangliste fehlt fuer 2026-12-05 \(Set 19\) — feste Schwelle/);
  assert.equal(effectiveMinRows(2000, 0.5, { error: 'Bezug nur auf der Box messbar' }).min, 2000);
  assert.equal(effectiveMinRows(2000, 0.5, null).min, 2000);
  assert.equal(day(0, missing).status, 'broken');
});

test('effectiveMinRows: normale Lage → feste Schwelle 2000', () => {
  const eff = effectiveMinRows(2000, 0.5, LADDER(89620, '2026-12-01'));
  assert.equal(eff.min, 2000);
  assert.equal(day(139050, eff).status, 'ok');
  assert.equal(day(1999, eff).status, 'broken');
});

test('effectiveMinRows: aufrunden, ohne Gleitkomma-Fehler', () => {
  assert.equal(effectiveMinRows(2000, 0.5, LADDER(1)).min, 1);
  assert.equal(effectiveMinRows(2000, 0.5, LADDER(37)).min, 19);
  assert.equal(effectiveMinRows(2000, 0.5, LADDER(168)).min, 84);
  assert.equal(effectiveMinRows(70000, 0.3, { count: 10, label: 'x' }).min, 3, '0,3 × 10 ist 3, nicht 4');
});

test('effectiveMinRows: Lobbys gegen bewertete Marktwerte (P4)', () => {
  const label = 'bewertete Marktwerte in 2d (Set 19)';
  assert.equal(effectiveMinRows(70000, 0.3, { count: 262, label }).min, 79, 'Set-Start 06.12.');
  assert.equal(effectiveMinRows(70000, 0.3, { count: 219016, label }).min, 65705, 'letzte 2 Tage Set 18');
  assert.equal(effectiveMinRows(70000, 0.3, { count: 300000, label }).min, 70000, 'Deckel');
});

test('dayVolumeVerdict: ohne Bezug dieselben Texte wie vorher', () => {
  const eff = { min: 2000, note: '' };
  assert.deepEqual(day(2500, eff), { status: 'ok', detail: '2026-12-05: 2500 Rows (min 2000, Lag 0d)' });
  assert.deepEqual(day(5, eff), { status: 'broken', detail: '2026-12-05: nur 5 Rows, erwartet mindestens 2000' });
});

test('freshnessPause: ruht nur, wenn die Rangliste lief und niemanden listete', () => {
  const base = { latest: '2026-12-01', set: 19 };
  const p = freshnessPause({ ...base, days: 1, d2plus: 0 });
  assert.equal(p.paused, true);
  assert.match(p.note, /Frische ausgesetzt: seit 2026-12-01 1 Ranglisten-Tag\(e\) von Set 19 ohne Diamant-II\+-Spieler/);
  assert.equal(freshnessPause({ ...base, days: 2, d2plus: 1 }).paused, false, 'ein Spieler gelistet → scharf');
  const none = freshnessPause({ ...base, days: 0, d2plus: 0 });
  assert.equal(none.paused, false, 'Rangliste fehlt → scharf');
  assert.match(none.note, /keine Rangliste von Set 19/);
  assert.equal(freshnessPause({ error: 'x' }).paused, false);
  assert.equal(freshnessPause(null).paused, false);
});

test('coverageExemptions: unter 3 ausgenommen, ab 3 und ohne Ranglisten-Zeilen geprueft', () => {
  const groups = ['euw1', 'kr', 'me1', 'ru', 'oc1', 'na1'];
  const rows = [
    { region: 'euw1', day: '2026-12-04', n: 80, d2p: 0 }, { region: 'euw1', day: '2026-12-05', n: 3498, d2p: 2 },
    { region: 'kr', day: '2026-12-04', n: 136, d2p: 1 }, { region: 'kr', day: '2026-12-05', n: 3390, d2p: 3 },
    { region: 'me1', day: '2026-12-04', n: 1, d2p: 0 }, { region: 'me1', day: '2026-12-05', n: 681, d2p: 0 },
    { region: 'na1', day: '2026-12-05', n: 0, d2p: 0 },
  ];
  assert.deepEqual(coverageExemptions(groups, rows, 3), [
    { group: 'euw1', max: 2 },
    { group: 'me1', max: 0 },
  ], 'kr hat an einem Tag 3 → geprueft; ru/oc1/na1 ohne Zeilen → geprueft');
  assert.deepEqual(coverageExemptions(groups, [], 3), [], 'Rangliste fehlt ganz → alle geprueft');
});

test('minRowsRefParts: Quelle, Faktor, minPlayers und Obergrenze werden geprueft', () => {
  assert.equal(minRowsRefParts({}), null);
  assert.deepEqual(minRowsRefParts({ minRows: 2000, minRowsRef: { source: 'ladder-d2plus', factor: 0.5 } }),
    { source: 'ladder-d2plus', factor: 0.5 });
  assert.deepEqual(minRowsRefParts({ type: 'coverage', minRowsRef: { source: 'ladder-d2plus', minPlayers: 3 } }),
    { source: 'ladder-d2plus', minPlayers: 3 });
  assert.throws(() => minRowsRefParts({ minRows: 1, minRowsRef: { source: 'select 1', factor: 0.5 } }), /source unbekannt/);
  for (const factor of [0, -1, 1.5, '0.5', undefined]) {
    assert.throws(() => minRowsRefParts({ minRows: 1, minRowsRef: { source: 'ladder-d2plus', factor } }), /factor/);
  }
  assert.throws(() => minRowsRefParts({ minRowsRef: { source: 'ladder-d2plus', factor: 0.5 } }), /minRows als Obergrenze/);
  assert.throws(() => minRowsRefParts({ type: 'coverage', minRowsRef: { source: 'ladder-d2plus', factor: 0.5 } }), /minPlayers/);
});

test('minRowsRefSupported: Tagesquelle am Frischecheck und an der Abdeckung, Fensterquelle am Fenster', () => {
  const day = { source: 'ladder-d2plus', factor: 0.5 };
  const win = { source: 'marketvalue-rated', factor: 0.3 };
  assert.equal(minRowsRefSupported({ dateColumn: 'd', minRowsRef: day }), true);
  assert.equal(minRowsRefSupported({ dateColumn: 'd', minRowsRef: win }), false);
  assert.equal(minRowsRefSupported({ dateColumn: 'd', windowDays: 2, minRowsRef: win }), true);
  assert.equal(minRowsRefSupported({ dateColumn: 'd', windowDays: 2, minRowsRef: day }), false);
  assert.equal(minRowsRefSupported({ type: 'coverage', minRowsRef: { source: 'ladder-d2plus', minPlayers: 3 } }), true);
  assert.equal(minRowsRefSupported({ type: 'coverage', compareTo: 'hetzner', minRowsRef: { source: 'ladder-d2plus', minPlayers: 3 } }), false);
  assert.equal(minRowsRefSupported({ type: 'mirror', minRowsRef: day }), false);
  assert.equal(minRowsRefSupported({ dateColumn: 'd', noGapsInDays: 14, minRowsRef: day }), false);
  assert.equal(minRowsRefSupported({ totalRowsMin: 10, minRowsRef: day }), false);
});

test('checkContract: minRowsRef in nicht unterstuetztem Modus oder ungueltig → error, ohne Abruf', async () => {
  const unsupported = await checkContract({
    id: 'x', type: 'mirror', table: 't', minRows: 10, minRowsRef: { source: 'ladder-d2plus', factor: 0.5 },
  });
  assert.equal(unsupported.status, 'error');
  assert.match(unsupported.detail, /minRowsRef wird in diesem Pruefmodus nicht ausgewertet/);
  const invalid = await checkContract({
    id: 'y', backend: 'hetzner', table: 't', dateColumn: 'd', minRows: 10, minRowsRef: { source: 'raw-sql', factor: 0.5 },
  });
  assert.equal(invalid.status, 'error');
  assert.match(invalid.detail, /source unbekannt/);
});

test('Diamant-II+-Grenze: SQL und Funktion passen zur Wertungsregel computeBaseValue', () => {
  const tiers = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
  for (const tier of tiers) {
    for (const rank of ['I', 'II', 'III', 'IV', '']) {
      const rated = computeBaseValue({ tier, rank, leaguePoints: 0 }, 1).rated;
      assert.equal(isDiamond2Plus(tier, rank), rated, `${tier} ${rank}`);
    }
  }
  assert.deepEqual([...D2PLUS_TIERS], ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER']);
  assert.deepEqual([...D2PLUS_DIAMOND_DIVISIONS], ['I', 'II']);
  assert.equal(diamond2PlusSql(),
    "(tier in ('MASTER', 'GRANDMASTER', 'CHALLENGER') or (tier = 'DIAMOND' and rank in ('I', 'II')))");
  assert.throws(() => diamond2PlusSql('tier; drop', 'rank'), /Spaltenname/);
});

test('Treiber nimmt die Grenze aus tft-marketvalue.mjs (nur Text, der Treiber startet beim Import)', () => {
  const src = readFileSync(resolve(ROOT, 'scripts', 'daily-marketvalue-snapshot.mjs'), 'utf8');
  assert.match(src, /import \{[^}]*D2PLUS_TIERS[^}]*D2PLUS_DIAMOND_DIVISIONS[^}]*\} from '\.\/lib\/tft-marketvalue\.mjs'/);
  assert.doesNotMatch(src, /\['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'\]/);
  assert.doesNotMatch(src, /e\.rank !== 'I' && e\.rank !== 'II'/);
});

test('contracts.json: genau diese Vertraege tragen minRowsRef, alle gueltig und ausgewertet', () => {
  const raw = JSON.parse(readFileSync(resolve(ROOT, 'infra', 'contracts.json'), 'utf8'));
  const list = raw.contracts || raw;
  const withRef = list.filter(c => c.minRowsRef);
  assert.deepEqual(withRef.map(c => c.id).sort(), [
    'marketvalue/hetzner-snapshots', 'marketvalue/regionen-abdeckung-hetzner',
    'marketvalue/supabase-mirror', 'player-scoring/lobbies',
  ]);
  for (const c of withRef) {
    assert.ok(minRowsRefParts(c), c.id);
    assert.equal(minRowsRefSupported(c), true, c.id);
  }
  const byId = Object.fromEntries(list.map(c => [c.id, c]));
  assert.deepEqual(byId['marketvalue/hetzner-snapshots'].minRowsRef, { source: 'ladder-d2plus', factor: 0.5 });
  assert.deepEqual(byId['marketvalue/supabase-mirror'].minRowsRef, { source: 'ladder-d2plus', factor: 0.5 });
  assert.deepEqual(byId['marketvalue/regionen-abdeckung-hetzner'].minRowsRef, { source: 'ladder-d2plus', minPlayers: 3 });
  const lob = byId['player-scoring/lobbies'];
  assert.deepEqual([lob.windowDays, lob.minRows, lob.minRowsRef], [2, 70000, { source: 'marketvalue-rated', factor: 0.3 }]);
  assert.equal(byId['marketvalue/regionen-abdeckung'].minRowsRef, undefined, 'Spiegel-Differenz bleibt unveraendert');
});

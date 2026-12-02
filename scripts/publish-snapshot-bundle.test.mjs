// Merge-Basis-Wache. Vorfall 2026-08-19: `--endpoint comps-detail` ohne
// SNAPSHOT_MANIFEST_URL hat das Manifest von 700 auf 240 Eintraege gekuerzt —
// alles, was der Teil-Lauf nicht selbst publiziert hat, war weg.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBaseError, patchFingerprint, reusableEntry, REUSE_MAX_AGE_MS, pinDataEnd, pauseAfterFetch, fetchStats, PACE, applicablePerms, deadEndpointNames } from './publish-snapshot-bundle.mjs';

// Set-Start 02.12.2026: ohne Vorpatch brach jeder Lauf an der 50-%-Regel ab.
test('Set-Start: ohne Vorpatch fallen die previous-Abfragen weg, current bleibt', () => {
  const perms = [{ patch: 'current', bucket: 'all' }, { patch: 'previous', bucket: 'all' }, { patch: '19.1', bucket: 'all' }];
  assert.deepEqual(applicablePerms(perms, { current: '19.1', previous: null }).map(p => p.patch), ['current', '19.1']);
  assert.equal(applicablePerms(perms, { current: '19.2', previous: '19.1' }).length, 3);
  assert.deepEqual(applicablePerms(perms, { current: null, previous: null }).map(p => p.patch), ['19.1']);
});

test('Toter Endpunkt: nur wenn eine Abfrage Daten haette liefern muessen', () => {
  const dead = s => deadEndpointNames({ x: s });
  assert.deepEqual(dead({ ok: 0, total: 1, empty: 1, optionalErrors: 0 }), []);       // detail-builds, Master+ leer
  assert.deepEqual(dead({ ok: 0, total: 1, empty: 0, optionalErrors: 1 }), []);       // nur optionaler Fehler
  assert.deepEqual(dead({ ok: 0, total: 4, empty: 2, optionalErrors: 0 }), ['x']);    // zwei echte Ausfaelle
  assert.deepEqual(dead({ ok: 1, total: 4, empty: 0, optionalErrors: 0 }), []);
  assert.deepEqual(dead({ ok: 0, total: 40 }), ['x']);                                 // comps-detail ohne Zaehler
  assert.deepEqual(dead({ ok: 0, total: 0 }), []);
});

test('Bremse: kurze Pause normal, nach langsamem Abruf so lange wie er dauerte (gedeckelt)', () => {
  const p = { pauseMs: 250, slowMs: 8_000, slowPauseMaxMs: 20_000 };
  assert.equal(pauseAfterFetch(3_000, p), 250);
  assert.equal(pauseAfterFetch(8_000, p), 250);
  assert.equal(pauseAfterFetch(8_001, p), 8_001);
  assert.equal(pauseAfterFetch(45_000, p), 20_000);
  // Standardwerte: Besucherfrist 8 s (app/lib/tft-supabase-reader.ts RPC_TIMEOUT_MS)
  assert.deepEqual({ ...PACE }, { pauseMs: 250, slowMs: 8_000, slowPauseMaxMs: 20_000 });
});

test('Abrufzeiten: Median, p90, Anzahl ueber der Frist', () => {
  assert.equal(fetchStats([]), null);
  const s = fetchStats([100, 200, 300, 400, 500, 600, 700, 800, 900, 9_000], 8_000);
  assert.deepEqual(s, { n: 10, p50: 600, p90: 9_000, slow: 1 });
});

const base = { mergeMode: true, manifestUrlSet: true, baseEntryCount: 700, allowEmptyBase: false };

test('MERGE mit vorhandener Basis laeuft durch', () => {
  assert.equal(mergeBaseError(base), null);
});

test('MERGE ohne SNAPSHOT_MANIFEST_URL bricht ab', () => {
  const err = mergeBaseError({ ...base, manifestUrlSet: false, baseEntryCount: 0 });
  assert.match(err, /SNAPSHOT_MANIFEST_URL/);
});

test('MERGE mit leerer Basis bricht ab', () => {
  const err = mergeBaseError({ ...base, baseEntryCount: 0 });
  assert.match(err, /0 Eintraege/);
});

test('REPLACE laeuft auch ohne Basis — sonst waere der Wiederaufbau blockiert', () => {
  assert.equal(mergeBaseError({ ...base, mergeMode: false, manifestUrlSet: false, baseEntryCount: 0 }), null);
});

test('--allow-empty-base hebt beide Faelle auf', () => {
  assert.equal(mergeBaseError({ ...base, manifestUrlSet: false, baseEntryCount: 0, allowEmptyBase: true }), null);
  assert.equal(mergeBaseError({ ...base, baseEntryCount: 0, allowEmptyBase: true }), null);
});

// Wiederverwendung beendeter Patches (2026-10-02). Auflage des Users: keine
// Daten der letzten Tage verlieren — jede Abweichung muss neu rechnen.
const now = Date.parse('2026-10-02T03:00:00Z');
const patches = { current: '18.3', previous: '18.2' };
const key = 'tft/comps/18.2/all__diamond_plus__3d.json';
const fp = patchFingerprint({ first_day: '2026-09-10', last_day: '2026-09-23', total_matches: 123456 });
const reuseArgs = {
  alias: 'previous', key, patches, fingerprints: { '18.2': fp },
  oldManifest: { patches, fingerprints: { '18.2': fp } },
  baseEntries: { [key]: { key, url: 'https://blob/x.json', builtAt: '2026-10-01T03:00:00Z' } },
  now,
};

test('Fingerabdruck braucht Tage und Spielzahl', () => {
  assert.equal(fp, '2026-09-10|2026-09-23|123456');
  assert.equal(patchFingerprint({ first_day: '2026-09-10', last_day: '2026-09-23' }), null);
  assert.equal(patchFingerprint(null), null);
});

test('unveraenderter Vorpatch wird wiederverwendet', () => {
  assert.equal(reusableEntry(reuseArgs).url, 'https://blob/x.json');
});

test('laufender Patch wird nie wiederverwendet', () => {
  assert.equal(reusableEntry({ ...reuseArgs, alias: 'current' }), null);
});

test('Nachzuegler-Spiele erzwingen Neuberechnung', () => {
  const fp2 = patchFingerprint({ first_day: '2026-09-10', last_day: '2026-09-23', total_matches: 123457 });
  assert.equal(reusableEntry({ ...reuseArgs, fingerprints: { '18.2': fp2 } }), null);
});

test('Patchwechsel erzwingt Neuberechnung', () => {
  assert.equal(reusableEntry({ ...reuseArgs, oldManifest: { ...reuseArgs.oldManifest, patches: { current: '18.2', previous: '18.1' } } }), null);
});

test('fehlender Abdruck oder Eintrag rechnet neu', () => {
  assert.equal(reusableEntry({ ...reuseArgs, fingerprints: {} }), null);
  assert.equal(reusableEntry({ ...reuseArgs, oldManifest: { patches } }), null);
  assert.equal(reusableEntry({ ...reuseArgs, baseEntries: {} }), null);
});

test('zu alter Eintrag wird neu gebaut', () => {
  const old = new Date(now - REUSE_MAX_AGE_MS - 1000).toISOString();
  assert.equal(reusableEntry({ ...reuseArgs, baseEntries: { [key]: { key, url: 'u', builtAt: old } } }), null);
});

test('nach dem Bau umbenannter Vorpatch wird neu gerechnet', () => {
  assert.equal(reusableEntry({ ...reuseArgs, relabeledAt: { '18.2': '2026-10-01T08:30:00Z' } }), null);
  assert.equal(reusableEntry({ ...reuseArgs, relabeledAt: { '18.2': '2026-10-01T03:00:00Z' } }), null, 'gleiche Sekunde zaehlt als danach');
});

test('Umbenennung vor dem Bau oder an anderem Patch stoert nicht', () => {
  assert.equal(reusableEntry({ ...reuseArgs, relabeledAt: { '18.2': '2026-09-30T08:30:00Z' } }).url, 'https://blob/x.json');
  assert.equal(reusableEntry({ ...reuseArgs, relabeledAt: { '18.3': '2026-10-01T08:30:00Z' } }).url, 'https://blob/x.json');
});

test('fehlende oder kaputte Markerangaben aendern nichts', () => {
  for (const relabeledAt of [undefined, null, {}, { '18.2': 'kein-datum' }]) {
    assert.equal(reusableEntry({ ...reuseArgs, relabeledAt }).url, 'https://blob/x.json', String(relabeledAt));
  }
});

// Volle Tage (Migration 0095): ein Endtag je Lauf.
const pinArgs = { env: {}, endArg: null, mergeMode: false, mergeBase: null, handoff: undefined, apiDataEnd: '2026-10-14' };

test('Endtag: Notschalter FULL_DAY_WINDOW=0 pinnt nichts', () => {
  assert.deepEqual(pinDataEnd({ ...pinArgs, env: { FULL_DAY_WINDOW: '0' }, endArg: '2026-10-13' }), { end: null, source: 'off' });
});

test('Endtag: --end schlaegt Basis, Uebergabe und API', () => {
  const r = pinDataEnd({ ...pinArgs, endArg: '2026-10-12', mergeMode: true, mergeBase: { dataThrough: '2026-10-13' }, handoff: '2026-10-14' });
  assert.deepEqual(r, { end: '2026-10-12', source: '--end' });
});

test('Endtag: Teil-Lauf nimmt den Tag der Basis', () => {
  const r = pinDataEnd({ ...pinArgs, mergeMode: true, mergeBase: { dataThrough: '2026-10-13' }, handoff: '2026-10-14' });
  assert.deepEqual(r, { end: '2026-10-13', source: 'manifest' });
});

test('Endtag: Basis ohne Tag (vor der Umstellung) faellt auf die Uebergabe zurueck', () => {
  const r = pinDataEnd({ ...pinArgs, mergeMode: true, mergeBase: { entries: {} }, handoff: '2026-10-14' });
  assert.deepEqual(r, { end: '2026-10-14', source: 'precompute' });
});

test('Endtag: Voll-Lauf ignoriert die Basis und nimmt die Uebergabe', () => {
  const r = pinDataEnd({ ...pinArgs, mergeBase: { dataThrough: '2026-10-11' }, handoff: '2026-10-14' });
  assert.deepEqual(r, { end: '2026-10-14', source: 'precompute' });
});

test('Endtag: Vorab-Rechnung bewusst ohne Endtag → kein Pin, auch nicht aus der API', () => {
  assert.deepEqual(pinDataEnd({ ...pinArgs, handoff: null }), { end: null, source: 'precompute' });
});

test('Endtag: ohne Uebergabe zaehlt die API, kaputte Werte nicht', () => {
  assert.deepEqual(pinDataEnd(pinArgs), { end: '2026-10-14', source: 'api' });
  for (const apiDataEnd of [null, undefined, '', '2026-13-01', '14.10.2026']) {
    assert.deepEqual(pinDataEnd({ ...pinArgs, apiDataEnd }), { end: null, source: 'api' }, String(apiDataEnd));
  }
});

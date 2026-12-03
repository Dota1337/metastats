// Set-Start-Ruhe der Laufzeit-Vertraege (Plan 04.12.2026): rot wird zu skipped
// nur in den ersten N Tagen und nur bis zum ersten Erfuellen; error bleibt;
// Notschalter; leere Spiegel-Ansichten zaehlen nur im Fenster; Seiten je Pfad.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  QUIET_MET_STREAK, applySetStartQuiet, checkContract, inSetStartWindow, nextQuietState, quietPathsFor, setStartDay,
} from './contracts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOBBIES = { id: 'player-scoring/lobbies', setStartQuietDays: 14 };
const red = { id: LOBBIES.id, status: 'broken', detail: 'nur 0 Rows in 1d, erwartet mindestens 50000' };

test('setStartDay: Notschalter, fehlendes und kuenftiges Startdatum ergeben keine Ruhe', () => {
  assert.equal(setStartDay({}, () => 3), 3);
  assert.equal(setStartDay({ CONTRACT_SET_START_QUIET: '0' }, () => 3), null);
  assert.equal(setStartDay({}, () => null), null);
  assert.equal(setStartDay({}, () => -1), null);
});

test('inSetStartWindow: Tag 0 bis N einschliesslich', () => {
  assert.equal(inSetStartWindow(0, 14), true);
  assert.equal(inSetStartWindow(14, 14), true);
  assert.equal(inSetStartWindow(15, 14), false);
  assert.equal(inSetStartWindow(null, 14), false);
  assert.equal(inSetStartWindow(3, undefined), false);
});

test('applySetStartQuiet: rot/gelb im Fenster → skipped mit Befund im Text', () => {
  const q = applySetStartQuiet(LOBBIES, red, { day: 3 });
  assert.equal(q.status, 'skipped');
  assert.match(q.detail, /Set-Start-Ruhe \(Tag 3 von 14, bis erstmals erfuellt\) — waere broken: nur 0 Rows/);
  assert.equal(applySetStartQuiet(LOBBIES, { ...red, status: 'warn' }, { day: 3 }).status, 'skipped');
});

test('applySetStartQuiet: scharf nach dem Fenster, nach erstem Erfuellen, bei error und ohne Feld', () => {
  assert.equal(applySetStartQuiet(LOBBIES, red, { day: 15 }).status, 'broken', 'Obergrenze: toter Sammler schweigt nicht ewig');
  assert.equal(applySetStartQuiet(LOBBIES, red, { day: 3, metOnce: true }).status, 'broken', 'einmal erfuellt → wieder scharf');
  assert.equal(applySetStartQuiet(LOBBIES, { ...red, status: 'error' }, { day: 3 }).status, 'error', 'nicht pruefbar ist kein Datenstand');
  assert.equal(applySetStartQuiet({ id: 'x' }, red, { day: 3 }).status, 'broken', 'ohne setStartQuietDays nie Ruhe');
  assert.equal(applySetStartQuiet(LOBBIES, red, { day: null }).status, 'broken', 'Notschalter / kein Datum');
  const ok = { ...red, status: 'ok', detail: 'gut' };
  assert.deepEqual(applySetStartQuiet(LOBBIES, ok, { day: 3 }), ok);
});

test('quietPathsFor: je Pfad eigenes Fenster', () => {
  const c = { setStartQuietPaths: { '/tft/marktwert': 14, '/tft/patch/winners': 21 } };
  assert.deepEqual([...quietPathsFor(c, 3)].sort(), ['/tft/marktwert', '/tft/patch/winners']);
  assert.deepEqual([...quietPathsFor(c, 18)], ['/tft/patch/winners']);
  assert.deepEqual([...quietPathsFor(c, 22)], []);
  assert.deepEqual([...quietPathsFor({}, 3)], []);
  assert.deepEqual([...quietPathsFor(c, null)], []);
});

test('nextQuietState: erfuellt erst nach zwei gruenen Laeufen in Folge, je Set', () => {
  assert.equal(QUIET_MET_STREAK, 2);
  const contracts = [LOBBIES, { id: 'ohne-ruhe' }, { id: 'b', setStartQuietDays: 14 }];
  const s1 = nextQuietState(null, 19, contracts, [
    { id: LOBBIES.id, status: 'skipped' }, { id: 'ohne-ruhe', status: 'ok' }, { id: 'b', status: 'ok' },
  ], 'T1');
  assert.deepEqual(s1, { set: 19, met: {}, streak: { b: 1 } }, 'ein Gruen reicht nicht (Vorset-Zeilen)');
  // ladder-daily 04.12.: gruen an Vorset-Zeilen, dann rot (waehrend der Ruhe skipped) → Folge weg.
  const s2 = nextQuietState(s1, 19, contracts, [{ id: LOBBIES.id, status: 'ok' }, { id: 'b', status: 'skipped' }], 'T2');
  assert.deepEqual(s2, { set: 19, met: {}, streak: { [LOBBIES.id]: 1 } });
  const s3 = nextQuietState(s2, 19, contracts, [{ id: LOBBIES.id, status: 'ok' }, { id: 'b', status: 'error' }], 'T3');
  assert.deepEqual(s3, { set: 19, met: { [LOBBIES.id]: 'T3' }, streak: {} }, 'zweites Gruen → erfuellt; error laesst stehen');
  const s4 = nextQuietState(s3, 19, contracts, [{ id: LOBBIES.id, status: 'broken' }], 'T4');
  assert.equal(s4.met[LOBBIES.id], 'T3', 'einmal erfuellt bleibt erfuellt');
  assert.deepEqual(nextQuietState(s4, 20, contracts, [], 'T5'), { set: 20, met: {}, streak: {} }, 'neues Set beginnt leer');
});

// Endpunkt: gemessen leere Spiegel-Ansichten zaehlen nur im Fenster.
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const indexBody = (entries, empty) => ({ builtAt: new Date().toISOString(), entries, empty });
async function endpoint(body, ctx) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
  return checkContract({
    id: 'mirror/leaderboard/index-frische', owner: 'o', type: 'endpoint', url: 'https://x.invalid/index.json',
    dateField: 'builtAt', entriesField: 'entries', minEntries: 17, maxAgeDays: 0.05,
    emptyField: 'empty', emptyCountsDays: 14,
  }, ctx);
}
const keys = (n, p) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, true]));

test('Endpunkt: leere Ansichten zaehlen am Set-Start mit, danach nicht mehr', async () => {
  const body = indexBody(keys(16, 'a'), keys(2, 'e'));
  const inWindow = await endpoint(body, { day: 3 });
  assert.equal(inWindow.status, 'ok');
  assert.match(inWindow.detail, /16 abgelegt \+ 2 gemessen leer \(Set-Start Tag 3\)/);
  const late = await endpoint(body, { day: 15 });
  assert.equal(late.status, 'broken');
  assert.match(late.detail, /nur 16 Einträge \(min 17\)/);
  assert.equal((await endpoint(indexBody(keys(10, 'a'), keys(2, 'e')), { day: 3 })).status, 'broken', 'zu wenige auch mit Leeren');
  const stale = { ...body, builtAt: new Date(Date.now() - 86_400_000).toISOString() };
  assert.equal((await endpoint(stale, { day: 3 })).status, 'broken', 'Frische bleibt scharf');
});

test('contracts.json: Ruhe nur an den gemessenen Set-Start-Vertraegen, Fenster 14/21 Tage', () => {
  const raw = JSON.parse(readFileSync(resolve(ROOT, 'infra', 'contracts.json'), 'utf8'));
  const list = raw.contracts || raw;
  const quiet = list.filter(c => c.setStartQuietDays).map(c => c.id).sort();
  assert.deepEqual(quiet, [
    'comp-merge/set-axis', 'daily-crawl/crawl-meta', 'player-scoring/lobbies', 'player-scoring/population',
    'set-achse/marktwert-snapshots', 'tft/ladder-daily', 'tft/trait-style-axis',
  ]);
  for (const c of list) {
    if (c.setStartQuietDays) assert.ok(c.setStartQuietDays <= 14, c.id);
    if (c.emptyField) assert.ok(c.emptyCountsDays > 0 && c.emptyCountsDays <= 14, c.id);
    for (const n of Object.values(c.setStartQuietPaths || {})) assert.ok(n > 0 && n <= 21, c.id);
  }
  assert.deepEqual(list.filter(c => c.emptyField).map(c => c.id).sort(), [
    'mirror/leaderboard/index-frische', 'mirror/rising/index-frische',
    'mirror/tftMarktwert/index-frische', 'mirror/tftMarktwertSparks/index-frische',
  ]);
});

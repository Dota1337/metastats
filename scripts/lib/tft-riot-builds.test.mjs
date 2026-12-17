import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRiotBuilds, latestBuild, unannouncedBuilds, fetchRiotBuilds } from './tft-riot-builds.mjs';

// Echte Antwort vom 17.12.2026 (live-EUW1, nur Stream/Change/created_at behalten).
const FIX = JSON.parse(readFileSync(new URL('../fixtures/tft-riot-builds-euw1-2026-12-17.json', import.meta.url), 'utf8'));

test('Versionsliste: Basis, Version, Zeit, aelteste zuerst', () => {
  const b = parseRiotBuilds(FIX);
  assert.equal(b.length, 13);
  assert.deepEqual(b[0], { base: '18.7', version: '18.7.0.5951209', change: 5951209, createdAt: '2026-11-13T20:27:11.840Z' });
  assert.deepEqual(latestBuild(b), { base: '19.2', version: '19.2.0.6161465', change: 6161465, createdAt: '2026-12-16T04:57:26.000Z' });
  assert.deepEqual(b.filter(x => x.base === '19.1').map(x => x.change), [6045507, 6056524, 6064718, 6072346, 6086653, 6110175]);
  // Unbrauchbares faellt weg, statt den Lauf zu werfen
  assert.deepEqual(parseRiotBuilds({ releases: [{ release: { labels: { Stream: { values: ['main'] } } } }, null] }), []);
  assert.deepEqual(parseRiotBuilds(null), []);
});

test('Abruf: HTTP-Fehler und leere Liste werfen (Aufrufer macht daraus „unbekannt“)', async () => {
  const ok = await fetchRiotBuilds({ fetchImpl: async () => ({ ok: true, json: async () => FIX }) });
  assert.equal(ok.length, 13);
  await assert.rejects(fetchRiotBuilds({ fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
  await assert.rejects(fetchRiotBuilds({ fetchImpl: async () => ({ ok: true, json: async () => ({ releases: [] }) }) }), /ohne lesbare/);
});

const builds = parseRiotBuilds(FIX);
// Riots Mid-Patch-Abschnitte auf der 19.1-Seite (gemessen 17.12.2026).
const U191 = [{ day: '2026-12-08' }, { day: '2026-12-07' }, { day: '2026-12-02' }];

test('neue Version ohne Ankuendigung: 19.2 6161465 (16.12.) wird nach 24 h gemeldet', () => {
  const args = { builds, base: '19.2', goLive: '2026-12-15', updates: [], mt: { patch: '19.2', b_patch_version: '', start: '2026-12-15T20:41:35Z' } };
  assert.deepEqual(unannouncedBuilds({ ...args, now: '2026-12-17T02:17:00Z' }), []);                 // erst 21 h alt
  assert.deepEqual(unannouncedBuilds({ ...args, now: '2026-12-18T02:17:00Z' }).map(b => b.change), [6161465]);
  assert.deepEqual(unannouncedBuilds({ ...args, now: '2026-12-20T02:17:00Z' }), []);                 // nach 72 h still
  // Vorab-Download (11.12.) und Go-Live-Version (14.12.) zaehlen nie
  assert.deepEqual(unannouncedBuilds({ ...args, now: '2026-12-13T02:17:00Z' }), []);
  // Riot traegt einen Abschnitt nach → nicht mehr gemeldet
  assert.deepEqual(unannouncedBuilds({ ...args, updates: [{ day: '2026-12-16' }], now: '2026-12-18T02:17:00Z' }), []);
  // MetaTFT meldet 19.2b mit Start nahe der Version → angekuendigt
  assert.deepEqual(unannouncedBuilds({ ...args, mt: { patch: '19.2', b_patch_version: 'b', start: '2026-12-16T12:00:00Z' }, now: '2026-12-18T02:17:00Z' }), []);
});

test('19.1: Versionen am 2./3./8.12. sind durch Riots Abschnitte gedeckt, die vom 4.12. nicht', () => {
  const hits = (now) => unannouncedBuilds({ builds, base: '19.1', goLive: '2026-12-01', updates: U191, mt: null, now }).map(b => b.change);
  assert.deepEqual(hits('2026-12-04T02:17:00Z'), []);                // 6064718 (2.12.) + 6072346 (3.12.) → Dec 2
  assert.deepEqual(hits('2026-12-05T12:00:00Z'), [6086653]);         // 4.12., Abschnitte am 2. und 7. → 2 bzw. 3 Tage weg
  assert.deepEqual(hits('2026-12-10T02:17:00Z'), []);                // 6110175 (8.12.) → Dec 8
  // ohne Basis/Go-Live nichts
  assert.deepEqual(unannouncedBuilds({ builds, base: '19.1', goLive: null, now: '2026-12-05T12:00:00Z' }), []);
});

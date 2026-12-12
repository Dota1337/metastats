/**
 * Tagesentscheid der Katalog-Fassung 2 (comp-catalog-day.mjs, User 12.12.2026)
 * gegen einen Store im Speicher, der je Fassung trennt wie die Datenbank
 * (rules_version-Filter, scope_key '<Familie>:<Tag>:r2').
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideDay, buildAfterLoop, catalogDayFallback, catalogFassung, catalogFileBody, checkCatalogFile, prevDayCatalogFile, WARMUP_DAYS,
} from './comp-catalog-day.mjs';
import { evaluateCompCatalogDays } from './contracts/catalog.mjs';
import { catalogHash } from '../../app/lib/tft-comp-catalog.mjs';
import { dayScopeKey, patchFamily } from './comp-catalog-store.mjs';

const V2 = (key = 'T__a', extra = {}) => ({
  version: 2,
  model: { columns: ['t:T', 'u:a', 'u:b'], seed: 1 },
  comps: [{ key, core: ['a', 'b'], reroll: [], carries: ['a'], targetLevel: 8, members: [key], adopted: [], games: 10, label: key, centroids: [[[0, 400], [1, 2000], [2, 1000]]] }],
  ...extra,
});
const V1 = () => ({ version: 1, comps: [{ key: 'T__a', core: ['a', 'b', 'c', 'd'], reroll: [], carries: ['a'], targetLevel: 8, members: ['T__a'], adopted: [], games: 10 }] });

function memStore({ days = [], versions = [], later = false, used = [] } = {}) {
  const st = { versions: [...versions], inserted: [] };
  const rv = o => o?.rulesVersion ?? 1;
  st.patchDays = async (set, family) => days.filter(d => patchFamily(d.patch) === family);
  st.hasLaterDay = async () => later;
  st.usedComps = async () => used;
  st.version = async (set, family, day, o) => st.versions.find(v => v.family === family && v.day === day && v.catalog.version === rv(o)) ?? null;
  st.latestVersion = async (set, { family = null, beforeDay, inclusive = false, rulesVersion = 1 }) => st.versions
    .filter(v => v.catalog.version === rulesVersion && (!family || v.family === family) && (inclusive ? v.day <= beforeDay : v.day < beforeDay))
    .sort((x, y) => (x.day < y.day ? 1 : -1))[0] ?? null;
  st.insertVersion = async ({ family, day, catalog }) => {
    const v = { catalogId: 500 + st.versions.length, hash: catalogHash(catalog), day, family, patch: family, scope: 'day', catalog, scopeKey: dayScopeKey(family, day, catalog.version) };
    st.versions.push(v);
    st.inserted.push(v);
    return v;
  };
  return st;
}
const ver = (id, day, family, catalog) => ({ catalogId: id, hash: catalogHash(catalog), day, family, patch: family, scope: 'day', catalog });
const days = (patch, ...ds) => ds.map(day => ({ day, patch }));

function builder(result) {
  const calls = [];
  const fn = async (o) => { calls.push(o); return typeof result === 'function' ? result(o) : result; };
  fn.calls = calls;
  return fn;
}
const OK = o => ({ catalog: V2('T__new'), reason: 'built', feedDays: o.days, families: 3 });
const base = { set: 19, switchOn: true, isUnit: () => true, rulesVersion: 2 };

test('Fassung aus der Env: leer/1 → 1, 2 → 2, anderes → 1 und laut', () => {
  assert.deepEqual(catalogFassung({}), { rulesVersion: 1, reason: 'default' });
  assert.deepEqual(catalogFassung({ COMP_CATALOG_FASSUNG: '1' }), { rulesVersion: 1, reason: 'env' });
  assert.deepEqual(catalogFassung({ COMP_CATALOG_FASSUNG: ' 2 ' }), { rulesVersion: 2, reason: 'env' });
  assert.deepEqual(catalogFassung({ COMP_CATALOG_FASSUNG: 'v2' }), { rulesVersion: 1, reason: 'invalid' });
});

test('Anlauf: Fassung-2-Version der vorigen Familie, Fassung-1-Versionen zaehlen nicht', async () => {
  const prev = ver(7, '2026-12-01', '19.1', V2());
  const store = memStore({ days: days('19.2', '2026-12-15'), versions: [ver(6, '2026-12-14', '19.1', V1()), prev] });
  const d = await decideDay({ ...base, day: '2026-12-16', patch: '19.2', store, buildV2: builder(OK) });
  assert.deepEqual([d.mode, d.reason, d.catalogId], ['catalog', 'warmup-prev', 7]);
  const none = memStore({ days: days('19.2', '2026-12-15'), versions: [ver(6, '2026-12-14', '19.1', V1())] });
  const c = await decideDay({ ...base, day: '2026-12-16', patch: '19.2', store: none, buildV2: builder(OK) });
  assert.deepEqual([c.mode, c.reason], ['classic', 'warmup']);
});

test('Katalog-Tag: vorhandene Familien-Version gilt weiter (eingefroren), kein Bau', async () => {
  const fam = ver(9, '2026-12-07', '19.1', V2());
  const store = memStore({ days: days('19.1b', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'), versions: [fam, ver(8, '2026-12-08', '19.1', V1())] });
  const b = builder(OK);
  const d = await decideDay({ ...base, day: '2026-12-09', patch: '19.1c', store, buildV2: b });
  assert.deepEqual([d.mode, d.reason, d.catalogId], ['catalog', 'catalog-day', 9]);
  assert.equal(b.calls.length, 0);
  assert.equal(store.inserted.length, 0);
});

test('Katalog-Tag ohne Version: Bau aus den Tagen vor D, gespeichert unter :r2', async () => {
  const store = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07'), used: [{ key: 'X__y', core: ['a'] }] });
  const b = builder(OK);
  const d = await decideDay({ ...base, day: '2026-12-08', patch: '19.1', store, buildV2: b });
  assert.deepEqual([d.mode, d.reason], ['catalog', 'catalog-day']);
  assert.deepEqual(b.calls[0].days, ['2026-12-05', '2026-12-06', '2026-12-07']);
  assert.deepEqual(b.calls[0].used, [{ key: 'X__y', core: ['a'] }]);
  assert.equal(store.inserted[0].scopeKey, '19.1:2026-12-08:r2');
  assert.equal(d.catalog.comps[0].key, 'T__new');
});

test('Bau scheitert: juengste Fassung-2-Version des Sets, sonst klassisch; Nachholtag baut nie', async () => {
  const fail = builder({ catalog: null, reason: 'no-feed', feedDays: [], families: 0 });
  const prev = ver(7, '2026-12-01', '19.0', V2());
  const s1 = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07'), versions: [prev] });
  const d1 = await decideDay({ ...base, day: '2026-12-08', patch: '19.1', store: s1, buildV2: fail });
  assert.deepEqual([d1.mode, d1.reason, d1.catalogId], ['catalog', 'feed-missing-prev', 7]);
  const s2 = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07') });
  const d2 = await decideDay({ ...base, day: '2026-12-08', patch: '19.1', store: s2, buildV2: fail });
  assert.deepEqual([d2.mode, d2.reason], ['classic', 'no-catalog']);
  const b = builder(OK);
  const s3 = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07'), later: true });
  const d3 = await decideDay({ ...base, day: '2026-12-08', patch: '19.1', store: s3, buildV2: b });
  assert.deepEqual([d3.mode, d3.reason, b.calls.length], ['classic', 'gap-no-catalog', 0]);
});

test('Datenbank weg: Ersatz nur aus Fassung 2 derselben Familie', async () => {
  const store = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07'), versions: [ver(9, '2026-12-07', '19.1', V2()), ver(8, '2026-12-08', '19.1', V1())] });
  let n = 0;
  const orig = store.version;
  store.version = async (...a) => { n++; throw new Error('db down'); };
  const d = await decideDay({ ...base, day: '2026-12-08', patch: '19.1', store, buildV2: builder(OK) });
  assert.deepEqual([d.mode, d.reason, d.catalogId], ['catalog', 'error-prev', 9]);
  store.version = orig;
  assert.equal(n, 1);
});

test('Nach dem Lauf: Bau erst am 3. Familientag, danach eingefroren; Katalog-Tage bauen nicht', async () => {
  const b = builder(OK);
  const s2 = memStore({ days: days('19.1', '2026-12-05', '2026-12-06') });
  assert.equal((await buildAfterLoop({ ...base, day: '2026-12-06', patch: '19.1', decision: { mode: 'classic' }, store: s2, buildV2: b })).reason, 'warmup');
  const s3 = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07') });
  const r3 = await buildAfterLoop({ ...base, day: '2026-12-07', patch: '19.1', decision: { mode: 'catalog', reason: 'warmup-prev' }, store: s3, buildV2: b });
  assert.equal(r3.built, true);
  assert.deepEqual(b.calls.at(-1).days, ['2026-12-05', '2026-12-06', '2026-12-07']);
  assert.equal(s3.inserted[0].scopeKey, '19.1:2026-12-07:r2');
  const again = await buildAfterLoop({ ...base, day: '2026-12-07', patch: '19.1', decision: { mode: 'classic' }, store: s3, buildV2: b });
  assert.equal(again.reason, 'frozen');
  const cat = await buildAfterLoop({ ...base, day: '2026-12-08', patch: '19.1', decision: { mode: 'catalog', reason: 'catalog-day' }, store: s3, buildV2: b });
  assert.equal(cat.reason, 'catalog-day');
  assert.equal(WARMUP_DAYS, 3);
});

test('Fassung 1 bleibt unberuehrt: Fassung-2-Versionen sieht sie nicht', async () => {
  const store = memStore({ days: days('19.1', '2026-12-05', '2026-12-06', '2026-12-07'), versions: [ver(9, '2026-12-07', '19.1', V2())] });
  store.loadFamilies = async () => ({ families: [], totalGames: 0 });
  const d = await decideDay({ ...base, rulesVersion: 1, day: '2026-12-08', patch: '19.1', store });
  assert.notEqual(d.catalogId, 9);
});

test('Katalog-Datei: Fassung 2 mit Modell (Protokoll 4), Fassung 1 bleibt Protokoll 3', () => {
  const cat = V2();
  const decision = { mode: 'catalog', catalogId: 9, hash: catalogHash(cat), set: 19, patch: '19.1c', catalog: cat };
  const body = JSON.parse(JSON.stringify(catalogFileBody({ day: '2026-12-09', decision })));
  assert.deepEqual([body.protocol, body.rulesVersion, body.assignVersion], [4, 2, 1]);
  const want = { set: 19, patch: '19.1c', day: '2026-12-09' };
  const ok = checkCatalogFile(body, want);
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(ok.catalog.model, cat.model);
  const moved = JSON.parse(JSON.stringify(body));
  moved.comps[0].centroids[0][0][1] = 401;
  assert.equal(checkCatalogFile(moved, want).error, 'Pruefsumme passt nicht');
  const { model, ...noModel } = body;
  assert.equal(checkCatalogFile(noModel, want).error, 'Fassung 2 ohne Modell');
  assert.equal(checkCatalogFile({ ...body, assignVersion: 3 }, want).ok, false);
  assert.equal(checkCatalogFile({ ...body, protocol: 3 }, want).ok, false, 'Protokoll 3 nur fuer Fassung 1');
  assert.equal(checkCatalogFile({ ...body, rulesVersion: 7 }, want).ok, false);
  const v1 = V1();
  const b1 = catalogFileBody({ day: '2026-12-09', decision: { ...decision, hash: catalogHash(v1), catalog: v1 } });
  assert.deepEqual([b1.protocol, b1.assignVersion, 'model' in b1], [3, 3, false]);
  assert.equal(checkCatalogFile(b1, want).ok, true);
  assert.equal(checkCatalogFile({ ...b1, protocol: 4 }, want).ok, true);
  // Vortages-Datei der Fassung 2 taugt als Rueckfall.
  const prev = prevDayCatalogFile({ day: '2026-12-10', set: 19, readFile: d => (d === '2026-12-09' ? body : null) });
  assert.deepEqual([prev?.day, prev?.catalogId], ['2026-12-09', 9]);
});

test('Datenbank weg am 9. Familientag: eingefrorene Version gilt weiter (keine Altersgrenze in Fassung 2)', async () => {
  const store = memStore({ days: days('19.1', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'), versions: [ver(9, '2026-12-05', '19.1', V2())] });
  store.version = async () => { throw new Error('db down'); };
  const d = await decideDay({ ...base, day: '2026-12-11', patch: '19.1c', store, buildV2: builder(OK) });
  assert.deepEqual([d.mode, d.reason, d.catalogId], ['catalog', 'error-prev', 9]);
});

test('Vortages-Datei nur derselben Fassung: am Umschalttag nie die Datei der anderen Fassung', () => {
  const v1 = V1();
  const v2 = V2();
  const file = (cat, id) => catalogFileBody({ day: '2026-12-11', decision: { mode: 'catalog', catalogId: id, hash: catalogHash(cat), set: 19, patch: '19.1c', catalog: cat } });
  const only1 = d => (d === '2026-12-11' ? JSON.parse(JSON.stringify(file(v1, 74))) : null);
  assert.equal(prevDayCatalogFile({ day: '2026-12-12', set: 19, readFile: only1, rulesVersion: 2 }), null);
  assert.equal(prevDayCatalogFile({ day: '2026-12-12', set: 19, readFile: only1, rulesVersion: 1 })?.catalogId, 74);
  assert.equal(prevDayCatalogFile({ day: '2026-12-12', set: 19, readFile: only1 })?.catalogId, 74, 'ohne Angabe jede Fassung');
  const fb = catalogDayFallback({ day: '2026-12-12', set: 19, patch: '19.1c', readFile: only1, why: 'test', rulesVersion: 2 });
  assert.equal(fb.decision.mode, 'classic');
  const only2 = d => (d === '2026-12-11' ? JSON.parse(JSON.stringify(file(v2, 90))) : null);
  assert.equal(catalogDayFallback({ day: '2026-12-12', set: 19, patch: '19.1c', readFile: only2, why: 'test', rulesVersion: 2 }).decision.catalogId, 90);
});

test('Vertrag: ein Tag mit zwei Katalogen ist rot (halb nachgezaehlt)', () => {
  const perfect = new Map([['euw1', 5], ['kr', 5]]);
  const ok = evaluateCompCatalogDays({ day: '2026-12-11', metaRows: [{ region: 'euw1', catalog_id: 74 }, { region: 'kr', catalog_id: 74 }], perfectByRegion: perfect });
  assert.equal(ok.status, 'ok');
  const mixed = evaluateCompCatalogDays({ day: '2026-12-11', metaRows: [{ region: 'euw1', catalog_id: 74 }, { region: 'kr', catalog_id: 90 }], perfectByRegion: perfect });
  assert.equal(mixed.status, 'broken');
  assert.match(mixed.detail, /2 Katalogen gezaehlt \(74, 90\)/);
});

/**
 * Tagesentscheid und Versionen des Comp-Katalogs (comp-catalog-day.mjs) gegen
 * einen Store im Speicher.
 *
 * Lauf: npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideDay, buildAfterLoop, catalogDayRule, catalogFileBody, checkCatalogFile, catalogCollectOn, WARMUP_DAYS,
  resolveCatalogDay, nextDeferral, prevDayCatalogFile, catalogDayFallback,
  DECIDE_RETRY_BUDGET_MS, DEFER_COUNT_GAP_MS, DEFER_MAX, DEFER_EXIT_CODE, PREV_FILE_MAX_AGE_DAYS,
} from './comp-catalog-day.mjs';
import { aliasMap, catalogHash, CATALOG_RULES } from '../../app/lib/tft-comp-catalog.mjs';
import { familiesFromInputRows, patchFamily } from './comp-catalog-store.mjs';

const isUnit = () => true;
const fam = (key, games, ids) => ({ fam: key, games, sumPlacement: games * 4, units: Object.fromEntries(ids.map(id => [id, { g: games, s3: 0 }])), top4ByLevel: { 8: Math.round(games / 2) } });
const FAMS = [fam('T__a', 5000, ['a', 'b', 'c', 'd']), fam('U__e', 4000, ['e', 'f', 'g', 'h'])];

function memStore({ days = [], versions = [], families = FAMS, later = false, fail = false, failLoad = false, used = [] } = {}) {
  const st = { inserted: [], versions: [...versions] };
  const guard = () => { if (fail) throw new Error('db down'); };
  st.patchDays = async (set, family) => { guard(); return days.filter(d => patchFamily(d.patch) === family); };
  st.hasLaterDay = async () => { guard(); return later; };
  st.dayPatch = async () => null;
  st.loadFamilies = async () => {
    guard();
    if (failLoad) throw new Error('canceling statement due to statement timeout');
    return { families, totalGames: families.reduce((s, f) => s + f.games, 0) };
  };
  st.usedComps = async () => { guard(); return used; };
  st.version = async (set, family, day) => st.versions.find(v => v.family === family && v.day === day && v.scope === 'day') ?? null;
  st.latestVersion = async (set, { family = null, beforeDay, inclusive = false }) => st.versions
    .filter(v => (!family || v.family === family) && (inclusive ? v.day <= beforeDay : v.day < beforeDay))
    .sort((x, y) => (x.day < y.day ? 1 : -1))[0] ?? null;
  st.insertVersion = async ({ family, day, catalog }) => {
    const v = { catalogId: 100 + st.versions.length, hash: catalogHash(catalog), day, family, scope: 'day', catalog };
    st.versions.push(v);
    st.inserted.push(v);
    return v;
  };
  return st;
}
const days185 = n => Array.from({ length: n }, (_, i) => ({ day: `2026-10-${21 + i}`, patch: '18.5' }));

test('Schalter aus und Anlauftage: klassisch', async () => {
  assert.equal((await decideDay({ day: '2026-10-25', set: 18, patch: '18.5', switchOn: false, store: memStore({ days: days185(4) }), isUnit })).reason, 'switch-off');
  const d = await decideDay({ day: '2026-10-23', set: 18, patch: '18.5', switchOn: true, store: memStore({ days: days185(2) }), isUnit });
  assert.deepEqual([d.mode, d.reason], ['classic', 'warmup']);
  assert.equal(WARMUP_DAYS, 3);
});

test('Schalter je Patch: COLLECT=1 immer, FROM_PATCH ab der Familie, ungueltig/leer aus', () => {
  const on = (env, patch) => catalogCollectOn({ ...env, patch });
  assert.deepEqual(on({ collect: '1' }, null), { on: true, reason: 'collect' });
  assert.deepEqual(on({ collect: '1', fromPatch: '19.1' }, '18.4'), { on: true, reason: 'collect' });
  assert.deepEqual(on({}, '18.5'), { on: false, reason: 'switch-off' });
  assert.deepEqual(on({ collect: '0', fromPatch: '  ' }, '18.5'), { on: false, reason: 'switch-off' });
  const from = { fromPatch: '18.5' };
  assert.deepEqual(on(from, '18.4'), { on: false, reason: 'before-from-patch' });
  assert.deepEqual(on(from, '18.3b'), { on: false, reason: 'before-from-patch' });
  assert.deepEqual(on(from, '18.5'), { on: true, reason: 'from-patch' });
  assert.deepEqual(on(from, '18.5b'), { on: true, reason: 'from-patch' });
  assert.deepEqual(on(from, '18.10'), { on: true, reason: 'from-patch' });
  assert.deepEqual(on(from, '19.1'), { on: true, reason: 'from-patch' });
  assert.deepEqual(on({ fromPatch: '18.10' }, '18.9'), { on: false, reason: 'before-from-patch' });
  assert.deepEqual(on(from, null), { on: false, reason: 'no-patch' });
  for (const bad of ['24.10.2026', '2026-10-24', '18', '18.5b', 'v18.5']) {
    assert.deepEqual(on({ fromPatch: bad }, '18.5'), { on: false, reason: 'from-patch-invalid' }, bad);
  }
});

// User 02.12.2026: neue Patches ohne ungenaue Anlauftage.
const prevPatch = (extra = {}) => ver(40, '2026-10-20', { family: '18.4', patch: '18.4', ...extra });
const decide18_5 = (day, store) => decideDay({ day, set: 18, patch: '18.5', switchOn: true, store, isUnit, log: () => {} });

test('Anlauftag: Katalog der vorigen Patch-Familie, in jeder der drei Nacht dieselbe Version', async () => {
  for (const n of [0, 1, 2]) {
    const store = memStore({ days: days185(n), versions: [prevPatch(), ver(41, '2026-10-21'), ver(42, '2026-10-22')] });
    const d = await decide18_5(`2026-10-${21 + n}`, store);
    assert.deepEqual([d.mode, d.reason, d.catalogId, d.hash], ['catalog', 'warmup-prev', 40, 'h40'], `Tag ${n + 1}`);
    assert.equal(store.inserted.length, 0);
  }
});

test('Anlauftag ohne brauchbare vorige Version (Set-Start, andere Regeln, Patch-Version, leer) → klassisch', async () => {
  const cases = {
    'erster Patch des Sets': [],
    'andere Regeln': [prevPatch({ catalog: { version: 'alt', comps: [{ key: 'T__a' }] } })],
    'Patch-Version': [prevPatch({ scope: 'patch' })],
    'ohne Comps': [prevPatch({ catalog: { version: CATALOG_RULES.version, comps: [] } })],
    'gleiche Familie': [prevPatch({ family: '18.5', patch: '18.5' })],
  };
  for (const [name, versions] of Object.entries(cases)) {
    const d = await decide18_5('2026-10-22', memStore({ days: days185(1), versions }));
    assert.deepEqual([d.mode, d.reason], ['classic', 'warmup'], name);
  }
  assert.equal((await decide18_5('2026-10-22', memStore({ days: days185(1), versions: [prevPatch()], fail: true }))).mode, 'classic');
});

test('catalogDayRule: dieselbe Regel fuer Treiber und Vertrag', () => {
  const prev = { scope: 'day', family: '18.4', rulesVersion: CATALOG_RULES.version };
  assert.equal(catalogDayRule({ family: '18.5', priorDays: WARMUP_DAYS }), 'catalog');
  assert.equal(catalogDayRule({ family: '18.5', priorDays: 0, prev }), 'warmup-prev');
  assert.equal(catalogDayRule({ family: '18.5', priorDays: 2 }), 'warmup');
  assert.equal(catalogDayRule({ family: '18.4', priorDays: 2, prev }), 'warmup');
});

test('Nach einem Anlauftag entsteht der neue Katalog und traegt die Namen des alten weiter', async () => {
  const used = [
    { key: 'Q__x', core: ['x', 'y', 'z', 'w'], reroll: ['x'], carries: ['x'], targetLevel: 7 },
    { key: 'R__a', core: ['a', 'b', 'c', 'x'], reroll: [], carries: ['a'], targetLevel: 8 },
  ];
  const store = memStore({ days: days185(2), used });
  const r = await buildAfterLoop({ day: '2026-10-22', set: 18, patch: '18.5', decision: { mode: 'catalog', reason: 'warmup-prev' }, store, isUnit });
  assert.equal(r.built, true);
  const alias = aliasMap(store.inserted[0].catalog);
  assert.equal(alias.get('Q__x'), 'Q__x', 'ohne Wirt: eigene Comp');
  assert.equal(alias.get('R__a'), 'T__a', 'Core passt: zur neuen Comp');
  assert.equal(alias.get('T__a'), 'T__a');
  // Erster Katalog-Tag danach: eingefroren, Namen bleiben.
  const s2 = memStore({ days: days185(3), versions: store.versions, used });
  const d = await decide18_5('2026-10-24', s2);
  assert.equal(d.mode, 'catalog');
  assert.equal(aliasMap(d.catalog).get('Q__x'), 'Q__x');
  assert.equal(aliasMap(d.catalog).get('R__a'), 'T__a');
});

test('Klassischer Zwischentag nach dem Anlauf: Comps bleiben eingefroren', async () => {
  const first = memStore({ days: days185(3) });
  await buildAfterLoop({ day: '2026-10-23', set: 18, patch: '18.5', decision: null, store: first, isUnit });
  const only = [FAMS[0], fam('V__i', 3000, ['i', 'j', 'k', 'l'])]; // U__e faellt aus den Daten
  const used = first.versions[0].catalog.comps;
  const s2 = memStore({ days: days185(4), versions: first.versions, families: only, used });
  const r = await buildAfterLoop({ day: '2026-10-24', set: 18, patch: '18.5', decision: { mode: 'classic' }, store: s2, isUnit });
  assert.equal(r.built, true);
  assert.deepEqual(s2.inserted[0].catalog.comps.map(c => c.key).sort(), ['T__a', 'U__e', 'V__i']);
});

test('Katalog-Tag: eingefroren aus der neuesten Version, unveraendert → alte Kennung', async () => {
  const store = memStore({ days: days185(3) });
  const first = await buildAfterLoop({ day: '2026-10-23', set: 18, patch: '18.5', decision: { mode: 'classic' }, store, isUnit });
  assert.equal(first.built, true);
  const d = await decideDay({ day: '2026-10-24', set: 18, patch: '18.5', switchOn: true, store, isUnit });
  assert.equal(d.mode, 'catalog');
  assert.equal(d.catalogId, first.catalogId, 'gleiche Daten → keine neue Version');
  assert.equal(store.inserted.length, 1);
  // Neue Familie am naechsten Tag → neue Version, alte Comps bleiben.
  const store2 = memStore({ days: days185(4), versions: store.versions, families: [...FAMS, fam('V__i', 3000, ['i', 'j', 'k', 'l'])] });
  const d2 = await decideDay({ day: '2026-10-25', set: 18, patch: '18.5', switchOn: true, store: store2, isUnit });
  assert.equal(d2.mode, 'catalog');
  assert.notEqual(d2.catalogId, first.catalogId);
  assert.deepEqual(d2.catalog.comps.map(c => c.key).sort(), ['T__a', 'U__e', 'V__i']);
});

test('B-Patch zaehlt zur Familie: 18.5 + 18.5b erreichen gemeinsam die Anlauftage', async () => {
  const days = [{ day: '2026-10-21', patch: '18.5' }, { day: '2026-10-22', patch: '18.5' }, { day: '2026-10-23', patch: '18.5b' }];
  const store = memStore({ days });
  await buildAfterLoop({ day: '2026-10-23', set: 18, patch: '18.5b', decision: { mode: 'classic' }, store, isUnit });
  const d = await decideDay({ day: '2026-10-24', set: 18, patch: '18.5b', switchOn: true, store, isUnit });
  assert.equal(d.mode, 'catalog');
});

test('Nachholtag: nie neue Version, nur vorhandene mit Tag ≤ D', async () => {
  const none = await decideDay({ day: '2026-10-25', set: 18, patch: '18.5', switchOn: true, store: memStore({ days: days185(6), later: true }), isUnit });
  assert.deepEqual([none.mode, none.reason], ['classic', 'gap-no-catalog']);
  const store = memStore({ days: days185(6), later: true });
  store.versions.push({ catalogId: 7, hash: 'h', day: '2026-10-24', family: '18.5', scope: 'day', catalog: { version: CATALOG_RULES.version, comps: [{ key: 'T__a' }] } });
  const d = await decideDay({ day: '2026-10-25', set: 18, patch: '18.5', switchOn: true, store, isUnit });
  assert.deepEqual([d.mode, d.catalogId], ['catalog', 7]);
  assert.equal(store.inserted.length, 0);
  assert.equal((await buildAfterLoop({ day: '2026-10-25', set: 18, patch: '18.5', decision: { mode: 'classic' }, store, isUnit })).reason, 'not-newest');
});

test('Fehler im Store → klassisch, nie Abbruch', async () => {
  const d = await decideDay({ day: '2026-10-25', set: 18, patch: '18.5', switchOn: true, store: memStore({ fail: true }), isUnit });
  assert.deepEqual([d.mode, d.reason], ['classic', 'error']);
});

// Ersatz nach Fehler (12.11.2026): Morgen-Entscheid lief 10./11.11. ins Zeitlimit.
const ver = (catalogId, day, extra = {}) => ({
  catalogId, hash: `h${catalogId}`, day, family: '18.5', scope: 'day',
  catalog: { version: CATALOG_RULES.version, comps: [{ key: 'T__a' }] }, ...extra,
});
const decide27 = store => decideDay({ day: '2026-10-27', set: 18, patch: '18.5', switchOn: true, store, isUnit, log: () => {} });

test('Fehler nach dem Anlauf → juengste Tages-Version der Familie (error-prev), keine neue Version', async () => {
  const store = memStore({ days: days185(6), failLoad: true, versions: [ver(8, '2026-10-25'), ver(9, '2026-10-26')] });
  const d = await decide27(store);
  assert.deepEqual([d.mode, d.reason, d.catalogId, d.hash], ['catalog', 'error-prev', 9, 'h9']);
  assert.equal(d.catalog.comps.length, 1);
  assert.equal(store.inserted.length, 0);
  // Am Ersatztag kein Neubau nach dem Lauf (wie an jedem Katalog-Tag).
  assert.equal((await buildAfterLoop({ day: '2026-10-27', set: 18, patch: '18.5', decision: d, store, isUnit })).reason, 'catalog-day');
});

test('Fehler vor dem Anlauf-Check → klassisch, auch wenn eine Version da ist', async () => {
  const d = await decide27(memStore({ days: days185(6), fail: true, versions: [ver(9, '2026-10-26')] }));
  assert.deepEqual([d.mode, d.reason], ['classic', 'error']);
});

test('Ersatz nur mit passender Version: zu alt, andere Regeln, Patch-Version, andere Familie → klassisch', async () => {
  const cases = {
    'zu alt (D-4)': ver(9, '2026-10-23'),
    'andere Regeln': ver(9, '2026-10-26', { catalog: { version: 'alt', comps: [{ key: 'T__a' }] } }),
    'Patch-Version': ver(9, '2026-10-26', { scope: 'patch' }),
    'ohne Comps': ver(9, '2026-10-26', { catalog: { version: CATALOG_RULES.version, comps: [] } }),
    'andere Familie': ver(9, '2026-10-26', { family: '18.4' }),
  };
  for (const [name, v] of Object.entries(cases)) {
    const d = await decide27(memStore({ days: days185(6), failLoad: true, versions: [v] }));
    assert.deepEqual([d.mode, d.reason], ['classic', 'error'], name);
  }
  const edge = await decide27(memStore({ days: days185(6), failLoad: true, versions: [ver(9, '2026-10-24')] }));
  assert.deepEqual([edge.mode, edge.catalogId], ['catalog', 9], 'genau D-3 gilt noch');
});

test('Ersatz: Version fuer Tag D selbst hat Vorrang; pg-Date wird als lokaler Tag gelesen', async () => {
  const store = memStore({ days: days185(6), versions: [ver(9, '2026-10-26'), ver(10, '2026-10-27')] });
  store.version = async () => { throw new Error('Connection terminated unexpectedly'); };
  const d = await decide27(store);
  assert.deepEqual([d.mode, d.reason, d.catalogId], ['catalog', 'error-prev', 10]);
  // Echter Store: pg liefert `day` als Date um lokale Mitternacht (Filter macht dort die DB).
  const s2 = memStore({ days: days185(6), failLoad: true });
  s2.latestVersion = async () => ver(9, new Date(2026, 9, 26));
  const asDate = await decide27(s2);
  assert.deepEqual([asDate.mode, asDate.catalogId], ['catalog', 9]);
  s2.latestVersion = async () => ver(9, new Date(2026, 9, 23));
  assert.equal((await decide27(s2)).mode, 'classic', 'Date-Tag D-4 ist zu alt');
});

test('Ersatz-Suche selbst scheitert → klassisch, nie Abbruch', async () => {
  const store = memStore({ days: days185(6), failLoad: true, versions: [ver(9, '2026-10-26')] });
  let calls = 0;
  const orig = store.latestVersion;
  store.latestVersion = async (...a) => { calls++; if (calls > 1) throw new Error('db down'); return orig(...a); };
  const d = await decide27(store);
  assert.deepEqual([d.mode, d.reason], ['classic', 'error']);
});

test('Nach dem Lauf: nur an klassischen Tagen, unveraendert keine neue Version', async () => {
  const store = memStore({ days: days185(2) });
  assert.equal((await buildAfterLoop({ day: '2026-10-22', set: 18, patch: '18.5', decision: { mode: 'catalog' }, store, isUnit })).reason, 'catalog-day');
  assert.equal((await buildAfterLoop({ day: '2026-10-22', set: 18, patch: '18.5', decision: null, store, isUnit })).built, true);
  assert.equal((await buildAfterLoop({ day: '2026-10-22', set: 18, patch: '18.5', decision: null, store, isUnit })).reason, 'exists');
  const s2 = memStore({ days: days185(3), versions: store.versions });
  assert.equal((await buildAfterLoop({ day: '2026-10-23', set: 18, patch: '18.5', decision: null, store: s2, isUnit })).reason, 'unchanged');
});

test('Katalog-Datei: passende Datei ok, jede Abweichung abgelehnt', () => {
  const catalog = { version: CATALOG_RULES.version, comps: [{ key: 'T__a', core: ['a', 'b', 'c', 'd'], reroll: [], carries: ['a'], targetLevel: 8, members: ['T__a'], adopted: [], games: 5 }] };
  const decision = { mode: 'catalog', set: 18, patch: '18.5', catalogId: 12, hash: catalogHash(catalog), catalog };
  const body = JSON.parse(JSON.stringify(catalogFileBody({ day: '2026-10-24', decision })));
  const want = { set: 18, patch: '18.5', day: '2026-10-24' };
  assert.equal(checkCatalogFile(body, want).ok, true);
  assert.equal(checkCatalogFile(body, { ...want, day: '2026-10-25' }).ok, false);
  assert.equal(checkCatalogFile(body, { ...want, patch: '18.5b' }).ok, false);
  assert.equal(checkCatalogFile({ ...body, hash: 'x' }, want).ok, false);
  assert.equal(checkCatalogFile({ ...body, protocol: 1 }, want).ok, false);
  assert.equal(checkCatalogFile({ ...body, assignVersion: 1 }, want).ok, false);
  assert.equal(checkCatalogFile({ ...body, assignVersion: undefined }, want).ok, false);
  assert.equal(checkCatalogFile({ ...body, rulesVersion: 99 }, want).ok, false);
  assert.equal(checkCatalogFile(null, want).ok, false);
});

test('Eingabe-Zeilen: Schatten und klassische Cluster zur selben Familie zusammengelegt', () => {
  const fams = familiesFromInputRows([
    { key: 'T__a', games: '10', sum_placement: '40', units: { a: [10, 2] }, top4_by_level: { 8: 4 } },
    { key: 'T@3_a~aug', games: 5, sum_placement: 20, units: { a: [5, 1], b: [3, 0] }, top4_by_level: {} },
  ]);
  assert.deepEqual(fams, [{ fam: 'T__a', games: 15, sumPlacement: 60, units: { a: { g: 15, s3: 3 }, b: { g: 3, s3: 0 } }, top4ByLevel: { 8: 4 } }]);
});

// ── Tagesentscheid im Treiber (resolveCatalogDay, Vorfall 09.12.2026) ────────
const RC_CAT = { version: CATALOG_RULES.version, comps: [{ key: 'T__a', core: ['a', 'b', 'c', 'd'], reroll: [], carries: ['a'], targetLevel: 8, members: ['T__a'], adopted: [], games: 5 }] };
const RC_HASH = catalogHash(RC_CAT);
const rcBody = (day, { set = 19, patch = '19.1', catalogId = 71, catalog = RC_CAT } = {}) => JSON.parse(JSON.stringify(
  catalogFileBody({ day, decision: { mode: 'catalog', set, patch, catalogId, hash: catalogHash(catalog), catalog } })));
const T0 = Date.parse('2026-12-09T06:00:00Z');

// Uhr, Schlaf und Datenbank zum Mitschreiben. dbFails: so viele Aufrufe werfen.
function rcEnv({ files = {}, dbFails = Infinity, decision = null, byId = null, decideSeq = null } = {}) {
  const calls = { decide: 0, loadById: 0, sleep: 0 };
  let clock = T0;
  const env = {
    calls,
    now: () => clock,
    sleep: async ms => { calls.sleep++; clock += ms; },
    readFile: d => files[d] ?? null,
    loadById: async () => {
      calls.loadById++;
      if (calls.loadById <= dbFails) throw new Error('Connection terminated unexpectedly');
      return byId;
    },
    decide: async () => {
      calls.decide++;
      if (decideSeq) return decideSeq[Math.min(calls.decide, decideSeq.length) - 1];
      if (calls.decide <= dbFails) throw new Error('connect ETIMEDOUT');
      return decision;
    },
    warnings: [],
  };
  env.warn = m => env.warnings.push(m);
  return env;
}
const run = (env, o) => resolveCatalogDay({ day: '2026-12-08', set: 19, patch: '19.1', ...env, ...o });
const cursorCat = { mode: 'catalog', reason: 'catalog-day', catalogId: 71, hash: RC_HASH, set: 19, patch: '19.1' };

test('resolveCatalogDay: Cursor-Katalog + gueltige Datei → ohne Datenbank (der Fall vom 09.12.)', async () => {
  const env = rcEnv({ files: { '2026-12-08': rcBody('2026-12-08') } });
  const r = await run(env, { cursorDecision: cursorCat });
  assert.equal(r.kind, 'use');
  assert.deepEqual([r.decision.mode, r.decision.catalogId, r.save], ['catalog', 71, false]);
  assert.equal(r.catalog.comps.length, 1);
  assert.deepEqual([env.calls.loadById, env.calls.decide, env.calls.sleep], [0, 0, 0]);
});

test('resolveCatalogDay: Datei fehlt, Datenbank kurz weg → Wiederholung, dann Katalog aus der Datenbank', async () => {
  const env = rcEnv({ dbFails: 2, byId: { hash: RC_HASH, catalog: RC_CAT } });
  const r = await run(env, { cursorDecision: cursorCat });
  assert.deepEqual([r.kind, r.decision.mode, r.decision.catalogId], ['use', 'catalog', 71]);
  assert.deepEqual([env.calls.loadById, env.calls.sleep], [3, 2]);
  assert.equal(env.warnings.length, 2);
});

test('resolveCatalogDay: Datenbank bleibt weg → nach 15 min zurueckstellen, nie klassisch, nichts gespeichert', async () => {
  const env = rcEnv();
  const r = await run(env, { cursorDecision: cursorCat });
  assert.equal(r.kind, 'defer');
  assert.deepEqual([r.deferral.count, r.deferral.lastAt], [1, new Date(T0 + 15 * 60_000).toISOString()]);
  assert.ok(env.now() - T0 <= DECIDE_RETRY_BUDGET_MS, 'kein neuer Versuch nach der Frist');
  assert.equal(env.calls.loadById, 16);
  // Ohne Cursor-Entscheid genauso: decideDay meldet 'error' oder wirft.
  const env2 = rcEnv({ decideSeq: [{ mode: 'classic', reason: 'error', set: 19, patch: '19.1' }] });
  const r2 = await run(env2, {});
  assert.equal(r2.kind, 'defer');
  assert.ok(env2.calls.decide > 1);
});

test('resolveCatalogDay: ohne Cursor-Entscheid erst Fehler, dann Katalog → gespeichert; error-prev zaehlt als Entscheid', async () => {
  const cat = { mode: 'catalog', reason: 'catalog-day', catalogId: 72, hash: RC_HASH, catalog: RC_CAT, set: 19, patch: '19.1' };
  const env = rcEnv({ decideSeq: [{ mode: 'classic', reason: 'error' }, cat] });
  const r = await run(env, {});
  assert.deepEqual([r.kind, r.decision.mode, r.decision.catalogId, r.save], ['use', 'catalog', 72, true]);
  assert.equal(env.calls.sleep, 1);
  const prev = { ...cat, reason: 'error-prev', catalogId: 70 };
  const r2 = await run(rcEnv({ decideSeq: [prev] }), {});
  assert.deepEqual([r2.decision.reason, r2.decision.catalogId, r2.save], ['error-prev', 70, true]);
  const warm = await run(rcEnv({ decideSeq: [{ mode: 'classic', reason: 'warmup', set: 19, patch: '19.1' }] }), {});
  assert.deepEqual([warm.decision.mode, warm.decision.reason, warm.save], ['classic', 'warmup', true]);
});

test('nextDeferral: zaehlt nur mit mindestens 60 min Abstand (catchup startet sofort nach)', () => {
  const a = nextDeferral(null, { now: T0, reason: 'x' });
  assert.equal(a.count, 1);
  const b = nextDeferral(a, { now: T0 + 20 * 60_000, reason: 'x' });
  assert.deepEqual([b.count, b.lastAt], [1, a.lastAt]);
  const c = nextDeferral(b, { now: T0 + DEFER_COUNT_GAP_MS, reason: 'y' });
  assert.deepEqual([c.count, c.reason], [2, 'y']);
  assert.equal(nextDeferral({ count: 2, lastAt: 'kaputt' }, { now: T0, reason: 'x' }).count, 3);
});

test('resolveCatalogDay: nach 3 Zurueckstellungen die neueste gueltige Vortages-Datei, gespeichert', async () => {
  const files = {
    '2026-12-07': rcBody('2026-12-07', { catalogId: 71 }),
    '2026-12-06': rcBody('2026-12-06', { catalogId: 70 }),
  };
  const env = rcEnv({ files });
  const r = await run(env, { deferral: { count: DEFER_MAX, lastAt: new Date(T0).toISOString(), reason: 'x' } });
  assert.deepEqual([r.kind, r.decision.mode, r.decision.reason, r.decision.catalogId, r.decision.patch, r.save],
    ['use', 'catalog', 'deferred-prev-file', 71, '19.1', true]);
  assert.equal(r.catalog.comps.length, 1);
  assert.ok(env.warnings.some(m => /Datei vom 2026-12-07/.test(m)));
});

test('Vortages-Datei: anderes Set, kaputte Pruefsumme, zu alt oder fremde Regeln zaehlen nicht → klassisch', async () => {
  const bad = { ...rcBody('2026-12-07'), hash: 'x' };
  const files = {
    '2026-12-07': bad,
    '2026-12-06': rcBody('2026-12-06', { set: 18, patch: '18.5' }),
    '2026-12-05': { ...rcBody('2026-12-05'), rulesVersion: 99 },
    '2026-12-04': rcBody('2026-12-04'), // 4 Tage alt
  };
  assert.equal(prevDayCatalogFile({ day: '2026-12-08', set: 19, readFile: d => files[d] }), null);
  const r = await run(rcEnv({ files }), { deferral: { count: 3, lastAt: new Date(T0).toISOString(), reason: 'x' } });
  assert.deepEqual([r.decision.mode, r.decision.reason, r.save], ['classic', 'deferred-max', true]);
  // Lesefehler einer Datei = keine Datei
  assert.equal(prevDayCatalogFile({ day: '2026-12-08', set: 19, readFile: () => { throw new Error('EACCES'); } }), null);
  assert.equal(PREV_FILE_MAX_AGE_DAYS, 3);
});

test('resolveCatalogDay: dauerhafte Fehler sofort klassisch und nicht gespeichert', async () => {
  const gone = await run(rcEnv({ dbFails: 0, byId: null }), { cursorDecision: cursorCat });
  assert.deepEqual([gone.decision.mode, gone.decision.reason, gone.save], ['classic', 'cursor-catalog-missing', false]);
  const other = await run(rcEnv({ dbFails: 0, byId: { hash: 'anders', catalog: RC_CAT } }), { cursorDecision: cursorCat });
  assert.equal(other.decision.reason, 'cursor-catalog-missing');
  const oldRules = { ...RC_CAT, version: 'alt' };
  const rules = await run(rcEnv({ dbFails: 0, byId: { hash: RC_HASH, catalog: oldRules } }), { cursorDecision: cursorCat });
  assert.deepEqual([rules.decision.reason, rules.save], ['rules-changed', false]);
});

test('resolveCatalogDay: Patch-Name in derselben Familie umbenannt → Katalog bleibt, mit neuem Namen gespeichert', async () => {
  const env = rcEnv({ files: { '2026-12-08': rcBody('2026-12-08') } });
  const r = await run(env, { patch: '19.1b', cursorDecision: cursorCat });
  assert.deepEqual([r.decision.mode, r.decision.catalogId, r.decision.patch, r.save], ['catalog', 71, '19.1b', true]);
  assert.equal(env.calls.loadById, 0, 'alte Datei (19.1) reicht als Quelle');
  const fam = await run(rcEnv(), { patch: '19.2', cursorDecision: cursorCat });
  assert.deepEqual([fam.decision.mode, fam.decision.reason, fam.save], ['classic', 'label-changed', false]);
  const cls = await run(rcEnv(), { cursorDecision: { mode: 'classic', reason: 'warmup', set: 19, patch: '19.1' } });
  assert.deepEqual([cls.decision.mode, cls.decision.reason, cls.save], ['classic', 'warmup', false]);
});

test('resolveCatalogDay: Datei 3-mal von den Sammlern abgelehnt → klassisch, gespeichert', async () => {
  const env = rcEnv({ files: { '2026-12-08': rcBody('2026-12-08') } });
  const r = await run(env, { cursorDecision: cursorCat, deferral: { count: 3, lastAt: new Date(T0).toISOString(), reason: 'catalog-rejected' } });
  assert.deepEqual([r.decision.mode, r.decision.reason, r.save], ['classic', 'catalog-rejected', true]);
  const two = await run(rcEnv({ files: { '2026-12-08': rcBody('2026-12-08') } }),
    { cursorDecision: cursorCat, deferral: { count: 2, lastAt: new Date(T0).toISOString(), reason: 'catalog-rejected' } });
  assert.equal(two.decision.mode, 'catalog');
});

test('catalogDayFallback: auch direkt aufrufbar (Zaehler nicht speicherbar)', () => {
  const r = catalogDayFallback({ day: '2026-12-08', set: 19, patch: '19.1', readFile: d => (d === '2026-12-06' ? rcBody(d, { catalogId: 70 }) : null), why: 'x' });
  assert.deepEqual([r.decision.reason, r.decision.catalogId], ['deferred-prev-file', 70]);
  assert.equal(DEFER_EXIT_CODE, 75);
});

test('resolveCatalogDay: lokale Datei mit anderer Katalog-Nummer zaehlt nicht → Datenbank', async () => {
  const env = rcEnv({ files: { '2026-12-08': rcBody('2026-12-08', { catalogId: 70 }) }, dbFails: 0, byId: { hash: RC_HASH, catalog: RC_CAT } });
  const r = await run(env, { cursorDecision: cursorCat });
  assert.deepEqual([r.decision.mode, r.decision.catalogId], ['catalog', 71]);
  assert.equal(env.calls.loadById, 1);
});

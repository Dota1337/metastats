// Adress-Kennung einer Katalog-Comp (compLinkOf, Plan 03.12.2026 Punkt 2):
// label nur, wenn es im Fenster auf genau diese Comp zurueckfuehrt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCompCatalog, compLinkOf } from './tft-comp-catalog-resolver.ts';

const COMP = 'DA_Pentakill19__DA_Locke19';
const KAYLE = 'DA_Pentakill19__DA_Kayle19';
const comp = (key, label) => ({ key, core: [], reroll: [], carries: [], targetLevel: null, members: [key], adopted: [], games: 1, label });
const view = (label, lookup) => ({
  id: 'v1',
  lookup: new Map(lookup),
  comps: new Map([[COMP, comp(COMP, label)], ['DA_Bodyguard19__DA_Yuumi19', comp('DA_Bodyguard19__DA_Yuumi19', null)]]),
  parts: new Map(),
  partOf: new Map(),
});

test('compLinkOf: label, wenn es auf dieselbe Comp zurueckfuehrt', () => {
  const v = view(KAYLE, [[COMP, COMP], [KAYLE, COMP]]);
  assert.equal(compLinkOf(v, COMP), KAYLE);
});

test('compLinkOf: ohne label, mit fremdem oder unbekanntem label der Name', () => {
  assert.equal(compLinkOf(view(null, [[COMP, COMP]]), COMP), COMP);
  assert.equal(compLinkOf(view(KAYLE, [[COMP, COMP], [KAYLE, 'DA_Other19__DA_X19']]), COMP), COMP, 'label gehoert zu einer anderen Comp');
  assert.equal(compLinkOf(view(KAYLE, [[COMP, COMP]]), COMP), COMP, 'label im Fenster unbekannt');
  assert.equal(compLinkOf(view(KAYLE, [[COMP, COMP]]), 'DA_Bodyguard19__DA_Yuumi19'), 'DA_Bodyguard19__DA_Yuumi19');
});

test('compLinkOf: kein Tausch einer lesbaren Adresse gegen eine technische', () => {
  const YONE = 'DA_TrueDamage19__DA_Yone19';
  const AKALI = 'DA_TrueDamage19__DA_Akali_TrueDamage19';
  const table = { currentSet: 19, sets: { 19: {
    traits: { DA_TrueDamage19: 'True Damage', DA_Pentakill19: 'Pentakill' },
    units: { DA_Yone19: 'Yone', DA_Akali19: 'Akali', DA_Akali_TrueDamage19: 'Akali', DA_Locke19: 'Locke', DA_Kayle19: 'Kayle' },
  } } };
  const v = {
    id: 'v1',
    lookup: new Map([[YONE, YONE], [AKALI, YONE], [COMP, COMP], [KAYLE, COMP]]),
    comps: new Map([[YONE, comp(YONE, AKALI)], [COMP, comp(COMP, KAYLE)]]),
    parts: new Map(),
    partOf: new Map(),
  };
  assert.equal(compLinkOf(v, YONE, table), YONE, 'Akali hat keinen eindeutigen lesbaren Namen');
  assert.equal(compLinkOf(v, COMP, table), KAYLE, 'lesbar → lesbar wechselt');
});

test('applyCompCatalog: Zeilen tragen compLink, ohne Katalog fallen beide Felder weg', () => {
  const v = view(KAYLE, [[COMP, COMP], [KAYLE, COMP]]);
  const [row, orphan] = applyCompCatalog([
    { slug: 'DA_Pentakill19@3_DA_Kayle19' },
    { slug: 'DA_Sniper19@2_DA_Zz19' },
  ], v);
  assert.equal(row.compKey, COMP);
  assert.equal(row.compLink, KAYLE);
  assert.equal(orphan.compKey, null);
  assert.equal('compLink' in orphan, false);
  const [plain] = applyCompCatalog([{ ...row }], null);
  assert.equal('compKey' in plain, false);
  assert.equal('compLink' in plain, false);
});

// ── Letzte gute Sicht, gemerkte Zuordnung, Gruende (10.12.2026) ──────────────
// Warum: am 09.12. scheiterten Katalog (253×) und Zuordnung bei langsamer
// Datenbank; jede Detailseite rechnete dann 20 s live und endete oft als
// Fehlerseite. Wer hier eine alte Sicht an den Herausgeber gibt, backt einen
// alten Stand in den Vorrat; wer „Set ohne Katalog" als Fehler wertet, haelt
// am Set-Start jede Antwort nur 10 s.
import {
  catalogViewCache, catalogFallbackReason, detailCatalogOf, listPayloadForState, mergeRowsMemory, LAST_GOOD_MS,
  manifestMergeRows,
} from './tft-comp-catalog-resolver.ts';

const goodView = (id = 'A:1|m1-x', extra = {}) => ({
  id, lookup: new Map([[KAYLE, COMP], [COMP, COMP], ['DA_Bodyguard19__DA_Yuumi19', 'DA_Bodyguard19__DA_Yuumi19']]),
  comps: new Map(), parts: new Map(), partOf: new Map(), ...extra,
});
const fakeClock = (start = 5_000_000) => { let t = start; return { now: () => t, add: ms => { t += ms; } }; };
const boom = async () => { throw new Error('Zeitlimit'); };
const withEnv = async (name, value, fn) => {
  const old = process.env[name];
  process.env[name] = value;
  try { return await fn(); } finally { if (old === undefined) delete process.env[name]; else process.env[name] = old; }
};

test('letzte gute Sicht: Fehler → Kopie der alten Sicht mit Alter, auch fuer die naechste Anfrage', async () => {
  const c = fakeClock();
  const warns = [];
  const get = catalogViewCache({ now: c.now, warn: m => warns.push(m) });
  const v = goodView();
  assert.deepEqual(await get('k', async () => v, false), { view: v, failed: false });
  c.add(11 * 60_000);
  const s1 = await get('k', boom, false);
  assert.equal(s1.failed, false);
  assert.equal(s1.view.id, v.id);
  assert.equal(s1.view.lastGoodAgeMs, 11 * 60_000);
  assert.equal('lastGoodAgeMs' in v, false, 'die geteilte Sicht bleibt unveraendert');
  c.add(30_000);
  let called = false;
  const s2 = await get('k', async () => { called = true; return v; }, false);
  assert.equal(called, false, 'Fehler 60 s gemerkt, mit der guten Sicht');
  assert.equal(s2.view.lastGoodAgeMs, 11 * 60_000);
  assert.ok(warns.some(w => w.includes('letzte gute Sicht')));
});

test('letzte gute Sicht: aelter als 60 min, anderer Schluessel oder Herausgeber → gescheitert', async () => {
  const c = fakeClock();
  const get = catalogViewCache({ now: c.now, warn: () => {} });
  await get('k', async () => goodView(), false);
  c.add(LAST_GOOD_MS + 1);
  assert.deepEqual(await get('k', boom, false), { view: null, failed: true });
  const c2 = fakeClock();
  const get2 = catalogViewCache({ now: c2.now, warn: () => {} });
  await get2('k', async () => goodView(), false);
  c2.add(11 * 60_000);
  assert.deepEqual(await get2('anders', boom, false), { view: null, failed: true });
  assert.deepEqual(await get2('k', boom, true), { view: null, failed: true }, 'fresh sieht nie eine alte Sicht');
});

test('Zuordnung gescheitert: letzte gute Sicht statt getrennter Comps, Herausgeber bekommt die Sicht ohne Zuordnung', async () => {
  const c = fakeClock();
  const get = catalogViewCache({ now: c.now, warn: () => {} });
  const v = goodView('A:1|m1-x');
  await get('k', async () => v, false);
  c.add(11 * 60_000);
  const broken = goodView('A:1', { mergeFailed: true });
  const s = await get('k', async () => broken, false);
  assert.equal(s.view.id, 'A:1|m1-x');
  assert.equal(s.view.mergeFailed, undefined);
  c.add(61_000);
  const p = await get('k', async () => broken, true);
  assert.equal(p.view, broken);
  const cold = catalogViewCache({ now: c.now, warn: () => {} });
  assert.equal((await cold('k', async () => broken, false)).view, broken, 'ohne gute Sicht: wie bisher getrennt');
});

test('Set ohne Katalog ist kein Fehler; mit gemerkter Zuordnung gebaut wird nie letzte gute Sicht', async () => {
  const c = fakeClock();
  const get = catalogViewCache({ now: c.now, warn: () => {} });
  assert.deepEqual(await get('leer', async () => null, false), { view: null, failed: false });
  const rebuilt = goodView('A:1|m1-x', { lastGoodAgeMs: 5 * 60_000 });
  assert.equal((await get('k', async () => rebuilt, false)).view, rebuilt);
  c.add(61_000);
  assert.deepEqual(await get('k', boom, false), { view: null, failed: true }, 'gemerkt war nur kurz, nicht als gute Sicht');
});

test('Notschalter COMP_CATALOG_LAST_GOOD=0: Fehler wie vorher', async () => {
  await withEnv('COMP_CATALOG_LAST_GOOD', '0', async () => {
    const c = fakeClock();
    const get = catalogViewCache({ now: c.now, warn: () => {} });
    await get('k', async () => goodView(), false);
    c.add(11 * 60_000);
    assert.deepEqual(await get('k', boom, false), { view: null, failed: true });
    const mem = mergeRowsMemory({ now: c.now });
    mem.remember(19, [{ patch_family: '19.1', from_key: 'a', to_key: 'b' }]);
    assert.equal(mem.recall(19), null);
  });
});

test('gemerkte Zuordnung je Set: bis 60 min, danach und fuer andere Sets nichts', () => {
  const c = fakeClock();
  const mem = mergeRowsMemory({ now: c.now });
  const rows = [{ patch_family: '19.1', from_key: 'a', to_key: 'b' }];
  assert.equal(mem.recall(19), null);
  mem.remember(19, rows);
  c.add(20 * 60_000);
  assert.deepEqual(mem.recall(19), { rows, ageMs: 20 * 60_000 });
  assert.equal(mem.recall(18), null);
  c.add(LAST_GOOD_MS);
  assert.equal(mem.recall(19), null);
});

test('catalogFallbackReason: Fehler, Zuordnungsfehler, alte Sicht; Notschalter, Set ohne Katalog und passender Vorrat nicht', () => {
  assert.equal(catalogFallbackReason({ view: null, failed: true }), 'catalog-failed');
  assert.equal(catalogFallbackReason({ view: goodView('A:1', { mergeFailed: true }), failed: false }), 'merge-failed');
  assert.equal(catalogFallbackReason({ view: goodView('A:1', { lastGoodAgeMs: 1 }), failed: false }), 'catalog-last-good');
  assert.equal(catalogFallbackReason({ view: goodView(), failed: false }), null);
  assert.equal(catalogFallbackReason({ view: null, failed: false }), null);
  assert.equal(catalogFallbackReason({ view: null, failed: true }, true), null);
});

test('listPayloadForState: passender oder Stand mit Zuordnung bleibt unveraendert, sonst umgelegt', () => {
  const payload = (catalogId) => ({ catalogId, comps: [{ clusterKey: 'DA_Pentakill19@3_DA_Kayle19', compKey: 'X', compLink: 'X' }] });
  const same = payload('B');
  assert.deepEqual(listPayloadForState(same, { view: goodView('B'), failed: false }), { payload: same, canonical: true });
  const merged = payload('B|m2-abc');
  assert.deepEqual(listPayloadForState(merged, { view: goodView('B', { mergeFailed: true }), failed: false }), { payload: merged, canonical: true });
  const other = listPayloadForState(payload('C|m2-abc'), { view: goodView('B', { mergeFailed: true }), failed: false });
  assert.equal(other.canonical, false);
  assert.equal(other.payload.catalogId, 'B');
  const strict = listPayloadForState(payload('B|m2-abc'), { view: goodView('B'), failed: false });
  assert.equal(strict.canonical, false, 'ohne gescheiterte Zuordnung zaehlt nur die genaue Kennung');
  const failed = listPayloadForState(payload('B'), { view: null, failed: true });
  assert.equal(failed.canonical, false);
  assert.equal(failed.payload.catalogId, null);
  assert.equal('compKey' in failed.payload.comps[0], false);
});

test('detailCatalogOf: Familien der Comp immer, Merker bei gescheiterter Zuordnung', () => {
  assert.deepEqual(detailCatalogOf(goodView('B'), COMP), { id: 'B', compKey: COMP, members: [COMP, KAYLE].sort() });
  assert.deepEqual(detailCatalogOf(goodView('B', { mergeFailed: true }), COMP), { id: 'B', compKey: COMP, members: [COMP, KAYLE].sort(), mergeFailed: true });
});

// Zuordnung aus dem Manifest (Welle 1, 11.12.2026).
const ROWS = [{ patch_family: '19.1', from_key: 'A__x', to_key: 'B__y' }];
const MANI = { builtAt: '2026-12-11T10:00:00.000Z', compMerges: { set: 19, hash: 'h1', rows: ROWS } };
const yes = () => true;

test('manifestMergeRows: frisches Manifest mit Zuordnung des Sets → Zeilen + Kennung', () => {
  assert.deepEqual(manifestMergeRows(MANI, 19, yes), { rows: ROWS, hash: 'h1' });
  assert.deepEqual(manifestMergeRows({ ...MANI, compMerges: { set: 19, hash: 'h0', rows: [] } }, 19, yes), { rows: [], hash: 'h0' }, 'leere Zuordnung gilt');
});

test('manifestMergeRows: sonst die DB (Negativfaelle)', () => {
  assert.equal(manifestMergeRows(null, 19, yes), null, 'kein Manifest');
  assert.equal(manifestMergeRows({ builtAt: MANI.builtAt }, 19, yes), null, 'Manifest ohne Feld (alter Publisher)');
  assert.equal(manifestMergeRows(MANI, 18, yes), null, 'anderes Set');
  assert.equal(manifestMergeRows(MANI, 19, () => false), null, 'Manifest aelter als 50 h');
  assert.equal(manifestMergeRows({ ...MANI, compMerges: { set: 19, hash: '', rows: ROWS } }, 19, yes), null, 'ohne Kennung');
  assert.equal(manifestMergeRows({ ...MANI, compMerges: { set: 19, hash: 'h', rows: null } }, 19, yes), null);
  assert.equal(manifestMergeRows({ ...MANI, compMerges: { set: 19, hash: 'h', rows: [{ patch_family: '19.1', from_key: 1, to_key: 'x' }] } }, 19, yes), null, 'kaputte Zeile');
  assert.equal(manifestMergeRows({ ...MANI, compMerges: { set: '19', hash: 'h1', rows: ROWS } }, 19, yes), null, 'Set als Text');
});

test('manifestMergeRows: Standard-Frische ist die 50-h-Regel des Endtags', () => {
  const old = { ...MANI, builtAt: new Date(Date.now() - 51 * 3600_000).toISOString() };
  const fresh = { ...MANI, builtAt: new Date(Date.now() - 49 * 3600_000).toISOString() };
  assert.equal(manifestMergeRows(old, 19), null);
  assert.deepEqual(manifestMergeRows(fresh, 19)?.hash, 'h1');
});

test('Fassung der Sicht und Notschalter COMP_CATALOG_READ_FASSUNG (Plan P3)', async () => {
  const { catalogRowsFassung, compCatalogReadFassung } = await import('./tft-comp-catalog-resolver.ts');
  assert.equal(catalogRowsFassung([{ rules_version: 1 }, { rules_version: null }, {}]), 1, 'nur Fassung 1 → Zusammenlegung gilt');
  assert.equal(catalogRowsFassung([{ rules_version: 1 }, { rules_version: 2 }]), 2, 'eine Zeile Fassung 2 → keine Zusammenlegung');
  const old = process.env.COMP_CATALOG_READ_FASSUNG;
  try {
    delete process.env.COMP_CATALOG_READ_FASSUNG;
    assert.equal(compCatalogReadFassung(), null, 'ohne Schalter: Fassung aus den Daten');
    process.env.COMP_CATALOG_READ_FASSUNG = '1';
    assert.equal(compCatalogReadFassung(), 1);
    process.env.COMP_CATALOG_READ_FASSUNG = '2';
    assert.equal(compCatalogReadFassung(), null, 'nur =1 erzwingt');
  } finally {
    if (old === undefined) delete process.env.COMP_CATALOG_READ_FASSUNG; else process.env.COMP_CATALOG_READ_FASSUNG = old;
  }
});

// Netz der Comp-Detailseite (Welle 1, 11.12.2026): snapshot-fallback.ts
// lookupDetailLastGood / detailNetPayload. Echte Kennungen aus Set 19.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detailNetPayload, lookupDetailLastGood, innerCatalogFallback, DETAIL_NET_TAG, DETAIL_NET_MAX_AGE_DAYS,
  COMP_FALLBACK_REASONS, pickCompFallback,
} from './snapshot-fallback.ts';

const COMP = 'DA_Bodyguard19__DA_Yuumi19';
const OTHER_FAM = 'DA_Bastion19__DA_Yuumi19';
const SLUG_A = 'DA_Bodyguard19@4_DA_Yuumi19';
const SLUG_B = 'DA_Bastion19@2_DA_Yuumi19';
const END = '2026-12-10';

const stand = ({ endDay = '2026-12-09', catalogId = '19.1c:aaa|m14-x', compKey = COMP, fams = [COMP, OTHER_FAM], hasData = true } = {}) => ({
  hasData,
  filters: { endDay, setNumber: 19, patch: '19.1c' },
  comp: {
    clusterKey: SLUG_A, compKey, catalogId, mergedFamilies: fams,
    aliasedFromFamily: { anchorSlug: SLUG_A, mergedFrom: [SLUG_A, SLUG_B] },
  },
});
const CAT = { id: '19.1c:bbb|m20-y', compKey: COMP, members: [COMP, OTHER_FAM] };
const base = { slug: SLUG_B, catalog: CAT, catalogFailed: false, endDay: END };

test('Netz: gleicher Comp-Stand vom Vortag trotz anderer Katalog-Kennung → Treffer, Anker = angefragter Slug', () => {
  const out = detailNetPayload(stand(), base);
  assert.equal(out.comp.aliasedFromFamily.anchorSlug, SLUG_B);
  assert.equal(stand().comp.aliasedFromFamily.anchorSlug, SLUG_A, 'Vorlage unveraendert (Kopie)');
});

test('Netz: Alter genau an der Grenze, und E+1 (Publisher mitten im Lauf)', () => {
  assert.equal(DETAIL_NET_MAX_AGE_DAYS, 2);
  assert.ok(detailNetPayload(stand({ endDay: '2026-12-08' }), base), '2 Tage alt');
  assert.ok(detailNetPayload(stand({ endDay: '2026-12-11' }), base), 'E+1');
});

test('Netz: Negativfaelle — zu alt, zu neu, ohne Endtag, ohne Daten, andere Comp', () => {
  assert.equal(detailNetPayload(stand({ endDay: '2026-12-07' }), base), null, '3 Tage alt');
  assert.equal(detailNetPayload(stand({ endDay: '2026-12-12' }), base), null, 'E+2');
  assert.equal(detailNetPayload(stand({ endDay: null }), base), null, 'Stand ohne Endtag (unbekanntes Alter)');
  assert.equal(detailNetPayload(stand(), { ...base, endDay: null }), null, 'Anfrage ohne Endtag');
  assert.equal(detailNetPayload(stand({ hasData: false }), base), null);
  assert.equal(detailNetPayload(stand({ compKey: 'DA_Other19__DA_Yuumi19' }), base), null, 'andere Comp');
  assert.equal(detailNetPayload(stand({ catalogId: null }), base), null, 'klassischer Stand fuer Katalog-Anfrage');
  assert.equal(detailNetPayload({ hasData: true, filters: { endDay: END } }, base), null, 'ohne comp');
});

test('Netz: Katalog gescheitert → Familie des Slugs muss im Stand stehen', () => {
  const failed = { slug: SLUG_B, catalog: null, catalogFailed: true, endDay: END };
  assert.equal(detailNetPayload(stand(), failed).comp.aliasedFromFamily.anchorSlug, SLUG_B);
  assert.equal(detailNetPayload(stand({ fams: [COMP] }), failed), null, 'Familie nicht in der Comp');
  // Ohne Katalog rechnet die Route klassisch — ein klassischer Stand passt
  // nach den klassischen Regeln (Slug unter mergedFrom).
  assert.ok(detailNetPayload(stand({ catalogId: null }), failed), 'klassischer Stand');
  const foreign = stand({ catalogId: null });
  foreign.comp.aliasedFromFamily.mergedFrom = [SLUG_A];
  assert.equal(detailNetPayload(foreign, failed), null, 'klassischer Stand ohne den Slug');
});

test('Netz: klassisch (Notschalter) nimmt nur Staende ohne Katalog', () => {
  const classic = { slug: SLUG_B, catalog: null, catalogFailed: false, endDay: END };
  assert.equal(detailNetPayload(stand(), classic), null);
  const plain = stand({ catalogId: null, fams: [OTHER_FAM] });
  assert.ok(detailNetPayload(plain, classic));
});

function fakeLookup(byFamily) {
  const calls = [];
  return {
    calls,
    fn: async (endpoint, opts) => {
      calls.push({ endpoint, ...opts });
      const payload = byFamily[opts.family];
      return payload ? { payload, tag: 'comps-detail-v2', blobUrl: 'u', blobBytes: 1, builtAt: 'b' } : null;
    },
  };
}

const LOOKUP = { patch: '19.1c', region: 'all', days: 3, bucket: 'all', minGames: 30, setNumber: 19, endDay: END, patchFilter: null };

test('lookupDetailLastGood: eigene Familie zuerst, dann die Comp; ohne Endtag-Waechter', async () => {
  const { fn, calls } = fakeLookup({ [COMP]: stand() });
  const hit = await lookupDetailLastGood({ ...LOOKUP, slug: SLUG_B, catalog: CAT, catalogFailed: false }, fn);
  assert.equal(hit.payload.comp.aliasedFromFamily.anchorSlug, SLUG_B);
  assert.equal(hit.snapshotTag, 'comps-detail-v2');
  assert.deepEqual(calls.map(c => c.family), [OTHER_FAM, COMP]);
  assert.ok(calls.every(c => c.endDay === null && c.endpoint === 'comps-detail'));
});

test('lookupDetailLastGood: andere Schwelle, kein Endtag, kein Stand, Fehler → null', async () => {
  const { fn } = fakeLookup({ [COMP]: stand() });
  assert.equal(await lookupDetailLastGood({ ...LOOKUP, minGames: 70, slug: SLUG_B, catalog: CAT, catalogFailed: false }, fn), null);
  assert.equal(await lookupDetailLastGood({ ...LOOKUP, endDay: null, slug: SLUG_B, catalog: CAT, catalogFailed: false }, fn), null);
  assert.equal(await lookupDetailLastGood({ ...LOOKUP, slug: SLUG_B, catalog: CAT, catalogFailed: false }, fakeLookup({}).fn), null);
  const boom = async () => { throw new Error('blob weg'); };
  assert.equal(await lookupDetailLastGood({ ...LOOKUP, slug: SLUG_B, catalog: CAT, catalogFailed: false }, boom), null);
});

test('innere Aufrufer (Brett, Companion) halten den Netz-Stand kurz', () => {
  const res = (v) => ({ headers: { get: (n) => (n === 'x-metastats-fallback' ? v : null) } });
  assert.equal(innerCatalogFallback(res(DETAIL_NET_TAG)), 'short');
  assert.equal(innerCatalogFallback(res('catalog-failed')), 'degraded');
  assert.equal(innerCatalogFallback(res(null)), null);
});

// 12.12.2026: eine Tabelle fuer Haltezeit der Route und Klasse der inneren
// Aufrufer. Bisherige Werte bleiben, wie sie waren.
test('Comp-Gruende: innere Klasse je Kopfwert, bisherige Werte unveraendert', () => {
  const res = (v) => ({ headers: { get: (n) => (n === 'x-metastats-fallback' ? v : null) } });
  const erwartet = {
    'catalog-failed': 'degraded', 'merge-failed': 'degraded', 'catalog-last-good': 'short',
    [DETAIL_NET_TAG]: 'short', 'no-outcome': 'short', 'no-emblems': 'short', 'no-pairs': null,
    'precomputed-stale': null, 'snapshot:comps-v2': null, toString: null, '': null, 'list-last-good': null,
  };
  for (const [v, klasse] of Object.entries(erwartet)) assert.equal(innerCatalogFallback(res(v)), klasse, v);
  const tabelle = Object.keys(erwartet).filter((k) => Object.prototype.hasOwnProperty.call(COMP_FALLBACK_REASONS, k));
  assert.deepEqual(Object.keys(COMP_FALLBACK_REASONS).sort(), tabelle.sort());
});

test('pickCompFallback: Haltezeit = strengster Grund, Kopfwert = wichtigster fuer Brett/Companion', () => {
  assert.deepEqual(pickCompFallback([]), { header: null, hold: null });
  assert.deepEqual(pickCompFallback([null, undefined, '']), { header: null, hold: null });
  // Einzelgruende wie vor dem 12.12.: catalog-last-good 5 min, alles andere 10 s.
  assert.deepEqual(pickCompFallback(['catalog-last-good']), { header: 'catalog-last-good', hold: 'short' });
  assert.deepEqual(pickCompFallback(['catalog-failed']), { header: 'catalog-failed', hold: 'degraded' });
  assert.deepEqual(pickCompFallback(['merge-failed']), { header: 'merge-failed', hold: 'degraded' });
  assert.deepEqual(pickCompFallback([null, null, 'no-pairs']), { header: 'no-pairs', hold: 'degraded' });
  // Neu: Ergebnis gescheitert allein → 5 min, sichtbar fuer Brett/Companion.
  assert.deepEqual(pickCompFallback([null, 'no-outcome', null]), { header: 'no-outcome', hold: 'short' });
  assert.deepEqual(pickCompFallback([null, 'no-emblems', null]), { header: 'no-emblems', hold: 'short' });
  // Paare UND Ergebnis gescheitert: eigene Antwort 10 s, das Brett erfaehrt es trotzdem.
  assert.deepEqual(pickCompFallback([null, 'no-outcome', 'no-pairs']), { header: 'no-outcome', hold: 'degraded' });
  assert.deepEqual(pickCompFallback(['catalog-last-good', null, 'no-pairs']), { header: 'catalog-last-good', hold: 'degraded' });
  // Katalog gescheitert schlaegt alles: innen degraded.
  assert.deepEqual(pickCompFallback(['catalog-failed', 'no-outcome', 'no-pairs']), { header: 'catalog-failed', hold: 'degraded' });
  assert.deepEqual(pickCompFallback(['no-outcome', 'merge-failed']), { header: 'merge-failed', hold: 'degraded' });
  // Unbekannter Grund: wie bisher 10 s, innen ohne Wirkung.
  assert.deepEqual(pickCompFallback(['irgendwas']), { header: 'irgendwas', hold: 'degraded' });
  assert.deepEqual(pickCompFallback(['irgendwas', 'no-outcome']), { header: 'no-outcome', hold: 'degraded' });
});

test('Netz: gleicher Comp-Name in anderer Katalog-Fassung → kein Treffer (Umschalttag, Plan P3)', () => {
  const v2 = { ...base, catalog: { ...CAT, id: '19.1c:f2-ccc' } };
  assert.equal(detailNetPayload(stand(), v2), null, 'Stand Fassung 1, Anfrage Fassung 2');
  assert.ok(detailNetPayload(stand({ catalogId: '19.1c:f2-ddd' }), v2), 'beide Fassung 2');
  assert.equal(detailNetPayload(stand({ catalogId: '19.1c:f2-ddd' }), base), null, 'Stand Fassung 2, Anfrage Fassung 1');
});

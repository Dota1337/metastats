// Tests fuer das Lesen des Comp-Detail-Vorrats (comp-detail-snapshot.ts).
//
// Warum: Detail-Route, OG-Bild und Startdaten der Seite lesen alle hier. Wer
// einen Familien-Stand an einen Slug ausliefert, der kein Mitglied ist, zeigt
// fremde Zahlen; wer anchorSlug nicht umschreibt, verlinkt die Seite auf die
// falsche Variante.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMP_DETAIL_MERGE_FAILED_TAG, COMP_DETAIL_MERGES_DIFFER_TAG, familyPayloadFor, lookupCompDetailSnapshot } from './comp-detail-snapshot.ts';
import { compFamilySnapshotKey } from './snapshot-matrix.ts';

const A = 'TFT18_Solar@5_TFT18_Xayah';
const B = 'TFT18_Solar@7_TFT18_Xayah';
const FOREIGN = 'TFT18_Solar@9_TFT18_Xayah';

const familyPayload = () => ({
  hasData: true,
  comp: {
    clusterKey: A,
    games: 900,
    aliasedFromFamily: { anchorSlug: A, mergedFrom: [A, B] },
  },
});

test('Mitglied bekommt eine Kopie mit seinem anchorSlug, das Original bleibt', () => {
  const orig = familyPayload();
  const out = familyPayloadFor(orig, B);
  assert.equal(out.comp.aliasedFromFamily.anchorSlug, B);
  assert.deepEqual(out.comp.aliasedFromFamily.mergedFrom, [A, B]);
  assert.equal(out.comp.games, 900);
  assert.equal(orig.comp.aliasedFromFamily.anchorSlug, A);
});

test('kein Mitglied → null; Ein-Zeilen-Familie nur fuer ihren clusterKey', () => {
  assert.equal(familyPayloadFor(familyPayload(), FOREIGN), null);
  const single = { comp: { clusterKey: A, aliasedFromFamily: null } };
  assert.equal(familyPayloadFor(single, A), single);
  assert.equal(familyPayloadFor(single, B), null);
  assert.equal(familyPayloadFor({}, A), null);
  assert.equal(familyPayloadFor(null, A), null);
});

function fakeLookup(byFamily, bySlug) {
  const calls = [];
  const fn = async (endpoint, opts) => {
    calls.push({ endpoint, family: opts.family ?? null, slug: opts.slug });
    const payload = opts.family ? byFamily[opts.family] : bySlug[opts.slug];
    return payload ? { payload, tag: `${endpoint}-v2`, blobUrl: 'u', blobBytes: 1, builtAt: 'x' } : null;
  };
  return { fn, calls };
}
const OPTS = { patch: null, region: 'all', days: 3, bucket: 'master_plus', minGames: 30, setNumber: 18 };

test('Familien-Stand zuerst, mit eigenem Tag', async () => {
  const { fn, calls } = fakeLookup({ TFT18_Solar__TFT18_Xayah: familyPayload() }, {});
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: B }, fn);
  assert.equal(hit.tag, 'comps-detail-family');
  assert.equal(hit.payload.comp.aliasedFromFamily.anchorSlug, B);
  assert.deepEqual(calls.map(c => c.family), ['TFT18_Solar__TFT18_Xayah']);
});

test('Slug ohne eigene Zeile in der Familie → Slug-Schluessel', async () => {
  const slugPayload = { comp: { clusterKey: FOREIGN } };
  const { fn, calls } = fakeLookup({ TFT18_Solar__TFT18_Xayah: familyPayload() }, { [FOREIGN]: slugPayload });
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: FOREIGN }, fn);
  assert.equal(hit.payload, slugPayload);
  assert.deepEqual(calls.map(c => c.family), ['TFT18_Solar__TFT18_Xayah', null]);
});

test('andere Schwelle als 30 oder skip → kein Vorrat (live)', async () => {
  const { fn, calls } = fakeLookup({ TFT18_Solar__TFT18_Xayah: familyPayload() }, { [A]: {} });
  assert.equal(await lookupCompDetailSnapshot({ ...OPTS, minGames: 0, slug: A }, fn), null);
  assert.equal(await lookupCompDetailSnapshot({ ...OPTS, skip: true, slug: A }, fn), null);
  assert.equal(calls.length, 0);
});

// Lesbare Adressen (L2) fragen mit der Familien-Kennung.
const FAM = 'TFT18_Solar__TFT18_Xayah';
const OTHER = 'TFT18_Solar__TFT18_Kayle';

test('Familien-Kennung: Mitglied ueber mergedFamilies, sonst ueber clusterKey; Stand unveraendert', () => {
  const merged = { comp: { ...familyPayload().comp, mergedFamilies: [OTHER, FAM] } };
  assert.equal(familyPayloadFor(merged, FAM), merged);
  assert.equal(familyPayloadFor(merged, OTHER), merged);
  assert.equal(familyPayloadFor(merged, 'TFT18_Solar__TFT18_Nope'), null);
  assert.ok(familyPayloadFor(familyPayload(), FAM), 'ohne mergedFamilies: Familie des clusterKey');
  assert.equal(familyPayloadFor(familyPayload(), OTHER), null);
});

test('Familien-Kennung ohne Familien-Eintrag → Slug-Eintrag eines Mitglieds, nie der eigene Slug-Schluessel', async () => {
  const { fn, calls } = fakeLookup({}, {});
  const seen = [];
  const member = async (opts, family, accept) => {
    seen.push(family);
    const ok = { comp: { clusterKey: A, mergedFamilies: [FAM] } };
    const foreign = { comp: { clusterKey: 'TFT18_Solar@5_TFT18_Kayle', mergedFamilies: [OTHER] } };
    assert.equal(accept(foreign), false, 'fremde Familie wird verworfen');
    return accept(ok) ? { payload: ok, tag: 'comps-detail-v2', blobUrl: 'u', blobBytes: 1, builtAt: 'x' } : null;
  };
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: FAM }, fn, member);
  assert.equal(hit.tag, 'comps-detail-member');
  assert.deepEqual(seen, [{ trait: 'TFT18_Solar', carry: 'TFT18_Xayah' }]);
  assert.deepEqual(calls.map(c => c.family), [FAM], 'kein Slug-Schluessel fuer die Familien-Kennung');
});

test('Familien-Kennung mit Familien-Eintrag → kein Rueckfall', async () => {
  const payload = { hasData: true, comp: { clusterKey: A, mergedFamilies: [FAM] } };
  const { fn } = fakeLookup({ [FAM]: payload }, {});
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: FAM }, fn, async () => assert.fail('kein Rueckfall erwartet'));
  assert.equal(hit.tag, 'comps-detail-family');
  assert.equal(hit.payload, payload);
});

test('Familien-Schluessel: eigener Unterordner, __ der Familie wird zu .', () => {
  assert.equal(
    compFamilySnapshotKey({ patch: '18.3', region: 'all', days: 3, bucket: 'master_plus', family: 'TFT18_Solar__TFT18_Xayah' }),
    'comps-detail/18.3/family/TFT18_Solar.TFT18_Xayah__all__3d__master_plus.json',
  );
});

// Comp-Katalog: Stand gilt nur fuer denselben Katalog-Stand und dieselbe Comp.
const CAT = { id: '18.4:abc', compKey: 'TFT18_Solar__TFT18_Xayah' };
const catPayload = () => ({
  hasData: true,
  comp: {
    clusterKey: A, compKey: CAT.compKey, catalogId: CAT.id,
    mergedFamilies: [CAT.compKey, 'TFT18_Lunar__TFT18_Kayle'],
    aliasedFromFamily: { anchorSlug: A, mergedFrom: [A, B] },
  },
});

test('Katalog: gleicher Stand + Comp → Kopie mit anchorSlug wie die Route', () => {
  assert.equal(familyPayloadFor(catPayload(), B, CAT).comp.aliasedFromFamily.anchorSlug, B);
  // Slug ohne eigene Zeile (oder Familien-Kennung) → Anker = erste Zeile
  assert.equal(familyPayloadFor(catPayload(), 'TFT18_Lunar@4_TFT18_Kayle', CAT).comp.aliasedFromFamily.anchorSlug, A);
  assert.equal(familyPayloadFor(catPayload(), 'TFT18_Lunar__TFT18_Kayle', CAT).comp.aliasedFromFamily.anchorSlug, A);
});

test('Katalog: anderer Stand, andere Comp oder alter Stand ohne Katalog → null; klassisch nie Katalog-Staende', () => {
  assert.equal(familyPayloadFor(catPayload(), A, { ...CAT, id: '18.4:zzz' }), null);
  assert.equal(familyPayloadFor(catPayload(), A, { ...CAT, compKey: 'X__Y' }), null);
  assert.equal(familyPayloadFor(familyPayload(), A, CAT), null);
  assert.equal(familyPayloadFor(catPayload(), A), null);
});

test('Katalog: erst Familie des Slugs, dann die Comp; kein Slug- oder Mitglieds-Rueckfall', async () => {
  const lunar = 'TFT18_Lunar@4_TFT18_Kayle';
  const { fn, calls } = fakeLookup({ [CAT.compKey]: catPayload() }, { [lunar]: catPayload() });
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: lunar, catalog: CAT }, fn, async () => assert.fail('kein Mitglieds-Rueckfall'));
  assert.equal(hit.tag, 'comps-detail-family');
  assert.deepEqual(calls.map(c => c.family), ['TFT18_Lunar__TFT18_Kayle', CAT.compKey]);
  const miss = fakeLookup({}, { [lunar]: catPayload() });
  assert.equal(await lookupCompDetailSnapshot({ ...OPTS, slug: lunar, catalog: CAT }, miss.fn), null);
  assert.ok(miss.calls.every(c => c.family), 'kein Slug-Schluessel');
});

test('Notschalter: Slug-Eintrag aus dem Katalog-Modus wird nicht ausgeliefert', async () => {
  const { fn } = fakeLookup({}, { [FOREIGN]: catPayload() });
  assert.equal(await lookupCompDetailSnapshot({ ...OPTS, slug: FOREIGN }, fn), null);
});

// Zuordnung gescheitert (10.12.2026): Vorrat mit Zuordnung passt zur Sicht ohne
// Zuordnung, wenn die Comp an keiner Zuordnung beteiligt ist (gleiche Familien
// als Menge). Zusammengelegte Comps und fremde Grund-Staende bleiben live.
const MERGED_ID = `${CAT.id}|m1-x`;
const mergedStand = (families = [CAT.compKey, 'TFT18_Lunar__TFT18_Kayle']) => ({
  hasData: true,
  comp: {
    clusterKey: A, compKey: CAT.compKey, catalogId: MERGED_ID,
    mergedFamilies: families,
    aliasedFromFamily: { anchorSlug: A, mergedFrom: [A, B] },
  },
});
const MF = { ...CAT, members: ['TFT18_Lunar__TFT18_Kayle', CAT.compKey].sort(), mergeFailed: true };

test('Zuordnung gescheitert: gleicher Grund-Stand + gleiche Familien (andere Reihenfolge) → Treffer', () => {
  const out = familyPayloadFor(mergedStand(['TFT18_Lunar__TFT18_Kayle', CAT.compKey]), B, MF);
  assert.equal(out.comp.aliasedFromFamily.anchorSlug, B);
});

test('Zuordnung gescheitert: zusammengelegte Comp, anderer Grund-Stand oder ohne Familienliste → null', () => {
  assert.equal(familyPayloadFor(mergedStand([CAT.compKey, 'TFT18_Lunar__TFT18_Kayle', 'TFT18_Star__TFT18_Zoe']), B, MF), null, 'mehr Familien = zusammengelegt');
  assert.equal(familyPayloadFor(mergedStand([CAT.compKey]), B, MF), null, 'weniger Familien');
  const otherBase = mergedStand();
  otherBase.comp.catalogId = '18.4:zzz|m1-x';
  assert.equal(familyPayloadFor(otherBase, B, MF), null);
  assert.equal(familyPayloadFor(mergedStand(), B, CAT), null, 'ohne gescheiterte Zuordnung nur die genaue Kennung');
  assert.equal(familyPayloadFor(mergedStand(), B, { ...MF, compKey: 'X__Y' }), null, 'andere Comp');
});

test('Zuordnung gescheitert: eigener Tag nur fuer den Treffer ueber den Grund-Stand', async () => {
  const viaBase = fakeLookup({ [CAT.compKey]: mergedStand() }, {});
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: B, catalog: MF }, viaBase.fn);
  assert.equal(hit.tag, COMP_DETAIL_MERGE_FAILED_TAG);
  const exact = fakeLookup({ [CAT.compKey]: catPayload() }, {});
  assert.equal((await lookupCompDetailSnapshot({ ...OPTS, slug: B, catalog: MF }, exact.fn)).tag, 'comps-detail-family');
});

// Welle 1 (11.12.2026): neue Zusammenlegungen aendern die Kennung ALLER Comps
// (|m1-x → |m2-y). Eine unbeteiligte Comp (gleiche Familien, gleicher
// Grund-Stand) behaelt ihren Vorrat; beteiligte Comps und fremde Grund-Staende
// rechnen live.
const NEW_MERGES = { id: `${CAT.id}|m2-y`, compKey: CAT.compKey, members: ['TFT18_Lunar__TFT18_Kayle', CAT.compKey].sort() };

test('Andere Zuordnung: unbeteiligte Comp → Treffer mit eigenem Tag', async () => {
  const out = familyPayloadFor(mergedStand(['TFT18_Lunar__TFT18_Kayle', CAT.compKey]), B, NEW_MERGES);
  assert.equal(out.comp.aliasedFromFamily.anchorSlug, B);
  const hit = await lookupCompDetailSnapshot({ ...OPTS, slug: B, catalog: NEW_MERGES }, fakeLookup({ [CAT.compKey]: mergedStand() }, {}).fn);
  assert.equal(hit.tag, COMP_DETAIL_MERGES_DIFFER_TAG);
  // Vorrat ohne Zuordnung (`18.4:abc`), Sicht mit: gleicher Grund-Stand → Treffer
  assert.ok(familyPayloadFor(catPayload(), B, NEW_MERGES));
});

test('Andere Zuordnung: beteiligte Comp, fremder Grund-Stand, andere Comp → null (Negativfaelle)', () => {
  assert.equal(familyPayloadFor(mergedStand([CAT.compKey, 'TFT18_Lunar__TFT18_Kayle', 'TFT18_Star__TFT18_Zoe']), B, NEW_MERGES), null, 'Comp hat neue Familie bekommen');
  assert.equal(familyPayloadFor(mergedStand([CAT.compKey]), B, NEW_MERGES), null, 'Familie ist weg');
  const otherBase = mergedStand();
  otherBase.comp.catalogId = '18.4:zzz|m1-x';
  assert.equal(familyPayloadFor(otherBase, B, NEW_MERGES), null, 'anderer Katalog');
  const prefix = mergedStand();
  prefix.comp.catalogId = '18.4:abcd|m1-x';
  assert.equal(familyPayloadFor(prefix, B, NEW_MERGES), null, 'Grund-Kennung mit gleichem Anfang ist ein anderer Stand');
  assert.equal(familyPayloadFor(mergedStand(), B, { ...NEW_MERGES, compKey: 'X__Y' }), null, 'andere Comp');
  const noFams = mergedStand();
  delete noFams.comp.mergedFamilies;
  assert.equal(familyPayloadFor(noFams, B, NEW_MERGES), null, 'ohne Familienliste');
});

test('Zuordnung gescheitert bleibt streng: nur Vorrat MIT Zuordnung auf dem Grund-Stand', () => {
  // Sicht ohne Zuordnung, Vorrat ohne Zuordnung, aber andere Kennung → nie.
  const other = catPayload();
  other.comp.catalogId = '18.4:abc|x';
  assert.equal(familyPayloadFor(other, B, MF), null);
});

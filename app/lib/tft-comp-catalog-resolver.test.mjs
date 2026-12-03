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

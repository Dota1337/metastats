// Stufenfilter enden am Abschnitt (True Damage A-/B-Seite, 04.12.2026):
// explorer-query.mjs withTraitBounds + traitCond, Stufe bis 8 (K/DA 21).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traitCond, withTraitBounds } from './explorer-query.mjs';
import { normalizeQuery } from './explorer-normalize.mjs';

const ends = { TD: [3, 3, 3, 6, 6, 6] };

test('withTraitBounds: nur „ab Stufe“ einer Synergie mit Abschnitten', () => {
  const q = {
    traits: [{ id: 'TD', x: false, l: 2, le: false }, { id: 'TD', x: false, l: 4, le: true }, { id: 'HS', x: false, l: 4, le: false }, { id: 'TD', x: true, l: 1, le: false }],
    groups: [{ m: 'any', units: [], items: [], traits: [{ id: 'TD', x: false, l: 5, le: false }] }],
  };
  const r = withTraitBounds(q, ends);
  assert.deepEqual(r.traits.map((t) => t.u), [3, undefined, undefined, undefined]);
  assert.equal(r.groups[0].traits[0].u, 6);
  assert.equal(withTraitBounds(q, {}), q);
  assert.equal(withTraitBounds(q, undefined), q);
  assert.deepEqual(withTraitBounds(r, ends), r, 'zweimal angewendet gleich');
});

test('traitCond: lvl >= l AND lvl <= u; ohne u wie bisher', () => {
  const p1 = [];
  assert.equal(traitCond({ id: 'TD', l: 1, u: 3 }, p1), 'SELECT bid FROM traits WHERE trait = ? AND lvl >= ? AND lvl <= ?');
  assert.deepEqual(p1, ['TD', 1, 3]);
  const p2 = [];
  assert.equal(traitCond({ id: 'HS', l: 4 }, p2), 'SELECT bid FROM traits WHERE trait = ? AND lvl >= ?');
  assert.deepEqual(p2, ['HS', 4]);
  const p3 = [];
  assert.equal(traitCond({ id: 'TD', l: 4, le: true, u: 6 }, p3), 'SELECT bid FROM traits WHERE trait = ? AND lvl = ?');
});

test('normalizeQuery: Stufe 7 und 8 erlaubt (K/DA 21), 9 nicht; u vom Client abgelehnt', () => {
  assert.equal(normalizeQuery({ tab: 'units', traits: [{ id: 'DA_KDA19', l: 7 }] }).traits[0].l, 7);
  assert.equal(normalizeQuery({ tab: 'units', traits: [{ id: 'DA_KDA19', l: 8 }] }).traits[0].l, 8);
  assert.throws(() => normalizeQuery({ tab: 'units', traits: [{ id: 'DA_KDA19', l: 9 }] }));
  assert.throws(() => normalizeQuery({ tab: 'units', traits: [{ id: 'DA_TrueDamage19', l: 1, u: 6 }] }));
});

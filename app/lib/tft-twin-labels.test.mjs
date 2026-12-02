import { test } from 'node:test';
import assert from 'node:assert/strict';
import { twinLabels } from './tft-twin-labels.ts';

const rows = [
  { id: 'DA_AkaliKDA19', name: 'Akali', traits: ['K/DA', 'Slayer'] },
  { id: 'DA_Akali_TrueDamage19', name: 'Akali', traits: ['True Damage', 'Slayer'] },
  { id: 'DA_Elise19', name: 'Elise', traits: ['Ionic Spark', 'Frontman'] },
  { id: 'DA_Elise19_Form', name: 'Elise', traits: ['Ionic Spark', 'Frontman'] },
  { id: 'DA_Sona19', name: 'Sona', traits: ['Collab'] },
];
const opts = { idOf: r => r.id, nameOf: r => r.name, traitsOf: r => r.traits, traitLabel: tr => `<${tr}>` };

test('gleicher Name: eigene Synergie dazu, die gemeinsame zaehlt nicht', () => {
  const l = twinLabels(rows, opts);
  assert.equal(l.get('DA_AkaliKDA19'), 'Akali (<K/DA>)');
  assert.equal(l.get('DA_Akali_TrueDamage19'), 'Akali (<True Damage>)');
});

test('ohne Zwilling oder mit gleichen Synergien: nur der Name', () => {
  const l = twinLabels(rows, opts);
  assert.equal(l.get('DA_Sona19'), 'Sona');
  assert.equal(l.get('DA_Elise19'), 'Elise');
  assert.equal(l.get('DA_Elise19_Form'), 'Elise');
  assert.equal(l.size, rows.length);
});

test('nur ein Akali in der Liste: kein Zusatz', () => {
  const l = twinLabels(rows.filter(r => r.id !== 'DA_AkaliKDA19'), opts);
  assert.equal(l.get('DA_Akali_TrueDamage19'), 'Akali');
});

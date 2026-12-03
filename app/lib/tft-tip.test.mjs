/**
 * Infokarte beim Drueberfahren (03.12.2026): Kennzeichen-Format und die
 * Werte, die die Karte zeigt (unitDisplayStats) — ohne falsche Zahlen.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseTip, tipAttrs, tipValue } from './tft-tip.ts';
import { CURRENT_SET } from './current-set.ts';
import { unitDisplayStats } from './tft-unit-info.ts';
import { adByStarOf, resourceOf } from '../../scripts/refresh-unit-info.mjs';

test('Kennzeichen: Format hin und zurueck, Set nur ausserhalb des laufenden', () => {
  assert.equal(tipValue('unit', 'DA_Jinx19'), 'u:DA_Jinx19');
  assert.equal(tipValue('unit', 'DA_Jinx19', { star: 2 }), 'u:DA_Jinx19*2');
  assert.equal(tipValue('unit', 'DA_Jinx19', { star: 1 }), 'u:DA_Jinx19', '1★ ist der Normalfall');
  assert.equal(tipValue('item', 'DA_X', { set: CURRENT_SET }), 'i:DA_X');
  assert.equal(tipValue('item', 'DA_X', { set: 18 }), CURRENT_SET === 18 ? 'i:DA_X' : 'i:DA_X@18');
  assert.deepEqual(parseTip('u:DA_Jinx19*3@18'), { kind: 'unit', id: 'DA_Jinx19', star: 3, set: 18 });
  assert.deepEqual(parseTip('t:K/DA'), { kind: 'trait', id: 'K/DA', star: null, set: CURRENT_SET }, 'Synergie-Name mit Schraegstrich');
  assert.deepEqual(parseTip("a:DA_Augment_X"), { kind: 'augment', id: 'DA_Augment_X', star: null, set: CURRENT_SET });
  assert.equal(parseTip('x:foo'), null);
  assert.equal(parseTip(''), null);
  assert.equal(parseTip(null), null);
});

test('tipAttrs: nie Titel UND Kennzeichen; ohne Kennung nur der Titel', () => {
  const a = tipAttrs('unit', 'DA_Jinx19', { title: 'Jinx' });
  assert.deepEqual(a, { 'data-tft-tip': 'u:DA_Jinx19' });
  assert.deepEqual(tipAttrs('unit', null, { title: 'Jinx' }), { title: 'Jinx' });
  assert.deepEqual(tipAttrs('unit', '', {}), {});
});

const info = JSON.parse(readFileSync(new URL(`../../public/tft-unit-info-${CURRENT_SET}.json`, import.meta.url), 'utf8'));

test('Werte: Mana nur bei Mana-Rolle, 0 heisst fehlt, Angriffsschaden aus der Kurve', { skip: !info.roles && 'Datei ohne Rollen' }, () => {
  const show = id => unitDisplayStats(info.units[id], info);
  if (CURRENT_SET !== 19) return;
  // Smeech laedt ueber Zeit/Schlaege auf, Kennen und Olaf haben keins, Gnar/Jhin Munition.
  for (const id of ['DA_Smeech19', 'DA_Kennen19', 'DA_Olaf19', 'DA_Gnar19', 'DA_Jhin19']) assert.equal(show(id).mana, null, id);
  assert.deepEqual(show('DA_Taric19').mana, { start: 30, max: 90 });
  // Riots Kurve weicht von x1,5 ab (Taric 65 / 82,5 / 123,75).
  assert.deepEqual(show('DA_Taric19').ad, [65, 83, 124]);
  // Sona: Leben und Angriffsschaden 0 in der Quelle → keine Zeile, kein Angriffstempo.
  const sona = show('DA_Sona19');
  assert.equal(sona.hp, null);
  assert.equal(sona.ad, null);
  assert.equal(sona.attackSpeed, null);
  // Leben x1,8 je Stern.
  assert.deepEqual(show('DA_Taric19').hp, [700, 1260, 2268]);
});

test('Datei ohne Rollen (aeltere Sets): Mana wie bisher, Angriffsschaden x1,5', () => {
  const entry = { stats: { hp: 500, mana: 60, initialMana: 20, armor: 30, magicResist: 30, attackSpeed: 0.7, damage: 40, critChance: null, critMultiplier: null, range: 4 }, ability: { name: {}, desc: {} } };
  const s = unitDisplayStats(entry, { set: 18, source: '', fetchedAt: '', units: {} });
  assert.deepEqual(s.mana, { start: 20, max: 60 });
  assert.deepEqual(s.ad, [40, 60, 90]);
  assert.deepEqual(s.hp, [500, 900, 1620]);
});

test('adByStarOf: Kurve nur bei passendem Grundwert, Luecke nur nach Standardregel', () => {
  assert.deepEqual(adByStarOf(65, [[1, 65], [2, 82.5], [3, 123.75], [4, 165]]), [65, 82.5, 123.75]);
  assert.deepEqual(adByStarOf(85, [[1, 85], [2, 127.5], [4, 255]]), [85, 127.5, 191.25], 'Graves: Stern 3 nach Regel');
  assert.deepEqual(adByStarOf(80, [[1, 85], [2, 127.5]]), [80], 'Quellen widersprechen sich: nur 1★');
  assert.deepEqual(adByStarOf(50, [[1, 50], [2, 80], [4, 200]]), [50, 80], 'Luecke ohne Standardregel: abbrechen');
  assert.equal(adByStarOf(0, [[1, 0]]), null);
  assert.equal(adByStarOf(null, []), null);
  assert.deepEqual(adByStarOf(40, null), [40]);
});

test('resourceOf: Riots Ressourcen-Arten', () => {
  assert.equal(resourceOf('Mana.ResourceType.Mana'), 'mana');
  assert.equal(resourceOf('Mana.ResourceType.Ammo'), 'ammo');
  assert.equal(resourceOf('Mana.ResourceType.Time'), 'time');
  assert.equal(resourceOf('Mana.ResourceType.None'), 'none');
  assert.equal(resourceOf('Mana.ResourceType.Rage'), 'rage');
  assert.equal(resourceOf('Mana.ResourceType.Neu'), null);
  assert.equal(resourceOf(null), null);
});

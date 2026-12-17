import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ARROW, bodyFromBlades, nameKey, noteSections, parseRiotChanges, seriesOf } from './tft-riot-notes.mjs';
import { notesFromHtml } from '../detect-tft-bpatches.mjs';

const line = (name, ...rows) => `<li><strong>${name}</strong><ul>${rows.map(r => `<li>${r}</li>`).join('')}</ul></li>`;

test('verschachtelte Liste: Name aus der Elternzeile', () => {
  const body = `<h2>TRAITS</h2><ul>${line('Riftbeast (7)', 'AD/AP: 6% <span>⇒ </span>5%')}</ul>`;
  const [c] = parseRiotChanges(body, '18.5');
  assert.deepEqual([c.entity, c.label, c.old, c.new, c.patch, c.mid, c.section], ['Riftbeast (7)', 'AD/AP', '6%', '5%', '18.5', false, 'TRAITS']);
});

test('Name als eigenes <li> davor, beschreibende Zeile dazwischen nimmt ihm nichts', () => {
  const body = '<h2>AUGMENTS</h2><ul><li>Cooking Pot</li><li>Is now excluded from Coronation, The Trait Tree+</li><li>HP per Emblem: 60 ⇒ 70</li></ul>';
  assert.equal(parseRiotChanges(body)[0].entity, 'Cooking Pot');
});

test('Zeile ohne Zahl oder ohne Doppelpunkt faellt raus', () => {
  const body = `<h2>X</h2><ul>${line('A', 'Bonus AS: Now grants more ⇒ much more', 'Stats 6% ⇒ 5%')}</ul>`;
  assert.deepEqual(parseRiotChanges(body), []);
});

test('zeitliche Folge: erst Patch, dann Mid-Patch aeltestes zuerst, obwohl die Seite umgekehrt steht', () => {
  const body = [
    '<h2 id="patch-midpatch-updates">MID-PATCH UPDATE</h2>',
    `<h3>OCTOBER 27TH</h3><ul>${line('Kha\'Zix', 'Damage: 250/350/530 ⇒ 230/310/450')}</ul>`,
    `<h3>OCTOBER 22ND</h3><ul>${line('Kha\'Zix', 'Damage: 255/360/515 ⇒ 250/350/530')}</ul>`,
    `<h2>UNITS</h2><ul>${line('Kha\'Zix', 'Damage: 265/370/535 ⇒ 255/360/515')}</ul>`,
  ].join('');
  const changes = parseRiotChanges(body, '18.5');
  assert.deepEqual(changes.map(c => c.new), ['255/360/515', '250/350/530', '230/310/450']);
  assert.deepEqual(changes.map(c => c.mid), [false, true, true]);
});

test('nameKey und seriesOf', () => {
  assert.equal(nameKey("Kha'Zix (2)"), 'khazix');
  assert.deepEqual(seriesOf('190/285/470 AD'), [190, 285, 470]);
  assert.deepEqual(seriesOf('2,5%'), [2.5]);
  assert.deepEqual(seriesOf('keine'), []);
});

// ---------------------------------------------------------------- Set-19-Format (ab 01.12.2026)

const fixture = v => readFileSync(new URL(`../fixtures/tft-riot-notes-${v}.html`, import.meta.url), 'utf8');
const notesOf = v => notesFromHtml(fixture(v), v);

test('Pfeil: alt „⇒“ und neu „→“ (Set 19)', () => {
  assert.ok(ARROW.test('30% ⇒ 35%') && ARROW.test('30% → 35%') && ARROW.test('30% &rarr; 35%'));
  const body = `<h2>TRAITS</h2><ul>${line('Arcanist', '6-Piece Teamwide AP: 30% → 35%')}</ul>`;
  const [c] = parseRiotChanges(body, '19.2');
  assert.deepEqual([c.entity, c.label, c.old, c.new], ['Arcanist', '6-Piece Teamwide AP', '30%', '35%']);
});

test('bodyFromBlades: Abschnitt als h2 mit Riots Anker, innere Ueberschriften werden h4', () => {
  const body = bodyFromBlades([
    { type: 'patchNotesRichText', richText: { body: '<p>Intro</p>' } },
    { type: 'characterChanges', title: 'MID-PATCH UPDATES', characters: [{ changes: [{ title: 'DECEMBER 8TH', description: { body: '<h2>TRAITS</h2><ul><li>K/DA</li></ul>' } }] }] },
  ]);
  assert.match(body, /^<p>Intro<\/p>/);
  assert.match(body, /<h2 id="patch-midpatch-updates">MID-PATCH UPDATES<\/h2>/);
  assert.match(body, /<h4 class="change-detail-title">DECEMBER 8TH<\/h4>/);
  assert.match(body, /<h4>TRAITS<\/h4>/);
  assert.doesNotMatch(body, /<h2>TRAITS/);
});

test('Riot 19.2 (neues Format): 92 Zahlen-Zeilen, vorher 0', () => {
  const changes = parseRiotChanges(notesOf('19-2').body, '19.2');
  assert.equal(changes.length, 92);
  assert.equal(changes.filter(c => c.mid).length, 0);
  const lillia = changes.find(c => c.entity === 'Lillia');
  assert.deepEqual([lillia.label, lillia.old, lillia.new], ['Heal', '305/375/575/775 AP', '330/400/600/800 AP']);
});

test('Riot 19.1 (neues Format): Mid-Patch-Teil wird erkannt, 68 Zeilen davon 45 Mid-Patch', () => {
  const changes = parseRiotChanges(notesOf('19-1').body, '19.1');
  assert.equal(changes.length, 68);
  assert.equal(changes.filter(c => c.mid).length, 45);
});

test('noteSections 19.2: ein Eintrag je Name, Riots Text unveraendert', () => {
  const n = notesOf('19-2');
  const secs = noteSections(n.body);
  const all = secs.flatMap(s => s.entries.map(e => ({ ...e, category: s.category })));
  assert.equal(all.length, 154);
  const lillia = all.find(e => e.displayName === 'Lillia');
  assert.equal(lillia.category, 'LARGE CHANGES · CHAMPIONS: TIER 1');
  assert.equal(lillia.change, 'Heal: 305/375/575/775 AP → 330/400/600/800 AP');
  // Sammelueberschrift unter SMALL CHANGES wird aufgeloest …
  assert.equal(all.find(e => e.displayName === 'Garen').category, 'SMALL CHANGES · Champions · Three-star 4-costs');
  // … ein Trait mit verschachtelten Zeilen bleibt ein Eintrag.
  const illbeats = all.find(e => e.displayName === 'Illbeats');
  assert.equal(illbeats.category, 'LARGE CHANGES · TRAITS');
  assert.match(illbeats.change, /^Gold Outputs › Gold Chance: 0-18% → 0-24%/);
  // Satz ohne Namen (Fehlerbehebung) bleibt erhalten.
  assert.ok(all.some(e => e.category === 'BUG FIXES' && !e.displayName && e.change.length > 10));
});

test('noteSections 19.1: Name als Absatz vor der Liste, Mid-Patch-Tage, Kosmetik faellt weg', () => {
  const n = notesOf('19-1');
  const secs = noteSections(n.body, { dayOf: l => (/DECEMBER (\d+)/.exec(l) ? `2026-12-${String(/DECEMBER (\d+)/.exec(l)[1]).padStart(2, '0')}` : null) });
  const all = secs.flatMap(s => s.entries.map(e => ({ ...e, category: s.category, day: s.day })));
  assert.equal(all.find(e => e.displayName === 'Advanced Loan').change, 'Gold 22 → 24');
  assert.deepEqual([...new Set(all.filter(e => e.day).map(e => e.day))], ['2026-12-08', '2026-12-07', '2026-12-02']);
  assert.equal(all.find(e => e.displayName === 'Illaoi').category, 'MID-PATCH UPDATES · DECEMBER 8TH · 2-COST UNITS');
  assert.ok(!secs.some(s => /^COSMETICS/.test(s.category)));
  // Designer-Satz vor einer Liste ist kein Name.
  assert.ok(!all.some(e => /removed them!$/.test(e.displayName)));
});

test('noteSections: altes Format (18.x) bleibt lesbar', () => {
  const body = `<h2 id="patch-large-changes">LARGE CHANGES</h2><h4 class="change-detail-title">TRAITS</h4><ul>${line('Coven', 'Essence per loss: 22/28/35/60 ⇒ 22/28/35/70')}</ul>`;
  assert.deepEqual(noteSections(body), [{ category: 'LARGE CHANGES · TRAITS', entries: [{ displayName: 'Coven', change: 'Essence per loss: 22/28/35/60 ⇒ 22/28/35/70' }] }]);
});

// ---------------------------------------------------------------- Zeilen ohne Zahl (17.12.2026)

test('Status-Zeilen 19.2: neu, abgeschaltet, umbenannt, Pfeil ohne Zahl', async () => {
  const { parseRiotStatus } = await import('./tft-riot-notes.mjs');
  const s = parseRiotStatus(notesOf('19-2').body, '19.2');
  const of = kind => s.filter(x => x.kind === kind);
  assert.deepEqual(of('new').map(x => x.entity), ['Hundred Percent Chance Of Slay'], 'nur Namen, kein Satz unter „New Augments“');
  assert.deepEqual(of('disabled').map(x => [x.entity, x.section, x.text]), [['Star Power', 'AUGMENTS', 'Temporarily Disabled, will be reworked for 19.3']]);
  assert.deepEqual(of('renamed').map(x => [x.entity, x.to]), [["Pandora's Box", 'Supercombobulator']]);
  assert.equal(of('removed').length, 0, '„Removed 4-loss pattern“ entfernt eine Regel, nicht das Augment');
  assert.equal(of('swap').length, 18, 'Crest & Crown „Granted“');
  assert.ok(of('swap').some(x => x.entity === 'Beach Pop Crown' && x.old === 'Blue Buff' && x.new === 'Tear Of The Goddess'));
  assert.ok(s.some(x => x.kind === 'note' && x.entity === 'K/DA Prismatic Tour+' && x.text === 'No longer grants a Tiny Champion Duplicator'));
  assert.ok(s.every(x => x.patch === '19.2' && x.mid === false && x.rank === 0));
  assert.equal(parseRiotStatus(notesOf('19-1').body, '19.1').filter(x => x.kind !== 'note').length, 0);
});

test('Status-Zeilen im Mid-Patch tragen das Datum als Reihenfolge', async () => {
  const { parseRiotStatus } = await import('./tft-riot-notes.mjs');
  const body = '<h2 id="patch-midpatch-updates">MID-PATCH UPDATES</h2><h4>DECEMBER 18TH</h4><ul>'
    + line('Star Power', 'Re-enabled') + '</ul><h4>DECEMBER 20TH</h4><ul>' + line('Cognitive Overload', 'Disabled') + '</ul>';
  const s = parseRiotStatus(body, '19.2');
  assert.deepEqual(s.map(x => [x.entity, x.kind, x.mid, x.rank]), [['Star Power', 'enabled', true, 1118], ['Cognitive Overload', 'disabled', true, 1120]]);
});

test('Mid-Patch-Zahlen tragen die Reihenfolge ebenfalls', () => {
  const body = '<h2 id="patch-midpatch-updates">MID-PATCH UPDATES</h2><h4>DECEMBER 18TH</h4><ul>' + line('Star Power', 'Gold: 2 → 3') + '</ul>';
  const [c] = parseRiotChanges(body, '19.2');
  assert.equal(c.rank, 1118);
  assert.equal(c.mid, true);
});

test('Set-19-Format: Unterueberschrift gehoert zum Abschnitt, Name als Absatz vor der Liste', () => {
  const body = '<h2>LARGE CHANGES</h2><h4>AUGMENTS</h4><p>Soul Awakening:&nbsp;</p><ul><li>Max Stack True Damage: 12% → 10%</li></ul>'
    + '<p>The following augments now list the name of the champion granted by its effect:</p><ul><li>Bonus: 1 → 2</li></ul>'
    + '<h4>RADIANT ITEMS</h4><p>Radiant Blue Buff</p><ul><li>Mana Regen: 10 → 12</li></ul>'
    + '<h2>SYSTEM CHANGES</h2><h4>Opening Encounters</h4><ul><li>Superstar<ul><li>Rounds to grant champions: 2 → 3</li></ul></li></ul>'
    + '<h2 id="patch-midpatch-updates">MID-PATCH UPDATES</h2><h4>DECEMBER 8TH</h4><h4>TRAITS</h4><ul><li>Illbeats<ul><li>Bonus: 65% → 50%</li></ul></li></ul>';
  const c = parseRiotChanges(body, '19.1');
  assert.deepEqual(c.map(x => [x.section, x.entity, x.label]), [
    ['LARGE CHANGES · AUGMENTS', 'Soul Awakening', 'Max Stack True Damage'],
    ['LARGE CHANGES · AUGMENTS', null, 'Bonus'],          // Satz ist kein Name
    ['LARGE CHANGES · RADIANT ITEMS', 'Radiant Blue Buff', 'Mana Regen'],
    ['SYSTEM CHANGES · Opening Encounters', 'Superstar', 'Rounds to grant champions'],
    ['TRAITS', 'Illbeats', 'Bonus'],
  ]);
  assert.equal(c[4].mid, true);
  assert.equal(c[4].rank, 1108);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStale, latestPerThing, staleInStats, staleInText, staleInTrait, withoutReverted } from './check-tft-notes-values.mjs';

const change = (entity, label, old, next, extra = {}) => ({ entity, label, old, new: next, patch: '18.5', ...extra });

test('Reihe: alter Wert da, neuer fehlt', () => {
  const c = change('Caitlyn', 'Damage', '190/285/470 AD', '200/300/490 AD');
  assert.equal(staleInText('deals 190/285/470 damage', c), true);
  assert.equal(staleInText('deals 200/300/490 damage', c), false);
  assert.equal(staleInText('deals 190/285/700 damage', c), false, 'dritter Wert ist kein Befund');
  assert.equal(staleInText('deals 190/285 damage', { ...c, old: '190/285', new: '200/300' }), true);
});

test('einzelne Zahl: Stelle einer Reihe zaehlt nicht (Sivir)', () => {
  const c = change('Sivir', 'Bounce Damage', '20% of initial', '18% of initial');
  assert.equal(staleInText('220/330/1050 + 15/20/100 damage', c), false);
  assert.equal(staleInText('deals 20% of the initial damage', c), true);
});

test('Prozent gegen Prozent, neu in jeder Form (Bronze For Life II)', () => {
  const c = change('Bronze For Life II', 'Resists per Trait', '3%', '2.5%');
  assert.equal(staleInText('gains 3% Damage Amp and 2.5 Armor', c), false);
  assert.equal(staleInText('gains 3 Armor', c), false, 'ohne Prozentzeichen kein Beleg fuer 3 %');
  assert.equal(staleInText('gains 3% Armor', c), true);
});

test('Riots Symbole sind keine Prozentzeichen', () => {
  const c = change('Helm', 'AD/AP', '40%', '35%');
  assert.equal(staleInText('40 %i:scaleMR% 7 %i:mana%', c), false);
  const plain = change('Helm', 'Mana Regen', '7', '6');
  assert.equal(staleInText('40 %i:scaleMR% 7 %i:mana%', plain), true);
  assert.equal(staleInText('40 %i:scaleMR% 6 %i:mana%', plain), false);
});

const beast = ad => ({ name: 'Riftbeast', tiers: [{ variables: { '{1b76cfed}': ad, Armor: 5 } }] });
const RIFT = change('Riftbeast (7)', 'AD/AP', '6%', '5%');

test('Gegenprobe Riftbeast: ohne Korrektur Befund, mit Korrektur keiner', () => {
  assert.equal(staleInTrait(beast(0.06), RIFT), true);
  assert.equal(staleInTrait(beast(0.05), RIFT), false);
  assert.equal(staleInTrait(beast(0.04), RIFT), false, 'dritter Wert');
});

test('Prozent-Zeile sucht nur in Anteilen: 5 Ruestung ist kein Beleg fuer 5 %', () => {
  assert.equal(staleInTrait({ name: 'X', tiers: [{ variables: { AD: 0.06, Armor: 5 } }] }, RIFT), true);
});

test('Faktor-Schreibweise: 1,4 sind 140 %', () => {
  const c = change('Elderwood (9)', 'Summon Bonus Health', '140%', '125%');
  assert.equal(staleInTrait({ name: 'Elderwood', tiers: [{ variables: { H: 1.4 } }] }, c), true);
  assert.equal(staleInTrait({ name: 'Elderwood', tiers: [{ variables: { H: 1.25 } }] }, c), false);
});

test('Zuruecknahme hebt sich auf (Brambleback), echte Kette nicht', () => {
  const up = change('Brambleback', 'Alpha Mark Heal', '4%', '5%');
  const down = change(null, 'Brambleback: Healing On-Hit', '5%', '4%', { mid: true });
  const other = change('Sivir', 'X', '5%', '4%');
  assert.deepEqual(withoutReverted([up, down]), []);
  assert.deepEqual(withoutReverted([up, other]), [up, other]);
  const a = change('Kai', 'D', '1/2', '3/4');
  const b = change('Kai', 'D', '3/4', '5/6');
  assert.deepEqual(withoutReverted([a, b]), [a, b]);
});

const BUNDLE = {
  champions: { C: { name: 'Caitlyn' } },
  traits: { T: beast(0.05) },
  augments: {
    DA_P: { name: 'Patience Is A Virtue', desc: 'Gain 5 rerolls' },
    OLD_P: { name: 'Patience is a Virtue', desc: 'Gain 4 rerolls', aliasOf: 'DA_P' },
    A: { name: 'Nesting Anvils', desc: 'gain 4 gold' },
  },
  active: { items: ['B', 'BR'] },
  items: { B: { name: 'Blue Buff' }, BR: { name: 'Radiant Blue Buff' } },
};
const TEXTS = { items: { B: { i18n: { en: { desc: 'x', stats: '15%' } } }, BR: { i18n: { en: { desc: 'x', stats: '30%' } } } } };
const UNITS = { units: { C: { ability: { desc: { en: 'deals 190/285/470' } } } } };

test('Gesamtlauf: Unit, Augment, Radiant-Abschnitt; Kopie und Fremdes still', () => {
  const findings = findStale({
    bundle: BUNDLE, itemTexts: TEXTS, unitInfo: UNITS,
    changes: [
      change('Caitlyn', 'Damage', '190/285/470', '200/300/490'),
      RIFT,
      change('Patience Is A Virtue', 'Initial Rerolls', '4', '5'),
      change('Nesting Anvils', 'Gold', '4', '6'),
      change('Blue Buff', 'Base AD/AP', '30%', '25%', { section: 'RADIANT ITEMS' }),
      change('Unbekannt', 'D', '1', '2'),
    ],
  });
  assert.equal(findings.length, 3);
  assert.match(findings[0], /Unit Caitlyn/);
  assert.match(findings[1], /Augment Nesting Anvils/);
  assert.match(findings[2], /Item Radiant Blue Buff/);
});

test('Satzende: „125%.“ ist 125 %, „4.5“ ist keine 4', () => {
  assert.equal(staleInText('gain 125%.', change('Small Squad', 'AD', '125%', '140%')), true);
  assert.equal(staleInText('For 4.5 seconds', change('Kayle', 'Duration', '4s', '4.5s')), false);
  assert.equal(staleInText('For 4 seconds.', change('Kayle', 'Duration', '4s', '4.5s')), true);
});

test('3-Sterne-Wert: nur das Ende einer Reihe, nur grosse Zahlen', () => {
  const heal = change('Garen', 'Heal', '2400 AP', '1500 AP');
  assert.equal(staleInText('heal 375/435/2400 %i:scaleAP%', heal), true);
  assert.equal(staleInText('heal 375/435/1500 %i:scaleAP%', heal), false);
  assert.equal(staleInText('restore 2/2/30 mana', change('Sona', 'Regen', '30', '22')), false, 'kleine Zahl am Reihenende');
});

test('Grundwerte: Leben, Ruestung+MR, Mana', () => {
  const st = { hp: 1200, armor: 60, magicResist: 60, initialMana: 40, mana: 70, damage: 60 };
  assert.equal(staleInStats(st, change('Lee Sin', 'Health', '1200', '1300')), true);
  assert.equal(staleInStats({ ...st, hp: 1300 }, change('Lee Sin', 'Health', '1200', '1300')), false);
  assert.equal(staleInStats(st, change('Mundo', 'Resists', '60', '65')), true);
  assert.equal(staleInStats(st, change('Varus', 'Mana', '70', '65')), true, 'eine Zahl = Gesamt-Mana');
  assert.equal(staleInStats(st, change('Aphelios', 'Mana', '40/70', '50/70')), true);
  assert.equal(staleInStats({ ...st, initialMana: 50 }, change('Aphelios', 'Mana', '40/70', '50/70')), false);
  assert.equal(staleInStats(st, change('X', 'Ability Damage', '60', '65')), false, 'kein Grundwert');
});

test('Je Sache nur die letzte Zeile des Sets', () => {
  const a = change('Vayne', 'Durability', '30%', '50%', { patch: '19.1' });
  const b = change('Vayne', 'Durability', '50%', '40%', { patch: '19.1', mid: true });
  const c = change('Vayne', 'Mana', '30/60', '30/50', { patch: '19.2' });
  assert.deepEqual(latestPerThing([a, c, b]), [c, b]);
});

test('Gesamtlauf Set 19: Synergie-Text, Augment UND Item gleichen Namens, Riot-Tippfehler, Emblem', () => {
  const bundle = {
    champions: { V: { name: 'Vladimir' } },
    traits: { A: { name: 'Arcanist', desc: 'gain 30% AP', tiers: [] }, P: { name: 'Prodigy', desc: 'heals for 10%', tiers: [] } },
    augments: { R: { name: "Randuin's Omen", desc: 'reduce 33 AS' }, C: { name: 'Death by a Thousand Cuts', desc: 'deal 12 stacks' } },
    active: { items: ['RI'] },
    items: { RI: { name: "Randuin's Omen" } },
  };
  const itemTexts = { items: { RI: { i18n: { en: { desc: 'reduce 33 AS', stats: '' } } } } };
  const unitInfo = { units: { V: { ability: { desc: { en: 'deal 110/165/999 %i:scaleAP%' } }, stats: { hp: 800 } } } };
  const findings = findStale({
    bundle, itemTexts, unitInfo,
    changes: [
      change('Arcanist', 'AP', '30%', '35%', { patch: '19.2' }),
      change("Randuin's Omen", 'AS Reduction', '33', '40', { patch: '19.2' }),
      change('Vladmir', 'Small cast Damage', '999 AP', '1500 AP', { patch: '19.2' }),
      change('1000 Cuts', 'Stacks', '12', '7', { patch: '19.2' }),
      change(null, 'Prodigy Emblem: Mana Per 1% HP', '10', '15', { patch: '19.1', mid: true }),
    ],
  });
  assert.equal(findings.length, 5, findings.join('\n'));
  assert.ok(findings.some(f => /Synergie Arcanist/.test(f)));
  assert.ok(findings.some(f => /Augment Randuin/.test(f)) && findings.some(f => /Item Randuin/.test(f)));
  assert.ok(findings.some(f => /Unit Vladimir/.test(f)));
  assert.ok(findings.some(f => /Augment Death by a Thousand Cuts/.test(f)));
  assert.ok(!findings.some(f => /Synergie Prodigy/.test(f)), 'Emblem-Zeile ist keine Synergie');
});

// ---------------------------------------------------------------- Zeilen ohne Zahl (17.12.2026)

test('Status-Zeilen: abgeschaltet, neu, umbenannt, Pfeil ohne Zahl, „No longer grants“', () => {
  const st = (entity, kind, text, extra = {}) => ({ patch: '19.2', mid: false, rank: 0, section: 'AUGMENTS', entity, kind, text, ...extra });
  const status = [
    st('Star Power', 'disabled', 'Temporarily Disabled'),
    st('Hundred Percent Chance Of Slay', 'new', 'New Augments'),
    st("Pandora's Box", 'renamed', 'Renamed Supercombobulator', { to: 'Supercombobulator' }),
    st('Beach Pop Crown', 'swap', 'Item Granted: Blue Buff → Tear Of The Goddess', { label: 'Item Granted', old: 'Blue Buff', new: 'Tear Of The Goddess' }),
    st('Renegade Crown', 'swap', 'Champions Granted: Qiyana → 2 Qiyanas', { label: 'Champions Granted', old: 'Qiyana', new: '2 Qiyanas' }),
    st('K/DA Prismatic Tour+', 'note', 'No longer grants a Tiny Champion Duplicator'),
    st('Deathblade', 'note', 'No longer grants Damage Amp.', { section: 'ITEMS' }),
  ];
  const old = {
    active: { augments: ['DA_KDA19_StarPower', 'DA_PandorasBox', 'DA_19_BeachPopCrown', 'DA_19_RenegadeCrown', 'DA_19_KDAPrismaticTourPlus'], items: ['DA_Deathblade'] },
    augments: {
      DA_KDA19_StarPower: { name: 'Star Power', desc: 'x' },
      DA_19_HundredPercentChanceOfSlay: { name: '100% Chance of Slay', desc: 'x' },
      DA_PandorasBox: { name: "Pandora's Box", desc: 'x' },
      DA_19_BeachPopCrown: { name: 'Beach Pop Crown', desc: 'Gain a Beach Pop Emblem, a Blue Buff, and a 2-star Syndra.' },
      DA_19_RenegadeCrown: { name: 'Renegade Crown', desc: 'Gain a Renegade Emblem, a Hand of Justice, and 2 Qiyanas.' },
      DA_19_KDAPrismaticTourPlus: { name: 'K/DA Prismatic Tour+', desc: 'Gain 1 Tiny Duplicators, 1 Lesser Champion Duplicators.' },
    },
    items: { DA_Deathblade: { name: 'Deathblade' } },
  };
  const itemTexts = { items: { DA_Deathblade: { i18n: { en: { desc: 'Gain 15% additional Attack Damage from all sources.' } } } } };
  const f = findStale({ bundle: old, itemTexts, unitInfo: {}, changes: [], status });
  assert.deepEqual(f, [
    '19.2 · Augment Star Power · von Riot abgeschaltet, steht aber in der Liste',
    '19.2 · Augment Hundred Percent Chance Of Slay · neu bei Riot, fehlt in der Liste',
    "19.2 · Pandora's Box · Riot: umbenannt in Supercombobulator, bei uns noch der alte Name",
    '19.2 · Augment Beach Pop Crown · Item Granted: Blue Buff → Tear Of The Goddess',
    '19.2 · Augment K/DA Prismatic Tour+ · No longer grants a Tiny Champion Duplicator — steht noch im Text',
  ], '„2 Qiyanas“ = Mehrzahl, „Damage Amp“ steht nicht im Deathblade-Text');

  const fixed = structuredClone(old);
  fixed.active.augments = ['DA_19_HundredPercentChanceOfSlay', 'DA_PandorasBox', 'DA_19_BeachPopCrown', 'DA_19_RenegadeCrown', 'DA_19_KDAPrismaticTourPlus'];
  fixed.augments.DA_PandorasBox.name = 'Supercombobulator';
  fixed.augments.DA_19_BeachPopCrown.desc = 'Gain a Beach Pop Emblem, a Tear Of The Goddess, and a 2-star Renekton.';
  fixed.augments.DA_19_KDAPrismaticTourPlus.desc = 'Gain a Lesser Champion Duplicator, and 8 free rerolls.';
  assert.deepEqual(findStale({ bundle: fixed, itemTexts, unitInfo: {}, changes: [], status }), []);
});

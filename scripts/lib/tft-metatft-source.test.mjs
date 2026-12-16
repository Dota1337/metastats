/**
 * Ersatzquelle fuer Sets ohne CommunityDragon (tft-metatft-source.mjs), mit kleinen
 * Beispieldaten in der Form der echten Dateien (MetaTFT-Lookup, tactics.tools
 * data.js / Sprachdatei). Jede Falle aus dem Kopf der Bibliothek hat einen Fall.
 *
 * Lauf: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMetatftSet, cleanTiers, markUnlocks, parseTierRows, readAssigned, resolveCurveTags,
  setPrefixOf, traitDescTemplate, unlockIdsOf, unlockInfoOf,
} from './tft-metatft-source.mjs';

const SET = 19;
const COSTS = [1, 2, 3, 4, 5];

// 45 Shop-Units: apiName mit Set-Praefix, ausser Unit 0 (TFT19_-apiName, DA_-assetName).
function fixture({ shop = 45, items = 55, augments = 110, unlocks = ['DA_Rakan19'], extraUnits = [] } = {}) {
  const units = Array.from({ length: shop }, (_, i) => ({
    apiName: i === 0 ? 'TFT19_Ahri' : `DA_Unit${i}19`,
    assetNames: i === 0 ? ['DA_Ahri19'] : [],
    name: i === 0 ? 'Ahri' : `Unit ${i}`,
    cost: COSTS[i % 5], traits: ['Mosher'], shopUnit: true, code: (0x100 + i).toString(16),
  }));
  units.push(
    // Unlock mit Kosten 7 und einer Wandel-Form <Unit>_<Synergie> (Sona).
    { apiName: 'DA_Sona19', assetNames: ['DA_Sona19_KDA'], name: 'Sona', cost: 7, traits: ['Mosher'], shopUnit: true, code: 'aaa' },
    { apiName: 'DA_Rakan19', assetNames: [], name: 'Rakan', cost: 7, traits: ['Mosher'], shopUnit: true, code: 'bbb' },
    // Brett-Objekt ohne Laden.
    { apiName: 'DA_Demonvision19_InfernalIdol', assetNames: ['TFT19_Demonvision_InfernalIdol'], name: 'Idol', cost: 0, traits: [], shopUnit: false },
    ...extraUnits,
  );
  const en = {
    _metadata: { set: `TFTSet${SET}`, release: '16.24', generated: '2026-11-30' },
    units,
    traits: [
      // Stufen-Farben MetaTFT 1/3/4/5 → Bundle 1/3/5/6; kaputte Stufen fallen raus.
      { apiName: 'DA_Mosher19', name: 'Mosher', units: [], effects: [
        { minUnits: 2, maxUnits: 3, style: 1 }, { minUnits: 4, maxUnits: 5, style: 3 },
        { minUnits: 6, maxUnits: 7, style: 4 }, { minUnits: 8, maxUnits: 25000, style: 5 },
        { minUnits: 9, maxUnits: 3, style: 5 }, { minUnits: 0, maxUnits: 1, style: 1 },
      ] },
      // MetaTFT ohne Stufen (Platzhalter) → Stufen aus den Textzeilen.
      { apiName: 'DA_KDA19', name: 'K/DA', units: [{ unit: 'DA_Sona19' }], effects: [{ minUnits: 0, maxUnits: 0, style: 1 }] },
      { apiName: 'DA_Sona19_UniqueTrait', name: 'Maestro', units: [{ unit: 'DA_Sona19' }], effects: [{ minUnits: 1, maxUnits: 25000, style: 6 }] },
    ],
    items: Array.from({ length: items }, (_, i) => ({
      apiName: i === 0 ? 'DA_KDA19_Emblem' : `DA_Item${i}`, name: i === 0 ? 'K/DA Emblem' : `Item ${i}`,
      composition: i === 0 ? ['DA_Spatula', 'DA_Item1'] : [], tags: i === 1 ? ['Component'] : [],
      associatedTraits: i === 0 ? ['DA_KDA19'] : [],
    })),
    augments: Array.from({ length: augments }, (_, i) => ({
      apiName: `DA_Augment${i}`, name: `Aug ${i}`, rarity: ['Silver', 'Gold', 'Prismatic'][i % 3],
    })),
  };
  const de = { ...en, units: en.units.map(u => ({ ...u, name: `${u.name} (de)` })) };
  const ttEn = {
    units: Object.fromEntries(units.map(u => [`${u.apiName}_desc`, `Faehigkeit ${u.name}`])),
    traits: {
      DA_Mosher19_desc: 'Moshers hit hard.<br><row>(2) 10%</row><row>(4) 20%</row><row>(6) 30%</row><row>(8) 50%</row>',
      // tactics.tools schreibt die Kennung anders gross.
      DA_Kda19_desc: 'K/DA stars.<br><row>(3) A</row><row>(5) B</row>',
      DA_Sona19_UniqueTrait_desc: 'Sona plays a song.',
    },
    items: { DA_KDA19_Emblem_desc: 'The holder gains the K/DA trait.' },
    augments: Object.fromEntries(en.augments.map(a => [`${a.apiName}_desc`, `Text ${a.name}`])),
  };
  return {
    set: SET,
    mt: { en, de },
    tt: {
      data: { units: Object.fromEntries(units.map(u => [u.apiName, { stats: { hp: 500 } }])), unlocks: Object.fromEntries(unlocks.map(u => [u, {}])) },
      texts: { en: ttEn },
    },
  };
}

test('sauberer Stand: keine Fehler, Zaehlung, Haupt-Kennung mit Set-Praefix', () => {
  const r = buildMetatftSet(fixture());
  assert.deepEqual(r.errors, []);
  assert.equal(r.counts.shop, 47);
  assert.equal(r.counts.unlocks, 1);
  const byId = new Map(r.active.champions.map(c => [c.apiName, c]));
  // TFT19_Ahri fuehrt DA_Ahri19 als assetName — DA_ hat das Set-Praefix der Traits.
  assert.equal(byId.get('DA_Ahri19').aliasOf, undefined);
  assert.equal(byId.get('TFT19_Ahri').aliasOf, 'DA_Ahri19');
  assert.equal(r.plannerCodes.DA_Ahri19, '100');
  assert.equal(r.plannerCodes.TFT19_Ahri, '100');
  assert.equal(byId.get('DA_Rakan19').unlock, true);
  assert.equal(byId.get('DA_Demonvision19_InfernalIdol').shop, false);
});

test('Wandel-Form <Unit>_<Synergie> bekommt die Synergie dazu', () => {
  const r = buildMetatftSet(fixture());
  const form = r.active.champions.find(c => c.apiName === 'DA_Sona19_KDA');
  assert.equal(form.aliasOf, 'DA_Sona19');
  assert.deepEqual(form.traits, ['Mosher', 'K/DA']);
  assert.deepEqual(r.active.champions.find(c => c.apiName === 'DA_Sona19').traits, ['Mosher']);
});

test('Stufen: Farben umgerechnet, kaputte Stufen raus, Text als (@MinUnits@)-Vorlage', () => {
  const r = buildMetatftSet(fixture());
  const mosher = r.active.traits.find(t => t.apiName === 'DA_Mosher19');
  assert.deepEqual(mosher.effects.map(t => [t.minUnits, t.style]), [[2, 1], [4, 3], [6, 5], [8, 6]]);
  assert.equal(mosher.desc, 'Moshers hit hard. (@MinUnits@) 10% (@MinUnits@) 20% (@MinUnits@) 30% (@MinUnits@) 50%');
  // MetaTFT ohne Stufen: aus den Textzeilen, Leiter Bronze → Silber.
  const kda = r.active.traits.find(t => t.apiName === 'DA_KDA19');
  assert.deepEqual(kda.effects.map(t => [t.minUnits, t.style]), [[3, 1], [5, 3]]);
  assert.match(kda.desc, /^K\/DA stars\. \(@MinUnits@\) A \(@MinUnits@\) B$/);
  // Unique ohne Zeilen: ganzer Text, kein Befund.
  assert.equal(r.active.traits.find(t => t.apiName === 'DA_Sona19_UniqueTrait').desc, 'Sona plays a song.');
  assert.ok(!r.warnings.some(w => w.includes('DA_Sona19_UniqueTrait')), r.warnings.join('\n'));
});

test('Items und Augments: Tags in CDragon-Woertern, Seltenheit als Stufe, Sprachen', () => {
  const r = buildMetatftSet(fixture());
  const emblem = r.items.find(i => i.apiName === 'DA_KDA19_Emblem');
  assert.deepEqual(emblem.associatedTraits, ['DA_KDA19']);
  assert.equal(emblem.desc, 'The holder gains the K/DA trait.');
  assert.ok(r.items.find(i => i.apiName === 'DA_Item1').tags.includes('component'));
  assert.deepEqual([r.augmentTiers.DA_Augment0, r.augmentTiers.DA_Augment1, r.augmentTiers.DA_Augment2], [1, 2, 3]);
  assert.equal(r.localeSets.de[0].champions.find(c => c.apiName === 'DA_Rakan19').name, 'Rakan (de)');
  // Fehlt die Sprache bei tactics.tools, bleibt der Text leer statt englisch.
  assert.equal(r.localeItems.de.get('DA_KDA19_Emblem').desc, '');
});

test('Bilder: vorhandene eigene Datei gewinnt, fehlende stehen in iconFiles', () => {
  const have = new Set(['/tft-extra/units/19/da_ahri19.png']);
  const r = buildMetatftSet({ ...fixture(), exists: p => have.has(p) });
  assert.equal(r.active.champions.find(c => c.apiName === 'DA_Ahri19').icon, '/tft-extra/units/19/da_ahri19.png');
  assert.equal(r.active.champions.find(c => c.apiName === 'DA_Rakan19').icon, '');
  const ahriMissing = r.iconFiles.find(f => f.id === 'DA_Ahri19');
  assert.equal(ahriMissing, undefined);
  const rakan = r.iconFiles.find(f => f.id === 'DA_Rakan19');
  assert.deepEqual(rakan.urls, ['https://cdn.metatft.com/file/metatft/champions/da_rakan19.png']);
  // Kopien bekommen kein eigenes Bild.
  assert.ok(!r.iconFiles.some(f => f.id === 'TFT19_Ahri'));
  // Augments: CommunityDragon-Bild vor eigenem, sonst MetaTFT.
  const cd = new Map([['DA_Augment1', { icon: 'assets/maps/tft/icons/augments/hexcore/x.png' }]]);
  const r2 = buildMetatftSet({ ...fixture(), cdItemsById: cd, exists: p => p === '/tft-extra/augments/19/da_augment2.png' });
  assert.equal(r2.augments.get('DA_Augment1').icon, 'assets/maps/tft/icons/augments/hexcore/x.png');
  assert.equal(r2.augments.get('DA_Augment2').icon, '/tft-extra/augments/19/da_augment2.png');
  assert.equal(r2.augments.get('DA_Augment3').icon, '');
  const aug = r2.iconFiles.filter(f => f.kind === 'augments').map(f => f.id);
  assert.ok(aug.includes('DA_Augment3') && !aug.includes('DA_Augment1') && !aug.includes('DA_Augment2'));
  assert.deepEqual(r2.iconFiles.find(f => f.id === 'DA_Augment3').urls, ['https://cdn.metatft.com/file/metatft/augments/da_augment3.png']);
});

test('harte Regeln: zu wenig Units/Items/Augments, falsches Set, Unlock ohne Unit, falsche Kosten', () => {
  assert.match(buildMetatftSet(fixture({ shop: 30 })).errors.join('|'), /nur 32 Shop-Units/);
  assert.match(buildMetatftSet(fixture({ items: 10 })).errors.join('|'), /nur 10 Items/);
  assert.match(buildMetatftSet(fixture({ augments: 20 })).errors.join('|'), /nur 20 Augments/);
  assert.match(buildMetatftSet({ ...fixture(), set: 20 }).errors.join('|'), /TFTSet19, erwartet TFTSet20/);
  assert.match(buildMetatftSet(fixture({ unlocks: ['DA_Gibtsnicht19'] })).errors.join('|'), /Unlocks ohne Shop-Unit: da_gibtsnicht19/);
  const bad = buildMetatftSet(fixture({ extraUnits: [{ apiName: 'DA_Odd19', name: 'Odd', cost: 6, traits: ['Mosher'], shopUnit: true, code: 'ccc' }] }));
  assert.match(bad.errors.join('|'), /DA_Odd19: Kosten 6/);
  const noCode = buildMetatftSet(fixture({ extraUnits: [{ apiName: 'DA_NoCode19', name: 'X', cost: 1, traits: ['Mosher'], shopUnit: true }] }));
  assert.match(noCode.errors.join('|'), /DA_NoCode19: kein Planner-Code/);
  assert.deepEqual(buildMetatftSet({ set: SET, mt: {}, tt: {} }).errors, ['MetaTFT en fehlt']);
});

test('Einzelteile: Praefix, Stufen, Zeilen, Platzhalter-Zahlen, Dateiformat, Unlocks', () => {
  assert.equal(setPrefixOf([{ apiName: 'DA_A19' }, { apiName: 'DA_B19' }, { apiName: 'TFT19_C' }]), 'DA_');
  assert.deepEqual(cleanTiers([{ minUnits: 7, maxUnits: 9, style: 6 }, { minUnits: 7, maxUnits: 25000, style: 9 }]),
    { tiers: [{ minUnits: 7, maxUnits: 25000, style: 9, variables: {} }], unknownStyles: [9] });
  // „(at 2)“ im Fliesstext ist keine Stufen-Zeile.
  assert.deepEqual(parseTierRows('Gain 5 (at 2) mana.<row>(2) A</row>').rows, [{ n: 2, text: 'A' }]);
  assert.equal(traitDescTemplate('X<row>(2) A</row>', [{ minUnits: 3 }]).matched, false);
  assert.equal(resolveCurveTags('Deal <TFTCurveTable row="Dmg" format="percent"/> damage', { Dmg: [[1, 0.25], [2, 0.5]] }), 'Deal 25%/50% damage');
  assert.equal(resolveCurveTags('Heal <TFTCurveTable row="Missing"/> HP', {}), null);
  assert.deepEqual(readAssigned('window.data19=JSON.parse(`{"units":{"a":1}}`);', 'data19'), { units: { a: 1 } });
  assert.deepEqual(readAssigned('window.s19Unitsi18n = {"a":"b}{"};', 's19Unitsi18n'), { a: 'b}{' });
  const ids = unlockIdsOf({ unlocks: { DA_Rakan19: {} }, units: { DA_Sona19: { unlock: { x: 1 } }, DA_Ahri19: {} } });
  assert.deepEqual([...ids].sort(), ['da_rakan19', 'da_sona19']);
  const champs = { DA_Sona19: {}, DA_Sona19_KDA: { aliasOf: 'DA_Sona19' }, DA_Ahri19: {} };
  assert.equal(markUnlocks(champs, ids), 1);
  assert.equal(champs.DA_Sona19_KDA.unlock, true);
  assert.equal(champs.DA_Ahri19.unlock, undefined);
});

test('Unlock-Bedingungen: Stufe nur aus dem Feld, Sprachen, Synergie-Bezug, Zahlen-Abgleich', () => {
  const traits = [
    { apiName: 'DA_Virtuosos19', name: 'Classical', icon: 'ASSETS/T_TraitIcon_19_Virtuoso.tex' },
    { apiName: 'DA_KDA19', name: 'K/DA', icon: 'ASSETS/T_TraitIcon_19_KDA.tex' },
    // Eigene Synergie einer Unit zaehlt nie als Bezug.
    { apiName: 'DA_Sona19_UniqueTrait', name: 'Producer', icon: 'ASSETS/T_TraitIcon_19_KDA.tex' },
  ];
  const unit = (apiName, unlock, extra = {}) => ({ apiName, assetNames: [], name: apiName, cost: 7, shopUnit: true, unlock, ...extra });
  const en = { traits, units: [
    unit('DA_Thresh19', { conditions: [{ text: 'Enemies spend 275 seconds Captivated by Classical.', description: 'Enemies spend <TFTCurveTable row="S"/> seconds Captivated by <img id="Icon.Virtuoso"/> Classical.' }] }),
    unit('DA_Rakan19', { conditions: [{ text: 'Win 4 combats in a row at Level 8+', description: 'Win' }, { text: 'Lose 3 combats in a row at Level 8+', description: 'Lose' }] }),
    unit('DA_Sona19', { levelRequired: 10, conditions: [{ text: 'K/DA champions are inspired 20 times.', description: '<img id="Icon.KDA"/> K/DA <img id="Icon.Unknown"/>' }] }),
    unit('DA_Ahri19', undefined),
  ] };
  const loc = (u, texts) => ({ ...u, unlock: u.unlock && { ...u.unlock, conditions: u.unlock.conditions.map((c, i) => ({ ...c, text: texts[i] })) } });
  const zh = { traits, units: [loc(en.units[0], ['敌人因【古典乐】而【沉醉】275秒。']), loc(en.units[1], ['在8级及以上连续赢得4场战斗']), loc(en.units[2], ['x']), en.units[3]] };
  const { info, warnings } = unlockInfoOf({ en, zh }, { ttUnits: { DA_Thresh19_unlock_0: 'Enemies spend 250 seconds Captivated by Classical.', DA_Rakan19_unlock_0: 'Win 4 combats in a row at Level 8+' } });
  assert.deepEqual(Object.keys(info).sort(), ['DA_Rakan19', 'DA_Sona19', 'DA_Thresh19']);
  // Rakans „Level 8+“ steht nur im Text: keine Stufe erfinden.
  assert.equal(info.DA_Rakan19.level, null);
  assert.equal(info.DA_Sona19.level, 10);
  assert.equal(info.DA_Rakan19.texts.en.length, 2);
  // zh mit 1 statt 2 Zeilen faellt weg, Hervorhebungen bleiben.
  assert.equal(info.DA_Rakan19.texts.zh, undefined);
  assert.deepEqual(info.DA_Thresh19.texts.zh, ['敌人因【古典乐】而【沉醉】275秒。']);
  // Classical ueber das Bild, K/DA ueber den Namen, die Unique-Synergie nie.
  assert.deepEqual(info.DA_Thresh19.keys, ['DA_Virtuosos19']);
  assert.deepEqual(info.DA_Sona19.keys, ['DA_KDA19']);
  assert.ok(warnings.some(w => /Thresh19.*275.*250/.test(w)));
  assert.ok(warnings.some(w => /Icon|Unknown/.test(w)));
  assert.ok(!warnings.some(w => /Rakan19: Zahlen/.test(w)));
  assert.deepEqual(unlockInfoOf({}).info, {});
});

test('Nur bei tactics.tools: neue Augments und Items mit Namen, Stufe und Sprachen (Set 19)', () => {
  const fx = fixture({ augments: 160 });
  // tactics.tools: alle MetaTFT-Augments plus zwei neue, eine interne Stufe ohne Runde.
  const ttAug = Object.fromEntries(Array.from({ length: 160 }, (_, i) => [`da_augment${i}`, { rank: 1, picks: [true, false, false] }]));
  ttAug.da_blindbox = { rank: 1, picks: [true, false, false] };
  ttAug.da_gaingoldplus = { rank: 2, picks: [false, false, true] };
  ttAug.da_19_pyramidscheme_level2 = { rank: 1, picks: [false, false, false] };
  fx.tt.data.augments = ttAug;
  fx.tt.data.items = { DA_Consumable_ItemRemover: {}, DA_Item2: {} };
  Object.assign(fx.tt.texts.en.augments, { da_blindbox: 'Blind Box', da_blindbox_desc: 'Open it.', da_gaingoldplus: 'Gain 28 Gold', da_19_pyramidscheme_level2: 'Pyramid Scheme, Level 2' });
  Object.assign(fx.tt.texts.en.items, { DA_Consumable_ItemRemover: 'Item Remover', DA_Consumable_ItemRemover_desc: 'Unequip all items.' });
  fx.tt.texts.de = {
    units: {}, traits: {},
    items: { DA_Consumable_ItemRemover: 'Gegenstandsentferner', DA_Item2: 'Gegenstand 2' },
    augments: { da_blindbox: 'Überraschungsbox', da_gaingoldplus: 'Du erhältst 28 Gold.' },
  };
  const cdItemsById = new Map([['DA_Consumable_ItemRemover', { apiName: 'DA_Consumable_ItemRemover', icon: 'ASSETS/Remover.tex', tags: ['Consumable'] }]]);

  const off = buildMetatftSet({ ...fx, cdItemsById });
  assert.equal(off.augments.has('DA_BlindBox'), false);
  assert.equal(off.items.some(i => i.apiName === 'DA_Consumable_ItemRemover'), false);

  const r = buildMetatftSet({ ...fx, cdItemsById, addTtOnly: true });
  assert.deepEqual(r.errors, []);
  assert.equal(r.counts.ttOnlyAugments, 2);
  assert.deepEqual([...r.augments.keys()].filter(k => !k.startsWith('DA_Augment')), ['DA_BlindBox', 'DA_GainGoldPlus']);
  assert.equal(r.augments.get('DA_BlindBox').desc, 'Open it.');
  assert.equal(r.augmentTiers.DA_GainGoldPlus, 2);
  assert.ok(r.active.augments.includes('DA_BlindBox'));
  // MetaTFTs Bildserver kennt die neuen Kennungen nicht: kein Abruf.
  assert.ok(!r.iconFiles.some(f => f.id === 'DA_BlindBox'));
  assert.equal(r.localeItems.de.get('DA_BlindBox').name, 'Überraschungsbox');
  // Schlusspunkt weg, sonst hielte der Bau den Namen fuer einen Satz.
  assert.equal(r.localeItems.de.get('DA_GainGoldPlus').name, 'Du erhältst 28 Gold');
  // Item nur bei tactics.tools: Name/Text von dort, Bild aus CDragon.
  const remover = r.items.find(i => i.apiName === 'DA_Consumable_ItemRemover');
  assert.equal(remover.name, 'Item Remover');
  assert.equal(remover.icon, 'ASSETS/Remover.tex');
  assert.ok(r.active.items.includes('DA_Consumable_ItemRemover'));
  assert.equal(r.localeItems.de.get('DA_Consumable_ItemRemover').name, 'Gegenstandsentferner');
  // MetaTFT mit englischem Namen in einer anderen Sprache: tactics.tools gewinnt.
  assert.equal(r.localeItems.de.get('DA_Item2').name, 'Gegenstand 2');
  assert.equal(r.localeItems.de.get('DA_Item3').name, 'Item 3');
});

test('Runden-Lueckenfueller aus MetaTFT: nur aktive ohne Runden, keine Kopien', async () => {
  const { fillStagesFromMetatft } = await import('./tft-metatft-source.mjs');
  const stages = { DA_A: ['2-1'] };
  const mt = [
    { apiName: 'DA_19_HundredPercentChanceOfSlay', rounds: ['3-2'] },
    { apiName: 'DA_A', rounds: ['4-2'] },
    { apiName: 'DA_Copy', rounds: ['2-1'] },
    { apiName: 'DA_Bad', rounds: ['Mid', ''] },
    { apiName: 'DA_Inactive', rounds: ['2-1'] },
  ];
  const bundle = {
    active: { augments: ['DA_19_HundredPercentChanceOfSlay', 'DA_A', 'DA_Copy', 'DA_Bad'] },
    augments: { DA_Copy: { aliasOf: 'DA_A' } },
  };
  assert.deepEqual(fillStagesFromMetatft(stages, mt, bundle), ['DA_19_HundredPercentChanceOfSlay']);
  assert.deepEqual(stages, { DA_A: ['2-1'], DA_19_HundredPercentChanceOfSlay: ['3-2'] }, 'tactics.tools-Runden bleiben');
  assert.deepEqual(fillStagesFromMetatft({}, null, bundle), []);
});

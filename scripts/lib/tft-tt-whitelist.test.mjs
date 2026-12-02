/**
 * tactics.tools als Beleg fuer die Augment- und Item-Listen (tft-tt-whitelist.mjs),
 * mit Beispieldaten in der Form des echten Set-19-Falls (02.12.2026).
 *
 * Lauf: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUGMENT_ID_CASE, MECHANIC_ITEMS_BY_SET, TT_MIN_AUGMENTS, activeItemsByEvidence, coversPrevious,
  fillAugmentIconsFromFamily, filterAugmentsByEvidence, markAugmentAliases, newAugmentIds, ttEvidence, ttTiers,
} from './tft-tt-whitelist.mjs';

// tactics.tools data<N>: Kennungen klein, picks = [2-1, 3-2, 4-2].
function ttData({ filler = TT_MIN_AUGMENTS } = {}) {
  const augments = {
    da_blindbox: { rank: 1, picks: [true, false, false] },
    da_blindboxplus: { rank: 1, picks: [false, true, false] },
    da_blindboxplusplus: { rank: 1, picks: [false, false, true] },
    da_blindboxii: { rank: 2, picks: [true, false, false] },
    da_gaingold: { rank: 2, picks: [true, true, true] },
    da_gaingoldplus: { rank: 2, picks: [false, false, true] },
    da_19_pyramidscheme_level2: { rank: 1, picks: [false, false, false] },
  };
  for (let i = 0; i < filler; i++) augments[`da_filler${i}`] = { rank: 1 + (i % 3), picks: [true, false, false] };
  const items = { DA_Consumable_ItemRemover: {}, DA_Item_IE: {} };
  for (let i = 0; i < 120; i++) items[`DA_Filler${i}`] = {};
  return { augments, items };
}

test('Beleg: nur Augments mit Runde, Stufe und Runden aus tactics.tools', () => {
  const ev = ttEvidence(ttData());
  assert.equal(ev.augments.has('da_19_pyramidscheme_level2'), false);
  assert.deepEqual(ev.augments.get('da_blindboxplusplus'), { rank: 1, stages: ['4-2'] });
  assert.deepEqual(ev.augments.get('da_gaingold').stages, ['2-1', '3-2', '4-2']);
  assert.equal(ev.augmentsOk, true);
  assert.equal(ev.itemsOk, true);
  // Zu duenn oder kaputt: kein Filter.
  assert.equal(ttEvidence(ttData({ filler: 10 })).augmentsOk, false);
  assert.equal(ttEvidence(null).augmentsOk, false);
  assert.equal(ttEvidence({ augments: { x: { picks: 'kaputt' } } }).augments.size, 0);
});

test('Deckung gegen die letzte Liste desselben Sets', () => {
  const ev = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  assert.equal(coversPrevious(ev, ['A', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']).ok, true);   // 90 %
  assert.equal(coversPrevious(ev, ['A', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x', 'y']).ok, false);  // 80 %
  assert.deepEqual(coversPrevious(ev, []), { ok: true, share: 1 });                                  // neues Set
});

test('Neue Kennungen: Schreibweise aus der Tabelle, sonst geraten und gemeldet', () => {
  const ev = ttEvidence(ttData());
  const existing = ['DA_GainGold', 'DA_VIPAccess', ...Array.from({ length: TT_MIN_AUGMENTS }, (_, i) => `DA_Filler${i}`)];
  const { ids, unknownCase } = newAugmentIds(ev, existing);
  assert.deepEqual(ids, ['DA_BlindBox', 'DA_BlindBoxII', 'DA_BlindBoxPlus', 'DA_BlindBoxPlusPlus', 'DA_GainGoldPlus']);
  assert.deepEqual(unknownCase, []);
  // Gibt es die Kennung schon (andere Schreibweise), wird nichts angelegt.
  assert.equal(newAugmentIds(ev, [...existing, 'DA_BLINDBOX']).ids.includes('DA_BlindBox'), false);
  const odd = newAugmentIds({ augments: new Map([['da_newthing', {}]]) }, []);
  assert.deepEqual(odd, { ids: ['DA_newthing'], unknownCase: ['DA_newthing'] });
  for (const [low, id] of Object.entries(AUGMENT_ID_CASE)) assert.equal(id.toLowerCase(), low);
});

test('Stufe aus tactics.tools nur fuer belegte Kennungen', () => {
  const ev = ttEvidence(ttData());
  assert.deepEqual(ttTiers(ev, ['DA_BlindBoxII', 'DA_LoadedDice', 'DA_19_PyramidScheme_Level2']), { DA_BlindBoxII: 2 });
});

test('Kopien Set 18: genau ein Eintrag mit Praefix, gleiche Stufe', () => {
  const augments = {
    DA_Patience: { name: 'Patience Is A Virtue', tier: 2 },
    TFT9_Augment_Patience: { name: 'Patience is a Virtue', tier: 2 },
    TFT_Augment_PatienceSilver: { name: 'Patience is a Virtue', tier: 1 },
    DA_NestingDollsPlus: { name: 'Nesting Dolls', tier: 1 },
    DA_NestingDollsPlusPlus: { name: 'Nesting Dolls', tier: 1 },
    TFT_Augment_NestingDolls: { name: 'Nesting Dolls', tier: 1 },
  };
  assert.equal(markAugmentAliases(augments, 'DA_'), 1);
  assert.equal(augments.TFT9_Augment_Patience.aliasOf, 'DA_Patience');
  assert.equal(augments.TFT_Augment_PatienceSilver.aliasOf, undefined);   // andere Stufe
  assert.equal(augments.TFT_Augment_NestingDolls.aliasOf, undefined);     // zwei aktuelle, ohne Endungs-Paarung
  assert.equal(markAugmentAliases(augments, ''), 0);
});

test('Kopien Set 19: Beleg statt Praefix, gleichnamige Familie ueber die Endung', () => {
  const augments = {
    DA_BlindBox: { name: 'Blind Box', tier: 1 }, DA_BlindBoxPlus: { name: 'Blind Box', tier: 1 },
    DA_BlindBoxPlusPlus: { name: 'Blind Box', tier: 1 },
    DA_VIPAccess: { name: 'Blind Box', tier: 1 }, DA_VIPAccessPlus: { name: 'Blind Box', tier: 1 },
    DA_VIPAccessPlusPlus: { name: 'Blind Box', tier: 1 },
    DA_BlindBoxII: { name: 'Blind Box II', tier: 2 }, DA_BlindBoxIIPlus: { name: 'Blind Box II', tier: 2 },
    DA_VIPAccessII: { name: 'Blind Box II', tier: 2 }, DA_VIPAccessIIPlus: { name: 'Blind Box II', tier: 2 },
    DA_KnowledgeDownloadI: { name: 'Knowledge Download', tier: 1 }, DA_KnowledgeDownload: { name: 'Knowledge Download', tier: 1 },
    DA_LoadedDice: { name: 'Loaded Dice', tier: 1 },
  };
  const ev = new Set(['da_blindbox', 'da_blindboxplus', 'da_blindboxplusplus', 'da_blindboxii', 'da_blindboxiiplus', 'da_knowledgedownloadi']);
  const isCurrent = id => ev.has(id.toLowerCase());
  // Ohne Endungs-Paarung bleiben die mehrdeutigen Gruppen offen.
  const copy = structuredClone(augments);
  assert.equal(markAugmentAliases(copy, isCurrent), 1);
  assert.equal(markAugmentAliases(augments, isCurrent, { pairBySuffix: true }), 6);
  assert.equal(augments.DA_VIPAccess.aliasOf, 'DA_BlindBox');
  assert.equal(augments.DA_VIPAccessPlus.aliasOf, 'DA_BlindBoxPlus');
  assert.equal(augments.DA_VIPAccessPlusPlus.aliasOf, 'DA_BlindBoxPlusPlus');
  assert.equal(augments.DA_VIPAccessII.aliasOf, 'DA_BlindBoxII');
  assert.equal(augments.DA_VIPAccessIIPlus.aliasOf, 'DA_BlindBoxIIPlus');
  assert.equal(augments.DA_KnowledgeDownload.aliasOf, 'DA_KnowledgeDownloadI');
  assert.equal(augments.DA_LoadedDice.aliasOf, undefined);
});

test('Aktive Augments: belegt oder Kopie eines belegten, sonst raus', () => {
  const ev = ttEvidence(ttData());
  const augments = { DA_VIPAccess: { aliasOf: 'DA_BlindBox' }, DA_LoadedDice: {}, DA_BlindBox: {} };
  const ids = ['DA_BlindBox', 'DA_VIPAccess', 'DA_LoadedDice', 'DA_19_PyramidScheme_Level2'];
  assert.deepEqual(filterAugmentsByEvidence(ids, augments, ev), ['DA_BlindBox', 'DA_VIPAccess']);
});

test('Aktive Items: Beleg, gespielt, Ausnahme oder Alias; die alte Abkuerzung ist weg', () => {
  const ev = ttEvidence(ttData());
  const items = {
    DA_Item_IE: {}, DA_Artifact_SnipersFocus: {}, DA_Consumable_ItemRemover: {}, DA_ScissorSalvager: {},
    TFT_Item_Played: {}, DA_Artifact_Hullcrusher: {}, Missing_Exception: undefined,
  };
  const out = activeItemsByEvidence({
    rawActive: ['DA_Item_IE', 'DA_Artifact_SnipersFocus', 'DA_ScissorSalvager', 'TFT_Item_Played'],
    items, evidence: ev, played: new Set(['TFT_Item_Played']),
    exceptions: ['DA_ScissorSalvager', 'Missing_Exception'], aliases: ['DA_Artifact_Hullcrusher'],
  });
  assert.deepEqual(out, ['DA_Artifact_Hullcrusher', 'DA_Consumable_ItemRemover', 'DA_Item_IE', 'DA_ScissorSalvager', 'TFT_Item_Played']);
  assert.ok(MECHANIC_ITEMS_BY_SET[19].includes('TFT_Consumable_ChampionDuplicator_I'));
});

test('Bilder neuer Kennungen: erst die Kopie, dann die Familien-Basis, nie leer gesetzt', () => {
  const has = icon => !!icon && !/missing-t\d/.test(icon);
  const augments = {
    DA_BlindBox: { icon: '' }, DA_VIPAccess: { icon: '/a/vip.png', aliasOf: 'DA_BlindBox' },
    DA_GainGoldPlus: { icon: '' }, DA_GainGold: { icon: '/a/gold.png' },
    DA_BundleOShroomsSilver: { icon: 'missing-t1' }, DA_BundleOShrooms: { icon: '/a/shroom.png', aliasOf: 'DA_BundleOShroomsGold' },
    DA_Lonely: { icon: '' }, DA_Fine: { icon: '/a/fine.png' },
  };
  const n = fillAugmentIconsFromFamily(augments, Object.keys(augments), has);
  assert.equal(n, 3);
  assert.equal(augments.DA_BlindBox.icon, '/a/vip.png');
  assert.equal(augments.DA_GainGoldPlus.icon, '/a/gold.png');
  assert.equal(augments.DA_BundleOShroomsSilver.icon, '/a/shroom.png');
  assert.equal(augments.DA_Lonely.icon, '');
  assert.equal(augments.DA_Fine.icon, '/a/fine.png');
});

// Abschrift der Set-18-Loot-Tabellen (Little Buddy Bot, Bilder je Tabelle mit Stand in `patch`).
// Unveraendert aus scripts/import-tft-tables.mjs verschoben (02.12.2026); der Golden-Test
// set18.test.mjs prueft, dass das Ergebnis der Datei public/tft-loot-tables-18.json gleicht.
// Coven und Wisps sind mit Set 19 entfallen und stehen hier nicht mehr.

export const SET18_SOURCE = { name: 'Little Buddy Bot', url: 'https://www.littlebuddybot.com' };

// CDragon (latest + PBE, 2026-09-28) liefert fuer Trait Ladder nur den Platzhalter missing-t3; Bild von
// tactics.tools (ap.tft.tools/img/augments/DA_TraitLadder3.png).
export const SET18_OVERRIDES = {
  DA_TraitLadder: { name: 'Trait Ladder', icon: '/tft-extra/augments/18/DA_TraitLadder.webp' },
};

export function set18Tables(b) {
  const {
    resolve, R, gold, xp, reroll, orb, champ, item, anvil, comp, fullItem, radiant, emblem, remover, gremover,
    reforger, lucky, rlucky, thief, rthief, crown, cape, shield, lesserDup, dup, row, sub, table, B, T,
  } = b;
  // ---------- Loot-Tabellen (Reihenfolge = Anzeige) ----------

  const tables = [
    // 8 Traits: Bild „components ×2", Riot-Notes 18.4 „2 Different Components".
    table('traitladder', 'DA_TraitLadder', '18.4', '2', [sub(null, [
      ...T(2, [[null, [gold(1), reforger()]]]),
      ...T(3, [[null, [gold(3)]]]),
      ...T(4, [[null, [gold(5)]]]),
      ...T(5, [[null, [comp()]]]),
      ...T(6, [[50, [gold(7)]], [50, [orb(3, 2)]]]),
      ...T(7, [[null, [gold(2), anvil('component')]]]),
      ...T(8, [[57, [R('uniqueComponents', 2)]], [43, [anvil('full')]]]),
      ...T(9, [[null, [gold(2), orb(5, 2)]]]),
      ...T(10, [[null, [gold(18)]]]),
      ...T(11, [[null, [R('tacticianItem')]]]),
      ...T(12, [[null, [orb(4, 3), lucky()]]]),
      ...T(13, [[null, [gold(8), comp(4), remover()]]]),
      ...T(14, [[null, [gold(10), item('DA_MasterworkUpgrade')]]]),
    ])]),

    // Gewichte aus Riots BoosterPack{1,2,3}Distribution (map22, CDragon latest,
    // 2026-09-27). Inhalte decken sich mit dem LBB-Bild 18.1; einzige Abweichung
    // Pack+ letzte Zeile: Riot 3, Bild 4.
    table('booster', 'DA_BoosterPack', '18.3', '2 / 3 / 4', [
      sub({ t: 'booster', api: 'DA_BoosterPack', name: resolve('DA_BoosterPack').name, stage: 2 }, [
        row(13.5, B([1], [2], [3, 3])), row(13.5, B([1, 2], [2, 2], [3], [1, 1, 2])),
        row(13.5, B([1, 2], [2, 2], [3], [3])), row(13.5, B([1, 3], [3, 2], [1, 1, 2])),
        row(13.5, B([1, 2], [2, 2], [3, 2])), row(13.5, B([1], [2], [3], [1, 2, 2])),
        row(8, B([1], [2], [3], [2, 1, 2])), row(8, B([1], [2], [3], [2, 1, 2])),
        row(1.5, B([1], [2], [3, 1, 2])), row(1.5, B([1, 3], [2], [3], [4])),
      ]),
      sub({ t: 'booster', api: 'DA_BoosterPackPlus', name: resolve('DA_BoosterPackPlus').name, stage: 3 }, [
        row(11, B([2, 2], [4, 2], [2, 1, 2])), row(11, B([2], [3, 2], [4], [2, 1, 2])),
        row(11, B([2], [4], [1, 4, 2])), row(11, B([1], [3, 3], [4, 2])),
        row(11, B([2, 2], [4, 2], [1, 2, 2])), row(11, B([2], [3, 2], [4], [2, 1, 2])),
        row(10, B([2], [3], [4], [1, 1, 3])), row(8, B([2], [3], [4], [3, 1, 2])),
        row(8, B([1], [2, 2], [4], [3, 1, 2])), row(5, B([2, 3], [4, 3])),
        row(3, B([3, 3], [4], [5])),
      ]),
      sub({ t: 'booster', api: 'DA_BoosterPackPlusPlus', name: resolve('DA_BoosterPackPlusPlus').name, stage: 4 }, [
        row(12, B([3], [5], [2, 1, 3])), row(12, B([1], [2], [5], [3, 1, 2], [3, 1, 2])),
        row(12, B([5], [1, 1, 2], [1, 1, 2], [2, 1, 2], [3, 1, 2])), row(12, B([4], [5], [5], [2, 1, 2], [2, 1, 2])),
        row(12, B([4, 4], [5, 2])), row(12, B([4, 3], [5], [1, 1, 2], [2, 1, 2])),
        row(12, B([1], [3, 2], [5, 2], [1, 1, 3])), row(4, B([3, 2], [5, 4])),
        row(4, B([3], [5], [1, 1, 3], [1, 1, 3])), row(4, B([5], [3, 1, 2], [4, 1, 2])),
        row(3, B([3], [5], [2, 1, 2], [4, 1, 2])), row(1, B([1], [3], [3], [4], [5, 1, 2])),
      ]),
    ]),

    table('frontline', 'DA_FrontlineFoundation', '18.3', '2', [sub(null, [
      row(null, [champ('DA_18_Kobuko', 1, 2), item('DA_18_EmblemBrawler')]),
      row(null, [champ('DA_18_Leona', 1, 2), item('DA_18_EmblemDefender')]),
      row(null, [champ('DA_18_Yorick', 1, 2), item('DA_18_EmblemJuggernaut')]),
      row(null, [champ('DA_18_RekSai', 1, 2), item('DA_18_EmblemBrawler')]),
      row(null, [champ('DA_18_Ornn', 1, 2), item('DA_18_EmblemDefender')]),
      row(null, [champ('DA_18_Rakan', 1, 2), item('DA_18_EmblemVanguard')]),
    ])]),

    table('backline', 'DA_BacklineBlueprint', '18.1', '2', [sub(null, [
      row(null, [champ('DA_18_Azir'), item('DA_18_EmblemExecutioner')]),
      row(null, [champ('DA_18_Cassiopeia'), item('DA_18_EmblemSpellweaver')]),
      row(null, [champ('DA_18_Diana'), item('DA_18_EmblemSlayer')]),
      row(null, [champ('DA_CrimsonRaptor18'), item('DA_18_EmblemRapidfire')]),
      row(null, [champ('DA_18_Tristana'), item('DA_18_EmblemHunter')]),
    ])]),

    table('slightly', 'DA_SlightlyMagicRoll', '18.1', '2', [sub(null, [
      row(null, [reroll(6)], { t: 'face', n: 1 }),
      row(null, [gold(10)], { t: 'face', n: 2 }),
      row(null, [gold(3), orb(2, 1, 2)], { t: 'face', n: 3 }),
      row(null, [fullItem(), reforger()], { t: 'face', n: 4 }),
      row(null, [R('hp', 1, { v: 160 })], { t: 'face', n: 5 }),
      row(null, [emblem()], { t: 'face', n: 6 }),
    ])]),

    table('magicroll', 'DA_MagicRoll', '18.2', '3', [sub(null, [
      row(25, [R('hp', 1, { v: 250 })], { t: 'sum', v: '4-8' }),
      row(36, [orb(1, 1, 2), orb(2, 2, 2), orb(3, 1, 2)], { t: 'sum', v: '9-11' }),
      row(32, [R('sameComponent', 4), reforger()], { t: 'sum', v: '12-15' }),
      row(4, [item('DA_Component_FryingPan'), comp(2)], { t: 'sum', v: '16-17' }),
      row(1.4, [R('goldRange', 1, { v: '4-6' }), lesserDup(3)], { t: 'combo', v: '111 / 222 / 333' }),
      row(1.4, [cape()], { t: 'combo', v: '444 / 555 / 666' }),
      row(0.5, [R('specialEgg', 1, { turns: 3, contents: [gold(5), orb(5, 2), crown()] })], { t: 'combo', v: '626' }),
    ])]),

    table('expected', 'DA_ExpectedUnexpectedness', '18.5', '2', [
      sub({ t: 'stage', n: 2 }, [row(36, [orb(4, 2)]), row(32, [anvil('component', 2), reforger(3)]), row(25, [gold(9)]), row(4, [anvil('artifact')]), row(3, [crown()])]),
      sub({ t: 'stage', n: 3 }, [row(36, [gold(5), lesserDup(2)]), row(32, [gold(3), anvil('full')]), row(25, [gold(15)]), row(4, [comp(3)]), row(3, [emblem(2)])]),
      sub({ t: 'stage', n: 4 }, [row(36, [gold(3), orb(5, 2)]), row(32, [gold(5), lucky()]), row(25, [gold(18)]), row(4, [fullItem(), comp(2)]), row(3, [orb(5, 3), dup()])]),
    ]),

    table('goldenegg', 'DA_GoldenEgg', '18.2', '4', [sub(null, [
      row(15, [gold(88), crown()]),
      row(15, [gold(10), crown(), radiant(2)]),
      row(15, [gold(30), crown(2), thief()]),
      row(15, [gold(25), crown(), rthief(), thief()]),
      row(10, [gold(10), crown(), radiant(), R('artifact'), fullItem(), remover()]),
      row(10, [gold(30), crown(), orb(5, 4), dup(2)]),
      row(10, [gold(25), item('DA_Artifact_InfinityForce'), item('DA_Artifact_ZhonyasParadox'), item('DA_Artifact_TheIndomitable'), dup(), remover(2)]),
      row(10, [gold(10), crown(), item('DA_InfinityEdge'), item('DA_JeweledGauntlet'), item('DA_StrikersFlail'), item('DA_HandOfJustice'), item('DA_Quicksilver'), remover()]),
    ])]),

    table('chaos', 'DA_CallToChaos', '18.1', '4', [sub(null, [
      row(11, [gold(58)]), row(11, [xp(64)]), row(11, [reroll(40)]),
      row(11, [anvil('full'), item('DA_GoldenEgg')]),
      row(11, [gold(8), rlucky(), remover()]),
      row(11, [anvil('component', 2), item('DA_Component_FryingPan'), item('DA_Component_Spatula')]),
      row(11, [thief(3), remover()]),
      row(11, [lucky(3), remover()]),
      row(11, [R('uniqueComponents', 6)]),
    ])]),
  ];
  return tables;
}

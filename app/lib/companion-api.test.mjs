/**
 * Zuschnitt der Overwolf-App-Antworten (companion-api.ts).
 *
 * Geprueft wird, was die App sonst falsch anzeigen wuerde: Mitspieler-Zeilen
 * oder Augments im eigenen Verlauf, relative Bildpfade, die in der App ins
 * Leere zeigen, und Rezepte fuer Items, die gar keine Rezepte sind.
 *
 * Lauf: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  absoluteUrl,
  buildCompanionVs,
  companionStats,
  memberKeyOf,
  rerollPlan,
  resolveBoard,
  toCompanionLookups,
  unitsAtPlayerLevel,
  toCompanionMatch,
  pickLobbyAccount,
  toLobbyEntry,
  COMPANION_CORS_HEADERS,
  SITE_ORIGIN,
} from './companion-api.ts';

test('absoluteUrl: relative Pfade bekommen die Seite davor, absolute bleiben', () => {
  assert.equal(absoluteUrl('/api/img/a.png'), `${SITE_ORIGIN}/api/img/a.png`);
  assert.equal(absoluteUrl('https://x.org/a.png'), 'https://x.org/a.png');
  assert.equal(absoluteUrl(null), null);
  assert.equal(absoluteUrl(''), null);
});

test('CORS: offen fuer alle Herkuenfte, nur lesend', () => {
  assert.equal(COMPANION_CORS_HEADERS['Access-Control-Allow-Origin'], '*');
  assert.equal(COMPANION_CORS_HEADERS['Access-Control-Allow-Methods'], 'GET, OPTIONS');
});

test('toCompanionMatch: nur die eigene Zeile, keine Augments, aktive Traits zuerst', () => {
  const m = {
    matchId: 'EUW1_1',
    gameDatetime: 1000,
    queueId: 1100,
    participants: [
      { puuid: 'other', placement: 1, units: [{ characterId: 'X' }] },
      {
        puuid: 'me',
        placement: 4,
        level: 8,
        augments: ['DA_Augment_Secret'],
        traits: [
          { name: 'T_off', numUnits: 1, style: 0 },
          { name: 'T_bronze', numUnits: 2, style: 1 },
          { name: 'T_gold', numUnits: 4, style: 3 },
        ],
        units: [{ characterId: 'A', tier: 2, itemNames: ['I1'] }, { characterId: 'B' }],
      },
    ],
  };
  const out = toCompanionMatch(m, 'me');
  assert.equal(out.placement, 4);
  assert.deepEqual(out.traits.map(t => t.id), ['T_gold', 'T_bronze']);
  assert.deepEqual(out.units, [{ id: 'A', star: 2, items: ['I1'] }, { id: 'B', star: 1, items: [] }]);
  assert.ok(!JSON.stringify(out).includes('Augment'));
  assert.ok(!JSON.stringify(out).includes('other'));
});

test('toCompanionMatch: Spiel ohne eigene Zeile faellt weg', () => {
  assert.equal(toCompanionMatch({ matchId: 'x', participants: [{ puuid: 'a', placement: 1 }] }, 'me'), null);
  assert.equal(toCompanionMatch({ participants: [{ puuid: 'me', placement: 1 }] }, 'me'), null);
});

test('toCompanionLookups: nur Set-Champions, alle aktiven Items ausser Augmenten', () => {
  const assets = {
    set: 18,
    iconBase: 'https://raw.communitydragon.org/latest/game/',
    champions: {
      U1: { name: 'Unit', cost: 3, icon: 'u.png', tile: '/api/img/u.png', traits: ['T1'] },
      M1: { name: 'Monster', cost: 0, icon: 'm.png', traits: [] },
    },
    items: {
      C1: { name: 'Comp1', icon: 'c1.png', tags: ['component'] },
      C2: { name: 'Comp2', icon: 'c2.png', tags: ['component'] },
      F1: { name: 'Full', icon: 'f1.png', composition: ['C1', 'C2'] },
      R1: { name: 'Radiant', icon: 'r1.png', composition: ['F1'] },
      N1: { name: 'Not active', icon: 'n1.png', composition: ['C1', 'C1'] },
      A1: { name: 'Artifact', icon: 'assets/maps/tft/icons/items/hexcore/a1.png' },
      Z1: { name: 'Aftershock', icon: 'assets/ux/tft/hud/zaps/wands/z1.png' },
      E1: { name: 'Emblem', icon: 'e1.png', composition: ['X'] },
      DA_18_EmblemFooAugment: { name: 'Foo Emblem', icon: 'e2.png' },
    },
    traits: { T1: { name: 'Trait', icon: 't.png' } },
    augments: {},
    active: { items: ['C1', 'C2', 'F1', 'R1', 'A1', 'Z1', 'E1', 'DA_18_EmblemFooAugment'] },
  };
  const l = toCompanionLookups(assets);
  assert.deepEqual(Object.keys(l.champions), ['U1']);
  assert.equal(l.champions.U1.icon, `${SITE_ORIGIN}/api/img/u.png`);
  assert.deepEqual(Object.keys(l.items).sort(), ['A1', 'C1', 'C2', 'DA_18_EmblemFooAugment', 'E1', 'F1', 'R1']);
  assert.deepEqual(l.items.F1.recipe, ['C1', 'C2']);
  assert.equal(l.items.R1.recipe, undefined);
  assert.equal(l.items.C1.component, true);
  assert.equal(l.shopOdds[9].length, 5);
});

test('toCompanionMatch mit lobby: alle Spieler nach Platz, ohne Augments', () => {
  const m = {
    matchId: 'EUW1_2',
    gameDatetime: 2000,
    queueId: 1090,
    participants: [
      { puuid: 'me', placement: 3, level: 8, augments: ['DA_Augment_X'], units: [{ characterId: 'A' }] },
      { puuid: 'p1', riotIdName: 'Eins', placement: 1, level: 9, units: [{ characterId: 'B', tier: 3, itemNames: ['I1'] }] },
    ],
  };
  const out = toCompanionMatch(m, 'me', { lobby: true });
  assert.deepEqual(out.lobby.map(p => [p.puuid, p.placement, p.name]), [['p1', 1, 'Eins'], ['me', 3, null]]);
  assert.deepEqual(out.lobby[0].units, [{ id: 'B', star: 3, items: ['I1'] }]);
  assert.ok(!JSON.stringify(out).includes('Augment'));
  assert.equal(toCompanionMatch(m, 'me').lobby, undefined);
});

test('memberKeyOf: Familien-Schluessel ohne Stufe, Stern und Augment', () => {
  assert.equal(memberKeyOf('T_Star@6_Lulu*3~twotanky'), 'T_Star__Lulu');
  assert.equal(memberKeyOf('kaputt'), null);
});

test('buildCompanionVs: beide Richtungen, Zwei-Carry-Mitglieder zaehlen zur Comp, ab Mindest-Spielen', () => {
  const comps = [
    { key: 'A__x', members: ['A__x', 'A__y'] },
    { key: 'B__z', members: ['B__z'] },
  ];
  const pairs = [
    { a_key: 'A@4_x', b_key: 'B@6_z', games: 20, a_better: 15 },
    { a_key: 'A@6_y*3', b_key: 'B@4_z', games: 20, a_better: 5 },
    { a_key: 'A@4_x', b_key: 'A@6_y', games: 50, a_better: 25 }, // gleiche Comp
    { a_key: 'C@4_q', b_key: 'B@4_z', games: 99, a_better: 50 }, // nicht in der Liste
  ];
  const vs = buildCompanionVs(comps, pairs);
  assert.deepEqual(vs['A__x']['B__z'], [40, 0.5]);
  assert.deepEqual(vs['B__z']['A__x'], [40, 0.5]);
  assert.equal(vs['A__x']['A__x'], undefined);
  assert.deepEqual(buildCompanionVs(comps, pairs, 41), {});
});

test('resolveBoard: staerkster Anteil zuerst, Ausweichen ins naechste Feld, immer gleich', () => {
  const shares = {
    U1: [{ cell: 3, share: 0.9 }],
    U2: [{ cell: 3, share: 0.6 }, { cell: 10, share: 0.2 }],
    U3: [{ cell: 3, share: 0.5 }],
    U4: [],
  };
  const out = resolveBoard(['U3', 'U2', 'U1', 'U4'], shares);
  assert.deepEqual(out, [{ unit: 'U1', cell: 3 }, { unit: 'U2', cell: 10 }, { unit: 'U3', cell: 2 }]);
  assert.deepEqual(resolveBoard(['U1', 'U2', 'U3'], shares), out);
});

test('companionStats: gerundet, fehlende Werte null', () => {
  assert.deepEqual(companionStats({ games: 12, avgPlacement: 4.256, top4Rate: 0.51234, top1Rate: null }),
    { games: 12, avg: 4.26, top4: 0.512, win: null });
});

test('rerollPlan: Carry bis 3 Kosten mit Familien-3-Sterne-Anteil ab 0,55, Stufe aus den Kosten', () => {
  const cost = { A: 3, B: 2, C: 4, D: 1 };
  const variants = [
    { typicalUnits: [{ characterId: 'A', gamesWithUnit: 100, star3Games: 70 }, { characterId: 'C', gamesWithUnit: 100, star3Games: 90 }] },
    { typicalUnits: [{ characterId: 'A', gamesWithUnit: 100, star3Games: 50 }, { characterId: 'B', gamesWithUnit: 100, star3Games: 40 }] },
  ];
  // A: 120/200 = 0,6 -> Reroll auf 7; C kostet 4 -> zaehlt nicht; B 0,4 -> zu wenig.
  assert.deepEqual(rerollPlan(['A', 'B', 'C'], variants, id => cost[id]), { level: 7, targets: ['A'] });
  // Nur Units aus der Kandidatenliste zaehlen.
  assert.equal(rerollPlan(['B', 'C'], variants, id => cost[id]), null);
  // Hoechster Anteil entscheidet die Stufe, gleiche Kosten kommen mit.
  const v2 = [{ typicalUnits: [
    { characterId: 'A', gamesWithUnit: 100, star3Games: 60 },
    { characterId: 'D', gamesWithUnit: 100, star3Games: 90 },
  ] }];
  assert.deepEqual(rerollPlan(['A', 'D'], v2, id => cost[id]), { level: 5, targets: ['D'] });
  // Zu wenige Spiele -> kein Reroll.
  assert.equal(rerollPlan(['D'], [{ typicalUnits: [{ characterId: 'D', gamesWithUnit: 4, star3Games: 4 }] }], id => cost[id]), null);
});

test('unitsAtPlayerLevel: die haeufigsten Units auf der Stufe, hoechstens so viele wie die Stufe', () => {
  const units = [
    { characterId: 'A', levelGames: { 7: 50, 8: 10 } },
    { characterId: 'B', levelGames: { 7: 80 } },
    { characterId: 'C', levelGames: { 8: 30 } },
    { characterId: 'D', levelGames: { 7: 50 } },
    { characterId: 'E' },
  ];
  assert.deepEqual(unitsAtPlayerLevel(units, 7), ['B', 'A', 'D']);
  assert.deepEqual(unitsAtPlayerLevel(units, 8), ['C', 'A']);
  assert.deepEqual(unitsAtPlayerLevel(units.concat(Array.from({ length: 10 }, (_, i) => ({ characterId: `X${i}`, levelGames: { 5: i + 1 } }))), 5).length, 5);
});

test('pickLobbyAccount: Tag ohne Gross/Klein, Region der Partie zuerst, sonst erster Treffer', () => {
  const hits = [
    { puuid: 'a', tagLine: 'EUW', region: 'na1', tier: 'GOLD', division: 'I', lp: 10 },
    { puuid: 'b', tagLine: 'euw', region: 'euw1', tier: null, division: null, lp: null },
    { puuid: 'c', tagLine: 'KR1', region: 'kr', tier: null, division: null, lp: null },
  ];
  assert.equal(pickLobbyAccount(hits, 'EUW', 'EUW1')?.puuid, 'b');
  assert.equal(pickLobbyAccount(hits, 'euw', null)?.puuid, 'a');
  assert.equal(pickLobbyAccount(hits, 'EUW', 'kr')?.puuid, 'a');
  assert.equal(pickLobbyAccount(hits, 'TR1', 'tr1'), null);
});

test('toLobbyEntry: Rang, Platzierungen und haeufigste Carries; unbekannt = leer', () => {
  const acc = { puuid: 'a', tagLine: 'EUW', region: 'euw1', tier: 'MASTER', division: 'I', lp: 120 };
  const games = [
    { placement: 1, carry: 'X' }, { placement: 5, carry: 'Y' }, { placement: 2, carry: 'X' },
    { placement: 8, carry: null }, { placement: 3, carry: 'Z' }, { placement: 4, carry: 'W' },
  ];
  const e = toLobbyEntry('A#EUW', acc, games);
  assert.deepEqual(e.recent, [1, 5, 2, 8, 3, 4]);
  assert.deepEqual(e.carries, [{ unit: 'X', games: 2 }, { unit: 'Y', games: 1 }, { unit: 'Z', games: 1 }]);
  assert.equal(e.found, true);
  assert.equal(e.tier, 'MASTER');
  const none = toLobbyEntry('B#EUW', null, []);
  assert.deepEqual(none, { name: 'B#EUW', found: false, tier: null, division: null, lp: null, recent: [], carries: [] });
});

// --- Ab App 0.9: Comp-Liste mit den Filtern der Seite (?list=2) -------------
import { companionListInnerQuery, companionListQuery, companionListV2 } from './companion-api.ts';

test('list=2: nur mit Schalter, Abschalter COMPANION_LIST_V2=0', () => {
  assert.equal(companionListV2(new URLSearchParams('list=2'), undefined), true);
  assert.equal(companionListV2(new URLSearchParams('list=2'), '0'), false);
  assert.equal(companionListV2(new URLSearchParams('tiers=2'), undefined), false);
});

test('list=2: Filter mit den Grenzen der Seite, Unsinn faellt auf den Standard', () => {
  const q = companionListQuery(new URLSearchParams('patch=19.1b&bucket=master_plus&days=5&region=euw1&sort=pick'));
  assert.deepEqual(q, { patch: 'current', bucket: 'master_plus', days: 5, region: 'euw1' });
  // Kein Vorpatch in der App (User 05.12.2026): auch gespeicherte Altwerte von 0.9.0 werden `current`.
  assert.equal(companionListQuery(new URLSearchParams('patch=previous')).patch, 'current');
  const d = companionListQuery(new URLSearchParams('patch=../x&bucket=quatsch&days=99&region=EU%20W'));
  assert.deepEqual(d, { patch: 'current', bucket: 'all', days: 7, region: 'all' });
  assert.equal(companionListQuery(new URLSearchParams('')).days, 3);
});

test('list=2: innere Abfrage gleicht der Listen-Adresse der Seite', () => {
  const s = companionListInnerQuery({ patch: 'current', bucket: 'all', days: 3, region: 'all' });
  assert.equal(s, 'patch=current&bucket=all&days=3&region=all&source=data');
});

// --- Ab App 0.10: Units-Liste wie /tft/units (?list=2) ----------------------
import { companionUnitList } from './companion-api.ts';

test('units list=2: gezeigte Formen, Buchstaben zuerst, Item-Farbe, Artefakte gefiltert, Zwillinge', () => {
  const assets = {
    set: 98,
    champions: {
      DA_A1: { name: 'Akali', cost: 3, traits: ['KDA', 'Assassin'], icon: '/tft-extra/a1.png' },
      DA_A2: { name: 'Akali', cost: 3, traits: ['TrueDamage', 'Assassin'], icon: '/tft-extra/a2.png' },
      DA_Lux: { name: 'Lux', cost: 2, traits: ['Mage'], icon: 'ASSETS/Characters/TFT98_Lux/Lux.png' },
      DA_LuxFire: { name: 'Lux', cost: 2, traits: ['Fire'], icon: 'ASSETS/Characters/TFT98_Lux/Lux.png' },
      DA_Low: { name: 'Low', cost: 1, traits: [], icon: '/tft-extra/low.png' },
    },
    items: {},
  };
  const row = (id, games, avg, extra = {}) => ({ characterId: id, games, avgPlacement: avg, top4Rate: 0.5, top1Rate: 0.1, pickRate: 0.0123456, ...extra });
  const rows = [
    row('DA_Low', 50, 2.0),                       // unter 200 Spielen → ohne Buchstaben, ans Ende
    row('DA_A1', 1000, 4.1),
    row('DA_A2', 900, 4.3),
    row('DA_Lux', 800, 4.5, {
      topItems: [
        { item: 'I1', games: 400, avgPlacement: 4.0, top4Rate: 0.6 },   // besser als Schnitt (4,33)
        { item: 'I2', games: 300, avgPlacement: 4.8, top4Rate: 0.4 },   // schlechter
        { item: 'I3', games: 20, avgPlacement: 1.0, top4Rate: 0.9 },    // unter 30 Kopien: kein Wert
      ],
      artifacts: [{ item: 'X1', games: 40, avgPlacement: 3.0 }, { item: 'X2', games: 10, avgPlacement: 3.0 }],
    }),
    row('DA_LuxFire', 100, 4.0),                  // gleiche Form, weniger Spiele → nicht gezeigt
  ];
  const out = companionUnitList(rows, assets);
  assert.deepEqual(out.map(r => r.id), ['DA_A1', 'DA_A2', 'DA_Lux', 'DA_Low']);
  assert.deepEqual(out.map(r => r.tier), ['S', 'A', 'B', null]);
  assert.equal(out[0].twin, 'KDA');
  assert.equal(out[1].twin, 'TrueDamage');
  assert.equal(out[2].twin, undefined);
  assert.equal(out[0].pick, 0.012); // 3 Stellen = Anzeige der Seite (1,2 %)
  const lux = out[2];
  assert.deepEqual(lux.items.map(i => [i.id, i.tone ?? null, i.avg ?? null]), [['I1', 'b', 4], ['I2', 'w', 4.8], ['I3', null, null]]);
  assert.deepEqual(lux.artifacts.map(i => i.id), ['X1'], 'unter 30 Kopien bzw. 2 % faellt weg');
  assert.equal(lux.emblems, undefined);
});

test('lookups v=2: Schloss, Item-Art, Item-Text je Sprache mit Rueckfall, Unlock-Bedingungen, Schalter', async () => {
  const { toCompanionLookupsV2 } = await import('./companion-api.ts');
  const assets = {
    set: 19,
    iconBase: 'https://raw.communitydragon.org/latest/game/',
    champions: {
      U1: { name: 'Unit', cost: 3, icon: 'u.png', traits: ['T1'], names: { de: 'Einheit' } },
      L1: { name: 'Locked', cost: 7, icon: 'l.png', traits: ['T1'], unlock: true,
        unlockInfo: { level: 8, keys: ['T1'], texts: { en: ['Win with 4 T1'], de: ['Gewinne mit 4 T1'] } } },
    },
    items: {
      F1: { name: 'Full', icon: 'f1.png', composition: ['C1', 'C2'], desc: 'Bundle desc', names: { de: 'Voll', ko: '' } },
      P1: { name: 'Potion', icon: 'p1.png' },
      DA_FooRadiant: { name: 'Radiant', icon: 'r.png', desc: '' },
    },
    traits: { T1: { name: 'Trait', icon: 't.png', names: { de: 'Synergie' } } },
    augments: {},
    active: { items: ['F1', 'P1', 'DA_FooRadiant'] },
  };
  const texts = { items: { F1: { i18n: {
    en: { name: 'Full', desc: 'English text', stats: '15 %i:scaleAD% 10% %i:scaleAS%' },
    de: { name: 'Voll', desc: 'Deutscher Text', stats: '15 %i:scaleAD% 10% %i:scaleAS%' },
  } } } };
  const features = { units: true, items: true, unlocks: true, tables: false, build: true, unitBuilds: true };
  const de = toCompanionLookupsV2(assets, { lang: 'de', texts, features });
  assert.equal(de.lang, 'de');
  assert.deepEqual(de.features, features);
  assert.equal(de.champions.L1.lock, true);
  assert.equal(de.champions.U1.lock, undefined);
  assert.equal(de.items.F1.kind, 'standard');
  assert.equal(de.itemTexts.F1.desc, 'Deutscher Text');
  assert.deepEqual(de.itemTexts.F1.stats, [{ value: '15', label: 'AD' }, { value: '10%', label: 'Angriffstempo' }]);
  assert.deepEqual(de.unlocks, { L1: { level: 8, keys: ['T1'], texts: ['Gewinne mit 4 T1'] } });
  // Anzeigenamen in der Sprache, `name` bleibt Englisch; gleicher oder fehlender Name → kein label
  assert.equal(de.champions.U1.label, 'Einheit');
  assert.equal(de.champions.U1.name, 'Unit');
  assert.equal(de.champions.L1.label, undefined);
  assert.equal(de.items.F1.label, 'Voll');
  assert.equal(de.items.P1.label, undefined);
  assert.equal(de.traits.T1.label, 'Synergie');
  const ko = toCompanionLookupsV2(assets, { lang: 'ko', texts: null, features });
  assert.equal(ko.itemTexts.F1.desc, 'Bundle desc');      // ohne Item-Texte: Beschreibung aus dem Bundle
  assert.equal(ko.itemTexts.P1, undefined);                // nichts zu zeigen
  assert.deepEqual(ko.unlocks.L1.texts, ['Win with 4 T1']); // Sprache fehlt → Englisch
  assert.equal(ko.items.F1.label, undefined);              // leerer Name → Englisch
  assert.equal(toCompanionLookupsV2(assets, { lang: 'en', texts: null, features }).champions.U1.label, undefined);
  // Alte Antwort ohne v=2 unveraendert
  const old = toCompanionLookups(assets);
  assert.equal(old.itemTexts, undefined);
  assert.equal(old.champions.L1.lock, undefined);
});

test('units list=2 unlocks: Formen zusammen, Reihenfolge der Seite, Zwilling', async () => {
  const { companionUnlockList } = await import('./companion-api.ts');
  const ch = (name, extra = {}) => ({ name, cost: 7, icon: null, traits: ['KDA'], unlock: true, unlockInfo: { level: null, keys: [], texts: {} }, ...extra });
  const assets = {
    set: 19,
    champions: {
      DA_Sona: ch('Sona'),
      DA_Sona_Form2: { name: 'Sona', cost: 7, traits: [], aliasOf: 'DA_Sona' },
      DA_AkaliKDA: ch('Akali', { traits: ['K/DA'] }),
      DA_AkaliTD: ch('Akali', { traits: ['True Damage'] }),
      DA_Few: ch('Few'),
    },
    items: {}, traits: {}, augments: {},
  };
  const row = (characterId, games, avgPlacement, top4Rate, pickRate) => ({ characterId, games, avgPlacement, top4Rate, top1Rate: null, pickRate, items: [] });
  const rows = [
    row('DA_Sona', 300, 4.0, 0.5, 0.01), row('DA_Sona_Form2', 100, 5.0, 0.3, 0.002),
    row('DA_AkaliKDA', 500, 4.2, 0.55, 0.02), row('DA_AkaliTD', 400, 3.9, 0.6, 0.015),
    row('DA_Few', 50, 2.0, 0.9, 0.001),
  ];
  const out = companionUnlockList(rows, assets);
  assert.deepEqual(out.map(r => r.id), ['DA_AkaliTD', 'DA_AkaliKDA', 'DA_Sona', 'DA_Few']); // Ø 3,9 / 4,2 / 4,25 (Formen gewichtet); Few: unter 200 Spielen ans Ende
  const sona = out.find(r => r.id === 'DA_Sona');
  assert.deepEqual([sona.games, sona.avg, sona.top4, sona.pick], [400, 4.25, 0.45, 0.012]);
  assert.equal(out.find(r => r.id === 'DA_AkaliKDA').twin, 'K/DA');
  assert.equal(sona.twin, undefined);
});

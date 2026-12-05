/**
 * Unit-Detail der Overwolf-App ab 0.10 (companion-unit-detail.ts,
 * tft-unit-ability-view.ts): dieselben Zeilen, Reihenfolgen und Texte wie
 * /tft/units/[id], fertig fuer die App.
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  companionAbility, companionBuildsTable, companionItemSlots, companionStarDist, companionTimeline, companionUnitBuilds,
  companionUnitBuildsQuery, companionUnitComps, companionUnitDetailV2, companionUnlockOwner, explorerErrorCode,
  shortestCdnCache, COMPANION_SHORT_CACHE,
} from './companion-unit-detail.ts';
import { unitBuildSorter, unitBuildsDerive, unitStarDistRows } from './tft-unit-builds-view.ts';
import { abilityForms, abilityFormTrait, abilityIconShort, abilityStarCount, unitStatCells } from './tft-unit-ability-view.ts';
import { parseAbilityDesc } from './tft-unit-info.ts';
import { familyShowsUnit } from './tft-comp-families.ts';
import { TFT_UNIT_CARD_TRANSLATIONS } from './i18n-tft-unit.ts';
import { SITE_ORIGIN } from './companion-api.ts';

const assets = {
  set: 19,
  items: {
    A: { name: 'Item A', composition: ['x', 'y'] },
    B: { name: 'Item B', composition: ['x', 'z'] },
    C: { name: 'Item C', composition: ['y', 'z'] },
    DA_Artifact_Foo: { name: 'Foo' },
  },
  champions: {
    U: { name: 'Unit', cost: 2, traits: ['T1'] },
    Lock: { name: 'Lock', cost: 3, traits: ['T1'], unlock: true, unlockInfo: { level: 7, keys: [], texts: { en: ['Win 3 fights'] } } },
    LockForm: { name: 'Lock', cost: 3, traits: ['T2'], aliasOf: 'Lock' },
    Base: { name: 'Base', cost: 4, traits: ['T1', 'T1_UniqueTrait'] },
    FormB: { name: 'Base', cost: 4, traits: ['DA_UniqueTrait_X', 'T2'] },
  },
  traits: { T2: { name: 'Trait Two', icon: '/tft-extra/traits/t2.png' } },
};

const row = (key, games, avg, half = 0.1, top4 = 0.5, top1 = 0.12) => ({
  key, sub: null, sub2: null, games, matches: games, avg, top4, top1, half,
  dOut: null, dOutHalf: null, dBase: null, dBaseHalf: null,
});
const resp = (rows, games, avg) => ({ rows, summary: { games, matches: games, avg, top4: 0.51234, top1: 0.1255, half: 0.01, hist: [] }, query: { patches: ['19.2'] } });

test('builds-Filter: n fehlt = 3 wie die Seite, n=all = alle, Stern 1–4, Kennung geprueft', () => {
  const q = s => companionUnitBuildsQuery(new URLSearchParams(s));
  assert.deepEqual(q('id=DA_Jinx19'), { id: 'DA_Jinx19', bucket: 'all', region: 'all', days: 3, star: null, itemCount: 3 });
  assert.equal(q('id=DA_Jinx19&n=all').itemCount, null);
  assert.equal(q('id=DA_Jinx19&n=2').itemCount, 2);
  assert.equal(q('id=DA_Jinx19&star=4').star, 4);
  assert.equal(q('id=DA_Jinx19&star=5').star, null);
  assert.equal(q('id=x;drop'), null);
  assert.equal(q('bucket=master_plus&region=euw1&days=99&id=UU').days, 7);
});

test('Explorer-Fehler wie fetchExplorer der Seite, dazu die IP-Sperre', () => {
  assert.equal(explorerErrorCode(504, null), 'timeout');
  assert.equal(explorerErrorCode(503, { error: 'busy' }), 'busy');
  assert.equal(explorerErrorCode(503, { error: 'not_ready' }), 'notReady');
  assert.equal(explorerErrorCode(503, { error: 'explorer_unavailable' }), 'unavailable');
  assert.equal(explorerErrorCode(429, { error: 'rate_limited' }), 'rateLimited');
  assert.equal(explorerErrorCode(308, null), 'failed');
});

test('shortestCdnCache: kuerzestes s-maxage gewinnt, ohne s-maxage zaehlt 0', () => {
  const long = 'public, s-maxage=30000, stale-while-revalidate=3600';
  assert.equal(shortestCdnCache([long, COMPANION_SHORT_CACHE], 'x'), COMPANION_SHORT_CACHE);
  assert.equal(shortestCdnCache([long, 'no-store'], 'x'), 'no-store');
  assert.equal(shortestCdnCache([], 'x'), 'x');
});

test('Tabelle: Indizes der Empfehlungen, Reihenfolge je Sortierung aus ungerundeten Werten, Farbe am Rohwert', () => {
  const items = resp([row('A', 900, 4.0), row('B', 800, 4.004), row('C', 600, 4.003), row('DA_Artifact_Foo', 120, 4.1)], 2000, 4.4);
  const builds = resp([row('A|B|C', 300, 4.0), row('A|C|B', 20, 3.0), row('A|B|DA_Artifact_Foo', 90, 3.9)], 1000, 4.4);
  const d = unitBuildsDerive({ basic: null, items, builds, itemCount: 3 }, assets);
  const t = companionBuildsTable(d, false, { builds: builds.summary, items: items.summary }, assets);
  assert.equal(t.basic, false);
  assert.deepEqual(t.sorts, ['score', 'avg', 'pc', 'top4', 'top1', 'games']);
  assert.deepEqual(t.summary.items, { games: 2000, avg: 4.4, top4: 0.512, top1: 0.126 });
  assert.deepEqual(t.builds.map(r => r.items.join('|')), d.scoredBuilds.map(s => s.row.key));
  assert.deepEqual(t.recommended.map(i => t.builds[i].items.join('|')), d.recommended.map(s => s.row.key));
  assert.deepEqual(t.artifacts.map(i => t.items[i].items[0]), ['DA_Artifact_Foo']);
  // B (4.004) und C (4.003) runden beide auf 4.00 — die Reihenfolge kommt aus den Rohwerten.
  const byAvg = t.order.items.avg.map(i => t.items[i].items[0]);
  assert.deepEqual(byAvg, d.scoredItems.slice().sort(unitBuildSorter('avg')).map(s => s.row.key));
  assert.ok(byAvg.indexOf('C') < byAvg.indexOf('B'));
  for (const [i, s] of d.scoredBuilds.entries()) {
    const r = t.builds[i];
    assert.equal(r.tone, s.pc == null ? undefined : s.pc <= -0.1 ? 'b' : s.pc >= 0.1 ? 'w' : undefined);
    assert.equal(r.weak, s.row.games < 30 ? true : undefined);
  }
  assert.equal(t.items.find(r => r.items[0] === 'DA_Artifact_Foo').kind, 'artifact');
  assert.equal(t.items.find(r => r.items[0] === 'A').kind, 'standard');
});

test('Tabelle Tages-Statistik: Sortierungen ohne Stufe/Place Change/Sieg, die fallen auf Spiele', () => {
  const unit = {
    characterId: 'U', games: 1000, avgPlacement: 4.4, top4Rate: 0.5, top1Rate: 0.1,
    topItems: [{ item: 'A', games: 300, avgPlacement: 4.1, top4Rate: 0.55 }, { item: 'B', games: 500, avgPlacement: 4.5, top4Rate: 0.4 }],
    topItemSets: [{ items: ['A', 'B', 'C'], games: 40, avgPlacement: 3.9, top4Rate: 0.6 }],
    starGames: { 1: 100, 2: 800, 3: 40 },
    itemSlotsByTier: { 2: { 0: { total: 200, entries: [{ item: 'A', count: 120 }, { item: 'B', count: 80 }] } } },
  };
  const out = companionUnitDetailV2({
    id: 'U', q: { patch: 'current', bucket: 'gold', days: 3, region: 'all' },
    body: { hasData: true, set: 19, patch: '19.2', unit }, timeline: [], assets, info: null, lang: 'de', generatedAt: 'T',
  });
  assert.equal(out.explorer, false);
  assert.deepEqual(out.stats, { games: 1000, avg: 4.4, top4: 0.5, win: 0.1 });
  const t = out.basic.table;
  assert.equal(t.basic, true);
  assert.deepEqual(t.sorts, ['games', 'avg', 'top4']);
  assert.deepEqual(t.items.map(r => r.items[0]), ['B', 'A']);
  assert.deepEqual(t.order.items.score, t.order.items.games);
  assert.deepEqual(t.order.items.avg, [1, 0]);
  assert.deepEqual(t.summary.builds, t.summary.items);
  // 100/940 = 10,6 % → ganze Zahl ab 10 %, 40/940 = 4,3 % → eine Stelle.
  assert.deepEqual(out.basic.starDist.map(r => [r.star, r.label, r.avg]), [[1, '11%', null], [2, '85%', null], [3, '4.3%', null]]);
  // Item-Plaetze: nur 2★ hat Plaetze — jede Wahl ohne eigenen Eintrag zeigt den Standard (2★).
  assert.deepEqual(Object.keys(out.itemSlots).sort(), ['0', '1', '2', '3', '4']);
  assert.ok(Object.values(out.itemSlots).every(s => s.star === 2));
  assert.deepEqual(out.itemSlots['0'], { star: 2, slots: [{ slot: 0, items: [{ id: 'A', pct: 60, w: 0.6 }, { id: 'B', pct: 40, w: 0.4 }] }] });
  assert.deepEqual(out.timeline, []);
  assert.equal(out.unlockOwner, undefined);
  assert.equal(out.ability, null);
});

test('Detail ohne Unit: keine Zahlen, keine Tabellen; Unlock ueber die Haupt-Kennung', () => {
  const out = companionUnitDetailV2({
    id: 'LockForm', q: { patch: 'current', bucket: 'all', days: 3, region: 'all' },
    body: { hasData: true, unit: null }, timeline: null, assets, info: null, lang: 'en',
  });
  assert.equal(out.stats, null);
  assert.equal(out.basic, null);
  assert.deepEqual(out.itemSlots, {});
  assert.equal(out.explorer, true);
  assert.equal(out.unlockOwner, 'Lock');
  assert.equal(companionUnlockOwner(assets, 'U'), null);
  assert.equal(companionUnlockOwner(assets, 'Nope'), null);
});

test('Sterne-Karte: Anteil wie die Seite, Ø/Top 4 nur mit Explorer-Werten', () => {
  const rows = unitStarDistRows('U', { rows: [{ key: 'U', sub: 2, games: 5545, avg: 4.123, top4: 0.5549 }, { key: 'U', sub: 3, games: 4455, avg: 3.1, top4: 0.7 }] }, null);
  assert.deepEqual(companionStarDist(rows), [
    { star: 2, games: 5545, share: Number((0.5545).toFixed(3)), label: '55%', avg: 4.12, top4Pct: 55 },
    { star: 3, games: 4455, share: Number((0.4455).toFixed(3)), label: '45%', avg: 3.1, top4Pct: 70 },
  ]);
  assert.equal(companionStarDist([]), null);
});

test('Verlauf: unter zwei Punkten leer, sonst Patch-Name und gerundete Werte', () => {
  assert.deepEqual(companionTimeline([{ patch: '19.1', avgPlacement: 4.2, top4Rate: 0.5, pickRate: 0.1, games: 9 }]), []);
  const tl = companionTimeline([
    { patch: '19.1', avgPlacement: 4.2345, top4Rate: 0.51234, pickRate: 0.123456, games: 9 },
    { patch: '19.2', avgPlacement: 4.1, top4Rate: 0.5, pickRate: null, games: 10 },
  ]);
  assert.deepEqual(tl[0], { patch: '19.1', label: tl[0].label, avg: 4.23, top4: 0.512, pick: 0.1235, games: 9 });
  assert.equal(tl[1].pick, null);
});

test('Explorer-Teil: duenn gegen die Tages-Statistik, 4★ nur wenn vorhanden, Explorer-Link mit Filtern', () => {
  const stars = { ...resp([{ ...row('U', 40, 4), sub: 2 }, { ...row('U', 2, 4), sub: 4 }, { ...row('U', 42, 4), sub: null }], 42, 4.1), query: { patches: ['19.2'] } };
  const items = resp([row('A', 30, 4.0)], 40, 4.2);
  const builds = resp([row('A|B|C', 12, 4.0)], 40, 4.2);
  const q = { ...companionUnitBuildsQuery(new URLSearchParams('id=XX&star=2&n=3&bucket=master_plus')), id: 'U' };
  const out = companionUnitBuilds({ q, stars, items, builds, dailyGames: 175047, assets });
  assert.equal(out.latestPatch, '19.2');
  assert.equal(out.explorerGames, 42);
  assert.equal(out.empty, false);
  assert.equal(out.tooThin, true);
  assert.deepEqual(out.starOptions, [1, 2, 3, 4]);
  assert.deepEqual(out.starDist.map(r => r.star), [2, 4]);
  assert.equal(companionUnitBuilds({ q, stars, items, builds, dailyGames: null, assets }).tooThin, false);
  assert.equal(companionUnitBuilds({ q, stars, items, builds, dailyGames: 400, assets }).tooThin, false);
  assert.ok(out.explorerUrl.builds.startsWith(`${SITE_ORIGIN}/tft/explorer?`));
  assert.match(out.explorerUrl.builds, /tab=builds/);
  assert.match(out.explorerUrl.items, /tab=items/);
  assert.deepEqual(out.filters, { region: 'all', bucket: 'master_plus', days: 3, star: 2, itemCount: 3, patch: 'current' });
});

test('Faehigkeit: Texte in der Sprache, Werte formatiert, Formen mit Knoepfen', () => {
  const info = {
    set: 19, source: 't', fetchedAt: 'x',
    roles: { ammo: { name: {}, desc: {}, resource: 'ammo' } },
    units: {
      U: {
        stats: { hp: 900, mana: 60, initialMana: 20, armor: 40, magicResist: 40, attackSpeed: 0.7, damage: 40, critChance: 0.25, critMultiplier: 1.4, range: 4 },
        ability: { name: { en: 'Blast', de: 'Knall' }, desc: { en: 'Deal <magicDamage>200/300/1500</magicDamage> %i:scaleAP% damage.' } },
      },
      G: { role: 'ammo', stats: { hp: 700, mana: 3, initialMana: 0, armor: 30, magicResist: 30, attackSpeed: 0.75, damage: 50, critChance: 0.25, critMultiplier: 1.4, range: 4 }, ability: { name: { en: 'Gun' }, desc: { en: 'x' } } },
      Base: { stats: null, forms: ['FormB'], ability: { name: { en: 'Base' }, desc: { en: 'a' } } },
      FormB: { stats: null, formOf: 'Base', form: { en: 'Mage', de: 'Magier' }, ability: { name: { en: 'Form' }, desc: { en: 'b 1/2/3/4' } } },
    },
  };
  const de = companionAbility(info, assets, 'U', 'de');
  assert.deepEqual(de.buttons, []);
  assert.equal(de.selected, 'U');
  const f = de.forms.U;
  assert.equal(f.name, 'Knall');
  assert.deepEqual(f.mana, { start: 20, max: 60 });
  assert.equal(f.starCount, 3);
  assert.deepEqual(f.lines.flat().find(s => s.k === 'icon'), { k: 'icon', icon: 'scaleAP', style: null, short: 'AP' });
  assert.deepEqual(f.stats.map(c => c.key), ['scaleHealth', 'scaleMana', 'scaleAD', 'scaleAS', 'scaleArmor', 'scaleMR', 'scaleCrit', 'scaleCritMult', 'range']);
  assert.deepEqual(f.stats[0], { key: 'scaleHealth', label: 'Leben', values: ['900', '1.620', '2.916'] });
  assert.deepEqual(f.stats[3], { key: 'scaleAS', label: 'Angriffstempo', text: '0.7' });
  assert.deepEqual(f.stats[8], { key: 'range', label: TFT_UNIT_CARD_TRANSLATIONS['tft.unit.range'].de, text: '4' });
  // Munition statt Mana: keine Mana-Werte (Rolle aus der ganzen Datei).
  assert.equal(companionAbility(info, assets, 'G', 'en').forms.G.mana, null);
  // Formen: Basis zuerst mit „Standard", Form mit Synergie-Symbol ohne UniqueTrait.
  const forms = companionAbility(info, assets, 'FormB', 'de');
  assert.deepEqual(forms.buttons.map(b => [b.id, b.label]), [['Base', TFT_UNIT_CARD_TRANSLATIONS['tft.unit.formDefault'].de], ['FormB', 'Magier']]);
  assert.equal(forms.selected, 'FormB');
  assert.equal(forms.forms.FormB.starCount, 4);
  assert.equal(forms.buttons[0].icon, null);
  assert.equal(forms.buttons[1].icon, `${SITE_ORIGIN}/tft-extra/traits/t2.png`);
  assert.equal(companionAbility(info, assets, 'Nope', 'en'), null);
  assert.equal(companionAbility(null, assets, 'U', 'en'), null);
});

test('Faehigkeits-Bausteine wie die Karte', () => {
  assert.equal(abilityIconShort('scaleArmor'), 'AR');
  assert.equal(abilityIconShort('scaleFoo'), 'Foo');
  assert.equal(abilityStarCount(parseAbilityDesc('x 1/2/3')), 3);
  assert.equal(abilityStarCount(parseAbilityDesc('x 175/265/395/670')), 4);
  assert.equal(abilityFormTrait(assets, 'FormB', 'Base'), 'T2');
  assert.equal(abilityFormTrait(assets, 'Base', 'Base'), null);
  assert.deepEqual(abilityForms({ units: { FormB: { formOf: 'Base' }, Base: { forms: ['FormB'] } } }, 'FormB'), { baseId: 'Base', forms: ['FormB'] });
  const cells = unitStatCells({ hp: null, ad: null, mana: null, attackSpeed: 1, armor: 0, magicResist: null, range: null, critChance: null, critMultiplier: null });
  assert.equal(cells.find(c => c.key === 'scaleAS').text, '1.0');
  assert.equal(cells.find(c => c.key === 'scaleArmor').text, '0');
});

test('Item-Plaetze: Schluessel je gewaehltem Stern', () => {
  const byTier = { 1: { 0: { total: 10, entries: [{ item: 'A', count: 5 }] } }, 3: { 0: { total: 4, entries: [{ item: 'B', count: 1 }] } } };
  const out = companionItemSlots(byTier, { 1: 100, 3: 5 });
  assert.deepEqual(Object.keys(out).sort(), ['0', '1', '2', '3', '4']);
  assert.equal(out['0'].star, 1);
  assert.equal(out['3'].star, 3);
  assert.equal(out['2'].star, 1); // ohne eigenen Eintrag: Standard
  assert.deepEqual(out['3'].slots[0].items, [{ id: 'B', pct: 25, w: 0.25 }]);
});

test('unitComps: wie unitListFamilies je Unit — gezeigtes Brett (9 meistgespielte), Reihenfolge der Liste', () => {
  const fam = (key, units) => ({ familyKey: key, mainComp: { typicalUnits: units.map(([characterId, count]) => ({ characterId, count })) } });
  const many = Array.from({ length: 10 }, (_, i) => [`X${i}`, 100 - i]);
  const standard = [fam('f1', [['U', 50], ['V', 40]]), fam('f2', many), fam('f3', [['U', 5]])];
  const out = companionUnitComps(standard);
  assert.deepEqual(out.U, ['f1', 'f3']);
  assert.deepEqual(out.V, ['f1']);
  assert.equal(out.X9, undefined); // 10. Unit steht nicht im gezeigten Brett
  for (const [id, keys] of Object.entries(out)) {
    assert.deepEqual(keys, standard.filter(f => familyShowsUnit(f, id)).map(f => f.familyKey));
  }
});

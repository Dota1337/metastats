import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SENTENCE_CORRECTIONS, TEXT_CORRECTIONS, applyValueTable, binHash, changesFingerprint, correctFromNotes,
  correctItemText, correctLangSentences, correctLangTexts, correctStat, livePatchOf, loadSetChanges, numberPattern, patchesUpTo,
  pbeFromCorrections, replaySeries,
} from './tft-value-corrections.mjs';

const riftbeast = value => ({ apiName: 'T', name: 'Riftbeast', effects: [{ minUnits: 7, variables: { AD: value } }] });
const LINE = { entity: 'Riftbeast (7)', label: 'AD/AP', old: '6%', new: '5%', patch: '18.5' };
const run = (live, pbe, changes) => {
  const activeSet = { traits: [riftbeast(live)] };
  const out = correctFromNotes({ activeSet, pbeSet: { traits: [riftbeast(pbe)] }, items: [], pbeItems: [], localeItems: {}, changes });
  return { ...out, value: activeSet.traits[0].effects[0].variables.AD };
};

test('Rohwert hinter pbe und passende Zeile: nachgezogen', () => {
  const r = run(0.06, 0.05, [LINE]);
  assert.equal(r.value, 0.05);
  assert.equal(r.applied.length, 1);
});

test('CDragon hat nachgezogen: keine Korrektur mehr', () => {
  const r = run(0.05, 0.05, [LINE]);
  assert.equal(r.value, 0.05);
  assert.deepEqual([r.applied.length, r.unmatched.length], [0, 0]);
});

test('dritter Wert passt nicht zur Zeile: bleibt und wird gemeldet', () => {
  const r = run(0.07, 0.05, [LINE]);
  assert.equal(r.value, 0.07);
  assert.equal(r.unmatched.length, 1);
});

test('Unterschied ohne Notes-Zeile (Testserver voraus): bleibt', () => {
  const r = run(0.06, 0.05, []);
  assert.equal(r.value, 0.06);
  assert.equal(r.unmatched.length, 1);
});

test('fremde Zeile mit gleichen Zahlen zaehlt nicht', () => {
  const r = run(0.06, 0.05, [{ ...LINE, entity: 'Fae' }]);
  assert.equal(r.value, 0.06);
});

test('Synergie fehlt im Testserver: nichts passiert', () => {
  const activeSet = { traits: [riftbeast(0.06)] };
  const r = correctFromNotes({ activeSet, pbeSet: { traits: [] }, items: [], pbeItems: [], localeItems: {}, changes: [LINE] });
  assert.deepEqual([r.applied.length, r.unmatched.length], [0, 0]);
});

test('Item: Sprachen bekommen denselben Wert', () => {
  const items = [{ apiName: 'A', name: 'Nesting Anvils', effects: { Gold: 4 } }];
  const de = { apiName: 'A', effects: { Gold: 4 } };
  const r = correctFromNotes({
    activeSet: { traits: [] }, pbeSet: null, items,
    pbeItems: [{ apiName: 'A', effects: { Gold: 6 } }],
    localeItems: { de: new Map([['A', de]]) },
    changes: [{ entity: 'Nesting Anvils', label: 'Gold Granted', old: '4', new: '6', patch: '18.5' }],
  });
  assert.deepEqual([items[0].effects.Gold, de.effects.Gold, r.applied.length], [6, 6, 1]);
});

// ---- Ersatz, wenn der Testserver ausfaellt: Korrekturen des letzten Bundles (Format wie im Bundle)
const blossom = (a, b) => ({ apiName: 'B', name: 'Blossom', effects: [{ minUnits: 7, variables: { ADAP: a } }, { minUnits: 9, variables: { ADAP: b } }] });
const BLOSSOM_LINE = { entity: 'Blossom', label: 'AP/AD', old: '50/55%', new: '55/65%', patch: '18.6' };
const BUNDLE_CORRECTIONS = [
  { kind: 'trait', id: 'B', key: 'ADAP', tier: 7, from: 0.5, to: 0.55, via: 'notes', patch: '18.6', line: 'x' },
  { kind: 'trait', id: 'B', key: 'ADAP', tier: 9, from: 0.55, to: 0.65, via: 'notes', patch: '18.6', line: 'x' },
  { kind: 'item', id: 'S', key: 'GoldGain', tier: null, from: 6, to: 7, via: 'notes', patch: '18.6', line: 'x' },
  { kind: 'item', id: 'R', key: 'BonusHP', tier: null, from: 0.15, to: 0.08, via: 'table', source: 'x' },
];
const SPREE_LINE = { entity: 'Shopping Spree', label: 'Gold', old: '6', new: '7', patch: '18.6' };
const PREVIOUS_TRAITS = { B: { tiers: [{ minUnits: 7, variables: { ADAP: 0.550000011920929 } }, { minUnits: 9, variables: { ADAP: 0.6499999761581421 } }] } };
const fallback = ({ live = [0.5, 0.55], gold = 6, changes = [BLOSSOM_LINE, SPREE_LINE], corrections = BUNDLE_CORRECTIONS } = {}) => {
  const activeSet = { traits: [blossom(...live)] };
  const items = [{ apiName: 'S', name: 'Shopping Spree', effects: { GoldGain: gold } }, { apiName: 'R', name: 'Omega', effects: { BonusHP: 0.15 } }];
  const stand = pbeFromCorrections(corrections, { activeSet, items, changes, previousTraits: PREVIOUS_TRAITS });
  const out = correctFromNotes({ activeSet, pbeSet: stand.pbeSet, items, pbeItems: stand.pbeItems, localeItems: {}, changes });
  return { ...out, stand, adap: activeSet.traits[0].effects.map(e => e.variables.ADAP), gold: items[0].effects.GoldGain, omega: items[1].effects.BonusHP };
};

test('Ersatz: latest noch alt, Zeilen da → beide Stufen und Item wie im letzten Bundle, Rohwerte statt Rundung', () => {
  const r = fallback();
  assert.deepEqual(r.adap, [0.550000011920929, 0.6499999761581421]);
  assert.equal(r.gold, 7);
  assert.equal(r.applied.length, 3);
  assert.equal(r.stand.pbeSet.traits.length, 1, 'zwei Stufen derselben Synergie in einem Eintrag');
});

test('Ersatz: Tabellen-Eintraege bleiben aussen vor', () => {
  const r = fallback();
  assert.equal(r.omega, 0.15);
  assert.ok(!r.stand.pbeItems.some(i => i.apiName === 'R'));
});

test('Ersatz: latest hat nachgezogen → nichts zu tun', () => {
  const r = fallback({ live: [0.550000011920929, 0.6499999761581421], gold: 7 });
  assert.deepEqual([r.applied.length, r.unmatched.length, r.gold], [0, 0, 7]);
});

test('Ersatz: Notes-Zeile fehlt → Wert bleibt, gemeldet', () => {
  const r = fallback({ changes: [BLOSSOM_LINE] });
  assert.equal(r.gold, 6);
  assert.equal(r.unmatched.length, 1);
});

test('Ersatz: Riot nimmt im Mid-Patch zurueck → Korrektur entfaellt, auch wenn die alte Zeile noch steht', () => {
  const back = { entity: 'Shopping Spree', label: 'Gold', old: '7', new: '6', patch: '18.6', mid: true };
  const r = fallback({ changes: [BLOSSOM_LINE, SPREE_LINE, back] });
  assert.equal(r.gold, 6);
  assert.deepEqual(r.stand.dropped.map(c => c.id), ['S']);
  // zurueck und wieder hin: die letzte Zeile entscheidet
  const again = fallback({ changes: [BLOSSOM_LINE, SPREE_LINE, back, { ...SPREE_LINE, patch: '18.7' }] });
  assert.equal(again.gold, 7);
});

test('Ersatz: Synergie ohne Stufe (Eclipse) greift ohne minUnits', () => {
  const activeSet = { traits: [{ apiName: 'E', name: 'Eclipse', effects: [{ variables: { Heal: 0.1 } }] }] };
  const changes = [{ entity: 'Eclipse', label: 'Heal', old: '10%', new: '12%', patch: '18.6' }];
  const stand = pbeFromCorrections([{ kind: 'trait', id: 'E', key: 'Heal', tier: null, from: 0.1, to: 0.12, via: 'notes' }], { activeSet, items: [], changes, previousTraits: {} });
  assert.equal('minUnits' in stand.pbeSet.traits[0].effects[0], false);
  const r = correctFromNotes({ activeSet, pbeSet: stand.pbeSet, items: [], pbeItems: stand.pbeItems, localeItems: {}, changes });
  assert.deepEqual([activeSet.traits[0].effects[0].variables.Heal, r.applied.length], [0.12, 1]);
});

test('Ersatz: zweiter Ausfall-Lauf hintereinander liefert dieselben Korrekturen', () => {
  const first = fallback();
  const round = v => Math.round(v * 1e6) / 1e6;
  const stored = first.applied.map(c => ({ kind: c.kind, id: c.id, key: c.key, tier: c.tier ?? null, from: round(c.from), to: round(c.to), via: 'notes' }));
  const second = fallback({ corrections: stored });
  assert.deepEqual([second.adap, second.gold, second.applied.length], [first.adap, first.gold, first.applied.length]);
});

test('Reihen laufen die Kette nach, in allen Sprachen, auch als Anfang einer laengeren', () => {
  const changes = [
    { entity: "Kha'Zix", label: 'Damage', old: '255/360/515', new: '250/350/530' },
    { entity: "Kha'Zix", label: 'Damage', old: '250/350/530', new: '230/310/450' },
    { entity: 'Soraka', label: 'Damage', old: '225/335', new: '235/355' },
  ];
  const kz = replaySeries({ en: 'deal 255/360/515 damage', de: 'verursacht 255/360/515' }, "Kha'Zix", changes);
  assert.deepEqual(kz.text, { en: 'deal 230/310/450 damage', de: 'verursacht 230/310/450' });
  assert.equal(kz.applied.length, 2);
  assert.equal(replaySeries({ en: 'deal 225/335/1000' }, 'Soraka', changes).text.en, 'deal 235/355/1000');
});

test('Reihe nicht mitten aus einer laengeren, einzelne Zahlen nie', () => {
  const series = [{ entity: 'X', label: 'D', old: '10/20', new: '11/22' }];
  assert.equal(replaySeries({ en: 'deal 5/10/20' }, 'X', series).text.en, 'deal 5/10/20');
  const single = [{ entity: 'X', label: 'D', old: '4%', new: '5%' }];
  assert.equal(replaySeries({ en: 'heal 4%' }, 'X', single).text.en, 'heal 4%');
});

const ENTRY = { id: 'X', from: '15%', to: '12%', patches: ['18.5'] };
const i18n = desc => ({ en: { desc, stats: '30% %i:scaleAD% 30% %i:scaleAP% 7 %i:mana%' }, de: { desc: desc.replace('Gain', 'Erhalte'), stats: '30% %i:scaleAD% 30% %i:scaleAP% 7 %i:mana%' } });

test('Text-Tabelle: Treffer, schon drin, fehlt, mehrdeutig, abgelaufen', () => {
  const ok = correctItemText(i18n('Gain 15% Omnivamp'), ENTRY, '18.5');
  assert.equal(ok.status, 'applied');
  assert.equal(ok.i18n.de.desc, 'Erhalte 12% Omnivamp');
  assert.equal(correctItemText(i18n('Gain 12%'), ENTRY, '18.5').status, 'already');
  assert.equal(correctItemText(i18n('Gain 9%'), ENTRY, '18.5').status, 'missing');
  assert.equal(correctItemText(i18n('Gain 15% and 15%'), ENTRY, '18.5').status, 'ambiguous');
  assert.equal(correctItemText(i18n('Gain 15%'), ENTRY, '18.7').status, 'expired');
});

test('Text-Tabelle: Werte-Zeile mit erwarteter Trefferzahl', () => {
  const r = correctItemText(i18n('x'), { id: 'X', field: 'stats', from: '30%', to: '25%', hits: 2, patches: ['18.5'] }, '18.5');
  assert.equal(r.status, 'applied');
  assert.equal(r.i18n.en.stats, '25% %i:scaleAD% 25% %i:scaleAP% 7 %i:mana%');
  assert.equal(r.i18n.en.desc, 'x');
});

test('Riots Symbol ist kein Prozentzeichen', () => {
  const loc = { en: { desc: '', stats: '40 %i:scaleMR% 7 %i:mana%' } };
  const r = correctItemText(loc, { id: 'X', field: 'stats', from: '40%', to: '35%', patches: ['18.5'] }, '18.5');
  assert.equal(r.status, 'missing');
});

const E = (from, to, extra = {}) => ({ kind: 'unit', id: 'X', from, to, patches: ['19.2'], ...extra });

test('Dezimal-Falle: die 4 aus „4.5“ wird nie getroffen, zweiter Lauf aendert nichts', () => {
  const once = correctLangTexts({ en: 'For 4 seconds', de: '4 Sekunden lang' }, E('4', '4.5'), '19.2');
  assert.equal(once.status, 'applied');
  assert.deepEqual(once.byLang, { en: 'For 4.5 seconds', de: '4.5 Sekunden lang' });
  const twice = correctLangTexts(once.byLang, E('4', '4.5'), '19.2');
  assert.equal(twice.status, 'already');
  assert.deepEqual(twice.byLang, once.byLang);
  assert.equal('4.5 and 14 and 1.4'.match(numberPattern('4')), null);
});

test('Zahl ohne % trifft kein „20%“, aber Riots Symbol „250 %i:scaleHealth%“', () => {
  assert.equal(correctLangTexts({ en: 'lose 20% Bling' }, E('20', '22'), '19.2').status, 'missing');
  const r = correctLangTexts({ en: 'gain 250 %i:scaleHealth%' }, E('250', '300'), '19.2');
  assert.equal(r.byLang.en, 'gain 300 %i:scaleHealth%');
});

test('Reihe als Ganzes (3-Sterne-Wert), nie mitten aus einer laengeren', () => {
  const r = correctLangTexts({ en: 'heal 375/435/2400 %i:scaleAP%' }, E('375/435/2400', '375/435/1500'), '19.2');
  assert.equal(r.byLang.en, 'heal 375/435/1500 %i:scaleAP%');
  assert.equal(correctLangTexts({ en: 'heal 1/375/435/2400' }, E('375/435/2400', '375/435/1500'), '19.2').status, 'missing');
});

test('Trefferzahl gilt in JEDER Sprache, sonst bleibt alles wie es war', () => {
  const src = { en: 'deal 10% more', de: 'verursacht 10% mehr, heilt 10%' };
  const r = correctLangTexts(src, E('10%', '8%'), '19.2');
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.lang, 'de');
  assert.equal(r.byLang, src);
});

test('Anker hinter der Zahl: nur die gemeinte Stelle (True Damage „20 Bling +“)', () => {
  const src = { en: 'gain 20 Bling + 4 per loss; win: +20', zh: '获得20+4×连败数；胜利+20' };
  const r = correctLangTexts(src, E('20', '22', { hits: 1, after: '[^\\d+]{0,40}\\+' }), '19.2');
  assert.equal(r.status, 'applied');
  assert.equal(r.byLang.en, 'gain 22 Bling + 4 per loss; win: +20');
  assert.equal(r.byLang.zh, '获得22+4×连败数；胜利+20');
});

test('Kette in Tabellen-Reihenfolge (Pentakill 35→40, dann 30→35)', () => {
  let t = { en: '(5) 30% (7) 35% and 35%' };
  for (const e of [E('35%', '40%', { hits: 2 }), E('30%', '35%')]) t = correctLangTexts(t, e, '19.2').byLang;
  assert.equal(t.en, '(5) 35% (7) 40% and 40%');
});

test('Grundwerte: nur vom erwarteten Wert, sonst melden', () => {
  const e = { kind: 'stat', id: 'X', key: 'mana', from: 70, to: 65, patches: ['19.2'] };
  assert.deepEqual(correctStat({ mana: 70, hp: 900 }, e, '19.2'), { stats: { mana: 65, hp: 900 }, status: 'applied' });
  assert.equal(correctStat({ mana: 65 }, e, '19.2').status, 'already');
  assert.equal(correctStat({ mana: 80 }, e, '19.2').status, 'mismatch');
  assert.equal(correctStat({}, e, '19.2').status, 'missing');
  assert.equal(correctStat({ mana: 70 }, e, '19.4').status, 'expired');
});

test('Tabelle: jede Zeile lesbar, Art bekannt, Quelle Riot', () => {
  for (const e of TEXT_CORRECTIONS) {
    assert.ok(['item', 'augment', 'trait', 'unit', 'stat'].includes(e.kind), e.id);
    assert.match(e.source, /^https:\/\/teamfighttactics\.leagueoflegends\.com\//, e.id);
    assert.ok(e.patches.length > 0, e.id);
    if (e.kind === 'stat') assert.ok(typeof e.from === 'number' && typeof e.to === 'number' && e.key, e.id);
    else assert.ok(numberPattern(e.from, e.after) && numberPattern(e.to, e.after), e.id);
  }
});

const table = [{ kind: 'item', id: 'O', key: 'HP', cdragon: '16.21', from: 0.15, to: 0.08 }];
const items = hp => [{ apiName: 'O', effects: { HP: hp } }];

test('Werte-Tabelle: greift nur bei passender Version und passendem Wert', () => {
  const hit = items(0.15);
  assert.equal(applyValueTable({ traits: [], items: hit, version: '16.21.1+x', table }).applied.length, 1);
  assert.equal(hit[0].effects.HP, 0.08);

  const other = items(0.15);
  const r = applyValueTable({ traits: [], items: other, version: '16.22.1+x', table });
  assert.equal(other[0].effects.HP, 0.15);
  assert.match(r.notes[0], /bitte loeschen/);

  const third = items(0.2);
  assert.match(applyValueTable({ traits: [], items: third, version: '16.21.1', table }).notes[0], /erwartet/);
  assert.equal(third[0].effects.HP, 0.2);

  assert.match(applyValueTable({ traits: [], items: items(0.08), version: '16.21.1', table }).notes[0], /schon/);
  assert.match(applyValueTable({ traits: [], items: [], version: '16.21.1', table }).notes[0], /fehlt/);
});

const META = {
  setNumber: 18,
  latestPatch: '18.4',
  patchStarts: {
    a: { set: 18, patch: '18.4', from_day: '2026-10-07' },
    b: { set: 18, patch: '18.5', from_day: '2026-10-21' },
    c: { set: 18, patch: '18.6', from_day: '2026-11-04' },
    d: { set: 19, patch: '19.1', from_day: '2026-12-01' },
  },
};

test('laufender Patch nach Terminplan, nicht nach latestPatch', () => {
  assert.equal(livePatchOf(META, '2026-11-01'), '18.5');
  assert.equal(livePatchOf(META, '2026-11-04'), '18.6');
  assert.equal(livePatchOf(META, '2027-01-01'), '18.6');
  assert.equal(livePatchOf({ setNumber: 18, latestPatch: '18.4' }, '2026-11-01'), '18.4');
  assert.deepEqual(patchesUpTo(META, '18.3'), ['18.1', '18.2', '18.3']);
  assert.deepEqual(patchesUpTo(META, null), []);
});

test('Notes: Seite noch nicht da ist normal, Netzfehler bricht ab', async () => {
  const fetchNotes = async patch => (patch === '18.1'
    ? { body: '<h2>U</h2><ul><li>A<ul><li>D: 1/2 ⇒ 3/4</li></ul></li></ul>' }
    : null);
  assert.equal((await loadSetChanges(['18.1', '18.2'], fetchNotes)).length, 1);
  await assert.rejects(loadSetChanges(['18.1'], async () => { throw new Error('Netz'); }), /Netz/);
});

test('Fingerabdruck haengt nur am Inhalt', () => {
  const c = [{ patch: '18.5', mid: false, entity: 'A', label: 'D', old: '1', new: '2' }];
  assert.equal(changesFingerprint(c), changesFingerprint([{ ...c[0] }]));
  assert.notEqual(changesFingerprint(c), changesFingerprint([{ ...c[0], new: '3' }]));
});

test('Hash wie bei Riot', () => {
  assert.equal(binHash('CapstoneAD'), '{1b76cfed}');
  assert.equal(binHash('CapstoneAP'), '{0776b071}');
});

const S = { id: 'X', from: { en: 'Gain a Swain.', de: 'Erhalte einen Swain.' }, to: { en: 'Gain a Swain and a Karthus.', de: 'Erhalte einen Swain und einen Karthus.' }, patches: ['19.2'] };

test('Saetze: je Sprache unabhaengig, nur der exakte alte Satz', () => {
  const r = correctLangSentences({ en: 'Gain a Swain.', de: 'Erhalte einen Swain.' }, S, '19.2');
  assert.equal(r.status, 'applied');
  assert.deepEqual(r.byLang, S.to);
  const half = correctLangSentences({ en: 'Gain a Swain and a Karthus.', de: 'Erhalte einen Swain.' }, S, '19.2');
  assert.equal(half.status, 'applied');
  assert.deepEqual(half.langs, { en: 'already', de: 'applied' });
  const other = correctLangSentences({ en: 'Gain a Swain and a Ziggs.', de: 'Erhalte einen Swain.' }, S, '19.2');
  assert.equal(other.byLang.en, 'Gain a Swain and a Ziggs.', 'eigener neuerer Satz der Quelle bleibt');
  assert.equal(other.langs.en, 'mismatch');
  assert.equal(correctLangSentences(S.to, S, '19.2').status, 'already');
  assert.equal(correctLangSentences(S.from, S, '19.4').status, 'expired');
});

test('Satz-Liste: 6 Sprachen, Klartext, Riots Zeile steht in den Notes, neue Namen im Satz', () => {
  const notes = readFileSync(new URL('../fixtures/tft-riot-notes-19-2.html', import.meta.url), 'utf8');
  const LANGS = ['en', 'de', 'ko', 'zh', 'es', 'fr'];
  const numberIds = new Set(TEXT_CORRECTIONS.map(e => e.id));
  const ids = new Set();
  for (const e of SENTENCE_CORRECTIONS) {
    assert.ok(!ids.has(e.id), `${e.id} doppelt`);
    ids.add(e.id);
    assert.ok(!numberIds.has(e.id), `${e.id} auch in TEXT_CORRECTIONS`);
    assert.deepEqual(Object.keys(e.from).sort(), [...LANGS].sort(), e.id);
    assert.deepEqual(Object.keys(e.to).sort(), [...LANGS].sort(), e.id);
    for (const l of LANGS) {
      assert.ok(!/[<>@{}]|%i:/.test(e.to[l]), `${e.id} ${l} hat Platzhalter`);
      assert.notEqual(e.from[l], e.to[l], `${e.id} ${l} alt = neu`);
    }
    if (e.from.zh.includes('【')) assert.ok(e.to.zh.includes('【'), `${e.id} zh ohne 【】`);
    assert.ok(notes.includes(`<li>${e.name}<ul><li>${e.line}</li>`), `${e.id}: Riots Zeile nicht in den Notes 19.2`);
    const after = e.line.split('→')[1].trim();
    for (const name of after.split(/ and /)) assert.ok(e.to.en.includes(name.trim()), `${e.id}: „${name}“ fehlt im neuen Satz`);
  }
  // Seit 17.12.2026 leer: Riot Data Dragon fuehrt alle 18 Saetze (Lauf 49931483227 „already“).
  assert.equal(SENTENCE_CORRECTIONS.length, 0);
  assert.equal(TEXT_CORRECTIONS.filter(e => e.kind === 'augment').length, 0, 'Augment-Zahlen kommen von Riot Data Dragon');
});

test('Fingerabdruck mit Status-Zeilen: ohne gleich, mit „Disabled“ anders', async () => {
  const { notesFingerprint } = await import('./tft-value-corrections.mjs');
  const c = [{ patch: '19.2', mid: false, entity: 'Ekko', label: 'Mana', old: '30', new: '35' }];
  assert.equal(notesFingerprint({ changes: c }), changesFingerprint(c), 'alte Bundles behalten ihren Stand');
  const off = { patch: '19.2', mid: true, rank: 1218, entity: 'Star Power', kind: 'disabled', text: 'Disabled' };
  assert.notEqual(notesFingerprint({ changes: c, status: [off] }), changesFingerprint(c), 'Mid-Patch-„Disabled“ ohne Zahl loest aus');
  assert.equal(notesFingerprint({ changes: c, status: [off] }), notesFingerprint({ changes: [{ ...c[0] }], status: [{ ...off }] }));
});

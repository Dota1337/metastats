import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyRiotAugments, augmentStatusFromNotes, carryRiotTexts, cleanRiotText, compareNoteOrder, compareVersions,
  loadRiotAugments, riotAugmentPool, riotSetGate, setTagged, syncAugmentItems,
} from './tft-riot-augments.mjs';
import { parseRiotChanges, parseRiotStatus } from './tft-riot-notes.mjs';
import { notesFromHtml } from '../detect-tft-bpatches.mjs';

const notes192 = notesFromHtml(readFileSync(new URL('../fixtures/tft-riot-notes-19-2.html', import.meta.url), 'utf8'), '19.2');
const status192 = parseRiotStatus(notes192.body, '19.2');
const changes192 = parseRiotChanges(notes192.body, '19.2');

const aug = (name, desc, extra = {}) => ({ name, desc, tier: 2, i18n: { en: { name, desc }, de: { name: `${name} (de)`, desc: `${desc} (de)` } }, ...extra });
const riot = (name, description) => ({ id: 'x', name, description });

test('Versionen numerisch, nicht als Zeichenkette', () => {
  assert.equal(compareVersions('16.10.1', '16.9.1'), 1);
  assert.equal(compareVersions('16.24.1', '16.24.1'), 0);
  assert.equal(compareVersions('16.23.1', '16.24.1'), -1);
  assert.equal(compareVersions('16.24.1', null), 1, 'Bundle ohne Stand: neu');
  assert.equal(compareVersions(null, '16.24.1'), -1);
});

test('Riot-Text saeubern: Bild, <rules>, Zeilen, geschuetzte Leerzeichen', () => {
  // Riot 16.24.1 en, Slay
  assert.equal(cleanRiotText('gain 3%<img id="Icon.Critchance"/> Critical Strike Chance. At 100%<img id="Icon.Critchance"/>, Evelynn executes'),
    'gain 3% Critical Strike Chance. At 100%, Evelynn executes');
  assert.equal(cleanRiotText('and 7 gold.\r\n\r\n<rules>Reach </>21 <rules>star levels of K/DA champions!</>'),
    'and 7 gold. Reach 21 star levels of K/DA champions!');
  assert.equal(cleanRiotText('<Keyword>Jeweled Lotus</> grants'), 'Jeweled Lotus grants');
  // Auszeichnung klebt am Wort: kein Leerzeichen einfuegen (ko/zh Slay, en Hustler)
  assert.equal(cleanRiotText('치명타 확률<img id="Icon.Critchance"/>을 3% 얻습니다.'), '치명타 확률을 3% 얻습니다.');
  assert.equal(cleanRiotText('都会获得3%<img id="Icon.Critchance"/>暴击几率。达到100%<img id="Icon.Critchance"/>时'), '都会获得3%暴击几率。达到100%时');
  assert.equal(cleanRiotText('gain 10<Rules>g</>'), 'gain 10g');
  assert.equal(cleanRiotText('金币。\r\n\r\n<rules>达成</>'), '金币。达成');
  assert.equal(cleanRiotText('un Lucian 2\u00a0étoiles'), 'un Lucian 2\u00a0étoiles', 'fr: geschuetztes Leerzeichen bleibt');
  assert.equal(cleanRiotText('Bonus\u00a0: 3\u00a0%'), 'Bonus\u00a0: 3\u00a0%');
});

test('Spielzaehler „0/3“ in allen Sprachen, andere Reihen bleiben', () => {
  // Woven Magic, Riot 16.24.1 je Sprache
  assert.equal(cleanRiotText('an additional component (max: 0/3).'), 'an additional component (max: 3).');
  assert.equal(cleanRiotText('eine zusätzliche Komponente (max.: 0/3).'), 'eine zusätzliche Komponente (max.: 3).');
  assert.equal(cleanRiotText('획득합니다. (최대: 0/3)'), '획득합니다. (최대: 3)');
  assert.equal(cleanRiotText('基础装备(最大：0/3)。'), '基础装备(最大：3)。');
  assert.equal(cleanRiotText('un componente adicional (0/3 máx.).'), 'un componente adicional (3 máx.).');
  assert.equal(cleanRiotText('composant supplémentaire (maximum : 0/3).'), 'composant supplémentaire (maximum : 3).');
  assert.equal(cleanRiotText('Gold (0/1/2)'), 'Gold (0/1/2)', 'Reihe ist kein Zaehler');
  assert.equal(cleanRiotText('deals 10/0/3 damage'), 'deals 10/0/3 damage');
});

test('Set-Pruefung: Kennzeichen und Abdeckung', () => {
  assert.ok(setTagged('DA_19_HundredPercentChanceOfSlay', 19));
  assert.ok(setTagged('DA_KDA19_StarPower', 19));
  assert.ok(!setTagged('DA_GainGold', 19));
  assert.ok(!setTagged('DA_119_X', 19));
  const en = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`DA_19_A${i}`, riot('A', 'x')]));
  const ours = Object.keys(en);
  assert.equal(riotSetGate(en, 19, ours).ok, true);
  assert.equal(riotSetGate(en, 20, ours).ok, false, 'anderes Set: kein Kennzeichen');
  assert.equal(riotSetGate(en, 19, [...ours, ...ours.map(id => `${id}_neu`)]).ok, false, 'nur 50 % unserer bei Riot');
});

test('Name und Text nur gemeinsam, Kollision behaelt unseren Eintrag', () => {
  const augments = {
    DA_GainGold: aug('Gain 21 Gold', 'Gain 21 gold.'),
    DA_Ascension: aug('Ascension', 'After 12 seconds, your units gain 35% Damage Amp.'),
    DA_URF: aug('URF', 'Gain a Spatula.'),
    DA_PandorasBox: aug("Pandora's Box", 'old text'),
  };
  const byLang = {
    en: {
      DA_GainGold: riot('Knowledge Download II', 'Gain 30 XP.'),
      DA_Ascension: riot('Ascension', 'After 12 seconds, your team gains 35% Damage Amp.'),
      DA_URF: riot('U.R.F', 'Gain a Spatula. Spatula items gain 20% Attack Speed.'),
      DA_PandorasBox: riot('Supercombobulator', 'Champions transform.'),
    },
    de: { DA_Ascension: riot('Aufstieg', 'Nach 12 Sekunden erhält dein Team 35 % Schadensverstärkung.') },
  };
  const r = applyRiotAugments(augments, byLang, { renames: new Map([['pandorasbox', 'supercombobulator']]) });
  assert.deepEqual(r.applied.sort(), ['DA_Ascension', 'DA_PandorasBox', 'DA_URF']);
  assert.deepEqual(r.collisions.map(c => c.id), ['DA_GainGold']);
  assert.equal(augments.DA_GainGold.desc, 'Gain 21 gold.', 'kein fremder Text unter unserem Namen');
  assert.equal(augments.DA_GainGold.riotText, undefined);
  assert.equal(augments.DA_Ascension.i18n.de.desc, 'Nach 12 Sekunden erhält dein Team 35 % Schadensverstärkung.');
  assert.equal(augments.DA_Ascension.desc, 'After 12 seconds, your team gains 35% Damage Amp.');
  assert.equal(augments.DA_URF.name, 'U.R.F', 'nur Schreibweise anders: Riots Name');
  assert.equal(augments.DA_PandorasBox.name, 'Supercombobulator', 'Umbenennung laut Notes');
  assert.equal(augments.DA_URF.i18n.de.name, 'URF (de)', 'Sprache ohne Riot-Eintrag bleibt');
});

test('Kopie gibt Riots Text an den Haupteintrag, eigener Riot-Eintrag hat Vorrang', () => {
  const augments = {
    DA_BlindBox: aug('Blind Box', 'alt'),
    DA_VIPAccess: aug('Blind Box', 'alt', { aliasOf: 'DA_BlindBox' }),
    DA_Main: aug('Main', 'alt'),
    DA_MainCopy: aug('Main', 'alt', { aliasOf: 'DA_Main' }),
  };
  const byLang = { en: {
    DA_VIPAccess: riot('Blind Box', 'Gain a random Gold Augment, but lose 5 gold.'),
    DA_Main: riot('Main', 'eigen'),
    DA_MainCopy: riot('Main', 'ueber Kopie'),
  } };
  applyRiotAugments(augments, byLang);
  assert.equal(augments.DA_BlindBox.desc, 'Gain a random Gold Augment, but lose 5 gold.');
  assert.equal(augments.DA_BlindBox.riotText, true);
  assert.equal(augments.DA_Main.desc, 'eigen');
});

test('Ausfall: Riot-Texte des letzten Bundles bleiben', () => {
  const augments = { A: aug('A', 'Ersatzquelle'), B: aug('B', 'Ersatzquelle') };
  const previous = { augments: { A: { ...aug('A', 'von Riot'), riotText: true }, B: aug('B', 'alt') } };
  assert.equal(carryRiotTexts(augments, previous), 1);
  assert.equal(augments.A.desc, 'von Riot');
  assert.equal(augments.B.desc, 'Ersatzquelle');
  assert.equal(carryRiotTexts(augments, null), 0);
});

test('Laden: Version nie zurueck, Ausfall wirft nicht', async () => {
  const data = { data: { DA_X: riot('X', 'x') } };
  const calls = [];
  const fetchJSON = versions => async url => {
    calls.push(url);
    if (url.endsWith('versions.json')) { if (versions instanceof Error) throw versions; return versions; }
    if (url.includes('/ko_KR/')) throw new Error('HTTP 503');
    return data;
  };
  const older = await loadRiotAugments({ fetchJSON: fetchJSON(['16.23.1']), previousVersion: '16.24.1', langs: ['en'] });
  assert.equal(older.version, '16.24.1', 'CDN zeigt kurz die alte Liste');
  const down = await loadRiotAugments({ fetchJSON: fetchJSON(new Error('timeout')), previousVersion: '16.24.1', langs: ['en'] });
  assert.equal(down.version, '16.24.1');
  assert.deepEqual(down.missing, []);
  const part = await loadRiotAugments({ fetchJSON: fetchJSON(['16.25.1']), langs: ['en', 'ko'] });
  assert.equal(part.version, '16.25.1');
  assert.deepEqual(part.missing, ['ko']);
  const none = await loadRiotAugments({ fetchJSON: fetchJSON(new Error('x')), langs: ['en'] });
  assert.equal(none.version, null);
  assert.deepEqual(none.missing, ['en']);
});

test('Notes 19.2: Slay neu, Star Power ab, Pandora umbenannt', () => {
  const augments = {
    DA_19_HundredPercentChanceOfSlay: aug('100% Chance of Slay', 'x'),
    DA_KDA19_StarPower: aug('Star Power', 'x'),
    DA_PandorasBox: aug("Pandora's Box", 'x'),
    DA_StarPowerCopy: aug('Star Power', 'x', { aliasOf: 'DA_KDA19_StarPower' }),
  };
  const st = augmentStatusFromNotes({ status: status192, changes: changes192, augments });
  assert.deepEqual([...st.newIds], ['DA_19_HundredPercentChanceOfSlay'], 'Notes-Name „Hundred Percent Chance Of Slay“ ueber die Kennung');
  assert.deepEqual([...st.disabled.keys()], ['DA_KDA19_StarPower'], '„Now exclusive with …“ im selben Patch schaltet nicht wieder an');
  assert.equal(st.disabled.get('DA_KDA19_StarPower').line, 'Temporarily Disabled, will be reworked for 19.3');
  assert.equal(st.renames.get('pandorasbox'), 'supercombobulator');
});

test('Wieder an: spaeterer Patch oder spaeterer Mid-Patch, nicht derselbe Block', () => {
  const augments = { DA_Star: aug('Star Power', 'x') };
  const off = { patch: '19.2', mid: false, rank: 0, section: 'AUGMENTS', entity: 'Star Power', kind: 'disabled', text: 'Temporarily Disabled' };
  const same = { ...off, kind: 'note', text: 'Now exclusive with Weight the Worth.' };
  assert.ok(augmentStatusFromNotes({ status: [off, same], augments }).disabled.has('DA_Star'));
  const reworked = { ...off, patch: '19.3', kind: 'note', text: 'Reworked: gain 2 K/DA champions.' };
  assert.ok(!augmentStatusFromNotes({ status: [off, reworked], augments }).disabled.has('DA_Star'), 'Rework-Zeile 19.3');
  const number = { patch: '19.2', mid: true, rank: 1218, entity: 'Star Power', label: 'Gold', old: '2', new: '3' };
  assert.ok(!augmentStatusFromNotes({ status: [off], changes: [number], augments }).disabled.has('DA_Star'), 'Zahl im Mid-Patch danach');
  const offMid = { ...off, mid: true, rank: 1220 };
  const earlierMid = { ...number, rank: 1218 };
  assert.ok(augmentStatusFromNotes({ status: [offMid], changes: [earlierMid], augments }).disabled.has('DA_Star'), 'Mid-Patch davor zaehlt nicht');
  assert.ok(compareNoteOrder({ patch: '19.10' }, { patch: '19.9' }) > 0);
});

test('Gleichnamiges Item ausserhalb eines Augment-Abschnitts schaltet kein Augment ab', () => {
  const augments = { DA_Omen: aug("Randuin's Omen", 'x') };
  const line = { patch: '19.2', mid: false, rank: 0, section: 'ITEMS', entity: "Randuin's Omen", kind: 'disabled', text: 'Disabled' };
  const isAugmentLine = l => /augment/i.test(l.section) || l.entity !== "Randuin's Omen";
  assert.equal(augmentStatusFromNotes({ status: [line], augments, isAugmentLine }).disabled.size, 0);
  assert.equal(augmentStatusFromNotes({ status: [{ ...line, section: 'AUGMENTS' }], augments, isAugmentLine }).disabled.size, 1);
});

test('Liste: neu nur aus unserem Pool, Kopien gehen mit ab, zu viele Neue auf einmal nicht', () => {
  const augments = { A: aug('A', 'x'), B: aug('B', 'x'), C: aug('C', 'x', { aliasOf: 'B' }), D: aug('D', 'x') };
  const r = riotAugmentPool(['A', 'B', 'C'], augments, { add: ['D', 'C', 'Z'], disabled: new Map([['B', { patch: '19.2' }]]) });
  assert.deepEqual(r.active, ['A', 'D']);
  assert.deepEqual(r.added, ['D']);
  assert.deepEqual(r.removed, ['B', 'C']);
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`N${i}`, aug(`N${i}`, 'x')]));
  const r2 = riotAugmentPool(['A'], { A: augments.A, ...many }, { add: Object.keys(many) });
  assert.deepEqual(r2.active, ['A']);
  assert.equal(r2.skipped.length, 10);
});

test('Item-Kopie bekommt den Riot-Text, echte Items und leere Texte bleiben', () => {
  const it = (desc) => ({ name: 'Alt', desc, tags: ['{ce1fd21c}'] });
  const items = { A: it('kaputt'), B: it('b'), C: it('c'), D: it('d'), E: it('gleich') };
  const augments = {
    A: { name: 'Neu', desc: 'sauber', riotText: true }, B: { desc: 'ohne Riot' }, C: { desc: '', riotText: true },
    D: { desc: 'aktives Item', riotText: true }, E: { desc: 'gleich', riotText: true }, F: { desc: 'ohne Kopie', riotText: true },
  };
  assert.equal(syncAugmentItems(items, augments, ['D']), 1);
  assert.deepEqual(items.A, { name: 'Alt', desc: 'sauber', tags: ['{ce1fd21c}'] });
  assert.deepEqual([items.B.desc, items.C.desc, items.D.desc, items.F], ['b', 'c', 'd', undefined]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  AUTOFIX_MAX, AUTOFIX_LANGS, applyAutofixUpdates, assertAutofixOk, augmentThings, autofixFromNotes, chronological, itemThings,
  midDay, notesCatalog, parseSide, resolveLine, traitThings, unitThings, withPublishDates,
} from './tft-notes-autofix.mjs';
import { loadSetNotes, numberPattern } from './tft-value-corrections.mjs';
import { notesFromHtml } from '../detect-tft-bpatches.mjs';

const fixture = name => new URL(`../fixtures/${name}`, import.meta.url);
const json = p => JSON.parse(readFileSync(new URL(`../../public/${p}`, import.meta.url), 'utf8'));

// ---------------------------------------------------------------- Set 19 aus den Fixtures
// tft-notes-autofix-19.json.gz: Namensverzeichnis + die 87 Sachen, auf die eine Riot-Zeile
// 19.1/19.2 zeigt, Stand c8532e8f (alt, vor der Handtabelle) und a6ada6fd (heute), dazu die
// Handtabelle aus bf8def5e. „old“ ist als Abweichung von „now“ gespeichert.
const F19 = JSON.parse(gunzipSync(readFileSync(fixture('tft-notes-autofix-19.json.gz'))));
const copy = o => JSON.parse(JSON.stringify(o));
function things19(which) {
  return F19.things.filter(t => t[which]).map(t => {
    if (which === 'now' || t.old.full) return { kind: t.kind, id: t.id, name: t.name, fields: copy(t[which].fields), stats: copy(t[which].stats ?? null) };
    const fields = copy(t.now.fields);
    for (const [f, byLang] of Object.entries(t.old.fields)) Object.assign((fields[f] ??= {}), byLang);
    return { kind: t.kind, id: t.id, name: t.name, fields, stats: copy(t.old.stats ?? t.now.stats ?? null) };
  });
}
const notes19 = { '19.1': 'tft-riot-notes-19-1.html', '19.2': 'tft-riot-notes-19-2.html' };
async function changes19() {
  const dated = withPublishDates(async p => notesFromHtml(readFileSync(fixture(notes19[p]), 'utf8'), p));
  const { changes } = await loadSetNotes(['19.1', '19.2'], dated.fetchNotes);
  return { changes, publishByPatch: dated.publishByPatch };
}
const run19 = async (which, extra = {}) => {
  const { changes, publishByPatch } = await changes19();
  const catalog = notesCatalog(which === 'now' ? F19.catalogNow : F19.catalogOld);
  return autofixFromNotes({ catalog, things: things19(which), changes, publishByPatch, set: 19, currentSet: 19, max: Infinity, enabled: true, ...extra });
};
const after = (things, r) => things.map(t => {
  const u = r.updates.get(`${t.kind}|${t.id}`);
  return u ? { ...t, fields: u.fields ?? t.fields, stats: u.stats ?? t.stats } : t;
});

test('T1: heutiger, schon richtiger Stand (a6ada6fd) → keine einzige Aenderung', async () => {
  const r = await run19('now');
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.edits.map(e => `${e.id} ${e.from}→${e.to}`), []);
  // Die sechs Fehltreffer der Gegenprobe (skeptic t1-19-now.out) sind darunter erkannt.
  const reasons = new Map(r.skipped.filter(s => s.thing).map(s => [s.line, s.reason]));
  assert.equal(reasons.get('Riot 19.1 Mid 08.12.: Illaoi · Base Fame Per Cast: 2 → 3'), 'neuer Wert steht schon da', 'Illaoi „2 hex line“');
  assert.equal(reasons.get('Riot 19.2: Classical · 4-Piece Classical Heal: 10% → 8%'), 'neuer Wert steht schon da', 'Classical „deal 10% reduced damage“');
});

test('T0: alter Stand (c8532e8f) — mindestens 46 gleich der Handtabelle bf8def5e, 0 abweichend; zweiter Lauf aendert nichts', async () => {
  const r = await run19('old');
  const key = x => `${x.kind}|${x.id}|${x.key ?? ''}|${x.from}|${x.to}`;
  const hand = new Set(F19.hand.map(key));
  const same = r.edits.filter(e => hand.has(key(e)));
  const other = r.edits.filter(e => !hand.has(key(e)));
  assert.ok(same.length >= 46, `nur ${same.length} gleich`);
  assert.deepEqual(other.map(key), [], 'abweichend oder ohne Handeintrag');
  // Gemessen 17.12.2026: 49 gleich (42 Texte, 7 Grundwerte).
  assert.equal(same.filter(e => e.kind === 'stat').length, 7);
  const { changes, publishByPatch } = await changes19();
  const again = autofixFromNotes({ catalog: notesCatalog(F19.catalogOld), things: after(things19('old'), r), changes, publishByPatch, set: 19, currentSet: 19, max: Infinity, enabled: true });
  assert.deepEqual(again.edits, []);
});

test('T0: geschriebene Werte je Sprache — Ekko 30% → 35% ueberall, Garen 3-Sterne-Reihe', async () => {
  const r = await run19('old');
  const ekko = r.updates.get('unit|DA_Ekko19').fields.desc;
  for (const l of AUTOFIX_LANGS) assert.match(ekko[l], /35%/, l);
  for (const l of AUTOFIX_LANGS) assert.doesNotMatch(ekko[l], /(?<![\d./])30%/, l);
  const garen = r.updates.get('unit|DA_Garen19').fields.desc;
  for (const l of AUTOFIX_LANGS) assert.ok(garen[l].includes('375/435/1500') && garen[l].includes('70/105/1500'), l);
});

// ---------------------------------------------------------------- Set 18 (eingefroren)
test('T2: Set 18 — die Fehltreffer der Gegenprobe (t2-18.out) werden keine Aenderung', () => {
  const bundle = json('tft-assets-18.json');
  const unitInfo = json('tft-unit-info-18.json');
  const itemTexts = json('tft-item-texts-18.json');
  const { changes, publishByPatch } = JSON.parse(gunzipSync(readFileSync(fixture('tft-notes-autofix-18-changes.json.gz'))));
  const catalog = notesCatalog({ champions: bundle.champions, unitIds: Object.keys(unitInfo.units), traits: bundle.traits, items: bundle.items, activeItems: bundle.active.items, augments: bundle.augments, activeAugments: bundle.active.augments });
  const things = [
    ...unitThings(unitInfo.units, bundle.champions), ...traitThings(bundle.traits),
    ...itemThings(itemTexts.items, bundle.items, bundle.active.items), ...augmentThings(bundle.augments, bundle.active.augments),
  ];
  const r = autofixFromNotes({ catalog, things, changes, publishByPatch, set: 18, currentSet: 18, max: Infinity, enabled: true });
  const got = r.edits.map(e => `${e.id} ${e.from}→${e.to}`);
  const wrong = [
    'DA_HandOfJustice 15%', 'DA_BloodthirsterRadiant 50%', 'DA_Artifact_BlightingJewel 4', 'DA_Brambleback18 ',
    'DA_JeweledLotus_I 10%', 'DA_UpwardMobility 1', 'DA_18_Blossom 2', 'DA_ManaPotion18 ', 'DA_ManaPotion18_Radiant 20',
  ];
  for (const w of wrong) assert.ok(!got.some(g => g.startsWith(w.endsWith(' ') ? w : `${w}→`)), `${w} darf nicht geaendert werden`);
  // Was bleibt, steht so in Riots Notes und im eingefrorenen Text noch alt (17.12.2026 nachgesehen).
  assert.deepEqual(got.sort(), [
    'DA_18_EmblemHunter 18%→15%', 'DA_18_EmblemInvoker 3→2', 'DA_18_EmblemJuggernaut 15→10', 'DA_18_Veigar 3%→2%',
    'DA_AdvancedLoan 20→22', 'DA_Corrosion 4→3', 'DA_ManaPotion18_Radiant 90→80', 'DA_SpiritVisage 8%→10%',
  ]);
});

// J: beendete Sets werden nie mehr geaendert (feedback_riot_api_first). Pruefsumme mit
// LF-Zeilenenden (Windows-Arbeitskopien haben teils CRLF). null = Datei gibt es nicht.
const frozen = {
  'tft-assets-17.json': '86dc1148929583e74dd3ad6e3d76684b0cdb87c66b6475c0bce8d3fca11ec08a',
  'tft-unit-info-17.json': null,
  'tft-item-texts-17.json': null,
  'tft-assets-18.json': '7b8d6fa2b6488a60b2aee51fa15e884fa646f41b73196473f4ac005a2c60364c',
  'tft-unit-info-18.json': '6049628756aa3fffe43a660efcc9d4a76177f3a36e180307943b80322f76b208',
  'tft-item-texts-18.json': '62dd905637260a6748f77527ebe53d36eb011c66116a0aa8bd0a4b329038e12f',
};
for (const [file, hash] of Object.entries(frozen)) {
  test(`J: ${file} ist eingefroren`, () => {
    const url = new URL(`../../public/${file}`, import.meta.url);
    if (hash == null) { assert.ok(!existsSync(url), `${file} darf fuer ein beendetes Set nicht neu entstehen`); return; }
    const text = readFileSync(url, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(text).digest('hex'), hash);
  });
}

// ---------------------------------------------------------------- Einzelfaelle
const LANGS = AUTOFIX_LANGS;
const six = t => Object.fromEntries(LANGS.map(l => [l, typeof t === 'string' ? t : t[l] ?? t.en]));
const thing = (kind, id, name, text, more = {}) => ({ kind, id, name, fields: { desc: six(text) }, ...more });
function catalogOf(things) {
  const pick = kind => Object.fromEntries(things.filter(t => t.kind === kind).map(t => [t.id, { name: t.name }]));
  return notesCatalog({
    champions: pick('unit'), traits: pick('trait'), items: pick('item'), activeItems: things.filter(t => t.kind === 'item').map(t => t.id),
    augments: pick('augment'), activeAugments: things.filter(t => t.kind === 'augment').map(t => t.id),
  });
}
const line = (entity, label, old, neu, more = {}) => ({ patch: '19.2', mid: false, section: 'LARGE CHANGES', entity, label, old, new: neu, ...more });
const fix = (things, changes, more = {}) => autofixFromNotes({ catalog: catalogOf(things), things, changes, set: 19, currentSet: 19, enabled: true, ...more });
const textOf = (r, key, lang = 'en', field = 'desc') => r.updates.get(key)?.fields?.[field]?.[lang];

test('F: Seiten lesen — Tausender, Reihe, ein Einheitenwort; zusammengesetzt nie', () => {
  assert.deepEqual(parseSide('150,000')?.nums, [150000]);
  assert.deepEqual(parseSide('8,000 AD')?.nums, [8000]);
  assert.deepEqual(parseSide('30000')?.nums, [30000]);
  assert.deepEqual(parseSide('25,000')?.nums, [25000]);
  assert.deepEqual(parseSide('4.5s')?.nums, [4.5]);
  assert.deepEqual(parseSide('375/435/2400 AP')?.nums, [375, 435, 2400]);
  assert.equal(parseSide('+120%')?.pct, true);
  for (const bad of ['2,5', '15 + 30% AP', '50% max HP', '40% of damage', '2g/1g', '90,000/230,000/', '5g, Max Health Damage: 15% ⇒ 12%', '']) {
    assert.equal(parseSide(bad), null, bad);
  }
});

test('F: 30000 → 25,000 als letzter Wert einer Reihe; „15 + 30% AP“ und zweiter Pfeil aendern nichts', () => {
  const fae = thing('trait', 'T_Fae', 'Fae', 'Pixie thresholds: 10000/20000/30000 gold.');
  const r = fix([fae], [line('Fae (2/4)', '6th Pixie Threshold', '30000', '25,000')]);
  assert.equal(textOf(r, 'trait|T_Fae', 'de'), 'Pixie thresholds: 10000/20000/25000 gold.');
  const bramble = thing('unit', 'U_Bramble', 'Brambleback', 'Ignore 15 + 30% AP Armor.');
  const r2 = fix([bramble], [line('Brambleback', 'Armor Ignore', '15 + 30% AP', '20 + 25% AP'), line('Brambleback', 'Cost', '5g → 4g', '3g')]);
  assert.equal(r2.edits.length, 0);
  assert.ok(r2.skipped.every(s => s.reason === 'Zeile nicht eindeutig lesbar (F)'));
});

test('I: „2,5“ ist keine 2; Dezimalkomma wird gefunden und je Sprache geschrieben', () => {
  assert.equal(('über 2,5 Sekunden'.match(numberPattern('2')) || []).length, 0);
  assert.equal(('per 1,000 max Health'.match(numberPattern('1')) || []).length, 0);
  assert.equal(('über 2,5 Sekunden'.match(numberPattern('2.5', undefined, ',')) || []).length, 1);
  // Text mit Komma (Riot-Text de/es/fr): alt 2,5 gefunden, neu 3,5 mit Komma
  const a = thing('augment', 'A_X', 'Xyz', { en: 'Stun for 2.5 seconds, 1.5 more.', de: 'Betäubt 2,5 Sek., 1,5 mehr.', es: '2,5 s, 1,5 más.', fr: '2,5 s, 1,5 de plus.' });
  const r = fix([a], [line('Xyz', 'Stun Duration', '2.5s', '3.5s')]);
  assert.equal(textOf(r, 'augment|A_X', 'en'), 'Stun for 3.5 seconds, 1.5 more.');
  assert.equal(textOf(r, 'augment|A_X', 'de'), 'Betäubt 3,5 Sek., 1,5 mehr.');
  assert.equal(textOf(r, 'augment|A_X', 'zh'), 'Stun for 3.5 seconds, 1.5 more.');
  // Text mit Punkt (tactics.tools schreibt auch de mit Punkt): bleibt Punkt
  const u = thing('unit', 'U_K', 'Kayle', { en: 'For 4 seconds, 2.5 more.', de: 'Für 4 Sekunden, 2.5 mehr.' });
  const r2 = fix([u], [line('Kayle', 'Ability Duration', '4s', '4.5s')]);
  assert.equal(textOf(r2, 'unit|U_K', 'de'), 'Für 4.5 Sekunden, 2.5 mehr.');
});

test('G: Radiant nur aufs Radiant-Item, nie aufs Grund-Item; ohne Radiant-Item nichts', () => {
  const base = thing('item', 'I_BB', 'Blue Buff', 'Gain 10 Mana.');
  const rad = thing('item', 'I_BB_R', 'Radiant Blue Buff', 'Gain 10 Mana and 30% AP.');
  const r = fix([base, rad], [line('Blue Buff', 'Mana', '10', '20', { section: 'RADIANT ITEMS' })]);
  assert.equal(r.updates.has('item|I_BB'), false);
  assert.equal(textOf(r, 'item|I_BB_R'), 'Gain 20 Mana and 30% AP.');
  const r2 = fix([base, rad], [line('Blue Buff', 'Radiant Mana', '10', '20')]);
  assert.equal(r2.updates.has('item|I_BB'), false);
  assert.equal(textOf(r2, 'item|I_BB_R'), 'Gain 20 Mana and 30% AP.');
  const r3 = fix([base], [line('Blue Buff', 'Radiant Mana', '10', '20')]);
  assert.equal(r3.edits.length, 0);
  assert.equal(r3.skipped[0].reason, 'Radiant ohne eigenes Item');
  // Name ist schon das Radiant-Item, unter RADIANT ITEMS oder ohne Namen darueber
  const r4 = fix([base, rad], [line('Radiant Blue Buff', 'Mana', '10', '20', { section: 'RADIANT ITEMS' })]);
  assert.deepEqual(r4.edits.map(e => e.id), ['I_BB_R']);
  const r5 = fix([base, rad], [line(null, 'Radiant Blue Buff Mana', '10', '20')]);
  assert.deepEqual(r5.edits.map(e => e.id), ['I_BB_R']);
});

test('G: Item und Augment gleichen Namens — Mid-Patch-Zeile ohne Abschnitt aendert keins, Abschnitt AUGMENTS das Augment', () => {
  const item = thing('item', 'I_RO', "Randuin's Omen", 'Gain 33 Armor.');
  const aug = thing('augment', 'A_RO', "Randuin's Omen", 'Gain a Randuin, 33 Armor.');
  const mid = fix([item, aug], [line("Randuin's Omen", 'Resists', '33', '40', { mid: true, rank: 1118, section: undefined })]);
  assert.equal(mid.edits.length, 0);
  assert.equal(mid.skipped[0].reason, 'Item und Augment gleichen Namens, Abschnitt unklar');
  const main = fix([item, aug], [line("Randuin's Omen", 'Resists', '33', '40', { section: 'AUGMENTS' })]);
  assert.deepEqual(main.edits.map(e => e.id), ['A_RO']);
});

test('G + A: Etikett-Rueckfall nur ohne Namen darueber; Zwilling ueber den Klammer-Zusatz', () => {
  const lotus = thing('augment', 'A_JL', 'Jeweled Lotus I', 'Grants 10% Critical Strike Damage.');
  const r = fix([lotus], [line('Frontline Foundation can now grant Yorick', 'Jeweled Lotus I Crit Chance', '10%', '15%')]);
  assert.equal(r.edits.length, 0);
  assert.equal(resolveLine(line(null, 'Jeweled Lotus I Crit Chance', '10%', '15%'), catalogOf([lotus])).thing?.id, 'A_JL');
  const kda = thing('unit', 'DA_AkaliKDA19', 'Akali', 'Targets are 10% Vulnerable.');
  const td = thing('unit', 'DA_Akali_TrueDamage19', 'Akali', 'Gain 25% Durability.');
  const r2 = fix([kda, td], [line('Akali (K/DA)', 'Vulnerable', '10%', '8%'), line('Akali', 'Durability', '25%', '30%')]);
  assert.deepEqual(r2.edits.map(e => `${e.id} ${e.from}→${e.to}`), ['DA_AkaliKDA19 10%→8%']);
});

test('B + D: Zahl zweimal oder in einer Sprache fehlend → nichts; 3-Sterne nur als letzter Wert genau einer Reihe', () => {
  const twice = thing('unit', 'U_Y', 'Yuumi', 'Deal 40% to target and 40% around.');
  assert.equal(fix([twice], [line('Yuumi', 'Topple', '40%', '45%')]).edits.length, 0);
  const noKo = { ...thing('unit', 'U_Z', 'Zeri', 'Ignore 40% Armor.'), fields: { desc: { en: 'Ignore 40% Armor.', de: 'Ignoriert 40% Rüstung.' } } };
  assert.equal(fix([noKo], [line('Zeri', 'Armor Pen', '40%', '35%')]).edits.length, 0);
  const garen = thing('unit', 'U_G', 'Garen', 'Heal 375/435/2400 and deal 70/105/2400.');
  assert.equal(fix([garen], [line('Garen', 'Heal', '2400 AP', '1500 AP')]).edits.length, 0, 'zwei Reihen enden auf 2400');
  const one = thing('unit', 'U_G', 'Garen', 'Heal 375/435/2400 and deal 70/105/2800.');
  const r = fix([one], [line('Garen', 'Heal', '2400 AP', '1500 AP'), line('Garen', 'Damage', '2800 AP', '1500 AP')]);
  assert.equal(textOf(r, 'unit|U_G', 'fr'), 'Heal 375/435/1500 and deal 70/105/1500.');
  const loose = thing('unit', 'U_S', 'Shyvana', 'Gain 3000 Health. Deal 100/150/3000.');
  assert.equal(fix([loose], [line('Shyvana', 'Dragon Health', '3000', '2000')]).edits.length, 0, 'lose 3000 daneben');
});

test('H: Ruecknahme — Text auf altem Wert bleibt, Text auf Zwischenwert geht zurueck', () => {
  const lines = [line('Vayne', 'Damage Reduction', '50%', '40%'), line('Vayne', 'Damage Reduction', '40%', '50%', { mid: true, rank: 1118 })];
  assert.equal(fix([thing('unit', 'U_V', 'Vayne', 'Gain 50% Durability.')], lines).edits.length, 0);
  const r = fix([thing('unit', 'U_V', 'Vayne', 'Gain 40% Durability.')], lines);
  assert.equal(textOf(r, 'unit|U_V'), 'Gain 50% Durability.');
  // Ruecknahme unter anderem Etikett (18.5 Brambleback „Heal“ / Mid „Healing On-Hit“) ebenso
  const r2 = fix([thing('unit', 'U_B', 'Brambleback', 'Heal 4% on hit.')], [line('Brambleback', 'Heal', '4%', '5%'), line('Brambleback', 'Healing On-Hit', '5%', '4%', { mid: true, rank: 1025 })]);
  assert.equal(r2.edits.length, 0);
});

test('H + E: Kette — vom Anfang bis zum Ende; Endwert schon im Text → nichts', () => {
  const lines = [line('Illbeats', 'Bonus', '10', '12'), line('Illbeats', 'Bonus', '12', '14', { mid: true, rank: 1118 })];
  const r = fix([thing('trait', 'T_I', 'Illbeats', 'Gain 10 Decibels.')], lines);
  assert.equal(textOf(r, 'trait|T_I'), 'Gain 14 Decibels.');
  assert.equal(r.edits[0].lines.length, 2);
  assert.match(r.log[0], /^autofix: T_I desc 10 → 14 \(Riot 19\.2: Illbeats · Bonus: 10 → 12 ; Riot 19\.2 Mid 18\.12\.: Illbeats · Bonus: 12 → 14\)$/);
  assert.equal(fix([thing('trait', 'T_I', 'Illbeats', 'Gain 10 Decibels, max 14.')], lines).edits.length, 0);
  assert.equal(fix([thing('trait', 'T_I', 'Illbeats', 'Gain 10 Decibels, 12 at most.')], lines).edits.length, 0, 'Zwischenwert daneben');
  // Zwei Zeilen im selben Block, die sich Werte teilen (10 → 15, 15 → 20): keine Kette, beide unsicher.
  const same = [line('Illbeats', 'A', '10', '15'), line('Illbeats', 'B', '15', '20')];
  assert.equal(fix([thing('trait', 'T_I', 'Illbeats', 'Gain 10 and 15.')], same).edits.length, 0);
});

test('H: Dezember → Januar — Mid-Patch im Januar kommt nach dem Dezember-Tag', () => {
  // parseRiotChanges sortiert ohne Jahr: 4. Januar (Rang 4) vor 20. Dezember (Rang 1120).
  const jan = line('Zeri', 'Armor Pen', '35%', '30%', { mid: true, rank: 4 });
  const dec = line('Zeri', 'Armor Pen', '40%', '35%', { mid: true, rank: 1120 });
  const order = chronological([line('Zeri', 'Mana', '1', '2'), jan, dec], { '19.2': '2026-12-15T19:00:00.000Z' }).map(x => x.c.rank ?? 'main');
  assert.deepEqual(order, ['main', 1120, 4]);
  assert.equal(midDay(4, '2026-12-15T19:00:00.000Z'), Date.UTC(2027, 0, 4));
  assert.equal(midDay(1120, '2026-12-15T19:00:00.000Z'), Date.UTC(2026, 11, 20));
  const zeri = () => thing('unit', 'U_Z', 'Zeri', 'Ignore 40% Armor.');
  const r = fix([zeri()], [jan, dec], { publishByPatch: { '19.2': '2026-12-15T19:00:00.000Z' } });
  assert.equal(textOf(r, 'unit|U_Z'), 'Ignore 30% Armor.');
  assert.equal(textOf(fix([zeri()], [jan, dec]), 'unit|U_Z'), 'Ignore 30% Armor.', 'ohne Datum: Ruecksprung erkannt');
});

test('C: Grundwerte Feld fuer Feld wie der Melder, Ruecknahme ohne Aenderung', () => {
  const mundo = thing('unit', 'U_M', 'Dr. Mundo', 'Heal.', { stats: { hp: 1100, armor: 60, magicResist: 60, mana: 180, initialMana: 40 } });
  const r = fix([mundo], [line('Dr. Mundo', 'Resists', '60', '65'), line('Dr. Mundo', 'Mana', '40/180', '50/180'), line('Dr. Mundo', 'Health', '1100', '1200'), line('Dr. Mundo', 'Health', '1200', '1100', { mid: true, rank: 1118 })]);
  assert.deepEqual(r.updates.get('unit|U_M').stats, { hp: 1100, armor: 65, magicResist: 65, mana: 180, initialMana: 50 });
  assert.deepEqual(r.edits.map(e => `${e.key} ${e.from}→${e.to}`).sort(), ['armor 60→65', 'initialMana 40→50', 'magicResist 60→65']);
});

test('Zweiter Lauf auf dem eigenen Ergebnis aendert nichts', () => {
  const things = [thing('unit', 'U_E', 'Ekko', 'Rewind 30% of damage.'), thing('trait', 'T_A', 'Arcanist', 'Gain 30% AP, 75% for Arcanists.')];
  const lines = [line('Ekko', 'Rewind', '30%', '35%'), line('Arcanist', 'Teamwide AP', '30%', '35%'), line('Arcanist', 'Arcanist AP', '75%', '80%')];
  const r = fix(things, lines);
  assert.equal(r.edits.length, 3);
  assert.equal(fix(after(things, r), lines).edits.length, 0);
});

test('J + K: anderes Set und Notschalter aendern nichts; mehr als AUTOFIX_MAX → keine', () => {
  const t = [thing('unit', 'U_E', 'Ekko', 'Rewind 30% of damage.')];
  const l = [line('Ekko', 'Rewind', '30%', '35%')];
  assert.equal(fix(t, l, { set: 18 }).status, 'other-set');
  assert.equal(fix(t, l, { set: 18 }).updates.size, 0);
  const off = fix(t, l, { enabled: false });
  assert.equal(off.status, 'off');
  assert.equal(off.updates.size, 0);
  const many = n => Array.from({ length: n }, (_, i) => thing('unit', `U_${i}`, `Unit${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}`, 'Rewind 30% of damage.'));
  const lines = things => things.map(x => line(x.name, 'Rewind', '30%', '35%'));
  const ok = many(AUTOFIX_MAX);
  assert.equal(fix(ok, lines(ok)).status, 'ok');
  const cap = many(AUTOFIX_MAX + 1);
  const r = fix(cap, lines(cap));
  assert.equal(r.status, 'cap');
  assert.equal(r.updates.size, 0);
  assert.match(r.log[0], /^WARN autofix: 61 automatische Aenderungen/);
  const env = execFileSync(process.execPath, ['--input-type=module', '-e', `import('${new URL('./tft-notes-autofix.mjs', import.meta.url).href}').then(m => process.stdout.write(String(m.NOTES_AUTOFIX)))`], { env: { ...process.env, TFT_NOTES_AUTOFIX: '0' }, encoding: 'utf8' });
  assert.equal(env, 'false');
});

test('Zurueckschreiben in die Dateiformate der Skripte', () => {
  const units = { U: { ability: { desc: { en: 'a 30%', de: 'b 30%' } }, stats: { hp: 1, mana: 2 } } };
  const textItems = { I: { i18n: { en: { desc: 'x', stats: '10 AD' }, de: { desc: 'y', name: 'N' } } } };
  const traits = { T: { desc: 'e', descs: { de: 'd' } } };
  const augments = { A: { desc: 'old', i18n: { en: { name: 'A', desc: 'old' }, de: { name: 'A', desc: 'alt' } } } };
  const updates = new Map([
    ['unit|U', { fields: { desc: { en: 'a 35%', de: 'b 35%' } }, stats: { hp: 1, mana: 3 } }],
    ['item|I', { fields: { desc: { en: 'x' }, stats: { en: '15 AD', de: 'neu' } } }],
    ['trait|T', { fields: { desc: { en: 'E', de: 'D', ko: 'K' } } }],
    ['augment|A', { fields: { desc: { en: 'new', de: 'neu' } } }],
  ]);
  applyAutofixUpdates(updates, { units, textItems, traits, augments });
  assert.deepEqual(units.U, { ability: { desc: { en: 'a 35%', de: 'b 35%' } }, stats: { hp: 1, mana: 3 } });
  assert.deepEqual(textItems.I.i18n, { en: { desc: 'x', stats: '15 AD' }, de: { desc: 'y', name: 'N' } }, 'kein neues Feld');
  assert.deepEqual(traits.T, { desc: 'E', descs: { de: 'D' } });
  assert.deepEqual(augments.A, { desc: 'new', i18n: { en: { name: 'A', desc: 'new' }, de: { name: 'A', desc: 'neu' } } });
});

test('Skripte: Reihen-Regel → automatische Regel → Handtabelle, Notschalter benannt', () => {
  const src = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const unit = src('refresh-unit-info.mjs');
  assert.ok(unit.indexOf('replaySeries(u.ability.desc') < unit.indexOf('autofixFromNotes('), 'unit: Reihen zuerst');
  assert.ok(unit.indexOf('autofixFromNotes(') < unit.indexOf("TEXT_CORRECTIONS.filter(e => e.kind === 'stat')"), 'unit: Grundwerte-Tabelle danach');
  assert.ok(unit.indexOf('autofixFromNotes(') < unit.indexOf("TEXT_CORRECTIONS.filter(x => x.kind === 'unit')"), 'unit: Text-Tabelle danach');
  assert.ok(unit.indexOf('autofixFromNotes(') < unit.indexOf('adByStarOf(u.stats'), 'Grundwerte vor Angriffsschaden je Stern');
  const item = src('refresh-item-texts.mjs');
  assert.ok(item.indexOf('autofixFromNotes(') > 0 && item.indexOf('autofixFromNotes(') < item.indexOf("TEXT_CORRECTIONS.filter(e => e.kind === 'item')"));
  const assets = src('fetch-tft-assets.mjs');
  assert.ok(assets.indexOf('autofixFromNotes(') > assets.indexOf('for (const entry of SENTENCE_CORRECTIONS)'));
  assert.ok(assets.indexOf('autofixFromNotes(') < assets.indexOf("TEXT_CORRECTIONS.filter(e => e.kind === 'augment' || e.kind === 'trait')"));
  for (const s of [unit, item, assets]) assert.ok(s.includes('TFT_NOTES_AUTOFIX'), 'Notschalter im Skript genannt');
});

test('autofixCovers: „already“ der Handtabelle nur still, wenn die Automatik denselben Wert gesetzt hat', async () => {
  const { autofixCovers } = await import('./tft-notes-autofix.mjs');
  const updates = new Map([
    ['unit|TFT19_Ekko', { fields: { desc: { en: 'x' } }, edits: [{ kind: 'unit', id: 'TFT19_Ekko', from: '30%', to: '35%' }] }],
    ['unit|TFT19_DrMundo', { stats: { armor: 65 }, edits: [{ kind: 'stat', id: 'TFT19_DrMundo', key: 'armor', from: 60, to: 65 }] }],
    ['item|TFT_Item_AdaptiveHelm', { fields: { desc: { en: 'y' } }, edits: [{ kind: 'item', id: 'TFT_Item_AdaptiveHelm', from: '80', to: '85' }] }],
  ]);
  assert.equal(autofixCovers(updates, { kind: 'unit', id: 'TFT19_Ekko', from: '30%', to: '35%' }), true);
  assert.equal(autofixCovers(updates, { kind: 'unit', id: 'TFT19_Ekko', from: '20%', to: '25%' }), false);  // andere Zahl derselben Unit
  assert.equal(autofixCovers(updates, { kind: 'stat', id: 'TFT19_DrMundo', key: 'armor', from: 60, to: 65 }), true);
  assert.equal(autofixCovers(updates, { kind: 'stat', id: 'TFT19_DrMundo', key: 'mr', from: 60, to: 65 }), false); // anderer Grundwert
  assert.equal(autofixCovers(updates, { kind: 'stat', id: 'TFT19_Ekko', key: 'armor', to: 35 }), false);   // Text geaendert, nicht Grundwert
  assert.equal(autofixCovers(updates, { kind: 'unit', id: 'TFT19_DrMundo', to: '65' }), false);            // Grundwert, nicht Text
  assert.equal(autofixCovers(updates, { kind: 'item', id: 'TFT_Item_AdaptiveHelm', to: '85' }), true);
  assert.equal(autofixCovers(updates, { kind: 'augment', id: 'TFT_Item_AdaptiveHelm', to: '85' }), false);
  assert.equal(autofixCovers(new Map(), { kind: 'unit', id: 'TFT19_Ekko', to: '35%' }), false);
  assert.equal(autofixCovers(undefined, { kind: 'unit', id: 'TFT19_Ekko', to: '35%' }), false);
});

test('G: Art des Abschnitts — Encounter und System nie, Abschnitt mit Art nur diese Art', () => {
  const trait = thing('trait', 'T_S', 'Superstar', 'Every 2 rounds, gain a fan.');
  const enc = fix([trait], [line('Superstar', 'Rounds to grant champions', '2', '3', { section: 'SYSTEM CHANGES · Opening Encounters' })]);
  assert.equal(enc.updates.size, 0);
  assert.equal(enc.skipped[0].reason, 'Abschnitt ohne Sachen des Sets');
  // Item unter TRAITS (Riot 19.1 Mid „TRAITS · Ionic Spark“): nicht das Item
  const item = thing('item', 'I_IS', 'Ionic Spark', 'Gain 22% AD.');
  const wrong = fix([item], [line('Ionic Spark', '5-Piece AD/AP', '22%', '25%', { section: 'TRAITS' })]);
  assert.equal(wrong.updates.size, 0);
  assert.equal(wrong.skipped[0].reason, 'Art passt nicht zum Abschnitt');
  // gleiche Zeile unter ITEMS: wie gehabt
  const right = fix([item], [line('Ionic Spark', 'AD', '22%', '25%', { section: 'LARGE CHANGES · ITEMS' })]);
  assert.equal(textOf(right, 'item|I_IS'), 'Gain 25% AD.');
  // Radiant als Unterueberschrift (Set-19-Format): nie das Grund-Item
  const base = thing('item', 'I_BB', 'Blue Buff', 'Gain 10 Mana.');
  const rad = thing('item', 'I_BB_R', 'Radiant Blue Buff', 'Gain 10 Mana.');
  const r = fix([base, rad], [line('Blue Buff', 'Mana', '10', '20', { section: 'LARGE CHANGES · RADIANT ITEMS' })]);
  assert.equal(textOf(r, 'item|I_BB'), undefined);
  assert.equal(textOf(r, 'item|I_BB_R'), 'Gain 20 Mana.');
});

test('H: Kette nur bei gleicher Art der Zahl; F: „1.5k“ ist keine Zahl', () => {
  const t = [thing('unit', 'U_A', 'Annie', 'Deal 10 damage. Gain 12% crit.')];
  const mixed = fix(t, [
    line('Annie', 'Damage', '10', '12'),
    line('Annie', 'Crit Chance', '12%', '15%', { mid: true, rank: 1218 }),
  ]);
  // keine Kette 10 → 12 → 15 (vorher: „Deal 15 damage“); beide teilen die 12 → nichts, der Melder meldet
  assert.equal(textOf(mixed, 'unit|U_A'), undefined);
  assert.ok(mixed.skipped.every(x => x.reason === 'teilt Werte mit anderer Zeile'));
  assert.equal(parseSide('1.5k'), null);
  assert.deepEqual(parseSide('4s').nums, [4]);
});

test('K: Obergrenze zaehlt nur den juengsten Patch; assertAutofixOk bricht bei Ueberschreitung ab', () => {
  const many = n => Array.from({ length: n }, (_, i) => thing('unit', `U_${i}`, `Unit${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}`, 'Rewind 30% of damage.'));
  const old = many(AUTOFIX_MAX + 5);
  const fresh = thing('unit', 'U_new', 'Newunit', 'Rewind 30% of damage.');
  const ls = [...old.map(x => line(x.name, 'Rewind', '30%', '35%', { patch: '19.1' })), line('Newunit', 'Rewind', '30%', '35%')];
  const r = fix([...old, fresh], ls);
  assert.equal(r.status, 'ok');
  assert.equal(r.edits.length, AUTOFIX_MAX + 6);
  assert.doesNotThrow(() => assertAutofixOk(r));
  const cap = fix(old, old.map(x => line(x.name, 'Rewind', '30%', '35%')));
  assert.equal(cap.status, 'cap');
  assert.throws(() => assertAutofixOk(cap), /nichts geschrieben/);
});

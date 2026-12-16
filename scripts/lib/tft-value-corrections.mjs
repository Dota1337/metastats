// Zahlen, die in den Rohdaten fehlen oder veraltet sind, aus Riots Patch-Notes
// nachziehen. User 01.11.2026: „Mit jedem Patch kommen ja neue Zahlen und wir
// muessen diese ebenfalls immer aktuell haben“.
//
// Warum das noetig ist (gemessen 01.11.2026, Riot 18.5):
// - CDragon latest traegt manche Aenderungen des laufenden Patches noch nicht:
//   Riftbeast (7) AD/AP 6 % statt 5 %, Nesting Anvils 4 statt 6 Gold. CDragon pbe
//   hat die neuen Werte. Das passiert haeufig, Rapidfire aus 18.2 kam einen Monat
//   zu spaet.
// - Faehigkeits-Texte kommen von tactics.tools und liegen mehrere Patches zurueck
//   (Kha'Zix 285/400/580, Riot 27.10. 230/310/450). CDragon hat dort gar keine Werte.
//
// Drei Wege, alle mit Riots Notes als Massstab:
// 1. correctFromNotes: Rohwert weicht von pbe ab UND eine Notes-Zeile derselben
//    Sache sagt exakt Alt ⇒ Neu. Zieht CDragon nach, gibt es keinen Unterschied
//    mehr und die Korrektur faellt von selbst weg. Ohne Zeile bleibt der Wert:
//    dann kommt er erst mit dem naechsten Patch (Taric-Mana, Blossom am 01.11.).
// 2. replaySeries: Zahlenreihen im Text in zeitlicher Folge ersetzen. Nur Reihen
//    („190/285/470“), einzelne Zahlen sind nicht eindeutig genug.
// 3. Tabellen von Hand fuer das, was 1 und 2 nicht erreichen. Passt der Wert nicht
//    mehr, wird gemeldet und nichts geaendert, nie abgebrochen: der Abruf laeuft
//    mit vielen anderen Daten, ein Abbruch liesse sie still veralten.

import { nameKey, seriesOf, isPercent, parseRiotChanges, parseRiotStatus } from './tft-riot-notes.mjs';
import { createHash } from 'node:crypto';

const NEAR = 0.0015;
const near = (a, b) => Math.abs(a - b) < NEAR;

// Riot speichert Werte teils unter dem Hash des Namens, FNV-1a-32 ueber den
// kleingeschriebenen Namen (`{1b76cfed}` = CapstoneAD).
export function binHash(name) {
  let h = 0x811c9dc5;
  for (const ch of String(name).toLowerCase()) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `{${h.toString(16).padStart(8, '0')}}`;
}

/**
 * Gehoert eine Notes-Zeile zu dieser Sache? Name steht als Elternzeile, am Ende
 * einer verklebten Elternzeile („… other line Bronze for Life II“) oder vorn im
 * Etikett („Camille Ability Damage“).
 */
export function changeMatchesName(change, name) {
  const key = nameKey(name);
  if (!key) return false;
  const entity = nameKey(change.entity);
  if (entity && (entity === key || entity.endsWith(key))) return true;
  // Vorn im Etikett gewinnt auch bei fremder Elternzeile: flache Listen erben den
  // letzten Namen davor (18.4: „Camille Ability Damage: …“).
  return nameKey(change.label).startsWith(key);
}

// Passt Rohwert → pbe-Wert zur Zeile? Reihen werden stellenweise verglichen,
// Prozent-Zeilen auch als Anteil (6 % = 0,06).
export function changeMatchesValues(change, from, to) {
  const olds = seriesOf(change.old);
  const news = seriesOf(change.new);
  if (!olds.length || olds.length !== news.length) return false;
  const scales = isPercent(change.old) || isPercent(change.new) ? [1, 100] : [1];
  for (let i = 0; i < olds.length; i++) {
    for (const s of scales) {
      if (near(from * s, olds[i]) && near(to * s, news[i])) return true;
    }
  }
  return false;
}

function numericDiffs(live, pbe) {
  const out = [];
  if (!live || !pbe) return out;
  for (const [key, value] of Object.entries(live)) {
    const next = pbe[key];
    if (typeof value === 'number' && typeof next === 'number' && !near(value, next)) out.push({ key, from: value, to: next });
  }
  return out;
}

/**
 * Regel 1 auf den Rohdaten. Aendert `cd` und `localeItems` an Ort und Stelle,
 * damit alle Sprachen dieselben Zahlen bekommen (Augment-Texte werden beim Bauen
 * je Sprache aus ihren `effects` aufgeloest). Rueckgabe: { applied, unmatched }.
 */
export function correctFromNotes({ activeSet, pbeSet, items, pbeItems, localeItems, changes }) {
  const applied = [];
  const unmatched = [];
  const lineFor = (name, from, to) => changes.find(c => changeMatchesName(c, name) && changeMatchesValues(c, from, to));

  const pbeTraits = new Map((pbeSet?.traits || []).map(t => [t.apiName, t]));
  for (const trait of activeSet?.traits || []) {
    const other = pbeTraits.get(trait.apiName);
    if (!other) continue;
    for (const effect of trait.effects || []) {
      const twin = (other.effects || []).find(e => e.minUnits === effect.minUnits);
      for (const d of numericDiffs(effect.variables, twin?.variables)) {
        const line = lineFor(trait.name, d.from, d.to);
        const row = { kind: 'trait', id: trait.apiName, name: trait.name, tier: effect.minUnits ?? null, ...d };
        if (!line) { unmatched.push(row); continue; }
        effect.variables[d.key] = d.to;
        applied.push({ ...row, patch: line.patch, line: `${line.label}: ${line.old} ⇒ ${line.new}` });
      }
    }
  }

  const pbeById = new Map((pbeItems || []).map(i => [i.apiName, i]));
  for (const item of items || []) {
    const other = pbeById.get(item.apiName);
    if (!other) continue;
    for (const d of numericDiffs(item.effects, other.effects)) {
      const line = lineFor(item.name, d.from, d.to);
      const row = { kind: 'item', id: item.apiName, name: item.name, ...d };
      if (!line) { unmatched.push(row); continue; }
      item.effects[d.key] = d.to;
      for (const map of Object.values(localeItems || {})) {
        const loc = map.get(item.apiName);
        if (loc?.effects && loc !== item && typeof loc.effects[d.key] === 'number') loc.effects[d.key] = d.to;
      }
      applied.push({ ...row, patch: line.patch, line: `${line.label}: ${line.old} ⇒ ${line.new}` });
    }
  }
  return { applied, unmatched };
}

/**
 * Ersatz fuer den Testserver, wenn CDragon pbe nicht antwortet (522 seit 12.11.2026,
 * User 13.11.: Fehler-Mails alle 3 h). Baut aus den Notes-Korrekturen des letzten
 * Bundles ein pbe im selben Format, `correctFromNotes` laeuft dann unveraendert:
 * eine Korrektur greift nur, solange latest noch den alten Wert hat UND die
 * Notes-Zeile noch steht. Neue Mid-Patch-Aenderungen fehlen bis pbe zurueck ist.
 *
 * - Eintraege derselben Sache in EINEN Eintrag (Blossom Stufe 7 und 9): correctFromNotes
 *   sammelt pbe je apiName, ein zweiter Eintrag wuerde den ersten verdraengen.
 * - Synergie-Werte aus dem letzten Bundle (`previousTraits`), wenn nahe an `to`: dort
 *   steht der Rohwert (0.550000011920929), `to` ist gerundet (0.55) — sonst aendert
 *   sich die Datei ohne Grund, mit Commit und Deploy.
 * - Ruecknahme: sagt eine spaetere Zeile derselben Sache Neu ⇒ Alt, faellt die
 *   Korrektur weg. Im Normalweg traegt pbe die Ruecknahme selbst, hier nicht.
 *   Bewusst nicht `withoutReverted` aus dem Melder: das bildet unter
 *   Sammelueberschriften auch falsche Paare.
 */
export function pbeFromCorrections(corrections, { activeSet, items, changes, previousTraits }) {
  const names = {
    trait: new Map((activeSet?.traits || []).map(t => [t.apiName, t.name])),
    item: new Map((items || []).map(i => [i.apiName, i.name])),
  };
  const lastIndex = (name, from, to) => changes.findLastIndex(c => changeMatchesName(c, name) && changeMatchesValues(c, from, to));
  const traits = new Map();
  const itemMap = new Map();
  const dropped = [];
  for (const c of corrections || []) {
    if (c?.via !== 'notes' || typeof c.from !== 'number' || typeof c.to !== 'number') continue;
    const name = names[c.kind]?.get(c.id);
    if (!name) continue;
    if (lastIndex(name, c.to, c.from) > lastIndex(name, c.from, c.to)) { dropped.push(c); continue; }
    if (c.kind === 'trait') {
      const prev = previousTraits?.[c.id];
      const prevBag = c.tier == null ? prev?.variables : prev?.tiers?.find(t => t.minUnits === c.tier)?.variables;
      const raw = prevBag?.[c.key];
      const value = typeof raw === 'number' && near(raw, c.to) ? raw : c.to;
      if (!traits.has(c.id)) traits.set(c.id, { apiName: c.id, effects: [] });
      const effects = traits.get(c.id).effects;
      // Ohne Stufe (Eclipse) fehlt minUnits auch im Rohformat: null wuerde nie passen.
      let effect = effects.find(e => e.minUnits === (c.tier ?? undefined));
      if (!effect) { effect = c.tier == null ? { variables: {} } : { minUnits: c.tier, variables: {} }; effects.push(effect); }
      effect.variables[c.key] = value;
    } else if (c.kind === 'item') {
      if (!itemMap.has(c.id)) itemMap.set(c.id, { apiName: c.id, effects: {} });
      itemMap.get(c.id).effects[c.key] = c.to;
    }
  }
  return { pbeSet: { traits: [...traits.values()] }, pbeItems: [...itemMap.values()], dropped };
}

// Reihe im Text: nicht mitten in einer laengeren Reihe, darf aber der Anfang einer
// laengeren sein („225/335“ in „225/335/1000“, Riot nennt die 3-Sterne-Zahl nur
// wenn sie sich aendert).
function seriesPattern(values) {
  const body = values.map(v => String(v).replace('.', '\\.')).join('/');
  return new RegExp(`(?<![\\d./])${body}(?![\\d.]|/?\\.)`, 'g');
}

/**
 * Regel 2: Riots Zeilen in zeitlicher Folge auf einen Text je Sprache anwenden.
 * Zahlenreihen sind sprachneutral, also gilt derselbe Ersatz ueberall. Wer auf einem
 * alten Stand steht, laeuft die Kette nach (Kha'Zix 255/… ⇒ 250/… ⇒ 230/…).
 */
export function replaySeries(textByLang, name, changes) {
  const out = { ...textByLang };
  const applied = [];
  for (const c of changes) {
    if (!changeMatchesName(c, name)) continue;
    const olds = seriesOf(c.old);
    const news = seriesOf(c.new);
    if (olds.length < 2 || olds.length !== news.length) continue;
    const re = seriesPattern(olds);
    if (!re.test(out.en ?? '')) continue;
    const to = news.join('/');
    for (const lang of Object.keys(out)) out[lang] = String(out[lang]).replace(seriesPattern(olds), to);
    applied.push({ patch: c.patch, mid: !!c.mid, label: c.label, from: olds.join('/'), to });
  }
  return { text: out, applied };
}

// ----------------------------------------------------------- Tabellen von Hand

const SOURCE_185 = 'https://teamfighttactics.leagueoflegends.com/en-us/news/game-updates/teamfight-tactics-patch-18-5/';
const SOURCE_191 = 'https://teamfighttactics.leagueoflegends.com/en-us/news/game-updates/teamfight-tactics-patch-19-1/';
const SOURCE_192 = 'https://teamfighttactics.leagueoflegends.com/en-us/news/game-updates/teamfight-tactics-patch-19-2/';

/**
 * Texte und Grundwerte von Hand nach Riots Notes. Alle angezeigten Texte kommen von
 * tactics.tools und liegen oft Patches zurueck (Set 19: seit Set-Start nicht
 * aktualisiert, gemessen 16.12.2026). Einzelne Zahlen sind fuer eine Automatik nicht
 * eindeutig, deshalb diese Tabelle. Massstab ist Riot, nicht MetaTFT.
 *
 * `kind` und wo der Eintrag wirkt:
 *   item    tft-item-texts-*.json  i18n[lang][field ?? 'desc']   refresh-item-texts.mjs
 *   augment Bundle augments[id]    desc + i18n[lang].desc         fetch-tft-assets.mjs
 *   trait   Bundle traits[id]      desc + descs[lang]             fetch-tft-assets.mjs
 *   unit    tft-unit-info-*.json   ability.desc[lang]             refresh-unit-info.mjs
 *   stat    tft-unit-info-*.json   stats[key] (Zahl)              refresh-unit-info.mjs
 * `from`/`to`: angezeigte Zahl („35%“, „4.5“) oder ganze Reihe („375/435/2400“).
 * `hits`: so oft steht `from` in JEDER Sprache (sonst 1), sonst wird nichts geaendert.
 * `after`: Regex direkt hinter der Zahl, wenn sie sonst mehrdeutig waere — nur
 * sprachunabhaengige Zeichen (Symbole, „+“). Reihenfolge zaehlt: Ketten (Pentakill
 * 30→35, 35→40) von oben nach unten. `patches`: solange gilt der Eintrag; zieht die
 * Quelle nach, meldet der Lauf „already“ und der Eintrag kann weg.
 */
const P19 = ['19.2', '19.3'];
export const TEXT_CORRECTIONS = Object.freeze([
  // Units 19.2
  { kind: 'unit', id: 'DA_Ekko19', from: '30%', to: '35%', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Evelynn19', from: '40%', to: '35%', patches: P19, source: SOURCE_192 },
  // Riot 4s → 4.5s; MetaTFTs Rohdaten 19.2 sagen weiter 4 — Riot gilt.
  { kind: 'unit', id: 'DA_Kayle19', from: '4', to: '4.5', patches: P19, source: SOURCE_192 },
  // Hauptziel 40 → 45 %, Flaeche laut Riot „45% → 45%“: beide Stellen sind 45 %.
  { kind: 'unit', id: 'DA_Yuumi19', from: '40%', to: '45%', hits: 2, patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_AkaliKDA19', from: '10%', to: '8%', patches: P19, source: SOURCE_192 },
  // 12 % statt 10 % des Lebens, gerundet wie die Quelle (Garen 1300 → 156/281).
  { kind: 'unit', id: 'DA_DrMundo19', from: '130/234/4212', to: '156/281/4212', patches: P19, source: SOURCE_192 },
  // 3-Sterne-Werte (Riot „SMALL CHANGES · Three-star“)
  { kind: 'unit', id: 'DA_Garen19', from: '375/435/2400', to: '375/435/1500', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Garen19', from: '70/105/2800', to: '70/105/1500', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Shyvana19', from: '250/450/3000', to: '250/450/2000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Zac19', from: '475/525/2500', to: '475/525/1500', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Aphelios19', from: '315/475/3000', to: '315/475/8000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Nidalee19', from: '360/540/3000', to: '360/540/8000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Nidalee19', from: '150/225/2000', to: '150/225/4000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Pyke19', from: '300/470/4000', to: '300/470/8000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Vi19', from: '130/200/1500', to: '130/200/8000', patches: P19, source: SOURCE_192 },
  { kind: 'unit', id: 'DA_Vladimir19', from: '110/165/999', to: '110/165/1500', patches: P19, source: SOURCE_192 },
  // Units 19.1 Mid-Patch (02./07./08.12.)
  { kind: 'unit', id: 'DA_Akali_TrueDamage19', from: '25%', to: '30%', patches: P19, source: SOURCE_191 },
  { kind: 'unit', id: 'DA_Zeri19', from: '40%', to: '35%', patches: P19, source: SOURCE_191 },
  { kind: 'unit', id: 'DA_Yone19', from: '25%', to: '30%', patches: P19, source: SOURCE_191 },
  { kind: 'unit', id: 'DA_Vayne19', from: '50%', to: '40%', patches: P19, source: SOURCE_191 },
  // „2 Fame + 1 …“, nicht „2 hex line“
  { kind: 'unit', id: 'DA_Illaoi19', from: '2', to: '3', after: '[^\\d+]{0,40}\\+', patches: P19, source: SOURCE_191 },
  { kind: 'unit', id: 'DA_Illaoi19', from: '185', to: '175', patches: P19, source: SOURCE_191 },
  // Grundwerte
  { kind: 'stat', id: 'DA_Varus19', key: 'mana', from: 70, to: 65, patches: P19, source: SOURCE_192 },
  { kind: 'stat', id: 'DA_Aphelios19', key: 'damage', from: 60, to: 65, patches: P19, source: SOURCE_192 },
  { kind: 'stat', id: 'DA_DrMundo19', key: 'armor', from: 60, to: 65, patches: P19, source: SOURCE_192 },
  { kind: 'stat', id: 'DA_DrMundo19', key: 'magicResist', from: 60, to: 65, patches: P19, source: SOURCE_192 },
  { kind: 'stat', id: 'DA_Aphelios19', key: 'initialMana', from: 40, to: 50, patches: P19, source: SOURCE_191 },
  { kind: 'stat', id: 'DA_LeeSin19', key: 'hp', from: 1200, to: 1300, patches: P19, source: SOURCE_191 },
  { kind: 'stat', id: 'DA_Mordekaiser19', key: 'hp', from: 1200, to: 1250, patches: P19, source: SOURCE_191 },
  // Synergien 19.2
  { kind: 'trait', id: 'DA_Arcanist19', from: '30%', to: '35%', patches: P19, source: SOURCE_192 },
  { kind: 'trait', id: 'DA_Arcanist19', from: '75%', to: '80%', patches: P19, source: SOURCE_192 },
  // die Heilung, nicht „deal 10% reduced damage“
  { kind: 'trait', id: 'DA_Virtuosos19', from: '10%', to: '8%', after: '\\s*%i:scaleHealth%', patches: P19, source: SOURCE_192 },
  { kind: 'trait', id: 'DA_Virtuosos19', from: '35%', to: '38%', patches: P19, source: SOURCE_192 },
  { kind: 'trait', id: 'DA_Heartsteel19', from: '120%', to: '140%', hits: 2, patches: P19, source: SOURCE_192 },
  { kind: 'trait', id: 'DA_Hitmaker19', from: '40%', to: '45%', patches: P19, source: SOURCE_192 },
  { kind: 'trait', id: 'DA_TrueDamage19', from: '20%', to: '10%', patches: P19, source: SOURCE_192 },
  // B-Side „20 Bling + 4 …“, nicht A-Side „+ 20 if you win“
  { kind: 'trait', id: 'DA_TrueDamage19', from: '20', to: '22', after: '[^\\d+]{0,40}\\+', patches: P19, source: SOURCE_192 },
  // Synergien 19.1 Mid-Patch
  { kind: 'trait', id: 'DA_Illbeats19', from: '15', to: '16', patches: P19, source: SOURCE_191 },
  { kind: 'trait', id: 'DA_Illbeats19', from: '65%', to: '50%', patches: P19, source: SOURCE_191 },
  { kind: 'trait', id: 'DA_KDA19', from: '10%', to: '8%', patches: P19, source: SOURCE_191 },
  // Kette: erst 35 → 40 (beide 7er-Zeilen), dann 30 → 35
  { kind: 'trait', id: 'DA_Pentakill19', from: '35%', to: '40%', hits: 2, patches: P19, source: SOURCE_191 },
  { kind: 'trait', id: 'DA_Pentakill19', from: '30%', to: '35%', patches: P19, source: SOURCE_191 },
  { kind: 'trait', id: 'DA_IonicSpark19', from: '22%', to: '25%', hits: 2, patches: P19, source: SOURCE_191 },
  // Augments 19.2
  { kind: 'augment', id: 'DA_19_KDAPrismaticTourPlus', from: '6', to: '8', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_CognitiveOverload', from: '7', to: '11', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_Jazz19_DigOnThis', from: '150%', to: '220%', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_Dummify', from: '60%', to: '75%', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_Epoch', from: '2', to: '3', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_EpochPlus', from: '2', to: '3', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_18_FOURcing', from: '100', to: '120', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_LevelUp', from: '10', to: '8', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_MadScience', from: '20%', to: '16%', hits: 2, patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_MakeshiftArmorII', from: '50', to: '55', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_Augment19_Manager_ManagementTrackPlus', from: '25', to: '20', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_PromisedProtection', from: '20%', to: '15%', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_RanduinsOmenAugment', from: '33', to: '40', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_SubmitToThePit', from: '3%', to: '2.5%', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_Augment19_Heartsteel_SmallSquad', from: '125%', to: '140%', patches: P19, source: SOURCE_192 },
  { kind: 'augment', id: 'DA_19_PyramidScheme', from: '3', to: '1', patches: P19, source: SOURCE_192 },
  // Riot nennt es „1000 Cuts“
  { kind: 'augment', id: 'DA_Swiftstriker19_DeathByAThousandCuts', from: '12', to: '7', patches: P19, source: SOURCE_192 },
  // Items 19.2
  { kind: 'item', id: 'DA_AdaptiveHelm', from: '30', to: '35', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_AdaptiveHelm_Radiant', from: '80', to: '85', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_DragonsClaw', from: '6%', to: '9%', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_SteadfastHeart', field: 'stats', from: '250', to: '300', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_NashorsTooth', field: 'stats', from: '10%', to: '15%', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_RanduinsOmen', from: '33', to: '40', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_Artifact_ForbiddenIdol', from: '40%', to: '50%', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_Artifact_RapidFireCannon', field: 'stats', from: '5%', to: '8%', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_Artifact_SeekersArmguard', field: 'stats', from: '10', to: '15', hits: 2, patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_Artifact_SeekersArmguard', field: 'stats', from: '20%', to: '25%', patches: P19, source: SOURCE_192 },
  { kind: 'item', id: 'DA_Artifact_BlightingJewel', from: '3', to: '2', patches: P19, source: SOURCE_192 },
  // Riot nennt 8 Stufen, der Text zeigt 6 (Riot-Stufe 2 bis 7)
  { kind: 'item', id: 'DA_Artifact_LichBane', from: '200/300/400/500/600/600', to: '175/275/375/475/575/575', patches: P19, source: SOURCE_192 },
  // Items 19.1 Mid-Patch („The Collector“, „Prodigy Emblem: Mana Per 1% HP“)
  { kind: 'item', id: 'DA_Artifact_GoldCollector', from: '33%', to: '25%', patches: P19, source: SOURCE_191 },
  { kind: 'item', id: 'TFT_Emblem_CHANGEME', from: '10', to: '15', patches: P19, source: SOURCE_191 },
]);

/**
 * Ganze Saetze von Hand nach Riots Notes, wo sich keine Zahl aendert, sondern Worte
 * (19.2: Crest & Crown geben andere Units/Items, „Champions Granted: Swain → Swain and
 * Karthus“). `to` ist Riots eigener Spieltext je Sprache, einmalig aus MetaTFTs
 * Spieldateien kopiert (rls-19.2.0.6144448) — nie live, deren Datei ist Testserver-Stand.
 * Je Sprache: unser Satz gleich `from` → `to`; gleich `to` → already; sonst nichts
 * aendern (mismatch, Quelle hat einen eigenen neueren Satz). `line` = Riots Zeile,
 * ein Test prueft sie gegen die Notes-Testseite. Der Melder sieht diese Zeilen nicht
 * (keine Zahl) — bei 19.3 die Crest-&-Crown-Zeilen von Hand gegen diese Liste lesen.
 */
export const SENTENCE_CORRECTIONS = Object.freeze([
  {
    id: 'DA_19_ArcanistCirclet', name: 'Arcanist Circlet', line: 'Champions Granted: Swain → Swain and Karthus',
    from: {
      en: 'Gain an Arcanist Emblem, a Tear of the Goddess, and a Swain.',
      de: 'Du erhältst ein Arkanist-Emblem, eine Träne der Göttin und einen Swain.',
      ko: '비전 마법사 상징, 여신의 눈물, 스웨인을 획득합니다.',
      zh: '获得1个【法师纹章】、1个【女神之泪】和1个【斯维因】。',
      es: 'Obtienes 1 Emblema de arcanólogo, 1 Lágrima de la diosa y 1 Swain.',
      fr: 'Vous gagnez un Emblème d\'Arcaniste, une Larme de la déesse et un Swain.',
    },
    to: {
      en: 'Gain an Arcanist Emblem, a Tear Of The Goddess, a Swain, and a Karthus.',
      de: 'Du erhältst ein Arkanist-Emblem, „Träne der Göttin“, einen Swain und einen Karthus.',
      ko: '비전 마법사 상징, 여신의 눈물, 스웨인, 카서스를 획득합니다.',
      zh: '获得1个【法师纹章】、1个【女神之泪】、1个【斯维因】和1个【卡尔萨斯】。',
      es: 'Obtienes 1 Emblema de arcanólogo, 1 Lágrima de la diosa, 1 Swain y 1 Karthus.',
      fr: 'Vous gagnez un Emblème d\'Arcaniste, une Larme de la déesse, un Swain et un Karthus.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_ArcanistCrown', name: 'Arcanist Crown', line: 'Champions Granted: Swain → Swain and Ziggs',
    from: {
      en: 'Gain an Arcanist Emblem, a Jeweled Gauntlet, and a Swain.',
      de: 'Du erhältst ein Arkanist-Emblem, „Juwelenbesetzter Handschuh“ und einen Swain.',
      ko: '비전 마법사 상징, 보석 건틀릿, 스웨인을 획득합니다.',
      zh: '获得1个【法师纹章】、1个【珠光护手】和1个【斯维因】。',
      es: 'Obtienes 1 Emblema de arcanólogo, 1 Guantelete enjoyado y 1 Swain.',
      fr: 'Vous gagnez un Emblème d\'Arcaniste, un Gantelet précieux et un Swain.',
    },
    to: {
      en: 'Gain an Arcanist Emblem, a Jeweled Gauntlet, a Swain, and a Ziggs.',
      de: 'Du erhältst ein Arkanist-Emblem, „Juwelenbesetzter Handschuh“, einen Swain und einen Ziggs.',
      ko: '비전 마법사 상징, 보석 건틀릿, 스웨인, 직스를 획득합니다.',
      zh: '获得1个【法师纹章】、1个【珠光护手】、1个【斯维因】和1个【吉格斯】。',
      es: 'Obtienes 1 Emblema de arcanólogo, 1 Guantelete enjoyado, 1 Swain y 1 Ziggs.',
      fr: 'Vous gagnez un Emblème d\'Arcaniste, un Gantelet précieux, un Swain et un Ziggs.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_OceanSongCirclet', name: 'Beach Pop Circlet', line: 'Champions Granted: Syndra → Renekton',
    from: {
      en: 'Gain a Beach Pop Emblem, a Sparring Gloves, and a Syndra.',
      de: 'Du erhältst ein Beach-Pop-Emblem, „Kampfhandschuhe“ und eine Syndra.',
      ko: '비치 팝 상징, 연습용 장갑, 신드라를 획득합니다.',
      zh: '获得1个【海之歌纹章】、1个【拳套】和1个【辛德拉】。',
      es: 'Obtienes 1 Emblema de pop playero, 1 Guantes de combate y 1 Syndra.',
      fr: 'Vous gagnez un Emblème de Fête à la piscine, des Gants d\'entraînement et une Syndra.',
    },
    to: {
      en: 'Gain a Beach Pop Emblem, a Sparring Gloves, and a Renekton.',
      de: 'Du erhältst ein Beach-Pop-Emblem, „Kampfhandschuhe“ und einen Renekton.',
      ko: '비치 팝 상징, 연습용 장갑, 레넥톤을 획득합니다.',
      zh: '获得1个【海之歌纹章】、1个【拳套】和1个【雷克顿】。',
      es: 'Obtienes 1 Emblema de pop playero, 1 Guantes de combate y 1 Renekton.',
      fr: 'Vous gagnez un Emblème de Fête à la piscine, des Gants d\'entraînement et un Renekton.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_OceanSongCrown', name: 'Beach Pop Crown', line: 'Item Granted: Blue Buff → Tear Of The Goddess',
    from: {
      en: 'Gain a Beach Pop Emblem, a Blue Buff, and a Syndra.',
      de: 'Du erhältst ein Beach-Pop-Emblem, „Blauer Buff“ und eine Syndra.',
      ko: '비치 팝 상징, 푸른 파수꾼, 신드라를 획득합니다.',
      zh: '获得1个【海之歌纹章】、1个【蓝霸符】和1个【辛德拉】。',
      es: 'Obtienes 1 Emblema de pop playero, 1 mejora azul y 1 Syndra.',
      fr: 'Vous gagnez un Emblème de Fête à la piscine, un Buff bleu et une Syndra.',
    },
    to: {
      en: 'Gain a Beach Pop Emblem, a Tear Of The Goddess, and a Syndra.',
      de: 'Du erhältst ein Beach-Pop-Emblem, „Träne der Göttin“ und eine Syndra.',
      ko: '비치 팝 상징, 여신의 눈물, 신드라를 획득합니다.',
      zh: '获得1个【海之歌纹章】、1个【女神之泪】和1个【辛德拉】。',
      es: 'Obtienes 1 Emblema de Pop playero, 1 Lágrima de la diosa y 1 Syndra.',
      fr: 'Vous gagnez un Emblème de Fête à la piscine, une Larme de la déesse et une Syndra.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_HeartsteelCirclet', name: 'Heartsteel Circlet', line: 'Champions Granted: K\'Sante → K\'Sante and Ezreal',
    from: {
      en: 'Gain a Heartsteel Emblem, a Sparring Gloves, and a K\'Sante.',
      de: 'Du erhältst ein HEARTSTEEL-Emblem, „Kampfhandschuhe“ und einen K’Sante.',
      ko: 'HEARTSTEEL 상징, 연습용 장갑, 크산테를 획득합니다.',
      zh: '获得1个【心之钢纹章】、1个【拳套】和1个【奎桑提】。',
      es: 'Obtienes 1 Emblema de HEARTSTEEL, 1 Guantes de combate y 1 K\'Sante.',
      fr: 'Vous gagnez un Emblème de HEARTSTEEL, des Gants d\'entraînement et un K\'Santé.',
    },
    to: {
      en: 'Gain a Heartsteel Emblem, a Sparring Gloves, a K\'Sante, and an Ezreal.',
      de: 'Du erhältst ein HEARTSTEEL-Emblem, „Kampfhandschuhe“, einen K’Sante und einen Ezreal.',
      ko: 'HEARTSTEEL 상징, 연습용 장갑, 크산테, 이즈리얼을 획득합니다.',
      zh: '获得1个【心之钢纹章】、1个【拳套】、1个【奎桑提】和1个【伊泽瑞尔】。',
      es: 'Obtienes 1 Emblema de HEARTSTEEL, 1 Guantes de combate, 1 K\'Sante y 1 Ezreal.',
      fr: 'Vous gagnez un Emblème de HEARTSTEEL, des Gants d\'entraînement, un K\'Santé et un Ezreal.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_HeartsteelCrown', name: 'Heartsteel Crown', line: 'Champions Granted: K\'Sante → K\'Sante and Kayn',
    from: {
      en: 'Gain a Heartsteel Emblem, a Steadfast Heart, and a K\'Sante.',
      de: 'Du erhältst ein HEARTSTEEL-Emblem, „Unerschütterliches Herz“ und einen K’Sante.',
      ko: 'HEARTSTEEL 상징, 굳건한 심장, 크산테를 획득합니다.',
      zh: '获得1个【心之钢纹章】、1个【坚定之心】和1个【奎桑提】。',
      es: 'Obtienes 1 Emblema de HEARTSTEEL, 1 Corazón resuelto y 1 K\'Sante.',
      fr: 'Obtenez un Emblème de HEARTSTEEL, un Cœur intrépide et un K\'Santé.',
    },
    to: {
      en: 'Gain a Heartsteel Emblem, a Steadfast Heart, a K\'Sante, and a Kayn.',
      de: 'Du erhältst ein HEARTSTEEL-Emblem, „Unerschütterliches Herz“, einen K’Sante und einen Kayn.',
      ko: 'HEARTSTEEL 상징, 굳건한 심장, 크산테, 케인을 획득합니다.',
      zh: '获得1个【心之钢纹章】、1个【坚定之心】、1个【奎桑提】和1个【凯隐】。',
      es: 'Obtienes 1 Emblema de HEARTSTEEL, 1 Corazón resuelto, 1 K\'Sante y 1 Kayn.',
      fr: 'Obtenez un Emblème de HEARTSTEEL, un Cœur intrépide, un K\'Santé et un Kayn.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_HitmakerCirclet', name: 'Hitmaker Circlet', line: 'Champions Granted: Senna → Senna and Lucian',
    from: {
      en: 'Gain a Hitmaker Emblem, a B. F. Sword, and a Senna.',
      de: 'Du erhältst ein Hitmaker-Emblem, ein „Riesenschwert“ und eine Senna.',
      ko: '스타 제조기 상징, B. F. 대검, 세나를 획득합니다.',
      zh: '获得1个【音乐制作人纹章】、1个【暴风大剑】和1个【赛娜】。',
      es: 'Obtienes 1 Emblema de productor de éxitos, 1 Espadón y 1 Senna.',
      fr: 'Vous gagnez un Emblème de Hitmaker, un BF Glaive et une Senna.',
    },
    to: {
      en: 'Gain a Hitmaker Emblem, a B.F. Sword, a Senna, and a Lucian.',
      de: 'Du erhältst ein Hitmaker-Emblem, „Riesenschwert“, eine Senna und einen Lucian.',
      ko: '스타 제조기 상징, B.F. 대검, 세나, 루시안을 획득합니다.',
      zh: '获得1个【音乐制作人纹章】、1个【暴风大剑】、1个【赛娜】和1个【卢锡安】。',
      es: 'Obtienes 1 Emblema de productor de éxitos, 1 Espadón, 1 Senna y 1 Lucian.',
      fr: 'Vous gagnez un Emblème de Hitmaker, un BF Glaive, une Senna et un Lucian.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_HitmakerCrown', name: 'Hitmaker Crown', line: 'Champions Granted: Senna → Senna and Lucian',
    from: {
      en: 'Gain a Hitmaker Emblem, an Infinity Edge, and a Senna.',
      de: 'Du erhältst ein Hitmaker-Emblem, „Klinge der Unendlichkeit“ und eine Senna.',
      ko: '스타 제조기 상징, 무한의 대검, 세나를 획득합니다.',
      zh: '获得1个【音乐制作人纹章】、1个【无尽之刃】和1个【赛娜】。',
      es: 'Obtienes 1 Emblema de productor de éxitos, 1 Filo infinito y 1 Senna.',
      fr: 'Vous obtenez un Emblème de Hitmaker, une Lame d\'infini et une Senna.',
    },
    to: {
      en: 'Gain a Hitmaker Emblem, an Infinity Edge, a Senna, and a Lucian.',
      de: 'Du erhältst ein Hitmaker-Emblem, „Klinge der Unendlichkeit“, eine Senna und einen Lucian.',
      ko: '스타 제조기 상징, 무한의 대검, 세나, 루시안을 획득합니다.',
      zh: '获得1个【音乐制作人纹章】、1个【无尽之刃】、1个【赛娜】和1个【卢锡安】。',
      es: 'Obtienes 1 Emblema de productor de éxitos, 1 Filo infinito, 1 Senna y 1 Lucian.',
      fr: 'Vous obtenez un Emblème de Hitmaker, une Lame d\'infini, une Senna et un Lucian.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_IllBeatsCrown', name: 'Illbeats Crown', line: 'Item Granted: Spear of Shojin → B.F. Sword',
    from: {
      en: 'Gain an Illbeats Emblem, a Spear of Shojin, and a Draven.',
      de: 'Du erhältst ein IllBeats-Emblem, „Speer von Shojin“ und einen Draven.',
      ko: '일류 비트 상징, 쇼진의 창, 드레이븐을 획득합니다.',
      zh: '获得1个【大触打击乐纹章】、1个【朔极之矛】和1个【德莱文】。',
      es: 'Obtienes 1 Emblema de Illbeats, 1 Lanza de Shojin y 1 Draven.',
      fr: 'Vous gagnez un Emblème d\'Illbeats, une Lance de Shojin et un Draven.',
    },
    to: {
      en: 'Gain an Illbeats Emblem, a B.F. Sword, and a Draven.',
      de: 'Du erhältst ein IllBeats-Emblem, „Riesenschwert“ und einen Draven.',
      ko: '일류 비트 상징, B.F. 대검, 드레이븐을 획득합니다.',
      zh: '获得1个【大触打击乐纹章】、1个【暴风大剑】和1个【德莱文】。',
      es: 'Obtienes 1 Emblema de Illbeats, 1 Espadón y 1 Draven.',
      fr: 'Vous gagnez un Emblème d\'Illbeats, un BF Glaive et un Draven.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_IonicSparkCrown', name: 'Ionic Spark Crown', line: 'Champions Granted: Elise → Elise and Annie',
    from: {
      en: 'Gain an Ionic Spark Emblem, a Negatron Cloak, and an Elise.',
      de: 'Du erhältst ein Ionic Spark-Emblem, „Negatron-Mantel“ und eine Elise.',
      ko: 'Ionic Spark 상징, 음전자 망토, 엘리스를 획득합니다.',
      zh: '获得1个【离子火花纹章】、1个【负极斗篷】和1个【伊莉丝】。',
      es: 'Obtienes 1 Emblema de Ionic Spark, 1 Capa negatrón y 1 Elise.',
      fr: 'Vous gagnez un Emblème d\'Ionic Spark, un Manteau de Négatron et une Elise.',
    },
    to: {
      en: 'Gain an Ionic Spark Emblem, a Negatron Cloak, an Elise, and an Annie.',
      de: 'Du erhältst ein Ionic Spark-Emblem, „Negatron-Mantel“, eine Elise und eine Annie.',
      ko: 'Ionic Spark 상징, 음전자 망토, 엘리스, 애니를 획득합니다.',
      zh: '获得1个【离子火花纹章】、1个【负极斗篷】、1个【伊莉丝】和1个【安妮】。',
      es: 'Obtienes 1 Emblema de Ionic Spark, 1 Capa negatrón, 1 Elise y 1 Annie.',
      fr: 'Vous gagnez un Emblème d\'Ionic Spark, un Manteau de Négatron, une Elise et une Annie.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_JazzCirclet', name: 'Jazz Circlet', line: 'Champions Granted: Bard → Bard and 2-star Lucian',
    from: {
      en: 'Gain a Jazz Emblem, a Recurve Bow, and a Bard.',
      de: 'Du erhältst ein Jazz-Emblem, einen Rekursivbogen und einen Bard.',
      ko: '재즈 상징, 곡궁, 바드를 획득합니다.',
      zh: '获得1个【爵士乐纹章】、1个【反曲之弓】和1个【巴德】。',
      es: 'Obtienes 1 Emblema de jazz, 1 Arco curvo y 1 Bardo.',
      fr: 'Vous gagnez un Emblème de Jazz, un Arc courbe et un Bard.',
    },
    to: {
      en: 'Gain a Jazz Emblem, a Recurve Bow, a Bard, and a 2-star Lucian.',
      de: 'Du erhältst ein Jazz-Emblem, „Rekursivbogen“, einen Bard, und einen Lucian mit 2 Sternen.',
      ko: '재즈 상징, 곡궁, 바드, 2성 루시안을 획득합니다.',
      zh: '获得1个【爵士乐纹章】、1个【反曲之弓】、1个【巴德】和1个2星【卢锡安】。',
      es: 'Obtienes 1 Emblema de jazz, 1 Arco curvo, 1 Bardo y 1 Lucian de 2 estrellas.',
      fr: 'Vous gagnez un Emblème de Jazz, un Arc courbe, un Bard, et un Lucian 2 étoiles.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_JazzCrown', name: 'Jazz Crown', line: 'Champions Granted: Galio → Galio and Lucian',
    from: {
      en: 'Gain a Jazz Emblem, a Spirit Visage, and a Galio.',
      de: 'Du erhältst ein Jazz-Emblem, „Geistessicht“ und einen Galio.',
      ko: '재즈 상징, 정령의 형상, 갈리오를 획득합니다.',
      zh: '获得1个【爵士乐纹章】、1个【振奋盔甲】和1个【加里奥】。',
      es: 'Obtienes 1 Emblema de jazz, 1 Rostro espiritual y 1 Galio.',
      fr: 'Vous gagnez un Emblème de Jazz, un Visage spirituel et un Galio.',
    },
    to: {
      en: 'Gain a Jazz Emblem, a Spirit Visage, a Galio, and a Lucian.',
      de: 'Du erhältst ein Jazz-Emblem, „Geistessicht“, einen Galio und einen Lucian.',
      ko: '재즈 상징, 정령의 형상, 갈리오, 루시안을 획득합니다.',
      zh: '获得1个【爵士乐纹章】、1个【振奋盔甲】、1个【加里奥】和1个【卢锡安】。',
      es: 'Obtienes 1 Emblema de jazz, 1 Rostro espiritual, 1 Galio y 1 Lucian.',
      fr: 'Vous gagnez un Emblème de Jazz, un Visage spirituel, un Galio et un Lucian.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_KDACrown', name: 'K/DA Crown', line: 'Champions Granted: Neeko → Neeko and Gragas',
    from: {
      en: 'Gain a K/DA Emblem, a Needlessly Large Rod, and a Neeko.',
      de: 'Du erhältst ein K/DA-Emblem, „Übergroßer Stab“ und eine Neeko.',
      ko: 'K/DA 상징, 쓸데없이 큰 지팡이, 니코를 획득합니다.',
      zh: '获得1个【K/DA纹章】、1个【无用大棒】和1个【妮蔻】。',
      es: 'Obtienes 1 Emblema de K/DA, 1 Vara innecesariamente grande y 1 Neeko.',
      fr: 'Vous gagnez un Emblème de K/DA, une Baguette trop grosse et une Neeko.',
    },
    to: {
      en: 'Gain a K/DA Emblem, a Needlessly Large Rod, a Neeko, and a Gragas.',
      de: 'Du erhältst ein K/DA-Emblem, „Übergroßer Stab“, eine Neeko und einen Gragas.',
      ko: 'K/DA 상징, 쓸데없이 큰 지팡이, 니코, 그라가스를 획득합니다.',
      zh: '获得1个【K/DA纹章】、1个【无用大棒】、1个【妮蔻】和1个【古拉加斯】。',
      es: 'Obtienes 1 Emblema de K/DA, 1 Vara innecesariamente grande, 1 Neeko y 1 Gragas.',
      fr: 'Vous gagnez un Emblème de K/DA, une Baguette trop grosse, une Neeko et un Gragas.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_PentakillCirclet', name: 'Pentakill Circlet', line: 'Champions Granted: Viego → Karthus',
    from: {
      en: 'Gain a Pentakill Emblem, a Negatron Cloak, and a Viego.',
      de: 'Du erhältst ein Pentakill-Emblem, „Negatron-Mantel“ und einen Viego.',
      ko: '펜타킬 상징, 음전자 망토, 비에고를 획득합니다.',
      zh: '获得1个【五杀乐队纹章】、1个【负极斗篷】和1个【佛耶戈】。',
      es: 'Obtienes 1 Emblema de Pentakill, 1 Capa negatrón y 1 Viego.',
      fr: 'Vous gagnez un Emblème de Pentakill, un Manteau de Négatron et un Viego.',
    },
    to: {
      en: 'Gain a Pentakill Emblem, a Negatron Cloak, and a Karthus.',
      de: 'Du erhältst ein Pentakill-Emblem, „Negatron-Mantel“ und einen Karthus.',
      ko: '펜타킬 상징, 음전자 망토, 카서스를 획득합니다.',
      zh: '获得1个【五杀乐队纹章】、1个【负极斗篷】和1个【卡尔萨斯】。',
      es: 'Obtienes 1 Emblema de Pentakill, 1 Capa negatrón y 1 Karthus.',
      fr: 'Vous gagnez un Emblème de Pentakill, un Manteau de Négatron et un Karthus.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_RenegadeCrown', name: 'Renegade Crown', line: 'Champions Granted: Qiyana → 2 Qiyanas',
    from: {
      en: 'Gain a Renegade Emblem, a Hand of Justice, and a Qiyana.',
      de: 'Du erhältst ein Renegaten-Emblem, „Hand der Gerechtigkeit“ und eine Qiyana.',
      ko: '무법자 상징, 정의의 손길, 키아나를 획득합니다.',
      zh: '获得1个【非主流纹章】、1个【正义之手】和1个【奇亚娜】。',
      es: 'Obtienes 1 Emblema de renegado, 1 Mano de la justicia y 1 Qiyana.',
      fr: 'Vous gagnez un Emblème de Renégat, une Main de la justice et une Qiyana.',
    },
    to: {
      en: 'Gain a Renegade Emblem, a Hand of Justice, and 2 Qiyanas.',
      de: 'Du erhältst ein Renegaten-Emblem, „Hand der Gerechtigkeit“ und 2 Qiyanas.',
      ko: '무법자 상징, 정의의 손길, 키아나 2명을 획득합니다.',
      zh: '获得1个【非主流纹章】、1个【正义之手】和2个【奇亚娜】。',
      es: 'Obtienes 1 Emblema de renegado, 1 Mano de la justicia y 2 Qiyanas.',
      fr: 'Vous gagnez un Emblème de Renégat, une Main de la justice et deux Qiyana.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_SwiftstrikerCirclet', name: 'Swiftstriker Circlet', line: 'Champions Granted: Bard → Bard and 2-star Yunara',
    from: {
      en: 'Gain a Swiftstriker Emblem, a Recurve Bow, and a Bard.',
      de: 'Du erhältst ein Schnellschläger-Emblem, einen Rekursivbogen und einen Bard.',
      ko: '신속타격대 상징, 곡궁, 바드를 획득합니다.',
      zh: '获得1个【迅击鼓手纹章】、1个【反曲之弓】和1个【巴德】。',
      es: 'Obtienes 1 Emblema de golpeveloz, 1 Arco curvo y 1 Bardo.',
      fr: 'Vous gagnez un Emblème d\'Attaquant, un Arc courbe et un Bard.',
    },
    to: {
      en: 'Gain a Swiftstriker Emblem, a Recurve Bow, a Bard, and a 2-star Yunara.',
      de: 'Du erhältst ein Schnellschläger-Emblem, „Rekursivbogen“, einen Bard, und eine Yunara mit 2 Sternen.',
      ko: '신속타격대 상징, 곡궁, 바드, 2성 유나라를 획득합니다.',
      zh: '获得1个【迅击鼓手纹章】、1个【反曲之弓】、1个【巴德】和1个2星【芸阿娜】。',
      es: 'Obtienes 1 Emblema de golpeveloz, 1 Arco curvo, 1 Bardo y 1 Yunara de 2 estrellas.',
      fr: 'Vous gagnez un Emblème d\'Attaquant, un Arc courbe, un Bard, et une Yunara 2 étoiles.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_SwiftstrikerCrown', name: 'Swiftstriker Crown', line: 'Champions Granted: Bard → Bard and Jax',
    from: {
      en: 'Gain a Swiftstriker Emblem, a Rabadon\'s Deathcap, and a Bard.',
      de: 'Du erhältst ein Schnellschläger-Emblem, „Rabadons Todeshaube“ und einen Bard.',
      ko: '신속타격대 상징, 라바돈의 죽음모자, 바드를 획득합니다.',
      zh: '获得1个【迅击鼓手纹章】、1个【灭世者的死亡之帽】和1个【巴德】。',
      es: 'Obtienes 1 Emblema de golpeveloz, 1 Sombrero mortal de Rabadon y 1 Bardo.',
      fr: 'Vous gagnez un Emblème d\'Attaquant, une Coiffe de Rabadon et un Bard.',
    },
    to: {
      en: 'Gain a Swiftstriker Emblem, a Rabadon\'s Deathcap, a Bard, and a Jax.',
      de: 'Du erhältst ein Schnellschläger-Emblem, „Rabadons Todeshaube“, einen Bard und einen Jax.',
      ko: '신속타격대 상징, 라바돈의 죽음모자, 바드, 잭스를 획득합니다.',
      zh: '获得1个【迅击鼓手纹章】、1个【灭世者的死亡之帽】、1个【巴德】和1个【贾克斯】。',
      es: 'Obtienes 1 Emblema de golpeveloz, 1 Sombrero mortal de Rabadon, 1 Bardo y 1 Jax.',
      fr: 'Vous gagnez un Emblème d\'Attaquant, une Coiffe de Rabadon, un Bard et un Jax.',
    },
    patches: P19, source: SOURCE_192,
  },
  {
    id: 'DA_19_TrueDamageCirclet', name: 'True Damage Circlet', line: 'Champions Granted: Ekko → Ekko and Qiyana',
    from: {
      en: 'Gain a True Damage Emblem, a Giant\'s Belt, and an Ekko.',
      de: 'Du erhältst ein True Damage-Emblem, „Gürtel des Riesen“ und einen Ekko.',
      ko: 'True Damage 상징, 거인의 허리띠, 에코를 획득합니다.',
      zh: '获得1个【真实伤害纹章】、1个【巨人腰带】和1个【艾克】。',
      es: 'Obtienes 1 Emblema de True Damage, 1 Cinturón de gigante y 1 Ekko.',
      fr: 'Vous gagnez un Emblème de True Damage, une Ceinture du géant et un Ekko.',
    },
    to: {
      en: 'Gain a True Damage Emblem, a Giant\'s Belt, an Ekko, and a Qiyana.',
      de: 'Du erhältst ein True Damage-Emblem, „Gürtel des Riesen“, einen Ekko und eine Qiyana.',
      ko: 'True Damage 상징, 거인의 허리띠, 에코, 키아나를 획득합니다.',
      zh: '获得1个【真实伤害纹章】、1个【巨人腰带】、1个【艾克】和1个【奇亚娜】。',
      es: 'Obtienes 1 Emblema de True Damage, 1 Cinturón de gigante, 1 Ekko y 1 Qiyana.',
      fr: 'Vous gagnez un Emblème de True Damage, une Ceinture du géant, un Ekko et une Qiyana.',
    },
    patches: P19, source: SOURCE_192,
  },
]);

/**
 * Rohwerte, die weder pbe noch eine exakte Notes-Zeile hergeben. `cdragon`: nur fuer
 * diese Version, danach wirkungslos und gemeldet.
 * Omega Riftbeast: Notes 18.5 „Bonus HP 10% ⇒ 8%, Bonus AS 10% ⇒ 8%“, CDragon latest
 * steht noch auf dem Stand davor (15 % und 12 %), pbe hat 8 % und 8 %.
 */
export const VALUE_CORRECTIONS = Object.freeze([
  { kind: 'item', id: 'DA_18_RiftbeastTraitAugment', key: 'BonusHP', cdragon: '16.21', from: 0.15, to: 0.08, source: SOURCE_185 },
  { kind: 'item', id: 'DA_18_RiftbeastTraitAugment', key: 'BonusAS', cdragon: '16.21', from: 0.12, to: 0.08, source: SOURCE_185 },
]);

/**
 * Zeilen, die in Riots Notes fehlen, damit die Kette nicht abreisst. Kha'Zix: 18.3
 * Mid-Patch endet bei 265/370/535, 18.5 beginnt bei 255/360/515, dazwischen gibt es
 * keine Zeile. `before`: wird vor den Zeilen dieses Patches eingereiht.
 */
export const NOTE_GAPS = Object.freeze([
  { entity: "Kha'Zix", label: 'Base Damage', old: '265/370/535', new: '255/360/515', before: '18.5', patch: '18.4', mid: true },
]);

const NUMBER = /^-?\d+(?:\.\d+)?(?:\/-?\d+(?:\.\d+)?)*/;

/**
 * Muster fuer eine angezeigte Zahl oder Reihe. `i:` schliesst Riots Symbole aus
 * („40 %i:scaleMR%“ sind nicht 40 %), `\.\d` die 4 aus „4.5“ (sonst „4.5.5“), und eine
 * Zahl ohne % trifft kein „20%“ (wohl aber „250 %i:scaleHealth%“). `after`: Anker
 * direkt dahinter.
 */
export function numberPattern(token, after) {
  const m = /^(-?\d+(?:\.\d+)?(?:\/-?\d+(?:\.\d+)?)*)(%?)$/.exec(String(token));
  if (!m) return null;
  const num = m[1].replace(/\./g, '\\.');
  return new RegExp(`(?<![\\d./])${num}(\\s*${m[2]})(?![\\d/]|\\.\\d|i:)${m[2] ? '' : '(?!\\s*%(?!i:))'}${after ? `(?=${after})` : ''}`, 'g');
}

const count = (text, re) => (String(text ?? '').match(re) || []).length;

/**
 * Tabellen-Ersatz in einem Text je Sprache (`{ en: '…', de: '…' }`). Steht die Zahl
 * in irgendeiner Sprache nicht genau `hits`-mal (sonst einmal), aendert sich nichts:
 * halb korrigierte Sprachen waeren schlimmer als ein alter Wert.
 * Status: applied · already (Quelle hat den neuen Wert) · missing · ambiguous · expired.
 */
export function correctLangTexts(byLang, entry, livePatch) {
  if (!entry.patches.includes(livePatch)) return { byLang, status: 'expired' };
  const from = numberPattern(entry.from, entry.after);
  const to = numberPattern(entry.to, entry.after);
  if (!from || !to) return { byLang, status: 'invalid' };
  const en = byLang?.en ?? '';
  if (count(en, from) === 0) return { byLang, status: count(en, to) ? 'already' : 'missing' };
  const want = entry.hits ?? 1;
  for (const [lang, text] of Object.entries(byLang ?? {})) {
    if (typeof text !== 'string' || !text) continue;
    if (count(text, from) !== want) return { byLang, status: 'ambiguous', lang };
  }
  const value = NUMBER.exec(entry.to)[0];
  const out = {};
  for (const [lang, text] of Object.entries(byLang)) {
    out[lang] = typeof text === 'string' ? text.replace(from, `${value}$1`) : text;
  }
  return { byLang: out, status: 'applied' };
}

/** Item-Texte: `i18n[lang][field]`, field aus dem Eintrag (sonst desc). */
export function correctItemText(i18n, entry, livePatch) {
  const field = entry.field ?? 'desc';
  const byLang = Object.fromEntries(Object.entries(i18n ?? {}).map(([lang, loc]) => [lang, loc?.[field]]));
  const r = correctLangTexts(byLang, entry, livePatch);
  if (r.status !== 'applied') return { i18n, status: r.status, lang: r.lang };
  const out = {};
  for (const [lang, loc] of Object.entries(i18n)) {
    out[lang] = typeof loc?.[field] === 'string' ? { ...loc, [field]: r.byLang[lang] } : loc;
  }
  return { i18n: out, status: 'applied' };
}

/** Grundwert einer Unit (`stats[key]`). Anderer Wert als `from`: nichts tun, melden. */
export function correctStat(stats, entry, livePatch) {
  if (!entry.patches.includes(livePatch)) return { stats, status: 'expired' };
  const v = stats?.[entry.key];
  if (typeof v !== 'number') return { stats, status: 'missing' };
  if (v === entry.to) return { stats, status: 'already' };
  if (v !== entry.from) return { stats, status: 'mismatch' };
  return { stats: { ...stats, [entry.key]: entry.to }, status: 'applied' };
}

/**
 * Satz-Ersatz je Sprache (`{ en: '…', de: '…' }`), Sprache fuer Sprache unabhaengig:
 * ein exakter Satzvergleich ist nie mehrdeutig. `langs`: Status je Sprache.
 * Gesamt-Status: applied (mind. eine Sprache) · already (alle) · mismatch · expired.
 */
export function correctLangSentences(byLang, entry, livePatch) {
  if (!entry.patches.includes(livePatch)) return { byLang, status: 'expired', langs: {} };
  const out = { ...byLang };
  const langs = {};
  for (const [lang, text] of Object.entries(byLang ?? {})) {
    if (typeof text !== 'string') continue;
    if (text === entry.to[lang]) langs[lang] = 'already';
    else if (entry.from[lang] != null && text === entry.from[lang]) { out[lang] = entry.to[lang]; langs[lang] = 'applied'; }
    else langs[lang] = 'mismatch';
  }
  const all = Object.values(langs);
  const status = all.includes('applied') ? 'applied'
    : all.length && all.every(x => x === 'already') ? 'already' : 'mismatch';
  return { byLang: status === 'applied' ? out : byLang, status, langs };
}

/** Eine Zeile je nicht angewandtem Eintrag, fuer die Lauf-Ausgabe. */
export function textCorrectionNote(entry, status, lang) {
  const where = `${entry.kind} ${entry.id}${entry.field ? ` ${entry.field}` : ''}${entry.key ? ` ${entry.key}` : ''}`;
  const why = {
    already: 'Quelle hat den neuen Wert schon — Eintrag loeschen',
    expired: 'abgelaufen — Eintrag loeschen',
    missing: 'Wert nicht gefunden — Eintrag pruefen',
    mismatch: 'anderer Wert als erwartet — Eintrag pruefen',
    ambiguous: `Trefferzahl stimmt nicht${lang ? ` (${lang})` : ''} — nichts geaendert`,
    invalid: 'Eintrag unlesbar',
    'no-entry': 'Kennung fehlt',
  }[status] ?? status;
  return `${where} ${entry.from} ⇒ ${entry.to}: ${why}`;
}

/** Rohwerte per Tabelle. Andere Version oder anderer Wert: nichts tun, melden. */
export function applyValueTable({ traits, items, version, table = VALUE_CORRECTIONS }) {
  const applied = [];
  const notes = [];
  for (const e of table) {
    if (e.cdragon && !String(version).startsWith(`${e.cdragon}.`)) {
      notes.push(`${e.id} ${e.key}: Eintrag gilt fuer CDragon ${e.cdragon}, aktuell ${version} — bitte loeschen`);
      continue;
    }
    const bag = e.kind === 'trait'
      ? traits?.find(t => t.apiName === e.id)?.effects?.find(x => x.minUnits === e.tier)?.variables
      : items?.find(i => i.apiName === e.id)?.effects;
    const raw = bag?.[e.key];
    if (typeof raw !== 'number') { notes.push(`${e.id} ${e.key}: Feld fehlt`); continue; }
    if (near(raw, e.to)) { notes.push(`${e.id} ${e.key}: Quelle hat ${e.to} schon — bitte loeschen`); continue; }
    if (!near(raw, e.from)) { notes.push(`${e.id} ${e.key}: Quelle hat ${raw}, Tabelle erwartet ${e.from}`); continue; }
    bag[e.key] = e.to;
    applied.push({ kind: e.kind, id: e.id, key: e.key, from: e.from, to: e.to, source: e.source });
  }
  return { applied, notes };
}

// ----------------------------------------------------------- Patch und Notes

const patchDays = meta => (meta?.patchStarts ? Object.values(meta.patchStarts) : []);

/** Der heute laufende Patch laut Terminplan. `latestPatch` kippt erst am Tag danach. */
export function livePatchOf(meta, todayIso) {
  const set = meta?.setNumber ?? meta?.currentSet?.number;
  const starts = patchDays(meta)
    .filter(s => s?.set === set && s.patch && s.from_day <= todayIso)
    .sort((a, b) => (a.from_day < b.from_day ? -1 : 1));
  return starts.at(-1)?.patch ?? meta?.latestPatch ?? null;
}

/** Alle Patches des Sets bis zum laufenden, aeltester zuerst. */
export function patchesUpTo(meta, livePatch) {
  const set = meta?.setNumber ?? meta?.currentSet?.number;
  const minor = Number(String(livePatch).split('.')[1]);
  if (!Number.isInteger(minor)) return [];
  const out = [];
  for (let i = 1; i <= minor; i++) out.push(`${set}.${i}`);
  return out;
}

/**
 * Riots Zeilen aller Patches des Sets, zeitlich. 404 ist normal (Seite noch nicht
 * da, Patch ohne eigene Notes); Netzfehler werfen, denn ohne Notes wuerde eine
 * Korrektur still wegfallen und alte Zahlen kaemen zurueck.
 */
export async function loadSetChanges(patches, fetchNotes) {
  return (await loadSetNotes(patches, fetchNotes)).changes;
}

/** Wie loadSetChanges, dazu die Zeilen ohne Zahlenpaar (parseRiotStatus): Neu, Abgeschaltet, Umbenannt … */
export async function loadSetNotes(patches, fetchNotes) {
  const changes = [];
  const status = [];
  for (const patch of patches) {
    changes.push(...NOTE_GAPS.filter(g => g.before === patch));
    const notes = await fetchNotes(patch);
    if (!notes) continue;
    changes.push(...parseRiotChanges(notes.body, patch));
    status.push(...parseRiotStatus(notes.body, patch));
  }
  return { changes, status };
}

/** Fingerabdruck der Zeilen: aendert sich nur, wenn Riot wirklich etwas aendert. */
export function changesFingerprint(changes) {
  const lines = changes.map(c => `${c.patch}|${c.mid ? 1 : 0}|${c.entity}|${c.label}|${c.old}|${c.new}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

/**
 * Fingerabdruck ueber Zahlen- UND Status-Zeilen (Neu, Abgeschaltet, Umbenannt, Text): ein
 * Mid-Patch-„Disabled“ ohne Zahl loest damit einen Lauf aus. Ohne Status-Zeilen gleich
 * changesFingerprint. Beide Rechenstellen (fetch-tft-assets, tft-data-refresh-check) nutzen diese.
 */
export function notesFingerprint({ changes = [], status = [] }) {
  if (!status.length) return changesFingerprint(changes);
  const lines = changes.map(c => `${c.patch}|${c.mid ? 1 : 0}|${c.entity}|${c.label}|${c.old}|${c.new}`);
  for (const s of status) lines.push(`s|${s.patch}|${s.mid ? 1 : 0}|${s.rank ?? 0}|${s.entity}|${s.kind}|${s.text}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

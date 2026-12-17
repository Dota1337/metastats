// Einzelne Zahlen aus Riots Notes (Haupt- und Mid-Patch, „Name · Label: alt → neu“)
// automatisch in die angezeigten Texte des laufenden Sets uebernehmen — nur, wenn es
// eindeutig ist. Alles Unsichere bleibt stehen, der Melder (check-tft-notes-values.mjs,
// „alter Wert da, neuer fehlt“) meldet es wie bisher.
//
// User 17.12.2026: „Sobald sich etwas durch einen Haupt oder b-,c-,d- oder e- patch
// verändert, müssen wir es so schnell wie möglich bei uns aufgeführt haben“ — die alte
// Regel „Einzelne Zahlen NIE automatisch“ (tft-value-corrections.mjs) ist damit
// aufgehoben, aber nur mit diesen Waechtern (Plan 17.12.2026, data-skeptic):
//
//  A Name exakt (Riots Schreibfehler ueber RIOT_TYPOS), sonst Etikett-Anfang;
//    Zwillinge („Akali (True Damage)“) ueber den Klammer-Zusatz.
//  B Die alte Zahl (mit und ohne %) steht in allen Feldern der Sache zusammen in JEDER
//    der 6 Sprachen genau einmal.
//  C Grundwerte (Leben, Mana, Ruestung …) wie staleInStats im Melder: Feld fuer Feld.
//  D Zahlen ab 500 nur als letzter Wert genau einer Reihe („375/435/2400“, 3-Sterne).
//  E Steht der neue Wert (bei einer Kette jeder andere Wert der Kette) schon irgendwo in
//    den Feldern der Sache — jede Sprache, auch ohne % — wird nichts ersetzt.
//  F Jede Seite der Zeile ist genau eine Zahl oder Reihe mit hoechstens einem
//    Einheitenwort; „8,000“ ist 8000; „15 + 30% AP“, zweiter Pfeil, „50% max HP“ → nichts.
//  G Etikett-Rueckfall nur ohne Namen darueber. Radiant wie im Melder, nie aufs
//    Grund-Item. Item und Augment gleichen Namens ohne passenden Abschnitt → nichts.
//    Nennt der Abschnitt eine Art, nur Sachen dieser Art; Encounter, Double Up, PvE,
//    System → nichts.
//  H Zeilen in zeitlicher Folge (Haupt vor Mid, Mid nach Datum mit Jahr). Eine Kette
//    alt → neu → neuer gilt nur von der Stelle an, auf der der Text steht; Ketten, die
//    sich Werte teilen, sind mehrdeutig.
//  I Dezimalkomma: „2,5“ ist keine 2 (numberPattern); geschrieben wird je Sprache in der
//    Schreibweise des Textes.
//  J Nur das laufende Set (public/tft-set.json).
//  K Notschalter TFT_NOTES_AUTOFIX=0. Jede Aenderung eine Log-Zeile mit Riots Zeile. Mehr
//    als AUTOFIX_MAX aus dem juengsten Patch → keine, WARN, und das Skript bricht ab
//    (assertAutofixOk), die alte Datei bleibt.
//
// Reihenfolge je Sache in den Skripten: Reihen-Regel (replaySeries) → diese Regel →
// Handtabelle TEXT_CORRECTIONS (meldet dann „already“).

import { kindOfCategory } from './tft-patch-note-links.mjs';
import { nameKey } from './tft-riot-notes.mjs';
import { numberPattern } from './tft-value-corrections.mjs';

// Abschnitte ohne Units, Synergien, Items oder Augments des Sets (Riots Ueberschriften).
const NO_THINGS_SECTION = /\b(SYSTEM CHANGES|ENCOUNTERS?|DOUBLE UP|PVE|CAROUSELS?|TRAINING DUMMY|COSMETICS?)\b/i;

// Notschalter: TFT_NOTES_AUTOFIX=0 (Einzelzahlen wieder nur ueber die Handtabelle).
export const NOTES_AUTOFIX = process.env.TFT_NOTES_AUTOFIX !== '0';
// 19.2 allein hatte 39 eindeutige Zeilen; mehr als das hier heisst: etwas stimmt nicht.
export const AUTOFIX_MAX = 60;
export const AUTOFIX_LANGS = Object.freeze(['en', 'de', 'ko', 'zh', 'es', 'fr']);
// Sprachen, deren Texte ein Dezimalkomma tragen koennen (Riot-Texte ja, tactics.tools meist nicht).
const COMMA_LANGS = new Set(['de', 'es', 'fr']);

/**
 * Grundwerte einer Unit: Riots Etikett → Felder in unit-info.stats (auch vom Melder benutzt).
 * `each`: dieselbe Zahl fuer jedes Feld („Resists: 60 ⇒ 65“ = Ruestung und MR).
 * `split`: Mana „30/70“ = Start- und Gesamt-Mana, eine einzelne Zahl = Gesamt-Mana.
 */
export const STAT_LABELS = Object.freeze([
  [/^(base )?(health|hp)$/i, ['hp'], 'each'],
  [/^(base )?(ad|attack damage)$/i, ['damage'], 'each'],
  [/^(base )?resists$/i, ['armor', 'magicResist'], 'each'],
  [/^(base )?armor$/i, ['armor'], 'each'],
  [/^(base )?(mr|magic resist)$/i, ['magicResist'], 'each'],
  [/^(base |total )?mana$/i, ['initialMana', 'mana'], 'split'],
]);

/** Feld-Paare [key, alt, neu] einer Grundwert-Zeile (Zahlen schon gelesen), sonst null. */
export function statPairs(label, olds, news) {
  const hit = STAT_LABELS.find(([re]) => re.test(String(label ?? '').trim()));
  if (!hit || !olds.length || olds.length !== news.length) return null;
  const [, keys, mode] = hit;
  return mode === 'each'
    ? (olds.length === 1 ? keys.map(k => [k, olds[0], news[0]]) : [])
    : olds.length === 2 ? keys.map((k, i) => [k, olds[i], news[i]])
      : olds.length === 1 ? [[keys.at(-1), olds[0], news[0]]] : [];
}

// Riots Schreibfehler in den Notes (19.2: „Vladmir“, „1000 Cuts“), auch vom Melder benutzt.
export const RIOT_TYPOS = Object.freeze({ vladmir: 'vladimir', '1000cuts': 'deathbyathousandcuts' });

// ------------------------------------------------------------------ F: Seiten lesen

// Eine Zahl: Tausender „8,000“ oder Dezimalpunkt „4.5“. „2,5“ (kein Tausender) faellt durch.
const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d,]|\.\d)`;
// Einheitenwort erlaubt, aber kein Tausender-Kuerzel: „1.5k“ ist nicht 1,5.
const SIDE = new RegExp(String.raw`^\s*(-?)\+?(${NUM}(?:\s*/\s*${NUM})*)\s*(%?)\s*(?:(?![kKmM]\b)[A-Za-z]+)?\.?\s*$`);

/**
 * Eine Seite einer Riot-Zeile: genau eine Zahl oder Reihe, hoechstens ein Einheitenwort
 * („2400 AP“, „4s“, „35%“). Rueckgabe { nums, pct, str } oder null.
 */
export function parseSide(side) {
  const m = SIDE.exec(String(side ?? ''));
  if (!m) return null;
  const nums = m[2].split('/').map(x => Number(`${m[1]}${x.trim().replace(/,/g, '')}`));
  if (nums.some(n => !Number.isFinite(n))) return null;
  return { nums, pct: m[3] === '%', str: nums.map(String).join('/') };
}

// ------------------------------------------------------------------ H: zeitliche Folge

const DAY = 86_400_000;

// Mid-Patch-Tag mit Jahr. Riots Ueberschrift hat kein Jahr (dayRank = Monat*100+Tag); das
// Jahr kommt von der Seite (publishIso). Ein Tag lange vor der Seite liegt im Folgejahr
// (Seite Dezember, Mid-Patch Januar).
export function midDay(rank, publishIso) {
  const pub = Date.parse(publishIso ?? '');
  if (rank == null || !Number.isFinite(pub)) return null;
  const year = new Date(pub).getUTCFullYear();
  const at = y => Date.UTC(y, Math.floor(rank / 100), rank % 100);
  return at(year) < pub - 60 * DAY ? at(year + 1) : at(year);
}

/**
 * Riots Zeilen in zeitlicher Folge mit Block-Nummer: je Patch erst der Hauptteil, dann die
 * Mid-Patch-Tage nach Datum mit Jahr. loadSetNotes liefert die Patches schon in Folge,
 * sortiert die Tage aber ohne Jahr. Ohne publishIso: Ruecksprung Dezember → Januar erkannt.
 * Rueckgabe [{ c, block }].
 */
export function chronological(changes, publishByPatch = {}) {
  const list = [...(changes || [])];
  for (let i = 0; i < list.length;) {
    const c = list[i];
    if (!c?.mid || c.rank == null) { i++; continue; }
    let j = i;
    while (j < list.length && list[j]?.mid && list[j].rank != null && list[j].patch === c.patch) j++;
    const run = list.slice(i, j);
    const wrap = run.some(x => x.rank >= 1000) && run.some(x => x.rank < 300);
    const key = x => midDay(x.rank, publishByPatch[x.patch]) ?? (x.rank + (wrap && x.rank < 600 ? 1200 : 0));
    const sorted = run.map((x, n) => ({ x, n, k: key(x) })).sort((a, b) => a.k - b.k || a.n - b.n).map(e => e.x);
    list.splice(i, j - i, ...sorted);
    i = j;
  }
  const out = [];
  let block = -1;
  let prev = null;
  list.forEach((c, n) => {
    const sig = !c.mid ? `${c.patch}|main` : c.rank != null ? `${c.patch}|mid|${c.rank}` : `${c.patch}|gap|${n}`;
    if (sig !== prev) { block++; prev = sig; }
    out.push({ c, block });
  });
  return out;
}

// ------------------------------------------------------------------ A + G: Namen

/** Namensverzeichnis aller Sachen des Sets (Units, Synergien, aktive Items, aktive Augments). */
export function notesCatalog({ champions = {}, unitIds = null, traits = {}, items = {}, activeItems = [], augments = {}, activeAugments = [] } = {}) {
  const byKey = new Map();
  const add = (kind, id, name) => {
    const k = nameKey(name);
    if (!k) return;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push({ kind, id, name });
  };
  const units = unitIds ? new Set(unitIds) : null;
  for (const [id, c] of Object.entries(champions)) if (c?.name && !c.aliasOf && (!units || units.has(id))) add('unit', id, c.name);
  for (const [id, t] of Object.entries(traits)) if (t?.name) add('trait', id, t.name);
  for (const id of activeItems) if (items[id]?.name) add('item', id, items[id].name);
  for (const id of activeAugments) if (augments[id]?.name && !augments[id].aliasOf) add('augment', id, augments[id].name);
  return { byKey };
}

const thingKey = t => `${t.kind}|${t.id}`;

/** Zu welcher einen Sache gehoert die Zeile? { thing } oder { reason }. */
export function resolveLine(c, catalog) {
  const raw = nameKey(c.entity);
  const entity = RIOT_TYPOS[raw] ?? raw;
  // G: Abschnitte ohne Sachen des Sets — gleichnamige Encounter, Double Up, PvE, Karussell
  // („SYSTEM CHANGES · Opening Encounters · Superstar“ ist nicht der Trait Superstar).
  if (NO_THINGS_SECTION.test(String(c.section ?? ''))) return { reason: 'Abschnitt ohne Sachen des Sets' };
  let cands = entity ? (catalog.byKey.get(entity) ?? []) : [];
  let via = 'name';
  if (!cands.length) {
    // G: Steht ein anderer Name darueber (Unterueberschrift, Satz, Sammelzeile), gehoert die
    // Zeile nicht zum Etikett-Anfang („Brambleback: Fixed a bug … · Armor Ignore“).
    if (entity) return { reason: 'fremder Name darueber' };
    const words = String(c.label ?? '').split(/\s+/).filter(Boolean);
    for (let n = words.length; n >= 1 && !cands.length; n--) {
      const k = nameKey(words.slice(0, n).join(' ').replace(/[:,;]+$/, ''));
      if (k.length > 2 && catalog.byKey.has(k)) { cands = catalog.byKey.get(k); via = 'label'; }
    }
    if (!cands.length) return { reason: 'kein Name' };
  }
  // A: Zwillinge gleichen Namens ueber den Klammer-Zusatz („Akali (K/DA)“ → DA_AkaliKDA19).
  const paren = /\(([^)]+)\)/.exec(c.entity ?? '')?.[1];
  if (cands.length > 1 && paren) {
    const p = paren.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const hit = p ? cands.filter(t => t.id.toLowerCase().replace(/_/g, '').includes(p)) : [];
    if (hit.length === 1) cands = hit;
  }
  // G: Nennt der Abschnitt eine Art (TRAITS, CHAMPIONS, AUGMENTS, ITEMS …), nur Sachen dieser
  // Art — dieselbe Regel wie bei den Links der Patch-Seiten (kindOfCategory).
  const kind = kindOfCategory(c.section);
  if (kind) {
    cands = cands.filter(t => t.kind === kind);
    if (!cands.length) return { reason: 'Art passt nicht zum Abschnitt' };
  }
  // G: Radiant wie im Melder — eigener Abschnitt oder „Radiant …“ im Etikett; nie das Grund-Item.
  if (/^radiant\b/i.test(c.label ?? '') || /radiant/i.test(c.section ?? '')) {
    // Name ist schon das Radiant-Item („Radiant Blue Buff“ unter RADIANT ITEMS) oder steht
    // als Grundname darueber („Blue Buff“ › „Radiant Mana“) — dann „Radiant <Name>“.
    const own = cands.filter(t => t.kind === 'item' && /^radiant\b/i.test(t.name));
    cands = own.length || via === 'label'
      ? own
      : (catalog.byKey.get(nameKey(`Radiant ${c.entity ?? ''}`)) ?? []).filter(t => t.kind === 'item');
    if (cands.length !== 1) return { reason: 'Radiant ohne eigenes Item' };
  }
  // G: Item und Augment gleichen Namens (Randuin's Omen): nur mit eindeutigem Abschnitt.
  if (cands.length === 2 && cands.some(t => t.kind === 'item') && cands.some(t => t.kind === 'augment')) {
    const sec = String(c.section ?? '');
    if (/augment/i.test(sec)) cands = cands.filter(t => t.kind === 'augment');
    else if (/\b(items?|artifacts?|emblems?)\b/i.test(sec)) cands = cands.filter(t => t.kind === 'item');
    else return { reason: 'Item und Augment gleichen Namens, Abschnitt unklar' };
  }
  if (cands.length !== 1) return { reason: 'Name mehrdeutig' };
  return { thing: cands[0], via };
}

// ------------------------------------------------------------------ Text-Werkzeuge

const stripTags = s => String(s ?? '').replace(/<[^>]+>/g, ' ');
const countRe = (text, re) => (re ? (String(text ?? '').match(re) || []).length : 0);
const escNum = (s, dec) => String(s).replace(/\./g, dec === ',' ? ',' : '\\.');
const withComma = str => str.includes('.');

// Zahl ohne Blick auf % (auch „40 %i:scaleMR%“), nicht Teil einer Reihe oder Dezimalzahl.
const looseRe = (str, dec) => new RegExp(String.raw`(?<![\d./])(?<!\d,)${escNum(str, dec)}(?![\d/]|[.,]\d)`, 'g');
// Reihen „375/435/2400“, auch mit Dezimalkomma „47,25/71,25/3000“.
const SERIES = /(?<![\d./]|\d,)\d+(?:[.,]\d+)?(?:\/\d+(?:[.,]\d+)?)+(?![\d/]|[.,]\d)/g;
const normSeries = s => s.split('/').map(x => String(Number(x.replace(',', '.')))).join('/');

function looseCount(text, str) {
  const t = stripTags(text);
  return countRe(t, looseRe(str, '.')) + (withComma(str) ? countRe(t, looseRe(str, ',')) : 0);
}
function strictPatterns(str, pct) {
  const tok = `${str}${pct ? '%' : ''}`;
  return [numberPattern(tok), withComma(str) ? numberPattern(tok, undefined, ',') : null].filter(Boolean);
}
// Treffer im Rohtext; einer in einem HTML-Tag zaehlt nicht (Rohtext und Text ohne Tags muessen gleich zaehlen).
function strictCount(text, str, pct) {
  let raw = 0, plain = 0;
  for (const re of strictPatterns(str, pct)) { raw += countRe(text, re); plain += countRe(stripTags(text), re); }
  return raw === plain ? raw : -1;
}
const seriesIn = text => (stripTags(text).match(SERIES) ?? []).map(normSeries);

function present(text, p) {
  if (p.nums.length > 1) return seriesIn(text).some(s => s === p.str || s.startsWith(`${p.str}/`));
  const v = p.nums[0];
  if (looseCount(text, p.str) > 0) return true;
  return v >= 500 && seriesIn(text).some(s => Number(s.split('/').at(-1)) === v);
}

// Schreibweise des Dezimaltrenners je Sprache: wie der Text selbst, sonst wie die anderen
// Texte derselben Art in dieser Sprache, sonst Punkt. Nur de/es/fr kennen das Komma.
function decimalOf(text) {
  const s = stripTags(text);
  const comma = (s.match(/\d,\d(?!\d\d)/g) || []).length;
  const dot = (s.match(/\d\.\d/g) || []).length;
  return comma > dot ? ',' : dot > comma ? '.' : null;
}
const fmt = (n, dec) => (dec === ',' ? String(n).replace('.', ',') : String(n));

// ------------------------------------------------------------------ Planung

const sameNums = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const keysOf = p => (p.nums.length > 1 ? [`s:${p.str}`, `n:${p.nums.at(-1)}`] : [`n:${p.nums[0]}`]);

function dayLabel(rank) {
  if (rank == null) return '';
  return ` Mid ${String(rank % 100).padStart(2, '0')}.${String(Math.floor(rank / 100) + 1).padStart(2, '0')}.`;
}
/** Riots Zeile fuer Log und Meldung. */
export function riotLine(c) {
  return `Riot ${c.patch ?? '?'}${c.mid ? dayLabel(c.rank) || ' Mid' : ''}: ${c.entity ? `${c.entity} · ` : ''}${c.label}: ${c.old} → ${c.new}`;
}

// Text aller Felder einer Sprache zusammen (Waechter B zaehlt ueber alle Felder).
const langText = (thing, lang) => Object.values(thing.fields ?? {}).map(f => f?.[lang] ?? '').join(' \u0000 ');

function planTexts(thing, entries, decDefaults) {
  const edits = [];
  const skipped = [];
  const skip = (links, reason) => { for (const l of links) skipped.push({ line: riotLine(l.c), thing: thingKey(thing), reason }); };
  // Dieselbe Zeile zweimal im selben Block (Riot nennt sie unter zwei Ueberschriften) = eine.
  const seen = new Set();
  const lines = entries.filter(e => {
    const k = `${e.block}|${e.old.str}|${e.new.str}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // H: Ketten — spaeterer Block, alter Wert = neuer Wert des Vorgaengers.
  const chains = [];
  for (const e of lines) {
    // Nur gleiche Zahl UND gleiche Art (Prozent oder nicht): „Damage 10 → 12“ und spaeter
    // „Crit Chance 12% → 15%“ sind keine Kette.
    const hits = chains.filter(ch => ch.links.at(-1).block < e.block && ch.links.at(-1).new.pct === e.old.pct && sameNums(ch.links.at(-1).new.nums, e.old.nums));
    if (hits.length === 1) { hits[0].links.push(e); continue; }
    const ch = { links: [e], conflict: hits.length > 1 ? 'Kette verzweigt' : null };
    for (const h of hits) h.conflict = 'Kette verzweigt';
    chains.push(ch);
  }
  for (const ch of chains) {
    ch.olds = new Set(ch.links.flatMap(l => keysOf(l.old)));
    ch.all = new Set([...ch.olds, ...ch.links.flatMap(l => keysOf(l.new))]);
  }
  // Zwei Ketten, deren alte Werte in der anderen vorkommen, koennen sich gegenseitig treffen.
  for (let i = 0; i < chains.length; i++) {
    for (let j = i + 1; j < chains.length; j++) {
      const a = chains[i], b = chains[j];
      if ([...a.olds].some(k => b.all.has(k)) || [...b.olds].some(k => a.all.has(k))) a.conflict = b.conflict = 'teilt Werte mit anderer Zeile';
    }
  }
  const texts = Object.fromEntries(AUTOFIX_LANGS.map(l => [l, langText(thing, l)]));
  const langs = AUTOFIX_LANGS.filter(l => texts[l].replace(/\u0000/g, '').trim());
  const anyHas = p => langs.some(l => present(texts[l], p));

  for (const ch of chains) {
    if (ch.conflict) { skip(ch.links, ch.conflict); continue; }
    const olds = ch.links.map(l => l.old);
    const starts = olds.map((p, k) => (anyHas(p) ? k : -1)).filter(k => k >= 0);
    const end = ch.links.at(-1).new;
    if (!starts.length) { skip(ch.links, anyHas(end) ? 'schon aktuell' : 'nicht im Text'); continue; }
    if (starts.length > 1) { skip(ch.links, 'mehrere Kettenwerte im Text'); continue; }
    const k = starts[0];
    const from = olds[k];
    if (sameNums(from.nums, end.nums)) { skip(ch.links, 'Ruecknahme, Text stimmt'); continue; }
    // E: jeder andere Wert der Kette (neuer Wert, Endwert, Zwischenwerte) darf nirgends stehen.
    const others = [...olds, ...ch.links.map(l => l.new)].filter(p => !sameNums(p.nums, from.nums));
    if (others.some(anyHas)) { skip(ch.links, 'neuer Wert steht schon da'); continue; }
    // B: alle 6 Sprachen, je genau ein Treffer.
    if (langs.length !== AUTOFIX_LANGS.length) { skip(ch.links, `Sprachen fehlen (${langs.join('/')})`); continue; }
    const pct = ch.links[k].old.pct;
    const mode = from.nums.length > 1 ? 'series' : from.nums[0] >= 500 ? 'star' : 'single';
    let ok = true;
    let starSeries = null;
    for (const l of langs) {
      const t = texts[l];
      if (mode === 'series') {
        ok = strictCount(t, from.str, pct) === 1 && !seriesIn(t).some(s => s.startsWith(`${from.str}/`));
      } else if (mode === 'star') {
        // D: genau eine Reihe endet auf die Zahl, in allen Sprachen dieselbe Reihe, keine lose Zahl.
        const hits = seriesIn(t).filter(s => Number(s.split('/').at(-1)) === from.nums[0]);
        ok = hits.length === 1 && looseCount(t, from.str) === 0 && (starSeries == null || starSeries === hits[0]);
        if (ok) starSeries = hits[0];
      } else {
        ok = strictCount(t, from.str, pct) === 1 && looseCount(t, from.str) === 1;
      }
      if (!ok) { skip(ch.links, `Waechter B (${l})`); break; }
    }
    if (!ok) continue;
    const used = ch.links.slice(k);
    const toStr = mode === 'star' ? [...starSeries.split('/').slice(0, -1), end.str].join('/') : end.str;
    edits.push({
      kind: thing.kind,
      id: thing.id,
      mode,
      from: mode === 'star' ? starSeries : `${from.str}${pct ? '%' : ''}`,
      to: mode === 'star' ? toStr : `${end.str}${ch.links.at(-1).new.pct ? '%' : ''}`,
      fromStr: from.str,
      pct,
      endNums: end.nums,
      lines: used.map(l => l.c),
    });
  }
  // Anwenden: je Sprache das eine Vorkommen, in der Schreibweise des Textes.
  const fields = Object.fromEntries(Object.entries(thing.fields ?? {}).map(([f, byLang]) => [f, { ...byLang }]));
  for (const e of edits) {
    e.field = null;
    for (const lang of AUTOFIX_LANGS) {
      const dec = COMMA_LANGS.has(lang) ? (decimalOf(texts[lang]) ?? decDefaults?.[lang] ?? '.') : '.';
      const newStr = e.endNums.map(n => fmt(n, dec)).join('/');
      for (const [f, byLang] of Object.entries(fields)) {
        const text = byLang[lang];
        if (typeof text !== 'string' || !text) continue;
        let next = text;
        if (e.mode === 'star') {
          next = text.replace(SERIES, s => (normSeries(s) === e.from ? `${s.slice(0, s.lastIndexOf('/') + 1)}${newStr}` : s));
        } else {
          for (const re of strictPatterns(e.fromStr, e.pct)) next = next.replace(re, `${newStr}$1`);
        }
        if (next !== text) { byLang[lang] = next; if (lang === 'en') e.field = f; break; }
      }
    }
  }
  return { edits, skipped, fields };
}

function planStats(thing, entries) {
  const before = thing.stats ?? {};
  const st = { ...before };
  const lines = new Map();
  for (const e of entries) {
    for (const [key, o, n] of statPairs(e.c.label, e.old.nums, e.new.nums) ?? []) {
      if (o === n || st[key] !== o) continue;
      st[key] = n;
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push(e.c);
    }
  }
  const edits = Object.keys(st)
    .filter(key => st[key] !== before[key])
    .map(key => ({ kind: 'stat', id: thing.id, key, from: before[key], to: st[key], lines: lines.get(key) ?? [] }));
  return { edits, stats: st };
}

/**
 * Plant und rechnet die automatischen Aenderungen eines Skript-Laufs.
 *
 * things: [{ kind: 'unit'|'trait'|'item'|'augment', id, name, fields: { feld: { lang: text } }, stats? }]
 *   — nur die Sachen, die dieses Skript schreibt. Zeilen anderer Sachen werden still uebergangen.
 * catalog: notesCatalog(…) ueber ALLE Sachen des Sets (sonst traefe eine Item-Zeile ein Augment).
 * changes: loadSetNotes(…).changes; publishByPatch: { '19.2': publishIso } fuer das Jahr (H).
 *
 * Rueckgabe { status, edits, updates: Map(`kind|id` → { fields, stats }), skipped, log }.
 * status: ok · off (Notschalter) · other-set (J) · cap (zu viele, keine angewandt).
 */
export function autofixFromNotes({ catalog, things = [], changes = [], publishByPatch = {}, set, currentSet, enabled = NOTES_AUTOFIX, max = AUTOFIX_MAX } = {}) {
  const empty = (status, log) => ({ status, edits: [], updates: new Map(), skipped: [], log });
  if (!enabled) return empty('off', ['autofix: aus (TFT_NOTES_AUTOFIX=0) — Einzelzahlen nur ueber die Handtabelle']);
  if (set == null || set !== currentSet) return empty('other-set', [`autofix: Set ${set} ist nicht das laufende Set ${currentSet} — nichts geaendert`]);

  const owned = new Map(things.map(t => [thingKey(t), t]));
  const textLines = new Map();
  const statLines = new Map();
  const skipped = [];
  const chron = chronological(changes, publishByPatch);
  // Juengster Patch der Seiten (Hauptteil + Mid-Patches): nur seine Aenderungen zaehlen fuer
  // AUTOFIX_MAX. Die aelteren kommen jeden Lauf wieder (die Textquelle zieht nicht nach) und
  // sind schon durch, als sie die juengsten waren — sonst wuerde die Grenze mit dem Set wachsen.
  const newest = chron.at(-1)?.c.patch ?? null;
  for (const { c, block } of chron) {
    const r = resolveLine(c, catalog);
    if (!r.thing) { skipped.push({ line: riotLine(c), reason: r.reason }); continue; }
    const thing = owned.get(thingKey(r.thing));
    if (!thing) continue;
    const old = parseSide(c.old);
    const neu = parseSide(c.new);
    const isStat = thing.kind === 'unit' && statPairs(c.label, [0], [0]) !== null;
    if (/[⇒→]|&rArr;|&rarr;/.test(String(c.new)) || !old || !neu || old.nums.length !== neu.nums.length || (!isStat && old.pct !== neu.pct)) {
      skipped.push({ line: riotLine(c), thing: thingKey(thing), reason: 'Zeile nicht eindeutig lesbar (F)' });
      continue;
    }
    const bucket = isStat ? statLines : textLines;
    if (!bucket.has(thingKey(thing))) bucket.set(thingKey(thing), []);
    bucket.get(thingKey(thing)).push({ c, block, old, new: neu });
  }

  // Schreibweise je Sprache und Art, falls ein Text selbst keine Dezimalzahl hat.
  const decDefaults = {};
  for (const kind of new Set(things.map(t => t.kind))) {
    decDefaults[kind] = {};
    for (const lang of COMMA_LANGS) {
      const all = things.filter(t => t.kind === kind).map(t => langText(t, lang)).join(' ');
      decDefaults[kind][lang] = decimalOf(all) ?? '.';
    }
  }

  const edits = [];
  const updates = new Map();
  for (const [key, entries] of textLines) {
    const thing = owned.get(key);
    const r = planTexts(thing, entries, decDefaults[thing.kind]);
    skipped.push(...r.skipped);
    if (!r.edits.length) continue;
    edits.push(...r.edits);
    updates.set(key, { ...(updates.get(key) ?? {}), fields: r.fields, edits: [...(updates.get(key)?.edits ?? []), ...r.edits] });
  }
  for (const [key, entries] of statLines) {
    const thing = owned.get(key);
    const r = planStats(thing, entries);
    if (!r.edits.length) continue;
    edits.push(...r.edits);
    updates.set(key, { ...(updates.get(key) ?? {}), stats: r.stats, edits: [...(updates.get(key)?.edits ?? []), ...r.edits] });
  }

  const describe = e => `${e.id} ${e.kind === 'stat' ? `stats.${e.key}` : e.field ?? 'desc'} ${e.from} → ${e.to} (${e.lines.map(riotLine).join(' ; ')})`;
  const fresh = edits.filter(e => e.lines.some(c => c.patch === newest));
  if (fresh.length > max) {
    // Die Skripte brechen dann ab (assertAutofixOk): die alte Datei mit den Korrekturen der
    // frueheren Laeufe bleibt stehen, statt ohne alle Korrekturen neu geschrieben zu werden.
    return {
      status: 'cap', edits, updates: new Map(), skipped,
      log: [`WARN autofix: ${fresh.length} automatische Aenderungen aus Patch ${newest} (> ${max}) — keine angewandt, bitte pruefen`, ...fresh.slice(0, 10).map(e => `WARN autofix (nicht angewandt): ${describe(e)}`)],
    };
  }
  const log = edits.map(e => `autofix: ${describe(e)}`);
  const unsure = skipped.filter(s => s.thing).length;
  log.push(`autofix: ${edits.length} Aenderungen nach Riots Notes, ${unsure} Zeilen eigener Sachen nicht eindeutig (bleiben, Melder meldet sie)`);
  return { status: 'ok', edits, updates, skipped, log };
}

// ------------------------------------------------------------------ Sachen der Skripte

const byLangOf = (obj, pick) => Object.fromEntries(AUTOFIX_LANGS.map(l => [l, pick(obj?.[l])]).filter(([, v]) => typeof v === 'string'));

/** Units aus unit-info (`units[id].ability.desc[lang]`, `stats`). Name aus dem Bundle. */
export function unitThings(units, champions) {
  return Object.entries(units ?? {}).map(([id, u]) => ({
    kind: 'unit', id, name: champions?.[id]?.name ?? id,
    fields: { desc: { ...(u?.ability?.desc ?? {}) } },
    stats: u?.stats ?? null,
  }));
}

/** Items aus item-texts (`items[id].i18n[lang].desc|stats`), nur aktive mit Namen im Bundle. */
export function itemThings(textItems, bundleItems, activeItems) {
  return (activeItems ?? Object.keys(textItems ?? {})).filter(id => textItems?.[id]?.i18n && bundleItems?.[id]?.name).map(id => ({
    kind: 'item', id, name: bundleItems[id].name,
    fields: { desc: byLangOf(textItems[id].i18n, x => x?.desc), stats: byLangOf(textItems[id].i18n, x => x?.stats) },
  }));
}

/** Synergien des Bundles (`desc` = en, `descs[lang]`). */
export function traitThings(traits) {
  return Object.entries(traits ?? {}).filter(([, t]) => t?.name).map(([id, t]) => ({
    kind: 'trait', id, name: t.name,
    fields: { desc: { ...(typeof t.desc === 'string' ? { en: t.desc } : {}), ...(t.descs ?? {}) } },
  }));
}

/** Aktive Augments ohne Kopien (`i18n[lang].desc`, en notfalls `desc`). */
export function augmentThings(augments, activeAugments) {
  return (activeAugments ?? []).filter(id => augments?.[id]?.name && !augments[id].aliasOf).map(id => {
    const a = augments[id];
    const desc = byLangOf(a.i18n, x => x?.desc);
    if (desc.en == null && typeof a.desc === 'string') desc.en = a.desc;
    return { kind: 'augment', id, name: a.name, fields: { desc } };
  });
}

/** Ergebnis zurueckschreiben. Nur Felder, die schon Text waren; nichts kommt neu dazu. */
export function applyAutofixUpdates(updates, { units, textItems, traits, augments } = {}) {
  for (const [key, upd] of updates ?? []) {
    const [kind, id] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
    if (kind === 'unit' && units?.[id]) {
      if (upd.fields?.desc) for (const [l, t] of Object.entries(upd.fields.desc)) if (typeof units[id].ability?.desc?.[l] === 'string') units[id].ability.desc[l] = t;
      if (upd.stats) units[id].stats = { ...units[id].stats, ...upd.stats };
    } else if (kind === 'item' && textItems?.[id]?.i18n) {
      for (const [field, byLang] of Object.entries(upd.fields ?? {})) {
        for (const [l, t] of Object.entries(byLang)) {
          const loc = textItems[id].i18n[l];
          if (typeof loc?.[field] === 'string') textItems[id].i18n[l] = { ...loc, [field]: t };
        }
      }
    } else if (kind === 'trait' && traits?.[id]) {
      for (const [l, t] of Object.entries(upd.fields?.desc ?? {})) {
        if (l === 'en') { if (typeof traits[id].desc === 'string') traits[id].desc = t; } else if (typeof traits[id].descs?.[l] === 'string') traits[id].descs[l] = t;
      }
    } else if (kind === 'augment' && augments?.[id]) {
      const a = augments[id];
      for (const [l, t] of Object.entries(upd.fields?.desc ?? {})) {
        if (typeof a.i18n?.[l]?.desc === 'string') a.i18n[l] = { ...a.i18n[l], desc: t };
        else if (l === 'en' && typeof a.desc === 'string') a.desc = t;
      }
      if (typeof a.i18n?.en?.desc === 'string') a.desc = a.i18n.en.desc;
    }
  }
}

/**
 * Hat die Automatik in diesem Lauf genau das geaendert, was ein Eintrag der Handtabelle
 * (TEXT_CORRECTIONS) aendert? Dann ist dessen „already“ erwartet: der Eintrag bleibt als
 * Rueckfall fuer TFT_NOTES_AUTOFIX=0 und wird nicht als „Eintrag loeschen“ gemeldet.
 */
export function autofixCovers(updates, entry) {
  const upd = updates?.get?.(`${entry?.kind === 'stat' ? 'unit' : entry?.kind}|${entry?.id}`);
  if (!upd) return false;
  // Derselbe Zielwert: Grundwert gleicher Schluessel, Text gleiche Zahl (ohne Leerzeichen).
  const same = v => String(v ?? '').replace(/\s+/g, '');
  return (upd.edits ?? []).some(e => (entry.kind === 'stat'
    ? e.kind === 'stat' && e.key === entry.key && e.to === entry.to
    : e.kind !== 'stat' && same(e.to) === same(entry.to)));
}

/** Zu viele Aenderungen auf einmal: abbrechen, damit die alte Datei stehen bleibt. */
export function assertAutofixOk(result) {
  if (result?.status === 'cap') throw new Error('autofix: zu viele automatische Aenderungen auf einmal (siehe WARN oben) — nichts geschrieben, die alte Datei bleibt');
}

/** Eine Zeile statt einer WARN je Eintrag, den die Automatik schon erledigt hat. */
export function printCovered(n, indent = '       ') {
  if (n) console.log(`${indent}Tabelle: ${n} Eintraege schon von der Automatik uebernommen (bleiben als Rueckfall fuer TFT_NOTES_AUTOFIX=0)`);
}

/** Log-Zeilen ausgeben (WARN auf stderr). */
export function printAutofix(result, indent = '       ') {
  for (const line of result.log) (line.startsWith('WARN') ? console.warn : console.log)(`${indent}${line}`);
}

/** fetchNotes, das das Veroeffentlichungsdatum je Patch mitschreibt (Jahr fuer Regel H). */
export function withPublishDates(fetchNotes) {
  const publishByPatch = {};
  return {
    publishByPatch,
    fetchNotes: async (patch) => {
      const notes = await fetchNotes(patch);
      if (notes?.publishIso) publishByPatch[patch] = notes.publishIso;
      return notes;
    },
  };
}

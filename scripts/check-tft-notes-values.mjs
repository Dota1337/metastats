#!/usr/bin/env node
/**
 * Melder: Stehen auf der Seite noch Zahlen, die Riots Notes des Sets (alle Patches bis
 * zum laufenden, je Sache die letzte Zeile) schon geaendert haben? Gemeldet wird nur
 * „alter Wert steht noch da, neuer fehlt“ — in Texten, Synergie-Texten und Grundwerten.
 *
 * Bewusst ein Melder, kein Beweis der Richtigkeit: Zahlen, die Riot anders schreibt
 * als der Text, sieht er nicht. Laeuft im Daten-Lauf (tft-data-refresh.yml) und landet
 * als Issue, nie im pre-push: am Patchtag waere sonst jeder Push blockiert.
 *
 * Exit 0 sauber · 2 Befund · 1 Fehler
 *   node scripts/check-tft-notes-values.mjs [--today YYYY-MM-DD]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { changeMatchesName, livePatchOf, loadSetNotes, patchesUpTo } from './lib/tft-value-corrections.mjs';
import { augmentStatusFromNotes } from './lib/tft-riot-augments.mjs';
import { isPercent, nameKey, seriesOf } from './lib/tft-riot-notes.mjs';
import { fetchNotes } from './detect-tft-bpatches.mjs';

// Einzelne Zahlen, ohne Riots Symbole („40 %i:scaleMR%“ sind nicht 40 %) und ohne
// Stellen einer Reihe: die 20 aus „15/20/100“ ist keine „20 %“ (Sivir).
function singleNumbers(text, pct) {
  const clean = String(text ?? '').replace(/<[^>]+>/g, ' ').replace(/%i:\w+%/g, ' ');
  const out = new Set();
  // Punkt nur mit Ziffer dahinter: „125%.“ am Satzende ist 125 %, „4.5“ ist keine 4.
  for (const m of clean.matchAll(/(?<![\d./])(\d+(?:\.\d+)?)(\s*%)?(?![\d/]|\.\d|\s*\/)/g)) {
    if (!pct || m[2]) out.add(Number(m[1]));
  }
  return out;
}

// Reihen als Ganzes („190/285/470“), sonst schlaegt jede Einzelzahl im Text an.
function seriesIn(text) {
  return new Set((String(text ?? '').match(/(?<![\d./])\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+/g) ?? []));
}

/** Traegt der Text noch den alten Wert und nicht den neuen? */
export function staleInText(text, change) {
  const olds = seriesOf(change.old);
  const news = seriesOf(change.new);
  if (!olds.length || olds.length !== news.length) return false;
  if (olds.length > 1) {
    const have = [...seriesIn(text)];
    const hit = values => have.some(s => s === values.join('/') || s.startsWith(`${values.join('/')}/`));
    return hit(olds) && !hit(news);
  }
  // Alt nur mit Prozentzeichen, wenn Riot es so schreibt. Neu in jeder Form: „3 % ⇒
  // 2,5 %“ bei Bronze For Life II steht als „2.5 Armor“ da, und die 3 % im selben Text
  // sind etwas anderes.
  if (singleNumbers(text, isPercent(change.old)).has(olds[0])) return !singleNumbers(text, false).has(news[0]);
  // 3-Sterne-Zeile: Riot nennt eine Zahl („Heal: 2400 ⇒ 1500“), der Text eine Reihe
  // („375/435/2400“). Gilt nur fuer den letzten Wert einer Reihe.
  // Nur grosse Zahlen (ab 500): sonst traefe „30 ⇒ 22“ das Ende von „2/2/30“ (Sona).
  if (olds[0] < 500) return false;
  const last = v => [...seriesIn(text)].some(sv => Number(sv.split('/').at(-1)) === v);
  return last(olds[0]) && !last(news[0]);
}

// Grundwerte einer Unit: Riots Etikett → Felder in unit-info.stats.
// `each`: dieselbe Zahl fuer jedes Feld („Resists: 60 ⇒ 65“ = Ruestung und MR).
// `split`: Mana „30/70“ = Start- und Gesamt-Mana, eine einzelne Zahl = Gesamt-Mana.
const STAT_LABELS = [
  [/^(base )?(health|hp)$/i, ['hp'], 'each'],
  [/^(base )?(ad|attack damage)$/i, ['damage'], 'each'],
  [/^(base )?resists$/i, ['armor', 'magicResist'], 'each'],
  [/^(base )?armor$/i, ['armor'], 'each'],
  [/^(base )?(mr|magic resist)$/i, ['magicResist'], 'each'],
  [/^(base |total )?mana$/i, ['initialMana', 'mana'], 'split'],
];

/** Steht ein Grundwert noch auf Riots altem Wert? */
export function staleInStats(stats, change) {
  const hit = STAT_LABELS.find(([re]) => re.test(String(change.label ?? '').trim()));
  if (!hit || !stats) return false;
  const [, keys, mode] = hit;
  const olds = seriesOf(change.old);
  const news = seriesOf(change.new);
  if (!olds.length || olds.length !== news.length) return false;
  const pairs = mode === 'each'
    ? (olds.length === 1 ? keys.map(k => [k, olds[0], news[0]]) : [])
    : olds.length === 2 ? keys.map((k, i) => [k, olds[i], news[i]])
      : olds.length === 1 ? [[keys.at(-1), olds[0], news[0]]] : [];
  return pairs.some(([k, o, n]) => o !== n && stats[k] === o);
}

/** Dasselbe fuer die Stufenwerte einer Synergie. */
export function staleInTrait(trait, change) {
  const olds = seriesOf(change.old);
  const news = seriesOf(change.new);
  if (!olds.length || olds.length !== news.length) return false;
  const pct = isPercent(change.old);
  const have = new Set();
  const add = vars => {
    for (const v of Object.values(vars ?? {})) {
      if (typeof v !== 'number') continue;
      // Prozent nur aus Anteilen: 5 Ruestung ist kein Beleg fuer 5 % AD.
      if (!pct) have.add(Math.round(v * 1000) / 1000);
      else if (Math.abs(v) < 5) { have.add(Math.round(v * 10000) / 100); have.add(Math.round((v - 1) * 10000) / 100); }
    }
  };
  for (const t of trait?.tiers ?? []) add(t.variables);
  add(trait?.variables);
  return olds.some((o, i) => have.has(o) && !have.has(news[i]));
}

// Zuruecknahmen raus: 18.5 „Alpha Mark Heal 4 % ⇒ 5 %“, Mid-Patch „Healing On-Hit
// 5 % ⇒ 4 %“ heben sich auf, die 4 % im Text stimmen (Brambleback, gemessen 01.11.).
export function withoutReverted(changes) {
  const key = side => seriesOf(side).join('/');
  // Der Name steht mal als Elternzeile, mal im Etikett („Brambleback: Healing On-Hit“).
  const sameThing = (a, b) => (nameKey(a.entity) && nameKey(a.entity) === nameKey(b.entity))
    || changeMatchesName(b, a.entity ?? '') || changeMatchesName(a, b.entity ?? '');
  const drop = new Set();
  changes.forEach((c, i) => {
    if (drop.has(i)) return;
    for (let j = i + 1; j < changes.length; j++) {
      const d = changes[j];
      if (drop.has(j) || !sameThing(c, d)) continue;
      if (key(d.old) === key(c.new) && key(d.new) === key(c.old)) { drop.add(i); drop.add(j); break; }
    }
  });
  return changes.filter((_, i) => !drop.has(i));
}

// Riots Schreibfehler in den Notes (19.2: „Vladmir“, „1000 Cuts“).
const RIOT_TYPOS = Object.freeze({ vladmir: 'vladimir', '1000cuts': 'deathbyathousandcuts' });

/**
 * Je Sache nur die letzte Zeile des Sets: aendert ein spaeterer Patch denselben Wert
 * erneut, gilt nur der spaetere (sonst meldete 19.1 „10 ⇒ 20“ eine 10, die 19.2
 * absichtlich zurueckgesetzt hat).
 */
export function latestPerThing(changes) {
  const key = c => `${nameKey(c.entity)}|${String(c.label ?? '').toLowerCase().trim()}`;
  const last = new Map();
  changes.forEach((c, i) => last.set(key(c), i));
  return changes.filter((c, i) => last.get(key(c)) === i);
}

/** Prueft alle Zeilen. Rueckgabe: Liste der Befunde. */
export function findStale({ bundle, itemTexts, unitInfo, changes, status = [] }) {
  const findings = [];
  const say = (kind, name, c) => findings.push(`${c.patch}${c.mid ? ' Mid-Patch' : ''} · ${kind} ${name} · ${c.label}: ${c.old} ⇒ ${c.new}`);

  const units = new Map();
  for (const [id, u] of Object.entries(unitInfo?.units ?? {})) {
    const name = bundle.champions?.[id]?.name ?? id;
    const key = nameKey(name);
    if (!units.has(key)) units.set(key, { name, texts: [], stats: [] });
    units.get(key).texts.push(u.ability?.desc?.en ?? '');
    if (u.stats) units.get(key).stats.push(u.stats);
  }
  const traits = new Map(Object.values(bundle.traits ?? {}).map(t => [nameKey(t.name), t]));
  // Gleicher Name kommt mehrfach vor (DA_* und alte Kennung): jeder Text zaehlt.
  const augments = new Map();
  for (const a of Object.values(bundle.augments ?? {})) {
    if (!a?.name || a.aliasOf) continue;
    const key = nameKey(a.name);
    if (!augments.has(key)) augments.set(key, { name: a.name, texts: [] });
    augments.get(key).texts.push(a.desc ?? '');
  }
  const items = new Map();
  for (const id of bundle.active?.items ?? []) {
    const name = bundle.items?.[id]?.name;
    const text = itemTexts?.items?.[id]?.i18n?.en;
    if (name && text) items.set(nameKey(name), { name, text: `${text.desc ?? ''} ${text.stats ?? ''}` });
  }

  const lookup = (map, c) => {
    const entity = RIOT_TYPOS[nameKey(c.entity)] ?? nameKey(c.entity);
    if (entity && map.has(entity)) return map.get(entity);
    for (const [key, value] of map) if (key.length > 2 && changeMatchesName(c, value.name)) return value;
    return null;
  };

  for (const c of withoutReverted(changes)) {
    const unit = lookup(units, c);
    if (unit) {
      if (unit.texts.some(t => staleInText(t, c)) || unit.stats.some(st => staleInStats(st, c))) say('Unit', unit.name, c);
      continue;
    }
    // „Prodigy Emblem: …“ ohne Elternzeile ist das Emblem-Item, nicht die Synergie Prodigy.
    const emblemLine = !nameKey(c.entity) && /\bemblem\b/i.test(c.label ?? '');
    const trait = emblemLine ? null : lookup(traits, c);
    // Set 19 hat keine Stufen-Variablen (Ersatzquelle), dort zaehlt der Text.
    if (trait) { if (staleInTrait(trait, c) || staleInText(trait.desc, c)) say('Synergie', trait.name, c); continue; }
    const augment = lookup(augments, c);
    if (augment?.texts.some(t => staleInText(t, c))) say('Augment', augment.name, c);
    // Gleicher Name als Augment und Item (Randuin's Omen): beide pruefen.
    if (augment && !items.has(nameKey(augment.name))) continue;
    // Radiant-Zeile unter dem Grundnamen: eigener Abschnitt („RADIANT ITEMS · Blue Buff“)
    // oder im Etikett („Hand of Justice · Radiant Omnivamp“).
    const isRadiant = /^radiant\b/i.test(c.label) || /radiant/i.test(c.section ?? '');
    const radiant = isRadiant ? items.get(nameKey(`Radiant ${c.entity ?? ''}`)) : null;
    const item = radiant ?? lookup(items, c);
    if (item && staleInText(item.text, c)) say('Item', item.name, c);
  }
  findings.push(...findStatusIssues({ bundle, status, changes, maps: { units, traits, augments, items }, lookup }));
  return findings;
}

// Ganze Woerter ab 3 Buchstaben, Mehrzahl-s weg, Fuellwoerter raus: „Tear Of The Goddess“ →
// tear, goddess; „2 Qiyanas“ → qiyana. Teilwoerter zaehlen nicht („amp“ ≠ „champion“).
const FILLER = new Set(['and', 'the', 'for', 'with', 'your', 'from', 'all', 'now', 'are', 'its', 'per', 'has', 'but', 'not', 'one', 'two', 'into', 'that', 'this', 'their', 'they', 'them', 'when']);
const stem = w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const words = s => new Set((String(s ?? '').toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter(w => !FILLER.has(w)).map(stem));
const hasAll = (text, ws) => ws.size > 0 && [...ws].every(w => text.has(w));

/**
 * Zeilen ohne Zahl (parseRiotStatus): Neu, Abgeschaltet, Umbenannt, Pfeil ohne Zahl,
 * „No longer grants …“. Gemeldet wird nur, was sich am Bundle pruefen laesst — freie
 * Saetze („Fansign hex now requires …“) nicht, sonst stuende dauerhaft ein Befund an.
 */
export function findStatusIssues({ bundle, status = [], changes = [], maps, lookup }) {
  const out = [];
  const tag = l => `${l.patch}${l.mid ? ' Mid-Patch' : ''}`;
  const active = new Set(bundle.active?.augments ?? []);
  const augs = bundle.augments ?? {};
  // Neu / Abgeschaltet: dieselbe Regel wie der Asset-Bau (tft-riot-augments.mjs).
  const st = augmentStatusFromNotes({ status, changes, augments: augs, isAugmentLine: l => /augment/i.test(l.section || '') || !maps.items.has(nameKey(l.entity)) });
  for (const id of st.disabled.keys()) if (active.has(id)) out.push(`${st.disabled.get(id).patch} · Augment ${augs[id]?.name ?? id} · von Riot abgeschaltet, steht aber in der Liste`);
  for (const l of status.filter(x => x.kind === 'new')) {
    const ids = Object.keys(augs).filter(id => !augs[id]?.aliasOf && (nameKey(augs[id]?.name) === nameKey(l.entity) || id.split('_').pop().toLowerCase() === nameKey(l.entity)));
    if (!ids.some(id => active.has(id) || st.disabled.has(id))) out.push(`${tag(l)} · Augment ${l.entity} · neu bei Riot, fehlt in der Liste`);
  }
  const textOf = l => {
    const c = { entity: l.entity, label: '' };
    const u = lookup(maps.units, c); if (u) return { kind: 'Unit', name: u.name, text: u.texts.join(' ') };
    const t = lookup(maps.traits, c); if (t) return { kind: 'Synergie', name: t.name, text: t.desc ?? '' };
    const a = lookup(maps.augments, c); if (a) return { kind: 'Augment', name: a.name, text: a.texts.join(' ') };
    const i = lookup(maps.items, c); if (i) return { kind: 'Item', name: i.name, text: i.text };
    return null;
  };
  const names = new Set([...maps.units.keys(), ...maps.traits.keys(), ...maps.augments.keys(), ...maps.items.keys()]);
  for (const l of status) {
    if (l.kind === 'renamed') {
      if (names.has(nameKey(l.entity)) && !names.has(nameKey(l.to))) out.push(`${tag(l)} · ${l.entity} · Riot: umbenannt in ${l.to}, bei uns noch der alte Name`);
      continue;
    }
    const lostGrant = l.kind === 'note' ? /^no longer grants?\s+(?:an?\s+)?(.+?)\.?$/i.exec(l.text)?.[1] : null;
    if (l.kind !== 'swap' && !lostGrant) continue;
    const hit = textOf(l);
    if (!hit) continue;
    const text = words(hit.text);
    if (lostGrant) {
      if (hasAll(text, words(lostGrant))) out.push(`${tag(l)} · ${hit.kind} ${hit.name} · ${l.text} — steht noch im Text`);
      continue;
    }
    // Pfeil ohne Zahl („Item Granted: Blue Buff → Tear Of The Goddess“): das Neue muss im Text
    // stehen, das nur Alte darf es nicht mehr.
    const oldW = words(l.old);
    const newW = words(l.new);
    const added = new Set([...newW].filter(w => !oldW.has(w)));
    const gone = new Set([...oldW].filter(w => !newW.has(w)));
    if ((added.size && !hasAll(text, added)) || (gone.size && hasAll(text, gone))) out.push(`${tag(l)} · ${hit.kind} ${hit.name} · ${l.label}: ${l.old} → ${l.new}`);
  }
  return out;
}

async function main() {
  const at = process.argv.indexOf('--today');
  const today = at >= 0 ? process.argv[at + 1] : new Date().toISOString().slice(0, 10);
  const meta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
  const set = meta.setNumber ?? meta.currentSet?.number;
  const read = f => JSON.parse(readFileSync(`public/${f}-${set}.json`, 'utf8'));
  const live = livePatchOf(meta, today);
  const notes = await loadSetNotes(patchesUpTo(meta, live), fetchNotes);
  const changes = latestPerThing(notes.changes);
  const findings = findStale({ bundle: read('tft-assets'), itemTexts: read('tft-item-texts'), unitInfo: read('tft-unit-info'), changes, status: notes.status });
  console.log(`Patch ${live}: ${changes.length} Notes-Zeilen, ${findings.length} Befunde`);
  for (const f of findings) console.log(`BEFUND ${f}`);
  process.exitCode = findings.length ? 2 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
}

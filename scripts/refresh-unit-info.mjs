#!/usr/bin/env node
/**
 * Baut public/tft-unit-info-{set}.json: Faehigkeit (Name + Text in 6 Sprachen,
 * Werte je Stern schon eingesetzt) und Grundwerte jeder Unit fuer den
 * Umschalter Ability | Stats auf der Unit-Detailseite.
 *
 * Quellen:
 * - Faehigkeit: dieselben Sprachdateien von tactics.tools wie die Item-Texte
 * (refresh-item-texts.mjs), dort window.s{set}Unitsi18n mit "<id>_ability" (Name)
 *   und "<id>_desc" (Text mit Werten je Stern, z. B. "375/565/6500").
 *   CommunityDragon hat fuer Set 18 nur Platzhalter (@ManaCalc1@), bei 81 von
 *   91 Champions ohne Werte. Verworfen: MetaTFTs Nachschlagedatei — dort
 *   fehlen Kurvenwerte im Text (gemessen 19.10.2026: Ahri "within  hexes",
 *   Lux "(minimum )"), tactics.tools hat sie ("within 4 hexes", "minimum 40%").
 * - Grundwerte (Leben, Mana, Ruestung …): CommunityDragon, dieselbe Quelle wie
 *   public/tft-assets-*.json.
 *
 * Formen: Eine Unit mit mehreren Formen (Lux) steht im Bundle als eigene
 * Champions "Lux (Coven)" usw. Die Basis bekommt die Liste ihrer Formen, jede
 * Form ihren eigenen Eintrag mit eigenem Text.
 *
 * Schutz: fehlt die englische Datei oder kommen weniger als MIN_UNITS Units
 * mit Text zusammen, endet das Skript mit Exit 1 und die alte Datei bleibt
 * stehen. Eine fehlende Nebensprache wird nur gemeldet (Rueckfall Englisch).
 * Erfundene Werte gibt es nie: fehlt ein Wert, fehlt er in der Datei.
 *
 * Zahlen: tactics.tools hinkt hinterher (User 01.11.2026, „immer aktuell“). Darum
 * zwei Schritte auf dem Text, in dieser Reihenfolge:
 * 1. Zahlen aus MetaTFT, nur aus einer Datei des laufenden Patches. Sie werden in
 *    public/tft-unit-numbers-{set}.json festgehalten, weil die Datei dem Spiel schon
 *    wieder voraus ist, wenn der naechste Lauf kommt (tft-unit-numbers.mjs).
 * 2. Riots Notes in zeitlicher Folge, damit auch Mid-Patch-Werte stimmen, die MetaTFT
 *    nicht hat (tft-value-corrections.mjs).
 * 3. Einzelne Zahlen und Grundwerte aus Riots Notes automatisch, nur wenn eindeutig
 *    (tft-notes-autofix.mjs, Notschalter TFT_NOTES_AUTOFIX=0), danach die Tabelle von Hand.
 * Riots Seite nicht erreichbar: Abbruch, die alte Datei bleibt.
 */
import { readFileSync, existsSync } from 'node:fs';
import { loadCurrentSet } from './lib/current-set.mjs';
import { extractAssigned } from './refresh-item-texts.mjs';
import { fetchNotes } from './detect-tft-bpatches.mjs';
import { TEXT_CORRECTIONS, correctLangTexts, correctStat, livePatchOf, loadSetChanges, patchesUpTo, replaySeries, textCorrectionNote } from './lib/tft-value-corrections.mjs';
import { overlayNumbers, releasePatch, unitSeries } from './lib/tft-unit-numbers.mjs';
import { applyAutofixUpdates, assertAutofixOk, autofixCovers, autofixFromNotes, notesCatalog, printAutofix, printCovered, unitThings, withPublishDates } from './lib/tft-notes-autofix.mjs';
import { writeJsonIfChanged } from './lib/write-if-changed.mjs';
import { dropOpenPlaceholders } from './lib/tft-open-placeholders.mjs';
import { readAssigned } from './lib/tft-metatft-source.mjs';

const LANGS = ['en', 'de', 'ko', 'zh', 'es', 'fr'];
const CDRAGON_URL = 'https://raw.communitydragon.org/latest/cdragon/tft/en_us.json';
const MIN_UNITS = 40;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

async function get(url, timeoutMs) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r;
}

const round = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

function statsOf(cd) {
  const s = cd?.stats;
  if (!s) return null;
  return {
    hp: round(s.hp), mana: round(s.mana), initialMana: round(s.initialMana), armor: round(s.armor),
    magicResist: round(s.magicResist), attackSpeed: round(s.attackSpeed), damage: round(s.damage),
    critChance: round(s.critChance), critMultiplier: round(s.critMultiplier), range: round(s.range),
  };
}

// Zahlen aus MetaTFT holen, wenn eine Datei zum laufenden Patch passt. Sonst bleibt
// der festgehaltene Stand. Ausfall ist kein Abbruch: dann gelten die Riot-Notes allein.
async function loadUnitNumbers(set, livePatch, champs) {
  const path = `public/tft-unit-numbers-${set}.json`;
  const known = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  for (const channel of ['latest', 'pbe']) {
    try {
      const url = `https://data.metatft.com/lookups/TFTSet${set}_${channel}_en_us.json`;
      const data = await (await get(url, 60_000)).json();
      const patch = releasePatch(data?._metadata);
      console.log(`       MetaTFT ${channel}: Release ${patch ?? '?'} (laufend ${livePatch})`);
      if (patch !== livePatch) continue;
      const byName = new Map((data.units || []).map(u => [u.name, u]));
      const units = {};
      for (const [id, c] of Object.entries(champs)) {
        const series = byName.has(c.name) ? unitSeries(byName.get(c.name)) : [];
        if (series.length) units[id] = series;
      }
      if (Object.keys(units).length < MIN_UNITS) {
        console.warn(`       WARN MetaTFT ${channel}: nur ${Object.keys(units).length} Units mit Zahlen — verworfen`);
        continue;
      }
      const out = { set, patch, release: data._metadata.release, source: url, fetchedAt: new Date().toISOString(), units };
      writeJsonIfChanged(path, out, d => JSON.stringify(d) + '\n');
      return out;
    } catch (err) {
      console.warn(`       WARN MetaTFT ${channel}: ${err.message}`);
    }
  }
  return known?.set === set ? known : null;
}

// Rolle, Ressource und Angriffsschaden je Stern aus MetaTFTs Nachschlagedatei
// (Infokarte + Unit-Seite, 03.12.2026). Riot liefert das nicht (Data Dragon fuehrt
// fuer TFT nur Name/Kosten/Bild). Ausfall ist kein Abbruch: dann fehlen die Felder.
async function loadMetatftUnits(set) {
  for (const channel of ['latest', 'pbe']) {
    try {
      const url = `https://data.metatft.com/lookups/TFTSet${set}_${channel}_en_us.json`;
      const data = await (await get(url, 60_000)).json();
      if (!Array.isArray(data?.units) || data.units.length < MIN_UNITS) throw new Error('zu wenige Units');
      return {
        byId: new Map(data.units.map(u => [String(u.apiName).toLowerCase(), u])),
        roleData: data.roleData && typeof data.roleData === 'object' ? data.roleData : {},
      };
    } catch (err) {
      console.warn(`       WARN MetaTFT ${channel} (Rollen): ${err.message}`);
    }
  }
  return null;
}

const RESOURCE = { Mana: 'mana', Ammo: 'ammo', None: 'none', Rage: 'rage', Time: 'time' };
/** "Mana.ResourceType.Ammo" → "ammo"; unbekannt → null. */
export function resourceOf(raw) {
  const m = /ResourceType\.(\w+)$/.exec(String(raw || ''));
  return (m && RESOURCE[m[1]]) || null;
}

const close = (a, b) => Math.abs(a - b) < 0.01;
/**
 * Angriffsschaden je Stern (1–3) aus Riots Kurve `AutoAttackDamage` ([[stern, wert], …]).
 * Nur, wenn die Kurve beim 1★-Wert mit unserem Grundwert uebereinstimmt; sonst nur [grundwert]
 * (zwei Quellen widersprechen sich — nichts raten). Fehlt ein Stern (Graves: 1, 2, 4), wird er
 * nur ergaenzt, wenn alle vorhandenen Punkte der Standardregel x1,5 je Stern (4★ = x3) folgen.
 * Grundwert 0 oder fehlend → null.
 */
export function adByStarOf(base, curve) {
  if (typeof base !== 'number' || !(base > 0)) return null;
  const pts = new Map((Array.isArray(curve) ? curve : []).filter(p => Array.isArray(p) && p.length === 2).map(([s, v]) => [Number(s), Number(v)]));
  if (!pts.has(1) || !close(pts.get(1), base)) return [base];
  const std = { 1: base, 2: base * 1.5, 3: base * 2.25, 4: base * 3 };
  const standard = [...pts].every(([s, v]) => std[s] != null && close(v, std[s]));
  const out = [];
  for (const s of [1, 2, 3]) {
    if (pts.has(s)) out.push(pts.get(s));
    else if (standard) out.push(std[s]);
    else break;
  }
  return out.map(v => Math.round(v * 1000) / 1000);
}

/** "Lux (Coven)" → { base: "Lux", form: "Coven" }; ohne Klammer null. */
export function splitFormName(name) {
  const m = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(String(name || ''));
  return m ? { base: m[1].trim(), form: m[2].trim() } : null;
}

async function main() {
  const set = loadCurrentSet();
  if (!set) throw new Error('public/tft-set.json nicht lesbar');
  const bundlePath = existsSync(`public/tft-assets-${set}.json`) ? `public/tft-assets-${set}.json` : 'public/tft-assets.json';
  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  if (bundle.set !== set) throw new Error(`${bundlePath} ist Set ${bundle.set}, erwartet ${set}`);
  const champs = bundle.champions || {};

  console.log(`[1/4] Set ${set}, ${Object.keys(champs).length} Champions aus ${bundlePath} — Sprachdateien laden`);
  const byLang = {};
  const setInfo = {};
  for (const lang of LANGS) {
    try {
      const url = `https://ap.tft.tools/static/s${set}/${lang}.js`;
      const src = await (await get(url, 30_000)).text();
      // Rollen-Namen und -Texte (da_role_* / da_role_*_desc) stehen in s{set}SetInfoi18n.
      const info = extractAssigned(src, `s${set}SetInfoi18n`);
      if (info) setInfo[lang] = new Map(Object.entries(info).map(([k, v]) => [k.toLowerCase(), v]));
      const obj = extractAssigned(src, `s${set}Unitsi18n`);
      if (!obj) throw new Error(`${url} → s${set}Unitsi18n nicht gefunden`);
      // Ohne Gross/Klein nachschlagen: tactics.tools schreibt Set 19 teils anders als
      // Riot/MetaTFT (`DA_KaiSa19` statt `DA_Kaisa19`, gemessen 30.11.2026).
      const lower = new Map(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
      byLang[lang] = new Proxy(obj, { get: (t, k) => (typeof k === 'string' && !(k in t) ? lower.get(k.toLowerCase()) : t[k]) });
    } catch (err) {
      if (lang === 'en') throw err;
      console.warn(`       ${lang}: uebersprungen (${err.message})`);
    }
  }

  console.log('[2/4] CommunityDragon-Grundwerte laden');
  const cd = await (await get(CDRAGON_URL, 180_000)).json();
  const setData = (cd.setData || []).find(s => s.number === set && (!bundle.mutator || s.mutator === bundle.mutator))
    ?? (cd.setData || []).find(s => s.number === set);
  let cdById;
  if (setData) {
    cdById = new Map((setData.champions || []).map(c => [c.apiName, c]));
  } else {
    // Set ohne CommunityDragon (Set 19, Bundle aus MetaTFT, fetch-tft-assets.mjs):
    // Grundwerte aus tactics.tools data.js (hp, mana, armor … je Unit, ohne Krit).
    // Schluessel dort teils anders gross geschrieben, deshalb ohne Gross/Klein.
    console.log(`       CommunityDragon hat kein Set ${set} — Grundwerte von tactics.tools`);
    const data = readAssigned(await (await get(`https://ap.tft.tools/static/s${set}/data.js`, 60_000)).text(), `data${set}`);
    if (!data?.units) throw new Error(`weder CommunityDragon noch tactics.tools liefern Grundwerte fuer Set ${set}`);
    const byLower = new Map(Object.entries(data.units).map(([k, v]) => [k.toLowerCase(), v]));
    cdById = new Map(Object.keys(champs).map(id => [id, byLower.get(id.toLowerCase())]).filter(([, v]) => v));
  }

  console.log('[3/4] Units zuordnen');
  const units = {};
  const counts = Object.fromEntries(LANGS.map(l => [l, 0]));
  for (const id of Object.keys(champs).sort()) {
    const name = {}, desc = {};
    for (const lang of LANGS) {
      const d = byLang[lang]?.[`${id}_desc`];
      if (typeof d !== 'string' || !d.trim()) continue;
      // Die Faehigkeits-Anzeige (parseAbilityDesc) filtert offene Verweise nicht.
      desc[lang] = dropOpenPlaceholders(d);
      const n = byLang[lang][`${id}_ability`];
      if (typeof n === 'string' && n.trim()) name[lang] = n.trim();
      counts[lang]++;
    }
    if (!desc.en) continue;
    // Name der Unit je Sprache: Suchleiste von „What to build".
    const unitName = {};
    for (const lang of LANGS) {
      const n = byLang[lang]?.[id];
      if (typeof n === 'string' && n.trim()) unitName[lang] = n.trim();
    }
    units[id] = { name: unitName, stats: statsOf(cdById.get(id)), ability: { name, desc } };
  }
  // Formen an die Basis haengen: gleicher Grundname, gleiche Kosten.
  const baseByName = new Map();
  for (const [id, c] of Object.entries(champs)) if (!splitFormName(c.name)) baseByName.set(`${c.name}|${c.cost}`, id);
  for (const [id, c] of Object.entries(champs)) {
    const sp = splitFormName(c.name);
    const baseId = sp ? baseByName.get(`${sp.base}|${c.cost}`) : null;
    if (!baseId || !units[baseId] || !units[id]) continue;
    units[id].formOf = baseId;
    // Knopf-Beschriftung je Sprache: Name der Form ohne den Grundnamen
    // ("Lux Lunar" → "Lunar"); passt der Anfang nicht, der ganze Name.
    const formName = { en: sp.form };
    for (const lang of LANGS) {
      if (lang === 'en') continue;
      const full = byLang[lang]?.[id], base = byLang[lang]?.[baseId];
      if (typeof full !== 'string' || !full.trim()) continue;
      formName[lang] = (typeof base === 'string' && base && full.startsWith(base) ? full.slice(base.length) : full).trim() || full.trim();
    }
    units[id].form = formName;
    (units[baseId].forms ??= []).push(id);
  }
  for (const u of Object.values(units)) u.forms?.sort((a, b) => units[a].form.en.localeCompare(units[b].form.en));

  console.log('[3.2/4] Zahlen auf den Patch-Stand bringen');
  const meta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
  const livePatch = livePatchOf(meta, new Date().toISOString().slice(0, 10));
  const numbers = await loadUnitNumbers(set, livePatch, champs);
  const dated = withPublishDates(fetchNotes);
  const changes = await loadSetChanges(patchesUpTo(meta, livePatch), dated.fetchNotes);
  let overlaid = 0, replayed = 0;
  for (const [id, u] of Object.entries(units)) {
    if (numbers?.units?.[id]) {
      const r = overlayNumbers(u.ability.desc, numbers.units[id]);
      u.ability.desc = r.text;
      overlaid += r.replaced.length;
    }
    // Form „Lux (Coven)“ heisst in den Notes „Lux“.
    const r = replaySeries(u.ability.desc, String(champs[id]?.name ?? '').replace(/\s*\(.*\)$/, ''), changes);
    u.ability.desc = r.text;
    replayed += r.applied.length;
  }
  console.log(`       Patch ${livePatch}: MetaTFT-Stand ${numbers?.patch ?? '-'}, ${overlaid} Reihen aus MetaTFT, ${replayed} aus Riots Notes`);
  // Einzelne Zahlen und Grundwerte automatisch nach Riots Notes, nur wenn eindeutig
  // (tft-notes-autofix.mjs, Notschalter TFT_NOTES_AUTOFIX=0). Nach den Reihen oben, vor den
  // Tabellen von Hand, die fuer schon Uebernommenes dann „already“ melden.
  const autofix = autofixFromNotes({
    catalog: notesCatalog({ champions: champs, unitIds: Object.keys(units), traits: bundle.traits, items: bundle.items, activeItems: bundle.active?.items ?? [], augments: bundle.augments, activeAugments: bundle.active?.augments ?? [] }),
    things: unitThings(units, champs),
    changes,
    publishByPatch: dated.publishByPatch,
    set,
    currentSet: meta.currentSet?.number ?? meta.setNumber,
  });
  printAutofix(autofix);
  assertAutofixOk(autofix);
  applyAutofixUpdates(autofix.updates, { units });
  // Grundwerte von Hand (TEXT_CORRECTIONS kind stat), vor dem Angriffsschaden je Stern,
  // der auf stats.damage aufsetzt.
  let statFixed = 0;
  let covered = 0;
  for (const entry of TEXT_CORRECTIONS.filter(e => e.kind === 'stat')) {
    const u = units[entry.id];
    if (!u) { console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, 'no-entry')}`); continue; }
    const r = correctStat(u.stats, entry, livePatch);
    if (r.status === 'applied') { u.stats = r.stats; statFixed++; } else if (r.status === 'already' && autofixCovers(autofix.updates, entry)) covered++; else console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, r.status)}`);
  }
  console.log(`       ${statFixed} Grundwerte nach Riots Notes (Tabelle)`);
  // Einzelne Zahlen und 3-Sterne-Werte von Hand (TEXT_CORRECTIONS kind unit), nach den
  // Reihen und der Automatik oben: deren Ergebnis ist der Ausgangstext der Tabelle.
  let textFixed = 0;
  for (const entry of TEXT_CORRECTIONS.filter(x => x.kind === 'unit')) {
    const u = units[entry.id];
    if (!u) { console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, 'no-entry')}`); continue; }
    const r = correctLangTexts(u.ability.desc, entry, livePatch);
    if (r.status === 'applied') { u.ability.desc = r.byLang; textFixed++; } else if (r.status === 'already' && autofixCovers(autofix.updates, entry)) covered++; else console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, r.status, r.lang)}`);
  }
  console.log(`       ${textFixed} Faehigkeits-Zahlen nach Riots Notes (Tabelle)`);
  printCovered(covered);

  console.log('[3.5/4] Rollen, Ressource und Angriffsschaden je Stern (MetaTFT)');
  const mt = await loadMetatftUnits(set);
  const roles = {};
  if (mt) {
    let withRole = 0, withCurve = 0;
    for (const [id, u] of Object.entries(units)) {
      const m = mt.byId.get(id.toLowerCase());
      if (!m) continue;
      const roleId = typeof m.role === 'string' ? m.role : null;
      const rd = roleId ? mt.roleData[roleId] : null;
      if (roleId && rd) {
        if (!roles[roleId]) {
          const name = {}, desc = {};
          for (const lang of LANGS) {
            const n = setInfo[lang]?.get(roleId.toLowerCase());
            const d = setInfo[lang]?.get(`${roleId.toLowerCase()}_desc`);
            if (typeof n === 'string' && n.trim()) name[lang] = n.trim();
            if (typeof d === 'string' && d.trim()) desc[lang] = d.trim();
          }
          if (!name.en && rd.name) name.en = String(rd.name).trim();
          if (!desc.en && rd.desc) desc.en = String(rd.desc).trim();
          roles[roleId] = { name, desc, resource: resourceOf(rd.resourceType) };
        }
        u.role = roleId;
        withRole++;
      }
      const ad = adByStarOf(u.stats?.damage, m.curveTable?.AutoAttackDamage);
      if (ad) { u.adByStar = ad; if (ad.length > 1) withCurve++; }
    }
    console.log(`       ${withRole} Units mit Rolle (${Object.keys(roles).length} Rollen), ${withCurve} mit Angriffsschaden je Stern`);
  }

  const total = Object.keys(units).length;
  console.log(`       Units mit Text: ${total} (${LANGS.map(l => `${l} ${counts[l]}`).join(', ')})`);
  const withForms = Object.entries(units).filter(([, u]) => u.forms).map(([id, u]) => `${id} (${u.forms.length})`);
  console.log(`       mit Formen: ${withForms.join(', ') || '-'}`);
  const noStats = Object.entries(units).filter(([, u]) => !u.stats).map(([id]) => id);
  if (noStats.length) console.warn(`       ohne CommunityDragon-Werte: ${noStats.join(', ')}`);
  if (total < MIN_UNITS) throw new Error(`Nur ${total} Units mit Text (< ${MIN_UNITS}). Format bei tactics.tools geaendert?`);

  const out = `public/tft-unit-info-${set}.json`;
  console.log(`[4/4] ${out} schreiben`);
  writeJsonIfChanged(out, {
    set,
    source: `ap.tft.tools/static/s${set} + communitydragon`,
    fetchedAt: new Date().toISOString(),
    counts,
    ...(Object.keys(roles).length ? { roles } : {}),
    units,
  }, d => JSON.stringify(d) + '\n');
  console.log('       fertig.');
}

// Nur als Programm starten, nicht beim Import.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('/refresh-unit-info.mjs')) {
  main().catch(err => { console.error('FAIL:', err.message); process.exit(1); });
}

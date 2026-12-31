// Augments von Riot selbst: Namen und Texte aus Riot Data Dragon, Neu/Abgeschaltet aus
// Riots Patch-Notes. Reine Funktionen bis auf loadRiotAugments (Netz).
//
// Warum (User 17.12.2026): „In erster Linie sind die Riot API´s unsere Quelle.“ Set 19
// laeuft ueber die Ersatzquelle (MetaTFT + tactics.tools), deren Texte hinken Riots
// Patches hinterher; Riot Data Dragon fuehrt je LoL-Version (16.24.1 = TFT 19.2) alle
// Augments mit fertig eingesetzten Zahlen in allen 6 Sprachen.
//
// Fallen (gemessen 17.12.2026, 16.24.1):
// - Riot hat in Set 19 Kennungen neu vergeben: DA_GainGold heisst bei Riot „Knowledge
//   Download II“, bei uns „Gain 21 Gold“ (auch DA_CritQuintessence, DA_FeelingLucky).
//   Name und Text werden deshalb nur GEMEINSAM uebernommen und nur, wenn der Name passt
//   oder Riots Notes die Umbenennung nennen — sonst bleibt unser Eintrag (Befund).
// - 11 Riot-Kennungen sind bei uns Kopien (aliasOf, DA_VIPAccess → DA_BlindBox): der
//   Text geht auch an den Haupteintrag, sonst bliebe die Liste alt.
// - Data Dragon kennt keine Mid-Patch-Staende (keine Version x.y.2) → die
//   Zahlen-Tabelle in tft-value-corrections.mjs laeuft danach weiter.
// - Woven Magic zeigt bei Riot den Spielzaehler „(max: 0/3)“ → „(max: 3)“.

import { nameKey } from './tft-riot-notes.mjs';

// Notschalter: TFT_AUGMENTS_RIOT=0 (Augments wie vor dem 17.12.2026, nur Ersatzquelle + Tabellen).
export const AUGMENTS_RIOT = process.env.TFT_AUGMENTS_RIOT !== '0';

export const DDRAGON = 'https://ddragon.leagueoflegends.com';
// Unsere Sprachkennung → Riots Locale.
export const RIOT_LOCALES = Object.freeze({ en: 'en_US', de: 'de_DE', ko: 'ko_KR', zh: 'zh_CN', es: 'es_ES', fr: 'fr_FR' });

const VERSION = /^\d+(\.\d+)*$/;

/** Numerischer Versionsvergleich: '16.10.1' > '16.9.1'. Unlesbar zaehlt als kleiner. */
export function compareVersions(a, b) {
  const pa = VERSION.test(String(a)) ? String(a).split('.').map(Number) : null;
  const pb = VERSION.test(String(b)) ? String(b).split('.').map(Number) : null;
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Riots Augments laden. Version = die neuere aus versions.json und dem Stand des
 * letzten Bundles (nie zurueck, auch wenn das CDN kurz eine alte Liste zeigt).
 * Rueckgabe { version, byLang: { en: {id: {name, description}} … }, missing: [lang], error }.
 * Wirft nie: ein Ausfall laesst nur die Riot-Ebene aus.
 */
export async function loadRiotAugments({ fetchJSON, previousVersion = null, langs = Object.keys(RIOT_LOCALES) }) {
  let latest = null;
  let error = null;
  try {
    const v = (await fetchJSON(`${DDRAGON}/api/versions.json`))?.[0];
    if (typeof v !== 'string' || !VERSION.test(v)) throw new Error(`unerwartete Version ${JSON.stringify(v)}`);
    latest = v;
  } catch (e) { error = `versions.json: ${e.message}`; }
  const version = [latest, previousVersion].filter(v => VERSION.test(String(v))).sort(compareVersions).pop() ?? null;
  if (!version) return { version: null, byLang: {}, missing: [...langs], error };
  const byLang = {};
  const missing = [];
  for (const lang of langs) {
    try {
      const data = (await fetchJSON(`${DDRAGON}/cdn/${version}/data/${RIOT_LOCALES[lang]}/tft-augments.json`))?.data;
      if (!data || typeof data !== 'object' || !Object.keys(data).length) throw new Error('ohne data');
      byLang[lang] = data;
    } catch (e) {
      missing.push(lang);
      error = error ?? `${lang}: ${e.message}`;
    }
  }
  return { version, latest, byLang, missing, error };
}

/**
 * Riots Tooltip-Text als Klartext: Bild-Platzhalter und Auszeichnungen weg (der Inhalt
 * von <rules>…</> bleibt), Zeilen zu einem Absatz, Spielzaehler „0/3“ → „3“.
 */
export function cleanRiotText(s) {
  return String(s ?? '')
    // Ersatzlos: Riot klebt Auszeichnungen an die Woerter („10<Rules>g“, ko „확률<img …/>을“,
    // zh „3%<img …/>暴击“, gemessen 38× in 16.24.1); ein Leerzeichen stuende dort falsch.
    .replace(/<[^>]*>/g, '')
    // Nur normale Leerzeichen und Zeilen: Riots geschuetzte Leerzeichen (fr 711, de 120 in
    // 16.24.1, „3 %“, „Bonus :“) bleiben, sonst bricht die Zeile zwischen Zahl und Zeichen um.
    .replace(/[ \t\r\n]+/g, ' ')
    // Leerzeichen, die das Entfernen vor Satzzeichen hinterlassen hat („3% ,“). Nicht vor
    // : ; ! ? — im Franzoesischen steht dort eines.
    .replace(/ ([,.)）、。，])/g, '$1')
    .replace(/([(（]) /g, '$1')
    // Absatz nach chinesischem/koreanischem Satzzeichen: dort steht kein Leerzeichen.
    .replace(/([。！？；：，、]) /g, '$1')
    // Zaehler im Spiel („(max: 0/3)“, „(0/3 máx.)“, „(最大：0/3)“): ausserhalb steht immer 0.
    .replace(/([(（][^()（）]*?)(?<![\d/.,])0\/(\d+)(?![\d/.,])([^()（）]*[)）])/g, '$1$2$3')
    .trim();
}

/** Kennzeichen des Sets in Riots Kennungen: DA_19_…, DA_KDA19_… */
export const setTagged = (id, set) => new RegExp(`(^|[^0-9])${Number(set)}_`).test(id);

/**
 * Gehoeren Riots Augments zu unserem Set? Mindestens 20 Kennungen mit dem Set-Kennzeichen
 * UND mindestens 80 % unserer aktiven (ohne Kopien) bei Riot. Gemessen 17.12.2026:
 * 16.24.1 → 75 Kennungen „19_“, 334/350; die Set-18-Datei 16.22.1 → 0 Kennungen „19_“.
 */
export function riotSetGate(riotEn, set, activeIds) {
  const ids = Object.keys(riotEn || {});
  const tagged = ids.filter(id => setTagged(id, set)).length;
  const found = activeIds.filter(id => riotEn?.[id]).length;
  const coverage = activeIds.length ? found / activeIds.length : 0;
  const ok = tagged >= 20 && coverage >= 0.8;
  return { ok, tagged, coverage, reason: ok ? null : `${tagged} Kennungen mit „${set}_“, ${(coverage * 100).toFixed(1)} % unserer Augments bei Riot` };
}

/**
 * Riots Namen und Texte ueber unsere legen. `renames`: Map nameKey(alt) → nameKey(neu)
 * aus Riots Notes („Pandora's Box › Renamed Supercombobulator“).
 * Rueckgabe { applied: [id], collisions: [{ id, ours, riot }] }.
 */
export function applyRiotAugments(augments, byLang, { renames = new Map() } = {}) {
  const en = byLang?.en || {};
  const applied = [];
  const collisions = [];
  const take = (target, id) => {
    for (const [lang, data] of Object.entries(byLang)) {
      const r = data?.[id];
      if (!r?.name || !r?.description) continue;
      target.i18n = target.i18n || {};
      target.i18n[lang] = { ...(target.i18n[lang] || {}), name: cleanRiotText(r.name), desc: cleanRiotText(r.description) };
    }
    target.name = target.i18n.en?.name ?? target.name;
    target.desc = target.i18n.en?.desc ?? target.desc;
    target.riotText = true;
  };
  const fits = (ours, riot) => {
    const a = nameKey(ours);
    const b = nameKey(riot);
    return a === b || renames.get(a) === b;
  };
  // Erst eigene Kennungen, dann Kopien fuer Haupteintraege ohne eigenen Riot-Eintrag.
  const direct = Object.keys(en).filter(id => augments[id]);
  for (const id of direct) {
    const target = augments[id];
    const ours = target.i18n?.en?.name ?? target.name;
    if (!fits(ours, en[id].name)) { collisions.push({ id, ours, riot: cleanRiotText(en[id].name) }); continue; }
    take(target, id);
    applied.push(id);
  }
  for (const id of direct) {
    const main = augments[id].aliasOf;
    if (!main || !augments[main] || en[main] || !augments[id].riotText) continue;
    const ours = augments[main].i18n?.en?.name ?? augments[main].name;
    if (!fits(ours, en[id].name)) { collisions.push({ id: main, ours, riot: cleanRiotText(en[id].name), via: id }); continue; }
    take(augments[main], id);
    applied.push(main);
  }
  return { applied, collisions };
}

/** Riot-Texte des letzten Bundles weiterverwenden (Ausfall von Data Dragon). */
export function carryRiotTexts(augments, previous) {
  let carried = 0;
  for (const [id, prev] of Object.entries(previous?.augments || {})) {
    if (!prev?.riotText || !augments[id]) continue;
    augments[id].name = prev.name;
    augments[id].desc = prev.desc;
    augments[id].i18n = structuredClone(prev.i18n);
    augments[id].riotText = true;
    carried++;
  }
  return carried;
}

/**
 * CommunityDragon fuehrt Augments auch unter `items`. Diese Kopie bekommt Riots Text des
 * Augments: nur gleiche Kennung mit `riotText`, nie ein aktives Item, nur `desc` (Name,
 * Bild und Tags lesen andere Stellen). Rueckgabe: Zahl der geaenderten Kopien.
 */
export function syncAugmentItems(items, augments, activeItems = []) {
  const active = new Set(activeItems);
  let synced = 0;
  for (const [id, a] of Object.entries(augments || {})) {
    const it = items?.[id];
    if (!it || !a?.riotText || !a.desc || active.has(id) || it.desc === a.desc) continue;
    it.desc = a.desc;
    synced++;
  }
  return synced;
}

// Reihenfolge von Notes-Zeilen: Patch, dann Hauptteil vor Mid-Patch, Mid-Patch nach Datum.
const patchNum = p => String(p ?? '').split('.').map(Number);
export function compareNoteOrder(a, b) {
  const [pa, pb] = [patchNum(a.patch), patchNum(b.patch)];
  for (let i = 0; i < 2; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  if (!!a.mid !== !!b.mid) return a.mid ? 1 : -1;
  return (a.rank ?? 0) - (b.rank ?? 0);
}

const suffixKey = id => String(id).split('_').pop().toLowerCase();

/**
 * Riots Notes → Augment-Liste. `status` aus parseRiotStatus, `changes` aus parseRiotChanges.
 * - neu: „New Augments › <Name>“, Kennung ueber Name, Riots Namen oder Kennungs-Endung
 *   (Notes „Hundred Percent Chance Of Slay“ = DA_19_HundredPercentChanceOfSlay).
 * - ab: „Disabled“/„Removed“; wieder an, sobald eine spaetere Zeile (spaeterer Patch oder
 *   spaeterer Mid-Patch) das Augment nennt, ohne es abzuschalten. Zeilen desselben
 *   Blocks („Now exclusive with …“ im selben 19.2) schalten nicht wieder an.
 * `isAugmentLine(line)`: gehoert die Zeile zu einem Augment (nicht Item/Unit gleichen Namens)?
 * Rueckgabe { newIds: Set, disabled: Map id → { patch, line }, renames: Map }.
 */
export function augmentStatusFromNotes({ status = [], changes = [], augments, riotEn = {}, isAugmentLine = () => true }) {
  const byKey = new Map();
  for (const [id, a] of Object.entries(augments || {})) {
    if (a?.aliasOf) continue;
    for (const k of new Set([nameKey(a.i18n?.en?.name ?? a.name), nameKey(riotEn[id]?.name), suffixKey(id)])) {
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(id);
    }
  }
  const newIds = new Set();
  const renames = new Map();
  const lastOff = new Map();
  for (const s of status) {
    if (s.kind === 'new') { for (const id of byKey.get(nameKey(s.entity)) ?? []) newIds.add(id); continue; }
    if (s.kind === 'renamed' && s.to) renames.set(nameKey(s.entity), nameKey(s.to));
    if ((s.kind === 'disabled' || s.kind === 'removed') && isAugmentLine(s)) {
      const k = nameKey(s.entity);
      const prev = lastOff.get(k);
      if (!prev || compareNoteOrder(s, prev) >= 0) lastOff.set(k, s);
    }
  }
  const disabled = new Map();
  for (const [k, off] of lastOff) {
    const later = [...status, ...changes].some(l => nameKey(l.entity) === k
      && l.kind !== 'disabled' && l.kind !== 'removed' && compareNoteOrder(l, off) > 0);
    if (later) continue;
    for (const id of byKey.get(k) ?? []) disabled.set(id, { patch: off.patch, ...(off.mid ? { mid: true } : {}), line: off.text });
  }
  for (const id of disabled.keys()) newIds.delete(id);
  return { newIds, disabled, renames };
}

/**
 * Aktive Liste nach Riot: + neue (nur aus unserem Pool, nie Kopien), − abgeschaltete.
 * Mehr als `maxNew` Neue auf einmal (Set-Wechsel, kaputte Quelle) → keine aufnehmen.
 */
export function riotAugmentPool(activeIds, augments, { add = [], disabled = new Map(), maxNew = 8 } = {}) {
  const have = new Set(activeIds);
  const fresh = [...new Set(add)].filter(id => augments[id] && !augments[id].aliasOf && !have.has(id) && !disabled.has(id)).sort();
  const tooMany = fresh.length > maxNew;
  // Kopien eines abgeschalteten Augments gehen mit.
  const off = id => disabled.has(id) || disabled.has(augments[id]?.aliasOf);
  const removed = activeIds.filter(off);
  const out = activeIds.filter(id => !off(id)).concat(tooMany ? [] : fresh).sort();
  return { active: out, added: tooMany ? [] : fresh, skipped: tooMany ? fresh : [], removed };
}

#!/usr/bin/env node
/**
 * Builds public/tft-assets-{set}.json from CommunityDragon's tft/en_us.json.
 *
 * Why we need this:
 * - Match-V1 reports items as apiName strings ("TFT_Item_BlueBuff") and
 *   champions as character_ids ("TFT17_Aatrox"). Riot's Data Dragon TFT
 *   endpoints use a different ID scheme for items (e.g. it lists Giant
 *   Slayer as TFT_Item_MadredsBloodrazor) AND its splash icons stop at
 *   Set 13 — Set 17 champion / item portraits aren't in DD at all.
 * - CommunityDragon mirrors the live League client and stays current.
 *   Every item / champion / augment / trait carries the same apiName
 *   that Match-V1 emits, plus a ready-to-resolve icon asset path.
 *
 * Output is a compact JSON containing only the *active* set, so the
 * frontend doesn't have to download CD's full 24 MB blob.
 */

import { readFileSync, existsSync, readdirSync, realpathSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { dirname, resolve } from 'node:path';
import { lookup as dnsLookup } from 'node:dns';
import { fileURLToPath } from 'node:url';
import { loadCurrentSet } from './lib/current-set.mjs';
import { applyAugmentIconOverrides, fetchMissingAugmentIcons, needsOwnIcon } from './lib/tft-augment-icons.mjs';
import { fixItemName } from './lib/tft-item-name-fixes.mjs';
import { applyLocalizedNames } from './lib/tft-localized-names.mjs';
import { SENTENCE_CORRECTIONS, TEXT_CORRECTIONS, applyValueTable, binHash, correctFromNotes, correctLangSentences, correctLangTexts, livePatchOf, loadSetNotes, notesFingerprint, patchesUpTo, pbeFromCorrections, textCorrectionNote } from './lib/tft-value-corrections.mjs';
import { AUGMENTS_RIOT, applyRiotAugments, augmentStatusFromNotes, carryRiotTexts, loadRiotAugments, riotAugmentPool, riotSetGate, setTagged, syncAugmentItems } from './lib/tft-riot-augments.mjs';
import { dropOpenPlaceholders } from './lib/tft-open-placeholders.mjs';
import { nameKey } from './lib/tft-riot-notes.mjs';
import { fetchNotes } from './detect-tft-bpatches.mjs';
import { applyAutofixUpdates, assertAutofixOk, augmentThings, autofixCovers, autofixFromNotes, notesCatalog, printAutofix, printCovered, traitThings, withPublishDates } from './lib/tft-notes-autofix.mjs';
import { writeJsonIfChanged } from './lib/write-if-changed.mjs';
import { isSourceDown } from './lib/source-down.mjs';
import { cdragonHashToPath } from './lib/tft-image-paths.mjs';
import { keepServableIcons } from './lib/tft-keep-icons.mjs';
import { LISTING_URL, listingStamp, nextBundleStamp } from './lib/tft-data-freshness.mjs';
import { activeItemsByEvidence, coversPrevious, fillAugmentIconsFromFamily, filterAugmentsByEvidence, markAugmentAliases, MECHANIC_ITEM_NAMES, MECHANIC_ITEMS_BY_SET, ttEvidence, ttTiers } from './lib/tft-tt-whitelist.mjs';
import { TRAIT_TIERS_RIOT, markQuestTiers, questTraitIds, withSections } from './lib/tft-trait-tiers.mjs';
import { SOURCE_LANGS, buildMetatftSet, fetchMissingExtraIcons, loadMetatftSource, markUnlocks, metatftLookupUrl, readAssigned, tacticsToolsUrl, unlockIdsOf, unlockInfoOf } from './lib/tft-metatft-source.mjs';

const SOURCE_URL = 'https://raw.communitydragon.org/latest/cdragon/tft/en_us.json';
// Testserver: traegt Aenderungen des laufenden Patches, die in `latest` noch fehlen
// (tft-value-corrections.mjs). Nur zusammen mit einer Zeile aus Riots Notes genutzt.
const PBE_URL = 'https://raw.communitydragon.org/pbe/cdragon/tft/en_us.json';
const VERSION_URL = 'https://raw.communitydragon.org/latest/content-metadata.json';
const STRICT_LOCALES = process.argv.includes('--strict-locales');
// Ersatzquelle MetaTFT + tactics.tools, wenn CommunityDragon das gegatete Set nicht
// fuehrt (scripts/lib/tft-metatft-source.mjs). Notschalter: TFT_ASSETS_FALLBACK=0.
const FALLBACK_ENABLED = process.env.TFT_ASSETS_FALLBACK !== '0';
// tactics.tools-Beleg fuer Augment-/Item-Listen (tft-tt-whitelist.mjs). 0 = alter Filter.
const TT_WHITELIST = process.env.TFT_TT_WHITELIST !== '0';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const COMPANIONS_URL = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/companions.json';
// Team-Planner-Codes ("Plan Ahead"). Riot vergibt pro Unit und Set eine Zahl,
// die im in-game Import-Code als 3-stellige Hex-Ziffer steht. Es gibt keine
// andere Quelle dafuer — die IDs sind NICHT aus dem apiName ableitbar.
// Gegenprobe 2026-08-27: tactics.tools liefert im eigenen JS-Bundle exakt
// diese Werte aus (DA_18_Ahri -> "3e9" == team_planner_code 1001).
const TEAMPLANNER_URL = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/tftchampions-teamplanner.json';
// CDragon ships the full tft JSON per locale. We pull all 6 UI languages so
// the augment + boon text can be rendered natively in DE/EN/KO/ZH/ES/FR
// instead of falling back to English. ~24MB per locale, kept off the wire by
// only persisting the apiName→{name,desc} pairs we actually surface.
const LOCALES = [
  { code: 'de', file: 'de_de.json' },
  { code: 'en', file: 'en_us.json' },
  { code: 'ko', file: 'ko_kr.json' },
  { code: 'zh', file: 'zh_cn.json' },
  { code: 'es', file: 'es_es.json' },
  { code: 'fr', file: 'fr_fr.json' },
];

function lookupIPv4(host) {
  return new Promise((resolve, reject) => {
    dnsLookup(host, { family: 4 }, (err, addr) => err ? reject(err) : resolve(addr));
  });
}
// Nur fuer CommunityDragon-Adressen; `cdragon` am Fehler trennt sie in main().catch
// von Riots Notes.
function fetchJSON(url) {
  return fetchJSONRaw(url).catch(e => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { cdragon: true }); });
}
async function fetchJSONRaw(url) {
  const u = new URL(url);
  const ip = await lookupIPv4(u.hostname);
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: ip, servername: u.hostname, port: 443,
      path: u.pathname + u.search, method: 'GET',
      headers: { Host: u.hostname, 'User-Agent': 'metastats-crawler/1.0' },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      // Reisst die Verbindung mitten in der Antwort ab, kommt weder 'end' noch ein
      // Fehler am Request — ohne diese Zeile endete der Lauf still mit Exit 0.
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode }));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.end();
  });
}

// CommunityDragon antwortet nicht (User 13.11.2026): Hinweis statt Fehler, die alten
// Daten bleiben, und der Workflow wertet `source_down` aus (tft-data-refresh-report.mjs,
// Alarm erst nach 24 h). Exit 75 haelt die Folgeschritte an wie jeder Fehlschlag.
function exitSourceDown(what, err) {
  console.log(`::warning::CommunityDragon nicht erreichbar (${what}: ${err.message}) — alte Daten bleiben`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'source_down=true\n');
  process.exit(75);
}

// Convert a CD asset path like:
//   "ASSETS/Maps/TFT/Icons/Items/Hexcore/TFT_Item_BlueBuff.TFT_Set13.tex"
// into the CD raw URL component:
//   "assets/maps/tft/icons/items/hexcore/tft_item_bluebuff.tft_set13.png"
// We keep this relative; frontend prepends the CD raw prefix.
function normalizeIconPath(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const path = raw
    .replace(/\.tex$/i, '.png')
    .replace(/\.dds$/i, '.png')
    .toLowerCase();
  // `{16-hex}` statt eines Pfades: CDragon kennt den Dateinamen noch nicht. Sobald
  // es ihn kennt, steht hier wieder ein normaler Pfad und der naechste Lauf nimmt ihn.
  return cdragonHashToPath(path) ?? path;
}

// Das aktive Set kommt aus public/tft-set.json, NICHT aus der CDragon-Datenlage.
//
// Frueher stand hier "highest TFTSet<N> mutator wins — same logic as
// detect-tft-set.mjs". Das war einmal wahr und ist es seit dem Bump-Gate
// (bumpGate in detect-tft-set.mjs) nicht mehr: detect haelt bewusst auf dem alten Set,
// bis SET_BUMP_EARLIEST erreicht ist, waehrend diese Funktion ungegatet der
// hoechsten Nummer folgte.
//
// Beide laufen im selben Daily-Crawl und committen ihre Datei. Sobald CDragon
// das neue Set fuehrt — typischerweise Tage vor dem Live-Go — schrieb
// tft-assets.json also `set: 18`, waehrend tft-set.json auf 17 stand. Folgen:
// check-drift meldet alle Set-Literale als Drift und blockiert JEDEN Push, und
// loadCostMap(18) findet ein Bundle, das die Pipeline gar nicht spielen will.
//
// Reihenfolge im Workflow (detect vor fetch) ist damit auch inhaltlich
// begruendet und nicht mehr nur zufaellig richtig.
// Der Anzeigename aus dem gegateten public/tft-set.json — nur wenn er zur
// gewaehlten Set-Nummer passt. CDragon liefert fuer ein frisches Set einen
// Platzhalter: TFTSet18 meldete am 2026-08-26 den Namen "Set10".
function gatedSetName(active) {
  const path = resolve(process.cwd(), 'public', 'tft-set.json');
  if (!existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'));
    const num = j.currentSet?.number ?? j.setNumber ?? null;
    if (num !== active?.number) return null;
    const name = j.currentSet?.name ?? j.setName ?? null;
    return typeof name === 'string' && name.trim() ? name : null;
  } catch { return null; }
}

function pickActiveSet(setData) {
  const live = setData.filter(s => /^TFTSet\d+$/.test(s.mutator || ''));
  if (live.length === 0) return null;

  const gated = loadCurrentSet();
  if (typeof gated === 'number') {
    const held = live.find(s => s.number === gated);
    if (held) return held;
    // tft-set.json nennt ein Set, das CDragon nicht (mehr) fuehrt. Nicht still
    // auf die hoechste Nummer ausweichen — das waere genau der ungegatete
    // Sprung, den dieser Code verhindern soll.
    console.error(`FATAL: tft-set.json sagt Set ${gated}, CDragon fuehrt es nicht.`);
    console.error(`       verfuegbar: ${live.map(s => s.number).join(', ')}`);
    console.error('       -> erst detect-tft-set.mjs klaeren, dann Assets ziehen.');
    process.exit(1);
  }

  // Kein lesbares tft-set.json: Erstlauf oder kaputte Datei. Hier ist die
  // CDragon-Wahl der einzig moegliche Weg — aber sichtbar, nicht stillschweigend.
  console.warn('WARN: public/tft-set.json nicht lesbar — falle auf CDragon-Hoechstnummer zurueck (ungegatet).');
  return live.sort((a, b) => (b.number || 0) - (a.number || 0))[0] || null;
}

// Companion icons live under a different CD namespace than items/champions.
// Path in JSON: "/lol-game-data/assets/ASSETS/Loadouts/Companions/Tooltip_X.png"
// Maps to:     ".../plugins/rcp-be-lol-game-data/global/default/assets/loadouts/companions/tooltip_x.png"
// Note: the JSON path has BOTH `/lol-game-data/assets/` (prefix) AND `ASSETS/` (file path) —
// only the prefix needs stripping; the inner ASSETS/ lowercases to the served `assets/`.
function normalizeCompanionIcon(raw) {
  if (!raw || typeof raw !== 'string') return null;
  return raw.replace(/^\/lol-game-data\/assets\//i, '').toLowerCase();
}

// CommunityDragon fuehrt das Set vollstaendig: Set-Eintrag UND Planner-Codes. Nur dann
// ist es die Quelle. Fuehrt es das Set ohne Planner-Codes (Teamplanner kommt bei Riot
// oft spaeter), bliebe der Lauf sonst an PLANNER_MIN haengen — dauerhaft rot und ohne
// Rueckweg zur Ersatzquelle.
export function cdragonCovers(cd, teamplanner, set) {
  const listed = (cd?.setData || []).some(s => s.number === set && /^TFTSet\d+$/.test(s.mutator || ''));
  const codes = teamplanner?.[`TFTSet${set}`];
  return listed && Array.isArray(codes) && codes.length >= PLANNER_MIN;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} ${url}`), { status: res.status });
  return res.text();
}

// Ersatzquelle laden und pruefen. Bricht mit Exit 1 ab, wenn die Daten die harten
// Regeln verletzen (tft-metatft-source.mjs): dann bleibt das alte Bundle.
async function buildFallback(set, cd) {
  const { mt, tt, missing } = await loadMetatftSource(set, { fetchJson: fetchJSONRaw, fetchText });
  for (const m of missing) {
    if (STRICT_LOCALES) { console.error(`FATAL: ${m} — Bundle NICHT geschrieben.`); process.exit(1); }
    console.warn(`       WARN ${m}`);
  }
  const cdItemsById = new Map((cd?.items || []).filter(it => it?.apiName).map(it => [it.apiName, it]));
  const exists = p => existsSync(`public${p}`);
  const addTtOnly = TT_WHITELIST;
  // Stufen des letzten Bundles desselben Sets: Rueckfall, wenn Riots doppelte Stufen
  // sich nicht ordnen lassen (tft-trait-tiers.mjs).
  let previousTraits = null;
  try {
    const prev = JSON.parse(readFileSync(`public/tft-assets-${set}.json`, 'utf8'));
    if (prev?.set === set) previousTraits = prev.traits || null;
  } catch { /* Erstlauf eines Sets */ }
  let fb = buildMetatftSet({ set, mt, tt, cdItemsById, exists, addTtOnly, previousTraits });
  // Bilder nur mit --extra-icons laden (Daten-Lauf, der public/tft-extra mit eincheckt).
  if (process.argv.includes('--extra-icons') && fb.iconFiles.length) {
    await fetchMissingExtraIcons(fb.iconFiles, {
      write: (file, buf) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, buf); },
    });
    fb = buildMetatftSet({ set, mt, tt, cdItemsById, exists, addTtOnly, previousTraits });
  }
  for (const w of fb.warnings) console.warn(`       WARN ${w}`);
  if (fb.errors.length) {
    for (const e of fb.errors) console.error(`FATAL: ${e}`);
    console.error('       Ersatzquelle unbrauchbar — Bundle NICHT geschrieben.');
    process.exit(1);
  }
  const c = fb.counts;
  console.log(`       MetaTFT ${fb.release} (${fb.generated}): ${c.units} Units (${c.shop} im Shop, davon ${c.unlocks} Unlocks; ${c.aliases} weitere Kennungen), ${c.traits} Synergien, ${c.items} Items, ${c.augments} Augments, ${fb.iconFiles.length} Bilder fehlen`);
  return { ...fb, ttData: tt.data, mt, ttUnitsEn: tt.texts?.en?.units ?? null };
}

async function main() {
  // Welches Set gebaut wird, steht in public/tft-set.json (gegatet, detect-tft-set.mjs).
  // Fuehrt CommunityDragon es nicht vollstaendig (Set 19: eigener TFT-Client, CDragon
  // zeigt nur Set 18), kommen Units/Synergien/Items/Augments aus MetaTFT + tactics.tools.
  // CDragon bleibt erste Wahl: fuehrt es das Set, nimmt der naechste Lauf wieder CDragon.
  const gatedSet = loadCurrentSet();
  const lastBundle = existsSync('public/tft-assets.json') ? JSON.parse(readFileSync('public/tft-assets.json', 'utf8')) : null;

  console.log('[1/4] Fetch CommunityDragon TFT data');
  let cd = null;
  let cdDown = null;
  try { cd = await fetchJSON(SOURCE_URL); } catch (e) { if (!isSourceDown(e)) throw e; cdDown = e; }
  if (cd) console.log('       items:', (cd.items || []).length, ' setData entries:', (cd.setData || []).length);
  if (cd) {
    // Pfade, die unsere Seite nicht ausliefern kann, sofort durch das bisherige Bild ersetzen.
    const icons = keepServableIcons(cd.items, lastBundle, normalizeIconPath);
    if (icons.kept || icons.emptied.length) console.log(`       bilder: ${icons.kept} nicht auslieferbare Pfade durch das bisherige Bild ersetzt, ${icons.emptied.length} ohne altes Bild`);
  }

  let teamplanner = null;
  if (cd) {
    console.log('[2.2/4] Fetch team-planner codes');
    try { teamplanner = await fetchJSON(TEAMPLANNER_URL); } catch (e) { if (!isSourceDown(e)) throw e; cdDown = e; }
  }
  const useFallback = FALLBACK_ENABLED && typeof gatedSet === 'number' && !cdragonCovers(cd, teamplanner, gatedSet);
  // CDragon weg: alte Daten behalten, ausser das Set braucht ohnehin die Ersatzquelle
  // (erstes Bundle eines neuen Sets oder schon bisher aus MetaTFT gebaut).
  if (cdDown && (!useFallback || (lastBundle?.set === gatedSet && (lastBundle.sourceKind ?? 'cdragon') === 'cdragon'))) {
    exitSourceDown('Abruf', cdDown);
  }

  console.log('[2/4] Fetch companion catalog (Chibis + Tacticians)');
  let companions = null;
  try {
    companions = await fetchJSON(COMPANIONS_URL);
    console.log('       companions total:', companions.length);
  } catch (e) {
    if (!useFallback || !isSourceDown(e) || !lastBundle) throw e;
    console.warn(`       WARN companions: ${e.message} — Chibis und Tacticians aus dem letzten Bundle`);
  }

  const localeItems = {};
  // setData je Sprache: Unit- und Synergie-Namen (applyLocalizedNames).
  const localeSets = {};
  let fallback = null;
  if (useFallback) {
    console.log(`[2.5/4] CommunityDragon fuehrt Set ${gatedSet} nicht vollstaendig${cdDown ? ' (nicht erreichbar)' : ''} — Ersatzquelle MetaTFT + tactics.tools`);
    fallback = await buildFallback(gatedSet, cd);
    Object.assign(localeItems, fallback.localeItems);
    Object.assign(localeSets, fallback.localeSets);
  } else {
  console.log('[2.5/4] Fetch non-English locales for augment text');
  // Parallel fetch all locales except en_us (already loaded as `cd`).
  // Each ~24MB; we only retain the items[].apiName → {name, desc} pairs.
  localeItems.en = new Map((cd.items || []).map(it => [it.apiName, it]));
  await Promise.all(LOCALES.filter(l => l.code !== 'en').map(async (l) => {
    try {
      const json = await fetchJSON(`https://raw.communitydragon.org/latest/cdragon/tft/${l.file}`);
      localeItems[l.code] = new Map((json.items || []).map(it => [it.apiName, it]));
      localeSets[l.code] = json.setData || [];
      console.log(`       ${l.code}: ${localeItems[l.code].size} item entries`);
    } catch (e) {
      // Der Daten-Lauf bricht hier ab: applyLocalizedNames rettet Namen aus dem
      // Vorgaenger-Bundle, die Augment-Texte dieser Sprache gingen aber verloren.
      if (STRICT_LOCALES && isSourceDown(e)) exitSourceDown(`Sprachdatei ${l.code}`, e);
      if (STRICT_LOCALES) { console.error(`FATAL: Sprachdatei ${l.code} fehlt (${e.message}) — Bundle NICHT geschrieben.`); process.exit(1); }
      console.warn(`       ${l.code}: FAILED (${e.message}) — augments will fall back to en`);
      localeItems[l.code] = new Map();
      localeSets[l.code] = [];
    }
  }));
  }

  console.log('[3/4] Pick active set + collect entries');
  const active = useFallback ? fallback.active : pickActiveSet(cd.setData || []);
  if (!active) { console.error('No live set found'); process.exit(1); }
  console.log(`       active set: ${active.number} (${active.mutator})${useFallback ? ' aus MetaTFT' : ''}`);

  // Zahlen nachziehen, bevor irgendein Text aufgeloest wird. Fallen Notes oder
  // latest aus, wird abgebrochen und das alte Bundle bleibt: sonst kaemen die
  // falschen Zahlen still zurueck. Faellt nur der Testserver aus, tritt das letzte
  // Bundle an seine Stelle (siehe unten).
  console.log('[3.1/4] Zahlen gegen Riots Notes und den Testserver pruefen');
  const setMeta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
  const livePatch = livePatchOf(setMeta, new Date().toISOString().slice(0, 10));
  // Datum je Notes-Seite fuer die zeitliche Folge der Mid-Patch-Tage (Jahr, tft-notes-autofix.mjs).
  const datedNotes = withPublishDates(fetchNotes);
  const { changes, status: noteStatus } = await loadSetNotes(patchesUpTo(setMeta, livePatch), datedNotes.fetchNotes);
  let pbeSet;
  let pbeItems;
  // Ersatzquelle: Zahlen stehen schon aufgeloest in den tactics.tools-Texten, die
  // Korrektur gegen CDragons Testserver entfaellt (sie vergleicht CDragon-Rohwerte).
  if (useFallback) {
    pbeSet = null;
    pbeItems = [];
  } else try {
    const pbe = await fetchJSON(PBE_URL);
    pbeSet = (pbe.setData || []).find(s => s.number === active.number && s.mutator === active.mutator) ?? null;
    pbeItems = pbe.items;
  } catch (e) {
    // Testserver aus (CDragon pbe 522 seit 12.11.2026): die Notes-Korrekturen des
    // letzten Bundles weiterverwenden statt abzubrechen (pbeFromCorrections). Ohne
    // passendes letztes Bundle bleibt es beim Abbruch, sonst fielen sie still weg.
    // Ausnahme Set-Wechsel (30.11.2026): das letzte Bundle gehoert zum alten Set,
    // seine Korrekturen gelten im neuen ohnehin nicht. Ein Abbruch hielte nur das
    // ERSTE Bundle des neuen Sets auf, solange pbe ausfaellt — also ohne Korrekturen
    // weiter; die erste Mid-Patch-Liste kommt, sobald pbe zurueck ist.
    if (lastBundle && lastBundle.set !== active.number) {
      pbeSet = null;
      pbeItems = [];
      console.log(`::warning::CDragon-Testserver nicht erreichbar (${e.message}) — Set-Wechsel ${lastBundle.set} → ${active.number}, erstes Bundle ohne Notes-Korrekturen`);
    } else if (!Array.isArray(lastBundle?.corrections) || lastBundle.mutator !== active.mutator) {
      console.error(`FAIL: Testserver nicht erreichbar (${e.message}), kein passendes letztes Bundle mit Korrekturen — Bundle NICHT geschrieben.`);
      process.exit(1);
    } else {
      const stand = pbeFromCorrections(lastBundle.corrections, { activeSet: active, items: cd.items, changes, previousTraits: lastBundle.traits });
      pbeSet = stand.pbeSet;
      pbeItems = stand.pbeItems;
      console.log(`::warning::CDragon-Testserver nicht erreichbar (${e.message}) — Korrekturen aus dem letzten Bundle weiterverwendet, neue Mid-Patch-Werte fehlen bis er zurueck ist`);
      for (const c of stand.dropped) console.warn(`       Ruecknahme in den Notes: ${c.id} ${c.key}${c.tier != null ? ` (${c.tier})` : ''} ${c.from} ⇒ ${c.to} entfaellt`);
    }
  }
  const cdragonVersion = useFallback
    ? await fetchJSON(VERSION_URL).then(j => j.version || null).catch(() => null)
    : (await fetchJSON(VERSION_URL)).version || null;
  // Woran die naechste Runde erkennt, dass CDragon neu ist (tft-data-freshness.mjs).
  const previousStamp = lastBundle?.sourceStamp ?? null;
  const listing = await fetch(LISTING_URL, { signal: AbortSignal.timeout(30_000) }).then(r => (r.ok ? r.text() : '')).catch(() => '');
  const sourceStamp = nextBundleStamp({ listing: listingStamp(listing), previous: previousStamp, nowMs: Date.now() });
  const fromNotes = useFallback
    ? { applied: [], unmatched: [] }
    : correctFromNotes({ activeSet: active, pbeSet, items: cd.items, pbeItems, localeItems, changes });
  const fromTable = useFallback
    ? { applied: [], notes: [] }
    : applyValueTable({ traits: active.traits, items: cd.items, version: cdragonVersion });
  for (const map of Object.values(localeItems)) {
    for (const c of fromTable.applied.filter(x => x.kind === 'item')) {
      const loc = map.get(c.id);
      if (loc?.effects && typeof loc.effects[c.key] === 'number') loc.effects[c.key] = c.to;
    }
  }
  const round = v => Math.round(v * 1e6) / 1e6;
  const corrections = [
    ...fromNotes.applied.map(c => ({ kind: c.kind, id: c.id, key: c.key, tier: c.tier ?? null, from: round(c.from), to: round(c.to), via: 'notes', patch: c.patch, line: c.line })),
    ...fromTable.applied.map(c => ({ kind: c.kind, id: c.id, key: c.key, tier: null, from: c.from, to: c.to, via: 'table', source: c.source })),
  ];
  const notesHash = notesFingerprint({ changes, status: noteStatus });
  console.log(`       Patch ${livePatch}, ${changes.length} Notes-Zeilen, CDragon ${cdragonVersion}: ${fromNotes.applied.length} aus Notes, ${fromTable.applied.length} aus Tabelle, ${fromNotes.unmatched.length} Unterschiede ohne Notes-Zeile`);
  for (const n of fromTable.notes) console.warn(`       WARN Tabelle: ${n}`);

  // Items: keep all (cross-set items appear in matches), but keyed by apiName.
  // CD ships descs with @VAR@ placeholders and the values live in `effects` —
  // we resolve here so the frontend gets ready-to-render copy.
  // Ersatzquelle: ihre Items ersetzen CDragons Eintraege gleicher Kennung (Werte des
  // neuen Sets), CDragons uebrige Items bleiben fuer Spiele mit alten Kennungen.
  const fallbackItemIds = new Set((fallback?.items || []).map(it => it.apiName));
  const itemSource = useFallback
    ? [...(cd?.items || []).filter(it => !fallbackItemIds.has(it.apiName)), ...fallback.items]
    : (cd.items || []);
  const items = {};
  for (const it of itemSource) {
    if (!it.apiName) continue;
    const rawDesc = stripHtml(it.desc || '');
    const assoc = Array.isArray(it.associatedTraits) ? it.associatedTraits.filter(t => typeof t === 'string') : [];
    items[it.apiName] = {
      // Apostroph-Korrektur fuer zwei CDragon-Namen (tft-item-name-fixes.mjs)
      name: fixItemName(it.name || it.apiName),
      icon: normalizeIconPath(it.icon),
      desc: resolveDescPlaceholders(rawDesc, it.effects),
      composition: it.composition || [],
      tags: it.tags || [],
      // Synergie eines Emblems: der Name taugt nicht immer („IllBeats Emblem“ zu
      // Synergie „Illbeats“, Set 19). Nur wenn befuellt.
      ...(assoc.length ? { traits: assoc } : {}),
    };
  }

  // Champions: only the active set (set17 has TFT17_ prefix)
  const champions = {};
  for (const c of active.champions || []) {
    const apiName = c.apiName || c.characterName;
    if (!apiName) continue;
    champions[apiName] = {
      name: c.name || apiName,
      icon: normalizeIconPath(c.icon || c.tileIcon || ''),
      // Riot's authoritative square HUD tile. We can't derive it from `icon`:
      // most units follow `<id>_splash_centered_N`, but Jax/Diana/Galio/… don't,
      // and Rhaast's tile is `TFT17_Kayn_Slay_Square` (not `_rhaast_square`).
      // Storing it verbatim lets the frontend render the correct portrait
      // without pattern-guessing. null for PVE minions (no tileIcon).
      tile: normalizeIconPath(c.tileIcon),
      cost: c.cost ?? 0,
      traits: c.traits || [],
      ability: c.ability ? {
        name: c.ability.name || '',
        desc: stripHtml(c.ability.desc || ''),
      } : undefined,
      // Nur aus der Ersatzquelle: Kopie einer Unit (weitere Match-Kennung) und ob
      // sie im Laden steht. `unlock` setzt markUnlocks weiter unten fuer beide Quellen.
      ...(c.aliasOf ? { aliasOf: c.aliasOf } : {}),
      ...(typeof c.shop === 'boolean' ? { shop: c.shop } : {}),
    };
  }

  // Vollstaendigkeits-Gate auf dem Champion-Block.
  //
  // CDTBs Champion-Parser (cdtb/tftdata.py, parse_champs) ueberspringt still
  // jede Unit ohne `spells`-Feld. Fuer Set 18 blieben davon 19 Eintraege
  // uebrig, davon 2 mit Traits — der Rest sind PVE-Minions. Gesunde Sets
  // liegen bei 60-101 Units mit Traits (14/15/16/17 am 2026-08-26 gemessen),
  // die Schwelle 40 trennt beide Faelle deutlich.
  //
  // Traits und Items derselben Quelle sind nicht betroffen und bleiben stehen.
  const CHAMPS_MIN = 40;
  const withTraits = Object.values(champions).filter(c => (c.traits || []).length > 0).length;
  // Die Ersatzquelle hat ihre Mindestzahl schon geprueft (MIN_SHOP_UNITS); der
  // Neuaufbau aus CDragon-Rohdateien kennt ihr Set ohnehin nicht.
  if (withTraits < CHAMPS_MIN && !useFallback) {
    console.log(`[3.5/4] Champion-Block unvollstaendig (${withTraits} Units mit Traits) — baue aus Rohquellen`);
    const { buildChampionsFromRaw } = await import('./lib/tft-champions-raw.mjs');
    const { champions: rebuilt, stats } = await buildChampionsFromRaw(active.number, {
      fetchJSON, normalizeIconPath, stripHtml,
      traits: active.traits || [],
      log: m => console.log(m),
    });
    const n = Object.keys(rebuilt).length;
    console.log(`       rebuilt: ${n} Champions (ohne Shop-Eintrag: ${stats.noShop.length})`);
    if (stats.noName.length) console.warn('       WARN ohne Namen:', stats.noName.join(' '));
    if (stats.noIcon.length) console.warn('       WARN ohne Icon:', stats.noIcon.join(' '));
    if (stats.unknownTraits.length) console.warn('       WARN unbekannte Traits:', stats.unknownTraits.join(' '));
    // Hart abbrechen statt ein halbes Bundle zu schreiben: die bestehende
    // public/tft-assets-*.json bleibt dann unveraendert liegen.
    if (n < CHAMPS_MIN) {
      console.error(`FATAL: Rohquellen liefern nur ${n} Champions (< ${CHAMPS_MIN}) — Bundle bleibt unveraendert.`);
      process.exit(1);
    }
    // Merge statt Ersatz: die PVE-Minions aus der abgeleiteten Datei
    // (TFT_BlueGolem, TFT_Krug, ...) tauchen in Boards auf und fehlen den
    // Rohquellen, weil sie keine Set-Traits tragen.
    Object.assign(champions, rebuilt);
  }

  // Aliase: Riot schreibt in Match-Daten fuer einige Set-18-Einheiten/Items
  // eine andere ID als CDragon (TFT18_MasterYi statt DA_18_MasterYi_AD). Ohne
  // Eintrag fehlen Bild und Name. Kopie der Quelle, nur wenn es sie gibt.
  // `aliasOf` markiert die Kopie: Auswahllisten (tftPlayableChampions) zeigen
  // sie nicht doppelt, der Explorer-Bau zaehlt ihre Spiele zur Quelle.
  const CHAMPION_ALIASES = { TFT18_MasterYi: 'DA_18_MasterYi_AD', TFT18_Akali: 'DA_18_Akali_AD' };
  for (const [alias, src] of Object.entries(CHAMPION_ALIASES)) {
    if (!champions[alias] && champions[src]) champions[alias] = { aliasOf: src, ...champions[src] };
  }
  const ITEM_ALIASES = { DA_Artifact_Hullcrusher: 'TFT9_Item_OrnnHullbreaker' };
  for (const [alias, src] of Object.entries(ITEM_ALIASES)) {
    if (!items[alias] && items[src]) items[alias] = { ...items[src] };
  }
  // Elderwood-Pflanzen (Set 18): tauchen auf Boards auf, CDragon liefert
  // weder Bild noch Namen. Bilder liegen lokal unter public/tft-extra/.
  // Je Set: sonst stuenden die Pflanzen auch in jedem spaeteren Bundle.
  const EXTRA_UNITS_BY_SET = {
    18: {
      DA_Elderwood18_StonebarkTree: { name: 'Stonebark Tree', img: '/tft-extra/stonebark-tree.png' },
      DA_Elderwood18_Lifeblossom: { name: 'Lifebloom', img: '/tft-extra/lifebloom.png' },
      DA_Elderwood18_Protector: { name: 'Deepwood Protector', img: '/tft-extra/deepwood-protector.png' },
    },
  };
  for (const [id, u] of Object.entries(EXTRA_UNITS_BY_SET[active.number] ?? {})) {
    champions[id] = { name: u.name, icon: u.img, tile: u.img, cost: 0, traits: [] };
  }

  // tactics.tools data<N> einmal laden: Unlock-Units und Beleg fuer die Augment- und
  // Item-Listen (scripts/lib/tft-tt-whitelist.mjs). Ersatzquelle: schon geladen.
  let ttData = null;
  let ttError = null;
  try {
    ttData = useFallback ? fallback.ttData : readAssigned(await fetchText(tacticsToolsUrl(active.number, 'data')), `data${active.number}`);
  } catch (e) { ttError = e; }
  const evidence = TT_WHITELIST && ttData ? ttEvidence(ttData) : null;
  if (!TT_WHITELIST) console.log('       tactics.tools-Beleg: aus (TFT_TT_WHITELIST=0)');
  else if (!evidence) console.warn(`       WARN tactics.tools-Beleg: nicht lesbar (${ttError?.message ?? 'keine Daten'})`);
  else console.log(`       tactics.tools-Beleg: ${evidence.augments.size} Augments mit Runde, ${evidence.items.size} Items`);

  // Unlock-Units (Set 19: 32 von 94, erscheinen nur im eigenen Laden nach einer
  // Aufgabe) laut tactics.tools — fuer beide Quellen, damit die Pool-Zaehlung
  // (tft-shop-pool.ts) nach der Rueckkehr zu CDragon gleich bleibt. Faellt
  // tactics.tools aus, gilt das Merkmal aus dem letzten Bundle desselben Sets.
  {
    let unlockIds = null;
    try {
      if (!useFallback && !ttData) throw ttError ?? new Error('keine Daten');
      unlockIds = unlockIdsOf(ttData);
    } catch (e) {
      if (lastBundle?.set === active.number) {
        unlockIds = new Set(Object.entries(lastBundle.champions || {}).filter(([, c]) => c?.unlock).map(([id]) => id.toLowerCase()));
        console.warn(`       WARN unlocks: tactics.tools nicht lesbar (${e.message}) — ${unlockIds.size} aus dem letzten Bundle`);
      } else {
        console.warn(`       WARN unlocks: tactics.tools nicht lesbar (${e.message}) — keine Unlock-Units markiert`);
      }
    }
    if (unlockIds) console.log(`       unlocks: ${markUnlocks(champions, unlockIds)} Units nur nach Aufgabe im Laden`);
  }

  // Freischalt-Bedingungen (Text je Sprache, Mindeststufe, Synergie-Bezug) fuer die
  // Seite /tft/unlocks. Nur MetaTFT fuehrt sie in allen 6 Sprachen. Ersatzquelle: schon
  // geladen; CDragon-Weg: frisch holen. Faellt MetaTFT aus, gelten die aus dem letzten
  // Bundle desselben Sets. `unlock` selbst bleibt true (tft-shop-pool.ts, verify).
  {
    const mains = Object.entries(champions).filter(([, c]) => c?.unlock === true && !c.aliasOf).map(([id]) => id);
    if (mains.length) {
      const byLower = new Map(mains.map(id => [id.toLowerCase(), id]));
      let info = null;
      try {
        let mt = useFallback ? fallback.mt : null;
        if (!mt) {
          mt = {};
          await Promise.all(SOURCE_LANGS.map(async (lang) => {
            try { mt[lang] = await fetchJSONRaw(metatftLookupUrl(active.number, lang)); }
            catch (e) { if (lang === 'en') throw e; console.warn(`       WARN unlock-texte: MetaTFT ${lang}: ${e.message}`); }
          }));
        }
        const res = unlockInfoOf(mt, { ttUnits: useFallback ? fallback.ttUnitsEn : null });
        for (const w of res.warnings) console.warn(`       WARN unlock-texte: ${w}`);
        if (!Object.keys(res.info).length) throw new Error(res.warnings[0] ?? 'keine Bedingungen gefunden');
        info = res.info;
      } catch (e) {
        if (lastBundle?.set === active.number) {
          info = Object.fromEntries(Object.entries(lastBundle.champions || {}).filter(([, c]) => c?.unlockInfo).map(([id, c]) => [id, c.unlockInfo]));
          console.warn(`       WARN unlock-texte: MetaTFT nicht lesbar (${e.message}) — ${Object.keys(info).length} aus dem letzten Bundle`);
        } else {
          console.warn(`       WARN unlock-texte: MetaTFT nicht lesbar (${e.message}) — keine Bedingungen`);
        }
      }
      let n = 0;
      for (const [id, ui] of Object.entries(info || {})) {
        const main = byLower.get(id.toLowerCase());
        if (!main) { console.warn(`       WARN unlock-texte: ${id} hat Bedingungen, ist aber keine Unlock-Unit`); continue; }
        champions[main].unlockInfo = ui;
        n++;
      }
      const without = mains.filter(id => !champions[id].unlockInfo);
      if (without.length) console.warn(`       WARN unlock-texte: ohne Bedingung: ${without.join(', ')}`);
      console.log(`       unlock-texte: ${n}/${mains.length} Units`);
    }
  }

  // Traits: only active set
  const traits = {};
  for (const t of active.traits || []) {
    const apiName = t.apiName;
    if (!apiName) continue;
    // CD stores tier breakpoints as `effects[]` with minUnits/maxUnits + style
    // (1=bronze, 3=silver, 4=unique, 5=gold, 6=prismatic — NOT Riot's match
    // numbering, see app/lib/tft-trait-style.ts) and a `variables` map of
    // numeric stat bonuses. Multi-tier descs (Challenger, etc.) interleave
    // per-tier templated copy in `desc`, so we keep the raw desc + structured
    // tiers and let the frontend render either the full text once or
    // per-tier pills with style + variable breakdown.
    // Doppelte Zahlen sind echte Riot-Stufen (Heartsteel 7 Gold + 7 Prismatisch, True
    // Damage A-/B-Seite, scripts/lib/tft-trait-tiers.mjs): dann Reihenfolge der Quelle
    // behalten und Abschnitte setzen. Ohne Doppel wie bisher nach minUnits sortiert.
    const rawTiers = (t.effects || []).filter(e => e && typeof e.minUnits === 'number');
    const keepOrder = TRAIT_TIERS_RIOT && new Set(rawTiers.map(e => e.minUnits)).size !== rawTiers.length;
    const tiers = withSections((keepOrder ? rawTiers : [...rawTiers].sort((a, b) => (a.minUnits || 0) - (b.minUnits || 0)))
      .map(e => ({
        minUnits: e.minUnits,
        maxUnits: e.maxUnits ?? null,
        style: e.style ?? 0,
        variables: e.variables || {},
      })));
    // Synergie ohne Stufen (Eclipse): der Eintrag hat keine minUnits, seine Werte
    // gehoeren trotzdem in den Text.
    const stageless = tiers.length ? null : (t.effects || []).find(e => e?.variables && Object.keys(e.variables).length);
    traits[apiName] = {
      name: t.name || apiName,
      icon: normalizeIconPath(t.icon || ''),
      desc: stripHtml(t.desc || ''),
      innate: t.innate || '',
      tiers,
      ...(stageless ? { variables: stageless.variables } : {}),
    };
  }

  // Augments: only active set. CD ships `setData[].augments` as an ARRAY OF
  // apiName STRINGS (not objects) — the full payload (name/desc/icon/effects)
  // lives in the top-level items[] list under the same apiName, keyed by the
  // `_Augment_` suffix. Earlier code iterated as objects and missed every
  // entry — the bundle landed with 0 augments. Same @VAR@ resolution as items.
  //
  // Load the tactics.tools tier override (if present) — the only public
  // ground-truth for Silver/Gold/Prismatic (CDragon has no tier field; the
  // icon-suffix is unreliable for Plus/PlusPlus variants). Run
  // `scripts/refresh-augment-tiers.mjs` before this to (re)build the file.
  let tierOverride = {};
  try {
    const path = `public/tft-augment-tiers-${active.number}.json`;
    if (existsSync(path)) {
      tierOverride = JSON.parse(readFileSync(path, 'utf8')).tiers || {};
      console.log(`       tier-override: ${Object.keys(tierOverride).length} augments pinned by tactics.tools`);
    } else {
      console.warn(`       WARN: ${path} missing — tier resolution will fall back to heuristics`);
    }
  } catch (e) { console.warn(`       WARN: tier-override read failed: ${e.message}`); }
  // Ersatzquelle: MetaTFTs `rarity` (stimmt bei allen 345 gemeinsamen Augments mit
  // tactics.tools ueberein, Set 19). Die tactics.tools-Datei gewinnt, wenn es sie gibt.
  // tactics.tools-`rank` aus data<N> fuellt, was die Datei nicht kennt (neue Kennungen
  // bekommen ihre Datei-Stufe erst im naechsten Lauf). Die Datei gewinnt: `rank` weicht in
  // Einzelfaellen ab (Set 19: DA_TonsOfStatsI 2 statt 3), und verify prueft gegen sie.
  const ttRanks = evidence?.augmentsOk
    ? ttTiers(evidence, [...(active.augments || []).map(a => typeof a === 'string' ? a : a?.apiName).filter(Boolean), ...(fallback?.augments?.keys() ?? [])])
    : {};
  if (useFallback || Object.keys(ttRanks).length) {
    tierOverride = { ...(useFallback ? fallback.augmentTiers : {}), ...ttRanks, ...tierOverride };
  }

  // Augment icons come straight from CDragon (Riot's own artwork). We tried
  // tactics.tools' tier-tagged CDN as an overlay (2026-06-10) — turned out
  // their image files recycle across augments (ForgeAFriend1.png is byte-
  // identical to ConstructACompanion2.png) and across +/++ variants, so it
  // wasn't a reliable upgrade. MetaTFT's `cdn/augments/<tier>/<name>.png`
  // route returns a 200 placeholder PNG for everything. No public source
  // ships truly tier-specific artwork for every TFT augment — Riot itself
  // only renders one icon file per family. We use what Riot ships.
  // Ausnahme seit 2026-10-15 (User, F3c): wo Riot nur den Platzhalter
  // `missing-t<n>` liefert (Set 18: 45 Augments, alle Trait-Augments), kommt
  // das Bild von tactics.tools — geprueft auf webp und ohne gleiche Bilder
  // ueber Augment-Familien hinweg (applyAugmentIconOverrides weiter unten).

  const augments = {};
  const itemsByName = new Map(items ? [] : []); // built below from cd.items
  for (const it of itemSource) {
    if (it.apiName) itemsByName.set(it.apiName, it);
  }
  // Augments der Ersatzquelle stehen NICHT in items{} (die App erkennt Augments dort
  // am CDragon-Bildordner, companion-api.ts isAugmentEntry), nur hier.
  for (const a of fallback?.augments?.values() ?? []) itemsByName.set(a.apiName, a);
  for (const augName of active.augments || []) {
    const apiName = typeof augName === 'string' ? augName : augName?.apiName;
    if (!apiName) continue;
    const a = itemsByName.get(apiName);
    if (!a) continue;
    const i18n = buildAugmentI18n(apiName, localeItems);
    const en = i18n.en || { name: apiName, desc: '' };
    augments[apiName] = {
      name: en.name,
      icon: normalizeIconPath(a.icon || ''),
      desc: en.desc,
      tier: deriveAugmentTier(apiName, a.name || '', a.icon || '', tierOverride),
      // Riots eigene Zuordnung Augment -> Trait (Set 18: 19 Trait-Augments,
      // z. B. Beast Within -> DA_Primal18). Die Comp-Seite zeigt damit die
      // Augments der aktiven Traits in einer eigenen Zeile (compTraitAugments).
      // Nur wenn befuellt, damit das Bundle nicht um 570 leere Listen waechst.
      ...(Array.isArray(a.associatedTraits) && a.associatedTraits.length > 0
        ? { traits: a.associatedTraits.filter(t => typeof t === 'string') }
        : {}),
      i18n,
    };
  }

  // Chibis (TFT-only premium companions) — all rarities (kMythic/kLegendary/kPrestige)
  // are kept because the bundle stays small (~120 entries × ~150B) and the frontend
  // filters by TFTRarity for the hero rotation.
  const chibis = {};
  for (const c of companions || []) {
    if (c.companionType !== 'kChibi') continue;
    if (!c.contentId) continue;
    chibis[c.contentId] = {
      name: c.name || '',
      icon: normalizeCompanionIcon(c.loadoutsIcon),
      species: c.speciesName || '',
      rarity: c.TFTRarity || 'kStandard', // kMythic / kLegendary / kPrestige
      itemId: c.itemId ?? 0,
    };
  }

  // Tacticians (Little Legends) — TFTOnly flag is barely used in CD data, so we
  // instead filter on TFTRarity in {kMythic, kLegendary} to get the iconic skins
  // (≈400 entries). Lower rarities (Standard) bloat the bundle and have less
  // visual appeal. Per-tier duplicates (level 1/2/3 evolutions) are kept — the
  // frontend can dedupe by speciesName if it shows them in a list.
  const tacticians = {};
  for (const c of companions || []) {
    if (c.companionType !== 'kLittleLegend') continue;
    if (c.TFTRarity !== 'kMythic' && c.TFTRarity !== 'kLegendary') continue;
    if (!c.contentId) continue;
    tacticians[c.contentId] = {
      name: c.name || '',
      icon: normalizeCompanionIcon(c.loadoutsIcon),
      species: c.speciesName || '',
      rarity: c.TFTRarity,
      itemId: c.itemId ?? 0,
    };
  }
  // Katalog nicht erreichbar (nur mit Ersatzquelle erlaubt, siehe oben): letzter Stand.
  if (!companions) {
    Object.assign(chibis, lastBundle?.chibis || {});
    Object.assign(tacticians, lastBundle?.tacticians || {});
  }

  // Active items: Riot's setData[N].items is the pool that *could* drop in
  // Set N, but Riot ships it permissively — universal artifacts that haven't
  // seen a single play in 30 days across 9 regions are still listed. We pin
  // the whitelist against the actual DB aggregates so retired items don't
  // pollute the builder palette:
  //
  //   - set-specific IDs (TFT{N}_*)         optimistic, kept (might be new/rare)
  //   - TFT5_Item_*Radiant                  CD's legacy canonical IDs for
  //                                         classic radiants, kept as a family
  //   - everything else (TFT_Item_*, etc.)  must be observed in any
  //                                         public/tft-stats-{region}.json
  //                                         byItem map for the current set
  //
  // First-run safety: if no snapshots exist on disk we fall back to Riot's
  // raw list — better permissive than wiping the builder.
  const playedIds = collectPlayedIds(active.number);
  // Das Namens-Praefix des Sets wird ausgezaehlt, nicht aus der Set-Nummer
  // gebaut: Set 18 heisst nicht `TFT18_`, sondern `DA_` (gemessen am
  // 2026-09-08 ueber die Merkmale beider Bundles: Set 17 = 43x TFT17_, Set 18
  // = 36x DA_, jeweils eindeutig). Mit dem Literal traf der Filter unten
  // keinen einzigen Set-18-Gegenstand; uebrig blieben nur die, die schon in
  // einer Statistikdatei standen — bei einem frischen Set also fast nichts.
  const setNPrefix = derivedSetPrefix(traits);
  const rawActive = (active.items || []).filter(x => typeof x === 'string');
  const legacyActiveItems = () => Array.from(new Set(rawActive.filter(id => {
    // Leeres Praefix heisst "nicht ableitbar" — dann traegt hier nichts,
    // sonst wuerde startsWith("") die ganze Rohliste durchwinken.
    if (setNPrefix && id.startsWith(setNPrefix)) return true;
    if (/^TFT5_Item_.+Radiant$/i.test(id)) return true;
    if (id === 'TFT_Item_RadiantVirtue') return true;
    if (playedIds.size === 0) return true;
    return playedIds.has(id);
  }))).sort();
  // Mit tactics.tools-Beleg (seit 02.12.2026, tft-tt-whitelist.mjs): aktiv ist, was
  // tactics.tools fuehrt, was gespielt wurde, eine Mechanik-Ausnahme des Sets oder ein
  // Item-Alias. Ersetzt die Regel oben, die ohne Spieldaten alles durchliess (Set 19:
  // Sniper's Focus aktiv, 5 Verbrauchsgegenstaende fehlten). Deckt tactics.tools die
  // letzte Liste desselben Sets nicht zu 90 %, bleibt die letzte Liste.
  const prevItems = lastBundle?.set === active.number ? (lastBundle.active?.items || []) : [];
  const itemCover = evidence?.itemsOk ? coversPrevious(evidence.items, prevItems) : null;
  let activeItems;
  if (itemCover?.ok) {
    activeItems = activeItemsByEvidence({
      rawActive, items, evidence, played: playedIds,
      exceptions: MECHANIC_ITEMS_BY_SET[active.number] ?? [],
      aliases: Object.keys(ITEM_ALIASES),
    });
    console.log(`       item-pool: ${activeItems.length} aktiv (tactics.tools-Beleg, Deckung ${(itemCover.share * 100).toFixed(1)} %)`);
  } else if (evidence && prevItems.length) {
    activeItems = prevItems.filter(id => items[id]).sort();
    console.warn(`       WARN item-pool: tactics.tools zu duenn (${evidence.items.size} Items${itemCover ? `, Deckung ${(itemCover.share * 100).toFixed(1)} %` : ''}) — letzte Liste (${activeItems.length}) bleibt`);
  } else {
    activeItems = legacyActiveItems();
    // Item-Aliase (siehe oben) stehen nicht in Riots Rohliste, werden aber gespielt.
    for (const alias of Object.keys(ITEM_ALIASES)) {
      if (items[alias] && !activeItems.includes(alias)) activeItems.push(alias);
    }
    activeItems.sort();
  }

  // Namen je Sprache (scripts/lib/tft-localized-names.mjs). Vorheriges Bundle nur
  // bei gleichem Set: faellt eine Sprachdatei aus, bleiben seine Namen stehen.
  let previousBundle = null;
  try {
    const prev = JSON.parse(readFileSync(`public/tft-assets-${active.number}.json`, 'utf8'));
    if (prev?.set === active.number) previousBundle = prev;
  } catch { /* Erstlauf eines Sets: kein Vorgaenger */ }
  // Namen fuer Mechanik-Items, die keine Quelle des Sets fuehrt (tft-tt-whitelist.mjs).
  for (const [id, byLang] of Object.entries(MECHANIC_ITEM_NAMES)) {
    if (!activeItems.includes(id)) continue;
    for (const [lang, name] of Object.entries(byLang)) {
      const m = localeItems[lang];
      if (m && !m.get(id)?.name) m.set(id, { ...(m.get(id) || {}), apiName: id, name });
    }
  }
  const nameStats = applyLocalizedNames({
    items, activeItems, champions, traits, itemAliases: ITEM_ALIASES,
    localeItems, localeSets, mutator: active.mutator, previous: previousBundle, stripHtml,
  });
  for (const [lang, n] of Object.entries(nameStats)) {
    console.log(`       namen ${lang}: items ${n.items}, units ${n.champions}, synergien ${n.traits}, texte ${n.descs}${n.fromPrevious ? ' (Sprachdatei fehlt, vorheriges Bundle)' : ''}`);
  }


  // Augments-Whitelist: `setData[N].augments` is Riot's authoritative pool of
  // augments that can drop in this set — incl. carry-overs from older sets
  // (TFT10_Augment_*, TFT11_Augment_*…) that they re-enabled. We surface that
  // full list to the /tft/augments wiki page, with two exclusions:
  //   - God-Augments (`*GodAugment*`)  → Set-17-Mechanik, gehoert nicht in die
  //                                       Augment-Liste. Ab Set 18 ein No-Op.
  //   - Sub-variant boons              → ditto
  // Stats-aggregator (DB) intentionally doesn't ship augment counts (Riot
  // restriction), so we can't cross-check played-IDs like we do for items.
  // First-run safety not needed here — the bundle is `setData`, always populated.
  const rawAugments = (active.augments || [])
    .map(a => typeof a === 'string' ? a : a?.apiName)
    .filter(Boolean);
  let activeAugments = Array.from(new Set(rawAugments.filter(id => !/GodAugment/i.test(id)))).sort();

  // Gegenprobe gegen tactics.tools, weil `setData[N].augments` bei einem
  // frischen Set nicht verlaesslich ist. Gemessen am 2026-08-26 gegen
  // cdragon/tft/en_us.json: TFTSet18 fuehrt 596 Augments bei 19 Champions,
  // waehrend Set 17 bei 273, Set 16 bei 275 und Set 14 bei 358 liegt. Der
  // Champion-Wert ist nachweislich kaputt (siehe der Rohquellen-Fallback in
  // [3.5/4]) — die Augment-Liste desselben Blobs ist es ebenso.
  //
  // Folge ohne Filter: 161 der 596 Augments haben keinen tactics.tools-Tier
  // und fallen auf die Icon-Heuristik zurueck, also erfundene Tiers auf der
  // Wiki-Seite. Coverage 73.0 % statt der 98.8 %, die Set 17 hatte.
  //
  // Regel: behalten wird, was tactics.tools kennt ODER was das Praefix des
  // aktiven Sets traegt (Set 17 -> `TFT17_`, Set 18 -> `DA_`). Das Praefix
  // kommt aus den Traits des Sets, nicht aus einem Literal — gemessen:
  // Set 17 = 43x `TFT17`, Set 18 = 36x `DA`, jeweils eindeutig.
  //
  // Der Filter greift nur, wenn die Override-Datei plausibel gross ist.
  // Faellt tactics.tools aus, bleibt Riots voller Pool stehen (schlechtere
  // Tiers, aber keine still verschwundenen Augments).
  //
  // Seit 02.12.2026 (Set 19, tft-tt-whitelist.mjs): mit tactics.tools-Beleg zaehlt nur
  // noch, was data<N> mit mindestens einer Runde fuehrt, plus Kopien davon (aliasOf).
  // Die Regel darunter liess Set-18-Reste durch: Set 18 und 19 heissen beide `DA_`, und
  // MetaTFTs Seltenheit gab jedem Augment eine Stufe.
  const OVERRIDE_MIN = 150;
  const overrideCount = Object.keys(tierOverride).length;
  const prevAug = lastBundle?.set === active.number
    ? (lastBundle.active?.augments || []).filter(id => !lastBundle.augments?.[id]?.aliasOf)
    : [];
  const augCover = evidence?.augmentsOk ? coversPrevious(new Set(evidence.augments.keys()), prevAug) : null;
  let aliasCount = null;
  if (augCover?.ok) {
    aliasCount = markAugmentAliases(augments, id => evidence.augments.has(id.toLowerCase()), { pairBySuffix: true });
    const keep = filterAugmentsByEvidence(activeAugments, augments, evidence);
    console.log(`       augment-pool: ${activeAugments.length} -> ${keep.length} (tactics.tools-Beleg, Deckung ${(augCover.share * 100).toFixed(1)} %, ${activeAugments.length - keep.length} ohne Beleg verworfen)`);
    activeAugments = keep;
  } else if (evidence && prevAug.length) {
    const keep = (lastBundle.active?.augments || []).filter(id => augments[id]);
    for (const id of keep) { const src = lastBundle.augments?.[id]?.aliasOf; if (src && augments[src]) augments[id].aliasOf = src; }
    aliasCount = keep.filter(id => augments[id].aliasOf).length;
    console.warn(`       WARN augment-pool: tactics.tools zu duenn (${evidence.augments.size} Augments${augCover ? `, Deckung ${(augCover.share * 100).toFixed(1)} %` : ''}) — letzte Liste (${keep.length}) bleibt`);
    activeAugments = keep;
  } else if (overrideCount >= OVERRIDE_MIN) {
    const setPrefix = derivedSetPrefix(traits);
    const keep = activeAugments.filter(id => tierOverride[id] != null || (setPrefix && id.startsWith(setPrefix)));
    const dropped = activeAugments.length - keep.length;
    console.log(`       augment-pool: ${activeAugments.length} -> ${keep.length} (Praefix "${setPrefix}", ${dropped} ohne tactics.tools-Beleg verworfen)`);
    activeAugments = keep;
  } else {
    console.warn(`       WARN: nur ${overrideCount} Augments von tactics.tools gepinnt (<${OVERRIDE_MIN}) — Pool-Gegenprobe uebersprungen, Riots volle Liste bleibt stehen`);
  }
  if (aliasCount === null) aliasCount = markAugmentAliases(augments, derivedSetPrefix(traits));
  console.log(`       augment-aliases: ${aliasCount} alte Kennungen als Kopie markiert (aliasOf)`);
  // Riot zuerst (User 17.12.2026): Augment-Namen und -Texte aus Riot Data Dragon, Neu und
  // Abgeschaltet aus Riots Notes (scripts/lib/tft-riot-augments.mjs). Texte nur im
  // Ersatzquellen-Modus: im CDragon-Modus stammen sie schon aus Riots Spieldateien samt
  // Notes-Korrektur, und Data Dragon hinkt dort bis zu 2 Tage nach. Nach der
  // Alias-Markierung, weil Kopien ihren Riot-Text an den Haupteintrag geben.
  // Notschalter TFT_AUGMENTS_RIOT=0.
  let riotAug = null;
  let ddragonAugments = previousBundle?.ddragonAugments ?? null;
  if (AUGMENTS_RIOT && useFallback) {
    riotAug = await loadRiotAugments({ fetchJSON: fetchJSONRaw, previousVersion: ddragonAugments });
    const gate = riotAug.byLang.en ? riotSetGate(riotAug.byLang.en, active.number, activeAugments.filter(id => !augments[id]?.aliasOf)) : null;
    if (riotAug.missing.length || !gate?.ok) {
      // Ausfall oder anderes Set: nur die Riot-Ebene faellt aus, die Riot-Texte des letzten
      // Bundles bleiben. Version nur weiterschalten, wenn alles geladen war (sonst neuer Versuch).
      if (!riotAug.missing.length) ddragonAugments = riotAug.version;
      const carried = carryRiotTexts(augments, previousBundle);
      console.warn(`       WARN riot-augments: Data Dragon ${riotAug.version ?? '?'} ${riotAug.missing.length ? `unvollstaendig (${riotAug.error})` : `passt nicht zu Set ${active.number} (${gate.reason})`} — ${carried} Riot-Texte aus dem letzten Bundle`);
      riotAug = null;
    } else {
      ddragonAugments = riotAug.version;
    }
  }
  const otherNames = new Set([...Object.values(items), ...Object.values(champions), ...Object.values(traits)].map(x => nameKey(x?.name)).filter(Boolean));
  const notesAug = augmentStatusFromNotes({
    status: noteStatus, changes, augments, riotEn: riotAug?.byLang.en ?? {},
    // Gleichnamige Items/Units: nur Zeilen unter einer Augment-Ueberschrift zaehlen.
    isAugmentLine: l => /augment/i.test(l.section || '') || !otherNames.has(nameKey(l.entity)),
  });
  if (riotAug) {
    const r = applyRiotAugments(augments, riotAug.byLang, { renames: notesAug.renames });
    console.log(`       riot-augments: Data Dragon ${riotAug.version}, ${r.applied.length} Augments mit Riots Namen und Texten (${Object.keys(riotAug.byLang).join('/')})`);
    for (const c of r.collisions) console.log(`       Befund riot-augments: ${c.id} heisst bei uns „${c.ours}“, bei Riot „${c.riot}“${c.via ? ` (ueber ${c.via})` : ''} — unser Eintrag bleibt`);
  }
  if (AUGMENTS_RIOT) {
    // Neu: Riots Notes „New Augments“; im Ersatzmodus auch Riots Kennungen mit Set-Kennzeichen
    // (bei Ausfall die aus dem letzten Bundle). Nur aus unserem Pool, nie Kopien.
    const tagged = riotAug
      ? Object.keys(riotAug.byLang.en).filter(id => setTagged(id, active.number))
      : (previousBundle?.active?.augments || []).filter(id => previousBundle.augments?.[id]?.riotText && setTagged(id, active.number));
    const pool = riotAugmentPool(activeAugments, augments, { add: [...notesAug.newIds, ...(useFallback ? tagged : [])], disabled: notesAug.disabled });
    activeAugments = pool.active;
    for (const [id, d] of notesAug.disabled) if (augments[id]) augments[id].disabled = d;
    console.log(`       augment-pool Riot: +${pool.added.length} neu (${pool.added.join(', ') || '—'}), -${pool.removed.length} abgeschaltet (${pool.removed.join(', ') || '—'})`);
    if (pool.skipped.length) console.warn(`       WARN augment-pool Riot: ${pool.skipped.length} neue Augments auf einmal — nicht aufgenommen: ${pool.skipped.slice(0, 12).join(', ')}`);
  }

  // Ganze Saetze nach Riots Notes (SENTENCE_CORRECTIONS, z. B. Crest & Crown 19.2), vor den
  // Zahlen: je Sprache nur, wenn unser Satz genau der alte ist. Nach der Riot-Ebene: fuehrt
  // Data Dragon den Satz schon, meldet die Tabelle „already“ (Eintrag dann loeschen).
  let sentenceFixed = 0;
  for (const entry of SENTENCE_CORRECTIONS) {
    const target = augments[entry.id];
    if (!target) { console.warn(`       WARN Saetze: ${entry.id} fehlt im Bundle`); continue; }
    const byLang = Object.fromEntries(Object.entries(target.i18n ?? {}).map(([lang, loc]) => [lang, loc?.desc]));
    const r = correctLangSentences(byLang, entry, livePatch);
    const off = Object.entries(r.langs).filter(([, st]) => st !== 'applied').map(([lang, st]) => `${lang} ${st}`);
    if (r.status === 'expired') console.warn(`       WARN Saetze: ${entry.id} abgelaufen — Eintrag loeschen`);
    else if (off.length) console.warn(`       WARN Saetze: ${entry.id} ${off.join(', ')}${r.status === 'already' ? ' — Quelle hat nachgezogen, Eintrag loeschen' : ''}`);
    if (r.status !== 'applied') continue;
    sentenceFixed++;
    for (const [lang, text] of Object.entries(r.byLang)) if (target.i18n[lang]) target.i18n[lang] = { ...target.i18n[lang], desc: text };
    target.desc = target.i18n.en?.desc ?? target.desc;
  }
  console.log(`       Patch ${livePatch}: ${sentenceFixed} Augment-Saetze nach Riots Notes`);

  // Einzelne Zahlen aus Riots Notes (Haupt- und Mid-Patch) automatisch, nur wenn eindeutig
  // (tft-notes-autofix.mjs, Notschalter TFT_NOTES_AUTOFIX=0). Synergien und aktive Augments;
  // Units und Items schreiben refresh-unit-info.mjs und refresh-item-texts.mjs. Danach die
  // Tabelle von Hand, die fuer schon Uebernommenes „already“ meldet.
  const autofix = autofixFromNotes({
    catalog: notesCatalog({ champions, traits, items, activeItems, augments, activeAugments }),
    things: [...traitThings(traits), ...augmentThings(augments, activeAugments)],
    changes,
    publishByPatch: datedNotes.publishByPatch,
    set: active.number,
    currentSet: setMeta.currentSet?.number ?? setMeta.setNumber,
  });
  printAutofix(autofix);
  assertAutofixOk(autofix);
  applyAutofixUpdates(autofix.updates, { traits, augments });

  // Zahlen nach Riots Notes, die die Textquelle noch nicht fuehrt (tft-value-corrections.mjs,
  // TEXT_CORRECTIONS). Augments: desc + i18n, Synergien: desc + descs — immer alle Sprachen.
  let textFixed = 0;
  let textCovered = 0;
  for (const entry of TEXT_CORRECTIONS.filter(e => e.kind === 'augment' || e.kind === 'trait')) {
    const target = entry.kind === 'augment' ? augments[entry.id] : traits[entry.id];
    if (!target) { console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, 'no-entry')}`); continue; }
    const byLang = entry.kind === 'augment'
      ? Object.fromEntries(Object.entries(target.i18n ?? {}).map(([lang, loc]) => [lang, loc?.desc]))
      : { en: target.desc, ...(target.descs ?? {}) };
    const r = correctLangTexts(byLang, entry, livePatch);
    if (r.status === 'already' && autofixCovers(autofix.updates, entry)) { textCovered++; continue; }
    if (r.status !== 'applied') { console.warn(`       WARN Tabelle: ${textCorrectionNote(entry, r.status, r.lang)}`); continue; }
    textFixed++;
    if (entry.kind === 'augment') {
      for (const [lang, text] of Object.entries(r.byLang)) if (target.i18n[lang]) target.i18n[lang] = { ...target.i18n[lang], desc: text };
      target.desc = target.i18n.en?.desc ?? target.desc;
    } else {
      const { en, ...rest } = r.byLang;
      target.desc = en;
      if (target.descs) for (const [lang, text] of Object.entries(rest)) target.descs[lang] = text;
    }
  }
  console.log(`       Patch ${livePatch}: ${textFixed} Augment- und Synergie-Zahlen nach Riots Notes`);
  printCovered(textCovered);
  // Stille Luecken sichtbar machen (30.12.2026: „Gain random Emblems and gold“).
  const shownIds = new Set([...activeItems, ...activeAugments]);
  const lostValues = itemSource.filter(it => shownIds.has(it.apiName))
    .map(it => [it.apiName, unresolvedVars(it.desc, it.effects)]).filter(([, names]) => names.length);
  if (lostValues.length) console.warn(`       WARN Texte: ${lostValues.length} aktive Eintraege mit Platzhalter ohne Zahl: ${lostValues.slice(0, 12).map(([id, names]) => `${id} (${names.join(', ')})`).join(', ')}`);
  // CommunityDragon fuehrt Augments auch als Items: dieselbe Kennung, derselbe Text.
  console.log(`       riot-augments: ${syncAugmentItems(items, augments, activeItems)} Item-Kopien an den Augment-Text angeglichen`);

  // Eigene Bilder fuer Augments, die bei CDragon nur den Platzhalter haben
  // (scripts/lib/tft-augment-icons.mjs). Geladen wird nur mit --augment-icons
  // (Wochenlauf, der den Ordner mit eincheckt) und nur, was noch fehlt;
  // uebernommen wird immer, was schon unter public/tft-extra/ liegt.
  if (process.argv.includes('--augment-icons')) {
    try { await fetchMissingAugmentIcons(augments, active.number); }
    catch (e) { console.warn(`       WARN: augment-icons: ${e.message}`); }
  }
  console.log(`       augment-icons: ${applyAugmentIconOverrides(augments, active.number)} Platzhalter durch eigene Bilder ersetzt`);
  // Neue Kennungen ohne Bild (Set 19: kein Bildserver kennt die 16 aus tactics.tools):
  // Bild der alten Kennung derselben Augments, sonst der Familien-Basis.
  if (evidence) {
    const filled = fillAugmentIconsFromFamily(augments, activeAugments, icon => !needsOwnIcon(icon));
    if (filled) console.log(`       augment-icons: ${filled} neue Kennungen mit dem Bild ihrer Familie`);
  }
  // Quest-Stufen: Prismatisch-Stufen, die es nur ueber ein Quest-Augment gibt (Set 19:
  // Heartsteel, Pentakill, True Damage, K/DA, Ionic Spark). Riot Data Dragon zuerst,
  // Rueckfall Augment-Text des Bundles; findet keiner etwas, die Quest-Synergien des
  // letzten Bundles desselben Sets (sonst kippen sie still auf Prismatisch).
  let questSource = null;
  if (TRAIT_TIERS_RIOT) {
    // Derselbe Data-Dragon-Stand wie die Augment-Texte, sonst ein eigener Abruf (CDragon-Modus).
    let ddAugments = riotAug?.byLang.en ?? null;
    if (!ddAugments) try {
      const v = (await fetchJSONRaw('https://ddragon.leagueoflegends.com/api/versions.json'))?.[0];
      if (typeof v !== 'string' || !/^\d+(\.\d+)*$/.test(v)) throw new Error(`unerwartete Version ${JSON.stringify(v)}`);
      ddAugments = (await fetchJSONRaw(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/tft-augments.json`))?.data ?? null;
      if (!ddAugments) throw new Error('ohne data');
    } catch (e) { console.warn(`       WARN quest-stufen: Riot Data Dragon nicht lesbar (${e.message}) — Augment-Text des Bundles`); }
    let questIds = questTraitIds(augments, ddAugments);
    questSource = questIds.size ? ([...questIds.values()].every(s => s === 'riot') ? 'riot-ddragon' : 'bundle-text') : null;
    if (!questIds.size && previousBundle) {
      const prev = Object.entries(previousBundle.traits || {}).filter(([, tr]) => (tr?.tiers || []).some(x => x.quest)).map(([id]) => id);
      if (prev.length) { questIds = new Map(prev.map(id => [id, 'previous'])); questSource = 'previous'; console.warn(`       WARN quest-stufen: kein Quest-Augment gefunden — ${prev.length} Synergien aus dem letzten Bundle`); }
    }
    const q = markQuestTiers(traits, questIds);
    for (const id of q.withoutTier) console.warn(`       WARN quest-stufen: ${id} hat ein Quest-Augment, aber keine Prismatisch-Stufe`);
    console.log(`       quest-stufen: ${q.marked} Stufen in ${questIds.size} Synergien (${questSource ?? 'keine'})`);
  }
  console.log(`       items: ${Object.keys(items).length}  active.items: ${activeItems.length}  champions: ${Object.keys(champions).length}  traits: ${Object.keys(traits).length}  augments: ${Object.keys(augments).length}  active.augments: ${activeAugments.length}  chibis: ${Object.keys(chibis).length}  tacticians: ${Object.keys(tacticians).length}`);

  // Ersatzquelle: MetaTFTs `code` (Set-18-Gegenprobe: 76/76 gleich CDragons Teamplanner).
  const plannerCodes = useFallback
    ? Object.fromEntries(Object.entries(fallback.plannerCodes).filter(([id]) => champions[id]))
    : buildPlannerCodes(teamplanner, active.number, champions);
  if (Object.keys(plannerCodes).length < PLANNER_MIN) {
    // Harter Abbruch statt Payload ohne den Key: der Daily-Crawl faehrt diesen
    // Schritt mit continue-on-error, ein stilles Bundle ohne plannerCodes wuerde
    // das committete gute Bundle ueberschreiben und den Plan-Ahead-Button
    // wortlos abschalten (.github/workflows/tft-daily-crawl.yml).
    console.error(`FATAL: nur ${Object.keys(plannerCodes).length} Team-Planner-Codes fuer Set ${active.number} (<${PLANNER_MIN}) — Bundle NICHT geschrieben.`);
    process.exit(1);
  }
  console.log(`       plannerCodes: ${Object.keys(plannerCodes).length}`);

  console.log('[4/4] Write public/tft-assets.json + per-set archive');
  const payload = {
    set: active.number,
    // public/tft-set.json ist der gegatete Source-of-Truth fuer Nummer UND
    // Namen; CDragons active.name ist bei einem frischen Set ein Platzhalter.
    setName: gatedSetName(active) || active.name,
    mutator: active.mutator,
    fetchedAt: new Date().toISOString(),
    source: useFallback
      ? `MetaTFT (data.metatft.com/lookups, ${fallback.release}) + tactics.tools (Texte, Unlocks) — CommunityDragon fuehrt Set ${active.number} nicht`
      : 'CommunityDragon (cdragon/tft/en_us.json + companions.json)',
    // Woher Units/Synergien/Items stammen. Wechselt sie im selben Set, vergleicht
    // check-tft-bundle-shrink.mjs die Zahlen nicht (andere Kennungs-Menge).
    sourceKind: useFallback ? 'metatft' : 'cdragon',
    ...(questSource ? { questSource } : {}),
    ...(useFallback ? { fallbackRelease: fallback.release, fallbackGenerated: fallback.generated } : {}),
    cdragonVersion,
    sourceStamp,
    notesHash,
    // Data-Dragon-Stand der Augment-Texte (Ausloeser „Riot Data Dragon neu“, tft-data-freshness.mjs).
    ...(useFallback && ddragonAugments ? { ddragonAugments } : {}),
    // Was gegenueber CDragon korrigiert wurde. Faellt der Testserver aus, liest der
    // naechste Lauf die Notes-Eintraege als Ersatz (pbeFromCorrections) — Format halten.
    corrections,
    iconBase: 'https://raw.communitydragon.org/latest/game/',
    companionsIconBase: 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/',
    items,
    champions,
    traits,
    augments,
    chibis,
    tacticians,
    active: {
      items: activeItems,
      augments: activeAugments,
    },
    plannerCodes,
  };
  // Single 'live' file the frontend always reads + a per-set archive so we
  // can roll back if CD breaks. Old archives stay for diff/history.
  // Nur bei echter Aenderung, jeder Commit ist ein Deploy (write-if-changed.mjs).
  const wroteLive = writeJsonIfChanged('public/tft-assets.json', payload);
  const wroteSet = writeJsonIfChanged(`public/tft-assets-${active.number}.json`, payload);
  console.log(`       -> public/tft-assets.json (set ${active.number}) ${wroteLive || wroteSet ? 'geschrieben' : 'unveraendert'}`);
}

// Untergrenze fuer die Plausibilitaet des Teamplanner-Blocks. Set 18 liefert 65
// Eintraege; alles unter 40 heisst, CDragon hat den Block umgebaut oder das Set
// noch nicht gefuellt — dann ist ein Abbruch besser als ein halbes Bundle.
const PLANNER_MIN = 40;

// Aus einem CDragon-Asset-Pfad den Character-Ordner ziehen:
// ".../Characters/TFT18_Lux/Skins/..." -> "tft18_lux". Der Ordner ist der
// einzige Anker, der die Lux-Elementarformen (DA_18_Lux_Fae, DA_Lux18_Blossom,
// ...) mit ihrer Basis-Unit verbindet — ueber den apiName haben sie keinen
// gemeinsamen Praefix, und ueber den Anzeigenamen auch nicht ("Lux (Fae)").
function characterFolder(path) {
  const m = /characters\/([^/]+)\//i.exec(String(path || ''));
  return m ? m[1].toLowerCase() : null;
}

// apiName -> 3-stellige Hex-Ziffer fuer den in-game Team-Planner-Code.
// Direkter Treffer per character_id; Formen/Varianten ohne eigenen
// Teamplanner-Eintrag erben den Code ihrer Basis-Unit ueber den
// Character-Ordner. Units ohne Zuordnung (Neutral-Monster, Armory-Keys,
// Legacy-Reste aus alten Sets) bleiben bewusst draussen — sie sind ingame
// nicht planbar.
function buildPlannerCodes(teamplanner, setNumber, champions) {
  const entries = teamplanner?.[`TFTSet${setNumber}`];
  if (!Array.isArray(entries) || entries.length === 0) return {};
  const byId = new Map();
  const byFolder = new Map();
  for (const e of entries) {
    const code = e?.team_planner_code;
    if (typeof code !== 'number' || !Number.isFinite(code)) continue;
    if (e.character_id) byId.set(e.character_id, code);
    const folder = characterFolder(e.squareIconPath) || characterFolder(e.path);
    if (folder && !byFolder.has(folder)) byFolder.set(folder, code);
  }
  const out = {};
  let aliased = 0;
  for (const [apiName, champ] of Object.entries(champions)) {
    let code = byId.get(apiName);
    if (code == null) {
      const folder = characterFolder(champ?.icon) || characterFolder(champ?.tile);
      if (folder) { code = byFolder.get(folder); if (code != null) aliased++; }
    }
    if (code != null) out[apiName] = code.toString(16);
  }
  if (aliased) console.log(`       plannerCodes: ${aliased} Varianten ueber den Character-Ordner auf ihre Basis-Unit gemappt`);
  return out;
}

function stripHtml(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

// Build per-locale {name, desc} pairs for each augment. The English entry
// doubles as the default — same heuristic as before to handle sub-augments
// where desc==undefined or desc==name (e.g. Quest picks). For each non-EN
// locale we use the localised name/desc with the same effects-map (the
// @placeholders are language-agnostic numeric refs).
// `localeItems` = { <code>: Map<apiName, cdItem> } wie in main() geladen.
export function buildAugmentI18n(apiName, localeItems) {
  const out = {};
  for (const loc of LOCALES) {
    const it = localeItems[loc.code]?.get(apiName);
    if (!it) continue;
    const nameDup = it.name && it.desc && it.name.trim() === it.desc.trim();
    const hasSeparateDesc = !!(it.desc && it.desc.trim()) && !nameDup;
    const nameIsTitle = it.name && it.name.length < 60 && !/[@.]/.test(it.name);
    let displayName, sourceDesc;
    if (hasSeparateDesc && nameIsTitle) {
      displayName = it.name;
      sourceDesc = it.desc;
    } else {
      // For "title is the long sentence" cases we keep the synthetic suffix
      // title (en-only — every locale would otherwise get the same suffix
      // and the user would see English titles on a translated page). Falling
      // back to the suffix is fine because it's a stable game term.
      displayName = (apiName.split('_').pop() || apiName).replace(/([a-z])([A-Z])/g, '$1 $2');
      sourceDesc = it.name || '';
    }
    out[loc.code] = {
      name: displayName,
      desc: resolveDescPlaceholders(stripHtml(sourceDesc), it.effects),
    };
  }
  return out;
}


// Riot speichert die Effektwerte neuerer Sets teils nur unter dem Hash des
// Namens: `effects: { "{c2c01596}": 20 }` fuer `@GoldInstantBasic@`. Der
// Schluessel ist FNV-1a-32 ueber den kleingeschriebenen Namen (geprueft:
// fnv('GoldInstantBasic') = c2c01596). Ohne diesen Rueckweg verliert z. B.
// DA_AdvancedLoan die Zahl ("Gain Gold." statt "Gain 20 Gold.").
// Replace CD-style @VAR@ / @VAR*100@ placeholders in a description with the
// resolved numeric value from a trait/item/augment effects map. Lookup is
// case-insensitive (CD ships mixed-case keys). Unresolved tokens are
// stripped — leaving "@Foo@" in user-facing copy reads worse than a small
// punctuation gap.
function fmtNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  if (Number.isInteger(v)) return String(v);
  const rounded = Math.round(v * 100) / 100;
  return rounded % 1 === 0 ? String(rounded) : String(rounded);
}
function valueLookup(vars) {
  const lookup = {};
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) lookup[k.toLowerCase()] = v;
  }
  return (key) => {
    const direct = lookup[key.toLowerCase()];
    return direct !== undefined ? direct : lookup[binHash(key)];
  };
}
/** Namen der Platzhalter, zu denen die Quelle keine Zahl liefert (der Satz verliert sie). */
export function unresolvedVars(desc, vars) {
  const valueOf = valueLookup(vars);
  const names = [...String(desc || '').matchAll(/@([\w.:\-+]+)(?:\*[\d.]+)?@/g)].map(m => m[1]);
  return [...new Set(names)].filter(n => !Number.isFinite(Number(valueOf(n) ?? NaN)));
}
export function resolveDescPlaceholders(desc, vars) {
  if (!desc) return desc;
  const valueOf = valueLookup(vars);
  let out = desc;
  // `+` gehoert zum Namen: die Plus-Stufen lesen eigene Werte (`@NumGold+@`).
  // Nicht auf ganze Zahlen runden: 0.015 sind 1,5 %, nicht 2 %.
  out = out.replace(/@([A-Za-z0-9_+]+)\*100@/g, (_, key) => {
    const v = valueOf(key);
    return typeof v === 'number' ? fmtNum(v * 100) : '';
  });
  out = out.replace(/@([A-Za-z0-9_+]+)@/g, (_, key) => {
    const v = valueOf(key);
    return v === undefined ? '' : fmtNum(typeof v === 'number' ? v : Number(v));
  });
  out = out.replace(/@[\w.:\-+*]+@/g, '');
  // Vor der Leerzeichen-Regel unten, sonst wird `{A.B}` zu `{A. B}` und kein Filter kennt es mehr.
  out = dropOpenPlaceholders(out);
  out = out.replace(/\s+/g, ' ')
           .replace(/\s+([,.;:])/g, '$1')
           .replace(/\(\s*\)/g, '')
           // Riot's CD source occasionally ships "...instead.Recommended" with
           // no space after a period preceding a capital letter. Insert one.
           .replace(/([.!?])([A-Z])/g, '$1 $2')
           .trim();
  return out;
}

// Tier resolution for TFT augments. CDragon doesn't ship a numeric tier
// field, and Riot's icon-path suffix (`_I/_II/_III`) is unreliable because
// it gets recycled across `Plus/PlusPlus` variants (e.g. Heroic Grab Bag++
// ships with the Gold base icon `Heroic-Grab-Bag-II.tex`). So the icon
// alone is wrong for ~33 augments per set.
//
// Ground-truth source = tactics.tools, fetched into public/tft-augment-
// tiers-{N}.json by scripts/refresh-augment-tiers.mjs (run before this).
// That covers ~95% of the set's augment pool. For unmatched augments we
// fall back to:
//
//   1. apiName suffix (`*Silver/Gold/Prismatic$`)
//   2. raw icon path tier marker `[_-](I|II|III)(\.<sub>)?\.tex$`
//   3. Default Gold (2) — middle ground, never dump unknown into Silver
//
// NOTE on the old `Plus` heuristic (removed 2026-06-10): assuming `*Plus$`
// = Gold and `*PlusPlus$` = Prismatic was wrong for many augments.
// "Lucky Gloves+" is Prismatic, "Branching Out+" is Silver, etc.
// Riot's naming convention is *not* tier-implying — only tactics.tools'
// rendered tier list is.
function deriveAugmentTier(apiName, _name, rawIcon, override) {
  if (override && override[apiName] != null) return override[apiName];
  if (typeof apiName === 'string') {
    if (/Prismatic$/i.test(apiName)) return 3;
    if (/Gold$/i.test(apiName)) return 2;
    if (/Silver$/i.test(apiName)) return 1;
  }
  if (typeof rawIcon === 'string') {
    const m = rawIcon.match(/[_-](III|II|I)(?:\.[a-z0-9_]+)?\.tex$/i);
    if (m) {
      const s = m[1].toUpperCase();
      if (s === 'III') return 3;
      if (s === 'II') return 2;
      return 1;
    }
  }
  return 2;
}

// Read every public/tft-stats-{region}.json crawl snapshot and collect the
// union of item apiNames that actually showed up in matches for the given
// set. Used by main() to pin the active.items whitelist against ground truth.
function collectPlayedIds(setNumber) {
  const played = new Set();
  let files;
  try { files = readdirSync('public'); } catch { return played; }
  for (const f of files) {
    if (!/^tft-stats-.+\.json$/i.test(f)) continue;
    try {
      const stats = JSON.parse(readFileSync(`public/${f}`, 'utf8'));
      if (stats?.set != null && stats.set !== setNumber) continue;
      for (const id of Object.keys(stats?.byItem || {})) played.add(id);
    } catch { /* skip unreadable snapshot */ }
  }
  return played;
}

// Namens-Praefix des aktiven Sets, aus den Merkmalen ausgezaehlt statt aus
// der Set-Nummer gebaut. Bis Set 17 war beides dasselbe (`TFT17_`); Set 18
// bricht die Namensform und heisst `DA_`. Gezaehlt wird der Anfang bis zum
// ersten Unterstrich; gewonnen hat er nur, wenn er mindestens die Haelfte aller
// Merkmale traegt — sonst kommt der leere String zurueck, und die Aufrufer
// filtern dann bewusst gar nicht statt auf ein geratenes Praefix.
export function derivedSetPrefix(traits) {
  const ids = Object.keys(traits || {});
  if (ids.length === 0) return '';
  const counts = new Map();
  for (const id of ids) {
    const cut = id.indexOf('_');
    if (cut <= 0) continue;
    const prefix = id.slice(0, cut + 1);
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [prefix, n] of counts) {
    if (n > bestCount) { best = prefix; bestCount = n; }
  }
  return bestCount * 2 >= ids.length ? best : '';
}

// Nur bei direktem Aufruf laufen; beim Import (gezielte Nachbearbeitung,
// Tests) bleiben die exportierten Funktionen ohne Netz- und Schreibzugriff.
// realpath auf beiden Seiten, sonst verfehlt der Vergleich den Direktaufruf
// hinter einer Verzeichnis-Verknuepfung (Workstation-Sync) und tut nichts.
function isDirectRun() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
}
if (isDirectRun()) {
  main().catch(err => {
    // fetchJSON holt nur von CommunityDragon; Riots Notes (fetchNotes) bleiben rot.
    if (err?.cdragon && isSourceDown(err)) exitSourceDown('Abruf', err);
    console.error('FAIL:', err.message);
    process.exit(1);
  });
}

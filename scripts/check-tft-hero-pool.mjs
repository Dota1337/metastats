#!/usr/bin/env node
// Waechter fuer den Bildpool der TFT-Kopfzone.
//
// Warum es ihn gibt: bis Commit A zeigte die Kopfzone Chibis und Little
// Legends -- die sind set-unabhaengig und koennen nicht leerlaufen. Seit sie
// Set-Splashes zeigt, haengt sie am laufenden Set. Bricht die Ableitung, faellt
// eine Einheit still aus dem Pool (app/lib/ddragon-splash.ts), und ein
// ddragon-403 wird erst im Browser per onError auf opacity 0 gesetzt. Beides
// merkt sonst zuerst der Nutzer.
//
// Das ist ein bewusster Spiegel der Filterlogik aus app/lib/ddragon-splash.ts
// (siehe reference_dual_module_patterns): driftet der Spiegel, faellt dieser
// Check laut aus, statt dass die Kopfzone leise leer bleibt.
//
// Seit 2026-08-22 ohne Kostenfilter — der Pool sind alle spielbaren Einheiten
// des Sets (56 statt 8). Damit werden hier 56 HEAD-Requests parallel gefahren
// statt 8; gemessen 0,7 s gegen ddragon, kein Rate-Limit. Der Check wird damit
// aber deutlich empfindlicher: nach einem Set-Bump muessen 56 URLs aufloesen,
// nicht 8. Faellt er aus, gehoert die tote Skin-Nummer in KNOWN_MISSING —
// hier UND in app/lib/ddragon-splash.ts. Dass beide Kopien gleich sind,
// prueft seit 10.12.2026 scripts/check-tft-hero-pool.test.mjs (npm test).
import { readFileSync } from 'node:fs';

// Set 18 bricht die Namenskonvention: die apiNames heissen `DA_18_LeBlanc`,
// `DA_Amumu18` oder `DA_KogMaw18_AD` statt `TFT17_Kaisa`. Das alte Muster
// traf davon keinen einzigen — gemessen am 2026-08-26 gegen ddragon: 0 von
// 91 Set-18-Einheiten aufloesbar, die Kopfzone waere leer geblieben.
//
// Drei Regeln, alle gegen Set 17 UND Set 18 nachgemessen:
//   1. Praefix `TFT<n>[b]_` ODER `DA_`, jeweils optional gefolgt von `<n>_`.
//   2. Nur das erste Segment zaehlt — ddragon-IDs enthalten nie einen
//      Unterstrich, `_AD`/`_AP`/`_Base`/`_Fae` sind Set-Varianten derselben
//      Einheit (`DA_18_MasterYi_AD` -> MasterYi).
//   3. Angehaengte Set-Nummer abschneiden (`Amumu18` -> Amumu); kein
//      ddragon-Champion endet auf einer Ziffer.
// Ergebnis: Set 17 unveraendert 56 Set-Skins, Set 18 41 statt 0.
const API_PREFIX_RE = /^(?:tft\d+b?|da)_(?:\d+_)?/i;

// ddragon schreibt ein paar IDs anders als das TFT-Bundle. Nur gemessene
// Faelle stehen hier: `DA_18_LeBlanc` -> Leblanc_5 loest auf, LeBlanc_5 nicht.
const DDRAGON_ID_ALIAS = { LeBlanc: 'Leblanc', KhaZix: 'Khazix', KaiSa: 'Kaisa', VelKoz: 'Velkoz', ChoGath: 'Chogath', BelVeth: 'Belveth' };

// Aus dem apiName die ddragon-Champion-ID ableiten. Leerstring, wenn nichts
// uebrig bleibt — der Aufrufer macht daraus `null`.
function ddragonChampionId(apiName) {
  const base = apiName.replace(API_PREFIX_RE, '').split('_')[0].replace(/\d+$/, '');
  return DDRAGON_ID_ALIAS[base] || base;
}
const SKIN_NUM_RE = /_(\d+)\.png$/;
const NON_PLAYABLE_RE = /_(enemy|pve|minion|npc)_|^tft\d+b?_(enemy|pve)/i;
const KNOWN_MISSING = new Set(['Blitzcrank_65', 'IvernMinion_27', 'Fiddlesticks_46', 'Kobuko_2', 'Alune_15']);
const MIN_POOL = 2;

// ddragon-Splash-Schluessel `<ChampionId>_<Skin>`, Skin nie 0 (Grundskin).
const SPLASH_KEY_RE = /^([A-Z][A-Za-z]*)_([1-9]\d*)$/;

// Feste Zuordnung fuer Sets ohne Skin-Nummer im Icon (Set 19 aus der
// Ersatzquelle) — dieselbe Datei, die die Seite importiert, keine Kopie.
const HERO_SPLASH_BY_SET = JSON.parse(
  readFileSync(new URL('../app/lib/tft-hero-splash.json', import.meta.url), 'utf8'),
).sets;

// Aufruf: node scripts/check-tft-hero-pool.mjs [bundle.json] [--befund] [--list]
//   --befund  fuer den Datenlauf (tft-data-refresh.yml): ein Mangel wird als
//             Zeile `BEFUND …` ausgegeben (das Befund-Issue liest sie aus
//             melder.log), Exit 0 — der Lauf bleibt gruen, nichts blockiert.
//   --list    gibt zusaetzlich jede Bild-Adresse als `URL …` aus (Gleichlauf-Test).
// Optional ein anderes Bundle (z. B. public/tft-assets-18.json) — nutzt der
// Gleichlauf-Test scripts/check-tft-hero-pool.test.mjs fuer alle Sets.
const args = process.argv.slice(2);
const BEFUND = args.includes('--befund');
const LIST = args.includes('--list');
const bundlePath = args.find(a => !a.startsWith('--')) || new URL('../public/tft-assets.json', import.meta.url);
const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
const setLabel = bundle.set ?? '?';

/** Mangel melden: im Datenlauf als Befund (Exit 0), sonst als Fehler (Exit 1). */
function fail(befund, detail) {
  if (BEFUND) {
    console.log(`BEFUND Kopfzone Set ${setLabel}: ${befund}`);
    process.exit(0);
  }
  console.error(detail);
  process.exit(1);
}

const mapped = HERO_SPLASH_BY_SET[String(bundle.set)] || {};
const pool = [];
const seen = new Set();
// Gleiche Reihenfolge wie die Seite (nach apiName), dann jedes Bild nur einmal.
const entries = Object.entries(bundle.champions || {}).sort(([a], [b]) => a.localeCompare(b));
for (const [apiName, champ] of entries) {
  if (!Array.isArray(champ.traits) || champ.traits.length === 0) continue;
  if (NON_PLAYABLE_RE.test(apiName)) continue;
  let url;
  const m = SPLASH_KEY_RE.exec(mapped[apiName] || '');
  if (m) {
    url = `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${m[1]}_${m[2]}.jpg`;
  } else {
    const championId = ddragonChampionId(apiName);
    if (!championId) continue;
    const file = String(champ.icon || '').split('/').pop() ?? '';
    const skinNum = file.match(SKIN_NUM_RE)?.[1] ?? '0';
    if (skinNum === '0') continue;
    if (KNOWN_MISSING.has(`${championId}_${skinNum}`)) continue;
    url = `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${championId}_${skinNum}.jpg`;
  }
  if (seen.has(url)) continue;
  seen.add(url);
  pool.push({ name: champ.name, url });
}

console.log(`[tft-hero-pool] ${pool.length} Einheiten im Kopfzonen-Pool (Set ${setLabel})`);
if (LIST) for (const u of pool) console.log(`URL ${u.url}`);

if (pool.length < MIN_POOL) {
  fail(
    `nur ${pool.length} Bild(er), mindestens ${MIN_POOL} noetig — die Kopfzone zeigt kein Bild. Zuordnung in app/lib/tft-hero-splash.json ergaenzen (Pruefregel steht dort).`,
    `[tft-hero-pool] FEHLER: nur ${pool.length} Einheit(en), mindestens ${MIN_POOL} noetig.\n`
    + '  Die TFT-Kopfzone rendert dann gar kein Bild. Haeufigste Ursache nach einem\n'
    + '  Set-Bump: die Skin-Nummern der neuen Einheiten loesen bei ddragon nicht auf\n'
    + '  oder das Bundle traegt keine (Ersatzquelle) — dann app/lib/tft-hero-splash.json.',
  );
}

// Erreichbarkeit nur pruefen, wenn ein Netzweg erwuenscht ist: ddragon
// antwortet auf eine nicht existierende Skin-Nummer mit 403, nicht 404.
if (process.env.SKIP_NET === '1') {
  console.log('[tft-hero-pool] Netzpruefung uebersprungen (SKIP_NET=1)');
  process.exit(0);
}

const results = await Promise.all(
  pool.map(async u => {
    try {
      const res = await fetch(u.url, { method: 'HEAD', signal: AbortSignal.timeout(15_000) });
      return { ...u, status: res.status };
    } catch (err) {
      return { ...u, status: 0, err: String(err) };
    }
  }),
);

const broken = results.filter(r => r.status !== 200);
for (const b of broken) console.error(`[tft-hero-pool] ${b.status} ${b.name} ${b.url}`);

const usable = results.length - broken.length;
if (usable < MIN_POOL) {
  fail(
    `nur ${usable} erreichbare Bild(er), mindestens ${MIN_POOL} noetig.`,
    `[tft-hero-pool] FEHLER: nur ${usable} erreichbare Bilder, mindestens ${MIN_POOL} noetig.\n`
    + '  Nicht erreichbare Skins gehoeren in KNOWN_MISSING in app/lib/ddragon-splash.ts\n'
    + '  UND hier -- sonst rendert die Kopfzone ein Loch.',
  );
}
if (broken.length > 0) {
  fail(
    `${broken.length} Bild(er) nicht erreichbar: ${broken.map(b => b.url.split('/').pop()).join(', ')}.`,
    `[tft-hero-pool] FEHLER: ${broken.length} Bild(er) nicht erreichbar (Pool waere mit ${usable} noch gross genug,\n`
    + '  aber jede tote URL ist auf mindestens einer Route ein sichtbares Loch).',
  );
}

console.log(`[tft-hero-pool] OK — alle ${usable} Bilder erreichbar`);

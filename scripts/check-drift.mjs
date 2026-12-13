// Drift-Gate (Audit 2026-06-28). Asserts that the region lists which CANNOT
// share a single import (TS bundle, bash script, inline SQL) stay in sync with
// the SoT scripts/lib/active-regions.mjs. Run via `npm run check:drift` and in
// the pre-push hook. Region-list drift caused multiple silent bugs (ph2/th2,
// watchdog false-positives) — this catches it mechanically before push.

import { ACTIVE_REGIONS } from './lib/active-regions.mjs';
import { scheduleProblems, startsFor } from './lib/tft-patch-day.mjs';
import { CLASSIFIED_SETS } from './lib/tft-item-classes.mjs';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const norm = (arr) => [...new Set(arr)].sort().join(',');
const SOT = norm(ACTIVE_REGIONS);
let failures = 0;

function check(name, arr) {
  if (norm(arr) !== SOT) {
    console.error(`✗ DRIFT: ${name} (${arr.length}) != active-regions.mjs SoT (${ACTIVE_REGIONS.length})`);
    console.error(`    SoT: ${SOT}`);
    console.error(`    got: ${norm(arr)}`);
    failures++;
  } else {
    console.log(`✓ ${name} in sync (${arr.length})`);
  }
}

function read(path) {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}

// 1) app/lib/active-regions.ts (TS bundle mirror — can't import the .mjs)
{
  const t = read('app/lib/active-regions.ts');
  // (?!_) excludes ACTIVE_REGIONS_WEST/_ASIA; [^=]* skips the `: readonly string[]`
  // type annotation between the name and `=`.
  const block = t.match(/ACTIVE_REGIONS(?!_)[^=]*=\s*\[([\s\S]*?)\]/);
  const arr = block ? [...block[1].matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]) : [];
  check('app/lib/active-regions.ts', arr);
}

// 2) marketvalue-watchdog.sh — bash array + inline SQL VALUES (both hardcoded)
{
  const sh = read('infra/hetzner/metastats-marketvalue-watchdog.sh');
  const bash = sh.match(/ACTIVE_REGIONS=\(([^)]*)\)/);
  check('mv-watchdog.sh bash-array', bash ? bash[1].trim().split(/\s+/).filter(Boolean) : []);
  check('mv-watchdog.sh SQL-VALUES', [...sh.matchAll(/\('([a-z0-9]+)'\)/g)].map((m) => m[1]));
}

// 3) infra/contracts.json — jeder Abdeckungs-Vertrag mit groupColumn "region"
// führt die 15 Regionen als JSON-Literal. Kommt eine Region dazu und wird die
// Liste hier vergessen, prüft der Vertrag sie schlicht nicht — er bleibt grün
// und meldet gerade NICHT, dass die neue Region nie beliefert wird. Das ist die
// unauffälligste Art, eine Überwachung zu verlieren.
{
  let contracts = [];
  try {
    contracts = JSON.parse(read('infra/contracts.json')).contracts ?? [];
  } catch (e) {
    console.error(`✗ DRIFT: infra/contracts.json nicht lesbar (${e.message})`);
    failures++;
  }
  const regionCoverage = contracts.filter(
    (c) => c.type === 'coverage' && c.groupColumn === 'region' && Array.isArray(c.groups),
  );
  if (regionCoverage.length === 0 && contracts.length > 0) {
    console.error('✗ DRIFT: kein Abdeckungs-Vertrag mit groupColumn "region" gefunden');
    console.error('    → wurde er umbenannt oder gelöscht? Ohne ihn fällt eine einzelne');
    console.error('      eingefrorene Region wieder monatelang niemandem auf.');
    failures++;
  }
  for (const c of regionCoverage) check(`contracts.json ${c.id}`, c.groups);
}

// 4) Riot-Limiter-Literale. `scripts/lib/riot-limits.mjs` ist die SoT; jedes
// nackte `shortWindowRequests: <zahl>` daneben ist potentielle Drift. Genau so
// ist prewarm-tft-player-cache.mjs auf 180 stehengeblieben, als die Box-Batches
// am 2026-08-02 auf 130 gesenkt wurden — off-box, von keinem Conflicts= erfasst
// und deshalb bei der Umstellung schlicht übersehen.
//
// Noch nicht auf die Lib umgestellte Scripts stehen hier mit ihrem erwarteten
// Wert. Wer den Wert ändert, muss diese Zeile anfassen — und denkt damit
// zwangsläufig über das Gesamtbudget nach, statt nur eine Zahl zu drehen.
{
  const ALLOWED = {
    'scripts/collect-tft-allranks.mjs': 130,
    'scripts/collect-tft-marketvalues.mjs': 130,
    'scripts/refresh-api-server.mjs': 18,   // 18/1,1s + 60/10,5s Langfenster
  };
  const files = readdirSync('scripts', { recursive: true })
    .map((f) => `scripts/${String(f).replace(/\\/g, '/')}`)
    .filter((f) => !f.includes('/node_modules/'))
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('lib/riot-limits.mjs'));

  let limiterDrift = 0;
  for (const f of files) {
    const m = read(f).match(/shortWindowRequests:\s*(\d+)/);
    if (!m) continue;
    const got = Number(m[1]);
    if (!(f in ALLOWED)) {
      console.error(`✗ DRIFT: ${f} setzt shortWindowRequests: ${got} als Literal`);
      console.error(`    → auf riotWindowFor() aus scripts/lib/riot-limits.mjs umstellen,`);
      console.error(`      oder bewusst in die ALLOWED-Liste in check-drift.mjs aufnehmen.`);
      limiterDrift++;
    } else if (ALLOWED[f] !== got) {
      console.error(`✗ DRIFT: ${f} hat shortWindowRequests: ${got}, erwartet ${ALLOWED[f]}`);
      console.error(`    → Budget in riot-limits.mjs gegenrechnen, dann hier nachziehen.`);
      limiterDrift++;
    }
  }
  failures += limiterDrift;
  if (!limiterDrift) {
    console.log(`✓ Riot-Limiter-Literale sauber (${Object.keys(ALLOWED).length} bewusst erlaubt)`);
  }
}

// 4b) Riot-Key-Vermischung. LoL (`RIOT_API_KEY`, Dev-Key, taeglich erneuert) und
// TFT (`RIOT_API_KEY_TFT`, Production, permanent) laufen strikt getrennt
// (User-Vorgabe 2026-09-02). Ein `A || B` zwischen den beiden bricht deshalb
// NICHT laut, sondern still: der LoL-Key ist auf TFT-Endpunkten gueltig —
// gemessen 2026-09-02, GET euw1/tft/league/v1/challenger => HTTP 200, aber mit
// X-App-Rate-Limit 100:120,20:1 statt 500:10,30000:600. So lief
// backfill-companion-placements.mjs alle 10 Minuten mit dem falschen Kontingent,
// ohne dass es je ein Signal gab.
//
// Geprueft wird auf EINER Zeile, weil genau so die Fallbacks geschrieben werden.
// Kommentarzeilen sind ausgenommen — riot-client.mjs:72-76 erklaert die Regel im
// Fliesstext und waere sonst der erste Fehlalarm. Ein Waechter, der am ersten Tag
// rot ist, wird abgeschaltet.
{
  const files = readdirSync('scripts', { recursive: true })
    .map((f) => `scripts/${String(f).replace(/\\/g, '/')}`)
    .filter((f) => !f.includes('/node_modules/'))
    .filter((f) => f.endsWith('.mjs'))
    .concat(
      readdirSync('app', { recursive: true })
        .map((f) => `app/${String(f).replace(/\\/g, '/')}`)
        .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx')),
    );

  let mixed = 0;
  for (const f of files) {
    const lines = read(f).split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;   // Kommentar
      if (!/RIOT_API_KEY_TFT/.test(line)) continue;
      if (!/RIOT_API_KEY(?!_TFT)/.test(line)) continue;
      if (!/\|\||\?\?/.test(line)) continue;
      console.error(`✗ DRIFT: ${f}:${i + 1} laesst LoL- und TFT-Key sich gegenseitig vertreten`);
      console.error('    → LoL und TFT laufen strikt getrennt. Genau den Key nehmen, den der');
      console.error('      Endpunkt braucht, und ohne ihn laut abbrechen — der falsche Key');
      console.error('      liefert HTTP 200 und faellt sonst nie auf.');
      mixed++;
    }
  }
  failures += mixed;
  if (!mixed) console.log('✓ Riot-Keys getrennt (kein LoL/TFT-Fallback)');
}

// 5) Set-Kopplung. Bis zum Set-18-Umbau stand hier eine Liste hartkodierter
// Set-Literale (PINNED, 14 Stellen in 10 Dateien) — der Wecker beim Bump.
// Diese Literale sind weg: CURRENT_SET aus public/tft-set.json ist die einzige
// Quelle, jede Stelle zieht automatisch mit.
//
// Damit waere dieser Block eine Attrappe, die `0 Stellen, 0 Dateien gepinnt`
// meldet und nichts mehr prueft — ein Netto-Verlust an Sicherheit, denn beim
// Bump bleibt weiterhin Handarbeit uebrig. Er wacht deshalb jetzt ueber:
//
//   a) keine NEUEN Set-Literale. Der alte Zweck, jetzt ohne Ausnahmenliste:
//      wer ein Literal einfuehrt statt CURRENT_SET zu nutzen, wird gemeldet.
//   b) tft-set.json == tft-assets.json. Die beiden Dateien sind getrennte
//      Laeufe desselben Workflows; tft-set.json ist gegated, tft-assets.json
//      folgte frueher ungegatet der CDragon-Datenlage und sprang Tage zu
//      frueh (gefixt in fetch-tft-assets.mjs:pickActiveSet). Divergieren sie
//      je wieder, ist genau dieser Fix kaputt.
//   c) tft-assets-{set}.json existiert fuers aktuelle Set. Ohne sie liefert
//      loadCostMap eine leere Cost-Map und der Carry-Swap wird still zum No-Op.
//      MetaTFT-Comps, Loot-Tabellen und Wisps sind seit 30.11.2026 keine
//      Pflicht mehr: Loot/Wisps entstehen nur von Hand, MetaTFT stellt erst
//      Tage nach einem Set-Start um. Als Pflicht blockierten sie nach jedem
//      Wechsel jeden Push und jeden Daten-Commit; fehlen sie, bleiben die
//      Seiten nur leer. Gemeldet werden sie weiter von der Familien-Warnung (e),
//      MetaTFT zusaetzlich vom Vertrag metatft-comps/datei-frische.
//   c3) Warnung, wenn das laufende Set keine Item-Klassen-Liste hat.
//   d) (entfallen 12.11.2026) SET_LAUNCH_LOL ist optional: ab Set 19 patchen
//      TFT und LoL nicht mehr am selben Tag, ein Anker waere geraten. Der
//      Schutz ist der Terminplan aus d2.
//   d2) Riots Terminplan (patchStarts in tft-set.json) ist da und passt zu den
//      B-Patches. Ohne ihn rechnet detect-tft-set mit ddragon — genau der Weg,
//      der den 23. und 24.09.2026 als 18.2b beschriftet hat.
//
// Der Bundle-Commit kommt vom Daten-Workflow und sieht nie einen lokalen Hook —
// der Wecker klingelt also zuerst in der CI, beim Menschen erst nach dem Pull.
{
  // Keine Ausnahmen mehr: nach dem Umbau darf keine Datei ein Set-Literal
  // tragen. Wer eines braucht, traegt es hier bewusst ein und begruendet es.
  // Zahl = Anzahl Literale, die mit CURRENT_SET gleich sein muessen. Objekt mit
  // `historic` = feste Set-Nummer aus der Vergangenheit, die beim Bump bewusst
  // NICHT mitzieht (dann entfaellt der Vergleich mit dem laufenden Set).
  const PINNED = {
    // Erstes Set mit lesbaren Comp-Adressen (SEO Weg C, L2). Set 17 hat
    // 8 Traits namens „Stargazer", deshalb nie rueckwirkend.
    'scripts/build-known-ids.mjs': { count: 1, historic: true },
    // Einmal-Reparatur der vn2-Zeilen vom Set-19-Start (02.12.2026) — gehoert
    // fest zu Set 19, darf beim naechsten Set nicht mitwandern.
    'scripts/oneoff/repair-set19-vn2-bundle-gap.mjs': { count: 1, historic: true },
  };

  // SoT ist tft-set.json, NICHT tft-assets.json — nur erstere kennt das
  // Bump-Gate aus detect-tft-set.mjs. Begruendung in scripts/lib/current-set.mjs.
  let currentSet = null;
  try { currentSet = JSON.parse(read('public/tft-set.json')).setNumber; } catch { /* unten */ }

  if (typeof currentSet !== 'number') {
    console.error('✗ DRIFT: public/tft-set.json hat kein numerisches setNumber');
    console.error('    → ohne diese SoT kann der Set-Check nichts pruefen.');
    failures++;
  } else {
    // b) Gegenprobe gegen die ungegatete Asset-Datei.
    let assetSet = null;
    try { assetSet = JSON.parse(read('public/tft-assets.json')).set; } catch { /* siehe unten */ }
    // setDrift sammelt ALLE Befunde dieses Blocks — auch b/c/d. Zaehlten die
    // auf `failures` statt hierhin, druckte der Erfolgszweig unten trotzdem
    // sein Haekchen neben die Fehler. Verifiziert: genau das passierte in der
    // Set-18-Gegenprobe.
    let setDrift = 0;

    if (typeof assetSet !== 'number') {
      console.error('✗ DRIFT: public/tft-assets.json hat kein numerisches .set');
      setDrift++;
    } else if (assetSet !== currentSet) {
      console.error(`✗ DRIFT: tft-set.json sagt Set ${currentSet}, tft-assets.json sagt ${assetSet}`);
      console.error('    → fetch-tft-assets.mjs soll dem Gate folgen (pickActiveSet).');
      console.error('    → Divergenz heisst: der Gate-Fix ist kaputt oder wurde umgangen.');
      setDrift++;
    }

    // c) Asset-Bundle fuers aktuelle Set.
    const bundleFile = `public/tft-assets-${currentSet}.json`;
    if (!existsSync(bundleFile)) {
      console.error(`✗ DRIFT: ${bundleFile} fehlt fuer Set ${currentSet}`);
      console.error('    → ohne diese Datei klassifiziert der Lesepfad still gegen eine leere Map.');
      setDrift++;
    }

    // c3) Item-Klassen-Liste fuers laufende Set. Fehlt sie, rechnet die
    //     Carry-Erkennung mit den Listen der Vorsets — so lief der Set-18-Wechsel
    //     still ins Leere. Nur Warnung: die Liste laesst sich erst aus echten
    //     Daten des neuen Sets bauen.
    if (!CLASSIFIED_SETS.includes(currentSet)) {
      console.warn(`⚠ Set ${currentSet} ohne Item-Klassen-Liste (app/lib/tft-item-classes.ts)`);
      console.warn('    → Carry-Erkennung nutzt bis dahin die Listen der Vorsets.');
    }

    // c2) Jedes selbst ausgelieferte Bild (eigene Icons der Loot-Tabellen,
    //     `/`-Pfade im Asset-Bundle: Elderwood-Units, Augment-Bilder aus
    //     scripts/lib/tft-augment-icons.mjs) muss unter public/ liegen — kein
    //     CDragon, also sonst still leer.
    {
      const icons = new Set();
      if (existsSync(`public/tft-assets-${currentSet}.json`)) {
        JSON.stringify(JSON.parse(read(`public/tft-assets-${currentSet}.json`)), (k, v) => {
          if ((k === 'icon' || k === 'tile') && typeof v === 'string' && v.startsWith('/')) icons.add(v);
          return v;
        });
      }
      if (existsSync(`public/tft-loot-tables-${currentSet}.json`)) {
        JSON.stringify(JSON.parse(read(`public/tft-loot-tables-${currentSet}.json`)), (k, v) => {
          if (k === 'icon' && typeof v === 'string' && v.startsWith('/')) icons.add(v);
          return v;
        });
      }
      const gone = [...icons].filter(p => !existsSync('public' + p));
      if (gone.length) {
        console.error(`✗ DRIFT: ${gone.length} eigene(s) Bild(er) fehlen unter public/: ${gone.join(', ')}`);
        console.error('    → Augment-Bilder node scripts/fetch-tft-assets.mjs --augment-icons; eigene Bilder der Loot-Tabellen (overrides in scripts/lib/tft-tables/) von Hand ablegen.');
        setDrift++;
      }
    }


    // d2) Riots Terminplan. Bewusst ohne Datumsvergleich mit "heute" — der
    //     Check soll morgen dasselbe sagen wie heute.
    {
      const meta = JSON.parse(read('public/tft-set.json'));
      const problems = scheduleProblems(meta, currentSet);
      for (const p of problems) {
        console.error(`✗ DRIFT: public/tft-set.json — ${p}`);
        setDrift++;
      }
      if (!problems.length && !startsFor(meta, currentSet).length) {
        console.error(`✗ DRIFT: public/tft-set.json hat keinen Terminplan (patchStarts) fuer Set ${currentSet}`);
        console.error('    → node scripts/detect-tft-patch-schedule.mjs laufen lassen.');
        setDrift++;
      }
    }

    // Zwei Einschraenkungen, beide noetig — einzeln ist jede zu locker:
    //
    //  a) "set" als eigenes Wort in einem Bezeichner, nicht als Teilstring.
    //     Sonst meldet jedes `offset = 20` einen Fehlalarm.
    //  b) plausibler Set-Wertebereich. `set`-Token allein trifft sonst jeden
    //     React-Setter (`const [x, setX] = useState(0)` — "setX" zerfaellt zu
    //     "set"+"X") und jedes `new Set(...)`. TFT-Sets sind zweistellig; damit
    //     fallen die 0/1/5/8-Treffer weg, ohne echte Fundstellen zu verlieren.
    const SET_RANGE = [10, 30];
    const hasSetToken = (s) => {
      for (const id of s.match(/[A-Za-z_$][\w$]*/g) || []) {
        const parts = id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[_\s]+/);
        if (parts.some((p) => p.toLowerCase() === 'set')) return true;
      }
      return /--set\b/.test(s);
    };

    const sources = (dir) => readdirSync(dir, { recursive: true })
      .map((f) => `${dir}/${String(f).replace(/\\/g, '/')}`)
      .filter((f) => /\.(ts|tsx|mjs|js)$/.test(f))
      .filter((f) => !f.includes('/node_modules/') && !f.includes('/.next/'));
    // Testdateien tragen Set-Nummern und Set-IDs als Fixture — das ist ihr
    // Zweck, kein Drift. Ein Test darf beim Set-Wechsel auch NICHT mitziehen
    // (metatft-cells.test.mjs rechnet mit Set 18 und DA_Ahri19 als "naechstes
    // Set"). Gilt fuer beide Pruefungen unten (g und Literale), damit sie nicht
    // auseinanderlaufen. Alle Tests unter app/ und scripts/ enden auf .test.mjs.
    const isTestFile = (f) => /\.test\.mjs$/.test(f);
    const codeSources = () => [...sources('app'), ...sources('scripts')].filter((f) => !isTestFile(f));

    // e) set-nummerierte Dateien in public/. Zwei Klassen, bewusst getrennt:
    //    eine Datei fuer ein NEUERES Set als die SoT ist ein Fehler (etwas hat
    //    am Gate vorbei gebumpt); eine Familie ohne Datei fuers laufende Set
    //    ist eine Warnung — manche Familien sind abgeloest (comp-guides) und
    //    werden bewusst nicht mehr nachgezogen.
    const setFiles = readdirSync('public')
      .map((f) => ({ f, m: String(f).match(/^(.*)-(\d{2})\.json$/) }))
      .filter((x) => x.m);
    const families = {};
    for (const { f, m } of setFiles) {
      const [, family, num] = m;
      (families[family] ??= []).push({ f, n: Number(num) });
    }
    const familiesOhneAktuelles = [];
    for (const [family, files] of Object.entries(families)) {
      for (const { f, n } of files) {
        if (n > currentSet) {
          console.error(`✗ DRIFT: public/${f} gehoert zu Set ${n}, die SoT sagt ${currentSet}`);
          console.error('    → etwas hat am Bump-Gate (detect-tft-set.mjs) vorbei geschrieben.');
          setDrift++;
        }
      }
      if (!files.some((x) => x.n === currentSet)) familiesOhneAktuelles.push(family);
    }
    if (familiesOhneAktuelles.length) {
      console.warn(`⚠ Set ${currentSet} ohne eigene Datei: ${familiesOhneAktuelles.join(', ')}`);
      console.warn('    → wenn die Familie noch gelesen wird, zeigt sie Daten des Vorsets.');
    }

    // g) hartkodierte /^TFT\d+_/-Muster. Genau daran ist Set 18 gebrochen:
    //    Riot hat die Champion-IDs auf DA_18_* umbenannt, und jede Stelle mit
    //    diesem Muster hat still ausgefiltert statt zu melden. Warnung, kein
    //    Fehler — ein Fallback fuer alte Cache-Zeilen darf das Muster tragen.
    // Dritte Form, aufgefallen am 2026-09-08: die zusammengebaute Variante
    // `TFT${assets.set}_`. Sie sieht set-agnostisch aus, ist es aber nicht —
    // Set 18 heisst DA_, also traf sie dort keine einzige Kennung. Genau so
    // standen Builder, Explorer und Lobby-Scout mit leeren Listen da, ohne
    // dass irgendwer gewarnt haette.
    const PREFIX_RE = /TFT\d{2}_|TFT\\d|TFT\$\{/;
    // Testdateien sind ausgenommen (isTestFile oben). Und nur Zeilen, die mit
    // dem Prefix FILTERN, sind gefaehrlich: eine ID in einer Datenzeile ist
    // harmlos, ein startsWith('TFT17_') wirft im Set 18 still alles weg.
    const FILTER_RE = /startsWith\(|\.test\(|\.match\(|new RegExp|replace\(|\/\^TFT/;
    const prefixHits = [];
    for (const f of codeSources()) {
      read(f).split(/\r?\n/).forEach((raw, i) => {
        if (/^\s*[*/]/.test(raw)) return;
        // Zwei Formen: das Literal (TFT17_) und das Muster im Quelltext
        // (TFT\\d). TFT5_Item_*Radiant ist bewusst NICHT gemeint — das ist ein
        // set-uebergreifendes Item, kein Set-Prefix des laufenden Sets.
        if (!FILTER_RE.test(raw)) return;
        // Bereits set-agnostisch gewidend (…|DA)_ — kein Treffer.
        if (/\|DA\)/.test(raw)) return;
        if (PREFIX_RE.test(raw)) prefixHits.push(`${f}:${i + 1}`);
      });
    }
    if (prefixHits.length) {
      console.warn(`⚠ ${prefixHits.length} hartkodierte TFT<Nr>_-Muster: ${prefixHits.slice(0, 5).join(', ')}`);
      console.warn('    → Set 18 heisst DA_18_*; solche Muster filtern still statt zu melden.');
    }

    const found = {};
    // Ohne Testdateien (isTestFile oben) — sonst raet die Meldung unten zu
    // CURRENT_SET, und genau das wuerde einen Test beim Set-Wechsel brechen.
    for (const f of codeSources()) {
      read(f).split(/\r?\n/).forEach((raw, i) => {
        if (/^\s*[*/]/.test(raw)) return;                 // reine Kommentarzeile
        const line = raw.replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '');
        if (!hasSetToken(line)) return;
        // Zuweisung / Default / Coalesce — bewusst NICHT <=, >=, ==, !=.
        const m = line.match(/(?:\|\||\?\?|(?<![<>=!])=(?!=))\s*(\d{2})\b/);
        if (!m) return;
        const value = Number(m[1]);
        if (value < SET_RANGE[0] || value > SET_RANGE[1]) return;
        (found[f] ??= []).push({ line: i + 1, value });
      });
    }

    for (const [f, hits] of Object.entries(found)) {
      const pin = PINNED[f];
      for (const h of hits) {
        if (h.value !== currentSet && !pin?.historic) {
          console.error(`✗ DRIFT: ${f}:${h.line} kodiert Set ${h.value}, aktuell ist ${currentSet}`);
          console.error(`    → CURRENT_SET nutzen (app/lib/current-set.ts bzw. scripts/lib/current-set.mjs).`);
          setDrift++;
        }
      }
      const expected = typeof pin === 'object' ? pin.count : pin;
      if (expected === undefined) {
        console.error(`✗ DRIFT: ${f} fuehrt ${hits.length} neue(s) Set-Literal(e) ein`);
        console.error(`    → CURRENT_SET importieren statt hartkodieren; nur mit Begruendung in PINNED aufnehmen.`);
        setDrift++;
      } else if (expected !== hits.length) {
        console.error(`✗ DRIFT: ${f} hat ${hits.length} Set-Literale, PINNED sagt ${expected}`);
        console.error(`    → Zahl in check-drift.mjs nachziehen, damit die Liste ehrlich bleibt.`);
        setDrift++;
      }
    }
    for (const f of Object.keys(PINNED)) {
      if (!found[f]) {
        console.error(`✗ DRIFT: ${f} hat keine Set-Literale mehr, steht aber in PINNED`);
        console.error(`    → Eintrag entfernen.`);
        setDrift++;
      }
    }

    failures += setDrift;
    if (!setDrift) {
      const total = Object.values(found).reduce((s, h) => s + h.length, 0);
      const pinned = Object.keys(PINNED).length;
      console.log(
        `✓ Set-Kopplung auf Set ${currentSet}`
        + ` (tft-set.json == tft-assets.json, Datenfiles da, Patch-Anker da, Terminplan da,`
        + ` ${total} Set-Literale${pinned ? `, ${pinned} bewusst gepinnt` : ''})`,
      );
    }
  }
}

// 6) Test-Dateien. `node --test` exitet mit 0, wenn der Glob NICHTS findet —
// verifiziert mit Node 22.20. Das pre-push-Gate 2 waere dann still wirkungslos,
// und nichts wuerde es melden. Ein Rename auf .spec.mjs, ein Verschieben nach
// app/lib oder eine Glob-Aenderung in package.json reichen dafuer aus.
{
  const EXPECTED_TESTS = [
    'scripts/lib/pro-row-filter.test.mjs',
    'scripts/lib/tft-crawl-window.test.mjs',
    'scripts/lib/tft-classify-comp.test.mjs',
    'scripts/lib/tft-skill-score.test.mjs',
    'app/lib/tft-classify-comp.test.mjs',
    'app/lib/tft-comp-family-merge.test.mjs',
    'app/lib/tft-comp-level-outcome.test.mjs',
    'app/lib/tft-comp-guides.test.mjs',
    'app/lib/tft-marketvalue/base-value.test.mjs',
    'scripts/lib/tft-patch-day.test.mjs',
    'scripts/lib/tft-patch-schedule.test.mjs',
    'scripts/detect-tft-set.test.mjs',
    'scripts/collect-tft-allranks.test.mjs',
    'scripts/lib/pg-url.test.mjs',
    'scripts/lib/tft-patch-relabel.test.mjs',
    'scripts/lib/stop-at.test.mjs',
    'scripts/lib/daily-crawl-post.test.mjs',
    'scripts/crawl-tft-tournaments.test.mjs',
    'scripts/lib/tft-tournament-parse.test.mjs',
    'scripts/lib/tft-pro-history.test.mjs',
    'scripts/lib/tft-tournament-postpass.test.mjs',
    'app/lib/tft-tournament-history-merge.test.mjs',
  ];
  const missing = EXPECTED_TESTS.filter((f) => read(f) === '');
  if (missing.length) {
    for (const f of missing) {
      console.error(`✗ DRIFT: Testdatei ${f} fehlt oder ist leer`);
    }
    console.error(`    → verschoben/umbenannt? Dann den Glob in package.json UND diese Liste nachziehen.`);
    console.error(`      Bewusst geloescht? Eintrag hier entfernen — sonst faellt der stille Ausfall niemandem auf.`);
    failures += missing.length;
  } else {
    console.log(`✓ Testdateien vorhanden (${EXPECTED_TESTS.length} erwartet)`);
  }
}

// 7) CDragon-Base des Bild-Proxys. `scripts/fetch-tft-assets.mjs` schreibt
// `iconBase` ins Bundle, `app/lib/cdragon-base.ts` prueft die Allowlist der
// Proxy-Route dagegen. Zwei Literale, die niemand zusammen anfasst — genau
// die Mirror-Pair-Klasse, die im Repo schon einmal still auseinanderlief.
//
// Driften sie, faellt NICHT der Proxy aus: `proxied()` vergleicht die Base und
// reicht bei Ungleichheit stillschweigend die direkte URL durch. Der Proxy
// waere also wirkungslos, ohne dass irgendetwas kaputt aussieht. Deshalb hier.
{
  const ts = read('app/lib/cdragon-base.ts');
  const lit = ts.match(/CDRAGON_GAME_BASE\s*=\s*'([^']+)'/)?.[1] ?? null;
  let bundleBase = null;
  try { bundleBase = JSON.parse(read('public/tft-assets.json')).iconBase; } catch { /* unten */ }

  if (!lit) {
    console.error('✗ DRIFT: CDRAGON_GAME_BASE in app/lib/cdragon-base.ts nicht gefunden');
    console.error('    → umbenannt? Dann diesen Check nachziehen, sonst prueft er nichts mehr.');
    failures++;
  } else if (typeof bundleBase !== 'string') {
    console.error('✗ DRIFT: public/tft-assets.json hat kein iconBase');
    failures++;
  } else if (lit !== bundleBase) {
    console.error(`✗ DRIFT: cdragon-base.ts sagt ${lit}, tft-assets.json sagt ${bundleBase}`);
    console.error('    → der Bild-Proxy greift dann nicht mehr und reicht still direkt durch.');
    failures++;
  } else {
    console.log(`✓ Bild-Proxy-Base in sync (${lit})`);
  }
}

// 8) Team-Planner-Codes im Asset-Bundle. Gleiche Klasse wie iconBase: faellt
// `plannerCodes` bei einem Set-Bump weg (CDragon liefert den Block erst
// verzoegert, oder der Key wird umbenannt), sieht nichts kaputt aus — der
// Plan-Ahead-Button meldet nur noch "fehlgeschlagen", und das faellt niemandem
// auf. Untergrenze bewusst niedrig: Set 18 fuehrt 74 Eintraege, ein frisches
// Set darf darunter liegen, aber nicht beliebig.
{
  const MIN_PLANNER_CODES = 40;
  let bundle = null;
  try { bundle = JSON.parse(read('public/tft-assets.json')); } catch { /* unten */ }
  const codes = bundle?.plannerCodes;
  const n = codes && typeof codes === 'object' ? Object.keys(codes).length : -1;

  if (n < 0) {
    console.error('✗ DRIFT: public/tft-assets.json hat kein plannerCodes');
    console.error('    → der in-game Team-Planner-Code laesst sich dann nicht mehr bauen (app/lib/tft-plan-ahead-code.ts).');
    failures++;
  } else if (n < MIN_PLANNER_CODES) {
    console.error(`✗ DRIFT: nur ${n} plannerCodes im Bundle (<${MIN_PLANNER_CODES})`);
    console.error('    → scripts/fetch-tft-assets.mjs gegen CDragons tftchampions-teamplanner.json pruefen.');
    failures++;
  } else {
    console.log(`✓ Team-Planner-Codes im Bundle (${n})`);
  }
}

// 8b) Namen je Sprache im Asset-Bundle. Gleiche Klasse wie plannerCodes: fehlen
// sie, sieht nichts kaputt aus, die Seite zeigt still Englisch. Nur die Eintraege,
// die eine Sprachdatei haben kann: aktive Items und die Synergien; Units nicht,
// weil Deutsch und Spanisch sie meist gleich schreiben und nichts gespeichert wird.
// Ohne die Schwelle (Anteil statt fester Zahl) wuerde ein neues Set rot.
// Aktive Augments tragen Name und Text je Sprache in `i18n`.
{
  const MIN_ITEM_SHARE = 0.8;
  let bundle = null;
  try { bundle = JSON.parse(read('public/tft-assets.json')); } catch { /* unten */ }
  const active = bundle?.active?.items ?? [];
  const short = ['de', 'ko', 'zh', 'es', 'fr'].filter(lang => {
    const n = active.filter(id => bundle?.items?.[id]?.names?.[lang]).length;
    return active.length === 0 || n / active.length < MIN_ITEM_SHARE;
  });
  const traits = Object.values(bundle?.traits ?? {});
  const noTraits = ['de', 'ko', 'zh', 'es', 'fr'].filter(lang => traits.filter(t => t?.names?.[lang]).length < traits.length * 0.5);
  const activeAugments = bundle?.active?.augments ?? [];
  const noAugments = ['de', 'ko', 'zh', 'es', 'fr'].filter(lang => {
    const n = activeAugments.filter(id => bundle?.augments?.[id]?.i18n?.[lang]?.name && bundle?.augments?.[id]?.i18n?.[lang]?.desc).length;
    return activeAugments.length === 0 || n / activeAugments.length < MIN_ITEM_SHARE;
  });
  if (short.length || noTraits.length || noAugments.length) {
    console.error(`✗ DRIFT: Namen je Sprache fehlen im Bundle (Items: ${short.join(',') || '-'}, Synergien: ${noTraits.join(',') || '-'}, Augments: ${noAugments.join(',') || '-'})`);
    console.error('    → scripts/fetch-tft-assets.mjs (applyLocalizedNames) und Riots Sprachdateien pruefen.');
    failures++;
  } else {
    console.log(`✓ Namen je Sprache im Bundle (${active.length} aktive Items, ${traits.length} Synergien, ${activeAugments.length} aktive Augments)`);
  }
}

// 9) Unit-Feldliste der Comps-Listen-Funktion. `get_tft_comp_stats_list_v2`
// baut jede Einheit aus einer geschlossenen Allowlist neu zusammen: einmal in
// der `jsonb_to_recordset`-Deklaration (Lesen) und einmal im
// `jsonb_build_object` (Ausgeben). Faellt ein Feld in einer der beiden
// Haelften weg, bleibt trotzdem alles gruen — die Antwort traegt den
// Schluessel weiter, weil mergeJsonbCountArrays ihn immer ausschreibt, nur
// eben mit 0. Genau so ist `star3Games` zwischen 2026-08-27 und 2026-09-01
// verschwunden: Daten da, UI korrekt, Marker nie sichtbar (Migration 0065).
{
  const UNIT_FIELDS = [
    'characterId', 'count', 'sumPlacement', 'carryItemGames', 'gamesWithUnit',
    'gamesWithOutcome', 'top1', 'top4', 'star3Games', 'multiplicity', 'topItems',
    'carryItemGamesAll', 'tankItemGames',
  ];
  // Die letzte Supabase-Migration, die die Funktion DEFINIERT — nicht die mit
  // dem passenden Dateinamen (bis 11.12.2026 pruefte das 0083, gilt seit 0103 nicht
  // mehr). Box-Dateien (HETZNER-LOCAL-PG ONLY, z. B. der Zwilling in 0133) zaehlen nicht.
  // Seit 0135 fasst auch die Detail-Funktion get_tft_comp_stats_v2 die Units
  // in SQL zusammen — gleiche Allowlist, gleiche Pruefung.
  for (const fn of ['get_tft_comp_stats_list_v2', 'get_tft_comp_stats_v2']) {
  const V2_DEF = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${fn}\\s*\\(`, 'i');
  const files = existsSync('supabase/migrations')
    ? readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort().filter((f) => {
      const src = read(`supabase/migrations/${f}`);
      return !src.includes('HETZNER-LOCAL-PG ONLY') && V2_DEF.test(src);
    })
    : [];
  const newest = files[files.length - 1];
  if (!newest) {
    console.error(`✗ DRIFT: keine Migration fuer ${fn} in supabase/migrations gefunden`);
    failures++;
  } else {
    const whole = read(`supabase/migrations/${newest}`);
    const sql = whole.slice(whole.search(V2_DEF));
    const declStart = sql.indexOf('as u(');
    const buildStart = sql.indexOf('units_json as (');
    if (declStart < 0 || buildStart < 0 || buildStart < declStart) {
      console.error(`✗ DRIFT: ${newest} hat nicht die erwartete Struktur (as u( … units_json as ()`);
      failures++;
    } else {
      const decl = sql.slice(declStart, buildStart);
      const build = sql.slice(buildStart);
      const missing = UNIT_FIELDS.filter((f) => !decl.includes(`"${f}"`) || !build.includes(f));
      if (missing.length) {
        console.error(`✗ DRIFT: ${newest} (${fn}) — Unit-Felder fehlen im SQL-Merge: ${missing.join(', ')}`);
        console.error('    → das Feld kommt in der Comps-Liste bzw. Detailseite still als 0 an.');
        failures++;
      } else {
        console.log(`✓ Unit-Feldliste ${fn} in ${newest} vollstaendig (${UNIT_FIELDS.length})`);
      }
    }
  }
  }
}

// 10) Routing-Paar. `app/lib/regions.ts` und `scripts/lib/regional-routing.mjs`
// fuehren dieselbe Plattform→Cluster-Tabelle und dieselbe Account-Ausnahme
// (sea → europe, weil Riot account-v1 ueber sea mit 403 beantwortet). Driftet
// eine Haelfte, finden Website und Crawler fuer dieselbe Region verschiedene
// Konten — oder gar keine, ohne dass etwas rot wird.
{
  const parseMap = (src) => {
    const block = src.match(/REGIONAL_ROUTING[^=]*=\s*(?:Object\.freeze\()?\{([\s\S]*?)\}/);
    return block ? [...block[1].matchAll(/([a-z0-9]+):\s*'([a-z]+)'/g)].map((m) => `${m[1]}=${m[2]}`).sort().join(',') : '';
  };
  const hasAccountRule = (src) => /function getAccountRouting[\s\S]{0,200}?=== 'sea' \? 'europe'/.test(src);
  const ts = read('app/lib/regions.ts');
  const mjs = read('scripts/lib/regional-routing.mjs');
  const a = parseMap(ts);
  const b = parseMap(mjs);
  let routingDrift = 0;
  if (!a || a !== b) {
    console.error('✗ DRIFT: REGIONAL_ROUTING in app/lib/regions.ts != scripts/lib/regional-routing.mjs');
    console.error(`    ts:  ${a}`);
    console.error(`    mjs: ${b}`);
    routingDrift++;
  }
  for (const [f, src] of [['app/lib/regions.ts', ts], ['scripts/lib/regional-routing.mjs', mjs]]) {
    if (!hasAccountRule(src)) {
      console.error(`✗ DRIFT: ${f} hat kein getAccountRouting mit sea → europe`);
      routingDrift++;
    }
  }
  failures += routingDrift;
  if (!routingDrift) console.log(`✓ Routing-Paar in sync (${a.split(',').length} Regionen, Account-Ausnahme sea → europe)`);
}

// N) Cache-Kopfzeilen: `s-maxage` erreicht den Browser nie.
//
// Vercels CDN streicht `s-maxage` und `stale-while-revalidate` aus dem
// Cache-Control, bevor die Antwort ausgeliefert wird. Eine Route, die NUR
// Cache-Control mit s-maxage setzt, laesst den Browser also mit leeren Haenden
// zurueck — er holt bei jedem Reiter-Wechsel alles neu, obwohl die Edge es
// sofort haette. Genau das war bis 2026-09-01 auf allen Stats-Endpunkten so.
//
// Der Fix ist die zweite Kopfzeile (`Vercel-CDN-Cache-Control` fuer die Edge,
// `Cache-Control` mit `max-age` fuer den Browser). Diese Pruefung haelt ihn
// fest: wer s-maxage schreibt, muss im selben File auch die CDN-Zeile setzen.
{
  // Bewusste Ausnahmen — hier ist "Browser darf nichts behalten" richtig.
  const CACHE_EXEMPT = new Set([
    // Degradierte Antwort (leer, weil eine Quelle ausgefallen ist). Die darf
    // der Browser nicht festhalten; steht direkt neben der Regel im Code.
    'app/lib/api-cache.ts',
    // 307-Umleitung des ?patch=previous-Alias. Eine im Browser gehaltene
    // Umleitung zeigt nach einem Patch-Wechsel auf den falschen Patch.
    'app/api/tft/comps/route.ts',
    // RSS-Feed: Leser holen selbst im eigenen Takt, ein Browser-Cache bringt
    // nichts und verzoegert nur neue Eintraege.
    'app/api/feed/tft-patches/route.ts',
  ]);
  const routes = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.name === 'route.ts') routes.push(p);
    }
  };
  if (existsSync('app/api')) walk('app/api');
  const naked = [];
  for (const f of routes) {
    if (CACHE_EXEMPT.has(f)) continue;
    const src = read(f);
    // Nur direkt gesetzte Kopfzeilen zaehlen. Routen, die ueber cachedJson
    // oder cacheHeaders gehen, bekommen beide Zeilen automatisch.
    //
    // Zwei Schreibweisen, beide muessen greifen: das Literal
    // ('public, s-maxage=…') und die Konstante (STATS_CACHE_CONTROL,
    // cacheControl aus cacheControlForPatches). Nur die Konstante zu ignorieren
    // waere die Luecke, wegen der es diese Pruefung ueberhaupt gibt.
    const SETS_SMAXAGE = /'Cache-Control':\s*(?:'[^']*s-maxage|(?:[A-Z_]*_)?CACHE_CONTROL\b|cacheControl\b)/;
    if (!SETS_SMAXAGE.test(src)) continue;
    if (!src.includes('Vercel-CDN-Cache-Control')) naked.push(f);
  }
  if (naked.length) {
    for (const f of naked) {
      console.error(`✗ DRIFT: ${f} setzt s-maxage ohne Vercel-CDN-Cache-Control`);
    }
    console.error('    → Vercel streicht s-maxage vor der Auslieferung; der Browser cached dann gar nicht.');
    console.error('    → cacheHeaders(...) aus app/lib/api-cache.ts nutzen (setzt beide Zeilen).');
    failures += naked.length;
  } else {
    console.log(`✓ Cache-Kopfzeilen: ${routes.length} Routen, keine nackte s-maxage-Zeile`);
  }
}

// 11) Pakete der Gedaechtnis-Suche gehoeren NICHT ins Root-Projekt
// (scripts/agentdb/lib/deps.mjs). onnxruntime-node laedt beim Installieren auf
// Linux CUDA-Dateien von GitHub; seit 17.11.2026 404 — `npm ci` scheiterte in
// 12 Workflows und im Vercel-Bau, und die Box haette es beim naechsten
// Lockfile-Wechsel getroffen. Lokal faellt ein Rueckfall nicht auf: Node findet
// die Pakete ueber die Verzeichnis-Kette auch im Root. Deshalb hier mechanisch.
{
  const pkg = JSON.parse(read('package.json') || '{}');
  const all = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  const back = ['fastembed', 'better-sqlite3', 'sqlite-vec', 'onnxruntime-node'].filter((n) => n in all);
  const inLock = read('package-lock.json').includes('"node_modules/onnxruntime-node"');
  if (back.length || inLock) {
    if (back.length) console.error(`✗ DRIFT: ${back.join(', ')} im Root-package.json`);
    if (inLock) console.error('✗ DRIFT: onnxruntime-node im Root-package-lock.json (kommt ueber eine andere Abhaengigkeit)');
    console.error('    → gehoert nach scripts/agentdb/package.json; Root-npm-ci scheitert sonst auf Linux (CUDA-Download 404).');
    failures += back.length + (inLock ? 1 : 0);
  } else {
    console.log('✓ Pakete der Gedaechtnis-Suche nicht im Root-Projekt');
  }
}

if (failures) {
  console.error(`\n${failures} Drift(s) — vor dem Push mit der jeweiligen SoT synchronisieren.`);
  process.exit(1);
}
console.log('\nAll out-of-band region lists in sync with the SoT.');

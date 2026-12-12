// Comp-Katalog je Crawl-Tag (Phase 2, .claude/plan-current.md a–c, i).
//
// Vor der Regionen-Schleife: decideDay — klassisch oder mit Katalog sammeln.
//   * Schalter aus (catalogCollectOn: COMP_CATALOG_COLLECT≠1 und Patch des Tages
//     vor COMP_CATALOG_COLLECT_FROM_PATCH) → klassisch.
//   * Anlauf: die Patch-Familie (18.5 + 18.5b) hat vor dem Zieltag weniger als
//     WARMUP_DAYS Tage (zu wenig Daten fuer feste Comps) → je Brett mit der
//     letzten Tages-Version der VORIGEN Patch-Familie im selben Set (User
//     02.12.2026: neue Patches ohne ungenaue Anlauftage). Gibt es keine (erster
//     Patch eines Sets) → klassisch; diese Tage werden von Hand nachgezaehlt
//     (recount-comp-day.mjs).
//   * Katalog-Tag: Version „gueltig ab D“ = eingefroren aus der neuesten Version
//     der Familie, mit den Tagen davor als Eingabe (neue Familien kommen dazu,
//     fehlende Zielstufen werden nachgefuellt). Unveraendert → alte Kennung.
//   * Nachholtag (im Set gibt es schon spaetere Tage): nie eine neue Version,
//     nur eine vorhandene mit Tag ≤ D, sonst klassisch.
//   Fehler nach bestandenem Anlauf → die juengste Tages-Version der Familie
//   (Tag ≤ D, hoechstens FALLBACK_MAX_AGE_DAYS alt, gleiche Regeln), sonst
//   klassisch; nie Abbruch. Grund: der Morgen-Entscheid lief 10./11.11.2026 ins
//   Zeitlimit und hat dann den ganzen Tag klassisch gezaehlt, obwohl die Version
//   vom Vorabend mit derselben Eingabe schon gespeichert war.
// Nach der Schleife: buildAfterLoop — an klassischen Tagen und an Anlauftagen mit
// dem vorigen Katalog Version D aus allen Tagen der Familie bis D neu,
// Mindestspiele skaliert; nur fuer den neuesten Tag des Sets. Nach dem Anlauf
// wird auch hier eingefroren, sobald die Familie je Brett gezaehlte Tage hat.
// Jede neue Version uebernimmt die Comp-Namen, die in Zeilen der Familie schon
// stehen (carryKeys) — sonst fielen deren Spiele aus der Liste.
//
// Helden-Comps (User 06.12.2026, COMP_HERO_COLLECT=1): jede neu gebaute Version
// bekommt nach carryKeys die Helden-Comps (withHeroComps); die Katalog-Datei sagt
// den Kindern, ob sie Helden-Bretter umlegen (heroes). Schalter aus → keine neuen
// Helden-Comps, die Kinder legen nichts um; vorhandene bleiben in eingefrorenen
// Versionen stehen, damit gezaehlte Zeilen ihre Comp behalten.
//
// Der Store (comp-catalog-store.mjs) wird hereingereicht, damit die Regeln ohne
// Datenbank testbar sind (comp-catalog-day.test.mjs).

import { buildCatalog, carryKeys, catalogHash, scaledMinGames, withHeroComps, ASSIGN_VERSION, CATALOG_RULES } from '../../app/lib/tft-comp-catalog.mjs';
import { CLUSTER_RULES, CLUSTER_ASSIGN_VERSION } from '../../app/lib/tft-comp-cluster.mjs';
import { patchFamily } from './comp-catalog-store.mjs';

// 2 = mit assignVersion (02.12.2026), 3 = mit heroes (06.12.2026),
// 4 = Fassung 2 mit model (12.12.2026); Protokoll 3 bleibt fuer Fassung 1 lesbar.
export const CATALOG_FILE_PROTOCOL = 4;
export const WARMUP_DAYS = 3;
export const FALLBACK_MAX_AGE_DAYS = 3;

// Katalog-Fassungen (= rules_version): 1 = Core-Regel (tft-comp-catalog.mjs),
// 2 = Schwerpunkte nach dem MetaTFT-Verfahren (tft-comp-cluster.mjs, User
// 12.12.2026). Je Fassung die Zuordnungs-Version, die der Sammler prueft.
const ASSIGN_BY_RULES = new Map([[CATALOG_RULES.version, ASSIGN_VERSION], [CLUSTER_RULES.version, CLUSTER_ASSIGN_VERSION]]);
export const KNOWN_RULES = new Set(ASSIGN_BY_RULES.keys());

/**
 * Bau-Fassung aus der Box-Env COMP_CATALOG_FASSUNG (leer/1 → 1, 2 → 2). Sie
 * bestimmt nur, welche Fassung NEU gebaut und fuer neue Tage gewaehlt wird; der
 * Sammler ordnet nach catalog.version zu. Ungueltig → 1, Grund 'invalid' (laut).
 * @returns {{ rulesVersion: number, reason: 'default' | 'env' | 'invalid' }}
 */
export function catalogFassung(env = process.env) {
  const raw = String(env.COMP_CATALOG_FASSUNG ?? '').trim();
  if (raw === '') return { rulesVersion: CATALOG_RULES.version, reason: 'default' };
  if (raw === '1') return { rulesVersion: CATALOG_RULES.version, reason: 'env' };
  if (raw === '2') return { rulesVersion: CLUSTER_RULES.version, reason: 'env' };
  return { rulesVersion: CATALOG_RULES.version, reason: 'invalid' };
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const prevDay = d => addDays(d, -1);
// pg liefert date-Spalten als Date um lokale Mitternacht → lokale Bestandteile.
const pad2 = n => String(n).padStart(2, '0');
const isoDay = d => (d instanceof Date
  ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  : String(d ?? '').slice(0, 10));

/**
 * Wie wird ein Tag gezaehlt? Gemeinsame Regel von Treiber (decideDay) und Vertrag
 * (contracts/catalog.mjs catalogDayExpected). `prev` = juengste Tages-Version des Sets vor
 * dem ersten Tag der Familie.
 * @param {{ family: string, priorDays: number, prev?: { scope?: string, family?: string|null, rulesVersion?: unknown } | null }} o
 * @returns {'catalog' | 'warmup-prev' | 'warmup'}
 */
export function catalogDayRule({ family, priorDays, prev = null, rulesVersion = CATALOG_RULES.version }) {
  if (priorDays >= WARMUP_DAYS) return 'catalog';
  if (prev && prev.scope === 'day' && prev.family !== family && prev.rulesVersion === rulesVersion) return 'warmup-prev';
  return 'warmup';
}

/**
 * Ersatz nach einem Fehler im Tagesentscheid: juengste Tages-Version der
 * Familie bis einschliesslich D. Nie eine Patch-Version, nie aelter als
 * FALLBACK_MAX_AGE_DAYS, nie vor dem ersten Tag der Familie. Wirft nie.
 */
async function fallbackVersion({ store, set, family, day, firstDay, rulesVersion = CATALOG_RULES.version }) {
  try {
    if (!family || !firstDay) return null;
    const v = await store.latestVersion(set, { family, beforeDay: day, inclusive: true, rulesVersion });
    if (!v || v.scope !== 'day' || !v.catalogId || !v.catalog?.comps?.length) return null;
    if (v.catalog.version !== rulesVersion) return null;
    const vDay = isoDay(v.day);
    // Fassung 2 ist je Familie eingefroren: ihre Version gilt fuer jeden Tag der
    // Familie, egal wie alt (sonst griffe der Ersatz ab dem 4. Tag nie).
    const tooOld = rulesVersion !== CLUSTER_RULES.version && vDay < addDays(day, -FALLBACK_MAX_AGE_DAYS);
    if (vDay < firstDay || tooOld || vDay > day) return null;
    return { ...v, day: vDay };
  } catch {
    return null;
  }
}

/**
 * Schalter fuer einen Zieltag aus der Box-Env (User 20.10.2026: je Brett ab 18.5).
 * COMP_CATALOG_COLLECT=1 gilt fuer jeden Tag; COMP_CATALOG_COLLECT_FROM_PATCH=18.5
 * ab dieser Patch-Familie (18.5b zaehlt mit, die Anlauftage regelt decideDay).
 * Ein Treiber ohne diese Funktion kennt die zweite Zeile nicht und sammelt
 * klassisch — Code und Env koennen in beliebiger Reihenfolge auf die Box.
 * Ungueltiger Wert → aus, mit Grund (der Treiber loggt ihn laut).
 *
 * @param {{ collect?: string, fromPatch?: string, patch?: string|null }} o
 * @returns {{ on: boolean, reason: string }}
 */
export function catalogCollectOn({ collect, fromPatch, patch }) {
  if (collect === '1') return { on: true, reason: 'collect' };
  const from = String(fromPatch ?? '').trim();
  if (!from) return { on: false, reason: 'switch-off' };
  const f = /^(\d+)\.(\d+)$/.exec(from);
  if (!f) return { on: false, reason: 'from-patch-invalid' };
  const p = /^(\d+)\.(\d+)$/.exec(patchFamily(patch));
  if (!p) return { on: false, reason: 'no-patch' };
  const cmp = Number(p[1]) - Number(f[1]) || Number(p[2]) - Number(f[2]);
  return cmp >= 0 ? { on: true, reason: 'from-patch' } : { on: false, reason: 'before-from-patch' };
}

/**
 * @returns {Promise<{ mode: 'classic' | 'catalog', reason: string, set: number, patch: string,
 *   catalogId?: number, hash?: string, catalog?: import('../../app/lib/tft-comp-catalog.mjs').Catalog }>}
 */
export async function decideDay({ day, set, patch, switchOn, store, isUnit, heroes = null, log = () => {},
  rulesVersion = CATALOG_RULES.version, buildV2 = null }) {
  const base = { set, patch };
  if (!switchOn) return { mode: 'classic', reason: 'switch-off', ...base };
  if (rulesVersion === CLUSTER_RULES.version) return decideDayV2({ day, set, patch, store, buildV2, log });
  const family = patchFamily(patch);
  let firstDay = null; // gesetzt erst nach bestandenem Anlauf — davor gibt es keinen Ersatz
  try {
    const rows = (await store.patchDays(set, family)).filter(r => r.day < day);
    const days = [...new Set(rows.map(r => r.day))];
    const famStart = days.reduce((a, b) => (b < a ? b : a), day);
    if (days.length < WARMUP_DAYS) {
      // Waehrend des ganzen Anlaufs dieselbe Version (vor dem ersten Tag der Familie).
      const prev = await store.latestVersion(set, { beforeDay: famStart });
      const usable = prev?.catalogId && prev.catalog?.comps?.length > 0
        ? { scope: prev.scope, family: prev.patch ?? prev.family, rulesVersion: prev.catalog.version } : null;
      const rule = catalogDayRule({ family, priorDays: days.length, prev: usable });
      if (rule !== 'warmup-prev') return { mode: 'classic', reason: 'warmup', ...base };
      log(`[comp-catalog] ${day}: Anlauf ${days.length + 1}/${WARMUP_DAYS}, zaehle mit Katalog ${prev.catalogId} der vorigen Patch-Familie`);
      return { mode: 'catalog', reason: 'warmup-prev', catalogId: prev.catalogId, hash: prev.hash, catalog: prev.catalog, ...base };
    }
    firstDay = famStart;

    let v = await store.version(set, family, day);
    if (!v && (await store.hasLaterDay(set, day))) {
      v = await store.latestVersion(set, { family, beforeDay: day, inclusive: true });
      if (!v) return { mode: 'classic', reason: 'gap-no-catalog', ...base };
    }
    if (!v) {
      const prev = await store.latestVersion(set, { family, beforeDay: day });
      const end = prevDay(day);
      const patches = [...new Set(rows.map(r => r.patch))];
      const t0 = Date.now();
      const { families, totalGames } = await store.loadFamilies(set, patches, days[0], end);
      log(`[comp-catalog] ${day}: Eingabe ${days[0]}..${end} in ${Math.round((Date.now() - t0) / 1000)} s gelesen`);
      const minGames = scaledMinGames(totalGames);
      const names = prev ? null : (await store.latestVersion(set, { beforeDay: day }))?.catalog ?? null;
      const catalog = prev
        ? buildCatalog(families, { isUnit, prev: prev.catalog, freeze: true, minGames })
        : buildCatalog(families, { isUnit, names, minGames });
      carryKeys(catalog, await store.usedComps(set, family, end, { rulesVersion: CATALOG_RULES.version }));
      if (heroes?.length) withHeroComps(catalog, heroes);
      if (prev && catalogHash(catalog) === prev.hash) {
        v = prev;
        log(`[comp-catalog] ${day}: Katalog unveraendert, weiter mit ${prev.catalogId}`);
      } else {
        v = await store.insertVersion({ set, family, day, catalog, inputFrom: days[0], inputTo: end, families: families.length });
        log(`[comp-catalog] ${day}: Version ${v.catalogId} (${catalog.comps.length} Comps aus ${families.length} Familien, `
          + `${prev ? `eingefroren aus ${prev.catalogId}` : 'neu'}, Mindestspiele ${minGames})`);
      }
    }
    if (!v?.catalogId || !v.catalog?.comps?.length) return { mode: 'classic', reason: 'no-catalog', ...base };
    if (v.catalog.version !== CATALOG_RULES.version) return { mode: 'classic', reason: 'rules-version', ...base };
    return { mode: 'catalog', reason: 'catalog-day', catalogId: v.catalogId, hash: v.hash, catalog: v.catalog, ...base };
  } catch (err) {
    const fb = await fallbackVersion({ store, set, family, day, firstDay });
    if (fb) {
      log(`[comp-catalog] WARNUNG Tagesentscheid fuer ${day} fehlgeschlagen, weiter mit Katalog ${fb.catalogId} vom ${fb.day}: ${err.message}`);
      return { mode: 'catalog', reason: 'error-prev', catalogId: fb.catalogId, hash: fb.hash, catalog: fb.catalog, ...base };
    }
    log(`[comp-catalog] Tagesentscheid fuer ${day} fehlgeschlagen, keine Ersatz-Version: ${err.message}`);
    return { mode: 'classic', reason: 'error', ...base };
  }
}

// --- Fassung 2 (Schwerpunkte, User 12.12.2026) ------------------------------
// Je Patch-Familie EINE Version, danach eingefroren (gleiche Comps, Namen und
// Adressen fuer den ganzen Patch). Gebaut nach dem Lauf des WARMUP_DAYS-ten
// Familientags aus dessen Explorer-Tagesdateien (buildV2, scripts/lib/
// comp-cluster-build.mjs); die Anlauftage zaehlen mit der Fassung-2-Version der
// vorigen Familie. Fehlt die Version am Katalog-Tag (Bau gescheitert), baut der
// Tagesentscheid aus den Tagen vor D; geht das nicht (Zufluss fehlt), zaehlt der
// Tag mit der juengsten Fassung-2-Version des Sets ('feed-missing-prev'), sonst
// klassisch. buildV2({ set, family, days, used }) → { catalog, reason, feedDays, families }.

async function decideDayV2({ day, set, patch, store, buildV2, log }) {
  const base = { set, patch };
  const rulesVersion = CLUSTER_RULES.version;
  const family = patchFamily(patch);
  let firstDay = null;
  try {
    const rows = (await store.patchDays(set, family)).filter(r => r.day < day);
    const days = [...new Set(rows.map(r => r.day))].sort();
    const famStart = days.reduce((a, b) => (b < a ? b : a), day);
    if (days.length < WARMUP_DAYS) {
      const prev = await store.latestVersion(set, { beforeDay: famStart, rulesVersion });
      const usable = prev?.catalogId && prev.catalog?.comps?.length > 0
        ? { scope: prev.scope, family: prev.patch ?? prev.family, rulesVersion: prev.catalog.version } : null;
      if (catalogDayRule({ family, priorDays: days.length, prev: usable, rulesVersion }) !== 'warmup-prev') return { mode: 'classic', reason: 'warmup', ...base };
      log(`[comp-catalog] ${day}: Anlauf ${days.length + 1}/${WARMUP_DAYS}, zaehle mit Katalog ${prev.catalogId} (Fassung 2) der vorigen Patch-Familie`);
      return { mode: 'catalog', reason: 'warmup-prev', catalogId: prev.catalogId, hash: prev.hash, catalog: prev.catalog, ...base };
    }
    firstDay = famStart;
    let v = await store.version(set, family, day, { rulesVersion })
      ?? await store.latestVersion(set, { family, beforeDay: day, inclusive: true, rulesVersion });
    if (!v) {
      if (await store.hasLaterDay(set, day)) return { mode: 'classic', reason: 'gap-no-catalog', ...base };
      const used = await store.usedComps(set, family, prevDay(day));
      const t0 = Date.now();
      const built = buildV2 ? await buildV2({ set, family, days, used }) : { catalog: null, reason: 'no-builder' };
      if (built?.catalog?.comps?.length) {
        v = await store.insertVersion({ set, family, day, catalog: built.catalog, inputFrom: built.feedDays[0], inputTo: built.feedDays[built.feedDays.length - 1], families: built.families });
        log(`[comp-catalog] ${day}: Version ${v.catalogId} Fassung 2 im Tagesentscheid (${built.catalog.comps.length} Comps aus ${built.feedDays.join(', ')}, ${Math.round((Date.now() - t0) / 1000)} s)`);
      } else {
        const fb = await store.latestVersion(set, { beforeDay: day, rulesVersion });
        if (fb?.catalogId && fb.catalog?.comps?.length && fb.catalog.version === rulesVersion) {
          log(`[comp-catalog] WARNUNG ${day}: Fassung 2 nicht baubar (${built?.reason ?? 'unbekannt'}), zaehle mit Katalog ${fb.catalogId} vom ${isoDay(fb.day)}`);
          return { mode: 'catalog', reason: 'feed-missing-prev', catalogId: fb.catalogId, hash: fb.hash, catalog: fb.catalog, ...base };
        }
        log(`[comp-catalog] ${day}: Fassung 2 nicht baubar (${built?.reason ?? 'unbekannt'}) und keine fruehere Version — klassisch`);
        return { mode: 'classic', reason: 'no-catalog', ...base };
      }
    }
    if (!v?.catalogId || !v.catalog?.comps?.length) return { mode: 'classic', reason: 'no-catalog', ...base };
    if (v.catalog.version !== rulesVersion) return { mode: 'classic', reason: 'rules-version', ...base };
    return { mode: 'catalog', reason: 'catalog-day', catalogId: v.catalogId, hash: v.hash, catalog: v.catalog, ...base };
  } catch (err) {
    const fb = await fallbackVersion({ store, set, family, day, firstDay, rulesVersion });
    if (fb) {
      log(`[comp-catalog] WARNUNG Tagesentscheid fuer ${day} fehlgeschlagen, weiter mit Katalog ${fb.catalogId} (Fassung 2) vom ${fb.day}: ${err.message}`);
      return { mode: 'catalog', reason: 'error-prev', catalogId: fb.catalogId, hash: fb.hash, catalog: fb.catalog, ...base };
    }
    log(`[comp-catalog] Tagesentscheid fuer ${day} fehlgeschlagen, keine Ersatz-Version: ${err.message}`);
    return { mode: 'classic', reason: 'error', ...base };
  }
}

async function buildAfterLoopV2({ day, set, patch, decision, store, buildV2, log }) {
  const rulesVersion = CLUSTER_RULES.version;
  if (decision?.mode === 'catalog' && decision.reason !== 'warmup-prev') return { built: false, reason: 'catalog-day' };
  const family = patchFamily(patch);
  if (await store.hasLaterDay(set, day)) return { built: false, reason: 'not-newest' };
  if (await store.latestVersion(set, { family, beforeDay: day, inclusive: true, rulesVersion })) return { built: false, reason: 'frozen' };
  const days = [...new Set((await store.patchDays(set, family)).filter(r => r.day <= day).map(r => r.day))].sort();
  if (!days.includes(day)) return { built: false, reason: 'no-data' };
  if (days.length < WARMUP_DAYS) return { built: false, reason: 'warmup' };
  if (!buildV2) return { built: false, reason: 'no-builder' };
  const t0 = Date.now();
  const built = await buildV2({ set, family, days, used: await store.usedComps(set, family, day) });
  if (!built?.catalog?.comps?.length) return { built: false, reason: built?.reason ?? 'empty' };
  const v = await store.insertVersion({ set, family, day, catalog: built.catalog, inputFrom: built.feedDays[0], inputTo: built.feedDays[built.feedDays.length - 1], families: built.families });
  log(`[comp-catalog] ${day}: Version ${v.catalogId} Fassung 2 nach dem Lauf (${built.catalog.comps.length} Comps aus ${built.feedDays.join(', ')}, ${Math.round((Date.now() - t0) / 1000)} s)`);
  return { built: true, catalogId: v.catalogId, comps: built.catalog.comps.length, families: built.families };
}

/** Version D nach einem klassischen Tag oder einem Anlauftag mit dem vorigen Katalog. */
export async function buildAfterLoop({ day, set, patch, decision, store, isUnit, heroes = null, log = () => {},
  rulesVersion = CATALOG_RULES.version, buildV2 = null }) {
  if (rulesVersion === CLUSTER_RULES.version) return buildAfterLoopV2({ day, set, patch, decision, store, buildV2, log });
  if (decision?.mode === 'catalog' && decision.reason !== 'warmup-prev') return { built: false, reason: 'catalog-day' };
  const family = patchFamily(patch);
  if (await store.hasLaterDay(set, day)) return { built: false, reason: 'not-newest' };
  if (await store.version(set, family, day)) return { built: false, reason: 'exists' };
  const rows = (await store.patchDays(set, family)).filter(r => r.day <= day);
  const days = [...new Set(rows.map(r => r.day))];
  if (!days.includes(day)) return { built: false, reason: 'no-data' };
  const patches = [...new Set(rows.map(r => r.patch))];
  const { families, totalGames } = await store.loadFamilies(set, patches, days[0], day);
  const own = await store.latestVersion(set, { family, beforeDay: day });
  const names = own?.catalog ?? (await store.latestVersion(set, { beforeDay: day }))?.catalog ?? null;
  const minGames = scaledMinGames(totalGames);
  // Klassischer Zwischentag nach dem Anlauf: die Familie hat je Brett gezaehlte
  // Tage, ihre Comps bleiben fest (nie frei neu bauen).
  const used = await store.usedComps(set, family, day, { rulesVersion: CATALOG_RULES.version });
  const warm = days.filter(d => d < day).length < WARMUP_DAYS;
  const freeze = !warm && used.length > 0 && own?.catalog?.version === CATALOG_RULES.version;
  const catalog = freeze
    ? buildCatalog(families, { isUnit, prev: own.catalog, freeze: true, minGames })
    : buildCatalog(families, { isUnit, names, minGames });
  if (catalog.comps.length === 0) return { built: false, reason: 'empty' };
  carryKeys(catalog, used);
  if (heroes?.length) withHeroComps(catalog, heroes);
  if (own && catalogHash(catalog) === own.hash) return { built: false, reason: 'unchanged' };
  const v = await store.insertVersion({ set, family, day, catalog, inputFrom: days[0], inputTo: day, families: families.length });
  log(`[comp-catalog] ${day}: Version ${v.catalogId} nach dem Lauf (${catalog.comps.length} Comps aus ${families.length} Familien, `
    + `${totalGames} Spiele, Mindestspiele ${minGames})`);
  return { built: true, catalogId: v.catalogId, comps: catalog.comps.length, families: families.length };
}

/**
 * Inhalt der Katalog-Datei fuer die Kinder (--catalog). `heroes`: Helden-Bretter
 * in die Helden-Comps umlegen (Schalter COMP_HERO_COLLECT; wirkt nur, wenn der
 * Katalog Helden-Comps hat).
 */
export function catalogFileBody({ day, decision, heroes = false }) {
  const rv = decision.catalog.version;
  return {
    // Fassung 1 bleibt bei Protokoll 3: ein Treiber mit altem Code und Kinder mit
    // neuem (oder umgekehrt, Deploy mitten im Lauf) lesen dieselbe Datei.
    protocol: rv === CATALOG_RULES.version ? 3 : CATALOG_FILE_PROTOCOL,
    heroes: heroes === true,
    rulesVersion: rv,
    assignVersion: ASSIGN_BY_RULES.get(rv) ?? null,
    set: decision.set,
    patch: decision.patch,
    day,
    catalogId: decision.catalogId,
    hash: decision.hash,
    comps: decision.catalog.comps,
    ...(decision.catalog.model ? { model: decision.catalog.model } : {}),
  };
}

/**
 * Katalog-Datei im Kind pruefen. Falsch → { ok: false } und das Kind endet mit
 * Exit 3 (der Treiber schreibt die Datei neu und wiederholt einmal).
 */
export function checkCatalogFile(body, { set, patch, day }) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'keine Katalog-Datei' };
  const v1Old = body.protocol === 3 && body.rulesVersion === CATALOG_RULES.version;
  if (body.protocol !== CATALOG_FILE_PROTOCOL && !v1Old) return { ok: false, error: `Protokoll ${body.protocol} statt ${CATALOG_FILE_PROTOCOL}` };
  if (!KNOWN_RULES.has(body.rulesVersion)) return { ok: false, error: `Regeln ${body.rulesVersion} unbekannt (${[...KNOWN_RULES].join('/')})` };
  const wantAssign = ASSIGN_BY_RULES.get(body.rulesVersion);
  if (body.assignVersion !== wantAssign) return { ok: false, error: `Zuordnung ${body.assignVersion} statt ${wantAssign}` };
  if (body.rulesVersion === CLUSTER_RULES.version && !Array.isArray(body.model?.columns)) return { ok: false, error: 'Fassung 2 ohne Modell' };
  if (typeof body.heroes !== 'boolean') return { ok: false, error: 'Helden-Angabe fehlt' };
  if (body.set !== set || body.patch !== patch || body.day !== day) {
    return { ok: false, error: `Datei fuer ${body.set}/${body.patch}/${body.day}, Lauf ${set}/${patch}/${day}` };
  }
  if (!Number.isInteger(body.catalogId) || body.catalogId <= 0) return { ok: false, error: 'Katalog-Kennung fehlt' };
  if (!Array.isArray(body.comps) || body.comps.length === 0) return { ok: false, error: 'Katalog ohne Comps' };
  const catalog = { version: body.rulesVersion, comps: body.comps, ...(body.model ? { model: body.model } : {}) };
  if (catalogHash(catalog) !== body.hash) return { ok: false, error: 'Pruefsumme passt nicht' };
  return { ok: true, catalog, catalogId: body.catalogId, hash: body.hash, heroes: body.heroes };
}

// --- Tagesentscheid im Treiber: Datei, Wiederholung, Zurueckstellen ---------
// Vorfall 09.12.2026: der Nachhol-Lauf um 12:33 MEZ erreichte die Datenbank
// kurz nicht und zaehlte vn2 klassisch, obwohl der Cursor Katalog 71 festhielt
// und die passende Datei comp-catalog-2026-12-08.json daneben lag — ein
// gemischter Tag, Rising war leer. Seither (User 09.12.2026, hoechstens 3
// Zurueckstellungen, danach die Datei vom Vortag):
//  1. Cursor-Entscheid Katalog + gueltige lokale Datei → ohne Datenbank.
//  2. Sonst Datenbank mit Wiederholung; neue Versuche nur innerhalb von
//     DECIDE_RETRY_BUDGET_MS. 'error' aus decideDay gilt als voruebergehend
//     und wird nie gespeichert.
//  3. Weiter voruebergehend → Lauf zurueckstellen (Exit DEFER_EXIT_CODE, ohne
//     Fehlversuch). Der Zaehler im Cursor steigt nur bei mindestens
//     DEFER_COUNT_GAP_MS Abstand: catchup startet sofort einen Nachhol-Lauf,
//     der soll nicht mitzaehlen.
//  4. Nach DEFER_MAX Zurueckstellungen: neueste gueltige lokale Katalog-Datei
//     der letzten PREV_FILE_MAX_AGE_DAYS Tage (gleiches Set, Regeln, Zuordnung,
//     Pruefsumme), sonst klassisch — gespeichert und laut.
//  5. Dauerhafte Fehler (Katalog weg, Pruefsumme, Regeln geaendert, Datei von
//     den Sammlern DEFER_MAX-mal abgelehnt) → klassisch, laut. Waren schon
//     Regionen mit Katalog fertig, ist der Tag gemischt; der Vertrag
//     daily-crawl/comp-catalog-days meldet das rot.
//  6. Patch-Name innerhalb derselben Familie umbenannt (18.5 → 18.5b): der
//     Entscheid bleibt, nur mit dem neuen Namen.
// Abhaengigkeiten werden hereingereicht (testbar ohne Datenbank und Dateien).

export const DECIDE_RETRY_BUDGET_MS = 15 * 60_000;
export const DECIDE_RETRY_WAIT_MS = 60_000;
export const DEFER_MAX = 3;
export const DEFER_COUNT_GAP_MS = 60 * 60_000;
export const DEFER_EXIT_CODE = 75;
export const PREV_FILE_MAX_AGE_DAYS = 3;

/**
 * Zurueckstell-Zaehler fortschreiben. Er steigt nur, wenn die letzte gezaehlte
 * Zurueckstellung mindestens `gapMs` her ist (oder es noch keine gab).
 * @returns {{ count: number, lastAt: string, reason: string }}
 */
export function nextDeferral(prev, { now, reason, gapMs = DEFER_COUNT_GAP_MS }) {
  const count = Number.isInteger(prev?.count) && prev.count > 0 ? prev.count : 0;
  const lastMs = Date.parse(prev?.lastAt ?? '');
  if (count === 0 || !Number.isFinite(lastMs) || now - lastMs >= gapMs) {
    return { count: count + 1, lastAt: new Date(now).toISOString(), reason };
  }
  return { count, lastAt: prev.lastAt, reason };
}

const tryRead = (readFile, d) => { try { return readFile(d) ?? null; } catch { return null; } };

/**
 * Neueste gueltige lokale Katalog-Datei vor `day` (hoechstens `maxAgeDays`
 * Tage zurueck, gleiches Set), geprueft gegen ihren eigenen Tag und Patch.
 * rulesVersion: nur Dateien dieser Fassung (am Umschalttag nie die Datei der
 * anderen Fassung vom Vortag, logic-flow-critic 12.12.2026); null = jede.
 */
export function prevDayCatalogFile({ day, set, readFile, maxAgeDays = PREV_FILE_MAX_AGE_DAYS, rulesVersion = null }) {
  for (let i = 1; i <= maxAgeDays; i++) {
    const d = addDays(day, -i);
    const body = tryRead(readFile, d);
    if (!body || body.set !== set) continue;
    const chk = checkCatalogFile(body, { set, patch: body.patch, day: d });
    if (chk.ok && rulesVersion != null && chk.catalog?.version !== rulesVersion) continue;
    if (chk.ok) return { day: d, ...chk };
  }
  return null;
}

/** Letzter Rueckfall nach DEFER_MAX Zurueckstellungen (oder wenn der Zaehler nicht speicherbar ist). */
export function catalogDayFallback({ day, set, patch, readFile, why, warn = () => {}, rulesVersion = null }) {
  const prev = prevDayCatalogFile({ day, set, readFile, rulesVersion });
  if (prev) {
    warn(`[comp-catalog] ${day}: ${why} — zaehle mit Katalog ${prev.catalogId} aus der Datei vom ${prev.day}`);
    return {
      kind: 'use',
      decision: { mode: 'catalog', reason: 'deferred-prev-file', catalogId: prev.catalogId, hash: prev.hash, set, patch },
      catalog: prev.catalog,
      save: true,
    };
  }
  warn(`[comp-catalog] ${day}: ${why} — keine gueltige Katalog-Datei der letzten ${PREV_FILE_MAX_AGE_DAYS} Tage, zaehle klassisch`);
  return { kind: 'use', decision: { mode: 'classic', reason: 'deferred-max', set, patch }, catalog: null, save: true };
}

/**
 * Tagesentscheid fuer den Treiber (Regeln oben).
 * @param {{ day: string, set: number, patch: string,
 *   cursorDecision?: object|null, deferral?: { count: number, lastAt: string, reason: string }|null,
 *   readFile: (day: string) => object|null, loadById: (id: number) => Promise<{ hash: string, catalog: object }|null>,
 *   decide: () => Promise<object>, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *   log?: (m: string) => void, warn?: (m: string) => void, retryBudgetMs?: number, retryWaitMs?: number }} o
 * @returns {Promise<{ kind: 'use', decision: object, catalog: object|null, save: boolean }
 *   | { kind: 'defer', reason: string, deferral: { count: number, lastAt: string, reason: string } }>}
 */
export async function resolveCatalogDay({
  day, set, patch, cursorDecision = null, deferral = null, readFile, loadById, decide,
  now = () => Date.now(), sleep = ms => new Promise(res => setTimeout(res, ms)),
  log = () => {}, warn = () => {},
  retryBudgetMs = DECIDE_RETRY_BUDGET_MS, retryWaitMs = DECIDE_RETRY_WAIT_MS, rulesVersion = null,
}) {
  const classic = (reason, save) => ({ kind: 'use', decision: { mode: 'classic', reason, set, patch }, catalog: null, save });
  const catalogUse = (d, catalog, save) => ({
    kind: 'use',
    decision: { mode: 'catalog', reason: d.reason, catalogId: d.catalogId, hash: d.hash, set, patch },
    catalog,
    save,
  });

  // fn liefert { ok: true, value } oder { ok: false, why }; Werfen gilt als voruebergehend.
  const withRetry = async (what, fn) => {
    const deadline = now() + retryBudgetMs;
    let why = 'unbekannt';
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fn();
        if (res.ok) return res;
        why = res.why;
      } catch (err) {
        why = err?.message ?? String(err);
      }
      if (now() + retryWaitMs > deadline) return { ok: false, why };
      warn(`[comp-catalog] ${day}: ${what} fehlgeschlagen (Versuch ${attempt}): ${why} — neuer Versuch in ${Math.round(retryWaitMs / 1000)} s`);
      await sleep(retryWaitMs);
    }
  };

  const deferOrFallback = why => {
    if ((deferral?.count ?? 0) >= DEFER_MAX) {
      return catalogDayFallback({ day, set, patch, readFile, why: `nach ${DEFER_MAX} Zurueckstellungen weiter ${why}`, warn, rulesVersion });
    }
    return { kind: 'defer', reason: why, deferral: nextDeferral(deferral, { now: now(), reason: why }) };
  };

  const cd = cursorDecision;
  if (cd) {
    const sameLabel = cd.set === set && cd.patch === patch;
    const sameFamily = cd.set === set && patchFamily(cd.patch) === patchFamily(patch);
    if (!sameLabel && !sameFamily) {
      warn(`[comp-catalog] Entscheid aus der Cursor-Datei gilt fuer ${cd.set}/${cd.patch}, Lauf ${set}/${patch} — klassisch`);
      return classic('label-changed', false);
    }
    if (!sameLabel) log(`[comp-catalog] ${day}: Patch-Name ${cd.patch} → ${patch} in derselben Familie, Entscheid bleibt`);
    if (cd.mode !== 'catalog') return classic(cd.reason, !sameLabel);
    if (deferral?.reason === 'catalog-rejected' && (deferral.count ?? 0) >= DEFER_MAX) {
      warn(`[comp-catalog] ${day}: Katalog-Datei ${deferral.count}-mal von den Sammlern abgelehnt — zaehle klassisch`);
      return classic('catalog-rejected', true);
    }
    const chk = (() => {
      const body = tryRead(readFile, day);
      return body ? checkCatalogFile(body, { set, patch: cd.patch, day }) : null;
    })();
    if (chk?.ok && chk.catalogId === cd.catalogId && chk.hash === cd.hash) {
      log(`[comp-catalog] ${day}: Katalog ${cd.catalogId} aus der lokalen Datei, ohne Datenbank`);
      return catalogUse(cd, chk.catalog, !sameLabel);
    }
    const got = await withRetry(`Katalog ${cd.catalogId} lesen`, async () => ({ ok: true, value: await loadById(cd.catalogId) }));
    if (!got.ok) return deferOrFallback(`Katalog ${cd.catalogId} nicht lesbar: ${got.why}`);
    const v = got.value;
    if (!v || v.hash !== cd.hash || !v.catalog?.comps?.length) {
      warn(`[comp-catalog] ${day}: Katalog ${cd.catalogId} aus der Cursor-Datei fehlt in der Datenbank oder passt nicht — zaehle klassisch`);
      return classic('cursor-catalog-missing', false);
    }
    if (!KNOWN_RULES.has(v.catalog.version)) {
      warn(`[comp-catalog] ${day}: Katalog ${cd.catalogId} hat Regeln ${v.catalog.version}, der Code kennt ${[...KNOWN_RULES].join('/')} — zaehle klassisch`);
      return classic('rules-changed', false);
    }
    return catalogUse(cd, v.catalog, !sameLabel);
  }

  const got = await withRetry('Tagesentscheid', async () => {
    const d = await decide();
    if (!d || (d.mode === 'classic' && d.reason === 'error')) return { ok: false, why: 'Datenbank-Fehler im Tagesentscheid' };
    return { ok: true, value: d };
  });
  if (!got.ok) return deferOrFallback(got.why);
  const d = got.value;
  if (d.mode === 'catalog') return catalogUse(d, d.catalog ?? null, true);
  return classic(d.reason, true);
}

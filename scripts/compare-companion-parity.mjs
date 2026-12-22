#!/usr/bin/env node
// Abnahme vor dem App-Bau (Plan Phase 2, S8): vergleicht live, was die Website
// zeigt, mit dem, was die Companion-Huellen der App liefern — fuer mehrere
// Filter. Erwartet wird jeweils mit den Funktionen der Website-Seiten auf den
// Rohdaten ihrer Routen gerechnet; die Huelle muss dasselbe liefern
// (Reihenfolge, Buchstaben, Spiele, Werte auf ihre Rundung).
//
// Lauf:  node --import ./scripts/lib/ts-test-hook.mjs scripts/compare-companion-parity.mjs [--base=https://www.metastats.gg]
// Exit 1 bei jeder Abweichung, 2 wenn eine Abfrage scheitert.

const BASE = (process.argv.find(a => a.startsWith('--base='))?.slice(7) || 'https://www.metastats.gg').replace(/\/$/, '');
const R = new URL('../app/lib/', import.meta.url).href;
const { filtersToApiQueryString } = await import(R + 'tft-filters.ts');
const { unitShownIds, unitsTieredFirst } = await import(R + 'tft-unit-list.ts');
const { tierLetterOf } = await import(R + 'tft-tier-letter.ts');
const { filterItems, groupItemsByTier } = await import(R + 'tft-item-tier-rows.ts');
const { groupItemTierRows } = await import(R + 'tft-item-tier-core.ts');
const { buildCompFamilies, currentSetFamilies } = await import(R + 'tft-comp-families.ts');
const { unlockRowsOf, unlockLabels, sortUnlockRows } = await import(R + 'tft-unlock-rows.ts');
const { normalizeLootTables } = await import(R + 'tft-loot-tables.ts');

const FILTERS = [
  { region: 'all', bucket: 'all', days: 3 },
  { region: 'euw1', bucket: 'diamond_plus', days: 3 },
  { region: 'kr', bucket: 'master_plus', days: 7 },
];

const cb = () => `cb=${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
async function get(path) {
  const url = `${BASE}${path}${path.includes('?') ? '&' : '?'}${cb()}`;
  const r = await fetch(url, { headers: { 'user-agent': 'metastats-parity-check' } });
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${path}`), { fetchFail: true });
  return r.json();
}

const problems = [];
const ok = [];
function same(label, expected, actual) {
  const a = JSON.stringify(expected);
  const b = JSON.stringify(actual);
  if (a === b) { ok.push(label); return; }
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  problems.push(`${label}\n    Website: …${a.slice(Math.max(0, i - 60), i + 80)}\n    Huelle:  …${b.slice(Math.max(0, i - 60), i + 80)}`);
}
const r2 = v => (v == null ? null : Number(v.toFixed(2)));

let assets;
try {
  assets = await get('/tft-assets.json');
  for (const f of FILTERS) {
    const tag = `${f.region}/${f.bucket}/${f.days}`;
    // Leerer Filter beweist nichts: dann laut melden statt still „gleich".
    const api = filtersToApiQueryString({ patch: 'current', bucket: f.bucket, days: f.days, region: f.region, velocity: 0 });
    const wq = `list=2&region=${f.region}&bucket=${f.bucket}&days=${f.days}`;

    // Tages-Pfeile der Comp-Uebersicht (App ab 0.11.2): dieselbe Antwort wie die Website.
    const [cl, cd] = await Promise.all([get(`/api/companion/v1/comps?${wq}&tiers=2`), get(`/api/companion/v1/delta?entity=comp&region=${f.region}&bucket=${f.bucket}&tiles=days`)]);
    const wd = await get(`/api/tft/comps/day-delta?region=${f.region}&bucket=${f.bucket}&end=${cl.filters.dataEnd}`);
    if (!wd.hasData) problems.push(`Tages-Pfeile ${tag}: Website ohne Daten — Filter taugt nicht als Probe`);
    same(`Tages-Pfeile ${tag}`, { days: wd.days, comps: wd.comps }, cd.dayTiles);

    // Units (/tft/units): gezeigte Formen, Buchstaben zuerst, Buchstabe, Spiele.
    const [wu, cu] = await Promise.all([get(`/api/tft/units?${api}`), get(`/api/companion/v1/units?${wq}`)]);
    if (!(wu.units ?? []).length) problems.push(`units ${tag}: Website ohne Daten — Filter taugt nicht als Probe`);
    const shown = unitShownIds(wu.units ?? [], assets);
    const exp = unitsTieredFirst((wu.units ?? []).filter(u => shown.has(u.characterId)));
    const appUnits = (cu.units ?? []).filter(u => u.games > 0);
    same(`units ${tag}: Reihenfolge`, exp.map(u => u.characterId), appUnits.map(u => u.id));
    same(`units ${tag}: Buchstaben`, exp.map(u => tierLetterOf({ avgPlacement: u.avgPlacement, games: u.games }, 'units')), appUnits.map(u => u.tier));
    same(`units ${tag}: Ø`, exp.map(u => r2(u.avgPlacement)), appUnits.map(u => u.avg));
    // Pickrate wie angezeigt: Seite (pickRate*100).toFixed(1), App dasselbe auf dem gelieferten Wert.
    const pct1 = v => (v == null ? '—' : (v * 100).toFixed(1));
    same(`units ${tag}: Pickrate`, exp.map(u => pct1(u.pickRate)), appUnits.map(u => pct1(u.pick)));

    // Unlocks (/tft/unlocks): Werte ueber alle Formen, Reihenfolge der Seite.
    const ur = unlockRowsOf(assets, wu.units ?? []);
    const labels = unlockLabels(ur, r => r.ch.name || r.id, tr => tr);
    const expU = sortUnlockRows(ur, r => labels.get(r.id) ?? r.id, 'en');
    same(`unlocks ${tag}: Reihenfolge`, expU.map(r => r.id), (cu.unlocks ?? []).map(r => r.id));
    same(`unlocks ${tag}: Spiele + Ø`, expU.map(r => [r.games, r2(r.avgPlacement)]), (cu.unlocks ?? []).map(r => [r.games, r.avg]));

    // Items (/tft/items): Reihen S+ … C / — je Sortierung.
    const [wi, ci] = await Promise.all([get(`/api/tft/items?${api}`), get(`/api/companion/v1/items?${wq}`)]);
    for (const sort of ['avg', 'top4', 'win', 'pick', 'games']) {
      const web = groupItemsByTier(filterItems(wi.items ?? [], { type: [], search: '', assets, lang: 'en' }), { assets, sort })
        .map(r => [r.tier, r.items.map(i => i.apiName)]);
      const app = groupItemTierRows(ci.items ?? [], { stats: r => ({ ...r, rank: r.ord?.[sort] }), tierOf: r => r.tier, kindOf: r => r.kind, sort })
        .map(r => [r.tier, r.items.map(i => i.id)]);
      same(`items ${tag}: Reihen nach ${sort}`, web, app);
    }

    // Comps (/tft/comps): Familien, Reihenfolge nach Ø, Familien-Ø.
    const [wc, cc] = await Promise.all([get(`/api/tft/comps?${api}&source=data`), get(`/api/companion/v1/comps?${wq}`)]);
    const fams = currentSetFamilies(buildCompFamilies(wc.comps ?? [], 'avg', assets), assets);
    same(`comps ${tag}: Familien`, fams.map(fm => fm.familyKey), (cc.comps ?? []).map(c => c.key));
    const keys = new Set((cc.comps ?? []).map(c => c.key));
    same(`comps ${tag}: unlockComps zeigen auf Comps der Liste`, true, Object.values(cc.unlockComps ?? {}).flat().every(k => keys.has(k)));
  }

  // Tabellen (/tft/tools/tables): gleiche Abschnitte (ohne Augments), Tabellen, Zeilen.
  const file = await get(`/tft-loot-tables-${assets.set}.json`);
  const loot = normalizeLootTables(file);
  for (const lang of ['de', 'ko']) {
    const ct = await get(`/api/companion/v1/tables?lang=${lang}`);
    const exp = loot.sections.filter(s => s.key !== 'augments').map(s => [s.key, s.tables.map(t => [t.key, t.subs.map(x => x.rows.length)])]);
    same(`tables ${lang}: Abschnitte/Tabellen/Zeilen`, exp, (ct.sections ?? []).map(s => [s.key, s.tables.map(t => [t.key, t.subs.map(x => x.rows.length)])]));
  }

  // Nachschlagewerte v2: Unlock-Bedingungen fuer alle Unlock-Units, Item-Texte fuer alle Items.
  const lk = await get('/api/companion/v1/lookups?v=2&lang=de');
  const expUnlocks = Object.entries(assets.champions).filter(([, c]) => c?.unlock === true && !c.aliasOf && c.unlockInfo).map(([id]) => id).sort();
  same('lookups v2: Unlock-Units', expUnlocks, Object.keys(lk.unlocks ?? {}).sort());
} catch (e) {
  console.error(`Abfrage gescheitert: ${e.message}`);
  process.exit(2);
}

console.log(`${ok.length} gleich, ${problems.length} abweichend (${BASE})`);
for (const p of problems) console.log(`✗ ${p}`);
process.exit(problems.length ? 1 : 0);

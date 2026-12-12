// Tests fuer den Vertrag comp-catalog-days (scripts/lib/contracts.mjs). Nur die
// reine Auswertung — Supabase fasst der Pruefer selbst an.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCompCatalogDays, evaluateCompCatalogWindow, evaluateCompCoverage } from './contracts.mjs';

const DAY = '2026-10-24';
const cov = (region, boards, games, avg = 4.5, rest = null) => ({ region, day: DAY, boards, games, sumPlacement: Math.round(games * avg), rest });

test('comp-coverage: jedes Brett in einer Comp, Schnitt 4,50 = gruen', () => {
  assert.equal(evaluateCompCoverage({ regions: [] }).status, 'ok');
  const r = evaluateCompCoverage({ regions: [cov('euw1', 10_000, 9_990, 4.5, 230), cov('kr', 20_000, 20_000, 4.5, 400)] });
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /29990 von 30000 Brettern in Comps \(99\.97 %\), Schnitt 4\.500, 2\.10 % unfertige Bretter/);
  assert.equal(evaluateCompCoverage({ regions: [cov('euw1', 10_000, 10_000)] }).status, 'ok', 'ohne rest_boards');
});

test('comp-coverage: eine Region unter 99,5 % oder ueber 100,5 % = rot, auch wenn die Summe passt', () => {
  const low = evaluateCompCoverage({ regions: [cov('euw1', 100_000, 100_000), cov('la1', 1000, 960)] });
  assert.equal(low.status, 'broken');
  assert.match(low.detail, /la1 2026-10-24 96\.00 %/);
  assert.equal(evaluateCompCoverage({ regions: [cov('euw1', 1000, 1010)] }).status, 'broken', 'doppelt gezaehlt');
  assert.equal(evaluateCompCoverage({ regions: [cov('euw1', 1000, 0)] }).status, 'broken', 'Zeilen fehlen ganz');
});

test('comp-coverage: Schnitt daneben = rot, viele unfertige Bretter = gelb', () => {
  assert.equal(evaluateCompCoverage({ regions: [cov('euw1', 10_000, 10_000, 4.43)] }).status, 'broken');
  const warn = evaluateCompCoverage({ regions: [cov('euw1', 10_000, 10_000, 4.5, 800)] });
  assert.equal(warn.status, 'warn');
  assert.match(warn.detail, /8\.00 % unfertige Bretter \(Grenze 5 %\)/);
});

// Je Region eine Zeile je Rang (wie crawl_meta), hier zwei.
const meta = (regions, catalogId) => regions.flatMap(region => [
  { region, catalog_id: catalogId }, { region, catalog_id: catalogId },
]);

test('comp-catalog-days: ohne Katalog-Tag gruen, ohne Tag uebersprungen', () => {
  const r = evaluateCompCatalogDays({ day: DAY, metaRows: meta(['euw1', 'kr'], null), perfectByRegion: new Map() });
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /noch kein Katalog-Tag \(2 Regionen/);
  assert.equal(evaluateCompCatalogDays({ day: null, metaRows: [], perfectByRegion: new Map() }).status, 'skipped');
});

test('comp-catalog-days: Katalog-Tag erwartet, aber alles klassisch = rot; nicht erwartet = gruen', () => {
  const r = evaluateCompCatalogDays({ day: DAY, metaRows: meta(['euw1', 'kr'], null), perfectByRegion: new Map(), expected: { patch: '18.5', priorDays: 3 } });
  assert.equal(r.status, 'broken');
  assert.match(r.detail, /Katalog-Tag erwartet \(Patch 18\.5, 3 fruehere Tage.*alle 2 Regionen klassisch/);
  assert.equal(evaluateCompCatalogDays({ day: DAY, metaRows: meta(['euw1'], null), perfectByRegion: new Map(), expected: null }).status, 'ok');
  // Markiert ist er gelaufen: die Erwartung aendert dann nichts.
  const done = evaluateCompCatalogDays({ day: DAY, metaRows: meta(['euw1'], 7), perfectByRegion: new Map([['euw1', 9]]), expected: { patch: '18.5', priorDays: 3 } });
  assert.equal(done.status, 'ok');
});

test('comp-catalog-days: alle markiert mit Perfekt-Zaehlern = gruen', () => {
  const r = evaluateCompCatalogDays({ day: DAY, metaRows: meta(['euw1', 'kr'], 7), perfectByRegion: new Map([['euw1', 900], ['kr', 1200]]) });
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /2 Regionen markiert/);
});

test('comp-catalog-days: eine Region klassisch = rot (gemischt, seit 09.12.2026), ein Rang markiert reicht (bool_or)', () => {
  const rows = [...meta(['euw1'], 7), ...meta(['kr'], null)];
  const r = evaluateCompCatalogDays({ day: DAY, metaRows: rows, perfectByRegion: new Map([['euw1', 900]]) });
  assert.equal(r.status, 'broken');
  assert.equal(r.detail, `${DAY} gemischt gezaehlt, klassisch: kr — mit scripts/recount-comp-day.mjs nachzaehlen`);
  const partly = [{ region: 'euw1', catalog_id: 7 }, { region: 'euw1', catalog_id: null }];
  assert.equal(evaluateCompCatalogDays({ day: DAY, metaRows: partly, perfectByRegion: new Map([['euw1', 5]]) }).status, 'ok');
});

test('comp-catalog-days: markierte Region ohne Perfekt-Zaehler = rot, schlaegt gelb', () => {
  const rows = [...meta(['euw1', 'na1'], 7), ...meta(['kr'], null)];
  const r = evaluateCompCatalogDays({ day: DAY, metaRows: rows, perfectByRegion: new Map([['euw1', 900], ['na1', 0]]) });
  assert.equal(r.status, 'broken');
  assert.match(r.detail, /ohne Perfekt-Zaehler: na1$/);
});

test('comp-catalog-days ueber 3 Tage: gemischter Vortag = rot, auch wenn der neueste Tag gruen ist (vn2 08.12.)', () => {
  const ok = { day: '2026-12-09', metaRows: meta(['euw1', 'vn2'], 72), perfectByRegion: new Map([['euw1', 9], ['vn2', 9]]) };
  const mixed = { day: '2026-12-08', metaRows: [...meta(['euw1'], 71), ...meta(['vn2'], null)], perfectByRegion: new Map([['euw1', 1]]) };
  const classicDay = { day: '2026-12-07', metaRows: meta(['euw1', 'vn2'], null), perfectByRegion: new Map() };
  const r = evaluateCompCatalogWindow([ok, mixed, classicDay]);
  assert.equal(r.status, 'broken');
  assert.equal(r.detail, '2026-12-08 gemischt gezaehlt, klassisch: vn2 — mit scripts/recount-comp-day.mjs nachzaehlen');
  const green = evaluateCompCatalogWindow([ok, classicDay]);
  assert.equal(green.status, 'ok');
  assert.match(green.detail, /^2026-12-09 Katalog-Tag/);
  assert.equal(evaluateCompCatalogWindow([]).status, 'skipped');
  // Zwei kaputte Tage: beide im Text
  const two = evaluateCompCatalogWindow([mixed, { ...mixed, day: '2026-12-06' }]);
  assert.match(two.detail, /^2026-12-08 .* \| 2026-12-06 /);
});

test('Register: comp-catalog-days schaut 3 Tage zurueck und laeuft am Ende des Nachtlaufs', async () => {
  const { readFileSync } = await import('node:fs');
  const reg = JSON.parse(readFileSync(new URL('../../infra/contracts.json', import.meta.url), 'utf8'));
  const c = (reg.contracts || reg).find(x => x.id === 'daily-crawl/comp-catalog-days');
  assert.equal(c.lookbackDays, 3);
  const driver = readFileSync(new URL('../crawl-allranks-all-regions.mjs', import.meta.url), 'utf8');
  assert.match(driver, /'daily-crawl\/comp-catalog-days',\s*\]\)\.catch/);
});

test('comp-catalog-days: Tag in anderer Fassung als der Sammler = gelb, gleiche Fassung gruen', () => {
  const rows = (rv) => meta(['euw1', 'kr'], 74).map(m => ({ ...m, rules_version: rv }));
  const perfect = new Map([['euw1', 5], ['kr', 5]]);
  const off = evaluateCompCatalogDays({ day: DAY, metaRows: rows(1), perfectByRegion: perfect, fassung: 2 });
  assert.equal(off.status, 'warn');
  assert.match(off.detail, /Fassung 1 gezaehlt, der Sammler steht auf Fassung 2/);
  assert.equal(evaluateCompCatalogDays({ day: DAY, metaRows: rows(2), perfectByRegion: perfect, fassung: 2 }).status, 'ok');
  assert.equal(evaluateCompCatalogDays({ day: DAY, metaRows: rows(null), perfectByRegion: perfect, fassung: 1 }).status, 'ok', 'fehlt = Fassung 1');
  assert.equal(evaluateCompCatalogDays({ day: DAY, metaRows: rows(2), perfectByRegion: perfect }).status, 'ok', 'ohne Sammler-Env keine Pruefung');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CompanionComp, CompanionCompsResponse } from '../../../../app/lib/companion-types.ts';
import { ADV_DEFAULT } from '../../../../app/lib/tft-comp-adv-core.ts';
import {
  FILTER_DEFAULT, normalizeFilter, filterSig, listPath, vsPath, withVariant, visibleComps, atlasComps, pinFrom, pinVerdict,
} from './comp-list.ts';

const comp = (key: string, p: Partial<CompanionComp> = {}): CompanionComp => ({
  key, slug: `${key}-slug`, name: key, trait: 'T', carries: [], itemCarriers: [], tier: 'A',
  avg: 4.5, top4: 0.5, win: 0.12, pick: 0.02, games: 100, traitLevel: 1, avgLevel: 8, units: [], ...p,
});
const resp = (comps: CompanionComp[], filters: Partial<CompanionCompsResponse['filters']> = {}, set = 19): CompanionCompsResponse => ({
  v: 1, set, patch: '19.1b', filters: { region: 'all', bucket: 'all', days: 3, patch: 'current', ...filters },
  generatedAt: '', comps, full: true,
});

test('normalizeFilter: Unsinn faellt auf den Standard, Westen/Asien = alle Regionen', () => {
  assert.deepEqual(normalizeFilter(null), FILTER_DEFAULT);
  assert.deepEqual(normalizeFilter(undefined, 'euw1').region, 'euw1');
  assert.equal(normalizeFilter({}, 'west').region, 'all');
  const f = normalizeFilter({ patch: '../x', bucket: 'GOLD!', days: 12, sort: 'bogus', adv: { avgPlaceMax: 'x', gamesMin: 300, costGroup: 'cheap' } });
  assert.deepEqual(f, { ...FILTER_DEFAULT, adv: { ...ADV_DEFAULT, gamesMin: 300 } });
  // Ab 0.10 keine Patch-Wahl: ein gespeicherter Patch aus 0.9 faellt auf den aktuellen.
  assert.equal(normalizeFilter({ patch: '19.1b', bucket: 'master_plus', days: 7 }).patch, 'current');
  assert.equal(normalizeFilter({ patch: 'previous' }).patch, 'current');
  assert.equal(normalizeFilter({ sort: 'velocity' }).sort, 'velocity');
});

test('Trending: nach Δ (beste Verbesserung zuerst, ohne Δ ans Ende), ohne Paar nach Ø', () => {
  const a = comp('a', { avg: 4.1 }); const b = comp('b', { avg: 4.3 }); const c = comp('c', { avg: 4.0 });
  const d: Record<string, number | null> = { a: 0.2, b: -0.3, c: null };
  const f = { ...FILTER_DEFAULT, sort: 'velocity' as const };
  assert.deepEqual(visibleComps(resp([a, b, c]), f, '', null, x => d[x.key]).map(x => x.key), ['b', 'a', 'c']);
  assert.deepEqual(visibleComps(resp([a, b, c]), f, '', null).map(x => x.key), ['c', 'a', 'b']);
});

test('Adressen: Sortierung und Erweitert gehen nicht an den Server', () => {
  const f = { ...FILTER_DEFAULT, sort: 'pick' as const, adv: { ...ADV_DEFAULT, gamesMin: 200 } };
  assert.equal(filterSig(f), filterSig(FILTER_DEFAULT));
  assert.equal(listPath(FILTER_DEFAULT), '/api/companion/v1/comps?list=2&patch=current&bucket=all&days=3&region=all&tiers=2');
  assert.match(vsPath(FILTER_DEFAULT), /&part=vs$/);
});

test('Liste: Erweitert vor dem Schnitt auf 40, Suche hebt den Schnitt auf', () => {
  // 45 Comps; die 5 mit den wenigsten Spielen sind Reroll (Kosten 1).
  const comps = Array.from({ length: 45 }, (_, i) => comp(`k${String(i).padStart(2, '0')}`, { games: 1000 - i, cost: i >= 40 ? 1 : 4, avg: 4 + i / 100 }));
  const r = resp(comps);
  assert.equal(visibleComps(r, FILTER_DEFAULT, '', null).length, 40);
  // Reroll: alle 5 sichtbar (die Seite filtert vor dem Schnitt).
  assert.equal(visibleComps(r, { ...FILTER_DEFAULT, adv: { ...ADV_DEFAULT, costGroup: 'reroll' } }, '', null).length, 5);
  // Suche findet auch Comp 44 jenseits des Schnitts.
  assert.deepEqual(visibleComps(r, FILTER_DEFAULT, 'k44', null).map(c => c.key), ['k44']);
});

test('Sortierung: Familienwerte, gezeigte Variante je Sortierung', () => {
  const a = comp('a', { avg: 4.1, top4: 0.5, bySort: { top4: { slug: 'a-top4', units: [{ id: 'X' }] } } });
  const b = comp('b', { avg: 4.3, top4: 0.6, guideId: 'g1', bySort: { top4: { guideId: null } } });
  const byTop4 = visibleComps(resp([a, b]), { ...FILTER_DEFAULT, sort: 'top4' }, '', null);
  assert.deepEqual(byTop4.map(c => c.key), ['b', 'a']);
  assert.equal(byTop4[1].slug, 'a-top4');
  assert.equal('guideId' in byTop4[0], false);
  assert.equal(withVariant(a, 'avg').slug, 'a-slug');
});

test('Uebersicht: Doppel einer behaltenen Comp fallen weg, sonst bleiben sie', () => {
  const a = comp('a'); const b = comp('b', { dupOf: ['a'] }); const c = comp('c', { dupOf: ['x'] });
  const r = resp([a, b, c]);
  assert.deepEqual(atlasComps([a, b, c], r).map(x => x.key), ['a', 'c']);
  // a herausgefiltert (z. B. Kosten) → b bleibt.
  assert.deepEqual(atlasComps([b, c], r).map(x => x.key), ['b', 'c']);
});

test('Uebersicht: behalten in der Reihenfolge der Seite (dupRank), nicht der Antwort', () => {
  // Gleicher Ø, b hat mehr Spiele → b zuerst; a gilt als Doppel von b und faellt weg.
  const a = comp('a', { dupOf: ['b'], dupRank: 1 }); const b = comp('b', { dupOf: ['a'], dupRank: 0 });
  assert.deepEqual(atlasComps([a, b], resp([a, b])).map(x => x.key), ['b']);
});

test('Uebersicht: Doppel je Sortierung kommt ueber withVariant', () => {
  const a = comp('a'); const b = comp('b', { dupOf: ['a'], bySort: { pick: { dupOf: [] } } });
  const r = resp([a, b]);
  assert.deepEqual(atlasComps([a, b].map(c => withVariant(c, 'avg')), r).map(x => x.key), ['a']);
  assert.deepEqual(atlasComps([a, b].map(c => withVariant(c, 'pick')), r).map(x => x.key), ['a', 'b']);
});

test('Angeheftete Comp: frische Zahlen, Anker, Set-Wechsel, Fehlen nur in der breiten Liste', () => {
  const pin = pinFrom(comp('t__c', { bySort: { pick: { slug: 'p' } }, dupOf: ['z'] }), 19);
  assert.equal(pin.set, 19);
  assert.equal('bySort' in pin, false);
  assert.equal(pinFrom(comp('t__c', { bySort: { pick: { slug: 'p' } } }), 19, 'p').slug, 'p');
  assert.deepEqual(pinVerdict(pin, resp([comp('t__c', { avg: 3.9 })])), { action: 'replace', comp: comp('t__c', { avg: 3.9 }) });
  assert.equal(pinVerdict(pin, resp([comp('anchor', { members: ['anchor', 't__c'] })])).action, 'replace');
  assert.deepEqual(pinVerdict(pin, resp([comp('x')], {}, 20)), { action: 'drop', reason: 'set' });
  assert.deepEqual(pinVerdict(pin, resp([comp('x')])), { action: 'missing' });
  assert.deepEqual(pinVerdict(pin, resp([comp('x')], { bucket: 'challenger' })), { action: 'keep' });
  // Alte Pins (0.8.5) ohne Set: nie per Set-Wechsel weg.
  const old = { ...pin, set: undefined };
  assert.deepEqual(pinVerdict(old, resp([comp('x')], {}, 20)), { action: 'missing' });
});

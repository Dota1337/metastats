import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detailUsageLine, detailUsageRow, DETAIL_USAGE_TAG } from './comps-detail-usage.ts';

const hdr = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });
const base = (over = {}) => ({
  params: new URLSearchParams('region=all&bucket=all&slug=manager__ahri&days=3&minGames=30&variant=family'),
  headers: hdr({ 'x-vercel-id': 'fra1::abc', 'user-agent': 'Mozilla/5.0 Chrome/158' }),
  status: 200,
  snapshotTag: null,
  fallbackTag: null,
  ms: 812.4,
  diag: { cat: 'ok', catMs: 40, snap: 'miss' },
  ...over,
});

test('Zeile: Kennung vorn, JSON dahinter, alle Felder', () => {
  const line = detailUsageLine(base());
  assert.ok(line.startsWith(`${DETAIL_USAGE_TAG} {`));
  const row = JSON.parse(line.slice(DETAIL_USAGE_TAG.length + 1));
  assert.deepEqual(row, {
    k: 'detail', slug: 'manager__ahri', r: 'all', b: 'all', d: '3', v: 'family', mg: '30', end: 0, patch: '',
    cat: 'ok', catMs: 40, snap: 'miss', st: 200, src: 'live', nd: null, ms: 812, via: 'http', bot: 0,
  });
});

test('Profi-Vergleich, Vorrat-Treffer, Rueckfall, Fehler', () => {
  const pro = detailUsageRow(base({ params: new URLSearchParams('region=all&bucket=pro_pool&slug=x&days=3&minGames=5&end=2026-12-09') }));
  assert.equal(pro.k, 'pro');
  assert.equal(pro.end, 1);
  assert.equal(detailUsageRow(base({ snapshotTag: 'comps-detail-family' })).src, 'snap:comps-detail-family');
  assert.equal(detailUsageRow(base({ fallbackTag: 'snapshot:comps' })).src, 'fb:snapshot:comps');
  const err = detailUsageRow(base({ status: 502, diag: { cat: 'none', catMs: 8001, snap: 'miss' } }));
  assert.equal(err.st, 502);
  assert.equal(err.cat, 'none');
  assert.equal(err.src, 'live');
});

test('Weg: ohne Netz-Kopfzeilen = inproc (Brett, Companion), Bot erkannt', () => {
  assert.equal(detailUsageRow(base({ headers: hdr({}) })).via, 'inproc');
  assert.equal(detailUsageRow(base({ headers: hdr({ 'x-forwarded-for': '198.51.100.4' }) })).via, 'http');
  assert.equal(detailUsageRow(base({ headers: hdr({ 'x-vercel-id': 'x', 'user-agent': 'Googlebot/2.1' }) })).bot, 1);
  // Gegenprobe: normaler Browser ist kein Bot
  assert.equal(detailUsageRow(base()).bot, 0);
});

test('fehlende Diagnose (Abbruch vor dem Detailpfad) bleibt lesbar', () => {
  const row = detailUsageRow(base({ status: 307, diag: {} }));
  assert.equal(row.cat, '-');
  assert.equal(row.snap, '-');
  assert.equal(row.catMs, null);
  assert.equal(row.v, 'family');
  // exact wird erkannt, alles andere ist family
  assert.equal(detailUsageRow(base({ params: new URLSearchParams('slug=a&variant=exact') })).v, 'exact');
  assert.equal(detailUsageRow(base({ params: new URLSearchParams('slug=a&variant=quatsch') })).v, 'family');
});

test('Slug wird gekappt, keine Kopfzeilen-Werte in der Zeile', () => {
  const long = 'a'.repeat(300);
  const row = detailUsageRow(base({ params: new URLSearchParams(`slug=${long}`), headers: hdr({ 'x-forwarded-for': '203.0.113.9', 'user-agent': 'UA-SECRET' }) }));
  assert.equal(row.slug.length, 80);
  const line = JSON.stringify(row);
  assert.ok(!line.includes('203.0.113.9') && !line.includes('UA-SECRET'));
});

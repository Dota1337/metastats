// Vertrag failed-units (box/fehlgeschlagene-dienste), Anlass 07.–09.12.2026:
// Publisher-Haenger 45,7 h ohne Meldung, neue Notbremsen (TimeoutStartSec)
// beenden Laeufe als 'failed'. Bewertung getrennt vom Lesen getestet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  checkContract, evaluateFailedUnits, unitSeries, JOURNAL_UNIT_FAILED, JOURNAL_UNIT_STOPPED, JOURNAL_UNIT_SUCCESS,
} from './contracts.mjs';

const NOW = Date.parse('2026-12-10T08:00:00Z');
const H = 3_600_000;
const unit = (id, hoursAgo, result = 'exit-code') => ({ id, result, failedAt: NOW - hoursAgo * H });

test('kein Dienst fehlgeschlagen: ok', () => {
  assert.deepEqual(evaluateFailedUnits({ units: [], now: NOW }), { status: 'ok', detail: 'kein Dienst fehlgeschlagen' });
});

test('taeglicher Lauf seit ueber 2 h failed: rot mit Name und Ergebnis', () => {
  const v = evaluateFailedUnits({ units: [unit('metastats-snapshot-publisher.service', 3, 'timeout')], now: NOW });
  assert.equal(v.status, 'broken');
  assert.equal(v.detail, 'seit ueber 2 h fehlgeschlagen: snapshot-publisher (timeout)');
});

test('Grenze genau 2 h: rot; knapp darunter: ok mit Hinweis', () => {
  assert.equal(evaluateFailedUnits({ units: [unit('metastats-x.service', 2)], now: NOW }).status, 'broken');
  const v = evaluateFailedUnits({ units: [unit('metastats-mirror-leaderboard.service', 1.9)], now: NOW });
  assert.equal(v.status, 'ok');
  assert.match(v.detail, /gerade: mirror-leaderboard \(exit-code\)/);
});

test('metastats-contracts selbst haelt den Vertrag nicht rot', () => {
  const v = evaluateFailedUnits({
    units: [unit('metastats-contracts.service', 30)], now: NOW, ignore: ['metastats-contracts.service'],
  });
  assert.deepEqual(v, { status: 'ok', detail: 'kein Dienst fehlgeschlagen' });
});

test('unbekannter Zeitpunkt zaehlt als alt (lieber melden als schweigen)', () => {
  const v = evaluateFailedUnits({ units: [{ id: 'metastats-daily-crawl.service', result: 'timeout', failedAt: NaN }], now: NOW });
  assert.equal(v.status, 'broken');
});

test('Reihenfolge stabil, eigene Grenze, keine Liste = error', () => {
  const units = [unit('metastats-b.service', 5), unit('metastats-a.service', 5)];
  assert.match(evaluateFailedUnits({ units, now: NOW }).detail, /: a \(exit-code\), b \(exit-code\)$/);
  assert.equal(evaluateFailedUnits({ units: [unit('metastats-a.service', 5)], now: NOW, minFailedMinutes: 360 }).status, 'ok');
  assert.match(evaluateFailedUnits({ units: [unit('metastats-a.service', 1)], now: NOW, minFailedMinutes: 30 }).detail, /ueber 0,5 h/);
  assert.equal(evaluateFailedUnits({ units: null, now: NOW }).status, 'error');
});

// --- Serien-Regel (10.12.2026, Marktwert-Rekorde scheiterten 2 Tage ohne Meldung)
const F = JOURNAL_UNIT_FAILED;
const S = JOURNAL_UNIT_SUCCESS;
const ST = JOURNAL_UNIT_STOPPED;
const ev = (hoursAgo, MESSAGE_ID, INVOCATION_ID, extra = {}) => ({
  __REALTIME_TIMESTAMP: String((NOW - hoursAgo * H) * 1000), MESSAGE_ID, INVOCATION_ID, ...extra,
});
const ser = (id, s) => ({ id, ...s });

test('unitSeries: Fehlschlaege bis zum letzten Erfolg, neueste zuerst', () => {
  const s = unitSeries([
    ev(1, F, 'c', { UNIT_RESULT: 'exit-code' }), ev(7, F, 'b', { UNIT_RESULT: 'timeout' }), ev(13, S, 'a'), ev(19, F, 'z'),
  ]);
  assert.equal(s.failsInRow, 2);
  assert.equal(s.lastSuccessAt, NOW - 13 * H);
  assert.equal(s.lastEventAt, NOW - 1 * H);
  assert.equal(s.result, 'exit-code');
});

test('unitSeries: bewusster Stopp/Neustart zaehlt nicht, start-Auftrag schon', () => {
  const s = unitSeries([
    ev(1, ST, 'c', { JOB_TYPE: 'restart' }), ev(1, F, 'c', { UNIT_RESULT: 'signal' }),
    ev(5, F, 'b', { UNIT_RESULT: 'exit-code' }), ev(6, ST, 'x', { JOB_TYPE: 'stop' }), ev(9, S, 'a'),
  ]);
  assert.equal(s.failsInRow, 1);
  assert.equal(unitSeries([ev(1, ST, 'c', { JOB_TYPE: 'start' }), ev(1, F, 'c'), ev(3, F, 'b')]).failsInRow, 2);
});

test('unitSeries: leer und nie erfolgreich', () => {
  const e = unitSeries([]);
  assert.equal(e.failsInRow, 0);
  assert.ok(Number.isNaN(e.lastSuccessAt) && Number.isNaN(e.lastEventAt));
  assert.equal(unitSeries([ev(1, F, 'b'), ev(2, F, 'a')]).failsInRow, 2);
});

test('Serie: 2x in Folge und letzter Erfolg >= 6 h: rot, auch wenn gerade nicht failed', () => {
  const v = evaluateFailedUnits({
    units: [], now: NOW,
    series: [ser('metastats-marketvalue-peaks.service', { failsInRow: 4, lastSuccessAt: NOW - 50 * H, lastEventAt: NOW - H, result: 'exit-code' })],
  });
  assert.equal(v.status, 'broken');
  assert.equal(v.detail, 'mehrmals in Folge fehlgeschlagen: marketvalue-peaks (4x, exit-code)');
});

test('Serie: Grenzen (1x, Erfolg vor 5 h, still seit 8 Tagen, nie Erfolg)', () => {
  const base = { failsInRow: 2, lastSuccessAt: NOW - 6 * H, lastEventAt: NOW - H, result: 'timeout' };
  const st = (s) => evaluateFailedUnits({ units: [], now: NOW, series: [ser('metastats-x.service', { ...base, ...s })] }).status;
  assert.equal(st({}), 'broken');
  assert.equal(st({ failsInRow: 1 }), 'ok');
  assert.equal(st({ lastSuccessAt: NOW - 5 * H }), 'ok');
  assert.equal(st({ lastEventAt: NOW - 8 * 24 * H }), 'ok');
  assert.equal(st({ lastEventAt: NaN }), 'ok');
  assert.equal(st({ lastSuccessAt: NaN }), 'broken');
});

test('Serie: ignore gilt, keine Doppelmeldung, beide Regeln in einem Text', () => {
  const s = { failsInRow: 3, lastSuccessAt: NaN, lastEventAt: NOW - H, result: 'exit-code' };
  assert.equal(evaluateFailedUnits({
    units: [], now: NOW, ignore: ['metastats-lol-matchfill.service'], series: [ser('metastats-lol-matchfill.service', s)],
  }).status, 'ok');
  const v = evaluateFailedUnits({
    units: [unit('metastats-a.service', 3)], now: NOW,
    series: [ser('metastats-a.service', s), ser('metastats-b.service', s)],
  });
  assert.equal(v.detail, 'seit ueber 2 h fehlgeschlagen: a (exit-code); mehrmals in Folge fehlgeschlagen: b (3x, exit-code)');
});

test('ausserhalb der Box: skipped', async () => {
  const r = await checkContract({ id: 't/failed-units', owner: 'o', type: 'failed-units' });
  assert.equal(r.status, 'skipped');
});

test('Register: genau ein Eintrag, Owner existiert, contracts ausgenommen, Grenze ueber dem Spiegel-Takt', () => {
  const reg = JSON.parse(readFileSync(new URL('../../infra/contracts.json', import.meta.url), 'utf8'));
  const list = (reg.contracts || reg).filter((x) => x.type === 'failed-units');
  assert.equal(list.length, 1);
  const [c] = list;
  assert.equal(c.id, 'box/fehlgeschlagene-dienste');
  assert.ok(existsSync(new URL(`../../${c.owner}`, import.meta.url)), `Owner ${c.owner} fehlt`);
  assert.ok(c.ignore.includes('metastats-contracts.service'));
  // User 10.12.2026: LoL-Dienste scheitern am 24-h-Dev-Key bzw. an Riots 503, eigene Frische-Vertraege.
  for (const id of ['metastats-lol-matchfill.service', 'metastats-mirror-lol-leaderboard.service']) assert.ok(c.ignore.includes(id), id);
  for (const id of c.ignore) assert.ok(existsSync(new URL(`../../infra/hetzner/${id}`, import.meta.url)), `ignore ${id} ohne Unit-Datei`);
  // Spiegel laufen hoechstens alle 30 min; die Grenze muss deutlich darueber liegen.
  assert.ok(c.minFailedMinutes >= 60, `minFailedMinutes ${c.minFailedMinutes}`);
});

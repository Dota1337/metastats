// Vertrag failed-units (box/fehlgeschlagene-dienste), Anlass 07.–09.12.2026:
// Publisher-Haenger 45,7 h ohne Meldung, neue Notbremsen (TimeoutStartSec)
// beenden Laeufe als 'failed'. Bewertung getrennt vom Lesen getestet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { checkContract, evaluateFailedUnits } from './contracts.mjs';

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
  // Spiegel laufen hoechstens alle 30 min; die Grenze muss deutlich darueber liegen.
  assert.ok(c.minFailedMinutes >= 60, `minFailedMinutes ${c.minFailedMinutes}`);
});

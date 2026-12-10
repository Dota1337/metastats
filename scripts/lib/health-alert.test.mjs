// Tests fuer den Aufgaben-Abgleich der Box-Meldungen (health-alert.yml).
import test from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, parseInputs, planOps, marker, issueTitle, issueBody, berlinTime, isStale, STALE_MS } from './health-alert.mjs';

const AT = Date.parse('2026-12-10T03:15:00Z');
const issue = (number, kind, state = 'open', source = 'health') => ({ number, state, title: 'x', body: `text\n${marker(source, kind)}`, assignees: ['Dota1337'] });

test('parseInputs: nur bekannte Quellen, Arten und gueltige Zeit', () => {
  const p = parseInputs({ source: 'health', active: 'db-down, restart-failed', at: '2026-12-10T03:15:00.000Z' });
  assert.deepEqual([...p.active], ['db-down', 'restart-failed']);
  assert.equal(p.at, AT);
  assert.equal(parseInputs({ source: 'build', active: '' }).active.size, 0);
  assert.throws(() => parseInputs({ source: 'toString', active: '' }), /unbekannte Quelle/);
  assert.throws(() => parseInputs({ source: 'health', active: 'db-down,$(rm -rf /)' }), /unbekannte Art/);
  assert.throws(() => parseInputs({ source: 'health', active: 'build-failed' }), /unbekannte Art/);
  assert.throws(() => parseInputs({ source: 'health', at: 'gestern' }), /Zeitpunkt/);
});

test('planOps: neue Art anlegen, offene lassen, geschlossene wieder oeffnen, vorbei still schliessen', () => {
  const issues = [issue(10, 'db-slow'), issue(11, 'restart-failed', 'closed'), issue(12, 'web-down'), issue(13, 'build-failed', 'open', 'build')];
  const ops = planOps({ source: 'health', active: new Set(['db-down', 'db-slow', 'restart-failed']), issues, at: AT });
  assert.deepEqual(ops.map((o) => [o.op, o.kind, o.number ?? null]), [
    ['create', 'db-down', null],
    ['reopen', 'restart-failed', 11],
    ['close', 'web-down', 12],
  ]);
  const create = ops[0];
  assert.equal(create.title, '[Gesundheit] Datenbank antwortet seit 30 Minuten nicht');
  assert.ok(create.body.includes(marker('health', 'db-down')));
});

test('planOps: gleicher Zustand erneut gesendet aendert nichts; andere Quelle bleibt unberuehrt', () => {
  const issues = [issue(10, 'db-slow'), issue(13, 'build-failed', 'open', 'build')];
  assert.deepEqual(planOps({ source: 'health', active: new Set(['db-slow']), issues, at: AT }), []);
  assert.deepEqual(planOps({ source: 'health', active: new Set(), issues, at: AT }).map((o) => o.number), [10]);
  assert.deepEqual(planOps({ source: 'build', active: new Set(), issues, at: AT }).map((o) => o.number), [13]);
});

test('planOps: mehrere geschlossene → die neueste wird wieder geoeffnet; doppelt offene werden beide geschlossen', () => {
  const ops = planOps({ source: 'health', active: new Set(['db-down']), issues: [issue(3, 'db-down', 'closed'), issue(9, 'db-down', 'closed')], at: AT });
  assert.deepEqual(ops.map((o) => o.number), [9]);
  const close = planOps({ source: 'health', active: new Set(), issues: [issue(3, 'db-down'), issue(9, 'db-down')], at: AT });
  assert.deepEqual(close.map((o) => o.number).sort(), [3, 9]);
});

test('Texte: feste Liste, Zeit in deutscher Ortszeit, keine Adressen', () => {
  assert.match(berlinTime(AT), /10\.12\.2026, 04:15 MEZ/);
  assert.match(berlinTime(Date.parse('2026-07-01T10:00:00Z')), /12:00 MESZ/);
  for (const [source, kinds] of Object.entries(KINDS)) {
    for (const kind of Object.keys(kinds)) {
      const text = `${issueTitle(source, kind)}\n${issueBody(source, kind, AT)}`;
      assert.doesNotMatch(text, /https?:|supabase\.co|\d+\.\d+\.\d+\.\d+/, `${source}/${kind}`);
      assert.ok(issueBody(source, kind, AT).endsWith(marker(source, kind)));
    }
  }
});

test('planOps: offene Aufgabe ohne Besitzer bekommt ihn nachtraeglich (sonst keine Mail)', () => {
  const noOwner = { ...issue(21, 'db-down'), assignees: [] };
  assert.deepEqual(planOps({ source: 'health', active: new Set(['db-down']), issues: [noOwner], at: AT, owner: 'Dota1337' }), [{ op: 'assign', kind: 'db-down', number: 21 }]);
  assert.deepEqual(planOps({ source: 'health', active: new Set(['db-down']), issues: [issue(21, 'db-down')], at: AT, owner: 'dota1337' }), []);
  // Ohne owner (alte Aufrufer) bleibt es beim Ueberspringen.
  assert.deepEqual(planOps({ source: 'health', active: new Set(['db-down']), issues: [noOwner], at: AT }), []);
});

test('isStale: aelter als eine Stunde wird nicht angewendet, ohne Zeitpunkt immer', () => {
  assert.equal(isStale(AT, AT + STALE_MS), false);
  assert.equal(isStale(AT, AT + STALE_MS + 1), true);
  assert.equal(isStale(null, AT), false);
});

test('Quelle riot (LoL-Schluessel-Waechter): eigene Art, schliesst keine fremden Aufgaben', () => {
  const p = parseInputs({ source: 'riot', active: 'lol-key-rejected', at: '2026-12-10T20:00:00Z' });
  assert.deepEqual([...p.active], ['lol-key-rejected']);
  assert.throws(() => parseInputs({ source: 'riot', active: 'db-down' }), /unbekannte Art/);
  assert.match(issueTitle('riot', 'lol-key-rejected'), /^\[Riot\] LoL-Riot-Schluessel abgelehnt$/);
  const body = issueBody('riot', 'lol-key-rejected', Date.parse('2026-12-10T20:00:00Z'));
  assert.match(body, /journalctl -u metastats-lol-key-check/);
  assert.match(body, /refresh-riot-key\.mjs/);
  assert.doesNotMatch(body, /RGAPI|\d+\.\d+\.\d+\.\d+/, 'kein Schluessel, keine Adresse');
  // Eine offene Gesundheits-Aufgabe bleibt unberuehrt, wenn riot „alles gut" sendet.
  const issues = [{ number: 5, state: 'open', body: marker('health', 'db-down'), assignees: [] }];
  assert.deepEqual(planOps({ source: 'riot', active: new Set(), issues, at: 0 }), []);
});

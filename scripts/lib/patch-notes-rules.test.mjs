import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  patchVerdict, pendingVerdict, pendingUntil, basePatchesOf, cutOfDay, keepsRiot,
  MIN_PATCH_ENTRIES, PENDING_GRACE_DAYS,
} from './patch-notes-rules.mjs';

test('patchVerdict: vorhandene Seite mit zu wenigen Eintraegen = Strukturbruch', () => {
  assert.equal(MIN_PATCH_ENTRIES, 5);
  assert.equal(patchVerdict({ totalEntries: 0 }), 'too-few');
  assert.equal(patchVerdict({ totalEntries: 4 }), 'too-few');
  assert.equal(patchVerdict({ totalEntries: 5 }), 'ok');
});

test('pendingVerdict: Patch ohne Notes ist bis 2 Tage nach Start kein Fehler', () => {
  assert.equal(PENDING_GRACE_DAYS, 2);
  // 19.2 startete am 15.12., Riot veroeffentlichte am Abend desselben Tags.
  assert.equal(pendingVerdict({ fromDay: '2026-12-15', today: '2026-12-15' }), 'pending');
  assert.equal(pendingVerdict({ fromDay: '2026-12-15', today: '2026-12-17' }), 'pending');
  assert.equal(pendingVerdict({ fromDay: '2026-12-15', today: '2026-12-18' }), 'overdue');
  assert.equal(pendingUntil('2026-12-31'), '2027-01-02');
});

test('pendingVerdict: ohne Patchstart nie still', () => {
  assert.equal(pendingVerdict({ fromDay: null, today: '2026-12-16' }), 'overdue');
});

test('basePatchesOf: nur gestartete Basis-Patches des Sets, aufsteigend (auch 19.10 nach 19.9)', () => {
  const meta = { patchStarts: [
    { set: 18, patch: '18.7', from_day: '2026-11-17' },
    { set: 19, patch: '19.10', from_day: '2026-12-10' },
    { set: 19, patch: '19.2', from_day: '2026-12-15' },
    { set: 19, patch: '19.1', from_day: '2026-12-01' },
    { set: 19, patch: '19.3', from_day: '2027-01-07' },
    { set: 19, patch: '19.1b', from_day: '2026-12-03' },
  ] };
  assert.deepEqual(basePatchesOf(meta, 19, '2026-12-16').map(p => p.patch), ['19.1', '19.2', '19.10']);
  assert.deepEqual(basePatchesOf({}, 19, '2026-12-16'), []);
});

test('cutOfDay: Mid-Patch-Tag → B-Patch ab dem Folgetag (19.1, Schnitte vom 03. und 09.12.)', () => {
  const cuts = [
    { set: 19, patch: '19.1b', base: '19.1', from_day: '2026-12-03' },
    { set: 19, patch: '19.1c', base: '19.1', from_day: '2026-12-09' },
  ];
  assert.equal(cutOfDay(cuts, '19.1', '2026-12-02'), '19.1b');
  assert.equal(cutOfDay(cuts, '19.1', '2026-12-07'), '19.1b');
  assert.equal(cutOfDay(cuts, '19.1', '2026-12-08'), '19.1c');
  assert.equal(cutOfDay(cuts, '19.1', '2026-12-01'), null);
  assert.equal(cutOfDay(cuts, '19.2', '2026-12-16'), null);
  assert.equal(cutOfDay(cuts, '19.1', null), null);
});

test('keepsRiot: Riot-Stand wird nie herabgestuft', () => {
  assert.equal(keepsRiot({ source: 'riot' }), true);
  assert.equal(keepsRiot({ source: 'tactics.tools' }), false);
  assert.equal(keepsRiot(undefined), false);
});

test('refresh-patch-notes.mjs: Riot zuerst, Regeln aus dieser Datei, startet nur als Skript (nur Text — ein Import wuerde abrufen)', () => {
  const src = readFileSync(new URL('../refresh-patch-notes.mjs', import.meta.url), 'utf8');
  assert.ok(src.indexOf('await fetchNotes(patch)') < src.indexOf('await scrapeTactics(patch, setNumber)'), 'Riot vor tactics.tools');
  assert.ok(src.includes('keepsRiot(stored)'));
  assert.ok(src.includes('pendingVerdict({ fromDay: from_day, today })'));
  assert.ok(src.includes("e.code === NOTES_STRUCTURE"));
  assert.ok(src.includes('resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))'));
  assert.ok(!/^main\(\)/m.test(src), 'main() darf nicht ungeschuetzt auf oberster Ebene stehen');
  assert.ok(!/\$\{setNumber\}\.5/.test(src), 'kein erfundener Patch ohne Terminplan');
});

// Beendete Sets werden nie mehr geaendert (feedback_riot_api_first). Pruefsumme mit
// LF-Zeilenenden (Windows-Arbeitskopien haben CRLF).
const frozen = {
  17: '0bab37aebb40695af0b68eaee3d8434d53289230f5e3279756a11d3e5eccc65d',
  18: '9cb4763b6d9cfdc6636f3bee0bd04f8ec8a653ad5c76a28ef5370aeb68860a5d',
};
for (const [set, hash] of Object.entries(frozen)) {
  test(`Patch-Notes Set ${set} sind eingefroren`, () => {
    const text = readFileSync(new URL(`../../public/tft-patch-notes-${set}.json`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(text).digest('hex'), hash);
  });
}

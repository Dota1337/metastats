import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runClock, axisRank, orderedDetailPerms, intermediateBlocker, intermediateManifest,
  manifestStamp, pickBase, manifestWriter, localCopyPath, compMergesField, DETAIL_DEADLINE_MS, HARD_DEADLINE_MS,
} from './publish-progress.mjs';

const H = 60 * 60 * 1000;

test('Uhr: Details bis 7 h, Zusatzbudget gedeckelt auf 7 h 30', () => {
  let t = 1_000;
  const c = runClock({ start: 1_000, env: {}, now: () => t });
  assert.equal(c.detailStopAt - 1_000, DETAIL_DEADLINE_MS);
  assert.equal(c.hardStopAt - 1_000, HARD_DEADLINE_MS);
  assert.equal(c.detailOpen(), true);
  t = 1_000 + 7 * H - 1;
  assert.equal(c.detailOpen(), true);
  t = 1_000 + 7 * H;
  assert.equal(c.detailOpen(), false, 'genau an der Grenze: keine neue Abfrage');
  assert.equal(c.hardOpen(), true);
  // 15 min Zusatz ab 7 h 20 → gedeckelt auf 7 h 30
  t = 1_000 + 7 * H + 20 * 60_000;
  assert.equal(c.until(15 * 60_000), 1_000 + 7.5 * H);
  t = 1_000 + 7.5 * H;
  assert.equal(c.hardOpen(), false);
});

test('Uhr: Env ueberschreibt, Unsinn faellt auf den Standard, hart nie vor Detail', () => {
  const c = runClock({ start: 0, env: { PUBLISH_DETAIL_DEADLINE_MS: '1000', PUBLISH_HARD_DEADLINE_MS: '500' }, now: () => 0 });
  assert.equal(c.detailStopAt, 1000);
  assert.equal(c.hardStopAt, 1000, 'harte Grenze nie vor der Detail-Grenze');
  const d = runClock({ start: 0, env: { PUBLISH_DETAIL_DEADLINE_MS: 'abc', PUBLISH_HARD_DEADLINE_MS: '-5' }, now: () => 0 });
  assert.equal(d.detailStopAt, DETAIL_DEADLINE_MS);
  assert.equal(d.hardStopAt, HARD_DEADLINE_MS);
});

test('Achsen-Rang: 3 Tage/alle zuerst, dann alle Raenge, dann Rest', () => {
  assert.equal(axisRank({ days: 3, bucket: 'all' }), 0);
  assert.equal(axisRank({ days: 1, bucket: 'all' }), 1);
  assert.equal(axisRank({ days: 7, bucket: 'all' }), 1);
  assert.equal(axisRank({ days: 3, bucket: 'master_plus' }), 2);
});

test('Reihenfolge: Achse fuer Achse, 3d/all fuer ALLE Ziele zuerst', () => {
  const targets = [{ slug: 'a', family: 'A' }, { slug: 'b', family: 'B' }];
  const perms = orderedDetailPerms(targets, {
    patches: ['current'], regions: ['all'], days: [1, 3, 7], buckets: ['all', 'diamond_plus'], minGames: 30,
  });
  assert.equal(perms.length, 2 * 3 * 2);
  assert.deepEqual(perms.slice(0, 2).map(p => `${p.slug}/${p.days}/${p.bucket}`), ['a/3/all', 'b/3/all']);
  // danach die uebrigen „all"-Achsen in alter Reihenfolge (1, 7), dann der Rest
  assert.deepEqual(perms.slice(2, 6).map(p => `${p.days}/${p.bucket}`), ['1/all', '1/all', '7/all', '7/all']);
  assert.deepEqual(perms.slice(6).map(p => `${p.days}/${p.bucket}`),
    ['1/diamond_plus', '1/diamond_plus', '3/diamond_plus', '3/diamond_plus', '7/diamond_plus', '7/diamond_plus']);
  assert.ok(perms.every(p => p.minGames === 30 && p.patch === 'current' && p.region === 'all'));
  // gleiche Menge wie die alte Schleife Ziel-zuerst
  const key = p => `${p.slug}|${p.days}|${p.bucket}`;
  const old = [];
  for (const t of targets) for (const d of [1, 3, 7]) for (const b of ['all', 'diamond_plus']) old.push(`${t.slug}|${d}|${b}`);
  assert.deepEqual(new Set(perms.map(key)), new Set(old));
});

test('Reihenfolge: Filter der Achsen (Teil-Lauf) wirkt', () => {
  const perms = orderedDetailPerms([{ slug: 'a', family: null }], {
    patches: ['current', 'previous'], regions: ['all'], days: [3], buckets: ['all'], minGames: 30,
    keep: (a) => a.patch === 'current',
  });
  assert.deepEqual(perms.map(p => p.patch), ['current']);
});

const base = {
  version: 'v1', builtAt: '2026-12-10T01:27:03.814Z', dataThrough: '2026-12-08',
  patches: { current: '19.1b', previous: '19.1' }, fingerprints: { x: 1 }, compsDetailSource: 'families',
  entries: { 'comps/a': { url: 'u1' }, 'comps-detail/b': { url: 'u2' } },
};
const ok = { base, runPatches: { current: '19.1b', previous: '19.1' }, dataEnd: '2026-12-09', uploaded: 600, gauged: 700, deadEndpoints: [], flags: {} };

test('Gatter Zwischenstand: Normalfall offen', () => {
  assert.equal(intermediateBlocker(ok), null);
  assert.equal(intermediateBlocker({ ...ok, dataEnd: null }), null, 'ohne Pin offen');
  assert.equal(intermediateBlocker({ ...ok, base: { ...base, dataThrough: null } }), null);
});

test('Gatter Zwischenstand: Negativfaelle schliessen', () => {
  assert.match(intermediateBlocker({ ...ok, flags: { dryRun: true } }), /Probelauf/);
  assert.match(intermediateBlocker({ ...ok, flags: { endpointFilter: 'comps' } }), /Teil-Lauf/);
  assert.match(intermediateBlocker({ ...ok, flags: { listingOnly: true } }), /Teil-Lauf/);
  assert.match(intermediateBlocker({ ...ok, base: null }), /keine Basis/);
  assert.match(intermediateBlocker({ ...ok, runPatches: { current: '19.1c', previous: '19.1' } }), /Patch wechselt/);
  assert.match(intermediateBlocker({ ...ok, runPatches: { current: '19.1b', previous: null } }), /Patch wechselt/);
  assert.match(intermediateBlocker({ ...ok, dataEnd: '2026-12-10' }), /Endtag springt/, 'E+2 sieht die Seite nicht');
  assert.match(intermediateBlocker({ ...ok, uploaded: 0 }), /0 Listen/);
  assert.match(intermediateBlocker({ ...ok, uploaded: 300, gauged: 700 }), /nur 300\/700/);
  assert.match(intermediateBlocker({ ...ok, deadEndpoints: ['items'] }), /items/);
});

test('Zwischenstand: Kopfwerte der Basis, Eintraege Basis + Neu', () => {
  const m = intermediateManifest(base, { 'comps/a': { url: 'neu' }, 'units/c': { url: 'u3' } }, { stage: 'lists', at: '2026-12-11T12:00:00.000Z', runId: 'r1' });
  assert.equal(m.builtAt, base.builtAt, 'Bauzeit bleibt (Waechter + 50-h-Regel)');
  assert.equal(m.dataThrough, '2026-12-08', 'Endtag bleibt');
  assert.deepEqual(m.patches, base.patches);
  assert.deepEqual(m.fingerprints, base.fingerprints);
  assert.equal(m.stage, 'lists');
  assert.equal(m.writtenAt, '2026-12-11T12:00:00.000Z');
  assert.equal(m.entries['comps/a'].url, 'neu');
  assert.equal(m.entries['units/c'].url, 'u3');
  assert.equal(m.entries['comps-detail/b'].url, 'u2', 'Detail der Basis bleibt');
  assert.equal(base.entries['comps/a'].url, 'u1', 'Basis unveraendert');
});

test('Stempel: Schreibzeit vor Bauzeit, Unsinn = null', () => {
  assert.equal(manifestStamp({ builtAt: '2026-12-10T00:00:00Z' }), Date.parse('2026-12-10T00:00:00Z'));
  assert.equal(manifestStamp({ builtAt: '2026-12-10T00:00:00Z', writtenAt: '2026-12-11T00:00:00Z' }), Date.parse('2026-12-11T00:00:00Z'));
  assert.equal(manifestStamp({ builtAt: 'x' }), null);
  assert.equal(manifestStamp(null), null);
});

test('Basis: neuere Kopie gewinnt, sonst Speicher; Fehlschlag nie ersetzt', () => {
  const remote = { builtAt: '2026-12-10T00:00:00Z', entries: { a: 1 } };
  const newer = { builtAt: '2026-12-10T00:00:00Z', writtenAt: '2026-12-10T05:00:00Z', entries: { a: 1, b: 2 } };
  const older = { builtAt: '2026-12-09T00:00:00Z', entries: {} };
  assert.equal(pickBase(remote, newer).source, 'kopie');
  assert.equal(pickBase(remote, older).source, 'speicher');
  assert.equal(pickBase(remote, { ...remote }).source, 'speicher', 'gleich alt: Speicher');
  assert.equal(pickBase(remote, null).source, 'speicher');
  assert.equal(pickBase(remote, { writtenAt: '2027-01-01T00:00:00Z' }).source, 'speicher', 'Kopie ohne Eintraege zaehlt nicht');
  assert.equal(pickBase(null, newer).manifest, null, 'Abruf gescheitert: Kopie ersetzt ihn nicht');
});

test('Kopie: Zustandsordner, sonst fester Ort, sonst keine', () => {
  assert.equal(localCopyPath({ STATE_DIRECTORY: '/var/lib/x' }, () => false), '/var/lib/x/manifest-last.json');
  assert.equal(localCopyPath({ STATE_DIRECTORY: '/var/lib/x:/var/lib/y' }, () => false), '/var/lib/x/manifest-last.json');
  assert.equal(localCopyPath({}, (p) => p === '/var/lib/metastats-comp-trend'), '/var/lib/metastats-comp-trend/manifest-last.json');
  assert.equal(localCopyPath({}, () => false), null);
});

test('Schreiber: nacheinander, nach dem Schluss keine Zwischenstaende', async () => {
  const log = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const w = manifestWriter(async (body, stage) => {
    log.push(`start ${stage}`);
    if (stage === 'lists') await gate;
    log.push(`end ${stage}`);
    return { ok: stage };
  });
  const a = w.write('1', 'lists');
  assert.ok(w.pending(), 'Schreiben laeuft');
  const b = w.write('2', 'final');
  const c = await w.write('3', 'lists');
  assert.equal(c.skipped, 'Schluss schon begonnen');
  assert.equal(w.finalStarted, true);
  release();
  await a; await b;
  assert.deepEqual(log, ['start lists', 'end lists', 'start final', 'end final']);
  await new Promise(r => setImmediate(r));
  assert.equal(w.pending(), null, 'nichts mehr offen');
});

test('Zuordnung fuers Manifest: sortiert, nur die drei Felder, Hash ueber den Inhalt', () => {
  const h = (s) => `h${s.length}`;
  const rows = [
    { patch_family: '19.1', from_key: 'B__x', to_key: 'A__y', extra: 1 },
    { patch_family: '19.1', from_key: 'A__z', to_key: 'A__y' },
  ];
  const f = compMergesField(19, rows, h);
  assert.equal(f.set, 19);
  assert.deepEqual(f.rows.map(r => r.from_key), ['A__z', 'B__x']);
  assert.equal('extra' in f.rows[1], false);
  const g = compMergesField(19, [...rows].reverse(), h);
  assert.equal(g.hash, f.hash, 'Reihenfolge der DB aendert den Hash nicht');
  assert.deepEqual(compMergesField(19, [], h).rows, [], 'leere Zuordnung ist gueltig');
});

test('Zuordnung fuers Manifest: Unsinn = kein Feld', () => {
  const h = () => 'x';
  assert.equal(compMergesField(null, [], h), null, 'Set unbekannt');
  assert.equal(compMergesField(19, null, h), null);
  assert.equal(compMergesField(19, [{ patch_family: '19.1', from_key: 1, to_key: 'a' }], h), null);
});

test('Schreiber: Fehler bricht die Kette nicht', async () => {
  const w = manifestWriter(async (body, stage) => {
    if (stage === 'lists') throw new Error('put kaputt');
    return 'ok';
  });
  await assert.rejects(w.write('1', 'lists'), /put kaputt/);
  assert.equal(await w.write('2', 'final'), 'ok');
});

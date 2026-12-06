/** Riots Raenge ueber MetaTFT/dak.gg + beendete Sets bleiben stehen (02.12.2026). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freezeOverSets, guardLockedRows, lockedFieldChanges, overlaySetRanks, rankBeats, setIsLocked } from './tft-set-rank-merge.ts';
import { runningSet, setEndWindow, setIsOver } from './tft-set-state.mjs';
import { anchoredPeakFromLogs, applyRankOverrides, peakFromLeagueLogs, endFromLeagueLogs, gamesFromLeagueLogs } from './tft-rank-history.ts';
import { setEndRank, setMaxLp } from './tft-rank-kind.ts';

const ENDED = '2026-12-01T21:25:56Z';
const FULL = '2026-12-01T19:22:47Z';
const states = [
  { set_number: 18, region: 'kr', state: 'ended', hold: true, ended_at: ENDED, last_full_at: FULL },
  { set_number: 19, region: 'kr', state: 'open', hold: false, ended_at: null },
  { set_number: 18, region: 'la1', state: 'open', hold: true, ended_at: null },
];
const noHold = states.map(s => ({ ...s, hold: false }));
const row = o => ({
  set_number: 18, set_label: 'TFTSet18', queue_id: 1100, peak_tier: null, peak_division: null, peak_lp: null,
  peak_rating_label: null, end_tier: null, end_division: null, end_lp: null, total_games: null, source: 'metatft', ...o,
});
const riot = o => ({
  region: 'kr', set_number: 18, peak_tier: null, peak_rank: null, peak_lp: null, peak_src: 'riot',
  last_tier: null, last_rank: null, last_lp: null, last_games: null, end_ok: false, ...o,
});

test('Vergleich: eine LP-Leiter ab Master, bei Gleichstand die hoehere Stufe', () => {
  const v = (tier, lp, div = null) => ({ tier, div, lp });
  assert.equal(rankBeats(v('GRANDMASTER', 700), v('CHALLENGER', 500)), true);
  assert.equal(rankBeats(v('CHALLENGER', 500), v('GRANDMASTER', 500)), true);
  assert.equal(rankBeats(v('GRANDMASTER', 500), v('CHALLENGER', 500)), false);
  assert.equal(rankBeats(v('MASTER', 0), v('DIAMOND', 99, 'I')), true);
  assert.equal(rankBeats(v(null, 5), v('IRON', 0, 'IV')), false);
  assert.equal(rankBeats(v('IRON', 0, 'IV'), v('UNRANKED', null)), true);
});

test('Set je Region: kr spielt 19, la1 noch 18, unbekannte Region nimmt den Vorgabewert', () => {
  assert.equal(runningSet(states, 'kr', 19), 19);
  assert.equal(runningSet(states, 'la1', 19), 18);
  assert.equal(runningSet(states, 'xx', 19), 19);
  assert.equal(setIsOver(states, 18, 'la1'), false);
  assert.equal(setIsOver(states, 17, 'la1'), true);
  assert.equal(setEndWindow(states, 18, 'la1'), null);
  assert.equal(setEndWindow(states, 18, 'kr').ended, Date.parse(ENDED));
});

test('Endrang: Riot gewinnt, ausser die fremde Quelle kennt mehr Spiele', () => {
  const q = riot({ peak_tier: 'CHALLENGER', peak_lp: 1500, last_tier: 'CHALLENGER', last_lp: 1400, last_games: 300, end_ok: true });
  const stale = row({ peak_tier: 'CHALLENGER', peak_lp: 1200, end_tier: 'GRANDMASTER', end_lp: 900, total_games: 250 });
  const [a] = overlaySetRanks([stale], [q], states, 'kr');
  assert.deepEqual(setEndRank(a), { tier: 'CHALLENGER', div: null, lp: 1400 });
  assert.deepEqual(setMaxLp(a), { tier: 'CHALLENGER', lp: 1500 });
  assert.equal(a.total_games, 300);
  assert.equal(a.end_src, 'riot');
  assert.equal(stale.end_tier, 'GRANDMASTER', 'Eingabe bleibt unveraendert');

  const newer = row({ peak_tier: 'CHALLENGER', peak_lp: 1600, end_tier: 'CHALLENGER', end_lp: 1550, total_games: 310 });
  const [b] = overlaySetRanks([newer], [q], states, 'kr');
  assert.deepEqual(setEndRank(b), { tier: 'CHALLENGER', div: null, lp: 1550 });
  assert.deepEqual(setMaxLp(b), { tier: 'CHALLENGER', lp: 1600 });
  assert.equal(b.total_games, 310);

  const same = row({ end_tier: 'GRANDMASTER', end_lp: 900, total_games: 300 });
  assert.equal(overlaySetRanks([same], [q], states, 'kr')[0].end_lp, 1400, 'gleiche Spielzahl: Riot');
});

test('Endrang: ohne end_ok nie aus Riot, Hoechststand trotzdem', () => {
  const q = riot({ peak_tier: 'GRANDMASTER', peak_lp: 800, last_tier: 'MASTER', last_lp: 700, last_games: 200, end_ok: false });
  const out = overlaySetRanks([], [q], states, 'kr');
  assert.equal(out[0].end_tier, null);
  assert.deepEqual(setMaxLp(out[0]), { tier: 'GRANDMASTER', lp: 800 });
  assert.equal(applyRankOverrides('p', out, 19).length, 1, 'Zeile mit Riot-Hoechststand bleibt sichtbar');
});

test('Master jenseits der Liste: Stufe ohne LP, nur ein geprueftes Ende oder mehr Spiele ersetzen das', () => {
  const q = riot({ peak_tier: 'MASTER', peak_lp: 120, last_tier: 'MASTER', last_lp: null, last_games: 90, end_ok: true });
  assert.deepEqual(setEndRank(overlaySetRanks([], [q], states, 'kr')[0]), { tier: 'MASTER', div: null, lp: null });
  const ext = row({ end_tier: 'MASTER', end_lp: 33, total_games: 90 });
  assert.deepEqual(setEndRank(overlaySetRanks([ext], [q], states, 'kr')[0]), { tier: 'MASTER', div: null, lp: null });
  const gm = row({ end_tier: 'GRANDMASTER', end_lp: 722, total_games: 90 });
  assert.deepEqual(setEndRank(overlaySetRanks([gm], [q], states, 'kr')[0]), { tier: 'MASTER', div: null, lp: null }, 'vor dem Abzug');
  const proven = row({ end_tier: 'MASTER', end_lp: 33, total_games: 90, end_src: 'dakgg' });
  assert.deepEqual(setEndRank(overlaySetRanks([proven], [q], states, 'kr')[0]), { tier: 'MASTER', div: null, lp: 33 });
  const later = row({ end_tier: 'MASTER', end_lp: 40, total_games: 91 });
  assert.deepEqual(setEndRank(overlaySetRanks([later], [q], states, 'kr')[0]), { tier: 'MASTER', div: null, lp: 40 });
});

test('la1: Set laeuft noch — kein Endrang aus Riot, keine Set-19-Zeile', () => {
  const q = riot({ region: 'la1', peak_tier: 'MASTER', peak_lp: 400, last_tier: 'MASTER', last_lp: 380, last_games: 50, end_ok: true });
  const wrong = row({ set_number: 19, set_label: 'TFTSet19', peak_tier: 'MASTER', peak_lp: 380, total_games: 350 });
  const out = overlaySetRanks([wrong, row({ end_tier: 'MASTER', end_lp: 300 })], [q], states, 'la1');
  assert.deepEqual(out.map(r => r.set_number), [18]);
  assert.equal(out[0].end_lp, 300);
  assert.equal(out[0].peak_lp, 400);
});

test('ohne Zustand und fuer fremde Regionen bleibt alles, wie es ist', () => {
  const rows = [row({ end_tier: 'GOLD', end_division: 'II' })];
  const q = riot({ peak_tier: 'CHALLENGER', peak_lp: 1, last_tier: 'CHALLENGER', last_lp: 1, last_games: 9, end_ok: true });
  assert.equal(overlaySetRanks(rows, [q], [], 'kr'), rows);
  assert.deepEqual(overlaySetRanks(rows, [{ ...q, region: 'euw1' }], states, 'kr'), rows);
});

test('Neuabruf: beendetes Set bleibt, nur Leeres wird gefuellt', () => {
  const e = { ...row({ peak_tier: 'CHALLENGER', peak_lp: 1000, end_tier: 'MASTER', end_lp: null, total_games: 200 }), fetched_at: '2026-11-20T00:00:00Z' };
  const m = row({ peak_tier: 'CHALLENGER', peak_lp: 1300, end_tier: 'MASTER', end_lp: 250, total_games: 260 });
  const [w] = freezeOverSets([m], [e], states, 'kr');
  assert.equal(w.peak_lp, 1000);
  assert.equal(w.total_games, 200);
  assert.equal(w.end_lp, 250, 'leere End-LP bei gleicher Stufe gefuellt');
  assert.deepEqual(freezeOverSets([{ ...m, end_tier: 'GRANDMASTER' }], [e], states, 'kr'), [], 'andere Stufe: nichts');
  assert.equal(freezeOverSets([row({ set_number: 17, set_label: 'TFTSet17', end_tier: 'GOLD' })], [], states, 'kr').length, 1, 'neues Set kommt dazu');
});

test('Neuabruf: ohne hold wird ein Zwischenstand einmal ersetzt, der Hoechststand faellt nie', () => {
  const e = { ...row({ peak_tier: 'CHALLENGER', peak_lp: 1400, end_tier: 'MASTER', end_lp: 10, total_games: 200 }), fetched_at: '2026-11-20T00:00:00Z' };
  const m = row({ peak_tier: 'CHALLENGER', peak_lp: 1300, end_tier: 'GRANDMASTER', end_lp: 700, total_games: 260 });
  const [w] = freezeOverSets([m], [e], noHold, 'kr');
  assert.equal(w.end_tier, 'GRANDMASTER');
  assert.equal(w.peak_lp, 1400);
  const after = { ...e, fetched_at: '2026-12-02T10:00:00Z' };
  assert.deepEqual(freezeOverSets([m], [after], noHold, 'kr'), [], 'Stand nach dem Ende bleibt');
  const closed = noHold.map(s => (s.state === 'ended' ? { ...s, state: 'closed' } : s));
  assert.deepEqual(freezeOverSets([m], [e], closed, 'kr'), [], 'abgeschlossen: nie mehr');
});

test('Neuabruf: laufendes Set wird wie bisher geschrieben', () => {
  const e = { ...row({ set_number: 19, set_label: 'TFTSet19', peak_tier: 'GOLD', peak_lp: 10 }), fetched_at: '2026-12-02T10:00:00Z' };
  const m = row({ set_number: 19, set_label: 'TFTSet19', peak_tier: 'PLATINUM', peak_lp: 20 });
  assert.deepEqual(freezeOverSets([m], [e], states, 'kr'), [m]);
  assert.equal(freezeOverSets([row({ end_tier: 'MASTER', end_lp: 5 })], [{ ...e, set_number: 18, set_label: 'TFTSet18', end_tier: 'GOLD' }], states, 'la1').length, 1);
});

test('Neuabruf unter anderer Region: Zustand und Region der gespeicherten Zeile (Set-Sperre #79)', () => {
  const e = { ...row({ region: 'kr', peak_tier: 'CHALLENGER', peak_lp: 1000, end_tier: 'MASTER', end_lp: 40, total_games: 200 }), fetched_at: '2026-11-20T00:00:00Z' };
  const m = row({ peak_tier: 'CHALLENGER', peak_lp: 1300, end_tier: 'GRANDMASTER', end_lp: 700, total_games: 260 });
  assert.deepEqual(freezeOverSets([m], [e], states, 'la1'), [], 'kr beendet: bleibt stehen, obwohl la1 Set 18 noch spielt');
  const gap = { ...e, end_lp: null, total_games: null };
  const [w] = freezeOverSets([{ ...m, end_tier: 'MASTER' }], [gap], states, 'la1');
  assert.equal(w.region, 'kr', 'Zeile behaelt ihre Region');
  assert.equal(w.peak_lp, 1000);
  assert.equal(w.end_lp, 700, 'nur Leeres gefuellt');
  assert.equal(w.total_games, 260);
  const [x] = freezeOverSets([m], [{ ...e, region: 'la1' }], states, 'kr');
  assert.equal(x.region, 'la1', 'Zeile in la1 (laeuft noch), Aufruf aus kr: wie laufendes Set');
  assert.equal(x.peak_lp, 1300);
  const [n] = freezeOverSets([row({ set_number: 17, set_label: 'TFTSet17', end_tier: 'GOLD' })], [e], states, 'la1');
  assert.equal(n.region, undefined, 'neues Set: Region des Aufrufs kommt beim Speichern');
});

test('Sperre wie die DB: ab closing/closed, ohne Zeile nur vor dem aeltesten Set', () => {
  const closed = states.map(s => (s.region === 'kr' && s.set_number === 18 ? { ...s, state: 'closed' } : s));
  assert.equal(setIsLocked(states, 18, 'kr'), false, 'ended ist noch offen');
  assert.equal(setIsLocked(closed, 18, 'kr'), true);
  assert.equal(setIsLocked(closed, 18, 'la1'), false);
  assert.equal(setIsLocked(closed, 17, 'euw1'), true);
  assert.equal(setIsLocked(closed, 19, 'euw1'), false);
  assert.equal(setIsLocked([], 17, 'kr'), false);
});

test('Sperre vorhersagen: Regionswechsel und gesperrte Felder wie tft_rank_history_lock', () => {
  const closed = states.map(s => (s.region === 'kr' && s.set_number === 18 ? { ...s, state: 'closed' } : s));
  const e = row({ region: 'kr', peak_tier: 'CHALLENGER', peak_lp: 1000, end_tier: 'MASTER', end_lp: null, total_games: 200, end_src: null });
  assert.deepEqual(lockedFieldChanges(e, { ...e, region: 'la1' }, closed, 'la1'), ['region']);
  assert.deepEqual(lockedFieldChanges(e, { ...e, region: 'la1' }, states, 'la1'), [], 'nur beendet: DB sperrt nicht');
  assert.deepEqual(lockedFieldChanges(e, { end_tier: 'MASTER', end_lp: 30 }, closed, 'kr'), [], 'leere End-LP bei gleicher Stufe');
  assert.deepEqual(
    lockedFieldChanges(e, { end_tier: 'GRANDMASTER', end_lp: 700, total_games: 250, peak_lp: 1300 }, closed, 'kr'),
    ['peak_lp', 'end_lp', 'end_tier', 'total_games'],
  );
  assert.deepEqual(lockedFieldChanges(e, { peak_lp: 1300, peak_checked_at: '2026-12-06T00:00:00Z', peak_check: 'ok' }, closed, 'kr'), [],
    'einmalige Pruefung darf den Hoechststand heben');
  const checked = { ...e, peak_checked_at: '2026-12-05T00:00:00+00:00', peak_check: 'ok' };
  assert.deepEqual(lockedFieldChanges(checked, { peak_checked_at: '2026-12-05T00:00:00Z' }, closed, 'kr'), [], 'gleiche Zeit, andere Schreibweise');
  assert.deepEqual(lockedFieldChanges(checked, { peak_lp: 1300, peak_checked_at: '2026-12-06T00:00:00Z' }, closed, 'kr'), ['peak_checked_at', 'peak_lp']);
});

test('Sperre vor dem Upsert: gesperrte Felder bekommen den alten Wert, ohne Rest faellt die Zeile weg', () => {
  const closed = states.map(s => (s.region === 'kr' && s.set_number === 18 ? { ...s, state: 'closed' } : s));
  const e = row({ region: 'kr', peak_tier: 'CHALLENGER', peak_lp: 1000, end_tier: 'MASTER', end_lp: null, total_games: 200, end_src: null });
  const m = row({ peak_tier: 'CHALLENGER', peak_lp: 1300, end_tier: 'MASTER', end_lp: 30, total_games: 200 });
  const a = guardLockedRows([m], [e], closed, 'la1');
  assert.deepEqual(a.blocked, [{ set: 'TFTSet18', set_number: 18, region: 'kr', fields: ['region', 'peak_lp'] }]);
  assert.equal(a.send.length, 1);
  assert.equal(a.send[0].region, 'kr');
  assert.equal(a.send[0].peak_lp, 1000);
  assert.equal(a.send[0].end_lp, 30, 'erlaubte Fuellung bleibt');
  assert.deepEqual(lockedFieldChanges(e, a.send[0], closed, 'la1'), [], 'danach keine Abweisung mehr');
  const b = guardLockedRows([{ ...m, end_lp: null }], [e], closed, 'la1');
  assert.equal(b.blocked.length, 1);
  assert.deepEqual(b.send, [], 'nur Gesperrtes: nicht schicken');
  const c = guardLockedRows([m], [e], states, 'la1');
  assert.deepEqual(c, { send: [m], blocked: [] }, 'nicht gesperrt: unveraendert');
  const fresh = row({ set_number: 17, set_label: 'TFTSet17', end_tier: 'GOLD' });
  assert.deepEqual(guardLockedRows([fresh], [e], closed, 'la1').send, [fresh], 'neue Zeile: Insert, kein Trigger');
});

test('dak.gg-Verlauf endet mit dem Set der Region, nicht mit dak.ggs Saisonwechsel', () => {
  const t = iso => Date.parse(iso);
  const logs = [
    [t('2026-11-30T10:00:00Z'), 'Challenger', 'I', 1500, 400],
    [t('2026-12-01T18:00:00Z'), 'Challenger', 'I', 1400, 405],
    [t('2026-12-01T20:30:00Z'), 'Gold', 'IV', 10, 5],       // nach der letzten vollen Liste: Abfall
    [t('2026-12-02T09:00:00Z'), 'Master', 'I', 1900, 60],   // nach dem Ende
  ];
  const end = setEndWindow(states, 18, 'kr');
  assert.deepEqual(peakFromLeagueLogs(logs, null, end), { tier: 'CHALLENGER', lp: 1500 });
  assert.equal(gamesFromLeagueLogs(logs, null, end), 405);
  assert.equal(endFromLeagueLogs(logs, null, 'CHALLENGER', end), 1400);
  const late = [...logs.slice(0, 2), [t('2026-12-01T20:30:00Z'), 'Challenger', 'I', 1550, 406]];
  assert.deepEqual(peakFromLeagueLogs(late, null, end), { tier: 'CHALLENGER', lp: 1550 }, 'letztes Spiel vor der leeren Liste zaehlt');
});

test('geprueftes Ende (end_src) mit gleich vielen Spielen bleibt, ungeprueftes nicht', () => {
  const q = { region: 'kr', set_number: 18, peak_tier: 'CHALLENGER', peak_rank: null, peak_lp: 900, peak_src: 'riot', last_tier: 'CHALLENGER', last_rank: null, last_lp: 719, last_games: 306, end_ok: true };
  const ext = { end_tier: 'GRANDMASTER', end_lp: 469, total_games: 306 };
  assert.equal(overlaySetRanks([row({ ...ext, end_src: 'dakgg' })], [q], states, 'kr')[0].end_lp, 469);
  assert.equal(overlaySetRanks([row(ext)], [q], states, 'kr')[0].end_lp, 719);
  assert.equal(overlaySetRanks([row({ ...ext, end_src: 'dakgg', total_games: 305 })], [q], states, 'kr')[0].end_lp, 719);
});

test('Hoechststand aus dem Verlauf zaehlt nur mit Riot-Anker, auch unter Master', () => {
  const end = { lastFull: Date.parse(FULL), ended: Date.parse(ENDED) };
  const at = (d) => Date.parse(`2026-11-${d}T10:00:00Z`);
  const logs = [[at('10'), 'DIAMOND', 'II', 40, 80, 40], [at('11'), 'DIAMOND', 'I', 12, 84, 43], [at('12'), 'DIAMOND', 'II', 90, 85, 43]];
  const m = [{ tier: 'DIAMOND', rank: 'II', lp: 40, games_played: 80 }];
  assert.deepEqual(anchoredPeakFromLogs(logs, null, end, m), { anchors: 1, peak: { tier: 'DIAMOND', div: 'I', lp: 12 } });
  assert.deepEqual(anchoredPeakFromLogs(logs, null, end, [{ ...m[0], games_played: 81 }]), { anchors: 0, peak: null });
  assert.deepEqual(anchoredPeakFromLogs(logs, null, end, []), { anchors: 0, peak: null });
  // Set-19-Spiele nach dem Ende zaehlen nicht
  const after = [...logs, [Date.parse(ENDED) + 3_600_000, 'CHALLENGER', 'I', 1500, 4, 4]];
  assert.equal(anchoredPeakFromLogs(after, null, end, m).peak.tier, 'DIAMOND');
  // gemischte Schreibweise, Master ohne Division
  assert.equal(anchoredPeakFromLogs([[at('10'), 'Master', 'I', 30, 90, 1]], null, end, [{ tier: 'MASTER', rank: 'I', lp: 30, games_played: 90 }]).anchors, 1);
});

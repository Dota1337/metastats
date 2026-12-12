import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickLeagueTournaments, standingsMatchIds, assignLeagueMatches, matchGroup,
  needsOlderPage, needsNewerPage, localDayKey, dateFromDayKey, nextMatchDayKey,
  tournamentDayMs, STALE_UNSTARTED_MS, parseStandingsV3, standingGroups, distinctTeamCount, groupTinted,
  standingsCompletedMatches, calendarCoverStartMs, firstFullDayKey, mainListFromKey, calendarDayLeagues,
  calendarCoveredKey, matchTeamCount,
} from './lol-league-schedule.ts';

// ── Tabelle: Gruppen (echte Riot-Faelle, getStandingsV3 am 12.12.2026) ─────
const team = (code, w, l) => ({ name: code, code, image: '', record: { wins: w, losses: l } });
const v3 = (stages) => ({ data: { standings: [{ stages }] } });

test('alle Gruppen einer Stufe, Name = Abschnitt (LCK Legend/Rise)', () => {
  const out = parseStandingsV3(v3([
    { name: 'Groups', sections: [
      { name: 'Legend Group', rankings: [{ ordinal: 1, teams: [team('GEN', 5, 3)] }, { ordinal: 2, teams: [team('T1', 5, 3)] }] },
      { name: 'Rise Group', rankings: [{ ordinal: 1, teams: [team('BFX', 6, 2)] }] },
    ] },
    { name: 'Playoffs', sections: [{ name: 'Bracket', rankings: [] }] },
  ]));
  assert.deepEqual(out.map((e) => `${e.groupKey}:${e.group}:${e.ordinal}`), ['0-0:Legend Group:1', '0-0:Legend Group:2', '0-1:Rise Group:1']);
  assert.deepEqual(out[0].teams[0], { name: 'GEN', code: 'GEN', image: '', wins: 5, losses: 3 });
});

test('mehrere Stufen: „Stufe · Abschnitt", gleiche Namen nur einmal (Prime League)', () => {
  const out = parseStandingsV3(v3([
    { name: 'Round 1', sections: [{ name: 'Round 1', rankings: [{ ordinal: 1, teams: [team('BIG', 7, 2)] }] }] },
    { name: 'Group Stage', sections: [
      { name: 'Group A', rankings: [{ ordinal: 1, teams: [team('BIG', 3, 1)] }] },
      { name: 'Group B', rankings: [{ ordinal: 1, teams: [team('G2N', 4, 0)] }] },
    ] },
  ]));
  assert.deepEqual([...new Set(out.map((e) => e.group))], ['Round 1', 'Group Stage · Group A', 'Group Stage · Group B']);
  const groups = standingGroups(out);
  assert.equal(groups.length, 3);
  assert.equal(distinctTeamCount(groups), 2); // BIG steht zweimal, zaehlt einmal
});

test('Gleichstand: Riots Platz, nicht hochgezaehlt (lck_split_3_2025: 2 = T1 + HLE, dann 4)', () => {
  const out = parseStandingsV3(v3([{ name: 'Groups', sections: [{ name: 'Legend Group', rankings: [
    { ordinal: 1, teams: [team('GEN', 29, 1)] },
    { ordinal: 2, teams: [team('T1', 20, 10), team('HLE', 20, 10)] },
    { ordinal: 4, teams: [team('KT', 15, 16)] },
  ] }] }]));
  const [g] = standingGroups(out);
  assert.deepEqual(g.rows.map((r) => `${r.team.code}:${r.rank}:${r.position}`), ['GEN:1:1', 'T1:2:2', 'HLE:2:3', 'KT:4:4']);
  assert.equal(g.played, true);
});

test('vor dem ersten Spiel kein Platz (lec_winter_2027: alle 10 auf 1, 0-0)', () => {
  const codes = ['SK', 'GX', 'MKOI', 'SHFT', 'TH', 'KC', 'NAVI', 'FNC', 'G2', 'VIT'];
  const out = parseStandingsV3(v3([{ name: 'Regular Season', sections: [{ name: 'Regular Season', rankings: [
    { ordinal: 1, teams: codes.map((c) => team(c, 0, 0)) },
  ] }] }]));
  const [g] = standingGroups(out);
  assert.equal(g.played, false);
  assert.ok(g.rows.every((r) => r.rank === null));
  assert.equal(distinctTeamCount([g]), 10);
});

test('Platzhalter „TBD" fallen raus, leere Gruppe verschwindet (ljl_split_1_2027)', () => {
  const tbd = { name: 'TBD', code: 'TBD', record: { wins: 0, losses: 0 } };
  const out = parseStandingsV3(v3([{ name: 'Regular Season', sections: [
    { name: 'Group A', rankings: [{ ordinal: 1, teams: [tbd, tbd, tbd] }] },
    { name: 'Group B', rankings: [{ ordinal: 1, teams: [team('SG', 0, 0), tbd] }] },
  ] }]));
  const groups = standingGroups(out);
  assert.deepEqual(groups.map((g) => `${g.name}:${g.rows.length}`), ['Group B:1']);
});

test('gleicher Stufenname mehrfach (ljl_storm_2025 „Swiss" ×3) bleibt getrennt', () => {
  const out = parseStandingsV3(v3([1, 2, 3].map((n) => ({ name: 'Swiss', sections: [{ name: 'Swiss', rankings: [{ ordinal: 1, teams: [team(`T${n}`, 1, 0)] }] }] }))));
  assert.equal(standingGroups(out).length, 3);
});

test('alte Antwort ohne group/groupKey = eine Gruppe ohne Namen', () => {
  const groups = standingGroups([
    { ordinal: 1, teams: [{ name: 'A', code: 'A', wins: 2, losses: 0 }] },
    { ordinal: 2, teams: [{ name: 'B', code: 'B', wins: 1, losses: 1 }] },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, null);
  assert.deepEqual(groups[0].rows.map((r) => r.rank), [1, 2]);
});

test('Faerbung erst ab 6 Teams je Gruppe und nur mit Spielen', () => {
  const grp = (n, w) => standingGroups(parseStandingsV3(v3([{ name: 'S', sections: [{ name: 'S', rankings:
    Array.from({ length: n }, (_, i) => ({ ordinal: i + 1, teams: [team(`T${i}`, w, 0)] })) }] }])))[0];
  assert.equal(groupTinted(grp(5, 1)), false); // LCK Legend Group
  assert.equal(groupTinted(grp(6, 1)), true);
  assert.equal(groupTinted(grp(10, 1)), true);  // LEC
  assert.equal(groupTinted(grp(10, 0)), false); // vor dem ersten Spiel
});

test('kaputte oder leere Eingabe → leere Tabelle', () => {
  assert.deepEqual(parseStandingsV3(null), []);
  assert.deepEqual(parseStandingsV3({ data: { standings: [] } }), []);
  assert.deepEqual(standingGroups([]), []);
});

const T = (slug, startDate, endDate) => ({ id: `id_${slug}`, slug, startDate, endDate });
const at = (iso) => Date.parse(iso);

// Echte LEC-Turniere (Riot, 12.12.2026)
const LEC = [
  T('lec_summer_2027', '2027-07-26', '2027-10-03'),
  T('lec_spring_2027', '2027-04-19', '2027-06-20'),
  T('lec_winter_2027', '2027-01-15', '2027-03-14'),
  T('lec_split_3_2026', '2026-07-23', '2026-09-20'),
  T('lec_split_2_2026', '2026-03-27', '2026-06-07'),
];

test('Pause zwischen zwei Turnieren: zuletzt gestartetes + fruehestes kuenftiges', () => {
  const { current, next } = pickLeagueTournaments(LEC, at('2026-12-12T18:00:00Z'));
  assert.equal(current.slug, 'lec_split_3_2026');
  assert.equal(next.slug, 'lec_winter_2027');
});

test('Eingabe wird nicht umsortiert', () => {
  const copy = LEC.map((t) => t.slug);
  pickLeagueTournaments(LEC, at('2026-12-12T18:00:00Z'));
  assert.deepEqual(LEC.map((t) => t.slug), copy);
});

test('laufendes Turnier', () => {
  const { current, next } = pickLeagueTournaments(LEC, at('2027-02-01T12:00:00Z'));
  assert.equal(current.slug, 'lec_winter_2027');
  assert.equal(next.slug, 'lec_spring_2027');
});

test('letzter Turniertag spaet abends zaehlt noch als laufend (Enddatum ganzer Tag)', () => {
  const list = [T('lck_split_3_2026', '2026-07-28', '2026-09-13'), T('lck_split_2_2026', '2026-03-31', '2026-06-14')];
  // 13.09. 23:30 MESZ = 21:30 UTC
  const { current } = pickLeagueTournaments(list, at('2026-09-13T21:30:00Z'));
  assert.equal(current.slug, 'lck_split_3_2026');
});

test('nur kuenftige Turniere: kein Haupt-Turnier', () => {
  const { current, next } = pickLeagueTournaments([T('x_2027', '2027-01-22', '2027-03-01')], at('2026-12-12T00:00:00Z'));
  assert.equal(current, null);
  assert.equal(next.slug, 'x_2027');
});

test('keine Turniere', () => {
  assert.deepEqual(pickLeagueTournaments([], Date.now()), { current: null, next: null });
});

test('zwei laufen gleichzeitig: das zuletzt gestartete', () => {
  const list = [T('summer', '2024-05-31', '2024-09-02'), T('qualifier', '2024-08-30', '2024-09-03')];
  assert.equal(pickLeagueTournaments(list, at('2024-09-01T10:00:00Z')).current.slug, 'qualifier');
});

test('falsches Enddatum (eu_lcs_summer_2013 laut Riot bis 2022) verdraengt keine neueren Turniere', () => {
  const list = [T('eu_lcs_summer_2013', '2013-05-01', '2022-08-26'), T('eu_lcs_spring_2018', '2018-01-19', '2018-04-08')];
  // Beide laufen am 01.03.2018 laut Daten — das zuletzt gestartete gewinnt.
  assert.equal(pickLeagueTournaments(list, at('2018-03-01T00:00:00Z')).current.slug, 'eu_lcs_spring_2018');
});

test('Turnier ohne gueltige Daten wird ignoriert', () => {
  const list = [T('kaputt', '', 'x'), T('ok', '2026-01-01', '2026-02-01')];
  assert.equal(pickLeagueTournaments(list, at('2026-12-01T00:00:00Z')).current.slug, 'ok');
});

test('standingsMatchIds: Kennungen aus allen Abschnitten, leer → null', () => {
  const v1 = { data: { standings: [{ stages: [
    { sections: [{ matches: [{ id: 'a' }, { id: 'b' }] }, { matches: [{ id: 'c' }] }] },
    { sections: [{ matches: [{ id: 'a' }] }] },
  ] }] } };
  assert.deepEqual([...standingsMatchIds(v1)].sort(), ['a', 'b', 'c']);
  assert.equal(standingsMatchIds({ data: { standings: [] } }), null);
  assert.equal(standingsMatchIds(null), null);
});

const now = at('2026-12-12T18:00:00Z');
const cur = T('lec_split_3_2026', '2026-07-23', '2026-09-20');
const nxt = T('lec_winter_2027', '2027-01-15', '2027-03-14');
const E = (id, startTime, state) => ({ id, startTime, state });

test('Ergebnisse nur aus dem Haupt-Turnier, Kommend aus der ganzen Liga', () => {
  const events = [
    E('old', '2026-05-01T16:00:00Z', 'completed'),     // Vor-Turnier → raus
    E('r1', '2026-07-24T16:00:00Z', 'completed'),
    E('r2', '2026-09-20T16:00:00Z', 'completed'),
    E('u1', '2027-01-15T16:00:00Z', 'unstarted'),
    E('u2', '2027-01-16T16:00:00Z', 'unstarted'),
  ];
  const out = assignLeagueMatches(events, {
    current: cur, next: nxt, currentIds: new Set(['r1', 'r2']), nextIds: new Set(['u1', 'u2']), nowMs: now,
  });
  assert.deepEqual(out.map((m) => `${m.id}:${m.group}`), ['r1:current', 'r2:current', 'u1:next', 'u2:next']);
});

test('Riots Spiel-Liste schlaegt das Zeitfenster (ueberlappende Turniere, LPL 2024)', () => {
  const summer = T('lpl_summer_2024', '2024-05-31', '2024-09-02');
  const quali = T('lpl_regional_qualifier_2024', '2024-08-30', '2024-09-03');
  const final = E('final', '2024-08-30T08:00:00Z', 'completed');
  // Nur Zeitfenster: das Finale faellt in den Qualifier
  assert.equal(matchGroup(final, { current: quali, next: null, currentIds: null, nextIds: null, nowMs: now }), 'current');
  // Mit Riots Liste des Qualifiers: gehoert nicht dazu
  assert.equal(matchGroup(final, { current: quali, next: null, currentIds: new Set(['q1']), nextIds: null, nowMs: now }), 'other');
});

test('Rueckfall Zeitfenster endet am Start des naechsten Turniers und am Ende + 1 Tag', () => {
  const input = { current: cur, next: nxt, currentIds: null, nextIds: null, nowMs: now };
  assert.equal(matchGroup(E('a', '2026-09-20T22:00:00Z', 'completed'), input), 'current');
  assert.equal(matchGroup(E('b', '2026-09-21T00:00:00Z', 'completed'), input), 'other');
  assert.equal(matchGroup(E('c', '2027-01-15T16:00:00Z', 'unstarted'), input), 'next');
});

test('laufendes Spiel bleibt, liegengebliebenes ungestartetes faellt raus', () => {
  const events = [
    E('live', '2026-12-12T16:00:00Z', 'inProgress'),
    E('late', new Date(now - STALE_UNSTARTED_MS + 60_000).toISOString(), 'unstarted'),
    E('stale', '2025-05-30T08:00:00Z', 'unstarted'),
  ];
  const out = assignLeagueMatches(events, { current: cur, next: null, currentIds: null, nextIds: null, nowMs: now });
  assert.deepEqual(out.map((m) => m.id), ['late', 'live']); // aufsteigend nach Startzeit
});

test('doppelte Kennung nur einmal, kaputte Zeit faellt raus, Reihenfolge aufsteigend', () => {
  const events = [
    E('r2', '2026-08-02T16:00:00Z', 'completed'),
    E('r1', '2026-07-24T16:00:00Z', 'completed'),
    E('r1', '2026-07-24T16:00:00Z', 'completed'),
    E('x', 'kaputt', 'completed'),
  ];
  const out = assignLeagueMatches(events, { current: cur, next: null, currentIds: null, nextIds: null, nowMs: now });
  assert.deepEqual(out.map((m) => m.id), ['r1', 'r2']);
});

test('ohne Haupt-Turnier keine Ergebnisse', () => {
  const out = assignLeagueMatches([E('r', '2026-08-01T00:00:00Z', 'completed')], {
    current: null, next: nxt, currentIds: null, nextIds: null, nowMs: now,
  });
  assert.equal(out.length, 0);
});

test('Blaettern: aeltere Seite bis vor den Turnierstart, neuere nur bei offenen Spielen', () => {
  assert.equal(needsOlderPage([E('a', '2026-08-03T00:00:00Z', 'completed')], cur), true);
  assert.equal(needsOlderPage([E('a', '2026-07-01T00:00:00Z', 'completed')], cur), false);
  assert.equal(needsOlderPage([E('a', '2026-08-03T00:00:00Z', 'completed')], null), false);
  assert.equal(needsNewerPage([E('a', '2026-09-20T00:00:00Z', 'completed')]), false);
  assert.equal(needsNewerPage([E('a', '2026-09-20T00:00:00Z', 'completed'), E('b', '2027-02-08T00:00:00Z', 'unstarted')]), true);
  assert.equal(needsNewerPage([]), false);
});

test('tournamentDayMs: Datum ohne Uhrzeit = Mitternacht UTC', () => {
  assert.equal(tournamentDayMs('2026-11-15'), at('2026-11-15T00:00:00Z'));
});

test('Kalender-Schluessel: hin und zurueck unabhaengig von der Zeitzone', () => {
  for (const k of ['2026-12-31', '2027-01-15', '2027-03-28', '2026-10-25']) {
    assert.equal(localDayKey(dateFromDayKey(k)), k);
  }
});

test('Naechster Spieltag: nur bei leerem Zeitraum, erster Tag danach', () => {
  const keys = ['2026-11-14', '2027-01-15', '2027-01-16', '2027-02-21'];
  assert.equal(nextMatchDayKey(keys, '2026-12-07', '2026-12-13'), '2027-01-15');
  assert.equal(nextMatchDayKey(keys, '2027-01-11', '2027-01-17'), null); // Woche mit Spielen
  assert.equal(nextMatchDayKey(keys, '2026-12-01', '2026-12-31'), '2027-01-15'); // Monat
  assert.equal(nextMatchDayKey(keys, '2027-02-22', '2027-02-28'), null); // nichts danach
  assert.equal(nextMatchDayKey(keys, '2026-11-16', '2026-11-22'), '2027-01-15'); // leere Woche in der Vergangenheit
});

// ── Eingestellte Ligen: Ergebnisse aus Riots Spiel-Liste (getStandings v1) ──
test('nur gespielte Spiele, Riots Reihenfolge, Abschnittsname (lcl/wqs/tft_esports)', () => {
  const tm = (code, outcome, gameWins) => ({ name: code, code, image: 'i', result: { outcome, gameWins } });
  const v1 = { data: { standings: [{ stages: [{ name: 'Regular Season', sections: [{ name: 'Regular Season', matches: [
    { id: '1', state: 'completed', teams: [tm('CC', 'loss', 0), tm('BSGG', 'win', 1)] },
    { id: '2', state: 'unstarted', teams: [tm('A', null, 0), tm('B', null, 0)] },
    { id: '3', state: 'inProgress', teams: [tm('TFT', null, 0), tm('TFT', null, 0)] }, // tft_esports
    { id: '4', state: 'completed', teams: [tm('SHFT', 'win', 3), tm('GGR', 'loss', 0)] },
  ] }] }] }] } };
  const out = standingsCompletedMatches(v1);
  assert.deepEqual(out.map((m) => m.teams.map((t) => `${t.code}:${t.gameWins}`).join('-')), ['CC:0-BSGG:1', 'SHFT:3-GGR:0']);
  assert.equal(out[0].blockName, 'Regular Season');
  assert.deepEqual(out[1].teams[0], { name: 'SHFT', code: 'SHFT', image: 'i', outcome: 'win', gameWins: 3 });
  assert.deepEqual(standingsCompletedMatches(null), []);
  assert.deepEqual(standingsCompletedMatches({ data: {} }), []);
});

// ── Kalender ueber 12 Monate ───────────────────────────────────────────────
test('Jahresliste beginnt am Monatsanfang vor 12 Monaten (UTC)', () => {
  assert.equal(calendarCoverStartMs(Date.UTC(2026, 11, 12, 20)), Date.UTC(2025, 11, 1));
  assert.equal(calendarCoverStartMs(Date.UTC(2027, 0, 15)), Date.UTC(2026, 0, 1)); // ganzes 2026 bleibt
  assert.equal(calendarCoverStartMs(Date.UTC(2026, 2, 31)), Date.UTC(2025, 2, 1));
});

test('erster ganzer Tag = Tag nach dem angeschnittenen fruehesten Tag (lokal)', () => {
  assert.equal(firstFullDayKey(new Date(2026, 8, 3, 17, 0).getTime()), '2026-09-04');
  assert.equal(firstFullDayKey(new Date(2025, 11, 31, 23, 59).getTime()), '2026-01-01'); // Jahreswechsel
  const first = new Date(2026, 8, 3, 17, 0).toISOString();
  assert.equal(mainListFromKey([new Date(2026, 10, 14, 12).toISOString(), first]), '2026-09-04');
  assert.equal(mainListFromKey([]), null);
  assert.equal(mainListFromKey(['kaputt']), null);
});

test('Kalendertage: Jahresliste nur vor der Hauptliste, ohne Hauptliste ganz', () => {
  const at = (m, d, h = 18) => new Date(2026, m, d, h).toISOString();
  const main = [{ leagueSlug: 'lec', startTime: at(8, 3) }, { leagueSlug: 'lck', startTime: at(8, 5) }];
  const year = [['lpl', at(7, 20)], ['lck', at(8, 3, 10)], ['lec', at(8, 5)], ['tsl', at(8, 4)], ['', at(7, 1)], ['x', 'kaputt']];
  const mainFrom = mainListFromKey(main.map((e) => e.startTime)); // 2026-09-04
  const days = calendarDayLeagues(main, year, mainFrom);
  assert.deepEqual([...days['2026-08-20']], ['lpl']);
  assert.deepEqual([...days['2026-09-03']].sort(), ['lck', 'lec']); // angeschnittener Tag aus beiden
  assert.equal(days['2026-09-04'], undefined); // ab der Grenze nur die Hauptliste
  assert.deepEqual([...days['2026-09-05']], ['lck']);
  assert.equal(days['2026-08-01'], undefined); // Eintrag ohne Liga
  const noMain = calendarDayLeagues([], year, null);
  assert.deepEqual([...noMain['2026-09-04']], ['tsl']);
});

test('Abdeckung: frueheste der beiden Grenzen, unbekannt bleibt unbekannt', () => {
  assert.equal(calendarCoveredKey('2026-09-04', null), '2026-09-04');
  assert.equal(calendarCoveredKey('2026-09-04', '2025-12-01'), '2025-12-01');
  assert.equal(calendarCoveredKey('2026-09-04', '2026-10-01'), '2026-09-04'); // Teil-Jahresliste
  assert.equal(calendarCoveredKey(null, '2025-12-01'), '2025-12-01');
  assert.equal(calendarCoveredKey(null, null), null);
});

test('Naechster Spieltag nur im abgedeckten Bereich (sonst Sprung ueber den August)', () => {
  const keys = ['2026-08-20', '2026-09-03', '2027-01-15'];
  assert.equal(nextMatchDayKey(keys, '2026-08-10', '2026-08-16', '2026-09-04'), null); // noch nicht geladen
  assert.equal(nextMatchDayKey(keys, '2026-08-10', '2026-08-16', '2025-12-01'), '2026-08-20');
  assert.equal(nextMatchDayKey(keys, '2026-12-07', '2026-12-13', '2026-09-04'), '2027-01-15');
  assert.equal(nextMatchDayKey(keys, '2026-08-10', '2026-08-16'), '2026-08-20'); // ohne Grenze wie bisher
});

test('Teams ohne Tabelle: aus den Spielen, jedes einmal, ohne TBD', () => {
  const m = (a, b) => ({ teams: [{ code: a, name: a }, { code: b, name: b }] });
  assert.equal(matchTeamCount([m('KC', 'BLG'), m('BLG', 'T1'), m('TBD', 'TBD'), m('kc', 'GEN')]), 4);
  assert.equal(matchTeamCount([{ teams: [{ name: 'Shifters', code: '' }, { name: 'Golden Guardians' }] }]), 2);
  assert.equal(matchTeamCount([{}, { teams: [] }]), 0);
});

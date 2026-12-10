// Tests fuer den Wochenlauf der Team-Daten: Bilder-Uebernahme im Crawl
// (lib/pro-team-images.mjs) und das Gatter nach der Anreicherung
// (pro-teams-enrich-gate.mjs).
//
// Warum: Jeder Crawl baute frische Kader mit Dateinamen statt Bild-Adressen
// (Seite zeigte „?"), und die Anreicherung lief in keinem Zeitplan. Jetzt
// laeuft sie woechentlich — sie darf aber nie weniger zurueckgeben als der
// Crawl, sonst spielt der Lauf dessen Stand zurueck.
//
// Lauf: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { carryRosterImages, isImageUrl, isPlaceholderImage, isRealImage, proTeamsCounts } from './lib/pro-team-images.mjs';
import { enrichGate } from './pro-teams-enrich-gate.mjs';

const URL_A = 'https://static.lolesports.com/players/a.png';
const URL_B = 'https://static.wikia.nocookie.net/lolesports_gamepedia_en/images/1/1a/B.png/revision/latest';
const PH_HEAD = 'http://static.lolesports.com/players/default-headshot.png';
const PH_SIL = 'http://static.lolesports.com/players/silhouette.png';

test('carryRosterImages: Adresse bleibt, Dateiname/fehlend → Bild der Vorwoche, sonst null', () => {
  const old = [
    { name: 'Faker', image: URL_A },
    { name: 'Oner', image: 'Oner 2024.png' },
    { name: 'Gumayusi', image: URL_B },
  ];
  const fresh = [
    { name: 'faker ', image: 'Faker 2025.png', role: 'Mid' },
    { name: 'Oner', image: null },
    { name: 'Keria', image: URL_B },
    { name: 'Neu', image: 'Neu.png' },
    { name: 'OhneFeld' },
  ];
  const out = carryRosterImages(fresh, old);
  assert.deepEqual(out.map(m => m.image), [URL_A, null, URL_B, null, null]);
  assert.equal(out[0].role, 'Mid', 'uebrige Felder bleiben');
  assert.equal(out[2], fresh[2], 'unveraendertes Mitglied wird nicht kopiert');
  assert.equal(fresh[0].image, 'Faker 2025.png', 'Eingabe bleibt unveraendert');
  assert.deepEqual(carryRosterImages(fresh, undefined).map(m => m.image), [null, null, URL_B, null, null]);
  assert.deepEqual(carryRosterImages(undefined, old), []);
});

test('isImageUrl / proTeamsCounts', () => {
  assert.equal(isImageUrl('https://x/y.png'), true);
  assert.equal(isImageUrl('HTTP://x'), true);
  assert.equal(isImageUrl('Faker.png'), false);
  assert.equal(isImageUrl(null), false);
  const c = proTeamsCounts({ teams: [
    { logo: URL_A, roster: [{ image: URL_A }, { image: 'x.png' }, { image: null }, {}] },
    { logo: 'logo.png', roster: [] },
  ] });
  assert.deepEqual(c, { teams: 2, logos: 1, members: 4, images: 1, placeholders: 0, bareImages: 1 });
  assert.deepEqual(proTeamsCounts(null), { teams: 0, logos: 0, members: 0, images: 0, placeholders: 0, bareImages: 0 });
});

test('Ersatzkopf von lolesports ist eine Adresse, aber kein echtes Foto', () => {
  for (const u of [PH_HEAD, PH_SIL, 'https://static.lolesports.com/players/default-headshot.png?x=1']) {
    assert.equal(isImageUrl(u), true, u);
    assert.equal(isPlaceholderImage(u), true, u);
    assert.equal(isRealImage(u), false, u);
  }
  for (const u of [URL_A, URL_B, 'http://static.lolesports.com/players/1591438420370_stefan.png',
    'https://x/players/default-headshot.png.jpg', 'https://x/default-headshot.png']) {
    assert.equal(isPlaceholderImage(u), false, u);
    assert.equal(isRealImage(u), true, u);
  }
  assert.equal(isRealImage('default-headshot.png'), false);
  assert.equal(isRealImage(null), false);
  const c = proTeamsCounts({ teams: [{ roster: [{ image: PH_HEAD }, { image: URL_A }, { image: PH_SIL }] }] });
  assert.equal(c.images, 3);
  assert.equal(c.placeholders, 2);
});

// Echter Stand als Grundlage, Dateinamen so bereinigt wie der Crawl es jetzt tut.
const REAL = JSON.parse(readFileSync(new URL('../public/pro-teams.json', import.meta.url), 'utf8'));
const crawled = { ...REAL, teams: REAL.teams.map(t => ({ ...t, roster: carryRosterImages(t.roster, t.roster) })) };
const raw = v => JSON.stringify(v);

test('echter Stand: Crawl-Bereinigung laesst keine Dateinamen und verliert keine Adresse', () => {
  const before = proTeamsCounts(REAL), after = proTeamsCounts(crawled);
  assert.ok(before.teams > 300 && before.images > 200, JSON.stringify(before));
  assert.equal(after.bareImages, 0);
  assert.equal(after.images, before.images);
  assert.equal(after.members, before.members);
});

test('Gatter: Anreicherung, die nur ergaenzt, ist in Ordnung', () => {
  const enriched = structuredClone(crawled);
  let added = 0;
  for (const t of enriched.teams) {
    if (!isImageUrl(t.logo) && added < 3) { t.logo = URL_A; added++; }
    for (const m of t.roster) if (!isImageUrl(m.image) && added < 10) { m.image = URL_B; added++; }
  }
  assert.equal(added, 10);
  assert.deepEqual(enrichGate(raw(crawled), raw(enriched)), []);
  assert.deepEqual(enrichGate(raw(crawled), raw(crawled)), [], 'nichts gefunden ist auch in Ordnung');
});

test('Gatter: Ersatzkopf durch echtes Foto ersetzen ist in Ordnung, neuer Ersatzkopf nicht', () => {
  const base = structuredClone(crawled);
  const members = base.teams.flatMap(t => t.roster);
  const target = members.find(m => !isImageUrl(m.image));
  target.image = PH_HEAD;
  const upgraded = structuredClone(base);
  upgraded.teams.flatMap(t => t.roster).find(m => m.image === PH_HEAD).image = URL_B;
  assert.deepEqual(enrichGate(raw(base), raw(upgraded)), []);
  const worse = structuredClone(base);
  worse.teams.flatMap(t => t.roster).find(m => !isImageUrl(m.image)).image = PH_SIL;
  assert.ok(enrichGate(raw(base), raw(worse)).some(p => p.includes('Ersatzkoepfe')));
  const downgraded = structuredClone(base);
  downgraded.teams.flatMap(t => t.roster).find(m => isRealImage(m.image)).image = PH_HEAD;
  assert.ok(enrichGate(raw(base), raw(downgraded)).some(p => p.includes('echte Fotos')));
});

test('Gatter: jeder Verlust oder Formfehler wird gemeldet', () => {
  const cases = {
    'Teams': d => { d.teams.pop(); },
    'totalTeams': d => { d.totalTeams = 1; },
    'Team-Liste': d => { [d.teams[0], d.teams[1]] = [d.teams[1], d.teams[0]]; },
    'Kader-Eintraege': d => { d.teams[0].roster.pop(); },
    'Logos': d => { d.teams.find(t => isImageUrl(t.logo)).logo = null; },
    'Kaderbilder ': d => { d.teams.flatMap(t => t.roster).find(m => isImageUrl(m.image)).image = null; },
    'nur als Dateiname': d => { d.teams.flatMap(t => t.roster).find(m => !isImageUrl(m.image)).image = 'x.png'; },
    'updatedAt': d => { d.updatedAt = '2030-01-01T00:00:00.000Z'; },
  };
  for (const [want, mutate] of Object.entries(cases)) {
    const d = structuredClone(crawled);
    mutate(d);
    const problems = enrichGate(raw(crawled), raw(d));
    assert.ok(problems.some(p => p.includes(want.trim())), `${want}: ${JSON.stringify(problems)}`);
  }
  assert.ok(enrichGate(raw(crawled), JSON.stringify(crawled, null, 2)).some(p => p.includes('mehrzeilig')));
  assert.deepEqual(enrichGate(raw(crawled), '{kaputt'), ['Datei nach der Anreicherung ist kein gueltiges JSON']);
  assert.deepEqual(enrichGate('', raw(crawled)), ['Stand nach dem Crawl ist kein gueltiges JSON']);
});

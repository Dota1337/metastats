import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fandomImagePath, fandomImageUrl, flatFandomFileName, normalizeFileName,
  checkFandomImage, repairFlatFandomLogos, FANDOM_IMAGE_BASE,
  FANDOM_API, fandomFileNameOf, createFandomImageCheck,
} from './fandom-image.mjs';

// Bekannte, live funktionierende Logos aus public/pro-teams.json — der berechnete
// Pfad muss exakt dem entsprechen, den Fandom selbst ausliefert.
test('md5-Unterordner stimmt fuer bekannte Logos', () => {
  assert.equal(fandomImagePath('T1logo_square.png'), 'a/a2/T1logo_square.png');
  assert.equal(fandomImagePath('G2 Esportslogo square.png'), '7/77/G2_Esportslogo_square.png');
  assert.equal(fandomImagePath('Gen.Glogo_square.png'), 'e/e3/Gen.Glogo_square.png');
  assert.equal(fandomImagePath('Fnaticlogo_square.png'), 'f/fc/Fnaticlogo_square.png');
});

test('Sonderzeichen werden wie bei MediaWiki kodiert', () => {
  assert.equal(fandomImagePath("Anyone's_Legendlogo_square.png").split('/').pop(), 'Anyone%27s_Legendlogo_square.png');
  assert.equal(fandomImagePath('LØSlogo_square.png').split('/').pop(), 'L%C3%98Slogo_square.png');
  assert.match(fandomImagePath('KaBuM! Ilha das Lendaslogo square.png'), /\/KaBuM%21_Ilha_das_Lendaslogo_square\.png$/);
  assert.match(fandomImagePath('Forsaken (Polish Team)logo square.png'), /\/Forsaken_%28Polish_Team%29logo_square\.png$/);
});

test('Normalform: erster Buchstabe gross, File:-Praefix weg, leer bleibt leer', () => {
  assert.equal(normalizeFileName('File:t1logo square.png'), 'T1logo_square.png');
  assert.equal(fandomImagePath(''), '');
  assert.equal(fandomImageUrl(null), null);
  assert.equal(fandomImageUrl('T1logo_square.png'), `${FANDOM_IMAGE_BASE}a/a2/T1logo_square.png/revision/latest`);
});

test('erkennt nur Adressen ohne Unterordner als kaputt', () => {
  assert.equal(flatFandomFileName(`${FANDOM_IMAGE_BASE}Team_WElogo_profile.png`), 'Team_WElogo_profile.png');
  assert.equal(flatFandomFileName(`${FANDOM_IMAGE_BASE}Rogue_(European_Team)logo_square.png`), 'Rogue_(European_Team)logo_square.png');
  assert.equal(flatFandomFileName(`${FANDOM_IMAGE_BASE}a/a2/T1logo_square.png/revision/latest?cb=1`), null);
  assert.equal(flatFandomFileName('https://am-a.akamaihd.net/image?x=1'), null);
  assert.equal(flatFandomFileName(null), null);
});

const fakeFetch = map => async url => {
  const r = map[url];
  if (r instanceof Error) throw r;
  return { status: r?.status ?? 404, headers: new Map([['content-type', r?.type ?? 'image/jpeg']]) };
};

test('checkFandomImage: 200 Bild ok, 404 Platzhalter missing, Rest error', async () => {
  const f = fakeFetch({
    a: { status: 200, type: 'image/webp' },
    b: { status: 404, type: 'image/jpeg' },
    c: { status: 403, type: 'text/html' },
    d: { status: 200, type: 'text/html' },
    e: new Error('netz'),
  });
  assert.equal(await checkFandomImage('a', { fetchImpl: f }), 'ok');
  assert.equal(await checkFandomImage('b', { fetchImpl: f }), 'missing');
  assert.equal(await checkFandomImage('c', { fetchImpl: f }), 'error');
  assert.equal(await checkFandomImage('d', { fetchImpl: f }), 'error');
  assert.equal(await checkFandomImage('e', { fetchImpl: f }), 'error');
});

test('repairFlatFandomLogos: repariert, setzt null, laesst gute Logos in Ruhe', async () => {
  const good = `${FANDOM_IMAGE_BASE}a/a2/T1logo_square.png/revision/latest?cb=1`;
  const teams = [
    { name: 'T1', logo: good },
    { name: 'G2', logo: `${FANDOM_IMAGE_BASE}G2_Esportslogo_square.png` },
    { name: 'Weg', logo: `${FANDOM_IMAGE_BASE}Gibtsnichtlogo_square.png` },
    { name: 'Ohne', logo: null },
  ];
  const calls = [];
  const f = async url => {
    calls.push(url);
    return url === fandomImageUrl('G2_Esportslogo_square.png')
      ? { status: 200, headers: new Map([['content-type', 'image/png']]) }
      : { status: 404, headers: new Map([['content-type', 'image/jpeg']]) };
  };
  const s = await repairFlatFandomLogos(teams, { fetchImpl: f, pauseMs: 0 });
  assert.deepEqual({ checked: s.checked, repaired: s.repaired, nulled: s.nulled }, { checked: 2, repaired: 1, nulled: 1 });
  assert.equal(teams[0].logo, good);
  assert.equal(teams[1].logo, `${FANDOM_IMAGE_BASE}7/77/G2_Esportslogo_square.png/revision/latest`);
  assert.equal(teams[2].logo, null);
  assert.equal(teams[3].logo, null);
  // G2: HEAD 200; Weg: HEAD 404, dann die Wiki-Schnittstelle (hier 404 → error → null).
  assert.equal(calls.length, 3);
  assert.ok(calls[2].startsWith(FANDOM_API), calls[2]);
});

// ---------- Zweiter Weg ueber die Wiki-Schnittstelle (11.12.2026) ----------
// Vom GitHub-Rechner scheitert HEAD auf den Bildserver (Wochenlauf: 0 von ~88
// Logos), die Wiki-Schnittstelle antwortet dort. Sie loest Weiterleitungen still
// auf — darum zaehlt nur die genau gleiche Adresse.

const T1 = fandomImageUrl('T1logo_square.png');
const KDA = fandomImageUrl('Kiwoom_DRX_Academylogo_square.png');
const SPECIAL = fandomImageUrl("Anyone's Legendlogo square.png");

/** Attrappe: HEAD nach Tabelle, Schnittstelle nach Titel (File:…). Zaehlt Aufrufe. */
function fakeNet({ head = {}, api = {} } = {}) {
  const calls = { head: 0, api: 0, titles: [] };
  const res = (status, type, body) => ({
    status,
    headers: new Map([['content-type', type]]),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  });
  const f = async (url, init = {}) => {
    if (String(url).startsWith(FANDOM_API)) {
      calls.api++;
      const title = new URL(url).searchParams.get('titles');
      calls.titles.push(title);
      const a = api[title];
      if (a instanceof Error) throw a;
      if (!a) return res(404, 'text/html', '');
      return res(a.status ?? 200, a.type ?? 'application/json; charset=utf-8', a.body);
    }
    assert.equal(init.method, 'HEAD');
    calls.head++;
    const h = head[url];
    if (h instanceof Error) throw h;
    return res(h?.status ?? 403, h?.type ?? 'text/html', '');
  };
  return { f, calls };
}
const page = (title, extra) => ({ query: { pages: [{ ns: 6, title, ...extra }] } });
const okPage = (title, url) => page(title, { imagerepository: 'local', imageinfo: [{ url, mime: 'image/png' }] });

test('fandomFileNameOf: Name aus Adresse mit Unterordner, dekodiert; sonst null', () => {
  assert.equal(fandomFileNameOf(T1), 'T1logo_square.png');
  assert.equal(fandomFileNameOf(`${T1}?cb=1`), 'T1logo_square.png');
  assert.equal(fandomFileNameOf(SPECIAL), "Anyone's_Legendlogo_square.png");
  assert.equal(fandomFileNameOf(`${FANDOM_IMAGE_BASE}T1logo_square.png`), null, 'ohne Unterordner');
  assert.equal(fandomFileNameOf('https://static.lolesports.com/teams/t1.png'), null);
  assert.equal(fandomFileNameOf(null), null);
});

test('HEAD 200: keine Schnittstelle gefragt', async () => {
  const { f, calls } = fakeNet({ head: { [T1]: { status: 200, type: 'image/png' } } });
  assert.equal(await checkFandomImage(T1, { fetchImpl: f }), 'ok');
  assert.equal(calls.api, 0);
});

test('HEAD 404 (so antwortet der Bildserver dem GitHub-Rechner): Schnittstelle entscheidet', async () => {
  const gone = fandomImageUrl('Gibtsnichtlogo_square.png');
  const { f, calls } = fakeNet({
    head: { [T1]: { status: 404, type: 'image/jpeg' }, [KDA]: { status: 404, type: 'image/jpeg' }, [gone]: { status: 404, type: 'image/jpeg' } },
    api: {
      'File:T1logo_square.png': { body: okPage('File:T1logo square.png', `${T1}?cb=1`) },
      'File:Kiwoom_DRX_Academylogo_square.png': { body: okPage('File:Kiwoom DRX Academylogo square.png', fandomImageUrl('Kiwoom_DRXlogo_square.png')) },
      'File:Gibtsnichtlogo_square.png': { body: page('File:Gibtsnichtlogo square.png', { missing: true, imagerepository: '' }) },
    },
  });
  assert.equal(await checkFandomImage(T1, { fetchImpl: f }), 'ok', 'vorhanden trotz 404');
  assert.equal(await checkFandomImage(KDA, { fetchImpl: f }), 'error', 'Weiterleitung');
  assert.equal(await checkFandomImage(gone, { fetchImpl: f }), 'missing');
  assert.equal(calls.api, 3);
});

test('andere Bildserver: HEAD-Ergebnis wie bisher, keine Schnittstelle', async () => {
  const other = 'https://static.lolesports.com/teams/t1.png';
  const { f, calls } = fakeNet({ head: { [other]: { status: 404, type: 'text/html' } } });
  assert.equal(await checkFandomImage(other, { fetchImpl: f }), 'missing');
  assert.equal(calls.api, 0);
});

test('Pruefer: nach 3 HEAD-404 in Folge nur noch Schnittstelle (GitHub-Fall)', async () => {
  const { f, calls } = fakeNet({
    head: { [T1]: { status: 404, type: 'image/jpeg' } },
    api: { 'File:T1logo_square.png': { body: okPage('File:T1logo square.png', T1) } },
  });
  const check = createFandomImageCheck({ fetchImpl: f });
  for (let i = 0; i < 5; i++) assert.equal(await check(T1), 'ok');
  assert.equal(calls.head, 3);
  assert.match(check.summary(), /HEAD 404×3, uebersprungen 2; Schnittstelle ok 5/);
});

test('HEAD gesperrt: Schnittstelle bestaetigt nur die genau gleiche Adresse', async () => {
  const { f, calls } = fakeNet({ api: {
    'File:T1logo_square.png': { body: okPage('File:T1logo square.png', `${T1}?cb=20230512040747`) },
    'File:Kiwoom_DRX_Academylogo_square.png': { body: okPage('File:Kiwoom DRX Academylogo square.png',
      `${fandomImageUrl('Kiwoom_DRXlogo_square.png')}?cb=1`) },
    "File:Anyone's_Legendlogo_square.png": { body: okPage("File:Anyone's Legendlogo square.png", SPECIAL) },
  } });
  assert.equal(await checkFandomImage(T1, { fetchImpl: f }), 'ok');
  assert.equal(await checkFandomImage(KDA, { fetchImpl: f }), 'error', 'Weiterleitung aufs Hauptteam');
  assert.equal(await checkFandomImage(SPECIAL, { fetchImpl: f }), 'ok');
  assert.ok(calls.titles.includes("File:Anyone's_Legendlogo_square.png"), calls.titles.join(','));
});

test('Schnittstelle: fremdes Wiki, falscher Typ, fehlt, Fehlerantworten', async () => {
  const foreign = 'https://static.wikia.nocookie.net/ucp-internal-test-commons-esports/images/3/3f/Unknown_Infobox_Image_-_Team.png/revision/latest';
  const cases = [
    ['fremdes Wiki', { body: page('File:T1logo square.png', { imagerepository: 'shared', imageinfo: [{ url: foreign, mime: 'image/png' }] }) }, 'error'],
    ['gleiche Adresse, aber nicht lokal', { body: page('File:T1logo square.png', { imagerepository: 'shared', imageinfo: [{ url: T1, mime: 'image/png' }] }) }, 'error'],
    ['Typ text/html', { body: page('File:T1logo square.png', { imagerepository: 'local', imageinfo: [{ url: T1, mime: 'text/html' }] }) }, 'error'],
    ['fehlt', { body: page('File:T1logo square.png', { missing: true, imagerepository: '' }) }, 'missing'],
    ['fehlt, aber Fremdablage', { body: page('File:T1logo square.png', { missing: true, imagerepository: 'shared' }) }, 'error'],
    ['ungueltiger Titel', { body: page('File:T1logo square.png', { invalid: true }) }, 'error'],
    ['Fehler-JSON bei 200', { body: { error: { code: 'maxlag' } } }, 'error'],
    ['ohne pages', { body: { batchcomplete: true } }, 'error'],
    ['429', { status: 429, body: {} }, 'error'],
    ['HTML statt JSON', { type: 'text/html', body: '<html>' }, 'error'],
    ['kaputtes JSON', { body: '{kaputt' }, 'error'],
    ['Netzfehler', new Error('netz'), 'error'],
  ];
  for (const [name, api, want] of cases) {
    const { f } = fakeNet({ api: { 'File:T1logo_square.png': api } });
    assert.equal(await checkFandomImage(T1, { fetchImpl: f }), want, name);
  }
});

test('Schnittstelle nur fuer Leaguepedia-Adressen', async () => {
  const other = 'https://static.lolesports.com/teams/t1.png';
  const { f, calls } = fakeNet();
  assert.equal(await checkFandomImage(other, { fetchImpl: f }), 'error');
  assert.equal(await checkFandomImage(`${FANDOM_IMAGE_BASE}T1logo_square.png`, { fetchImpl: f }), 'error', 'ohne Unterordner');
  assert.equal(calls.api, 0);
});

test('Pruefer: nach 3 HEAD-Fehlern in Folge nur noch Schnittstelle; Zaehler im Protokoll', async () => {
  const api = { 'File:T1logo_square.png': { body: okPage('File:T1logo square.png', T1) } };
  const { f, calls } = fakeNet({ api });
  const check = createFandomImageCheck({ fetchImpl: f });
  for (let i = 0; i < 5; i++) assert.equal(await check(T1), 'ok');
  assert.equal(calls.head, 3);
  assert.equal(calls.api, 5);
  assert.equal(check.stats.headSkipped, 2);
  assert.match(check.summary(), /HEAD 403×3, uebersprungen 2; Schnittstelle ok 5, fehlt 0, Fehler 0/);
});

test('Pruefer: HEAD-Erfolg setzt die Fehlerserie zurueck', async () => {
  const { f, calls } = fakeNet({ head: { [T1]: { status: 200, type: 'image/png' } } });
  const check = createFandomImageCheck({ fetchImpl: f });
  for (const u of [KDA, KDA, T1, KDA, KDA, T1]) await check(u);
  assert.equal(calls.head, 6, 'nie uebersprungen');
});

test('Pruefer: nach der Zeitgrenze sofort error, ohne Abfrage', async () => {
  let t = 0;
  const { f, calls } = fakeNet({ head: { [T1]: { status: 200, type: 'image/png' } } });
  const check = createFandomImageCheck({ fetchImpl: f, budgetMs: 1000, now: () => t });
  assert.equal(await check(T1), 'ok');
  t = 1001;
  assert.equal(await check(T1), 'error');
  assert.equal(calls.head, 1);
  assert.match(check.summary(), /1 nach Zeitgrenze nicht geprueft/);
});

test('Reparatur: HEAD-Fehler + Schnittstelle ok repariert, beide Fehler setzen null', async () => {
  const flatOk = `${FANDOM_IMAGE_BASE}T1logo_square.png`;
  const flatBad = `${FANDOM_IMAGE_BASE}Kiwoom_DRX_Academylogo_square.png`;
  const { f } = fakeNet({ api: { 'File:T1logo_square.png': { body: okPage('File:T1logo square.png', T1) } } });
  const teams = [{ name: 'A', logo: flatOk }, { name: 'B', logo: flatBad }];
  const s = await repairFlatFandomLogos(teams, { fetchImpl: f, pauseMs: 0 });
  assert.equal(teams[0].logo, T1);
  assert.equal(teams[1].logo, null);
  assert.deepEqual([s.repaired, s.nulled], [1, 1]);
});

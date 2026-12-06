/**
 * Schloss auf Unlock-Units (User 03.12.2026): eine Regel fuer Kachel und
 * Infokarte (tftUnlockBaseId / showUnlockLock in tft-cdragon.ts).
 *
 * Lauf: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { showUnlockLock, tftUnlockBaseId } from './tft-cdragon.ts';

const load = n => JSON.parse(readFileSync(new URL(`../../public/tft-assets-${n}.json`, import.meta.url), 'utf8'));

test('Set 19: jede Unit mit unlock bekommt das Schloss, Kopien zeigen auf die Grund-Unit mit Bedingung', () => {
  const a = load(19);
  const withFlag = Object.entries(a.champions).filter(([, c]) => c.unlock === true);
  assert.ok(withFlag.length >= 30, `nur ${withFlag.length} Unlock-Kennungen`);
  for (const [id] of withFlag) {
    assert.equal(showUnlockLock(a, id), true, id);
    const base = tftUnlockBaseId(a, id);
    assert.ok(a.champions[base]?.unlockInfo, `${id} → ${base} ohne Freischalt-Bedingung`);
  }
  // Kopien: Sona-Form → Sona
  const sonaForm = withFlag.find(([id, c]) => /Sona/.test(id) && c.aliasOf);
  if (sonaForm) assert.equal(tftUnlockBaseId(a, sonaForm[0]), sonaForm[1].aliasOf);
});

test('Set 19: Verlaufs-Kennungen und Seraphines Formen wie die Infokarte, Baron-Instrumente nicht', () => {
  const a = load(19);
  if (a.champions.DA_Sona19_UniqueTraitHistoryOverride) assert.equal(tftUnlockBaseId(a, 'DA_Sona19_UniqueTraitHistoryOverride'), 'DA_Sona19');
  if (a.champions.DA_Rakan19_UniqueTraitHistoryOverride) assert.equal(tftUnlockBaseId(a, 'DA_Rakan19_UniqueTraitHistoryOverride'), 'DA_Rakan19');
  for (const id of ['DA_SeraphineRisingStar19', 'DA_SeraphineSuperstar19', 'TFT19_Seraphine']) {
    if (a.champions[id]) assert.equal(tftUnlockBaseId(a, id), 'DA_Seraphine19_Indie', id);
  }
  for (const id of Object.keys(a.champions).filter(k => /BaronNashor19_|TFT19_BaronNashor_/.test(k))) {
    assert.equal(showUnlockLock(a, id), false, id);
  }
  // Grund-Units ohne Freischaltung und ihre Helden-Varianten: kein Schloss.
  assert.equal(showUnlockLock(a, 'DA_Elise19_HeroAugment_Override'), false);
  assert.equal(showUnlockLock(a, 'DA_Taric19'), false);
});

test('Sets ohne Unlock-Mechanik: kein Schloss', () => {
  for (const n of [17, 18]) {
    const a = load(n);
    assert.equal(Object.keys(a.champions).filter(id => showUnlockLock(a, id)).length, 0, `Set ${n}`);
  }
});

// Waechter: jede Datei, die Unit-Bilder baut, setzt auch das Schloss ein (sonst
// fehlt es auf einer neuen Seite still). Ausnahmen nur mit Grund.
const NO_LOCK_OK = {
  // Such- und Auswahllisten zeigen kein Schloss (wie MetaTFT).
  'components/tft/CompSearchBox.tsx': 'Vorschlaege und Kaertchen der Comp-Suche',
};
test('jede Datei mit Unit-Bildern setzt das Schloss ein', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join, relative } = await import('node:path');
  const root = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const files = [];
  const walk = dir => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.tsx')) files.push(p);
    }
  };
  walk(root);
  const missing = [];
  for (const p of files) {
    const s = readFileSync(p, 'utf8');
    if (!/tftChampionTileUrl\(|unitImg\(/.test(s)) continue;
    const rel = relative(root, p).replace(/\\/g, '/');
    if (NO_LOCK_OK[rel]) continue;
    if (!/<UnitUnlockLock\b|<UnitLockFrame\b|locked=\{/.test(s)) missing.push(rel);
  }
  assert.deepEqual(missing, [], 'Unit-Bilder ohne Schloss — UnitUnlockLock/UnitLockFrame einbauen oder in NO_LOCK_OK begruenden');
  assert.ok(files.length > 50, `nur ${files.length} .tsx-Dateien gefunden — Pfad falsch?`);
});

test('ohne Bundle oder Kennung: kein Schloss', () => {
  assert.equal(showUnlockLock(null, 'DA_Sona19'), false);
  assert.equal(showUnlockLock(load(19), ''), false);
  assert.equal(tftUnlockBaseId(load(19), 'GIBT_ES_NICHT'), null);
});

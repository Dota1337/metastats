// Golden-Test: die verschobene Set-18-Abschrift muss genau die Tabellen der
// eingecheckten Datei liefern (ohne fetchedAt; Coven steht nur noch in der Datei).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBuilders, addGenericIcons } from './build.mjs';
import { set18Tables, SET18_OVERRIDES, SET18_SOURCE } from './set18.mjs';

const read = p => JSON.parse(readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8'));

test('Set 18: Abschrift ergibt die eingecheckten Loot-Tabellen', () => {
  const b = createBuilders(read('public/tft-assets-18.json'), { overrides: SET18_OVERRIDES });
  const tables = addGenericIcons(set18Tables(b));
  assert.deepEqual(b.missing, []);
  const file = read('public/tft-loot-tables-18.json');
  assert.deepEqual(tables, file.tables);
  assert.deepEqual(SET18_SOURCE, file.source);
});

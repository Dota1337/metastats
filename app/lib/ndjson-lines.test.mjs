// Zeilen-Zerleger der Spielerseite (Strom-Modus von /api/summoner).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLineSplitter, parseStreamLine } from './ndjson-lines.ts';

test('Zeile ueber Stueckgrenze wird erst mit dem Umbruch geliefert', () => {
  const s = createLineSplitter();
  assert.deepEqual(s.push('{"t":"he'), []);
  assert.deepEqual(s.push('ad","a":1}\n{"t":"mat'), ['{"t":"head","a":1}']);
  assert.deepEqual(s.push('ches"}\n'), ['{"t":"matches"}']);
  assert.equal(s.pending(), '');
});

test('mehrere Zeilen in einem Stueck, Leerzeilen fallen weg', () => {
  const s = createLineSplitter();
  assert.deepEqual(s.push('{"t":"a"}\n\n{"t":"b"}\n'), ['{"t":"a"}', '{"t":"b"}']);
});

test('Rest ohne Umbruch am Ende wird nie geliefert (abgerissen)', () => {
  const s = createLineSplitter();
  assert.deepEqual(s.push('{"t":"head"}\n{"t":"done","body":{"x":'), ['{"t":"head"}']);
  assert.equal(s.pending(), '{"t":"done","body":{"x":');
});

test('parseStreamLine: nur Objekte mit Typfeld', () => {
  assert.deepEqual(parseStreamLine('{"t":"done","body":{}}'), { t: 'done', body: {} });
  assert.equal(parseStreamLine('{"t":"done","body":'), null);
  assert.equal(parseStreamLine('[1,2]'), null);
  assert.equal(parseStreamLine('{"x":1}'), null);
  assert.equal(parseStreamLine('null'), null);
});

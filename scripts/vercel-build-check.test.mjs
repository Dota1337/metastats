// Tests fuer die Auswertung des Vercel-Commit-Status (vercel-build-check.mjs).
// Form der Eintraege wie GET /repos/{repo}/commits/{sha}/status → statuses[].
import test from 'node:test';
import assert from 'node:assert/strict';
import { vercelConclusion } from './vercel-build-check.mjs';

const st = (context, state) => ({ context, state });

test('vercelConclusion: Erfolg, laeuft, gescheitert, kein Eintrag', () => {
  assert.deepEqual(vercelConclusion([st('Vercel', 'success')]), { conclusion: 'success', state: 'success', found: 1 });
  assert.equal(vercelConclusion([st('Vercel', 'pending')]).conclusion, 'pending');
  assert.equal(vercelConclusion([st('Vercel', 'failure')]).conclusion, 'failure');
  assert.equal(vercelConclusion([st('Vercel', 'error')]).conclusion, 'failure');
  assert.deepEqual(vercelConclusion([]), { conclusion: 'none', state: 'none', found: 0 });
  assert.equal(vercelConclusion(undefined).conclusion, 'none');
});

test('vercelConclusion: nur Vercel-Kontexte, der schlechteste gewinnt', () => {
  assert.equal(vercelConclusion([st('ci/other', 'failure'), st('Vercel', 'success')]).conclusion, 'success');
  assert.equal(vercelConclusion([st('Vercel – metastats', 'success'), st('Vercel – admin', 'failure')]).conclusion, 'failure');
  assert.equal(vercelConclusion([st('Vercel Preview Comments', 'failure')]).conclusion, 'none');
});

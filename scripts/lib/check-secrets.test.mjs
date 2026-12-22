// Die Geheimnis-Suche laeuft an zwei Stellen (pre-push + GitHub): gleiche
// Version, gleiche Pruefsumme, und der pre-push ruft sie vor allem anderen auf.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GITLEAKS_SHA256, GITLEAKS_VERSION } from '../check-secrets.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('gitleaks: Version und Pruefsumme wie in secret-scan.yml', () => {
  const yml = read('.github/workflows/secret-scan.yml');
  assert.equal(/VERSION:\s*(\S+)/.exec(yml)[1], GITLEAKS_VERSION);
  assert.equal(/SHA256:\s*(\S+)/.exec(yml)[1], GITLEAKS_SHA256.linux_x64);
  for (const s of Object.values(GITLEAKS_SHA256)) assert.match(s, /^[0-9a-f]{64}$/);
});

test('pre-push sucht zuerst nach Geheimnissen und blockt', () => {
  const sh = read('infra/git-hooks/pre-push');
  const at = sh.indexOf('if ! node scripts/check-secrets.mjs');
  assert.ok(at > 0 && at < sh.indexOf('npx tsc --noEmit'));
  assert.match(sh.slice(at, at + 160), /exit 1/);
});

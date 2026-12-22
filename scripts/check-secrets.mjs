#!/usr/bin/env node
// Geheimnis-Suche vor dem Push: durchsucht alle Commits, die GitHub noch nicht
// hat, mit gitleaks und .gitleaks.toml. Bei einem privaten Projekt entfaellt
// GitHubs eigener Push-Schutz, deshalb blockt diese Pruefung (pre-push).
// Zweite Linie: .github/workflows/secret-scan.yml (gleiche Version, Test unten).
//
// Fehlt das Programm, wird die feste Version mit Pruefsumme nach
// %LOCALAPPDATA%\metastats-tools bzw. ~/.cache/metastats-tools geladen.
//
//   node scripts/check-secrets.mjs             # nicht gepushte Commits
//   node scripts/check-secrets.mjs --install   # nur laden (setup-hooks)
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GITLEAKS_VERSION = '8.30.1';
export const GITLEAKS_SHA256 = Object.freeze({
  windows_x64: 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
  linux_x64: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
  darwin_arm64: 'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
});

const WIN = process.platform === 'win32';
const base = join(WIN ? process.env.LOCALAPPDATA || homedir() : join(homedir(), '.cache'), 'metastats-tools');
const dir = join(base, `gitleaks-${GITLEAKS_VERSION}`);
const BIN = join(dir, WIN ? 'gitleaks.exe' : 'gitleaks');

export async function ensureGitleaks() {
  if (existsSync(BIN)) return BIN;
  const key = `${WIN ? 'windows' : process.platform}_${process.arch}`;
  const want = GITLEAKS_SHA256[key];
  if (!want) throw new Error(`keine Pruefsumme fuer ${key} hinterlegt`);
  const name = `gitleaks_${GITLEAKS_VERSION}_${key}.${WIN ? 'zip' : 'tar.gz'}`;
  console.log(`  gitleaks ${GITLEAKS_VERSION} wird geladen ...`);
  const res = await fetch(`https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/${name}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Download: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(buf).digest('hex') !== want) throw new Error('Pruefsumme stimmt nicht — nichts installiert');
  mkdirSync(base, { recursive: true });
  const tmp = mkdtempSync(join(base, 'neu-'));
  try {
    writeFileSync(join(tmp, name), buf);
    // Windows: das eigene tar liest zip, das tar aus Git Bash nicht.
    const tar = WIN ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', name], { cwd: tmp });
    rmSync(join(tmp, name));
    renameSync(tmp, dir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    if (!existsSync(BIN)) throw e;
  }
  return BIN;
}

async function main() {
  let bin;
  try { bin = await ensureGitleaks(); }
  catch (e) {
    console.error(`gitleaks fehlt und liess sich nicht laden (${e.message}). Erneut versuchen: npm run setup-hooks`);
    process.exit(1);
  }
  if (process.argv.includes('--install')) { console.log(`  gitleaks ${GITLEAKS_VERSION} bereit`); return; }
  const range = ['HEAD', '--not', '--remotes=origin'];
  const n = Number(execFileSync('git', ['rev-list', '--count', ...range], { encoding: 'utf8' }));
  if (!n) { console.log('  keine neuen Commits.'); return; }
  // --redact: ein Fund steht nie im Klartext in der Ausgabe.
  const r = spawnSync(bin, ['git', '--no-banner', '--redact', '--config', '.gitleaks.toml', `--log-opts=${range.join(' ')}`, '.'], { encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) {
    console.error(`${r.stdout || ''}${r.stderr || r.error?.message || ''}`.trim());
    console.error('Geheimnis-Suche: Fund oder Abbruch (siehe oben). Der Wert muss auch aus dem Commit raus, nicht nur aus der Datei.');
    process.exit(1);
  }
  console.log(`  ${n} Commit(s) ohne Fund.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

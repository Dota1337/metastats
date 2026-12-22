#!/usr/bin/env node
/**
 * One-shot dev-environment setup. Run after `git clone` and re-run after
 * pulling updates to infra/git-hooks/ or infra/claude-agents/:
 *
 *   npm run setup-hooks
 *
 * Installs:
 *   1. Git hooks     infra/git-hooks/* → Hook-Ordner von Git (git rev-parse
 *                    --git-path hooks; in einem Worktree ist .git eine Datei)
 *   2. Subagents     infra/claude-agents/*.md → .claude/agents/<filename>.md
 *   3. Claude hooks  infra/claude-settings/hooks.json → .claude/settings.json (merge)
 *   4. gitleaks      feste Version fuer die Geheimnis-Suche (check-secrets.mjs)
 *
 * .claude/ is gitignored (lives per workstation), so subagents need to be
 * installed once per machine. Hooks use copyFile (not symlink) so they
 * work on Windows without dev-mode and survive `git reset --hard`.
 *
 *   node scripts/setup-git-hooks.mjs --check [ordner]
 *
 * installiert nichts, sondern prueft, ob jeder Hook aus infra/git-hooks im
 * Ordner (Standard: Hook-Ordner von Git) byte-gleich liegt. Exit 1, wenn einer
 * fehlt oder abweicht. Der pre-push ruft das als Gate 0 mit seinem eigenen
 * Ordner auf (dirname "$0").
 */
import { readdirSync, copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { hookDrift, isHookFile } from './lib/hook-drift.mjs';

const HOOK_SRC = 'infra/git-hooks';

function gitHooksDir() {
  try {
    return execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8' }).trim();
  } catch {
    console.error('Kein Git-Arbeitsverzeichnis — git rev-parse scheitert.');
    process.exit(1);
  }
}

function readHooks(dir, filter) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) if (filter(f)) out.set(f, readFileSync(join(dir, f)));
  return out;
}

const checkAt = process.argv.indexOf('--check');
if (checkAt >= 0) {
  const dir = process.argv[checkAt + 1] || gitHooksDir();
  const { missing, differ, orphans } = hookDrift(readHooks(HOOK_SRC, isHookFile), readHooks(dir, () => true));
  for (const n of orphans) console.log(`  Hinweis: ${join(dir, n)} hat keine Quelle in ${HOOK_SRC} (fremdes Werkzeug?).`);
  if (missing.length || differ.length) {
    for (const n of missing) console.log(`Installierter Hook fehlt: ${n}`);
    for (const n of differ) console.log(`Installierter Hook weicht von ${HOOK_SRC}/${n} ab.`);
    console.log('Run: npm run setup-hooks');
    process.exit(1);
  }
  process.exit(0);
}

function install(srcDir, dstDir, filterFn, postProcess) {
  if (!existsSync(srcDir)) { console.warn(`  (skip) ${srcDir} missing`); return 0; }
  if (!existsSync(dstDir)) mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const f of readdirSync(srcDir)) {
    if (!filterFn(f)) continue;
    const from = join(srcDir, f);
    const to = join(dstDir, f);
    copyFileSync(from, to);
    if (postProcess) postProcess(to);
    console.log(`  installed ${from} → ${to}`);
    count++;
  }
  return count;
}

console.log('[1/3] Git hooks');
const hookCount = install(
  HOOK_SRC,
  gitHooksDir(),
  isHookFile,
  // POSIX needs +x for hooks; Windows ignores the mode and runs them via sh anyway.
  to => { try { chmodSync(to, 0o755); } catch { /* windows */ } },
);

console.log('[2/3] Claude subagents');
const agentCount = install(
  'infra/claude-agents',
  '.claude/agents',
  f => f.endsWith('.md'),
);

console.log('[3/3] Claude hooks');
const claudeHookCount = installClaudeHooks();

// Programm der Geheimnis-Suche (pre-push). Klappt das Laden nicht, holt es der
// erste Push nach — und blockt, wenn es auch dann fehlt.
try { execFileSync(process.execPath, ['scripts/check-secrets.mjs', '--install'], { stdio: 'inherit' }); }
catch { console.warn('  (warn) gitleaks nicht geladen'); }

console.log(`setup-hooks: ${hookCount} git hook(s) + ${agentCount} subagent(s) + ${claudeHookCount} claude hook(s) installed.`);

/**
 * Merges infra/claude-settings/hooks.json into .claude/settings.json.
 *
 * Merge instead of overwrite: settings.json may carry unrelated user config
 * (and on this machine it is a symlink into a synced folder). We only touch
 * entries whose command points into $CLAUDE_PROJECT_DIR/scripts/ — ours — and
 * leave everything else untouched. Re-running is therefore idempotent rather
 * than duplicating.
 *
 * Der Marker war frueher 'agentdb'. Seit die Disziplin-Hooks (scripts/hooks/*)
 * dazugekommen sind, reicht das nicht mehr: nicht-erkannte Alt-Eintraege
 * bleiben stehen und die neuen kommen bei jedem Lauf noch einmal dazu.
 */
function installClaudeHooks() {
  const src = 'infra/claude-settings/hooks.json';
  if (!existsSync(src)) { console.warn(`  (skip) ${src} missing`); return 0; }

  const managed = JSON.parse(readFileSync(src, 'utf8')).hooks || {};
  const dst = join('.claude', 'settings.json');
  if (!existsSync('.claude')) mkdirSync('.claude', { recursive: true });

  let settings = {};
  if (existsSync(dst)) {
    try { settings = JSON.parse(readFileSync(dst, 'utf8')); }
    catch { console.warn(`  (warn) ${dst} is not valid JSON — starting fresh`); }
  }
  settings.hooks ||= {};

  const isOurs = (entry) => JSON.stringify(entry).includes('$CLAUDE_PROJECT_DIR/scripts/');

  let count = 0;
  for (const [event, entries] of Object.entries(managed)) {
    const existing = (settings.hooks[event] || []).filter(e => !isOurs(e));
    settings.hooks[event] = [...existing, ...entries];
    count += entries.length;
    console.log(`  installed ${event} → ${dst}`);
  }

  // Prune: Events, die frueher von uns installiert wurden und in hooks.json
  // nicht mehr stehen, hier entfernen. Ohne diesen Pass ist "Austragen aus
  // hooks.json" KEIN Rollback — die Schleife oben laeuft nur ueber Events, die
  // es dort noch gibt, der alte Eintrag bliebe in settings.json stehen und der
  // Hook liefe weiter (gemessen 2026-09-01 am Rollback-Pfad fuer write-gate).
  for (const event of Object.keys(settings.hooks)) {
    if (managed[event]) continue;
    const rest = (settings.hooks[event] || []).filter(e => !isOurs(e));
    if (rest.length === (settings.hooks[event] || []).length) continue;
    if (rest.length) settings.hooks[event] = rest;
    else delete settings.hooks[event];
    console.log(`  pruned ${event} (nicht mehr in hooks.json)`);
  }

  writeFileSync(dst, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  return count;
}

#!/usr/bin/env node
/**
 * Kontrolle der Pruefseiten-Regeln der Vercel-Firewall (nur lesen).
 *
 *   node scripts/vercel-firewall-report.mjs --since 2026-12-16T18:00:00Z [--until <ISO>]
 *
 * Ampel und Regeln: scripts/lib/vercel-firewall-report.mjs. ROT → Exit 1 und
 * sofort `node scripts/vercel-firewall.mjs --notaus`.
 *
 * Eigenes Skript statt Modus in vercel-firewall.mjs (architect 16.12.2026): es
 * liest nur, braucht weder Box-Adresse noch .env.local, und die Verkehrsdaten
 * gibt es nur in der Vercel-CLI 69 (`npx vercel@69.1.0 firewall traffic list`);
 * die globale CLI 54 bleibt fuer refresh-riot-key und Deploys unangetastet.
 * Die Werte sind von Vercel hochgerechnete Stichproben.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVercelDeploy } from './lib/vercel-deploy.mjs';
import {
  asnOf, ruleAsns, ruleUserAgent, blockingRules, judgeRule, judgeOwn, overall, visitsLine,
} from './lib/vercel-firewall-report.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONF = JSON.parse(readFileSync(join(ROOT, 'infra', 'vercel', 'firewall.json'), 'utf8'));
const QS = `projectId=${CONF.projectId}&teamId=${CONF.teamId}`;

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/;
const SINCE = arg('--since');
const UNTIL = arg('--until') ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z');
if (!SINCE || !ISO.test(SINCE) || !ISO.test(UNTIL)) {
  console.error('Aufruf: node scripts/vercel-firewall-report.mjs --since <ISO-Zeit in UTC, z. B. 2026-12-16T18:00:00Z> [--until <ISO>]');
  process.exit(2);
}

// Eigene Kennungen und Netze (gemessen 12.-16.12.2026): Box Hetzner, GitHub
// Microsoft, Vercel-Selbstabrufe Amazon (UA node), Arbeits-PC Telekom.
const OWN_QUERY = 'clientUserAgent:node OR clientUserAgent:*metastats* OR asnName:"Hetzner Online GmbH" '
  + 'OR asnName:"Microsoft Corporation" OR asnName:"Amazon.com, Inc." OR asnName:"Deutsche Telekom AG"';

// npx ohne Shell: unter Windows ist npx ein .cmd, das spawn ohne Shell nicht startet.
const NPX_CLI = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
function traffic(args) {
  const [cmd, pre] = existsSync(NPX_CLI) ? [process.execPath, [NPX_CLI]] : ['npx', []];
  const full = [...pre, '-y', 'vercel@69.1.0', 'firewall', 'traffic', 'list', '--since', SINCE, '--until', UNTIL, ...args, '--json'];
  return new Promise((res, rej) => {
    const p = spawn(cmd, full, { cwd: ROOT, windowsHide: true });
    let out = '';
    let err = '';
    const t = setTimeout(() => p.kill(), 150_000);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); rej(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) return rej(new Error(`traffic list ${args.join(' ').slice(0, 80)} → Exit ${code}: ${err.slice(-300)}`));
      try {
        res(JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)));
      } catch (e) {
        rej(new Error(`traffic list: keine lesbare Antwort (${e.message})`));
      }
    });
  });
}
const top = (j, dim) => j?.topLists?.find((t) => t.dimension === dim)?.rows ?? [];

const { vercel } = createVercelDeploy({ log: () => {} });
function vercelApi(path) {
  const r = vercel(['api', path, '--raw'], { timeout: 60_000 });
  if (r.status !== 0) throw new Error(`vercel api ${path.split('?')[0]} → Exit ${r.status}: ${(r.stderr || '').slice(0, 300)}`);
  const s = r.stdout;
  return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
}

async function main() {
  const live = vercelApi(`/v1/security/firewall/config/active?${QS}`);
  const rules = blockingRules(live);
  const bot = live?.managedRules?.bot_protection;
  console.log(`Vercel-Firewall ${SINCE} … ${UNTIL} (UTC)`);
  console.log(`Bot Protection: ${bot?.active ? bot.action : 'aus'} · Pruefseiten-Regeln: ${rules.map((r) => r.name).join(', ') || 'keine'}`);

  // Netz-Namen fuer die Filter (KQL kennt die Namen, nicht die Nummern).
  const asnList = top(await traffic(['--dimension', 'asn', '--limit', '100']), 'asn');
  const nameOf = new Map(asnList.map((r) => [asnOf(r), r.value]));

  const parts = [];
  const ownPromise = Promise.all(['challenge', 'deny'].map((action) => traffic(['--action', action, '-q', OWN_QUERY, '--dimension', 'rule', '--limit', '20'])
    .then((j) => ({ label: `eigene Kennungen/Netze (${action})`, ruleRows: top(j, 'rule') }))));

  const ruleParts = await Promise.all(rules.map(async (rule) => {
    const expected = ruleAsns(rule);
    const names = [...expected].map((n) => nameOf.get(n)).filter(Boolean);
    const ua = ruleUserAgent(rule);
    const hitsP = traffic(['--rule', rule.id, '--dimension', 'asn', '--limit', '25']);
    const effectArgs = ['--dimension', 'action', '--limit', '10'];
    if (names.length) effectArgs.push('-q', names.map((n) => `asnName:"${n}"`).join(' OR '));
    if (ua) effectArgs.push('--user-agent', ua);
    const [hits, effect] = await Promise.all([hitsP, names.length ? traffic(effectArgs) : Promise.resolve({ stats: {} })]);
    return judgeRule({ name: rule.name, expectedAsns: expected, hitAsnRows: top(hits, 'asn'), effectStats: effect.stats ?? {} });
  }));
  parts.push(...ruleParts, judgeOwn(await ownPromise));

  const LABEL = { gruen: 'GRUEN', gelb: 'GELB', rot: 'ROT' };
  for (const p of parts) {
    console.log(`\n[${LABEL[p.level]}] ${p.name}`);
    for (const l of p.lines) console.log(`  ${l}`);
  }

  try {
    const from = new Date(Date.parse(SINCE) - 7 * 86_400_000).toISOString().slice(0, 10);
    const f = encodeURIComponent("referrerHostname ne ''");
    const v = vercelApi(`/v1/query/web-analytics/visits/aggregate?${QS}&since=${from}T00:00:00Z&until=${UNTIL}&by=day&filter=${f}`);
    console.log(`\n${visitsLine(v.data ?? [], SINCE, UNTIL)}`);
  } catch (err) {
    console.log(`\nBesucher: nicht abrufbar (${err.message.slice(0, 120)})`);
  }

  const level = overall(parts);
  console.log(`\nGesamt: ${LABEL[level]}`);
  if (level === 'rot') {
    console.log('→ SOFORT: node scripts/vercel-firewall.mjs --notaus  (danach infra/vercel/firewall.json nachziehen)');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(2);
});

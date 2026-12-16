#!/usr/bin/env node
/**
 * Gleicht die Vercel-Firewall mit infra/vercel/firewall.json ab: eigene Regeln
 * (je Name, samt Reihenfolge) und verwaltete Regelsets (managedRules, z. B.
 * Bot Protection — nur active/action).
 *
 *   node scripts/vercel-firewall.mjs --check    # Abweichung → Exit 1
 *   node scripts/vercel-firewall.mjs --apply    # fehlende anlegen, abweichende ersetzen, Reihenfolge herstellen
 *   node scripts/vercel-firewall.mjs --remind   # nur Hinweis auf erreichte pruefen_ab, ohne Netz, immer Exit 0 (pre-push)
 *   node scripts/vercel-firewall.mjs --notaus   # NOTSCHALTER: live jede Pruefseite/Sperre auf log (ohne Box-Adresse, ohne .env.local)
 *   node scripts/vercel-firewall.mjs --notaus --dry-run   # nur zeigen, was --notaus taete
 *
 * --notaus liest nur den Live-Stand und schreibt ihn mit Aktion log zurueck. Es
 * braucht deshalb weder die Box-Adresse noch sonst einen Wert aus .env.local und
 * kann sich nicht an einem Platzhalter verschlucken. Danach die Datei nachziehen,
 * sonst schaltet das naechste --apply wieder scharf.
 *
 * Warum: Die zwei Beobachtungs-Regeln (seit 02.09.2026) standen nur in Vercel und
 * in keiner Datei — eine Regel, die niemand sieht, driftet. Die Datei ist der
 * Soll-Stand, Vercel der Ist-Stand. Abgeglichen wird je Regel-Name.
 *
 * Laeuft ueber `vercel api` (Anmeldung der Vercel-CLI), braucht also keinen
 * eigenen Schluessel. Regeln, die nur in Vercel stehen, werden gemeldet, aber nie
 * geloescht — Loeschen bleibt Handarbeit im Dashboard.
 *
 * Die Box-Adresse steht in der Datei nur als ${BOX_IP} und kommt aus
 * HETZNER_HOST bzw. HETZNER_REFRESH_URL (.env.local). Ohne sie bricht das
 * Skript ab, bevor es Vercel fragt (--remind braucht sie nicht).
 *
 * --apply faengt jede Aenderung einzeln ab und macht weiter; ein verwaltetes
 * Regelset wird nur dann VERSCHAERFT (z. B. log → challenge), wenn alle Regeln
 * fehlerfrei eingespielt sind — sonst ginge die Pruefung live, bevor der
 * Durchlass fuer eigene Abrufe steht. Lockern laeuft immer. Dasselbe gilt seit
 * 16.12.2026 fuer eigene Regeln mit challenge/deny (isRuleEscalation).
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveRules, managedRulesWanted, managedRulesDrift, isEscalation, isRuleEscalation, panicPatches, orderMatches,
  firewallReminders, MANAGED_LABEL,
} from './lib/vercel-firewall-rules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONF = JSON.parse(readFileSync(join(ROOT, 'infra', 'vercel', 'firewall.json'), 'utf8'));
const mode = process.argv.includes('--remind') ? 'remind'
  : process.argv.includes('--notaus') ? 'notaus'
    : process.argv.includes('--apply') ? 'apply'
      : process.argv.includes('--check') ? 'check' : null;
if (!mode) {
  console.error('Aufruf: node scripts/vercel-firewall.mjs --check | --apply | --remind | --notaus [--dry-run]');
  process.exit(2);
}

// --remind: vor jedem Einlesen von .env.local und vor jedem Vercel-Aufruf, damit
// ein Push nie an der Box-Adresse oder am CLI haengt. Ausgabe auf stdout, weil
// der pre-push stderr verwirft.
if (mode === 'remind') {
  let set = null;
  try { set = JSON.parse(readFileSync(join(ROOT, 'public', 'tft-set.json'), 'utf8')); } catch { /* ohne Set-Datei nur feste Daten */ }
  const due = firewallReminders(CONF, new Date().toISOString().slice(0, 10), set);
  if (due.length) {
    console.log(`[pre-push] Hinweis: Vercel-Firewall — ${due.length} Auswertung(en) faellig: ${due.map((d) => `${d.name} (seit ${d.faellig_seit})`).join(', ')}`);
    console.log('  Auswerten, dann in infra/vercel/firewall.json entscheiden (scharf/aus) und pruefen_ab entfernen oder verschieben.');
  }
  process.exit(0);
}

const { createVercelDeploy } = await import('./lib/vercel-deploy.mjs');

// Wird erst nach --notaus gesetzt; bis dahin schwaerzt mask() nichts.
let BOX_IP = null;
const mask = (s) => (BOX_IP ? String(s).split(BOX_IP).join('***') : String(s));
const QS = `projectId=${CONF.projectId}&teamId=${CONF.teamId}`;
// Ohne Shell ueber vc.js (sonst trennt cmd.exe die Adresse am &), Muster refresh-riot-key.
const { vercel } = createVercelDeploy({ log: () => {} });

function vercelApi(path, { method = 'GET', body } = {}) {
  const args = ['api', path, '--raw'];
  let dir = null;
  if (method !== 'GET') args.push('-X', method);
  if (body !== undefined) {
    dir = mkdtempSync(join(tmpdir(), 'vfw-'));
    const f = join(dir, 'body.json');
    writeFileSync(f, JSON.stringify(body));
    args.push('--input', f);
  }
  try {
    const r = vercel(args, { timeout: 60_000 });
    if (r.status !== 0) throw new Error(`vercel api ${method} ${path.split('?')[0]} → Exit ${r.status}: ${mask((r.stderr || r.stdout || '').slice(0, 400))}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
const patch = (body) => vercelApi(`/v1/security/firewall/config?${QS}`, { method: 'PATCH', body });
const getLive = () => vercelApi(`/v1/security/firewall/config/active?${QS}`);

// --notaus: vor dem Einlesen von .env.local und der Box-Adresse, damit der
// Rueckweg nie an einem fehlenden Wert haengt (logic-flow-critic 16.12.2026).
if (mode === 'notaus') {
  const dry = process.argv.includes('--dry-run');
  const todo = panicPatches(getLive());
  if (!todo.length) {
    console.log('✓ Notaus: live keine Pruefseite und keine Sperre — nichts zu tun');
    process.exit(0);
  }
  let bad = 0;
  for (const t of todo) {
    if (dry) {
      console.log(`(trocken) ${t.label} → log`);
      continue;
    }
    try {
      patch(t.body);
      console.log(`→ ${t.label} auf log`);
    } catch (err) {
      bad++;
      console.error(`✗ ${t.label}: ${err.message}`);
    }
  }
  if (dry) process.exit(0);
  const left = panicPatches(getLive());
  if (left.length) {
    console.error(`✗ noch scharf: ${left.map((l) => l.label).join(', ')} — Dashboard → Firewall`);
    process.exit(1);
  }
  console.log('✓ Notaus: live keine Pruefseite und keine Sperre mehr.');
  console.log('  JETZT infra/vercel/firewall.json nachziehen (action log), sonst schaltet das naechste --apply wieder scharf.');
  process.exit(bad ? 1 : 0);
}

const { boxHost } = await import('./lib/box-host.mjs');

function localEnv() {
  const out = { ...process.env };
  const file = join(ROOT, '.env.local');
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !out[m[1]]) out[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}
BOX_IP = boxHost(localEnv());
let RULES;
try {
  RULES = resolveRules(CONF, BOX_IP);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exit(2);
}
const WANT_MANAGED = managedRulesWanted(CONF);

// Vergleich nur ueber die Felder, die die Datei festlegt; Vercel ergaenzt Felder
// (id, valid, validationErrors) und laesst leere weg.
function norm(v) {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (['id', 'valid', 'validationErrors'].includes(k)) continue;
      if (v[k] === null || v[k] === undefined || v[k] === false && k === 'neg') continue;
      out[k] = norm(v[k]);
    }
    return out;
  }
  return v;
}
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
const pick = (r) => ({ name: r.name, description: r.description, active: r.active, conditionGroup: r.conditionGroup, action: r.action });
const label = (id) => MANAGED_LABEL[id] ?? id;
const WANT_NAMES = RULES.map((r) => r.name);

const live = getLive();
if (!live?.firewallEnabled) console.warn('! Firewall ist in Vercel ausgeschaltet');
const byName = new Map((live?.rules || []).map((r) => [r.name, r]));
let drift = 0;
const failed = [];

// 1. Eigene Regeln
for (const want of RULES) {
  const have = byName.get(want.name);
  byName.delete(want.name);
  if (have && same(pick(have), pick(want))) {
    console.log(`= ${want.name}`);
    continue;
  }
  drift++;
  console.log(`${have ? '~ abweichend' : '+ fehlt'}: ${want.name}`);
  if (mode === 'apply') {
    // Eine Pruefseiten-/Sperr-Regel geht nur live, wenn alles davor (vor allem
    // der Durchlass) fehlerfrei eingespielt ist.
    if (isRuleEscalation(want, have) && failed.length) {
      failed.push(want.name);
      console.error(`  ✗ nicht verschaerft, weil davor etwas scheiterte: ${failed.slice(0, -1).join(', ')}`);
      continue;
    }
    const value = { ...pick(want), description: want.description ?? '' };
    try {
      patch(have ? { action: 'rules.update', id: have.id, value } : { action: 'rules.insert', id: null, value });
      console.log(`  → ${have ? 'ersetzt' : 'angelegt'}`);
    } catch (err) {
      failed.push(want.name);
      console.error(`  ✗ ${err.message}`);
    }
  }
}
const liveOnlyRules = [...byName.keys()];
for (const name of liveOnlyRules) console.log(`? nur in Vercel, nicht in der Datei: ${name}`);

// 2. Reihenfolge (Durchlass nach Beobachtung/429, vor den Pruefseiten; rules.insert haengt hinten an)
let rulesNow = live?.rules || [];
if (mode === 'apply' && drift) rulesNow = vercelApi(`/v1/security/firewall/config/active?${QS}`)?.rules || [];
if (!orderMatches(WANT_NAMES, rulesNow.map((r) => r.name))) {
  drift++;
  console.log(`~ Reihenfolge weicht ab (live: ${rulesNow.map((r) => r.name).join(' | ')})`);
  if (mode === 'apply') {
    if (liveOnlyRules.length) {
      failed.push('Reihenfolge');
      console.error('  ✗ nicht umsortiert: es gibt Regeln nur in Vercel — Reihenfolge im Dashboard pruefen');
    } else {
      for (const [i, name] of WANT_NAMES.entries()) {
        const r = rulesNow.find((x) => x.name === name);
        if (!r) continue;
        try {
          patch({ action: 'rules.priority', id: r.id, value: i });
        } catch (err) {
          failed.push(`Reihenfolge ${name}`);
          console.error(`  ✗ ${err.message}`);
        }
      }
      console.log('  → umsortiert');
    }
  }
}

// 3. Verwaltete Regelsets — erst nach den Regeln, Verschaerfen nur ohne Fehler davor
const md = managedRulesDrift(WANT_MANAGED, live?.managedRules);
for (const id of Object.keys(WANT_MANAGED)) {
  if (!md.drift.some((d) => d.id === id)) console.log(`= ${label(id)} (${WANT_MANAGED[id].active ? WANT_MANAGED[id].action : 'aus'})`);
}
for (const d of md.drift) {
  drift++;
  const fmt = (x) => (x.active ? x.action : 'aus');
  console.log(`~ ${label(d.id)}: live ${fmt(d.have)}, Datei ${fmt(d.want)}`);
  if (mode !== 'apply') continue;
  if (isEscalation(d.want, d.have) && failed.length) {
    failed.push(label(d.id));
    console.error(`  ✗ nicht verschaerft, weil davor etwas scheiterte: ${failed.slice(0, -1).join(', ')}`);
    continue;
  }
  try {
    patch({ action: 'managedRules.update', id: d.id, value: d.want });
    console.log(`  → auf ${fmt(d.want)} gesetzt`);
  } catch (err) {
    failed.push(label(d.id));
    console.error(`  ✗ ${err.message}`);
  }
}
for (const id of md.liveOnly) console.log(`? nur in Vercel an, nicht in der Datei: ${label(id)}`);

// 4. Nachpruefung
if (mode === 'apply' && drift) {
  const after = vercelApi(`/v1/security/firewall/config/active?${QS}`);
  const names = new Map((after?.rules || []).map((r) => [r.name, r]));
  const bad = RULES.filter((w) => !names.has(w.name) || !same(pick(names.get(w.name)), pick(w))).map((b) => b.name);
  if (!orderMatches(WANT_NAMES, (after?.rules || []).map((r) => r.name))) bad.push('Reihenfolge');
  bad.push(...managedRulesDrift(WANT_MANAGED, after?.managedRules).drift.map((d) => label(d.id)));
  if (bad.length) {
    console.error(`✗ nach dem Einspielen weichen noch ab: ${bad.join(', ')}`);
    process.exit(1);
  }
  console.log('✓ eingespielt und nachgeprueft');
} else if (mode === 'check' && drift) {
  console.error(`✗ ${drift} Abweichung(en) — node scripts/vercel-firewall.mjs --apply`);
  process.exit(1);
} else {
  console.log('✓ Firewall wie in infra/vercel/firewall.json');
}

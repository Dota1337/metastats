#!/usr/bin/env node
// LoL-Schluessel-Waechter: alle 15 min (systemd-Timer metastats-lol-key-check).
// Fragt Riots Status-Adresse mit dem LoL-Schluessel der Box (RIOT_API_KEY) ab,
// zur Gegenprobe mit dem TFT-Schluessel. Lehnt Riot den LoL-Schluessel zweimal
// in Folge ab, geht eine Meldung an health-alert.yml (Quelle riot, Art
// lol-key-rejected: Aufgabe + Mail). Regel: scripts/lib/riot-key-probe.mjs.
//
// Bewusst ein eigener Waechter und nicht Teil der Gesundheitspruefung: die
// entscheidet ueber Datenbank-Neustarts, ein Riot-Befund darf dort nichts
// beruehren (Pruefer 10.12.2026). Muster: scripts/vercel-build-check.mjs.
//
// Die Box bekommt den LoL-Schluessel von scripts/refresh-riot-key.mjs, wie
// Vercel. Scheitert dort nur die Uebertragung auf die Box, meldet dieser
// Waechter, obwohl die Seite laeuft — die LoL-Sammler der Box sind dann aber
// wirklich ohne Schluessel; ein neuer refresh-Lauf heilt beides.
//
// Notschalter:
//   LOL_KEY_ALERT=0   kein Riot-Abruf, Meldung schliesst nach zwei Laeufen
//   HEALTH_ALERT=0    nichts melden (wie alle Box-Waechter)
// Rueckbau: erst LOL_KEY_ALERT=0 setzen und warten, bis die Aufgabe zu ist,
// dann den Code entfernen — ohne die Art in KINDS schliesst sie nie.
//
// Ausgabe nur Statuscodes, nie Schluessel oder Antworttexte.
//
// Exit: 0 ok · 3 Meldung nicht zustellbar.
//
//   node scripts/lol-key-check.mjs           # pruefen + melden
//   node scripts/lol-key-check.mjs --check   # nur pruefen, nichts speichern oder melden

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { applyHysteresis, activeKinds, dispatchPlan, afterDispatch } from './lib/health-decide.mjs';
import { dispatchWorkflow, loadToken } from './lib/gh-workflow-dispatch.mjs';
import {
  ALERT_KIND, LOL_STATUS_URL, TFT_STATUS_URL, lolKeyVerdict, nextKeyState, probeStatus,
} from './lib/riot-key-probe.mjs';

const STATE_FILE = process.env.LOL_KEY_CHECK_STATE_PATH
  || (existsSync('/var/lib/metastats-health') ? '/var/lib/metastats-health/lol-key-check.json' : 'lol-key-check-state.json');

function loadDotEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/i.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) || {}; }
  catch { return {}; }
}

function saveState(s) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    console.error(`[state] Schreiben gescheitert: ${e.message}`);
  }
}

async function report(state, failing, now, env) {
  state.alerts = applyHysteresis(state.alerts || {}, new Set(failing ? [ALERT_KIND] : []), now);
  const prev = { sent: '', sentAt: 0, failedAt: 0, failedFp: null, ...(state.dispatch || {}) };
  const fp = dispatchPlan(prev, activeKinds(state.alerts), now);
  if (fp == null || env.HEALTH_ALERT === '0') return;
  const d = await dispatchWorkflow({
    file: 'health-alert.yml',
    token: loadToken(env),
    inputs: { source: 'riot', active: fp, at: new Date(now).toISOString() },
  });
  state.dispatch = afterDispatch(prev, fp, d.ok, now);
  console.log(`[meldung] ${fp || 'Schluessel in Ordnung'} → ${d.ok ? 'angestossen' : `nicht zugestellt (${d.status || d.error})`}`);
  if (!d.ok) process.exitCode = 3;
}

async function main() {
  const env = { ...process.env, ...loadDotEnv('.env.local'), ...loadDotEnv('/etc/metastats-crawler/env') };
  const checkOnly = process.argv.includes('--check');
  const state = loadState();
  const now = Date.now();

  if (env.LOL_KEY_ALERT === '0') {
    console.log('[check] LOL_KEY_ALERT=0 — kein Riot-Abruf, Meldung wird zurueckgenommen');
    state.key = { streak: 0, bad: false };
    if (checkOnly) return;
    await report(state, false, now, env);
    saveState(state);
    return;
  }

  const [lol, tft] = await Promise.all([
    probeStatus(LOL_STATUS_URL, env.RIOT_API_KEY),
    probeStatus(TFT_STATUS_URL, env.RIOT_API_KEY_TFT),
  ]);
  const verdict = lolKeyVerdict({ lol, tft });
  const key = nextKeyState(state.key, verdict);
  const show = (s) => (s == null ? 'kein Ergebnis' : String(s));
  console.log(`[check] lol=${env.RIOT_API_KEY ? show(lol) : 'kein Schluessel'} tft=${env.RIOT_API_KEY_TFT ? show(tft) : 'kein Schluessel'} → ${verdict}, in Folge abgelehnt ${key.streak}, Meldung ${key.bad ? 'an' : 'aus'}`);
  if (checkOnly) return;

  state.key = key;
  await report(state, key.bad, now, env);
  saveState(state);
}

// Nur als Skript starten, nicht beim Import.
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('lol-key-check.mjs')) {
  main().catch((e) => { console.error('FAILED:', String(e?.message || e).slice(0, 200)); process.exit(1); });
}

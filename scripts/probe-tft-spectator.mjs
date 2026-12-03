#!/usr/bin/env node
// Prueft taeglich, ob Riots Live-Partie-Schnittstelle fuer TFT
// (spectator-tft-v5, active-games/by-puuid) wieder echte Antworten liefert.
// Stand 26.09.2026: jede Abfrage antwortet 404, auch fuer Spieler, die
// nachweislich gerade spielen (Riot-Issue #1195). Sobald die erste 200 kommt,
// koennen wir eine Live-Anzeige bauen — dieses Skript soll das melden.
//
// Ablauf: je Region (EUW, KR) 25 Spieler von der Rangliste holen, von
// Challenger abwaerts bis Eisen, und sie abfragen (19:00 UTC ist in EUW
// Hauptzeit). Nach einem Set-Wechsel sind die oberen Stufen tagelang leer
// (03.12.2026, Set 19: Challenger bis Diamant 0 Spieler, erst Platin I
// gefuellt) — dann kommen die Spieler eben von weiter unten.
//   - alles 404            → gruen, still
//   - mindestens eine 200  → gruen, schreibt probe-tft-spectator.json mit einer
//                            anonymisierten Beispielantwort (sofort beim ersten
//                            Treffer, am Ende mit Endzahlen); der Workflow
//                            oeffnet daraus ein Issue
//   - Rangliste in allen Stufen leer → gruen mit Warnhinweis (frischer Set-Start)
//   - 401/403, Rangliste nicht abrufbar oder 0 geprueft → rot (Exit 1)
//
// Der Lauf wartet hoechstens PROBE_BUDGET_MS (Standard 8 min) — GitHub bricht
// den Job nach 10 min ab, dann ginge die Auswertung verloren.
//
// Der Schluessel steht nur im Header und wird nie ausgegeben.
//
// Aufruf: node scripts/probe-tft-spectator.mjs [--out probe-tft-spectator.json]

import fs from 'node:fs';

const PER_REGION = 25;
const PAUSE_MS = 100;
const MAX_RETRIES = 3;
const REGIONS = ['euw1', 'kr'];
const BUDGET_MS = Number(process.env.PROBE_BUDGET_MS) || 8 * 60_000;
const DEADLINE = Date.now() + BUDGET_MS;

// Rangleiter von oben nach unten. Riots Stufennamen sind fest.
const APEX = ['challenger', 'grandmaster', 'master'];
const TIERS = ['DIAMOND', 'EMERALD', 'PLATINUM', 'GOLD', 'SILVER', 'BRONZE', 'IRON'];
const DIVISIONS = ['I', 'II', 'III', 'IV'];

function ladderSteps() {
  const steps = APEX.map((t) => ({ label: t.toUpperCase(), path: `/tft/league/v1/${t}` }));
  for (const tier of TIERS) {
    for (const div of DIVISIONS) {
      // Seite 1 reicht: es werden hoechstens 25 Spieler gebraucht.
      steps.push({ label: `${tier} ${div}`, path: `/tft/league/v1/entries/${tier}/${div}?page=1` });
    }
  }
  return steps;
}

const outArg = process.argv.indexOf('--out');
const OUT = outArg >= 0 ? process.argv[outArg + 1] : 'probe-tft-spectator.json';

function readKey() {
  if (process.env.RIOT_API_KEY_TFT) return process.env.RIOT_API_KEY_TFT.trim();
  try {
    const env = fs.readFileSync('.env.local', 'utf8');
    const m = env.match(/^RIOT_API_KEY_TFT=(.*)$/m);
    if (m) return m[1].trim().replace(/^"|"$/g, '');
  } catch { /* keine lokale Datei — dann fehlt der Schluessel */ }
  return '';
}

const KEY = readKey();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const budgetLeft = () => DEADLINE - Date.now();

// 429 respektiert Retry-After; andere Codes gehen unveraendert zurueck.
// Status 0 = keine Antwort (Netz) oder Zeitbudget aufgebraucht.
async function riotFetch(url) {
  for (let attempt = 0; ; attempt++) {
    if (budgetLeft() <= 0) return { status: 0, body: null, error: 'budget' };
    let res;
    try {
      res = await fetch(url, {
        headers: { 'X-Riot-Token': KEY },
        signal: AbortSignal.timeout(Math.min(15_000, budgetLeft())),
      });
    } catch (err) {
      if (attempt >= MAX_RETRIES || budgetLeft() < 2000) return { status: 0, body: null, error: err?.name || 'fetch_failed' };
      await sleep(2000);
      continue;
    }
    if (res.status === 429 && attempt < MAX_RETRIES) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 5, 120);
      if (wait * 1000 >= budgetLeft()) return { status: 0, body: null, error: 'budget' };
      console.log(`[probe] 429 — warte ${wait} s`);
      await sleep(wait * 1000);
      continue;
    }
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }
}

// Bis zu PER_REGION Spieler einer Region, von Challenger abwaerts. ok=false:
// ein Liga-Abruf ist gescheitert (Schluessel, Riot gestoert, Zeitbudget) — dann
// bricht die Region ab, statt jede weitere Stufe erneut minutenlang warten zu
// lassen. Bis dahin gesammelte Spieler werden trotzdem geprueft.
async function collectPuuids(region) {
  const puuids = [];
  const seen = new Set();
  const used = [];
  for (const step of ladderSteps()) {
    if (puuids.length >= PER_REGION) break;
    const r = await riotFetch(`https://${region}.api.riotgames.com${step.path}`);
    await sleep(PAUSE_MS);
    if (r.status !== 200) return { puuids, used, ok: false, status: r.status, step: step.label };
    // Challenger/GM/Master antworten mit { entries: [...] }, Divisionen mit einer Liste.
    const entries = Array.isArray(r.body) ? r.body : (r.body?.entries || []);
    const fresh = entries
      .filter((e) => e?.puuid && !e.inactive && !seen.has(e.puuid))
      .sort((a, b) => (b.leaguePoints || 0) - (a.leaguePoints || 0))
      .slice(0, PER_REGION - puuids.length);
    for (const e of fresh) {
      seen.add(e.puuid);
      puuids.push(e.puuid);
    }
    if (fresh.length) used.push(`${step.label} (${fresh.length})`);
  }
  return { puuids, used, ok: true };
}

// Ersetzt alles, was eine Person identifiziert, durch Platzhalter — die
// Issues im Repo sind oeffentlich.
const ID_KEYS = /puuid|gamename|tagline|riotid|summonerid|summonername|encryptionkey|^id$/i;
function anonymize(value, ids = new Map()) {
  const placeholder = (s) => {
    if (!ids.has(s)) ids.set(s, `<id-${ids.size + 1}>`);
    return ids.get(s);
  };
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    }
    if (typeof v === 'string' && key && ID_KEYS.test(key)) return placeholder(v);
    if (typeof v === 'string' && ids.has(v)) return ids.get(v);
    return v;
  };
  return walk(value);
}

// Feldname → Typ, verschachtelt mit Punkten, Arrays mit [].
function fieldTypes(v, prefix = '', acc = new Map()) {
  if (Array.isArray(v)) {
    acc.set(prefix || '(root)', 'array');
    if (v.length) fieldTypes(v[0], `${prefix}[]`, acc);
  } else if (v && typeof v === 'object') {
    if (prefix) acc.set(prefix, 'object');
    for (const [k, x] of Object.entries(v)) fieldTypes(x, prefix ? `${prefix}.${k}` : k, acc);
  } else {
    acc.set(prefix, v === null ? 'null' : typeof v);
  }
  return acc;
}

async function main() {
  if (!KEY) {
    console.log('[probe] RIOT_API_KEY_TFT fehlt');
    process.exit(1);
  }

  const codes = {};
  let checked = 0;
  let collected = 0;
  let authFail = false;
  let ladderBroken = false;
  let budgetOut = false;
  let sample = null;
  let sampleRegion = null;

  const writeReport = () => {
    const report = {
      date: new Date().toISOString().slice(0, 10),
      region: sampleRegion,
      checked,
      hits: codes[200] || 0,
      codes,
      fields: Object.fromEntries(fieldTypes(sample)),
      sample: anonymize(sample),
    };
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  };

  for (const region of REGIONS) {
    const ladder = await collectPuuids(region);
    if (!ladder.ok) {
      if (ladder.status === 401 || ladder.status === 403) authFail = true;
      else ladderBroken = true;
      console.log(`[probe] ${region} Liga ${ladder.step}: ${ladder.status ? `HTTP ${ladder.status}` : 'keine Antwort'} — Region abgebrochen`);
    }
    console.log(`[probe] ${region}: ${ladder.puuids.length} Spieler${ladder.used.length ? ` aus ${ladder.used.join(', ')}` : ''}`);
    if (ladder.status === 401 || ladder.status === 403) continue;
    collected += ladder.puuids.length;

    for (const puuid of ladder.puuids) {
      if (budgetLeft() <= 0) { budgetOut = true; break; }
      const r = await riotFetch(`https://${region}.api.riotgames.com/lol/spectator/tft/v5/active-games/by-puuid/${puuid}`);
      codes[r.status] = (codes[r.status] || 0) + 1;
      if (r.status !== 0 && r.status !== 429) checked++;
      if (r.status === 401 || r.status === 403) authFail = true;
      if (r.status === 200 && !sample) {
        sample = r.body;
        sampleRegion = region;
        // Sofort sichern: bricht der Lauf spaeter ab, bleibt der Treffer erhalten.
        writeReport();
      }
      await sleep(PAUSE_MS);
    }
  }

  const hits = codes[200] || 0;
  console.log(`[probe] ${checked} geprueft, Statuscodes: ${JSON.stringify(codes)}`);
  if (budgetOut || budgetLeft() <= 0) console.log(`[probe] Zeitbudget (${Math.round(BUDGET_MS / 1000)} s) aufgebraucht`);

  if (sample) {
    writeReport();
    console.log(`[probe] Schnittstelle liefert wieder Daten (${hits}/${checked}) — Bericht in ${OUT}`);
  }

  if (authFail) { console.log('[probe] 401/403 — Schluessel oder Berechtigung pruefen'); process.exit(1); }
  if (checked === 0) {
    if (!ladderBroken && collected === 0) {
      console.log('::warning::Rangliste in allen Stufen leer (frischer Set-Start?) — niemand zu pruefen');
      return;
    }
    console.log('[probe] 0 Spieler geprueft — Lauf ist nicht aussagekraeftig');
    process.exit(1);
  }
}

main().catch((err) => {
  console.log(`[probe] Fehler: ${err?.message || err}`);
  process.exit(1);
});

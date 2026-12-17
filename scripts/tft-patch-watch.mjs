#!/usr/bin/env node
/**
 * Patch-Waechter: sieht Haupt- und B-/C-/D-Patches innerhalb von Minuten und stoesst
 * die Kette tft-bpatch-detect → tft-data-refresh an (User 17.12.2026: „Sobald sich
 * etwas durch einen Haupt oder b-,c-,d- oder e- patch verändert, müssen wir es so
 * schnell wie möglich bei uns aufgeführt haben“).
 *
 * Laeuft auf der Box alle 5 min (Timer metastats-patch-watch, versetzt auf :02, damit
 * er nicht mit gh-dispatch-due zusammenfaellt). Liest nur, schreibt nichts ins Repo:
 *   • Riots Notes-Seiten: laufender Patch (nach UTC-Tag und nach Sammeltag), der
 *     naechste und x.1 des naechsten Sets — Fingerabdruck ueber Zahlen-Zeilen,
 *     Status-Zeilen (neu/abgeschaltet/umbenannt) und Mid-Patch-Abschnitte. 404 → Seite
 *     noch nicht da; der Wechsel 404 → Seite ist der Hauptpatch.
 *   • Riots Versionsliste (scripts/lib/tft-riot-builds.mjs): jede neue Spielversion,
 *     auch eine, die nirgends angekuendigt ist.
 *   • Riot Data Dragon (Augment-Texte, Haupt-Patches) und MetaTFTs Patchstand
 *     (nur Signal, keine Werte: B-Buchstabe und Start des neuen Patches).
 * Aendert sich etwas, ein Anstoss von tft-bpatch-detect.yml mit then_refresh=true.
 * Quittiert wird erst, wenn ein Lauf „Patch-Waechter: …“ gruen war (sonst nach
 * 20 min neu, nach 4 Versuchen Exit 1 → box/fehlgeschlagene-dienste). Eine Quelle,
 * die nicht antwortet, zaehlt als „unbekannt“, nie als Aenderung. Faellt der Waechter
 * aus, bleibt der 3-h-Takt von gh-dispatch-due als Netz.
 *
 *   node scripts/tft-patch-watch.mjs                 # echt (GH_DISPATCH_TOKEN/GH_TOKEN, Actions: write)
 *   node scripts/tft-patch-watch.mjs --dry-run       # nur anzeigen, kein Anstoss, kein Stand
 *
 * Notaus: /var/lib/metastats/patch-watch.off oder gh-dispatch.off anlegen, oder PATCH_WATCH=0.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchMetatft, fetchNotes, parseMidpatch } from './detect-tft-bpatches.mjs';
import { readState, writeStateAtomic } from './gh-dispatch-due.mjs';
import { REPO, dispatchWorkflow, loadToken } from './lib/gh-workflow-dispatch.mjs';
import { parseRiotChanges, parseRiotStatus } from './lib/tft-riot-notes.mjs';
import { fetchRiotBuilds, latestBuild } from './lib/tft-riot-builds.mjs';
import { DDRAGON } from './lib/tft-riot-augments.mjs';
import { patchForDay, startsFor } from './lib/tft-patch-day.mjs';
import { currentWindowDay } from './lib/tft-crawl-window.mjs';
import { livePatchOf, notesFingerprint } from './lib/tft-value-corrections.mjs';

export const WORKFLOW = 'tft-bpatch-detect.yml';
export const RUN_TITLE = 'Patch-Waechter';
export const MAX_ATTEMPTS = 4;
export const LOST_AFTER_MIN = 20;
export const RETRY_FAILING_MIN = 60;
export const MIN_GAP_MIN = 10;

const STATE_DIR = process.env.PATCH_WATCH_STATE_DIR || '/var/lib/metastats';
const STATE_FILE = join(STATE_DIR, 'patch-watch.json');
const MIN = 60_000;
const baseOfPatch = p => (typeof p === 'string' && /^\d+\.\d+/.test(p) ? p.match(/^\d+\.\d+/)[0] : null);
const minorOf = b => Number(String(b).split('.')[1]);

/**
 * Welche Notes-Seiten beobachtet werden: laufender Patch nach UTC-Tag (so liest der
 * Datenlauf, livePatchOf) und nach Sammeltag (so liest die Patch-Erkennung; zwischen
 * 00 und 05 UTC verschieden), der naechste Patch des Sets und x.1 des naechsten Sets.
 */
export function watchPages(meta, now) {
  const set = Number(meta?.setNumber);
  if (!Number.isInteger(set) || set <= 0) return [];
  const utcDay = now.toISOString().slice(0, 10);
  const W = currentWindowDay(now);
  const out = new Set();
  const live = baseOfPatch(livePatchOf(meta, utcDay));
  if (live) out.add(live);
  const windowBase = baseOfPatch(patchForDay(W, meta, set)?.base);
  if (windowBase) out.add(windowBase);
  // Naechster = Nachfolger des hoechsten laufenden (Riot zaehlt im Set lueckenlos hoch).
  const top = [...out].filter(b => Number(b.split('.')[0]) === set).sort((a, b) => minorOf(b) - minorOf(a))[0]
    ?? baseOfPatch(startsFor(meta, set).filter(x => x.from_day <= W).at(-1)?.patch);
  if (top) out.add(`${set}.${minorOf(top) + 1}`);
  out.add(`${set + 1}.1`);
  return [...out].filter(b => Number(b.split('.')[0]) >= set).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** Fingerabdruck einer Notes-Seite (null = 404 → '404'). Wirft nicht. */
export function pageSignal(notes, base) {
  if (!notes) return { value: '404', lines: 0 };
  const changes = parseRiotChanges(notes.body, base);
  const status = parseRiotStatus(notes.body, base);
  let mids = [];
  try { mids = parseMidpatch(notes.body, notes.publishIso).map(u => `${u.day} ${u.heading} ${u.categories.join(',')}`); } catch { mids = ['?']; }
  const value = createHash('sha256').update(`${notesFingerprint({ changes, status })}|${mids.join('|')}`).digest('hex').slice(0, 16);
  return { value, lines: changes.length + status.length, mids: mids.length };
}

const LABELS = { build: 'Riot-Spielversion', ddragon: 'Data Dragon', metatft: 'MetaTFT-Patch' };

/** Was hat sich gegenueber dem quittierten Stand geaendert? Unbekannt (null) zaehlt nie. */
export function changedSignals(handled, current) {
  const h = handled ?? {};
  const out = [];
  for (const k of Object.keys(LABELS)) {
    if (current?.[k] == null || current[k] === h[k]) continue;
    out.push(`${LABELS[k]} ${h[k] ?? '—'} → ${current[k]}`);
  }
  for (const [base, v] of Object.entries(current?.notes ?? {})) {
    if (v == null) continue;
    const old = h.notes?.[base];
    if (v === old) continue;
    if (v === '404') { if (old != null) out.push(`Notes ${base} verschwunden`); else continue; }
    else out.push(`Notes ${base} ${old == null || old === '404' ? 'neu' : 'geaendert'}`);
  }
  return out;
}

/** Bekannte Werte von `values` ueber `handled`; Notes nur der beobachteten Seiten. */
export function mergeHandled(handled, values) {
  const h = handled ?? {};
  const out = { ...h };
  for (const k of Object.keys(LABELS)) if (values?.[k] != null) out[k] = values[k];
  const notes = {};
  for (const [base, v] of Object.entries(values?.notes ?? {})) {
    const keep = v ?? h.notes?.[base];
    if (keep != null) notes[base] = keep;
  }
  out.notes = notes;
  return out;
}

/** Stand des angestossenen Laufs: ok | failed | lost | waiting. */
export function ackStatus(pending, runs, now) {
  // Anstoss gar nicht angenommen (HTTP ≠ 204): sofort neu, alte Laeufe zaehlen nicht.
  if (pending.notSent) return 'lost';
  const since = Date.parse(pending.dispatchedAt) - MIN;
  const mine = (runs ?? []).filter(r => String(r?.display_title ?? '').startsWith(RUN_TITLE) && Date.parse(r.created_at) >= since);
  if (mine.some(r => r.status === 'completed' && r.conclusion === 'success')) return 'ok';
  if (mine.some(r => r.status !== 'completed')) return 'waiting';
  if (mine.length) return 'failed';
  return now.getTime() - Date.parse(pending.dispatchedAt) > LOST_AFTER_MIN * MIN ? 'lost' : 'waiting';
}

/**
 * Ein Takt ohne Netz: Rueckgabe { state, dispatch (Grund oder null), exitCode, log }.
 * runs: Laeufe von tft-bpatch-detect.yml seit dem letzten Anstoss (nur bei pending noetig).
 */
export function step({ state, current, runs, now }) {
  const s = { ...state };
  const log = [];
  const iso = now.toISOString();
  let dispatch = null;
  if (s.pending) {
    const a = ackStatus(s.pending, runs, now);
    const p = { ...s.pending };
    if (a === 'ok') {
      s.handled = mergeHandled(s.handled, p.values);
      s.pending = null;
      s.failingSince = null;
      log.push(`quittiert: ${p.reason}`);
    } else if (a === 'waiting') {
      log.push(`wartet auf den Lauf seit ${p.dispatchedAt} (Versuch ${p.attempts})`);
    } else {
      const age = now.getTime() - Date.parse(p.dispatchedAt);
      if (p.attempts < MAX_ATTEMPTS || age >= RETRY_FAILING_MIN * MIN) {
        p.attempts += 1;
        p.dispatchedAt = iso;
        delete p.notSent;
        dispatch = `${p.reason} (Versuch ${p.attempts})`;
        log.push(`Lauf ${a === 'lost' ? 'nicht gesehen' : 'rot'} — neuer Anstoss`);
      } else {
        log.push(`Lauf ${a === 'lost' ? 'nicht gesehen' : 'rot'}, ${p.attempts} Versuche — naechster in ${RETRY_FAILING_MIN} min`);
      }
      if (p.attempts >= MAX_ATTEMPTS) s.failingSince = s.failingSince ?? iso;
      s.pending = p;
    }
  }
  if (!s.pending) {
    const reasons = changedSignals(s.handled, current);
    const sinceLast = s.lastDispatchAt ? now.getTime() - Date.parse(s.lastDispatchAt) : Infinity;
    if (reasons.length && sinceLast < MIN_GAP_MIN * MIN) {
      log.push(`Aenderung (${reasons.join('; ')}), letzter Anstoss erst vor ${Math.round(sinceLast / MIN)} min — naechster Takt`);
    } else if (reasons.length) {
      dispatch = reasons.join('; ');
      s.pending = { values: mergeHandled(s.handled, current), reason: dispatch, dispatchedAt: iso, attempts: 1 };
    }
  }
  if (dispatch) s.lastDispatchAt = iso;
  s.checkedAt = iso;
  return { state: s, dispatch, exitCode: s.failingSince ? 1 : 0, log };
}

// ------------------------------------------------------------------ Netz

const ghHeaders = token => ({
  Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'metastats-box',
});

async function fetchSetMeta(token) {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/contents/public/tft-set.json?ref=main`, {
      headers: { ...ghHeaders(token), Accept: 'application/vnd.github.raw' }, signal: AbortSignal.timeout(20_000),
    });
    if (r.ok) return { meta: JSON.parse(await r.text()), from: 'GitHub' };
  } catch { /* Box-Checkout */ }
  // Rueckfall Box-Checkout. Waehrend eines Deploys kann die Datei kurz fehlen → unbekannt.
  try { return { meta: JSON.parse(readFileSync(resolve(fileURLToPath(new URL('..', import.meta.url)), 'public/tft-set.json'), 'utf8')), from: 'Checkout' }; } catch { return { meta: null, from: null }; }
}

async function fetchRuns(token, sinceIso) {
  const since = new Date(Date.parse(sinceIso) - 2 * MIN).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&created=%3E%3D${since}&per_page=20`, {
    headers: ghHeaders(token), signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Laufliste HTTP ${r.status}`);
  return (await r.json()).workflow_runs ?? [];
}

const quiet = (label, warn) => p => p.catch(e => { warn(`  ${label} unbekannt — ${e.message}`); return null; });

async function observe(token, now, warn) {
  const [setMeta, builds, ddragon, mt] = await Promise.all([
    fetchSetMeta(token),
    quiet('Riot-Versionsliste', warn)(fetchRiotBuilds()),
    quiet('Data Dragon', warn)((async () => {
      const r = await fetch(`${DDRAGON}/api/versions.json`, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const v = (await r.json())?.[0];
      return typeof v === 'string' ? v : null;
    })()),
    quiet('MetaTFT', warn)(fetchMetatft()),
  ]);
  const pages = setMeta.meta ? watchPages(setMeta.meta, now) : [];
  if (!setMeta.meta) warn('  tft-set.json nicht lesbar — Notes-Seiten diesmal unbekannt');
  const notes = {};
  const detail = {};
  await Promise.all(pages.map(async base => {
    try {
      const sig = pageSignal(await fetchNotes(base, { attempts: 1, timeoutMs: 25_000 }), base);
      notes[base] = sig.value;
      detail[base] = sig.value === '404' ? '404' : `${sig.lines} Zeilen, ${sig.mids} Mid-Abschnitte`;
    } catch (e) {
      notes[base] = null;
      detail[base] = `unbekannt (${e.message})`;
    }
  }));
  const b = builds ? latestBuild(builds) : null;
  return {
    current: {
      build: b ? b.version : null,
      ddragon: ddragon ?? null,
      metatft: mt && typeof mt.patch === 'string' ? `${mt.patch}${String(mt.b_patch_version ?? '').trim()}|${mt.start ?? ''}` : null,
      notes,
    },
    detail, buildAt: b?.createdAt ?? null, metaFrom: setMeta.from,
  };
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const off = ['patch-watch.off', 'gh-dispatch.off'].find(f => existsSync(join(STATE_DIR, f)));
  if (process.env.PATCH_WATCH === '0' || off) { console.log(`Patch-Waechter aus (${off ?? 'PATCH_WATCH=0'})`); return; }
  const token = loadToken();
  if (!token && !dry) throw new Error('kein GH_DISPATCH_TOKEN/GH_TOKEN');
  const mask = s => (token ? String(s).split(token).join('***') : String(s));
  const now = new Date();

  const { current, detail, buildAt, metaFrom } = await observe(token, now, m => console.warn(mask(m)));
  console.log(`Riot-Version ${current.build ?? 'unbekannt'}${buildAt ? ` (${buildAt})` : ''} · Data Dragon ${current.ddragon ?? 'unbekannt'} · MetaTFT ${current.metatft ?? 'unbekannt'} · tft-set.json aus ${metaFrom ?? '—'}`);
  for (const [base, d] of Object.entries(detail)) console.log(`  Notes ${base}: ${d}`);

  const state = readState(STATE_FILE, m => console.warn(m));
  let runs = [];
  if (state.pending && !state.pending.notSent && token) {
    try { runs = await fetchRuns(token, state.pending.dispatchedAt); } catch (e) { console.warn(mask(`  Laufliste unbekannt — ${e.message}`)); runs = null; }
  }
  // Laufliste nicht lesbar: diesen Takt nichts entscheiden (weder quittieren noch neu anstossen).
  const r = runs === null ? { state: { ...state, checkedAt: now.toISOString() }, dispatch: null, exitCode: state.failingSince ? 1 : 0, log: ['Laufliste unbekannt — kein Entscheid'] }
    : step({ state, current, runs, now });
  for (const l of r.log) console.log(`  ${l}`);

  if (dry) { console.log(r.dispatch ? `[trocken] Anstoss: ${r.dispatch}` : '[trocken] kein Anstoss'); return; }
  if (r.dispatch) {
    const reason = r.dispatch.length > 200 ? `${r.dispatch.slice(0, 197)}...` : r.dispatch;
    const res = await dispatchWorkflow({ file: WORKFLOW, token, inputs: { then_refresh: true, reason } });
    if (res.ok) console.log(`Anstoss ${WORKFLOW}: ${reason}`);
    else {
      console.error(`Anstoss ${WORKFLOW} gescheitert (HTTP ${res.status}${res.error ? `, ${res.error}` : ''}) — naechster Takt versucht es neu`);
      // Als „nicht angenommen“ merken: der naechste Takt stoesst neu an (zaehlt als Versuch).
      r.state.pending = { ...r.state.pending, notSent: true };
    }
  }
  writeStateAtomic(STATE_FILE, r.state);
  if (r.exitCode) {
    console.error(`Patch-Waechter: Lauf seit ${r.state.failingSince} nicht gruen — Exit 1`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error('Fehler:', String(e?.message || e)); process.exit(1); });
}

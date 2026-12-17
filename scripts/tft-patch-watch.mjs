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
import { REPO, WATCH_ACK_STEP, WATCH_RUN_TITLE, dispatchWorkflow, isWatchRun, loadToken } from './lib/gh-workflow-dispatch.mjs';
import { parseRiotChanges, parseRiotStatus } from './lib/tft-riot-notes.mjs';
import { fetchRiotBuilds, latestBuild } from './lib/tft-riot-builds.mjs';
import { DDRAGON } from './lib/tft-riot-augments.mjs';
import { patchForDay, startsFor } from './lib/tft-patch-day.mjs';
import { currentWindowDay } from './lib/tft-crawl-window.mjs';
import { livePatchOf, notesFingerprint } from './lib/tft-value-corrections.mjs';

export const WORKFLOW = 'tft-bpatch-detect.yml';
export const RUN_TITLE = WATCH_RUN_TITLE;
export const MAX_ATTEMPTS = 4;
// Kein Entscheid so lange (Lauf haengt, Laufliste nicht lesbar): Exit 1. Die Jobs selbst
// enden nach hoechstens 20 min (timeout-minutes 5 + 15).
export const STUCK_MIN = 180;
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

const LABELS = { patch: 'Laufender Patch', build: 'Riot-Spielversion', ddragon: 'Data Dragon', metatft: 'MetaTFT-Patch' };

/**
 * Laufender Patch nach UTC-Tag (so liest der Datenlauf) und nach Sammeltag (so liest die
 * Patch-Erkennung), z. B. „19.3|19.2“. Der Tageswechsel auf from_day aendert sonst kein
 * Signal, und die Zahlen des neuen Patches kaemen erst mit dem naechsten :40-Lauf.
 */
export function livePatchSignal(meta, now) {
  const set = Number(meta?.setNumber);
  if (!Number.isInteger(set) || set <= 0) return null;
  const live = baseOfPatch(livePatchOf(meta, now.toISOString().slice(0, 10)));
  const win = baseOfPatch(patchForDay(currentWindowDay(now), meta, set)?.base);
  return live || win ? `${live ?? '—'}|${win ?? '—'}` : null;
}

const numParts = v => String(v).split(/[^\d]+/).filter(Boolean).map(Number);
function cmpNums(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/**
 * Zaehlt `cur` gegenueber `old` als Aenderung? Spielversion, Data Dragon und MetaTFT nur,
 * wenn neuer: die Verteiler (CloudFront u. a.) liefern sonst mal den alten Stand aus dem
 * Zwischenspeicher, und jedes Hin und Her waere ein voller Lauf der Kette.
 */
export function isNewer(k, old, cur) {
  if (cur == null || cur === old) return false;
  if (old == null) return true;
  if (k === 'build') return cmpNums(numParts(String(cur).split('.').at(-1)), numParts(String(old).split('.').at(-1))) > 0;
  if (k === 'ddragon') return cmpNums(numParts(cur), numParts(old)) > 0;
  if (k === 'metatft') {
    const t = v => Date.parse(String(v).split('|')[1]);
    return Number.isFinite(t(cur)) && Number.isFinite(t(old)) ? t(cur) > t(old) : true;
  }
  return true;
}

/** Was hat sich gegenueber dem quittierten Stand geaendert? Unbekannt (null) zaehlt nie. */
export function changedSignals(handled, current) {
  const h = handled ?? {};
  const out = [];
  for (const k of Object.keys(LABELS)) {
    if (!isNewer(k, h[k], current?.[k])) continue;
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

/**
 * Bekannte Werte von `values` ueber `handled` (aeltere nie ueber neuere); Notes nur der
 * beobachteten Seiten. Keine Seite beobachtet (tft-set.json nicht lesbar): alte Notes bleiben.
 */
export function mergeHandled(handled, values) {
  const h = handled ?? {};
  const out = { ...h };
  for (const k of Object.keys(LABELS)) if (isNewer(k, h[k], values?.[k])) out[k] = values[k];
  if (!Object.keys(values?.notes ?? {}).length) { out.notes = { ...(h.notes ?? {}) }; return out; }
  const notes = {};
  for (const [base, v] of Object.entries(values?.notes ?? {})) {
    const keep = v ?? h.notes?.[base];
    if (keep != null) notes[base] = keep;
  }
  out.notes = notes;
  return out;
}

/**
 * Stand des angestossenen Laufs: ok | failed | cancelled | lost | waiting.
 * `r.ack` = Ergebnis des Schritts WATCH_ACK_STEP (main fragt es fuer gruene Laeufe ab):
 * 'success' → ok; 'skipped' → Riots Notes nicht lesbar → failed; 'missing' (Lauf ohne den
 * Schritt, aeltere Workflow-Fassung) → ok; fehlt → noch nicht abgefragt → waiting.
 */
export function ackStatus(pending, runs, now) {
  // Anstoss gar nicht angenommen (HTTP ≠ 204): sofort neu, alte Laeufe zaehlen nicht.
  if (pending.notSent) return 'lost';
  const age = now.getTime() - Date.parse(pending.dispatchedAt);
  const since = Date.parse(pending.dispatchedAt) - MIN;
  const mine = (runs ?? []).filter(r => isWatchRun(r) && Date.parse(r.created_at) >= since);
  const green = mine.filter(r => r.status === 'completed' && r.conclusion === 'success');
  if (green.some(r => r.ack === 'success' || r.ack === 'missing')) return 'ok';
  if (mine.some(r => r.status !== 'completed') || green.some(r => r.ack == null)) return age > STUCK_MIN * MIN ? 'lost' : 'waiting';
  if (green.length) return 'failed';
  // Von einem neueren wartenden Lauf verdraengt (concurrency): kein eigener Fehler.
  if (mine.length && mine.every(r => r.conclusion === 'cancelled')) return 'cancelled';
  if (mine.length) return 'failed';
  return age > LOST_AFTER_MIN * MIN ? 'lost' : 'waiting';
}

/**
 * Ein Takt ohne Netz: Rueckgabe { state, dispatch (Grund oder null), exitCode, log }.
 * runs: Laeufe von tft-bpatch-detect.yml seit dem letzten Anstoss (nur bei pending noetig).
 */
export function step({ state, current, runs, now, busy = false }) {
  const s = { ...state };
  const log = [];
  const iso = now.toISOString();
  let dispatch = null;
  if (s.pending && runs === null) {
    // Laufliste nicht lesbar: weder quittieren noch neu anstossen. Dauert es zu lange
    // (Schluessel abgelaufen?), Exit 1 statt still weiterzulaufen.
    log.push('Laufliste unbekannt — kein Entscheid');
    if (now.getTime() - Date.parse(s.pending.dispatchedAt) > STUCK_MIN * MIN) s.failingSince = s.failingSince ?? iso;
  } else if (s.pending) {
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
      const what = { lost: 'nicht gesehen', cancelled: 'verdraengt', failed: 'nicht durch' }[a];
      // Erst wenn der Lauf des letzten Versuchs nicht durch ist: Exit 1 (box/fehlgeschlagene-dienste).
      if (a !== 'cancelled' && p.attempts >= MAX_ATTEMPTS) s.failingSince = s.failingSince ?? iso;
      const age = now.getTime() - Date.parse(p.dispatchedAt);
      if (busy) {
        log.push(`Lauf ${what}, Patch-Erkennung laeuft gerade (oder Laufliste unbekannt) — naechster Takt`);
      } else if (a === 'cancelled' || p.attempts < MAX_ATTEMPTS || age >= RETRY_FAILING_MIN * MIN) {
        if (a !== 'cancelled') p.attempts += 1;
        p.dispatchedAt = iso;
        delete p.notSent;
        dispatch = `${p.reason} (Versuch ${p.attempts})`;
        log.push(`Lauf ${what} — neuer Anstoss`);
      } else {
        log.push(`Lauf ${what}, ${p.attempts} Versuche — naechster in ${RETRY_FAILING_MIN} min`);
      }
      s.pending = p;
    }
  }
  if (!s.pending) {
    const reasons = changedSignals(s.handled, current);
    const sinceLast = s.lastDispatchAt ? now.getTime() - Date.parse(s.lastDispatchAt) : Infinity;
    if (reasons.length && sinceLast < MIN_GAP_MIN * MIN) {
      log.push(`Aenderung (${reasons.join('; ')}), letzter Anstoss erst vor ${Math.round(sinceLast / MIN)} min — naechster Takt`);
    } else if (reasons.length && busy) {
      // Ein neuer Lauf verdraengte einen wartenden (z. B. den Tageslauf 02:17) — warten.
      log.push(`Aenderung (${reasons.join('; ')}), Patch-Erkennung laeuft gerade (oder Laufliste unbekannt) — naechster Takt`);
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

/** Laeufe von tft-bpatch-detect (alle Events) ab `sinceIso`; gruene Waechter-Laeufe mit `ack`. */
async function fetchRuns(token, sinceIso) {
  const since = new Date(Date.parse(sinceIso) - 2 * MIN).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?created=%3E%3D${since}&per_page=50`, {
    headers: ghHeaders(token), signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Laufliste HTTP ${r.status}`);
  const runs = (await r.json()).workflow_runs ?? [];
  for (const run of runs) {
    if (!isWatchRun(run) || run.status !== 'completed' || run.conclusion !== 'success') continue;
    const j = await fetch(`https://api.github.com/repos/${REPO}/actions/runs/${run.id}/jobs?per_page=20`, {
      headers: ghHeaders(token), signal: AbortSignal.timeout(20_000),
    });
    if (!j.ok) throw new Error(`Jobs von Lauf ${run.id} HTTP ${j.status}`);
    const st = ((await j.json()).jobs ?? []).flatMap(x => x.steps ?? []).find(x => x.name === WATCH_ACK_STEP);
    run.ack = st ? st.conclusion : 'missing';
  }
  return runs;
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
      patch: setMeta.meta ? livePatchSignal(setMeta.meta, now) : null,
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
  console.log(`Patch ${current.patch ?? 'unbekannt'} (UTC|Sammeltag) · Riot-Version ${current.build ?? 'unbekannt'}${buildAt ? ` (${buildAt})` : ''} · Data Dragon ${current.ddragon ?? 'unbekannt'} · MetaTFT ${current.metatft ?? 'unbekannt'} · tft-set.json aus ${metaFrom ?? '—'}`);
  for (const [base, d] of Object.entries(detail)) console.log(`  Notes ${base}: ${d}`);

  const state = readState(STATE_FILE, m => console.warn(m));
  // Laeufe der letzten 3 h (und seit dem offenen Anstoss): fuer die Quittung und um nicht
  // anzustossen, solange die Patch-Erkennung laeuft oder wartet — ein neuer Lauf wuerde
  // einen wartenden (z. B. den Tageslauf 02:17) in der concurrency-Gruppe verdraengen.
  // Laufliste nicht lesbar: weder quittieren noch anstossen (step mit runs = null).
  let runs = [];
  if (token) {
    const from = Math.min(now.getTime() - STUCK_MIN * MIN, state.pending ? Date.parse(state.pending.dispatchedAt) : Infinity);
    try { runs = await fetchRuns(token, new Date(from).toISOString()); } catch (e) { console.warn(mask(`  Laufliste unbekannt — ${e.message}`)); runs = null; }
  }
  const busy = runs === null || runs.some(x => x.status !== 'completed');
  const r = step({ state, current, runs, now, busy });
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

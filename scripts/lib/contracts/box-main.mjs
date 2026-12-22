// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten box-main und unit-drift (Stand der Box gegen das Projekt).
// Importiert nie contracts.mjs (kein Ring).

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadToken } from '../gh-workflow-dispatch.mjs';
import { isOnBox, REPO_ROOT } from './core.mjs';
import { ghHttpProblem } from './gh-workflow.mjs';

// ---------------------------------------------------------------- Box-Stand

/**
 * Vertrag box-main: laeuft auf der Box der Code von main? Ein Deploy, der
 * scheitert oder nie angestossen wird, faellt sonst erst auf, wenn ein Fix
 * "live" ist und nichts bewirkt.
 *
 * Bot-Commits (pro-teams.json, metatft-Dateien) loesen bewusst keinen Deploy
 * aus (Pfadfilter in deploy-hetzner.yml), die Box steht dann zu Recht hinter
 * main. Gezaehlt werden deshalb nur Dateien in den Deploy-Pfaden; die Liste
 * kommt aus dem Workflow selbst, damit sie nicht auseinanderlaeuft.
 * Nur Warnung; GitHub nicht erreichbar = unbekannt.
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** `paths:`-Liste des push-Ausloesers aus dem Workflow-Text. */
export function deployPathsFrom(yamlText) {
  const lines = String(yamlText).split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*paths:\s*$/.test(l));
  if (at < 0) return [];
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const m = /^\s*-\s*(['"]?)(.+?)\1\s*(#.*)?$/.exec(l);
    if (!m) break;
    out.push(m[2]);
  }
  return out;
}

/** GitHub-Semantik: spaeteres `!muster` nimmt wieder heraus. */
export function inDeployPaths(file, patterns) {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (globToRegExp(p.slice(1)).test(file)) hit = false; }
    else if (globToRegExp(p).test(file)) hit = true;
  }
  return hit;
}

/**
 * Reine Auswertung (ohne Netz, testbar).
 * compare: Antwort von GET /repos/{repo}/compare/{boxHead}...main
 *          (oder { notFound: true }); dirty: lokale Aenderungen auf der Box.
 */
export function evaluateBoxMain({ compare, dirty = false, deployPaths = [], now = Date.now(), graceHours = 2 }) {
  const warn = (detail) => ({ status: 'warn', detail });
  const ok = (detail) => ({ status: 'ok', detail });
  if (dirty) return warn('Arbeitsbaum der Box hat lokale Aenderungen an versionierten Dateien — Box-Stand weicht von main ab');
  if (compare?.notFound) return warn('Box-Stand ist auf GitHub unbekannt (Commit nur auf der Box, oder der Schluessel sieht das private Projekt nicht)');
  const ahead = Number(compare?.ahead_by) || 0;
  const behind = Number(compare?.behind_by) || 0;
  if (behind > 0) return warn(`Box hat ${behind} Commit(s), die nicht auf main liegen`);
  if (ahead === 0) return ok('Box-Stand = main');

  const files = compare.files ?? [];
  const commits = compare.commits ?? [];
  // GitHub kuerzt bei 300 Dateien / 250 Commits — dann lieber warnen als raten.
  const truncated = files.length >= 300 || commits.length < ahead;
  const relevant = deployPaths.length
    ? files.filter((f) => inDeployPaths(f.filename, deployPaths)
      || (f.previous_filename && inDeployPaths(f.previous_filename, deployPaths)))
    : files;
  if (!relevant.length && !truncated) {
    return ok(`Box ${ahead} Commit(s) hinter main, keiner davon in den Deploy-Pfaden (wird bewusst nicht ausgerollt)`);
  }
  // Ohne Zuordnung Datei -> Commit zaehlt der juengste Commit: ist er frisch,
  // laeuft der Deploy vermutlich noch. Ein haengender Deploy faellt dann einen
  // Lauf spaeter auf.
  const times = commits.map((x) => Date.parse(x?.commit?.committer?.date ?? x?.commit?.author?.date)).filter(Number.isFinite);
  const ageH = times.length ? (now - Math.max(...times)) / 3_600_000 : null;
  if (ageH != null && ageH < graceHours) {
    return ok(`Box ${ahead} Commit(s) hinter main, juengster erst vor ${Math.round(ageH * 60)} min — Deploy vermutlich unterwegs`);
  }
  const age = ageH == null ? 'unbekannt' : `vor ${Math.round(ageH)} h`;
  return warn(`Box-Stand liegt hinter main: ${ahead} Commit(s), davon ${relevant.length} Datei(en) in den Deploy-Pfaden`
    + `${truncated ? ' (Liste von GitHub gekuerzt)' : ''}, juengster Commit ${age} — Deploy gescheitert oder nicht angestossen`);
}

// --- Dienst-Dateien Server = Projekt (unit-drift, 10.12.2026) --------------
// Bewertung und Begruendung in scripts/lib/unit-drift.mjs; hier nur Lesen.
// Vergleichsbasis ist der Box-Checkout (deploy-hetzner.yml zieht infra/hetzner
// seit 10.12. mit). Karenz: rot erst, wenn dieselbe Abweichung schon im letzten
// Dienstlauf da war — gemerkt in c.stateFile, geschrieben nur mit --out.
export async function checkUnitDrift(c, r, ctx = {}) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box prüfbar');
  const ud = await import('../unit-drift.mjs');
  const dir = resolve(REPO_ROOT, 'infra', 'hetzner');
  const repoFiles = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  const units = repoFiles.filter((f) => ud.UNIT_FILE.test(f));
  if (units.length < 10) return r('error', `nur ${units.length} Units im Repo-Checkout — unvollstaendig?`);

  if (c.check === 'zustand') {
    const out = execFileSync('systemctl', ['show', ...units, '-p', 'Id', '-p', 'LoadState', '-p', 'UnitFileState', '-p', 'DropInPaths', '-p', 'NeedDaemonReload'], {
      encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const show = ud.parseShow(out);
    const res = ud.evaluateState({
      boxOnly: readdirSync(ud.UNIT_DIR).filter((f) => ud.BOX_UNIT.test(f) && !units.includes(f)),
      timersOff: ud.timersOff(show, units.filter((u) => u.endsWith('.timer')), c.disabledOk || []),
      dropIns: units.filter((u) => (show.get(u)?.DropInPaths || '').trim()),
      needReload: units.filter((u) => show.get(u)?.NeedDaemonReload === 'yes'),
    });
    return r(res.status, res.detail);
  }

  if (c.check !== 'dateien') return r('error', `unbekannter check "${c.check}"`);
  const pairs = [
    ...units.map((f) => ({ name: f, repo: f, dst: join(ud.UNIT_DIR, f) })),
    // Skripte streng: ein # kann dort Inhalt eines Heredocs sein.
    ...repoFiles.filter((f) => ud.HELPER_FILE.test(f)).map((f) => ({ name: f, repo: f, dst: join(ud.HELPER_DIR, f), strict: true })),
    ...ud.sysfilesFrom(readFileSync(join(dir, 'apply-units.sh'), 'utf8')).map((s) => ({ name: s.repo, ...s })),
    ...(c.files || []).map((s) => ({ name: s.repo, ...s })),
  ];
  const readBox = (dst) => {
    let st;
    try { st = lstatSync(dst); } catch { return { kind: 'missing' }; }
    if (st.isSymbolicLink()) {
      const target = readlinkSync(dst);
      return target === '/dev/null' ? { kind: 'masked' } : { kind: 'link', target };
    }
    return { kind: 'file', text: readFileSync(dst, 'utf8') };
  };
  const items = pairs.map((p) => {
    const repoText = readFileSync(join(dir, p.repo), 'utf8');
    const box = readBox(p.dst);
    let result = ud.compareFile({ repoText, box });
    if (p.strict && result === 'comments') result = 'differs';
    return { name: p.name, result, key: ud.driftKey({ name: p.name, repoText, box }) };
  });

  let seen = new Set();
  try {
    if (c.stateFile && existsSync(c.stateFile)) seen = new Set(JSON.parse(readFileSync(c.stateFile, 'utf8')).keys || []);
  } catch { /* kaputt = leer: mehr Karenz, nie falsches Rot */ }
  const res = ud.evaluateFiles(items, seen);
  if (ctx.writeState && c.stateFile) {
    const tmp = `${c.stateFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ at: new Date().toISOString(), keys: res.keys })}\n`);
    renameSync(tmp, c.stateFile);
  }
  return r(res.status, res.detail);
}

export async function checkBoxMain(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  if (!c.repo) return r('error', 'Vertrag ohne repo');
  const git = (...a) => execFileSync('git', ['-C', REPO_ROOT, '--no-optional-locks', ...a], {
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const head = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';

  const token = loadToken();
  if (!token) return r('warn', 'GitHub-Schluessel fehlt (GH_TOKEN) — Box-Stand unbekannt');
  let compare;
  try {
    const res = await fetch(`https://api.github.com/repos/${c.repo}/compare/${head}...${c.branch ?? 'main'}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'metastats-contracts', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) compare = { notFound: true };
    else if (!res.ok) return r(...ghHttpProblem(res, 'warn'));
    else compare = await res.json();
  } catch (e) {
    return r('skipped', `GitHub nicht erreichbar (${e.name}) — Box-Stand unbekannt`);
  }

  let deployPaths = [];
  try {
    deployPaths = deployPathsFrom(readFileSync(resolve(REPO_ROOT, '.github', 'workflows', 'deploy-hetzner.yml'), 'utf8'));
  } catch { /* leer = jede Datei zaehlt, also eher warnen als schweigen */ }
  const v = evaluateBoxMain({ compare, dirty, deployPaths, now: Date.now(), graceHours: c.graceHours ?? 2 });
  return r(v.status, v.detail);
}

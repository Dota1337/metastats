// Anstoss eines GitHub-Workflows von der Box (workflow_dispatch) und der
// Schluessel dafuer. Gemeinsam fuer gh-dispatch-due.mjs (Zeitplaene),
// health-monitor.mjs und vercel-build-check.mjs (Meldungen).
import { existsSync, readFileSync } from 'node:fs';

export const REPO = 'Dota1337/metastats';
// Laeufe von tft-bpatch-detect.yml, die der Patch-Waechter (scripts/tft-patch-watch.mjs)
// anstoesst, heissen „Patch-Waechter: …“ (run-name). Sie ersetzen keinen Termin-Lauf:
// gh-dispatch-due und das Gate des Workflows zaehlen sie nicht als „schon gelaufen“.
export const WATCH_RUN_TITLE = 'Patch-Waechter';
// Letzter Schritt eines solchen Laufs; gruen nur, wenn Riots Notes lesbar waren. Ohne ihn
// (uebersprungen) gilt der Anstoss als nicht erledigt — ohne roten Lauf und ohne Fehler-Mail.
export const WATCH_ACK_STEP = 'Waechter-Quittung';
export const isWatchRun = run => String(run?.display_title ?? run?.displayTitle ?? '').startsWith(WATCH_RUN_TITLE);

// Schluessel: GH_DISPATCH_TOKEN (eigener, Actions: write) vor GH_TOKEN; ohne
// Umgebung aus der Env-Datei der Box gelesen, damit die cron-Zeile nichts
// sourcen muss. Der Wert wird nie ausgegeben.
export function loadToken(env = process.env) {
  const fromEnv = env.GH_DISPATCH_TOKEN || env.GH_TOKEN;
  if (fromEnv) return fromEnv;
  const f = env.GH_DISPATCH_ENV_FILE || '/etc/metastats-crawler/env';
  if (!existsSync(f)) return null;
  const vars = {};
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) vars[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return vars.GH_DISPATCH_TOKEN || vars.GH_TOKEN || null;
}

/**
 * Stoesst `file` auf `ref` an. Wirft nie. ok nur bei 204 (GitHub hat den Lauf
 * angenommen). inputs: nur Zeichenketten/Booleans, wie im Workflow deklariert.
 * @returns {Promise<{ok:boolean, status:number, error?:string}>}
 */
export async function dispatchWorkflow({ file, inputs = {}, token, repo = REPO, ref = 'main', fetchImpl = fetch, timeoutMs = 20_000 }) {
  if (!token) return { ok: false, status: 0, error: 'kein Schluessel' };
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${file}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'metastats-box',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref, inputs }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: res.status === 204, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err?.name === 'TimeoutError' ? 'Zeitueberschreitung' : 'keine Verbindung' };
  }
}

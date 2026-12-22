// Auf welchem Rechenplatz laeuft welcher GitHub-Job? Feste Liste, geprueft von
// runner-lanes.test.mjs gegen alle Dateien in .github/workflows.
//
//   github  immer bei GitHub. Tests, Geheimnis-Suche, Server-Deploy, Patch-Erkennung
//           und die Alarme: sie muessen auch laufen, wenn die Box ausfaellt.
//   kurz    eigener Platz ms-kurz, sobald die Repo-Variable RUNNER_KURZ gesetzt ist
//   lang    eigener Platz ms-lang, sobald RUNNER_LANG gesetzt ist
//
// Ohne Variable laeuft alles bei GitHub: Rueckweg = Variable loeschen, dann
// wartende Laeufe abbrechen (sie behalten ihr altes Etikett).
// Aufbau der Plaetze: infra/hetzner/metastats-gh-runner.sh.
export const LANES = Object.freeze({
  'ci.yml': { gate: 'kurz', verify: 'github' },
  'contracts-alert.yml': { gate: 'github', alert: 'github' },
  'deploy-hetzner.yml': { deploy: 'github' },
  'failure-watch.yml': { gate: 'kurz', watch: 'kurz' },
  'health-alert.yml': { alert: 'github' },
  'metatft-comps-daily.yml': { gate: 'kurz', refresh: 'kurz' },
  'pro-teams-weekly.yml': { crawl: 'lang' },
  'secret-scan.yml': { scan: 'github' },
  'tft-bpatch-detect.yml': { gate: 'github', detect: 'github' },
  'tft-daily-crawl.yml': { prepare: 'lang', crawl: 'lang' },
  'tft-data-refresh.yml': { gate: 'kurz', refresh: 'kurz' },
  'tft-icon-mirror.yml': { gate: 'kurz', mirror: 'kurz' },
  'tft-player-cache-prewarm.yml': { gate: 'kurz', prewarm: 'lang' },
  'tft-pro-crawl-weekly.yml': { crawl: 'lang' },
  'tft-spectator-probe.yml': { probe: 'kurz' },
  'tft-stats-cache-warm.yml': { gate: 'kurz', warm: 'kurz' },
  'tft-tournaments-weekly.yml': { crawl: 'lang' },
  'tft-weekly-crawl.yml': { 'crawl-and-deploy': 'lang' },
  'weekly-crawl-kr.yml': { 'crawl-and-deploy': 'lang' },
  'weekly-crawl.yml': { 'crawl-and-deploy': 'lang' },
});

export const RUNS_ON = Object.freeze({
  github: 'ubuntu-latest',
  kurz: "${{ vars.RUNNER_KURZ || 'ubuntu-latest' }}",
  lang: "${{ vars.RUNNER_LANG || 'ubuntu-latest' }}",
});

const MIN = 60_000;
/**
 * Ab wann ein wartender Job heisst: der Platz steht. Kurz: laengster Job dort ist
 * die Bilder-Kopie (Grenze 60 min). Lang: ein Wochenlauf darf 6 h dauern, davor
 * koennen die drei Prewarm-Regionen liegen.
 */
export const STUCK_MS = Object.freeze({ 'ms-kurz': 75 * MIN, 'ms-lang': 10 * 60 * MIN });

/** Aelteste zu lange Wartezeit je Platz: [{ label, minutes }], leer = alles gut. */
export function stuckLanes(jobs, now) {
  const worst = new Map();
  for (const j of jobs ?? []) {
    if (j?.status !== 'queued') continue;
    const label = (j.labels ?? []).find((l) => Object.hasOwn(STUCK_MS, l));
    const since = Date.parse(j.created_at ?? j.started_at);
    if (!label || !Number.isFinite(since) || now - since <= STUCK_MS[label]) continue;
    worst.set(label, Math.max(worst.get(label) ?? 0, Math.round((now - since) / MIN)));
  }
  return [...worst].map(([label, minutes]) => ({ label, minutes }));
}

/**
 * Wartende Jobs lesen. Ein Lauf, dessen erster Job schon fertig ist, steht je
 * nach Fall auf queued oder in_progress, deshalb beide. Wirft bei jedem Fehler.
 */
export async function fetchOpenJobs({ repo, token, fetchImpl = fetch, timeoutMs = 10_000 }) {
  const get = async (path) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'metastats-box', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`GitHub antwortet HTTP ${res.status}`);
    return res.json();
  };
  const lists = await Promise.all(['queued', 'in_progress'].map((s) => get(`runs?status=${s}&per_page=50`)));
  const ids = new Set(lists.flatMap((l) => l.workflow_runs ?? []).map((r) => r.id));
  const jobs = await Promise.all([...ids].map((id) => get(`runs/${id}/jobs?per_page=50`)));
  return jobs.flatMap((x) => x.jobs ?? []);
}

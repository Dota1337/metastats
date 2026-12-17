// Riots Versionsliste fuer TFT (die Liste, aus der sich der Riot-Client neue
// Spielversionen holt). Oeffentlich, ohne Schluessel, 30 s zwischengespeichert.
// Jede neue Spielversion steht dort mit Zeitpunkt — auch eine, die Riot nirgends
// ankuendigt (gemessen 17.12.2026: rls-19.2.0 6161465 am 16.12. 04:57 UTC, weder
// Notes-Abschnitt noch MetaTFT-Buchstabe). Data Dragon kennt keine Zwischenstaende
// (0 Versionen ungleich x.y.1 seit 2021), Match-V1 `game_version` ist seit Set 18
// „?.?.?.?“ — diese Liste ist das einzige Riot-Signal fuer einen neuen Stand.
//
// Was sich geaendert hat, steht hier NICHT. Eine neue Version ohne Notes-Abschnitt
// wird nur gemeldet (detect-tft-bpatches.mjs); Werte kommen weiter aus Riots Notes.

export const SIEVE_URL = (region = 'EUW1') =>
  `https://sieve.services.riotcdn.net/api/v1/products/teamfighttactics/version-sets/live-${region}?q[artifact_type_id]=client&q[platform]=windows`;

/** Antwort der Versionsliste → [{ base, version, change, createdAt }], aelteste zuerst. */
export function parseRiotBuilds(json) {
  const out = [];
  for (const r of Array.isArray(json?.releases) ? json.releases : []) {
    const rel = r?.release;
    const stream = rel?.labels?.Stream?.values?.[0];
    const change = rel?.labels?.Change?.values?.[0];
    const m = typeof stream === 'string' && stream.match(/^rls-(\d+)\.(\d+)\.\d+$/);
    if (!m || !/^\d+$/.test(String(change ?? '')) || !Number.isFinite(Date.parse(rel?.created_at))) continue;
    out.push({
      base: `${m[1]}.${m[2]}`,
      version: `${m[1]}.${m[2]}.${stream.split('.').at(-1)}.${change}`,
      change: Number(change),
      createdAt: new Date(Date.parse(rel.created_at)).toISOString(),
    });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.change - b.change);
}

/** Neueste Version (nach Zeitpunkt) oder null. */
export const latestBuild = builds => (builds.length ? builds.at(-1) : null);

export async function fetchRiotBuilds({ fetchImpl = fetch, region = 'EUW1', timeoutMs = 20_000 } = {}) {
  const r = await fetchImpl(SIEVE_URL(region), {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; metastats-bot)' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`Riot-Versionsliste HTTP ${r.status}`);
  const builds = parseRiotBuilds(await r.json());
  if (!builds.length) throw new Error('Riot-Versionsliste ohne lesbare Versionen — Aufbau geaendert?');
  return builds;
}

const DAY_MS = 86_400_000;
const dayOf = iso => iso.slice(0, 10);
const daysBetween = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/**
 * Versionen der Basis `base`, die seit mindestens `minAgeH` Stunden live stehen und
 * fuer die es keine Ankuendigung gibt. Nur Versionen ab dem Tag nach dem Go-Live
 * (davor: Vorab-Download und Go-Live-Version selbst). Angekuendigt heisst: Riots
 * Notes haben einen Mid-Patch-Abschnitt (jede Kategorie, auch Fehlerbehebungen)
 * hoechstens einen Tag neben der Version, oder MetaTFT meldet einen B-Buchstaben
 * dieser Basis mit Start hoechstens 36 h neben der Version. Gemeldet wird nur im
 * Fenster [minAgeH, maxAgeH), damit eine Version nicht wochenlang jeden Lauf rot macht.
 *
 * @param updates  parseMidpatch-Ergebnis der Basis ([{ day: 'YYYY-MM-DD' }])
 * @param mt       MetaTFT { patch, b_patch_version, start } oder null
 */
export function unannouncedBuilds({ builds, base, goLive, updates = [], mt = null, now, minAgeH = 24, maxAgeH = 72 }) {
  if (!base || !goLive) return [];
  const nowMs = Date.parse(now instanceof Date ? now.toISOString() : now);
  const firstDay = new Date(Date.parse(goLive) + DAY_MS).toISOString().slice(0, 10);
  return builds.filter(b => {
    if (b.base !== base || dayOf(b.createdAt) < firstDay) return false;
    const ageH = (nowMs - Date.parse(b.createdAt)) / 3_600_000;
    if (!(ageH >= minAgeH && ageH < maxAgeH)) return false;
    if (updates.some(u => /^\d{4}-\d{2}-\d{2}$/.test(u?.day ?? '') && daysBetween(u.day, dayOf(b.createdAt)) <= 1)) return false;
    const mtB = mt && mt.patch === base && String(mt.b_patch_version ?? '').trim() && Number.isFinite(Date.parse(mt.start));
    if (mtB && daysBetween(mt.start, b.createdAt) <= 1.5) return false;
    return true;
  });
}

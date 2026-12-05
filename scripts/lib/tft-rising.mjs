// Aufsteiger-Logik (/tft/rising), 1:1 nach MetaTFTs /rising.
//
// Gemeinsam genutzt vom Sammler (scripts/collect-tft-ladder.mjs, holt fuer die
// Kandidaten fehlende Partien nach) und vom Box-Endpunkt /rising
// (scripts/refresh-api-server.mjs). Eine Stelle, damit beide dieselben
// Spieler meinen.
//
// Wertungsskala (MetaTFT): Smaragd IV = 2000, jede Division +100, Diamant IV
// = 2400, Master/Grandmaster/Challenger = 2800 + LP. Innerhalb einer Division
// kommen die LP dazu.
// Sortierung: Zuwachs × (Endwert − 400). Wer auf hoeherem Niveau gleich viel
// gewinnt, steht weiter oben.
// Spielstil: Anteil der meistgespielten Comp > 0,65 One-Trick, > 0,4
// Standard-Comp, sonst Flexibel.

//
// Rueckfall am Set-Start (05.12.2026, User: „wenn es keine Spieler mit D2+
// gibt, die höchsten 500 Spieler jeder Region"): Hat eine Region am Endtag
// weniger als 20 Master+, zaehlen dort statt Master+ die besten 500 der Region.
// Der Sammler speichert dafuer ganze Divisionen bis mindestens Platz 2.500 —
// sonst haette genau der schnellste Aufsteiger keinen Vortagesstand.
// „Alle Regionen" entscheidet global: erst Master+ ueberall, nur wenn das
// weniger als 20 Aufsteiger ergibt, ueberall die besten 500. Sonst schluege ein
// Platin-Aufsteiger eines kleinen Servers die Master-Aufsteiger aus kr.

export const LADDER_TIERS = ['CHALLENGER', 'GRANDMASTER', 'MASTER', 'DIAMOND', 'EMERALD'];
export const APEX = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
export const RISING_DAYS = [1, 3, 5];
export const RISING_LIMIT = 20;
/** Unter so vielen Master+ am Endtag gilt in einer Region der Rueckfall. */
export const RISING_FALLBACK_MIN_APEX = RISING_LIMIT;
/** Im Rueckfall zaehlen die besten so vielen Spieler der Region (Gleichstand zaehlt mit). */
export const RISING_FALLBACK_TOP = 500;
/** So viele Spieler speichert der Sammler im Rueckfall mindestens (ganze Divisionen). */
export const RISING_FALLBACK_STORE = 2500;

// Leiterpunkte wie app/lib/tft-rank-score.mjs (tft-rank-score.test.mjs prueft
// den Gleichlauf): je Stufe 400, je Division 100, Apex auf dem Master-Sockel.
export const RATING_BASE = {
  IRON: 0, BRONZE: 400, SILVER: 800, GOLD: 1200, PLATINUM: 1600, EMERALD: 2000, DIAMOND: 2400,
  MASTER: 2800, GRANDMASTER: 2800, CHALLENGER: 2800,
};
export const RATING_DIV = { IV: 0, III: 100, II: 200, I: 300 };

// Dieselbe Formel als SQL-Ausdruck, fuer ein Tabellen-Alias `a`.
export function ratingSql(a) {
  const base = Object.entries(RATING_BASE).map(([t, v]) => `WHEN '${t}' THEN ${v}`).join(' ');
  const div = Object.entries(RATING_DIV).map(([d, v]) => `WHEN '${d}' THEN ${v}`).join(' ');
  return `(CASE ${a}.tier ${base} ELSE NULL END
    + CASE WHEN ${a}.tier IN ('MASTER','GRANDMASTER','CHALLENGER') THEN 0
           ELSE CASE ${a}.rank ${div} ELSE 0 END END
    + ${a}.lp)`;
}

// Vorgerechnete Liste fuer „alle Regionen" (tft_rising_cache, 0106). Der
// Sammler schreibt sie jede Nacht neu; faellt ein Lauf aus, gilt die alte noch
// bis 36 h, danach rechnet der Endpunkt wieder live.
export const RISING_CACHE_MAX_AGE_MS = 36 * 3600_000;

/**
 * Darf die gespeicherte Zeile ausgeliefert werden?
 * @param {{ set_number: number, payload: any, built_at: Date|string } | undefined} row
 */
export function risingCacheUsable(row, { setNumber, now = Date.now(), maxAgeMs = RISING_CACHE_MAX_AGE_MS }) {
  if (!row || !row.payload?.hasData) return false;
  if (Number(row.set_number) !== Number(setNumber)) return false;
  const built = new Date(row.built_at).getTime();
  if (!Number.isFinite(built)) return false;
  return now - built <= maxAgeMs && built <= now + 60_000;
}

export function playstyleOf(share) {
  if (share == null) return null;
  if (share > 0.65) return 'oneTrick';
  if (share > 0.4) return 'default';
  return 'flexible';
}

/**
 * Hat eine Region am Endtag weniger als `minApex` Master+? Dann gilt dort der
 * Rueckfall auf die besten 500 ('top'), sonst wie immer Master+ ('apex').
 * Dieselbe Zahl, nach der der Sammler entscheidet: die Master+-Zeilen des
 * Endtags sind genau die an dem Tag geladenen Apex-Listen.
 *
 * @param {import('pg').Pool} pool
 * @param {{ setNumber: number, region: string, minApex?: number }} opts
 * @returns {Promise<'apex'|'top'>}
 */
export async function risingRegionMode(pool, { setNumber, region, minApex = RISING_FALLBACK_MIN_APEX }) {
  const { rows: [r] } = await pool.query(
    `WITH e AS (SELECT max(day) AS end_day FROM tft_ladder_daily WHERE set_number = $1 AND region = $2)
     SELECT e.end_day,
            (SELECT count(*)::int FROM tft_ladder_daily l
              WHERE l.set_number = $1 AND l.region = $2 AND l.day = e.end_day
                AND l.tier IN ('MASTER','GRANDMASTER','CHALLENGER')) AS apex
       FROM e`,
    [setNumber, region],
  );
  if (!r?.end_day) return 'apex';
  return Number(r.apex) < minApex ? 'top' : 'apex';
}

// Endstand-Menge je Modus. 'apex': Master+ am Endtag. 'top': die besten
// `$5` der Region am Endtag nach Wertung (rank(): Gleichstand an der Grenze
// zaehlt mit). Spalten explizit, damit beide Formen gleich aussehen.
function curSql(mode) {
  if (mode === 'top') {
    return `
    cur AS (
      SELECT t.puuid, t.region, t.day, t.tier, t.rank, t.lp, t.wins, t.losses, t.fetched_at
        FROM (
          SELECT l.puuid, l.region, l.day, l.tier, l.rank, l.lp, l.wins, l.losses, l.fetched_at,
                 rank() OVER (PARTITION BY l.region ORDER BY ${ratingSql('l')} DESC) AS rk
            FROM tft_ladder_daily l
            JOIN reg r ON r.region = l.region AND l.day = r.end_day
           WHERE l.set_number = $1 AND ${ratingSql('l')} IS NOT NULL
        ) t
       WHERE t.rk <= $5
    )`;
  }
  return `
    cur AS (
      SELECT l.puuid, l.region, l.day, l.tier, l.rank, l.lp, l.wins, l.losses, l.fetched_at
        FROM tft_ladder_daily l
        JOIN reg r ON r.region = l.region AND l.day = r.end_day
       WHERE l.set_number = $1
         AND l.tier IN ('MASTER','GRANDMASTER','CHALLENGER')
    )`;
}

/**
 * Die Aufsteiger eines Zeitraums, sortiert nach MetaTFT-Wertung.
 *
 * Endstand = die Zeile am letzten gesammelten Tag der Region (Master+ oder,
 * im Rueckfall, unter den besten 500). Starttag der Region = ihr juengster
 * gesammelter Tag <= Endtag − days; gibt es keinen (die Sammlung ist juenger
 * als der Zeitraum), ihr aeltester vor dem Endtag. Startstand = die Zeile des
 * Spielers an diesem Starttag, fehlt sie, seine erste Zeile danach — der
 * Zuwachs ist dann eher zu klein, nie ueber einen laengeren Zeitraum als
 * angezeigt (im Rueckfall wandert die Speichergrenze taeglich nach oben).
 *
 * mode: weggelassen = Einzelregion nach risingRegionMode; „alle Regionen"
 * erst 'apex', bei weniger als `limit` Treffern 'top' fuer alle.
 *
 * @param {import('pg').Pool} pool
 * @param {{ setNumber: number, days: number, region: string|null, limit: number,
 *   mode?: 'apex'|'top', top?: number }} opts
 */
export async function queryRisingCandidates(pool, { setNumber, days, region, limit, mode, top = RISING_FALLBACK_TOP }) {
  if (!mode) {
    if (region) {
      mode = await risingRegionMode(pool, { setNumber, region });
    } else {
      const apex = await queryRisingCandidates(pool, { setNumber, days, region, limit, mode: 'apex' });
      if (apex.length >= limit) return apex;
      return queryRisingCandidates(pool, { setNumber, days, region, limit, mode: 'top', top });
    }
  }
  const sql = `
    WITH reg_end AS (
      SELECT region, max(day) AS end_day
        FROM tft_ladder_daily
       WHERE set_number = $1 AND ($2::text IS NULL OR region = $2)
       GROUP BY region
    ),
    reg AS (
      SELECT e.region, e.end_day,
             COALESCE(
               (SELECT max(d.day) FROM tft_ladder_daily d
                 WHERE d.set_number = $1 AND d.region = e.region AND d.day <= e.end_day - $3::int),
               (SELECT min(d.day) FROM tft_ladder_daily d
                 WHERE d.set_number = $1 AND d.region = e.region AND d.day < e.end_day)
             ) AS start_day
        FROM reg_end e
    ),
    ${curSql(mode)},
    prev AS (
      SELECT DISTINCT ON (c.puuid, c.region)
             c.puuid, c.region, p.day, p.tier, p.rank, p.lp, p.wins, p.losses, p.fetched_at
        FROM cur c
        JOIN reg r ON r.region = c.region
        JOIN tft_ladder_daily p
          ON p.puuid = c.puuid AND p.region = c.region AND p.set_number = $1
         AND p.day >= r.start_day AND p.day < r.end_day
       ORDER BY c.puuid, c.region, p.day ASC
    ),
    scored AS (
      SELECT c.puuid, c.region, c.day AS end_day, p.day AS start_day,
             c.tier AS end_tier, c.rank AS end_rank, c.lp AS end_lp,
             p.tier AS start_tier, p.rank AS start_rank, p.lp AS start_lp,
             (c.wins + c.losses) - (p.wins + p.losses) AS games,
             p.fetched_at AS start_at, c.fetched_at AS end_at,
             ${ratingSql('c')} AS r_end,
             ${ratingSql('p')} AS r_start
        FROM cur c
        JOIN prev p ON p.puuid = c.puuid AND p.region = c.region
    )
    SELECT *,
           (r_end - r_start) AS lp_change,
           -- greatest(…, 1): unter Bronze IV waere der Faktor <= 0 und mehr
           -- Zuwachs saehe schlechter aus (nur im Rueckfall kleiner Regionen).
           ((r_end - r_start)::bigint * greatest(r_end - 400, 1)::bigint) AS score
      FROM scored
     WHERE r_start IS NOT NULL
       AND r_end > r_start
       AND games > 0
     ORDER BY score DESC, puuid
     LIMIT $4
  `;
  const params = [setNumber, region, days, limit];
  if (mode === 'top') params.push(top);
  const { rows } = await pool.query(sql, params);
  return rows.map(r => ({
    puuid: r.puuid,
    region: r.region,
    startDay: r.start_day,
    endDay: r.end_day,
    before: { tier: r.start_tier, rank: APEX.includes(r.start_tier) ? null : r.start_rank, lp: Number(r.start_lp) },
    after: { tier: r.end_tier, rank: APEX.includes(r.end_tier) ? null : r.end_rank, lp: Number(r.end_lp) },
    lpChange: Number(r.lp_change),
    games: Number(r.games),
    startAt: new Date(r.start_at),
    endAt: new Date(r.end_at),
  }));
}

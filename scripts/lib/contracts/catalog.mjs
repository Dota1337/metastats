// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten comp-catalog-days und comp-coverage.
// Importiert nie contracts.mjs (kein Ring).

import { catalogCollectOn, catalogDayRule, catalogFassung } from '../comp-catalog-day.mjs';
import { patchFamily } from '../comp-catalog-store.mjs';
import { readCurrentSet } from './core.mjs';
import { supaCount, supaGet, supaMaxDate } from './supabase.mjs';

/**
 * Vertrag comp-catalog-days (Comp-Katalog Phase 3, Migration 0102): ist ein
 * Crawl-Tag ein Katalog-Tag, muessen alle Regionen des Tages markiert
 * sein (crawl_meta.catalog_id) und ihre Comp-Zeilen Perfekt-Zaehler tragen.
 * Eine unmarkierte Region (klassischer Wiederholungslauf) faellt aus jedem
 * Katalog-Vergleich zum Vorpatch heraus (p_assign) → rot seit 09.12.2026
 * (vorher gelb; der Tag verschwand so still aus Rising). Eine markierte
 * Region ohne einen einzigen Perfekt-Zaehler heisst: der Sammler bewertet
 * nichts, der Schalter „Perfekt getroffen“ verschwindet → rot. Ohne
 * Katalog-Tag (Schalter aus, Anlauf des ersten Patches eines Sets) gruen — ausser
 * der Schalter gilt fuer den Patch des Tages und es gaebe einen Katalog
 * (`expected`, catalogDayRule): dann ist der Start ausgeblieben → rot.
 *
 * @param {{ day: string|null, metaRows: {region: string, catalog_id: unknown}[],
 *   perfectByRegion: Map<string, number>,
 *   expected?: { patch: string, priorDays: number } | null }} o
 * @returns {{ status: 'ok'|'warn'|'broken'|'skipped', detail: string }}
 */
export function evaluateCompCatalogDays({ day, metaRows, perfectByRegion, expected = null, fassung = null }) {
  if (!day) return { status: 'skipped', detail: 'kein Crawl-Tag im laufenden Set' };
  // crawl_meta hat je Region×Tag eine Zeile je Rang; die Datenbank wertet
  // bool_or aus (get_tft_comp_marked_days), hier genauso.
  const markedOf = new Map();
  for (const m of metaRows) markedOf.set(m.region, (markedOf.get(m.region) ?? false) || m.catalog_id != null);
  const marked = [...markedOf].filter(([, v]) => v).map(([k]) => k).sort();
  const unmarked = [...markedOf].filter(([, v]) => !v).map(([k]) => k).sort();
  if (marked.length === 0 && expected) {
    return { status: 'broken', detail: `${day}: Katalog-Tag erwartet (Patch ${expected.patch}, ${expected.priorDays} fruehere Tage, Schalter an), aber alle ${unmarked.length} Regionen klassisch gezaehlt — Journal metastats-daily-crawl auf [comp-catalog] pruefen` };
  }
  if (marked.length === 0) return { status: 'ok', detail: `${day}: noch kein Katalog-Tag (${unmarked.length} Regionen klassisch gezaehlt)` };
  const noPerfect = marked.filter(rg => !((perfectByRegion.get(rg) ?? 0) > 0));
  if (noPerfect.length > 0) {
    return { status: 'broken', detail: `${day} Katalog-Tag, aber ohne Perfekt-Zaehler: ${noPerfect.join(', ')}` };
  }
  // Gemischter Tag (User 09.12.2026: rot statt gelb): die klassisch gezaehlten
  // Regionen verlieren ~10 % ihrer Bretter, und Rising/Vorpatch-Vergleich
  // nehmen den Tag gar nicht (mode 'none'). Nachzaehlen: recount-comp-day.mjs.
  if (unmarked.length > 0) {
    return { status: 'broken', detail: `${day} gemischt gezaehlt, klassisch: ${unmarked.join(', ')} — mit scripts/recount-comp-day.mjs nachzaehlen` };
  }
  // Ein Tag, ein Katalog (logic-flow-critic 12.12.2026): ein halb nachgezaehlter
  // Tag (z. B. Fassung 1 → 2) waere sonst gruen. Seit 01.11.2026 kam das nie vor.
  const ids = [...new Set(metaRows.filter(m => m.catalog_id != null).map(m => String(m.catalog_id)))].sort();
  if (ids.length > 1) {
    return { status: 'broken', detail: `${day} mit ${ids.length} Katalogen gezaehlt (${ids.join(', ')}) — mit scripts/recount-comp-day.mjs nachzaehlen` };
  }
  // Andere Fassung als der Sammler (COMP_CATALOG_FASSUNG, Plan P3): nach dem
  // Umschalten nicht nachgezaehlt — die Seite liest den Tag in der alten Fassung.
  // Gelb, weil der Tag in sich stimmig ist. rules_version fehlt = Fassung 1.
  if (fassung != null) {
    const other = [...new Set(metaRows.filter(m => m.catalog_id != null).map(m => Number(m.rules_version ?? 1)))]
      .filter(v => v !== fassung).sort();
    if (other.length > 0) {
      return { status: 'warn', detail: `${day} mit Katalog-Fassung ${other.join('/')} gezaehlt, der Sammler steht auf Fassung ${fassung} — mit scripts/recount-comp-day.mjs nachzaehlen` };
    }
  }
  return { status: 'ok', detail: `${day} Katalog-Tag: ${marked.length} Regionen markiert, Perfekt-Zaehler in allen` };
}

/**
 * Mehrere Tage (die letzten `lookbackDays`, Vorfall 09.12.2026: geprueft wurde
 * nur der neueste Tag, ein gemischter Vortag blieb unbemerkt). Schlechtester
 * Stand gewinnt; im Text nur die Tage, die nicht gruen sind (sonst der neueste).
 * @param {{ day: string, metaRows: object[], perfectByRegion: Map<string, number>, expected?: object|null }[]} days
 */
export function evaluateCompCatalogWindow(days) {
  if (!days.length) return { status: 'skipped', detail: 'kein Crawl-Tag im laufenden Set' };
  const rank = { ok: 0, skipped: 0, warn: 1, broken: 2 };
  const res = days.map(d => evaluateCompCatalogDays(d));
  const worst = res.reduce((a, b) => (rank[b.status] > rank[a.status] ? b : a));
  if (worst.status === 'ok' || worst.status === 'skipped') return res[0];
  return { status: worst.status, detail: res.filter(x => x.status === 'warn' || x.status === 'broken').map(x => x.detail).join(' | ') };
}

export async function checkCompCatalogDays(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (c.backend !== 'supabase') return r('error', 'comp-catalog-days prueft nur Supabase');
  const newest = await supaMaxDate('tft_daily_crawl_meta', 'day', `&set_number=eq.${set}`);
  if (!newest) return r('skipped', 'kein Crawl-Tag im laufenden Set');
  // Die letzten N Tage aus einer Abfrage (Tag × Region × Rang ≈ 150 Zeilen je Tag).
  const lookback = Math.max(1, Number(c.lookbackDays ?? 3));
  const from = new Date(Date.parse(`${newest}T00:00:00Z`) - (lookback - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = (await (await supaGet(
    `tft_daily_crawl_meta?select=day,region,catalog_id,patch,tft_comp_catalog(rules_version)&set_number=eq.${set}&day=gte.${from}&day=lte.${newest}&limit=5000`,
  )).json()).map(({ tft_comp_catalog: cat, ...m }) => ({ ...m, rules_version: cat?.rules_version ?? null }));
  // Fassung nur pruefen, wo die Env des Sammlers anliegt (einer der
  // Katalog-Schalter gesetzt; die Box setzt COMP_CATALOG_COLLECT_FROM_PATCH) —
  // anderswo hiesse eine fehlende Env „Fassung 1“.
  const collectorEnv = process.env.COMP_CATALOG_COLLECT != null || process.env.COMP_CATALOG_COLLECT_FROM_PATCH != null;
  const fassung = collectorEnv ? catalogFassung(process.env).rulesVersion : null;
  const byDay = new Map();
  for (const m of rows) {
    const d = String(m.day).slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(m);
  }
  const days = [];
  for (const day of [...byDay.keys()].sort().reverse()) {
    const metaRows = byDay.get(day);
    const marked = [...new Set(metaRows.filter(m => m.catalog_id != null).map(m => m.region))];
    const perfectByRegion = new Map();
    // Perfekt-Zaehler nur fuer den neuesten Tag (15 Abfragen statt 45); die
    // Zaehlart prueft jeder Tag.
    if (day === newest) {
      for (const rg of marked) {
        if (!/^[a-z0-9]+$/.test(rg)) throw new Error(`Region ungueltig: ${JSON.stringify(rg)}`);
        perfectByRegion.set(rg, await supaCount('tft_daily_comp_stats',
          `&set_number=eq.${set}&day=eq.${day}&region=eq.${rg}&perfect_games=not.is.null`));
      }
    } else {
      for (const rg of marked) perfectByRegion.set(rg, 1);
    }
    const expected = marked.length === 0 ? await catalogDayExpected(set, day, metaRows) : null;
    days.push({ day, metaRows, perfectByRegion, expected, fassung });
  }
  const res = evaluateCompCatalogWindow(days);
  return r(res.status, res.detail);
}

// Haette der Tag je Brett gezaehlt werden muessen? Dieselbe Regel wie der
// Treiber: Schalter (Env dieses Dienstes = Env des Sammlers) fuer den Patch des
// Tages und catalogDayRule (Anlauf vorbei oder Katalog der vorigen Patch-Familie;
// decideDay zaehlt dieselben Tage aus tft_daily_crawl_meta).
async function catalogDayExpected(set, day, metaRows) {
  const counts = new Map();
  for (const m of metaRows) if (m.patch) counts.set(m.patch, (counts.get(m.patch) ?? 0) + 1);
  const patch = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  const collect = catalogCollectOn({
    collect: process.env.COMP_CATALOG_COLLECT,
    fromPatch: process.env.COMP_CATALOG_COLLECT_FROM_PATCH,
    patch,
  });
  if (!collect.on) return null;
  const family = patchFamily(patch);
  if (!/^\d+\.\d+$/.test(family)) return null;
  // Neueste 1000 Zeilen reichen: ein Tag hat Regionen × Raenge ≈ 150 Zeilen.
  const rows = await (await supaGet(
    `tft_daily_crawl_meta?select=day,patch&set_number=eq.${set}&day=lt.${day}&patch=like.${family}*&order=day.desc&limit=1000`,
  )).json();
  const days = rows.filter(x => patchFamily(x.patch) === family).map(x => String(x.day).slice(0, 10));
  const priorDays = new Set(days).size;
  const famStart = days.reduce((a, b) => (b < a ? b : a), day);
  // Nur die Bau-Fassung des Sammlers (COMP_CATALOG_FASSUNG, dieselbe Env-Datei):
  // eine Version der anderen Fassung waere fuer den Anlauf nicht nutzbar.
  const { rulesVersion } = catalogFassung(process.env);
  const head = (await (await supaGet(
    `tft_comp_catalog?select=scope,patch,rules_version&set_number=eq.${set}&scope=eq.day&rules_version=eq.${rulesVersion}&day=lt.${famStart}&order=day.desc,catalog_id.desc&limit=1`,
  )).json())[0];
  const prev = head ? { scope: head.scope, family: head.patch, rulesVersion: head.rules_version } : null;
  return catalogDayRule({ family, priorDays, prev, rulesVersion }) === 'warmup' ? null : { patch, priorDays };
}

/**
 * Vertrag comp-coverage (User 02.12.2026: jedes Spiel zaehlt in seiner Comp): je
 * markierter Region der letzten Katalog-Tage muessen die Comp-Zeilen so viele
 * Spiele tragen wie Bretter gezaehlt wurden (± 0,5 %), und der Schnitt ueber alle
 * muss 4,50 sein — sonst faellt irgendwo etwas aus der Summe, und zwar nicht
 * zufaellig. Der Anteil unfertiger Bretter (rest_boards, 0130) zeigt, ob der
 * Katalog noch zum Patch passt: ueber `restWarnPct` gelb.
 *
 * @param {{ regions: { region: string, day: string, boards: number, games: number, sumPlacement: number, rest: number|null }[],
 *   tolPct?: number, avgTol?: number, restWarnPct?: number }} o
 * @returns {{ status: 'ok'|'warn'|'broken', detail: string }}
 */
export function evaluateCompCoverage({ regions, tolPct = 0.5, avgTol = 0.02, restWarnPct = 5 }) {
  const rows = (regions || []).filter(x => x.boards > 0);
  if (rows.length === 0) return { status: 'ok', detail: 'noch kein Katalog-Tag' };
  const sum = k => rows.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : 0);
  const boards = sum('boards');
  const games = sum('games');
  const avg = games > 0 ? sum('sumPlacement') / games : 0;
  const days = [...new Set(rows.map(x => x.day))].sort();
  const span = days.length > 1 ? `${days[0]}…${days[days.length - 1]}` : days[0];
  const head = `${span}: ${games} von ${boards} Brettern in Comps (${pct(games, boards).toFixed(2)} %), Schnitt ${avg.toFixed(3)}`;
  const off = rows.filter(x => Math.abs(pct(x.games, x.boards) - 100) > tolPct)
    .sort((a, b) => Math.abs(pct(b.games, b.boards) - 100) - Math.abs(pct(a.games, a.boards) - 100));
  if (off.length > 0) {
    return { status: 'broken', detail: `${head} — ausserhalb ${100 - tolPct}–${100 + tolPct} %: ${off.slice(0, 5).map(x => `${x.region} ${x.day} ${pct(x.games, x.boards).toFixed(2)} %`).join(', ')}${off.length > 5 ? ` (+${off.length - 5})` : ''}` };
  }
  if (Math.abs(avg - 4.5) > avgTol) return { status: 'broken', detail: `${head} — erwartet 4,50 ± ${avgTol}` };
  const known = rows.filter(x => x.rest != null);
  const restPct = known.length > 0 ? pct(known.reduce((s, x) => s + x.rest, 0), known.reduce((s, x) => s + x.boards, 0)) : null;
  if (restPct != null && restPct > restWarnPct) {
    return { status: 'warn', detail: `${head}; ${restPct.toFixed(2)} % unfertige Bretter (Grenze ${restWarnPct} %) — passt der Katalog noch zum Patch?` };
  }
  return { status: 'ok', detail: `${head}${restPct != null ? `, ${restPct.toFixed(2)} % unfertige Bretter` : ''}` };
}

export async function checkCompCoverage(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  const { supabasePgUrl, supabaseClientOptions, guardPgClient } = await import('../pg-url.mjs');
  const { default: pg } = await import('pg');
  // Grenzen auf unserer Seite (pg-url.mjs); 60 s = set local unten.
  const client = guardPgClient(new pg.Client(supabaseClientOptions({
    connectionString: supabasePgUrl(process.env),
    statementMs: 60_000,
    queryMs: 75_000,
    application_name: 'contract-comp-coverage',
  })), { label: 'comp-coverage' });
  await client.connect();
  try {
    await client.query('begin transaction read only');
    await client.query(`set local statement_timeout = '60s'`);
    // to_jsonb statt Spaltenname: rest_boards kam erst mit 0130.
    const meta = (await client.query(
      `select region, day::text as day, sum(participants)::bigint as boards, sum((to_jsonb(m)->>'rest_boards')::bigint)::bigint as rest
         from tft_daily_crawl_meta m
        where set_number = $1 and bucket <> 'pro_pool'
          and day in (select distinct day from tft_daily_crawl_meta where set_number = $1 and catalog_id is not null order by day desc limit $2)
        group by region, day
       having bool_or(catalog_id is not null)`, [set, c.days ?? 2])).rows;
    const days = [...new Set(meta.map(x => x.day))];
    const sums = days.length === 0 ? [] : (await client.query(
      `select region, day::text as day, sum(games)::bigint as games, sum(sum_placement)::bigint as sum_placement
         from tft_daily_comp_stats
        where set_number = $1 and day = any($2::date[]) and bucket <> 'pro_pool'
        group by region, day`, [set, days])).rows;
    const byKey = new Map(sums.map(x => [`${x.region}|${x.day}`, x]));
    const res = evaluateCompCoverage({
      regions: meta.map(m => {
        const s = byKey.get(`${m.region}|${m.day}`);
        return { region: m.region, day: m.day, boards: Number(m.boards), games: Number(s?.games ?? 0), sumPlacement: Number(s?.sum_placement ?? 0), rest: m.rest == null ? null : Number(m.rest) };
      }),
      tolPct: c.tolPct, avgTol: c.avgTol, restWarnPct: c.restWarnPct,
    });
    return r(res.status, res.detail);
  } finally {
    await client.query('rollback').catch(() => {});
    await client.end().catch(() => {});
  }
}

// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Pruefarten set-axis und trait-style-axis.
// Importiert nie contracts.mjs (kein Ring).

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ACTIVE_REGIONS } from '../active-regions.mjs';
import { isOnBox, readCurrentSet, REPO_ROOT } from './core.mjs';
import { hetznerPool } from './pg.mjs';
import { supaGet } from './supabase.mjs';

/**
 * PostgREST-Pfade der Set-Achsen-Pruefung (Supabase). Beide Fragen sind
 * Existenzfragen — gibt es Zeilen im aktuellen Set, gibt es Zeilen ohne Set —
 * und werden mit `limit` beantwortet statt mit count=exact. Gemessen 23.11.2026
 * auf tft_player_marketvalue_snapshots (5 Mio Zeilen): count(*) im Set 27,8 s,
 * `set_number is null` 23,2 s, beides ueber dem 20-s-Abbruch von supaGet; seit
 * 20.11. war der Vertrag deshalb nur noch „nicht pruefbar“.
 *
 * `"byRegion": true` stellt die aktiven Regionen davor. Die Indizes der Tabelle
 * beginnen mit region; ohne sie liest `is null` den ganzen Index (23,2 s), mit
 * ihr 17 ms. Zeilen inaktiver Regionen prueft der Vertrag dann nicht mehr.
 */
export function setAxisQueries(c, set) {
  const col = c.setColumn || 'set_number';
  const need = Math.max(1, c.minRows ?? 1);
  const scope = c.byRegion ? `&region=in.(${ACTIVE_REGIONS.join(',')})` : '';
  return {
    need,
    current: `${c.table}?select=${col}${scope}&${col}=eq.${set}&limit=${need}`,
    nulls: `${c.table}?select=${col}${scope}&${col}=is.null&limit=1`,
  };
}

/**
 * Neuester Katalog-Tag aus crawl_meta-Zeilen mit eingebettetem
 * tft_comp_catalog(rules_version) und seine hoechste Fassung (fehlt = 1);
 * null ohne Zeilen. Wie die Datenbank (0134): bei gleichem Tag gewinnt die hoehere.
 * @param {{ day: string, tft_comp_catalog?: { rules_version?: number|null }|null }[]} rows
 * @returns {{ day: string, fassung: number } | null}
 */
export function newestCatalogFassung(rows) {
  let head = null;
  for (const x of rows || []) {
    const day = String(x.day).slice(0, 10);
    const fassung = Number(x.tft_comp_catalog?.rules_version ?? 1) || 1;
    if (!head || day > head.day) head = { day, fassung };
    else if (day === head.day && fassung > head.fassung) head.fassung = fassung;
  }
  return head;
}

/**
 * Set-Achsen-Vertrag: traegt die Tabelle ueberhaupt eine Set-Spalte, ist sie
 * vollstaendig gefuellt, und stehen dort Zeilen des laufenden Sets?
 *
 * Warum das existiert: bis 2026-08-27 hatten tft_player_marketvalue_snapshots
 * und tft_public_comps keine Set-Spalte. Jeder Leser nahm die neueste Zeile,
 * egal aus welchem Set — auf der Spielerseite standen deshalb nach dem
 * Set-18-Start weiter die 510 Spiele aus Set 17. Kein Waechter sah das, weil
 * alle bestehenden Vertraege nur Frische und Zeilenzahl pruefen, und beides
 * war gruen.
 *
 * `minRows` bewusst klein (Existenz, nicht Menge): unmittelbar nach einem
 * Set-Start ist die neue Population noch im Aufbau. Ueber die Menge wachen die
 * Frische-Vertraege derselben Tabelle.
 */
export async function checkSetAxis(c, r) {
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (c.backend === 'hetzner' && !isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');

  // `onlyCatalogFassung1` (comp-merge/set-axis): Zusammenlegungen (0109) gibt es
  // nur zu Katalog-Fassung 1. Zaehlt der neueste Katalog-Tag des Sets mit
  // Fassung 2, fehlen sie zu Recht (Plan P3, 12.12.2026).
  if (c.onlyCatalogFassung1 && c.backend === 'supabase') {
    // Neueste Katalog-Zeilen (ein Tag ≈ 150 Zeilen), hoechste Fassung des neuesten Tags.
    const rows = await (await supaGet(
      `tft_daily_crawl_meta?select=day,tft_comp_catalog(rules_version)&set_number=eq.${set}&catalog_id=not.is.null&order=day.desc&limit=300`,
    )).json();
    const head = newestCatalogFassung(rows);
    if (head && head.fassung !== 1) {
      return r('skipped', `Set ${set} zaehlt am ${head.day} mit Katalog-Fassung ${head.fassung} — ohne Zusammenlegung`);
    }
  }

  const col = c.setColumn || 'set_number';
  const minRows = c.minRows ?? 1;
  let current, nulls;
  let exact = true;
  if (c.backend === 'supabase') {
    const q = setAxisQueries(c, set);
    current = (await (await supaGet(q.current)).json()).length;
    nulls = (await (await supaGet(q.nulls)).json()).length;
    exact = false;
  } else {
    const pool = await hetznerPool();
    const q = await pool.query(
      `select count(*) filter (where ${col} = $1)::int as cur,
              count(*) filter (where ${col} is null)::int as nul
         from ${c.table}`,
      [set],
    );
    current = q.rows[0].cur; nulls = q.rows[0].nul;
  }

  if (nulls > 0) {
    return r('broken', `${exact ? nulls : 'Mindestens 1'} Zeilen ohne ${col} — ein Leser mit Set-Filter uebersieht sie, einer ohne mischt sie ein`);
  }
  if (current < minRows) {
    return r('broken', `keine Zeilen fuer Set ${set} (min ${minRows}) — die Seite zeigt Daten des Vorsets oder nichts`);
  }
  return r('ok', `${exact || current === 0 ? current : `Mindestens ${current}`} Zeilen im Set ${set}, 0 ohne ${col}`);
}

/**
 * Vertrag trait-style-axis: zaehlt Riot die Trait-Stufen noch so, wie
 * app/lib/tft-trait-style.ts sie uebersetzt?
 *
 * Riot (Match-V1 traits[].style) und das Bundle (CommunityDragon tiers[].style)
 * nummerieren verschieden, und Riots Doku ist veraltet — die Riot-Reihe ist nur
 * gemessen (27.10.2026). Nummeriert Riot zu einem neuen Set still um, faerben
 * Spielverlauf und Spiel-Detail falsch, der Explorer zaehlt „Bronze“ falsch
 * und classifyComp waehlt den Haupt-Trait nach style. Kein Test sieht das,
 * weil es nur in echten Spielen steht.
 *
 * Je aktivem Trait: Riot-style gegen den Bundle-Stil derselben Stufe
 * (tiers[tier_current - 1].style). `expected` sind die Paare Riot → Bundle aus
 * dem Vertrag; tft-trait-style.test.mjs prueft, dass sie zu den Uebersetzern
 * passen. Traits ohne Stufen im Bundle (Eclipse, Riot 6) zaehlen nicht mit.
 *
 * @param {{ rows: {name: string, tier: number, style: number, n: number}[],
 *   tiersOf: (name: string) => number[] | undefined,
 *   expected: Record<string, number>, minShare?: number, minRows?: number }} o
 * @returns {{ status: 'ok'|'warn'|'broken', detail: string }}
 */
export function evaluateTraitStyleAxis({ rows, tiersOf, expected, minShare = 0.99, minRows = 500 }) {
  let total = 0;
  let match = 0;
  let unknownTraits = 0;
  const bad = new Map();
  for (const { name, tier, style, n } of rows) {
    if (!(tier > 0)) continue;
    const tiers = tiersOf(name);
    if (tiers === undefined) { unknownTraits += n; continue; }
    if (tiers.length === 0) continue;
    const bundle = tiers[tier - 1];
    total += n;
    if (bundle != null && expected[String(style)] === bundle) { match += n; continue; }
    const k = `Riot ${style} → Bundle ${bundle ?? 'keine Stufe'}`;
    bad.set(k, (bad.get(k) ?? 0) + n);
  }
  const extra = unknownTraits ? `, ${unknownTraits} ohne Bundle-Eintrag` : '';
  if (total < minRows) {
    return { status: 'warn', detail: `nur ${total} aktive Traits in der Stichprobe (min ${minRows})${extra}` };
  }
  const share = match / total;
  const pct = (share * 100).toFixed(2).replace('.', ',');
  if (share >= minShare) return { status: 'ok', detail: `${match}/${total} = ${pct} % wie erwartet${extra}` };
  const worst = [...bad].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v}×`).join('; ');
  return {
    status: 'broken',
    detail: `nur ${pct} % wie erwartet (min ${(minShare * 100).toFixed(0)} %) — ${worst}${extra}. `
      + 'Riot zaehlt die Stufen anders: traitTierFromRiot in app/lib/tft-trait-style.ts und die Paare im Vertrag anpassen',
  };
}

export async function checkTraitStyleAxis(c, r) {
  if (!isOnBox()) return r('skipped', 'nur auf der Hetzner-Box pruefbar');
  const set = readCurrentSet();
  if (set == null) return r('error', 'public/tft-set.json fehlt oder hat keine Set-Nummer');
  if (!c.expected || Object.keys(c.expected).length === 0) return r('error', 'Vertrag ohne erwartete Paare (expected)');
  const file = resolve(REPO_ROOT, 'public', `tft-assets-${set}.json`);
  if (!existsSync(file)) return r('error', `public/tft-assets-${set}.json fehlt — ohne Bundle des laufenden Sets nichts zu vergleichen`);
  const traits = JSON.parse(readFileSync(file, 'utf8')).traits ?? {};
  const pct = Number(c.samplePercent ?? 0.2);
  if (!(pct > 0 && pct <= 100)) return r('error', `samplePercent ungueltig: ${c.samplePercent}`);
  const since = Date.now() - (c.lookbackDays ?? 2) * 86_400_000;
  const pool = await hetznerPool();
  const q = await pool.query(
    `select t->>'name' as name, (t->>'tier_current')::int as tier, (t->>'style')::int as style, count(*)::int as n
       from (select traits from tft_player_match_cache tablesample system (${pct})
              where set_number = $1 and game_datetime >= $2) m,
            jsonb_array_elements(m.traits) t
      where (t->>'tier_current')::int > 0
      group by 1, 2, 3`,
    [set, since],
  );
  const res = evaluateTraitStyleAxis({
    rows: q.rows,
    tiersOf: (name) => traits[name] ? (traits[name].tiers ?? []).map((x) => x.style) : undefined,
    expected: c.expected,
    minShare: c.minShare,
    minRows: c.minRows,
  });
  return r(res.status, `Set ${set}, ${c.lookbackDays ?? 2} Tage: ${res.detail}`);
}

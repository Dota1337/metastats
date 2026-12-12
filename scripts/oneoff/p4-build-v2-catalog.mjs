#!/usr/bin/env node
/**
 * P4 (User 12.12.2026, „ja“): baut EINMAL die Katalog-Version der Fassung 2
 * (MetaTFT-Verfahren) fuer eine Patch-Familie, deren Tage bisher mit Fassung 1
 * gezaehlt sind — der Nachtlauf baut sie nur fuer eine Familie, die mit
 * COMP_CATALOG_FASSUNG=2 anlaeuft (decideDayV2 / buildAfterLoopV2).
 *
 * Gleiche Bausteine wie der Nachtlauf: buildCatalogFromFeed (Explorer-
 * Tagesdateien, hoechstens 7 Tage), usedComps VOR dem Nachzaehlen (alte Namen
 * bleiben), insertVersion mit dem ersten nachzuzaehlenden Tag als Version-Tag.
 * Bricht ab, wenn es fuer die Familie schon eine Version der Fassung 2 gibt
 * oder insertVersion nichts speichert (stored:false).
 *
 * Danach: scripts/recount-comp-day.mjs je Tag mit --catalog-id <neue Kennung>.
 *
 * Usage (Box): node scripts/oneoff/p4-build-v2-catalog.mjs --set 19 --family 19.1
 *              --days 2026-12-05,...,2026-12-11 --version-day 2026-12-05 [--dry-run]
 */

import { resolve } from 'node:path';
import pg from 'pg';
import { BOX_ENV_FILE, fillProcessEnv } from '../lib/env-file.mjs';

fillProcessEnv([BOX_ENV_FILE, resolve(process.cwd(), '.env.local')]);

const [{ supabasePgUrl, connectSupabaseClient }, { createCatalogStore, unitCheckForSet }, { buildCatalogFromFeed }, { CLUSTER_RULES }] = await Promise.all([
  import('../lib/pg-url.mjs'), import('../lib/comp-catalog-store.mjs'), import('../lib/comp-cluster-build.mjs'),
  import('../../app/lib/tft-comp-cluster.mjs'),
]);

const args = process.argv.slice(2);
const arg = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const DRY = args.includes('--dry-run');
const SET = Number(arg('--set'));
const FAMILY = arg('--family');
const DAYS = String(arg('--days') ?? '').split(',').map(s => s.trim()).filter(Boolean).sort();
const VERSION_DAY = arg('--version-day');
const fail = (msg) => { console.error(`[p4-build] ${msg}`); process.exit(1); };
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '');
if (!Number.isInteger(SET) || SET <= 0) fail('--set fehlt');
if (!/^\d+\.\d+$/.test(FAMILY ?? '')) fail('--family fehlt (z. B. 19.1)');
if (DAYS.length === 0 || !DAYS.every(isDay)) fail('--days YYYY-MM-DD,... fehlt');
if (!isDay(VERSION_DAY) || !DAYS.includes(VERSION_DAY)) fail('--version-day muss einer der --days sein');

async function main() {
  const client = await connectSupabaseClient({
    Client: pg.Client, connectionString: supabasePgUrl(process.env), statementMs: 240_000, queryMs: 270_000,
    label: 'p4-build', log: m => console.error(`  ${m}`),
  });
  try {
    const store = createCatalogStore(client);
    const rulesVersion = CLUSTER_RULES.version;
    const existing = await store.latestVersion(SET, { family: FAMILY, beforeDay: '9999-12-31', inclusive: true, rulesVersion });
    if (existing) fail(`Familie ${FAMILY} hat schon Version ${existing.catalogId} der Fassung ${rulesVersion} (Tag ${String(existing.day).slice(0, 10)})`);
    const famDays = new Set((await store.patchDays(SET, FAMILY)).map(r => String(r.day).slice(0, 10)));
    const missing = DAYS.filter(d => !famDays.has(d));
    if (missing.length) fail(`Tage nicht in Familie ${FAMILY}: ${missing.join(', ')}`);

    const used = await store.usedComps(SET, FAMILY, DAYS[DAYS.length - 1]);
    console.log(`[p4-build] ${used.length} bisherige Comp-Namen der Familie ${FAMILY} (bleiben als Namen, wo moeglich)`);
    const built = await buildCatalogFromFeed({ set: SET, days: DAYS, used, isUnit: unitCheckForSet(SET), log: m => console.log(`  ${m}`) });
    if (!built?.catalog?.comps?.length) fail(`Bau gescheitert: ${built?.reason ?? 'unbekannt'}`);
    if (built.feedDays.join(',') !== DAYS.join(',')) fail(`Tagesdateien ${built.feedDays.join(',')} statt ${DAYS.join(',')}`);

    const comps = built.catalog.comps;
    const keys = comps.map(c => c.key);
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    const withData = comps.filter(c => c.games > 0);
    const games = withData.reduce((s, c) => s + c.games, 0);
    console.log(`[p4-build] ${comps.length} Comps (${withData.length} mit Brettern, ${comps.length - withData.length} uebernommene Namen ohne Bretter), `
      + `${built.boards} Bretter, ${built.noUnit} ohne Unit, ${games} zugeordnet, ${built.families} klassische Familien, doppelte Namen: ${dup.length ? dup.join(', ') : 'keine'}`);
    for (const c of [...withData].sort((a, b) => b.games - a.games).slice(0, 12)) {
      console.log(`  ${c.key.padEnd(44)} ${String(c.games).padStart(8)} Bretter  ${c.members.length} Familien  Core ${c.core.length}  Carries ${c.carries.join('+') || '-'}`);
    }
    for (const word of ['Hyperpop', 'Vayne']) {
      console.log(`  ${word}: ${withData.filter(c => c.key.includes(word)).map(c => `${c.key} (${c.games})`).join(', ') || '—'}`);
    }
    if (dup.length) fail('doppelte Comp-Namen — nicht gespeichert');
    if (DRY) { console.log('[p4-build] Probelauf — nichts gespeichert'); return; }

    const v = await store.insertVersion({
      set: SET, family: FAMILY, day: VERSION_DAY, catalog: built.catalog,
      inputFrom: built.feedDays[0], inputTo: built.feedDays[built.feedDays.length - 1], families: built.families,
    });
    if (!v?.stored) fail(`insertVersion hat nichts gespeichert (vorhanden: ${v?.catalogId ?? '—'})`);
    console.log(`[p4-build] gespeichert: Katalog ${v.catalogId}, Fassung ${rulesVersion}, Tag ${VERSION_DAY}, Pruefsumme ${v.hash}`);
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch(err => fail(`abgebrochen: ${err?.message ?? err}`));

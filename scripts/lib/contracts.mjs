/**
 * Laufzeit-Verträge — Prüflogik.
 *
 * Register: infra/contracts.json
 * CLI:      scripts/check-contracts.mjs
 *
 * Ein Vertrag sagt, was eine Pipeline zu produzieren verspricht (Frische +
 * Volumen). Geprüft wird gegen die echte DB, nicht gegen Logs — ein Service
 * kann „success" exiten und trotzdem nichts geschrieben haben. Genau so lief
 * der Pro-Crawl 5 Wochen in Fehler 23505 und der Marktwert-Supabase-Sync seit
 * Ende Juli ins Leere.
 *
 * Backend-Falle: DATABASE_URL zeigt auf der Hetzner-Box auf das lokale PG,
 * auf einer Workstation auf Supabase. Deshalb wird Supabase IMMER über REST
 * geprüft (überall identisch) und 'hetzner' nur, wenn wir wirklich auf der
 * Box sind. Sonst würden wir lokal Supabase messen und Hetzner draufschreiben.
 */

import { checkAnonLockout } from './contracts/anon.mjs';
import { checkBackupFile, checkDiskFree, checkFailedUnits, checkTlsCert } from './contracts/box-health.mjs';
import { checkBoxMain, checkUnitDrift } from './contracts/box-main.mjs';
import { checkCompCatalogDays, checkCompCoverage } from './contracts/catalog.mjs';
import { daysBetween, isOnBox, loadContracts, loadEnv, today } from './contracts/core.mjs';
import { checkCoverage, checkMirror } from './contracts/coverage.mjs';
import { checkFile } from './contracts/file.mjs';
import { checkGhWorkflowFresh } from './contracts/gh-workflow.mjs';
import { checkLolPatchShift } from './contracts/lol-patch-shift.mjs';
import { dayVolumeVerdict, effectiveMinRows, freshnessPause, measureLadderRefOnDay, measureLadderSince, measureMarketvalueRatedSince, minRowsRefParts, minRowsRefSupported } from './contracts/min-rows-ref.mjs';
import { checkNamesWriter } from './contracts/names-writer.mjs';
import { checkPatchAxis } from './contracts/patch-axis.mjs';
import { closePools, hetznerPool, pgCountAll, pgCountOnDay, pgDistinctDays, pgMaxDate, pgMaxDateBefore } from './contracts/pg.mjs';
import { checkSetAbschluss } from './contracts/set-abschluss.mjs';
import { checkSetAxis, checkTraitStyleAxis } from './contracts/set-axis.mjs';
import { applySetStartQuiet } from './contracts/set-start.mjs';
import { checkEndpoint, checkHttpStatus } from './contracts/site.mjs';
import { supaCount, supaDistinctDays, supaMaxDate, supaMaxDateBefore } from './contracts/supabase.mjs';
import { checkSupabaseAuthKeys } from './contracts/supabase-keys.mjs';
import { dayAggregateParts, dayAggregatesSupported, evaluateDayAggregates, rowFilterParts, rowFilterSupported, supaPgDayAggregates } from './contracts/table-rules.mjs';
import { checkCompBoardButtons, checkGuideCoverage, checkLiveStandings } from './contracts/tft-pages.mjs';
import { checkVercelEnv } from './contracts/vercel-env.mjs';

// Oeffentliche Namen, unveraendert seit der Aufteilung (10.12.2026). Nur benannt,
// nie `export *` — die Liste prueft scripts/lib/contracts-modules.test.mjs.
export {
  JOURNAL_UNIT_FAILED, JOURNAL_UNIT_STOPPED, JOURNAL_UNIT_SUCCESS, evaluateBackupFile, evaluateDiskFree, evaluateFailedUnits, evaluateTlsCert, tlsCertTarget, unitSeries,
} from './contracts/box-health.mjs';
export {
  deployPathsFrom, evaluateBoxMain, globToRegExp, inDeployPaths,
} from './contracts/box-main.mjs';
export {
  evaluateCompCatalogDays, evaluateCompCatalogWindow, evaluateCompCoverage,
} from './contracts/catalog.mjs';
export {
  isOnBox, loadContracts, loadEnv,
} from './contracts/core.mjs';
export {
  evaluateGhWorkflowFresh,
} from './contracts/gh-workflow.mjs';
export {
  combineLolPatchShift, evaluateLolPatchShift,
} from './contracts/lol-patch-shift.mjs';
export {
  MIN_ROWS_REF_SOURCES, coverageExemptions, dayVolumeVerdict, effectiveMinRows, freshnessPause, minRowsRefParts, minRowsRefSupported,
} from './contracts/min-rows-ref.mjs';
export {
  evaluatePatchAxis,
} from './contracts/patch-axis.mjs';
export {
  closePools,
} from './contracts/pg.mjs';
export {
  evaluateTraitStyleAxis, setAxisQueries,
} from './contracts/set-axis.mjs';
export {
  QUIET_MET_STREAK, applySetStartQuiet, inSetStartWindow, nextQuietState, quietPathsFor, quietStateSet, setStartDay,
} from './contracts/set-start.mjs';
export {
  canonicalOf, compDetailPaths, englishNamesIn, evaluateCanonical, playerLinks, traitIdLinks,
} from './contracts/site.mjs';
export {
  dayAggregateParts, dayAggregatesSupported, evaluateDayAggregates, rowFilterParts, rowFilterSupported,
} from './contracts/table-rules.mjs';

// ---------------------------------------------------------------- Prüfung

/**
 * Prüft einen Vertrag.
 *
 * `warn` = gelb: etwas weicht ab, ist aber kein Ausfall. Zaehlt nicht fuer den
 * Exit-Code und nicht fuer die Treiber-Warnung, bekommt aber eine Aufgabe
 * (eine Mail je neuem Grund, siehe contracts-alert.mjs).
 * @returns {{id: string, status: 'ok'|'warn'|'broken'|'error'|'skipped', detail: string}}
 */
export async function checkContract(c, ctx = {}) {
  return applyArming(c, applySetStartQuiet(c, await runCheck(c, ctx), ctx));
}

/**
 * Vertraege mit `"armed": false` laufen mit, zaehlen aber nie: jedes Ergebnis
 * wird zu skipped, der eigentliche Befund steht im Text. So laesst sich ein
 * neuer Vertrag gegen echte Daten beobachten, ohne dass er Alarm, Exit-Code
 * oder die Treiber-Warnung ausloest (patch-axis: scharf erst nach dem
 * Negativtest der Datenkorrektur).
 */
export function applyArming(c, res) {
  if (c.armed !== false) return res;
  return { ...res, status: 'skipped', detail: `nicht scharf (Beobachtung) — waere ${res.status}: ${res.detail}` };
}

async function runCheck(c, ctx = {}) {
  const r = (status, detail) => ({ id: c.id, owner: c.owner, status, detail });

  try {
    if (c.rowFilter != null) {
      rowFilterParts(c);   // wirft bei ungueltigem Filter → 'error'
      if (!rowFilterSupported(c)) {
        return r('error', 'rowFilter wird in diesem Pruefmodus nicht ausgewertet');
      }
    }
    if (dayAggregateParts(c) && !dayAggregatesSupported(c)) {   // wirft bei ungueltigem Feld → 'error'
      return r('error', 'minSum/minDistinct werden in diesem Pruefmodus nicht ausgewertet');
    }
    if (minRowsRefParts(c) && !minRowsRefSupported(c)) {   // wirft bei ungueltigem Feld → 'error'
      return r('error', 'minRowsRef wird in diesem Pruefmodus nicht ausgewertet');
    }
    if (c.type === 'mirror') return await checkMirror(c, r);
    if (c.type === 'file') return checkFile(c, r);
    if (c.type === 'endpoint') return await checkEndpoint(c, r, ctx);
    if (c.type === 'http-status') return await checkHttpStatus(c, r, ctx);
    if (c.type === 'coverage') return await checkCoverage(c, r);
    if (c.type === 'guide-coverage') return await checkGuideCoverage(c, r);
    if (c.type === 'comp-board-buttons') return await checkCompBoardButtons(c, r);
    if (c.type === 'live-standings') return await checkLiveStandings(c, r);
    if (c.type === 'anon-lockout') return await checkAnonLockout(c, r);
    if (c.type === 'supabase-auth-keys') return await checkSupabaseAuthKeys(c, r);
    if (c.type === 'vercel-env') return await checkVercelEnv(c, r);
    if (c.type === 'set-axis') return await checkSetAxis(c, r);
    if (c.type === 'trait-style-axis') return await checkTraitStyleAxis(c, r);
    if (c.type === 'patch-axis') return await checkPatchAxis(c, r);
    if (c.type === 'lol-patch-shift') return await checkLolPatchShift(c, r);
    if (c.type === 'box-main') return await checkBoxMain(c, r);
    if (c.type === 'gh-workflow-fresh') return await checkGhWorkflowFresh(c, r);
    if (c.type === 'comp-catalog-days') return await checkCompCatalogDays(c, r);
    if (c.type === 'comp-coverage') return await checkCompCoverage(c, r);
    if (c.type === 'tls-cert') return await checkTlsCert(c, r);
    if (c.type === 'backup-file') return checkBackupFile(c, r);
    if (c.type === 'disk-free') return checkDiskFree(c, r);
    if (c.type === 'failed-units') return checkFailedUnits(c, r);
    if (c.type === 'unit-drift') return await checkUnitDrift(c, r, ctx);
    if (c.type === 'names-writer') return await checkNamesWriter(c, r);
    if (c.type === 'set-abschluss') return await checkSetAbschluss(c, r);

    if (c.backend === 'hetzner' && !isOnBox()) {
      return r('skipped', 'nur auf der Hetzner-Box prüfbar');
    }
    const isSupa = c.backend === 'supabase';

    // Reiner Bestandsvertrag ohne Datumsspalte (z.B. Pro-Roster-Grösse).
    if (c.totalRowsMin != null && !c.dateColumn) {
      const n = isSupa ? await supaCount(c.table) : await pgCountAll(c.table);
      return n >= c.totalRowsMin
        ? r('ok', `${n} Rows (min ${c.totalRowsMin})`)
        : r('broken', `nur ${n} Rows, erwartet mindestens ${c.totalRowsMin}`);
    }

    // Rollierendes Fenster auf einer Timestamp-Spalte (z.B. in 7d validiert).
    if (c.windowDays) {
      const since = new Date(Date.now() - c.windowDays * 86_400_000).toISOString();
      const n = isSupa
        ? await supaCount(c.table, `&${c.dateColumn}=gte.${since}`)
        : await (async () => {
            const pool = await hetznerPool();
            const q = await pool.query(
              `select count(*)::int as c from ${c.table} where ${c.dateColumn} >= $1`,
              [since],
            );
            return q.rows[0].c;
          })();
      // minRowsRef (06.12.2026): Mindestzahl aus demselben Fenster der Quelle.
      const ref = minRowsRefParts(c);
      const eff = ref
        ? effectiveMinRows(c.minRows, ref.factor, await measureMarketvalueRatedSince(since, c.windowDays))
        : { min: c.minRows, note: '' };
      return n >= eff.min
        ? r('ok', `${n} Rows in ${c.windowDays}d (min ${eff.min}${eff.note ? `, ${eff.note}` : ''})`)
        : r('broken', `nur ${n} Rows in ${c.windowDays}d, erwartet mindestens ${eff.min}${eff.note ? ` (${eff.note})` : ''}`);
    }

    // Lückenprüfung: fehlt in den letzten N Tagen ein Tag ganz? Die
    // Frischeprüfung unten sieht nur den neuesten Tag und übersieht Löcher in
    // der Historie — so blieb der komplett fehlende 27.07. unbemerkt, weil ein
    // abgebrochener Lauf keinen OnSuccess-Catchup auslöst.
    if (c.noGapsInDays) {
      const from = new Date(Date.now() - c.noGapsInDays * 86_400_000).toISOString().slice(0, 10);
      const upto = new Date(Date.now() - c.maxLagDays * 86_400_000).toISOString().slice(0, 10);
      const present = new Set(
        isSupa
          ? (await supaDistinctDays(c.table, c.dateColumn, from)).map(d => d.slice(0, 10))
          : (await pgDistinctDays(c.table, c.dateColumn, from)).map(d => d.slice(0, 10)),
      );
      // Bewusst akzeptierte Lücken (Daten nicht mehr nachziehbar) zählen nicht
      // als Bruch — ein dauerhaft roter Vertrag wird ignoriert und schützt dann
      // gar nichts mehr. Sie laufen automatisch aus dem Fenster.
      const accepted = new Set(c.knownGaps || []);
      const missing = [];
      for (let t = Date.parse(from); t <= Date.parse(upto); t += 86_400_000) {
        const day = new Date(t).toISOString().slice(0, 10);
        if (!present.has(day) && !accepted.has(day)) missing.push(day);
      }
      const stillAccepted = [...accepted].filter(d => d >= from && d <= upto);
      const suffix = stillAccepted.length ? ` (akzeptiert: ${stillAccepted.join(', ')})` : '';
      return missing.length === 0
        ? r('ok', `keine neuen Lücken in ${c.noGapsInDays}d${suffix}`)
        : r('broken', `fehlende Tage: ${missing.join(', ')}${suffix}`);
    }

    // Standard: Frische am neuesten Tag, Volumen am letzten ABGESCHLOSSENEN.
    //
    // Befund B (2026-08-18): beides am selben Tag zu messen war falsch. Der
    // neueste Tag ist im Normalbetrieb der, der gerade geschrieben wird —
    // marketvalue/hetzner-snapshots läuft über >24h, der Daily-Crawl über
    // Stunden. Die Zeile zählt dann einen Bruchteil und meldet Bruch, obwohl
    // nichts kaputt ist; oder minRows wurde auf den Teilstand heruntergesetzt
    // und der Vertrag prüft faktisch nichts mehr. Frische gehört an den
    // neuesten Tag, Volumen an den letzten fertigen.
    const cutoff = today();   // JS-UTC, dieselbe Definition wie beim Lag
    const rf = rowFilterParts(c);
    const what = c.rowFilter ? `${c.table} (${c.rowFilter.column}=${c.rowFilter.eq})` : c.table;
    const latest = isSupa
      ? await supaMaxDate(c.table, c.dateColumn, rf.supa)
      : await pgMaxDate(c.table, c.dateColumn, rf.pg);
    if (!latest) return r('broken', `${what} ist leer`);

    const lag = daysBetween(cutoff, latest);
    // minRowsRef (06.12.2026): am Set-Start ruht die Frische, solange die
    // Rangliste seit dem neuesten Tag niemanden gelistet hat, den es zu
    // bewerten gaebe (freshnessPause).
    const ref = minRowsRefParts(c);
    let pauseNote = '';
    if (lag > c.maxLagDays) {
      const pause = ref ? freshnessPause(await measureLadderSince(latest)) : null;
      if (!pause?.paused) {
        return r('broken', `letzter Tag ${latest} ist ${lag}d alt, erlaubt sind ${c.maxLagDays}d${pause?.note ? ` (${pause.note})` : ''}`);
      }
      pauseNote = `; ${pause.note}`;
    }

    // Ist `latest` schon der laufende Tag, brauchen wir den Tag davor. Damit
    // sind mindestens zwei Tage Historie nötig; liegt nur der laufende Tag
    // vor, sagen wir das laut, statt einen Teilstand als Vollstand zu werten.
    const countDay = latest < cutoff
      ? latest
      : isSupa
        ? await supaMaxDateBefore(c.table, c.dateColumn, cutoff, rf.supa)
        : await pgMaxDateBefore(c.table, c.dateColumn, cutoff, rf.pg);
    if (!countDay) {
      return r('broken', `${what} hat nur den laufenden Tag ${latest}, kein abgeschlossener Tag zum Zählen`);
    }

    // Bei Timestamp-Spalten trifft `eq.<Datum>` nur exakt Mitternacht und
    // zählt deshalb fast immer 0. Der ganze Tag ist ein Halb-offenes Intervall.
    const dayFilter = c.dateType === 'timestamp'
      ? `&${c.dateColumn}=gte.${countDay}T00:00:00&${c.dateColumn}=lt.`
        + `${new Date(Date.parse(countDay) + 86_400_000).toISOString().slice(0, 10)}T00:00:00`
      : `&${c.dateColumn}=eq.${countDay}`;

    const n = isSupa
      ? await supaCount(c.table, dayFilter + rf.supa)
      : await pgCountOnDay(c.table, c.dateColumn, countDay, rf.pg);
    const where = countDay === latest ? countDay : `${countDay} (neuester Tag: ${latest})`;
    // Bezug am selben Tag, den der Vertrag zaehlt (Ranglisten-Tag X gehoert zu
    // Marktwert-Tag X), immer aus Hetzner — auch beim Supabase-Spiegel.
    const eff = ref
      ? effectiveMinRows(c.minRows, ref.factor, await measureLadderRefOnDay(countDay))
      : { min: c.minRows, note: '' };
    const vol = dayVolumeVerdict({ where, n, eff, lag, extra: pauseNote });
    if (vol.status !== 'ok') return r(vol.status, vol.detail);
    const agg = dayAggregateParts(c);
    if (agg) {
      const got = await supaPgDayAggregates(c.table, c.dateColumn, countDay, agg, rf.pg);
      const ev = evaluateDayAggregates(agg, got);
      return ev.ok
        ? r('ok', `${where}: ${n} Rows, ${ev.detail}, Lag ${lag}d${pauseNote}`)
        : r('broken', `${where}: ${ev.detail}`);
    }
    return r(vol.status, vol.detail);
  } catch (err) {
    // Ein gescheiterter Check ist NICHT grün — sonst hätten wir Silent Success
    // an genau der Stelle, die Silent Success verhindern soll.
    return r('error', err.message);
  }
}

/**
 * Für Driver: prüft am Ende des Laufs den eigenen Vertrag.
 *
 * Default ist BEWUSST nicht-fatal. Die Marktwert- und Crawl-Units hängen über
 * `OnSuccess=` aneinander; ein Exit != 0 wegen Vertragsbruch würde die Kette
 * abreissen und damit mehr kaputtmachen, als die Meldung wert ist. Der Driver
 * meldet also laut ins Journal, und der zentrale Timer-Lauf
 * (`check-contracts.mjs`, hängt in keiner Kette) ist der, der hart failt.
 *
 * `{ strict: true }` nur für Driver verwenden, an denen kein OnSuccess hängt.
 */
export async function assertContracts(ids, { strict = false } = {}) {
  loadEnv();
  const wanted = new Set(Array.isArray(ids) ? ids : [ids]);
  const all = loadContracts().filter(c => wanted.has(c.id));
  const missing = [...wanted].filter(id => !all.some(c => c.id === id));
  if (missing.length) throw new Error(`Unbekannter Vertrag: ${missing.join(', ')}`);

  const results = [];
  for (const c of all) results.push(await checkContract(c));
  await closePools();

  const bad = results.filter(x => x.status === 'broken' || x.status === 'error');
  for (const x of results) console.log(`[contract] ${x.status.padEnd(7)} ${x.id} — ${x.detail}`);
  if (bad.length) {
    const msg = `Vertrag verletzt: ${bad.map(b => `${b.id} (${b.detail})`).join('; ')}`;
    if (strict) throw new Error(msg);
    console.error(`[contract] WARNUNG — ${msg}`);
    console.error('[contract] Lauf wird nicht abgebrochen (OnSuccess-Kette). '
      + 'Der zentrale Check meldet das hart.');
  }
  return results;
}

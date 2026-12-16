#!/usr/bin/env node
/**
 * Erster Schritt von tft-data-refresh.yml: braucht es diese Runde einen Lauf?
 * Schreibt `run` und `alarm` nach $GITHUB_OUTPUT. Quelle nicht erreichbar heisst nur
 * „kein Grund aus dieser Quelle“, nie ein roter Lauf: die Runde danach fragt wieder.
 *
 * Braucht kein `npm ci`, deshalb kostet eine Runde ohne Arbeit Sekunden.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { fetchNotes } from './detect-tft-bpatches.mjs';
import { LISTING_URL, decideRefresh, listingStamp, patchDayAlarm } from './lib/tft-data-freshness.mjs';
import { metatftLookupUrl } from './lib/tft-metatft-source.mjs';
import { livePatchOf, loadSetNotes, notesFingerprint, patchesUpTo } from './lib/tft-value-corrections.mjs';
import { DDRAGON } from './lib/tft-riot-augments.mjs';

async function attempt(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`WARN ${label}: ${err.message}`);
    return null;
  }
}

const now = new Date();
const meta = JSON.parse(readFileSync('public/tft-set.json', 'utf8'));
const bundle = JSON.parse(readFileSync('public/tft-assets.json', 'utf8'));
const livePatch = livePatchOf(meta, now.toISOString().slice(0, 10));

const listing = await attempt('Listing', async () => {
  const res = await fetch(LISTING_URL, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return listingStamp(await res.text());
});
// Zahlen- und Status-Zeilen (Neu/Abgeschaltet/Umbenannt) — gleiche Rechnung wie fetch-tft-assets.
const notesHash = await attempt('Notes', async () => notesFingerprint(await loadSetNotes(patchesUpTo(meta, livePatch), fetchNotes)));
// Bundle aus der Ersatzquelle (Set ohne CommunityDragon): deren Stand zaehlt, sonst
// meldete jeder Patchtag CDragons eingefrorenes Datum des alten Sets.
const fromMetatft = bundle.sourceKind === 'metatft';
const metatft = fromMetatft && Number.isInteger(bundle.set) ? await attempt('MetaTFT', async () => {
  const res = await fetch(metatftLookupUrl(bundle.set, 'en'), { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json())?._metadata?.generated ?? null;
}) : null;

// Riots Augment-Texte (nur Ersatzquellen-Bundles fuehren sie, tft-riot-augments.mjs).
const ddragon = fromMetatft ? await attempt('Data Dragon', async () => {
  const res = await fetch(`${DDRAGON}/api/versions.json`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const v = (await res.json())?.[0];
  return typeof v === 'string' ? v : null;
}) : null;

const { run, reasons } = decideRefresh({
  now,
  manual: process.env.GITHUB_EVENT_NAME === 'workflow_dispatch',
  listing,
  bundleStamp: bundle.sourceStamp ?? null,
  notesHash,
  bundleNotesHash: bundle.notesHash ?? null,
  previousConclusion: process.env.PREVIOUS_CONCLUSION || null,
  cdragonDown: Number(process.env.CDRAGON_DOWN) > 0,
  metatft,
  bundleMetatft: fromMetatft ? bundle.fallbackGenerated ?? null : null,
  ddragon,
  bundleDdragon: bundle.ddragonAugments ?? null,
});
const alarm = patchDayAlarm({
  meta, livePatch, now,
  bundleStamp: (fromMetatft ? bundle.fallbackGenerated : bundle.sourceStamp) ?? null,
  source: fromMetatft ? 'MetaTFT' : 'CDragon',
}) ?? '';

console.log(`Patch ${livePatch}: ${run ? 'Lauf' : 'kein Lauf'} (${reasons.join(', ') || 'nichts Neues'})`);
if (alarm) console.log(`ALARM ${alarm}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\nalarm=${alarm}\n`);

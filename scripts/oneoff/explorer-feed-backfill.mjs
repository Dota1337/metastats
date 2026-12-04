#!/usr/bin/env node
// Einmal-Nachtrag des Explorer-Zuflusses aus einer gesicherten Tagesablage
// (Plan 04.12.2026: nur 03.12. aus explorer-feed-rescue, 02.12. bewusst nicht).
//
// Liest je Region final-order.json (die Spiele des Nachtlaufs in seiner
// Reihenfolge) und die Riot-Dateien m/<id>.json.gz, filtert mit aggregateMatch
// genau wie der Nachtlauf (nur gezaehlte Spiele) und schreibt ueber denselben
// Schreiber wie collect-tft-allranks.mjs. Liegt fuer Region+Tag schon ein Zeiger,
// wird die Region uebersprungen (Nachtlauf-Datei gewinnt), ausser mit --force.
//
// Nur auf der Box:
//   node scripts/oneoff/explorer-feed-backfill.mjs --src=/mnt/HC_Volume_105869432/explorer-feed-rescue/2026-12-03 \
//     --day=2026-12-03 [--dry-run] [--force] [--region=euw1]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { emptyAggregate, aggregateMatch } from '../lib/tft-build-aggregator.mjs';
import { feedRoot, openFeedWriter } from '../lib/explorer-feed.mjs';

const arg = (name, def = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const SRC = arg('src');
const DAY = arg('day');
const ONLY = arg('region');
const DRY = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');

async function main() {
  if (!SRC || !fs.existsSync(SRC)) throw new Error(`--src fehlt oder existiert nicht: ${SRC}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(DAY))) throw new Error('--day=YYYY-MM-DD fehlt');
  const fileSet = Number(JSON.parse(fs.readFileSync('public/tft-set.json', 'utf8')).setNumber);
  const regions = fs.readdirSync(SRC).filter((r) => /^[a-z0-9]+$/.test(r) && (!ONLY || r === ONLY)).sort();
  const total = { ids: 0, counted: 0, rows: 0, missing: 0, skipped: 0 };
  for (const region of regions) {
    const fo = path.join(SRC, region, 'final-order.json');
    if (!fs.existsSync(fo)) { console.log(`${region}: keine final-order.json — uebersprungen`); continue; }
    const j = JSON.parse(fs.readFileSync(fo, 'utf8'));
    if (j.day && j.day !== DAY) throw new Error(`${region}: final-order.json gehoert zu ${j.day}, nicht ${DAY}`);
    if (Number(j.set) !== fileSet) throw new Error(`${region}: Set ${j.set} ist nicht das laufende Set ${fileSet}`);
    const ptr = path.join(feedRoot(), String(j.set), DAY, `${region}.json`);
    if (fs.existsSync(ptr) && !FORCE) { console.log(`${region}: Zeiger liegt schon (${ptr}) — uebersprungen`); total.skipped++; continue; }
    const agg = emptyAggregate();
    const writer = DRY ? null : openFeedWriter({ set: j.set, day: DAY, region });
    let counted = 0;
    let missing = 0;
    for (let i = 0; i < j.order.length; i++) {
      const id = j.order[i];
      let raw;
      try {
        // Ablage-Format von lib/tft-match-store.mjs: { v, id, m: <Riot-Partie> }.
        // Selbst entpackt statt store.get(): get() loescht unlesbare Dateien,
        // die Sicherung bleibt hier unberuehrt.
        const w = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SRC, region, 'm', `${id}.json.gz`))).toString());
        if (w?.id !== id || !w.m) throw new Error('Format');
        raw = w.m;
      } catch {
        missing++;
        continue;
      }
      if (aggregateMatch(raw, agg, { tierBucket: j.tiers?.[i] ?? null, currentSet: Number(j.set), proPuuids: new Set(), catalog: null })) {
        counted++;
        writer?.add(raw);
      }
    }
    if (writer) {
      if (writer.broken) throw new Error(`${region}: Schreiben fehlgeschlagen (${writer.broken.message})`);
      const ok = await writer.commit({ patch: j.patch, backfill: path.basename(SRC) });
      if (!ok) throw new Error(`${region}: nicht festgeschrieben`);
    }
    console.log(`${region}: ${j.order.length} Spiele in der Liste, ${counted} gezaehlt, ${missing} fehlen${writer ? `, ${writer.rows} Bretter` : ''}`);
    total.ids += j.order.length; total.counted += counted; total.missing += missing; total.rows += writer?.rows ?? 0;
  }
  console.log(`GESAMT ${DAY}: ${total.ids} in den Listen, ${total.counted} gezaehlt, ${total.missing} fehlen,`
    + ` ${total.rows} Bretter, ${total.skipped} Regionen uebersprungen${DRY ? ' (Probelauf, nichts geschrieben)' : ''}`);
}

main().catch((e) => { console.error(`FEHLER: ${e.message}`); process.exit(1); });

#!/usr/bin/env node
// Fuellt die Hash-Liste des Leck-Schutzes mit Werten, die NUR auf der Box liegen
// (Runde 13, 13.12.2026). Aufruf: node scripts/hooks/refresh-secret-hashes.mjs
//
// Warum: Der Schwaerzer (secret-redact.mjs) kennt die Werte aus .env.local. Auf
// der Box liegen weitere (CONTRACTS_READ_TOKEN, Passwort der Box-Datenbank, …),
// die ueber ssh-Ausgaben ins Protokoll gelangen koennten und zu keinem Muster
// passen (Sicherheitspruefer 13.12.). Die Box rechnet die sha256-Werte selbst
// und schickt nur diese — kein Klartext verlaesst sie, keiner liegt lokal.
// Erneut laufen lassen, wenn auf der Box ein Schluessel getauscht wurde.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readEnvObject } from '../lib/env-file.mjs';
import { HASH_DATEI, OEFFENTLICHE_NAMEN } from './lib/leak-policy.mjs';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');

// Laeuft auf der Box (per stdin an `node -`). Gibt nur {name: sha256} aus.
const BOX_SKRIPT = `
const fs = require('fs'); const crypto = require('crypto');
const OEFF = new Set(${JSON.stringify([...OEFFENTLICHE_NAMEN])});
const out = {};
const h = (v) => crypto.createHash('sha256').update(v).digest('hex');
for (const f of ['/etc/metastats-crawler/env']) {
  let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
  for (const line of t.split(/\\r?\\n/)) {
    const m = /^\\s*(?:export\\s+)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line); if (!m) continue;
    const name = m[1]; let v = m[2].trim().replace(/^["']|["']$/g, '');
    if (!v || name.startsWith('NEXT_PUBLIC_') || OEFF.has(name)) continue;
    const u = /^[a-z][a-z0-9+.-]*:\\/\\/([^:/@\\s]+):([^@\\s]+)@/i.exec(v);
    if (u) { if (u[2].length >= 12) out[h(u[2])] = name + ':passwort'; continue; }
    if (/^[a-z][a-z0-9+.-]*:\\/\\//i.test(v) || v.length < 12 || /^(true|false|\\d+)$/i.test(v)) continue;
    out[h(v)] = name;
  }
}
for (const f of fs.readdirSync('/etc/credstore').map((n) => '/etc/credstore/' + n)) {
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v.length >= 12 && v.length < 4096 && !v.includes('PRIVATE KEY')) out[h(v)] = 'credstore:' + f.split('/').pop(); } catch {}
}
process.stdout.write(JSON.stringify(out));
`;

const url = readEnvObject(join(PROJECT_DIR, '.env.local')).HETZNER_REFRESH_URL || '';
const host = (/^https?:\/\/([^:/]+)/.exec(url) || [])[1];
if (!host) { console.error('Box-Adresse nicht ableitbar (HETZNER_REFRESH_URL fehlt in .env.local)'); process.exit(1); }

const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', `root@${host}`, 'node -'], { input: BOX_SKRIPT, encoding: 'utf8', timeout: 60_000 });
let hashes;
try { hashes = JSON.parse(r.stdout); } catch {
  console.error(`Box-Antwort nicht lesbar (ssh-Exit ${r.status})`);
  process.exit(1);
}
// Nur 64-stellige Hex-Schluessel annehmen — schuetzt davor, dass je ein Klartext hereinrutscht.
const sauber = Object.fromEntries(Object.entries(hashes).filter(([k, v]) => /^[0-9a-f]{64}$/.test(k) && typeof v === 'string' && v.length < 120));
mkdirSync(dirname(HASH_DATEI), { recursive: true });
writeFileSync(HASH_DATEI, JSON.stringify({ stand: new Date().toISOString(), quelle: 'box', hashes: sauber }, null, 1));
const namen = [...new Set(Object.values(sauber))].sort();
console.log(`${namen.length} Box-Werte als Pruefsumme gespeichert (${HASH_DATEI}): ${namen.join(', ')}`);

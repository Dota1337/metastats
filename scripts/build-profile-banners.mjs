#!/usr/bin/env node
// Erzeugt die Banner fuer den Spielerkopf (Profil bearbeiten) und den
// Hintergrund der Login-Seite aus den Quellbildern in assets/banners/src/.
//
//   node scripts/build-profile-banners.mjs           alles neu erzeugen
//   node scripts/build-profile-banners.mjs --check   nur pruefen (pre-push, ohne Netz)
//
// Quellen: Splash-Bilder aus Riots Data Dragon (cdn/img/champion/splash/), die
// laut Riots Regeln fuer Seiten wie diese gedacht sind. Zuschnitt je Banner in
// assets/banners/banners.json: `focus` = Blickpunkt (Gesicht) im Quellbild in
// Pixeln, `at` = wo er im Banner landet (Anteil der Breite/Hoehe), `scale` =
// Vergroesserung. Raender ohne Bild laufen weich in eine unscharfe, dunklere
// Fortsetzung desselben Bilds aus; die Abdunklung unter der Schrift macht die
// Seite (ProfileBanner.tsx), nicht das Bild.
//
// Neuer Banner: Quelle + Eintrag in banners.json, Skript laufen lassen, Kennung
// in app/lib/profile-banners.ts und Import in app/components/profile/
// banner-images.ts bzw. banner-thumbs.ts. Kennungen nie umbenennen oder neu
// vergeben — sie stehen in der Datenbank.
//
// Ergebnisse sind committet; --check vergleicht Pruefsummen mit
// assets/banners/build-stamp.json (wie build-brand-assets.mjs) und laesst kein
// Bild ueber MAX_KB durch.

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = fileURLToPath(import.meta.url);
const CONFIG = 'assets/banners/banners.json';
const STAMP = 'assets/banners/build-stamp.json';
const SRC_DIR = 'assets/banners/src';
const OUT_DIR = 'app/assets/banners';
const LOGIN = { src: `${SRC_DIR}/AurelionSol_0.jpg`, out: `${OUT_DIR}/login-bg.webp`, width: 1280 };
// Riot-Zeichen fuer den Anmelde-Knopf: aus dem Press Kit, nur beschnitten und verkleinert.
const RIOT = { src: 'assets/brand/riot/logomark-offwhite.png', out: 'app/assets/brand/riot-logomark.png', height: 72 };

const WIDE = [1952, 352];    // Kopf ab 640 px Fensterbreite, doppelte Dichte
const MOBILE = [1032, 690];  // Kopf am Handy
const THUMB = [480, 200];    // Kachel im Auswahl-Fenster
const MAX_KB = 90;

const abs = p => resolve(ROOT, p);
const sha = buf => createHash('sha256').update(buf).digest('hex');
const hashFile = p => (existsSync(abs(p)) ? sha(readFileSync(abs(p))) : null);
const textHash = p => sha(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
const config = JSON.parse(readFileSync(abs(CONFIG), 'utf8'));
const outputs = Object.keys(config).flatMap(id => ['w', 'm', 't'].map(k => `${OUT_DIR}/${id}-${k}.webp`)).concat(LOGIN.out, RIOT.out);
const sources = [...new Set([...Object.values(config).map(b => `${SRC_DIR}/${b.src}`), LOGIN.src, RIOT.src])];

function currentState() {
  const files = {};
  for (const p of [...sources, ...outputs]) files[p] = hashFile(p);
  return { script: textHash(SCRIPT), config: textHash(abs(CONFIG)), files };
}

const tooBig = () => outputs.filter(p => existsSync(abs(p)) && statSync(abs(p)).size > MAX_KB * 1024);

if (process.argv.includes('--check')) {
  const want = existsSync(abs(STAMP)) ? JSON.parse(readFileSync(abs(STAMP), 'utf8')) : {};
  const have = currentState();
  const bad = [];
  if (want.script !== have.script) bad.push('scripts/build-profile-banners.mjs');
  if (want.config !== have.config) bad.push(CONFIG);
  for (const p of Object.keys(have.files)) if (!have.files[p] || want.files?.[p] !== have.files[p]) bad.push(p);
  for (const p of tooBig()) bad.push(`${p} (ueber ${MAX_KB} KB)`);
  if (bad.length) {
    console.error('Banner-Dateien passen nicht zum Stempel:\n  ' + bad.join('\n  '));
    console.error('Run: node scripts/build-profile-banners.mjs');
    process.exit(1);
  }
  console.log('  profile banners OK.');
  process.exit(0);
}

// Weicher Rand links/rechts, wo das Bild die Breite nicht fuellt.
function edgeMask(w, h, fadeL, fadeR) {
  const stop = (o, a) => `<stop offset="${o}" stop-color="#fff" stop-opacity="${a}"/>`;
  return Buffer.from(`<svg width="${w}" height="${h}"><defs><linearGradient id="g">${[
    stop(0, fadeL ? 0 : 1), stop(fadeL * 0.5, fadeL ? 0.45 : 1), stop(fadeL, 1),
    stop(1 - fadeR, 1), stop(1 - fadeR * 0.5, fadeR ? 0.45 : 1), stop(1, fadeR ? 0 : 1),
  ].join('')}</linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/></svg>`);
}

async function place(src, focus, { scale, at }, [W, H], brightness = 1) {
  const meta = await sharp(src).metadata();
  const aw = Math.round(meta.width * scale), ah = Math.round(meta.height * scale);
  if (ah < H) throw new Error(`${src}: Bild mit ${ah} px zu niedrig fuer ${H}`);
  let left = Math.round(W * at[0] - focus[0] * scale);
  const top = Math.min(0, Math.max(H - ah, Math.round(H * at[1] - focus[1] * scale)));
  // Rechts nie eine Luecke; links darf eine bleiben (dort steht die Schrift).
  if (aw >= W) left = Math.max(W - aw, left);
  const x0 = Math.max(0, left), width = Math.min(aw, left + aw, W - x0, W);
  const art = await sharp(src).resize(aw, ah, { kernel: 'lanczos3' }).modulate({ brightness }).toBuffer();
  const cut = await sharp(art).extract({ left: Math.max(0, -left), top: -top, width, height: H }).toBuffer();
  const soft = await sharp(cut).ensureAlpha()
    .composite([{ input: edgeMask(width, H, x0 > 0 ? 0.34 : 0, x0 + width < W ? 0.3 : 0), blend: 'dest-in' }])
    .png().toBuffer();
  const base = await sharp(cut).resize(W, H, { fit: 'fill' }).blur(46).modulate({ brightness: 0.75 }).toBuffer();
  return sharp(base).composite([{ input: soft, left: x0, top: 0 }]).png().toBuffer();
}

// So gut wie moeglich, aber nie ueber MAX_KB.
async function save(png, out) {
  for (const quality of [82, 78, 74, 70, 66]) {
    const buf = await sharp(png).webp({ quality }).toBuffer();
    if (buf.length <= MAX_KB * 1024) { writeFileSync(abs(out), buf); return; }
  }
  throw new Error(`${out}: auch mit Qualitaet 66 ueber ${MAX_KB} KB`);
}

mkdirSync(abs(OUT_DIR), { recursive: true });
for (const [id, b] of Object.entries(config)) {
  const src = abs(`${SRC_DIR}/${b.src}`);
  await save(await place(src, b.focus, b.wide, WIDE, b.brightness), `${OUT_DIR}/${id}-w.webp`);
  await save(await place(src, b.focus, b.mobile, MOBILE, b.brightness), `${OUT_DIR}/${id}-m.webp`);
  // Kachel: Blickpunkt in der Mitte, Ausschnitt 720 px breit aus dem Quellbild.
  await save(await place(src, b.focus, { scale: 480 / (b.thumbWidth ?? 720), at: [0.5, 0.44] }, THUMB, b.brightness), `${OUT_DIR}/${id}-t.webp`);
}
writeFileSync(abs(LOGIN.out), await sharp(abs(LOGIN.src)).resize(LOGIN.width).webp({ quality: 54 }).toBuffer());
writeFileSync(abs(RIOT.out), await sharp(abs(RIOT.src)).trim().resize({ height: RIOT.height }).png({ palette: true }).toBuffer());

const big = tooBig();
if (big.length) { console.error('Zu gross:', big.join(', ')); process.exit(1); }
writeFileSync(abs(STAMP), JSON.stringify(currentState(), null, 2) + '\n');
console.log(`${outputs.length} Dateien, ${Math.round(outputs.reduce((s, p) => s + statSync(abs(p)).size, 0) / 1024)} KB.`);

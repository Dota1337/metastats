// Waechter im Repo fuer die Box-Kopie (Migration 0133, Plan 11.12.2026):
//  - Die Funktions-Zwillinge auf der Box (supa_copy.*) muessen denselben Rumpf
//    und dieselbe Signatur haben wie die letzte Supabase-Migration, die die
//    Funktion definiert. Wer auf Supabase eine neue Fassung einspielt, muss im
//    selben Commit die Box-Zwillingsmigration mitliefern.
//  - supa_copy darf nur in Dateien mit dem Kopf „HETZNER-LOCAL-PG ONLY" stehen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeFnBody, GUARD_FUNCTIONS } from './box-comp-copy.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HETZNER = 'HETZNER-LOCAL-PG ONLY';
const read = rel => readFileSync(resolve(ROOT, rel), 'utf8').replace(/\r/g, '');
const sqlFiles = dir => readdirSync(resolve(ROOT, dir)).filter(f => f.endsWith('.sql')).sort().map(f => `${dir}/${f}`);
const MIGRATIONS = sqlFiles('supabase/migrations');

/** Kopf (bis zum Rumpf, Leerraum zusammengefasst, klein) und Rumpf der Definition von schema.name in sql, oder null. */
function definition(sql, schema, name) {
  const re = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${schema}\\.${name}\\s*\\(`, 'ig');
  let m;
  let last = null;
  while ((m = re.exec(sql))) last = m;
  if (!last) return null;
  const tagM = /\$([a-z_]*)\$/i.exec(sql.slice(last.index));
  const tag = tagM[0];
  const bodyStart = last.index + tagM.index + tag.length;
  const bodyEnd = sql.indexOf(tag, bodyStart);
  const head = sql.slice(last.index, last.index + tagM.index)
    .replace(new RegExp(`${schema}\\.`, 'i'), '')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  return { head, body: sql.slice(bodyStart, bodyEnd) };
}

function latest(schema, name, { hetzner }) {
  for (const f of [...MIGRATIONS].reverse()) {
    const sql = read(f);
    if (sql.includes(HETZNER) !== hetzner) continue;
    const d = definition(sql, schema, name);
    if (d) return { file: f, ...d };
  }
  return null;
}

for (const name of GUARD_FUNCTIONS) {
  test(`Box-Zwilling ${name}: Rumpf und Signatur wie die letzte Supabase-Fassung`, () => {
    const supa = latest('public', name, { hetzner: false });
    const box = latest('supa_copy', name, { hetzner: true });
    assert.ok(supa, `keine Supabase-Migration definiert public.${name}`);
    assert.ok(box, `keine Box-Migration definiert supa_copy.${name}`);
    assert.equal(normalizeFnBody(box.body), normalizeFnBody(supa.body),
      `${box.file} weicht von ${supa.file} ab — Box-Zwillingsmigration nachziehen (Kopf ${HETZNER})`);
    assert.equal(box.head, supa.head, `Signatur/Rueckgabe in ${box.file} ≠ ${supa.file}`);
  });
}

test('supa_copy nur in Box-Dateien (HETZNER-LOCAL-PG ONLY)', () => {
  const bad = [...MIGRATIONS, ...sqlFiles('supabase/rollback')]
    .filter(f => /supa_copy/.test(read(f)) && !read(f).includes(HETZNER));
  assert.deepEqual(bad, []);
});

test('Box-Migration legt auf Supabase-Namen nie eine public-Tabelle an', () => {
  const sql = read('supabase/migrations/0133_box_comp_copy.sql');
  assert.doesNotMatch(sql, /create\s+table\s+(public\.)?tft_daily_comp_stats\b/i);
  assert.match(sql, /create table supa_copy\.tft_daily_comp_stats/);
  assert.match(sql, /cluster_key text collate "en-US-x-icu" not null/, 'Standard-Sortierung wie Supabase (ICU en-US)');
  for (const t of ['tft_daily_comp_stats', 'copy_state', 'meta']) {
    assert.match(sql, new RegExp(`create table supa_copy\\.${t} \\([\\s\\S]*?\\) tablespace tft_cold;`), `${t} auf tft_cold`);
  }
  assert.doesNotMatch(sql, /\bset search_path\b[^;]*\n\s*as \$function\$/i, 'kein SET an der Funktion (sonst kein Einbetten)');
});

test('Sicherung der Box laesst die Daten der Kopie aus', () => {
  assert.match(read('infra/hetzner/metastats-pg-backup.sh'), /--exclude-table-data='supa_copy\.\*'/);
});

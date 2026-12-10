#!/usr/bin/env node
// Runs a single .sql file against DATABASE_URL (Supabase Postgres),
// statement-by-statement, printing any rows returned. Unlike the former
// apply-supabase-migrations.mjs (removed 24.10.2026: it replayed every
// migration and restored old read rules) this does NOT re-run every migration — it
// executes exactly the file you pass, so it's safe for one-off DDL / perf
// migrations / diagnostics.
//
// Usage:
//   node scripts/db-exec.mjs supabase/migrations/0020_xxx.sql
//   node scripts/db-exec.mjs /tmp/diag.sql

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { splitStatements } from './lib/sql-split.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

function readEnv() {
  const envPath = resolve(__dirname, '..', '.env.local');
  if (!existsSync(envPath)) return {};
  const env = {};
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

// Supabase passwords often contain reserved URL chars (#, @, …). pg's URL
// parser rejects those unless percent-encoded, so re-encode the password.
function encodePasswordInPgUrl(url) {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd < 0) return url;
  const after = url.slice(schemeEnd + 3);
  const atIdx = after.lastIndexOf('@');
  if (atIdx < 0) return url;
  const userinfo = after.slice(0, atIdx);
  const rest = after.slice(atIdx);
  const colonIdx = userinfo.indexOf(':');
  if (colonIdx < 0) return url;
  const user = userinfo.slice(0, colonIdx);
  const pass = userinfo.slice(colonIdx + 1);
  return `${url.slice(0, schemeEnd + 3)}${user}:${encodeURIComponent(pass)}${rest}`;
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node scripts/db-exec.mjs <file.sql>');
    process.exit(1);
  }
  const env = { ...process.env, ...readEnv() };
  const dbUrl = env.SUPABASE_DB_URL || env.DATABASE_URL;
  if (!dbUrl) { console.error('ERROR: DATABASE_URL not set'); process.exit(1); }

  const sql = readFileSync(resolve(file), 'utf8');
  const statements = splitStatements(sql);

  // pg-timeout: Handwerkzeug fuer Migrationen/Abfragen von Hand, Frist je Aufruf per SQL
  const client = new pg.Client({ connectionString: encodePasswordInPgUrl(dbUrl), ssl: { rejectUnauthorized: false } });
  await client.connect();
  let failures = 0;
  try {
    for (const stmt of statements) {
      const head = stmt.split('\n')[0].slice(0, 90);
      try {
        const res = await client.query(stmt);
        if (Array.isArray(res.rows) && res.rows.length > 0) {
          console.log(`\n▶ ${head}`);
          console.dir(res.rows, { depth: null, maxArrayLength: 50 });
        } else {
          console.log(`✓ ${head}  (${res.rowCount ?? 0} rows)`);
        }
      } catch (e) {
        failures++;
        console.error(`✗ ${head}\n    ${e.message}`);
      }
    }
  } finally {
    await client.end();
  }
  console.log(`\nDone. ${statements.length} statement(s), ${failures} failure(s).`);
  if (failures > 0) process.exit(1);
}

// Nur ausfuehren, wenn direkt aufgerufen — ein Import darf keine
// DB-Verbindung aufmachen (der Splitter liegt seit 10.12.2026 in lib/sql-split.mjs).
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch(err => { console.error('FATAL:', err.message); process.exit(1); });
}

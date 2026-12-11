// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Hetzner-Postgres: EIN Pool fuer alle Pruefarten (closePools setzt ihn zurueck).
// Importiert nie contracts.mjs (kein Ring).


// ---------------------------------------------------------------- Hetzner

let pgPoolPromise = null;
export async function hetznerPool() {
  if (!pgPoolPromise) {
    pgPoolPromise = (async () => {
      const { default: pg } = await import('pg');
      const url = process.env.DATABASE_URL;
      if (!url) throw new Error('DATABASE_URL fehlt');
      // pg-timeout: lokale Box-Datenbank (DATABASE_URL), kein Pooler dazwischen
      const pool = new pg.Pool({ connectionString: url, max: 2, statement_timeout: 30_000 });
      pool.on('error', (e) => console.error(`DB-Verbindung verworfen: ${e.message}`));
      return pool;
    })();
  }
  return pgPoolPromise;
}

export async function closePools() {
  if (pgPoolPromise) {
    const pool = await pgPoolPromise.catch(() => null);
    if (pool) await pool.end().catch(() => {});
    pgPoolPromise = null;
  }
}

export async function pgMaxDate(table, col, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(`select max(${col}) as m from ${table} where true${and}`);
  const v = r.rows[0]?.m;
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export async function pgMaxDateBefore(table, col, before, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select max(${col}) as m from ${table} where ${col} < $1::date${and}`,
    [before],
  );
  const v = r.rows[0]?.m;
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export async function pgDistinctDays(table, col, from) {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select distinct ${col}::date as d from ${table} where ${col} >= $1::date order by d`,
    [from],
  );
  return r.rows.map(x => (x.d instanceof Date ? x.d.toISOString().slice(0, 10) : String(x.d)));
}

export async function pgCountAll(table) {
  const pool = await hetznerPool();
  const r = await pool.query(`select count(*)::int as c from ${table}`);
  return r.rows[0].c;
}

export async function pgCountOnDay(table, col, day, and = '') {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select count(*)::int as c from ${table} where ${col}::date = $1::date${and}`,
    [day],
  );
  return r.rows[0].c;
}

export async function pgCountInRange(table, col, from, to) {
  const pool = await hetznerPool();
  const r = await pool.query(
    `select count(*)::int as c from ${table}
      where ${col}::date >= $1::date and ${col}::date <= $2::date`,
    [from, to],
  );
  return r.rows[0].c;
}

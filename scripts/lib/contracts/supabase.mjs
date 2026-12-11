// Teil der Vertragspruefung (scripts/lib/contracts.mjs, aufgeteilt am 10.12.2026).
// Supabase ueber REST (ueberall gleich, siehe Kopf von contracts.mjs).
// Importiert nie contracts.mjs (kein Ring).


// ---------------------------------------------------------------- Supabase

export function supaHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY fehlt');
  return { apikey: key, Authorization: `Bearer ${key}` };
}

export function supaBase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL fehlt');
  return `${url}/rest/v1`;
}

export async function supaGet(path, extraHeaders = {}) {
  const res = await fetch(`${supaBase()}/${path}`, {
    headers: { ...supaHeaders(), ...extraHeaders },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Supabase HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res;
}

/** Neuester Wert einer Datums-/Timestamp-Spalte, als YYYY-MM-DD. */
export async function supaMaxDate(table, col, filter = '') {
  const res = await supaGet(`${table}?select=${col}${filter}&order=${col}.desc.nullslast&limit=1`);
  const rows = await res.json();
  const v = rows[0]?.[col];
  return v ? String(v).slice(0, 10) : null;
}

/** Neuester Tag STRIKT vor `before` (YYYY-MM-DD), als YYYY-MM-DD. */
export async function supaMaxDateBefore(table, col, before, filter = '') {
  const res = await supaGet(
    `${table}?select=${col}&${col}=lt.${before}${filter}&order=${col}.desc.nullslast&limit=1`,
  );
  const rows = await res.json();
  const v = rows[0]?.[col];
  return v ? String(v).slice(0, 10) : null;
}

export async function supaCount(table, filter = '') {
  // limit=0 + count=exact: nur der Zaehl-Kopf, kein Inhalt (2 B statt einer
  // ganzen Zeile). Nicht HEAD: PostgREST ignoriert dort Range und rechnet bis
  // 1000 Zeilen, und Fehler kommen ohne Text an (gemessen 10.12.2026).
  const res = await supaGet(`${table}?select=*${filter}&limit=0`, {
    Prefer: 'count=exact',
  });
  const cr = res.headers.get('content-range'); // "*/12345"
  const total = cr?.split('/')?.[1];
  if (!total || total === '*') throw new Error(`kein content-range für ${table}`);
  return Number(total);
}

/** Distinct-Tage ab `from`, als YYYY-MM-DD. Paginiert, damit grosse Tabellen nicht abschneiden. */
export async function supaDistinctDays(table, col, from) {
  const seen = new Set();
  const PAGE = 1000;
  for (let offset = 0; offset < 200_000; offset += PAGE) {
    const res = await supaGet(
      `${table}?select=${col}&${col}=gte.${from}&order=${col}.asc&limit=${PAGE}&offset=${offset}`,
    );
    const rows = await res.json();
    for (const row of rows) if (row[col]) seen.add(String(row[col]).slice(0, 10));
    if (rows.length < PAGE) break;
  }
  return [...seen];
}

/**
 * Ruft eine Postgres-Funktion über PostgREST auf.
 *
 * Der Weg über ein RPC ist kein Umweg, sondern der einzige: PostgREST kann
 * weder GROUP BY noch regexp_replace, und Aggregate wie die Familien-Abdeckung
 * lassen sich nicht aus Einzelabfragen zusammenstückeln, ohne die Aggregation
 * ein zweites Mal in JS nachzubauen — und damit zwei Definitionen derselben
 * Kennzahl zu haben, die auseinanderlaufen.
 */
export async function supaRpc(fn, args) {
  const res = await fetch(`${supaBase()}/rpc/${fn}`, {
    method: 'POST',
    headers: { ...supaHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Supabase RPC ${fn} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return res.json();
}

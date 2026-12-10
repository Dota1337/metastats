// Passwoerter mit Sonderzeichen brechen den URL-Parser von pg — das Passwort
// wird deshalb einmal sauber kodiert (bereits kodierte bleiben gleich).
export function encodePasswordInPgUrl(url) {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd < 0) return url;
  const after = url.slice(schemeEnd + 3);
  const atIdx = after.lastIndexOf('@');
  if (atIdx < 0) return url;
  const userinfo = after.slice(0, atIdx);
  const colon = userinfo.indexOf(':');
  if (colon < 0) return url;
  const user = userinfo.slice(0, colon);
  const pass = userinfo.slice(colon + 1);
  let decoded = pass;
  try { decoded = decodeURIComponent(pass); } catch { /* roh lassen */ }
  return `${url.slice(0, schemeEnd + 3)}${user}:${encodeURIComponent(decoded)}@${after.slice(atIdx + 1)}`;
}

/** Host ohne Port, klein geschrieben; null, wenn die URL keinen hat. */
export function pgUrlHost(url) {
  const s = String(url ?? '');
  const schemeEnd = s.indexOf('://');
  if (schemeEnd < 0) return null;
  const after = s.slice(schemeEnd + 3);
  // Das Passwort darf '/', '?' oder '@' enthalten — deshalb ab dem LETZTEN '@'
  // lesen, genau wie encodePasswordInPgUrl.
  const authority = after.slice(after.lastIndexOf('@') + 1).split(/[/?#]/)[0];
  const host = authority.startsWith('[')
    ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.replace(/:\d*$/, '');
  return host ? host.toLowerCase() : null;
}

const SUPABASE_HOST_RE = /(^|\.)supabase\.(co|com)$/;

/**
 * Zeitgrenze je Abfrage, die auch ueber den Supabase-Pooler ankommt.
 *
 * Warum nicht die pg-Option `statement_timeout`: pg schickt sie als
 * Startparameter (node_modules/pg/lib/client.js), und Supavisor verwirft ihn.
 * Gemessen 12.11.2026 ueber den Pooler (Port 5432) mit Option 600000:
 * `current_setting('statement_timeout')` = 2min, der Server-Standard. Folge:
 * freeze-marketvalue-peaks scheiterte jedes ~3. Mal nach 2 min, lol-builds
 * bei langsamer Datenbank. Direkt an der Box-PG wirkt die Option, ein `SET`
 * nach dem Verbinden wirkt ueberall — deshalb dieser Weg fuer beide.
 *
 * `pgStatementTimeout(ms)` liefert die Pool-Option `onConnect` (pg-pool wartet
 * sie ab, bevor der Client herausgegeben wird; scheitert sie, bekommt der
 * Aufrufer den Fehler statt still 2 min). Fuer einen einzelnen pg.Client:
 * nach `connect()` `await applyStatementTimeout(client, ms)`.
 */
export function statementTimeoutValue(ms) {
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new Error(`statement_timeout braucht eine positive ganze Zahl in ms, nicht ${ms}`);
  }
  return String(ms);
}

export async function applyStatementTimeout(client, ms) {
  const value = statementTimeoutValue(ms);
  await client.query("select set_config('statement_timeout', $1, false)", [value]);
}

export function pgStatementTimeout(ms) {
  statementTimeoutValue(ms); // ungueltige Werte schon beim Bau des Pools melden
  return { onConnect: (client) => applyStatementTimeout(client, ms) };
}

/**
 * Grenzen auf UNSERER Seite fuer einen Supabase-Client. Anlass: die
 * Vorab-Rechnung im Publisher hing vom 07.12.2026 09:08 bis 09.12. 06:49 UTC
 * und am 09.12. erneut 7 h auf einer offenen Verbindung, ohne eine Zeile im
 * Protokoll. statement_timeout hilft dort nicht: bei einer halboffenen
 * Verbindung sieht der Server die Abfrage nie.
 *   - query_timeout: pg gibt nach queryMs auf. Immer groesser als statementMs,
 *     damit der Server zuerst sauber abbricht (57014) und die Verbindung
 *     nutzbar bleibt.
 *   - keepAlive mit 30 s Anfangsverzoegerung: ohne Angabe setzt pg 0
 *     (node_modules/pg/lib/client.js:82), dann gilt der Box-Wert 7200 s und
 *     ein toter Partner faellt erst nach gut 2 h auf.
 *   - Nach „Query read timeout“ bleibt die aktive Abfrage auf der Verbindung
 *     (client.js:640-660), jede Folgeabfrage wartete wieder die volle Frist.
 *     guardPgClient beendet den Client deshalb sofort; end() zerstoert bei
 *     aktiver Abfrage den Socket, danach scheitert jede Folgeabfrage sofort.
 *   - error-Listener: ein toter Socket kommt als 'error'-Ereignis an und
 *     beendet ohne Listener den ganzen Prozess.
 * Notschalter PG_CLIENT_TIMEOUTS=0: Optionen wie vor dem 09.12. (ohne
 * query_timeout und keepAlive), statement_timeout per SET bleibt.
 */
export const PG_KEEPALIVE_DELAY_MS = 30_000;
export const PG_IDLE_TX_MS = 300_000;

const clientLimitsOn = () => process.env.PG_CLIENT_TIMEOUTS !== '0';

export function isQueryReadTimeout(err) {
  return /Query read timeout/i.test(String(err?.message ?? ''));
}

/** Optionen fuer new pg.Client: Standardwerte, dann die des Aufrufers, dann die Grenzen. */
export function supabaseClientOptions({ statementMs, queryMs, ...rest }) {
  statementTimeoutValue(statementMs);
  if (!Number.isInteger(queryMs) || queryMs <= statementMs) {
    throw new Error(`query_timeout ${queryMs} muss groesser sein als statement_timeout ${statementMs}`);
  }
  const base = { ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15_000, ...rest };
  if (!clientLimitsOn()) return base;
  return { ...base, keepAlive: true, keepAliveInitialDelayMillis: PG_KEEPALIVE_DELAY_MS, query_timeout: queryMs };
}

/**
 * error-Listener + Client beenden nach „Query read timeout“. Gibt den Client zurueck.
 * onLost (optional): wird gerufen, sobald die Verbindung nicht mehr nutzbar ist
 * (stumme DB, Socket-Fehler, Verbindungsende) — der Aufrufer erkennt den Verlust
 * so auch dann, wenn ein spaeterer Fehler („Client was closed …“) den ersten
 * verdeckt (Vorab-Rechnung 10.12.2026).
 */
export function guardPgClient(client, { label = 'pg', log = (m) => console.error(m), onLost = null } = {}) {
  client.on('error', (err) => {
    onLost?.(err);
    log(`[${label}] Verbindung verworfen: ${err.message}`);
  });
  if (onLost) client.on('end', () => onLost(null));
  if (!clientLimitsOn()) return client;
  const query = client.query.bind(client);
  client.query = (...args) => {
    const res = query(...args);
    if (!res || typeof res.then !== 'function') return res;
    return res.catch((err) => {
      if (isQueryReadTimeout(err)) {
        onLost?.(err);
        log(`[${label}] keine Antwort der Datenbank — Verbindung wird geschlossen`);
        client.end().catch(() => {});
      }
      throw err;
    });
  };
  return client;
}

/** statement_timeout und idle_in_transaction_session_timeout per SET (wirkt auch ueber den Pooler). */
export async function applySessionLimits(client, { statementMs, idleTxMs = PG_IDLE_TX_MS, queryMs = null }) {
  const text = "select set_config('statement_timeout', $1, false), set_config('idle_in_transaction_session_timeout', $2, false)";
  const values = [statementTimeoutValue(statementMs), statementTimeoutValue(idleTxMs)];
  // queryMs (optional): eigene kurze Client-Frist nur fuer dieses SET.
  if (queryMs != null) await client.query({ text, values, query_timeout: queryMs });
  else await client.query(text, values);
}

/**
 * Verbundener Supabase-Client mit allen Grenzen. Client = pg.Client (als
 * Parameter, damit diese Datei ohne pg testbar bleibt). Scheitert das
 * Verbinden oder das SET, wird der Client beendet und der Fehler geworfen.
 */
export async function connectSupabaseClient({ Client, statementMs, queryMs, idleTxMs, label, log, ...rest }) {
  const client = guardPgClient(new Client(supabaseClientOptions({ statementMs, queryMs, ...rest })), { label, log });
  try {
    await client.connect();
    await applySessionLimits(client, { statementMs, idleTxMs });
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
  return client;
}

/**
 * Verbindung zur Supabase-Datenbank, in der die Tagesstatistik (tft_daily_*)
 * liegt. Auf der Box zeigt DATABASE_URL auf die Hetzner-PG (127.0.0.1), nur
 * SUPABASE_DB_URL auf Supabase — ein blindes `SUPABASE_DB_URL || DATABASE_URL`
 * landete dort ohne SUPABASE_DB_URL still in der falschen Datenbank. Deshalb:
 * SUPABASE_DB_URL zuerst; DATABASE_URL nur, wenn ihr Host erkennbar Supabase
 * ist; sonst ein Fehler mit dem Host (nie mit dem Passwort).
 */
export function supabasePgUrl(env = process.env) {
  const own = String(env.SUPABASE_DB_URL ?? '').trim();
  if (own) {
    if (!pgUrlHost(own)) throw new Error('SUPABASE_DB_URL ist keine Postgres-URL mit Host');
    return encodePasswordInPgUrl(own);
  }
  const generic = String(env.DATABASE_URL ?? '').trim();
  if (!generic) throw new Error('weder SUPABASE_DB_URL noch DATABASE_URL gesetzt');
  const host = pgUrlHost(generic);
  if (!host || !SUPABASE_HOST_RE.test(host)) {
    throw new Error(`DATABASE_URL zeigt nicht auf Supabase (Host ${host ?? 'fehlt'}) — SUPABASE_DB_URL setzen`);
  }
  return encodePasswordInPgUrl(generic);
}

// Alarm fuer rote Laufzeit-Vertraege — geteilte, reine Logik.
//
// Ablauf: die Box schreibt taeglich 23:00 UTC contracts-status.json
// (check-contracts.mjs). refresh-api gibt eine GEKUERZTE Fassung unter
// GET /contracts-status heraus (redactReport), eine GitHub-Action holt sie um
// 23:30 und legt pro rotem Vertrag eine Aufgabe an (decide). Eine Aufgabe allein
// schickt keine Mail: GitHub benachrichtigt nur Zustaendige und Beobachter, und
// das Repo hat keine Beobachter. Darum weist der Lauf jede Aufgabe dem Besitzer zu
// (assignTargets, assignOwner).
//
// Gelb (`warn`) bekommt ebenfalls eine Aufgabe, betitelt mit "(Warnung)": eine
// Mail beim ersten Mal und je neuem Grund, danach Ruhe. Gelb zaehlt nicht fuer
// die Sammel-Aufgabe — die soll eine gemeinsame Ursache fuer Ausfaelle zeigen.
//
// Das Repo ist oeffentlich. Deshalb verlaesst `detail` die Box nur, wo es
// harmlos ist: Fehlertexte (err.message kann Host/Port enthalten), volle URLs
// des endpoint-Typs und die Tabellenliste des Sicherheitsvertrags bleiben dort.
// Der Sicherheitsvertrag bekommt zudem einen Titel ohne Kennung.
//
// Zum Box-Weg gibt es kein HTTPS. Das Token geht deshalb nie ueber die Leitung:
// die Anfrage traegt einen Zeitstempel und dessen HMAC.

import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { assignOwner, sameLogin } from './gh-issues.mjs';

export const LABEL = 'contract-broken';
export const BUNDLE_AT = 6;          // ab so vielen roten: eine Sammel-Aufgabe
// Veraltet = der Stand stammt von vor dem letzten faelligen Pruef-Termin
// (metastats-contracts.timer 23:00 UTC, bis 2 min Versatz + 1 min Genauigkeit,
// Lauf bis 20 min (TimeoutStartSec=1200) → faellig ab 23:25, Melder 23:30).
// Bis 10.12.2026 galt „aelter als 30 h“: eine ausgefallene Nacht fiel so erst
// in der zweiten Nacht auf. contracts-alert.test.mjs prueft die Kette aus den
// Unit-Dateien und dem Workflow.
export const SLOT_UTC_HOUR = 23;
export const SLOT_GRACE_MIN = 25;
export const GREEN_TO_CLOSE = 2;     // gegen Flattern (tft/ladder-daily war einen Tag rot)

/** Letzter faelliger Pruef-Termin (ms) vor `now`. */
export function lastDueSlot(now) {
  const d = new Date(now);
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), SLOT_UTC_HOUR);
  return now >= today + SLOT_GRACE_MIN * 60_000 ? today : today - 86_400_000;
}
export const SIG_WINDOW_MS = 5 * 60_000;

// Sicherheitsvertraege: kein Grund, keine Kennung in der oeffentlichen Aufgabe.
// Zusaetzlich gilt jede Kennung mit `sicherheit/` als geheim (logic-flow-critic
// 13.12.2026: ein neuer Typ darf nicht still oeffentlich berichten).
export const SENSITIVE_TYPES = new Set(['anon-lockout', 'supabase-auth-keys', 'vercel-env']);
export const isSensitive = (id, type) => SENSITIVE_TYPES.has(type) || String(id || '').startsWith('sicherheit/');

/**
 * Verdeckte Kennung fuer einen Sicherheitsvertrag. Bis 13.12.2026 stand in der
 * Aufgaben-Markierung sha256(Kennung) — aus dem oeffentlichen contracts.json
 * nachrechenbar, also war ablesbar, WELCHE Sicherheitspruefung rot ist
 * (Sicherheitspruefer 13.12.). Mit dem HMAC ueber CONTRACTS_READ_TOKEN bleibt
 * der Schluessel stabil (Aufgabe wird wiedergefunden), ist aber nicht ablesbar.
 */
export const hiddenId = (secret, id) => (secret
  ? `sicherheit-${createHmac('sha256', secret).update(`contract-id ${id}`).digest('hex').slice(0, 12)}`
  : 'sicherheit-verdeckt');
const RED = new Set(['broken', 'error']);

// ---- Signatur -------------------------------------------------------------

export function sign(token, ts) {
  return createHmac('sha256', token).update(`GET /contracts-status ${ts}`).digest('hex');
}

export function verifySignature(token, tsHeader, sigHeader, now = Date.now()) {
  if (!token || !tsHeader || !sigHeader) return false;
  const ts = Number(tsHeader);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIG_WINDOW_MS) return false;
  const want = Buffer.from(sign(token, String(tsHeader)), 'hex');
  const got = Buffer.from(String(sigHeader), 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

// ---- Kuerzen auf der Box --------------------------------------------------

// typeById kommt aus infra/contracts.json. Unbekannte Kennung = vorsichtig:
// kein Grund, aber auch nicht als Sicherheitsvertrag markiert.
export function redactReport(report, typeById, { secret } = {}) {
  return {
    checkedAt: report.checkedAt,
    summary: report.summary,
    results: (report.results || []).map((r) => {
      const type = typeById.get(r.id);
      const sensitive = isSensitive(r.id, type);
      let reason = null;
      if (r.status === 'error') reason = 'Pruefung fehlgeschlagen (Fehlertext auf der Box)';
      else if ((r.status === 'broken' || r.status === 'warn') && !sensitive) {
        if (type === 'endpoint') reason = 'Endpunkt antwortet nicht wie erwartet';
        else if (type !== undefined) reason = r.detail ?? null;
      }
      return { id: sensitive ? hiddenId(secret, r.id) : r.id, status: r.status, sensitive, reason };
    }),
  };
}

// ---- Entscheidung ---------------------------------------------------------

export const keyOf = (id) => createHash('sha256').update(id).digest('hex').slice(0, 12);
const reasonKey = (s) => (s || '').replace(/\d+/g, '#');

const MARK = /<!-- ms-contract (\{.*?\}) -->/;
export function parseMarker(body) {
  const m = MARK.exec(body || '');
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
export function withMarker(text, state) {
  return `${text}\n\n<!-- ms-contract ${JSON.stringify(state)} -->`;
}
const textOf = (body) => (body || '').replace(MARK, '').trimEnd();

const boxHint = (id) => 'Details auf der Box: `node scripts/check-contracts.mjs' + (id ? ` --id ${id}` : '') + '`';
const BOX_HINT = boxHint();

function contractIssue(r, checkedAt) {
  const warn = r.status === 'warn';
  if (r.sensitive) {
    return {
      title: '[Vertrag] Handlungsbedarf, Details auf der Box',
      text: `Eine Pruefung ist ${warn ? 'gelb' : 'rot'} (Stand ${checkedAt}).\n\n${BOX_HINT}`,
    };
  }
  return {
    title: `[Vertrag] ${r.id}${warn ? ' (Warnung)' : ''}`,
    text: `Vertrag \`${r.id}\` ist ${warn ? 'gelb (Warnung, kein Ausfall)' : 'rot'} (Stand ${checkedAt}).\n\nGrund: ${r.reason || 'Details auf der Box'}\n\n${boxHint(r.id)}`,
  };
}

const DEADMAN = {
  unreachable: { key: '__unreachable', title: '[Vertrag] Pruefung nicht erreichbar' },
  stale: { key: '__stale', title: '[Vertrag] Pruefung laeuft nicht' },
};
const BUNDLE_KEY = '__bundle';

// issues: [{number, state:'open'|'closed', title, body}] mit Label LABEL.
// input: {kind:'unreachable', why} | {kind:'report', report, now}
// Rueckgabe: Liste von Operationen, die run() gegen GitHub ausfuehrt.
export function decide(input, issues) {
  const ops = [];
  const byKey = new Map();
  for (const i of issues) {
    const st = parseMarker(i.body);
    if (!st?.key) continue;
    const cur = byKey.get(st.key);
    // offene Aufgabe gewinnt, sonst die juengste
    if (!cur || (i.state === 'open' && cur.issue.state !== 'open')
        || (i.state === cur.issue.state && i.number > cur.issue.number)) {
      byKey.set(st.key, { issue: i, st });
    }
  }
  const isOpen = (k) => byKey.get(k)?.issue.state === 'open';

  // level: 'red' | 'warn'. Alte Marker ohne level stammen aus der Zeit vor
  // Gelb und waren immer rot.
  const openOrCreate = (key, title, text, state = {}) => {
    const hit = byKey.get(key);
    const st = { key, green: 0, ...state };
    const level = state.level ?? 'red';
    const word = level === 'warn' ? 'gelb' : 'rot';
    if (!hit) return ops.push({ op: 'create', title, body: withMarker(text, st) });
    const edit = (body, withTitle) => ops.push({
      op: 'edit', number: hit.issue.number, body, ...(withTitle && title !== hit.issue.title ? { title } : {}),
    });
    if (hit.issue.state === 'closed') {
      ops.push({ op: 'reopen', number: hit.issue.number, comment: `Wieder ${word}.\n\n${text}` });
      return edit(withMarker(text, st), true);
    }
    // offen: nur bei neuem Grund oder neuer Stufe kommentieren,
    // Gruen-Zaehler immer zuruecksetzen
    const levelChanged = level !== (hit.st.level ?? 'red');
    const changed = levelChanged || (state.reason ?? null) !== (hit.st.reason ?? null);
    if (levelChanged) ops.push({ op: 'comment', number: hit.issue.number, body: `Stufe geaendert, jetzt ${word}:\n\n${text}` });
    else if (changed) ops.push({ op: 'comment', number: hit.issue.number, body: `Grund geaendert:\n\n${text}` });
    if (changed || hit.st.green) edit(withMarker(changed ? text : textOf(hit.issue.body), st), levelChanged);
  };
  const close = (key, why) => {
    if (isOpen(key)) ops.push({ op: 'close', number: byKey.get(key).issue.number, comment: why });
  };

  if (input.kind === 'unreachable') {
    openOrCreate(DEADMAN.unreachable.key, DEADMAN.unreachable.title,
      `Der Vertragsstatus der Box war nicht abrufbar (${input.why}). Laeuft refresh-api samt https-Zugang, ist das Zertifikat gueltig (Vertrag box/tls-zertifikat)?`);
    return ops;
  }
  close(DEADMAN.unreachable.key, 'Box wieder erreichbar.');

  const { report, now } = input;
  const checked = Date.parse(report.checkedAt);
  const slot = lastDueSlot(now);
  if (!Number.isFinite(checked) || checked < slot) {
    openOrCreate(DEADMAN.stale.key, DEADMAN.stale.title,
      `Die letzte Vertragspruefung stammt von vor dem Termin ${new Date(slot).toISOString().slice(0, 16)} UTC (Stand ${report.checkedAt}). Laeuft metastats-contracts.timer?`);
    return ops; // alter Stand: rot/gruen daraus nicht neu bewerten
  }
  close(DEADMAN.stale.key, 'Pruefung laeuft wieder.');

  const results = report.results || [];
  const red = results.filter((r) => RED.has(r.status));

  if (red.length >= BUNDLE_AT) {
    const ids = red.map((r) => (r.sensitive ? '(Sicherheitspruefung)' : r.id)).sort();
    openOrCreate(BUNDLE_KEY, `[Vertrag] ${red.length} Pruefungen rot`,
      `${red.length} Vertraege sind gleichzeitig rot (Stand ${report.checkedAt}) — vermutlich eine gemeinsame Ursache.\n\n${ids.map((i) => `- ${i}`).join('\n')}\n\n${BOX_HINT}`,
      { reason: reasonKey(ids.join(',')) });
    return ops; // keine zusaetzlichen Einzel-Mails
  }
  close(BUNDLE_KEY, 'Weniger als ' + BUNDLE_AT + ' Vertraege rot, Einzel-Aufgaben uebernehmen.');

  const seen = new Set();
  for (const r of results) {
    const key = keyOf(r.id);
    seen.add(key);
    if (RED.has(r.status) || r.status === 'warn') {
      const { title, text } = contractIssue(r, report.checkedAt);
      openOrCreate(key, title, text, {
        reason: r.sensitive ? 'sensitiv' : reasonKey(r.reason),
        level: r.status === 'warn' ? 'warn' : 'red',
      });
    } else if (r.status === 'ok' && isOpen(key)) {
      // Derselbe Stand zaehlt nur einmal: seit die Box den Melder anstoesst,
      // kann er mehrmals auf denselben Bericht treffen (Handlauf, Nachzuegler
      // des Zeitplans) — zwei Laeufe waeren sonst zwei „gruene Naechte“.
      const hit = byKey.get(key);
      if (hit.st.greenAt === report.checkedAt) continue;
      const green = (hit.st.green || 0) + 1;
      if (green >= GREEN_TO_CLOSE) ops.push({ op: 'close', number: hit.issue.number, comment: `${green} Pruefungen in Folge gruen.` });
      else ops.push({ op: 'edit', number: hit.issue.number, body: withMarker(textOf(hit.issue.body), { ...hit.st, green, greenAt: report.checkedAt }) });
    }
    // skipped: weder rot noch gruen, nichts tun
  }
  for (const [key, { issue }] of byKey) {
    if (key.startsWith('__') || seen.has(key) || issue.state !== 'open') continue;
    ops.push({ op: 'close', number: issue.number, comment: 'Vertrag gibt es nicht mehr.' });
  }
  return ops;
}

// ---- Zustaendigkeit --------------------------------------------------------

// Zuweisung und Login-Vergleich stehen in gh-issues.mjs (gemeinsam mit dem
// Fehler-Melder failure-watch.mjs); hier nur weitergereicht.
export { assignOwner };

// Offene und in diesem Lauf wiedergeoeffnete Aufgaben, in denen der Besitzer
// fehlt. Was dieser Lauf schliesst, bleibt draussen, sonst kaeme zu einer
// erledigten Sache noch eine Mail. Ein fehlendes Feld assignees gilt als nicht
// zugewiesen: der POST in assignOwner ersetzt niemanden.
export function assignTargets(ops, issues, owner) {
  const numbersOf = (kind) => new Set(ops.filter((o) => o.op === kind).map((o) => o.number));
  const closing = numbersOf('close');
  const reopening = numbersOf('reopen');
  return issues
    .filter((i) => parseMarker(i.body)?.key)
    .filter((i) => (i.state === 'open' && !closing.has(i.number)) || reopening.has(i.number))
    .filter((i) => !(i.assignees ?? []).some((login) => sameLogin(login, owner)))
    .map((i) => i.number);
}

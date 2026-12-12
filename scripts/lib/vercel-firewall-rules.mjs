// Soll-Regeln der Vercel-Firewall mit eingesetzter Box-Adresse.
// Getrennt von scripts/vercel-firewall.mjs, weil das Skript beim Laden schon
// die Vercel-API ruft — so bleibt das Einsetzen ohne Netz testbar.
import { isIP } from 'node:net';
import { dueDate } from './kill-switches.mjs';

export const BOX_IP_PLACEHOLDER = '${BOX_IP}';

/**
 * Setzt die Box-Adresse in alle Regeln ein. Ohne gueltige IP oder mit uebrig
 * gebliebenem Platzhalter wird abgebrochen — sonst spielte --apply den
 * Platzhalter wortwoertlich ein und die Box verloere ihre Ausnahme.
 * Fehlertexte nennen den Wert nicht.
 * @param {{ rules: unknown[] }} conf
 * @param {string | null | undefined} ip
 */
export function resolveRules(conf, ip) {
  if (!ip || !isIP(ip)) {
    throw new Error('Box-Adresse fehlt oder ist keine IP (HETZNER_HOST oder HETZNER_REFRESH_URL in .env.local)');
  }
  const json = JSON.stringify(conf.rules).split(BOX_IP_PLACEHOLDER).join(ip);
  if (json.includes('${')) throw new Error('firewall.json enthaelt einen unbekannten Platzhalter');
  return JSON.parse(json);
}

// --- Verwaltete Regelsets (Bot Protection u. a.) ----------------------------
// Die Datei legt je Regelset nur active/action fest; pruefen_ab und grund
// bleiben lokal und gehen nie an Vercel.

export const MANAGED_LABEL = { bot_protection: 'Bot Protection', ai_bots: 'AI Bots', owasp: 'OWASP', bot_filter: 'Bot Filter', traffic_sources: 'Traffic Sources', vercel_ruleset: 'Vercel Ruleset' };

/** Soll-Stand je Regelset, so wie er an Vercel geht: aus = {active:false}. */
export function managedRulesWanted(conf) {
  const out = {};
  for (const [id, v] of Object.entries(conf?.managedRules ?? {})) {
    out[id] = v?.active === true ? { active: true, action: v.action } : { active: false };
  }
  return out;
}

/**
 * Abweichungen der verwalteten Regelsets. Fehlt ein Regelset live, gilt es als
 * aus; die Aktion zaehlt nur, wenn es an ist (sonst stuende „Datei aus/log"
 * gegen „live aus" fuer immer als Abweichung da). „Nur in Vercel" meldet nur
 * Regelsets, die live AN sind.
 */
export function managedRulesDrift(want, live) {
  const drift = [];
  for (const [id, w] of Object.entries(want)) {
    const h = live?.[id];
    const have = h?.active === true ? { active: true, action: h.action } : { active: false };
    if (w.active !== have.active || (w.active && w.action !== have.action)) drift.push({ id, want: w, have });
  }
  const liveOnly = Object.entries(live ?? {})
    .filter(([id, h]) => !(id in want) && h?.active === true)
    .map(([id]) => id);
  return { drift, liveOnly };
}

const STRENGTH = { log: 0, challenge: 1, deny: 2 };
/** Verschaerft die Aenderung den Live-Stand (aus/log → challenge/deny)? */
export function isEscalation(want, have) {
  if (!want.active) return false;
  const w = STRENGTH[want.action] ?? 9;
  const h = have.active ? (STRENGTH[have.action] ?? 9) : -1;
  return w > 0 && w > h;
}

/**
 * Stehen die Regeln der Datei live in derselben Reihenfolge? Verglichen wird
 * nur die Abfolge der Namen, die auf beiden Seiten vorkommen.
 */
export function orderMatches(wantNames, liveNames) {
  const both = new Set(wantNames.filter((n) => liveNames.includes(n)));
  const a = wantNames.filter((n) => both.has(n));
  const b = liveNames.filter((n) => both.has(n));
  return a.every((n, i) => n === b[i]);
}

// --- Pruefdatum (Muster infra/kill-switches.json) --------------------------

/**
 * Eintraege (Regelsets und Regeln) mit erreichtem pruefen_ab.
 * @returns {{ name: string, faellig_seit: string }[]}
 */
export function firewallReminders(conf, today, set = null) {
  const items = [
    ...Object.entries(conf?.managedRules ?? {}).map(([id, v]) => ({ name: MANAGED_LABEL[id] ?? id, pruefen_ab: v?.pruefen_ab })),
    ...(conf?.rules ?? []).map((r) => ({ name: r.name, pruefen_ab: r.pruefen_ab })),
  ];
  return items
    .map((i) => ({ name: i.name, faellig_seit: dueDate(i.pruefen_ab, set) }))
    .filter((i) => i.faellig_seit && today >= i.faellig_seit);
}

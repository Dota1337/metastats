// Bewertung fuer scripts/vercel-firewall-report.mjs — ohne Netz testbar.
//
// Ampel fuer die Pruefseiten-Regeln (seit 16.12.2026, Plan-Archiv „Weg 2"):
//   ROT  (Exit 1) — eine Pruefseite trifft ein Netz ausserhalb der Regel oder
//                   einen eigenen Abruf → sofort `node scripts/vercel-firewall.mjs --notaus`
//   GELB          — Programme bestehen die Pruefseite offenbar (viele Abrufe nach
//                   der Pruefung durchgelassen) → Sperre erwaegen, nur mit jemandem am Rechner
//   GRUEN         — Pruefseite trifft nur die Zielnetze, eigene Abrufe frei
// Die Besucher aus Suchmaschinen je Tag stehen nur als Info dabei: sie schwanken
// von Tag zu Tag um ±20 % und sinken seit Anfang Dezember (data-skeptic 16.12.),
// als Abbruchregel taugen sie nicht.

/** Regeln von Vercel selbst (nicht unsere): Treffer dort sind kein Befund. */
export const SYSTEM_RULES = new Set(['DDoS Mitigation', 'Crawler Ruleset']);

/** Netz-Nummer aus der Zeile einer Top-Liste („GTT Communications Inc. (3257)"). */
export function asnOf(row) {
  const m = String(row?.label ?? row?.value ?? '').match(/\((\d+)\)\s*$/);
  return m ? m[1] : null;
}

/** Netz-Nummern, auf die eine Regel zielt (geo_as_number inc). */
export function ruleAsns(rule) {
  const out = new Set();
  for (const g of rule?.conditionGroup ?? []) {
    for (const c of g.conditions ?? []) {
      if (c.type === 'geo_as_number' && Array.isArray(c.value) && !c.neg) for (const v of c.value) out.add(String(v));
    }
  }
  return out;
}

/** Exakte Browser-Kennung einer Regel (user_agent eq) oder null. */
export function ruleUserAgent(rule) {
  for (const g of rule?.conditionGroup ?? []) {
    for (const c of g.conditions ?? []) if (c.type === 'user_agent' && c.op === 'eq' && !c.neg) return c.value;
  }
  return null;
}

/** Live-Regeln mit Pruefseite oder Sperre. */
export function blockingRules(live) {
  return (live?.rules ?? []).filter((r) => r.active !== false && ['challenge', 'deny'].includes(r.action?.mitigate?.action));
}

const LEVEL = { gruen: 0, gelb: 1, rot: 2 };
const worse = (a, b) => (LEVEL[b] > LEVEL[a] ? b : a);

/**
 * Eine Pruefseiten-Regel.
 * @param {{ name: string, expectedAsns: Set<string>, hitAsnRows: {label?:string,value?:string,total:number}[],
 *           effectStats: Record<string, number> }} r
 *   hitAsnRows  Netze der Abrufe, die die Regel getroffen hat (traffic list --rule <id> --dimension asn)
 *   effectStats Aktionen aller Abrufe aus den Zielnetzen (mit Kennung) im Zeitraum
 */
export function judgeRule({ name, expectedAsns, hitAsnRows, effectStats }) {
  const out = { name, level: 'gruen', lines: [] };
  const foreign = (hitAsnRows ?? []).filter((r) => r.total > 0 && expectedAsns.size && !expectedAsns.has(asnOf(r)));
  if (foreign.length) {
    out.level = 'rot';
    out.lines.push(`Pruefseite ausserhalb der Zielnetze: ${foreign.map((r) => `${r.label ?? r.value}=${r.total}`).join(', ')}`);
  }
  const blocked = (effectStats?.challenge ?? 0) + (effectStats?.deny ?? 0);
  const passed = effectStats?.allow ?? 0;
  const share = blocked + passed ? passed / (blocked + passed) : 0;
  out.lines.push(`aufgehalten ${blocked}, durchgelassen ${passed} (${Math.round(share * 100)} %)`);
  if (out.level !== 'rot' && blocked + passed >= 20 && share > 0.2) {
    out.level = 'gelb';
    out.lines.push('viele Abrufe kommen nach der Pruefseite durch — Programme bestehen sie offenbar; Sperre (deny) nur mit jemandem am Rechner');
  }
  return out;
}

/**
 * Eigene Abrufe: Pruefseiten oder Sperren durch Nicht-System-Regeln bei eigenen
 * Kennungen oder Netzen.
 * @param {{ label: string, ruleRows: {value:string,total:number}[] }[]} probes
 */
export function judgeOwn(probes) {
  const out = { name: 'Eigene Abrufe', level: 'gruen', lines: [] };
  for (const p of probes) {
    const hits = (p.ruleRows ?? []).filter((r) => r.total > 0 && !SYSTEM_RULES.has(r.value));
    if (hits.length) {
      out.level = 'rot';
      out.lines.push(`${p.label}: ${hits.map((r) => `${r.value}=${r.total}`).join(', ')}`);
    }
  }
  if (out.level === 'gruen') out.lines.push(`keine Pruefseite (${probes.map((p) => p.label).join(', ')})`);
  return out;
}

/** Gesamtstufe aus allen Teilen. */
export function overall(parts) {
  return parts.reduce((acc, p) => worse(acc, p.level), 'gruen');
}

/**
 * Suchmaschinen-Besucher je Tag als Zeile; markiert volle Tage ab dem Start
 * unter dem Tiefstwert der Woche davor. Der laufende Tag (Datum von untilIso)
 * ist unvollstaendig und bekommt „(laeuft)" statt eines Pfeils.
 */
export function visitsLine(rows, startIso, untilIso = '') {
  const start = startIso.slice(0, 10);
  const running = untilIso.slice(0, 10);
  const before = rows.filter((r) => r.timestamp.slice(0, 10) < start).map((r) => r.visitors);
  const min = before.length ? Math.min(...before) : null;
  const cells = rows.map((r) => {
    const day = r.timestamp.slice(0, 10);
    const d = day.slice(5);
    if (day === running) return `${d} ${r.visitors} (laeuft)`;
    const flag = day >= start && min !== null && r.visitors < min ? '↓' : '';
    return `${d} ${r.visitors}${flag}`;
  });
  return `Besucher ueber Suchmaschinen je Tag (Info, Tiefstwert davor ${min ?? '—'}): ${cells.join(' · ')}`;
}

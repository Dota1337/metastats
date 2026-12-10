// Ueberfluessige npm-Overrides finden (nur aus package.json + Lockfile, ohne
// Installation).
//
// Warum: ein Override erzwingt eine Version unterhalb eines Elternpakets. Er
// ist eine Ausnahme wie BEKANNT in check-npm-audit.mjs und muss wieder raus,
// sobald das Elternpaket die Version selbst verlangt — sonst zwingt er nach
// dem naechsten Update still auf einen ALTEN Stand zurueck. Beispiel
// (10.12.2026): glob ^14.0.6 unter @sentry/bundler-plugins; Sentry 11 verlangt
// selbst glob ^14.0.6 — mit dem Wechsel auf Sentry 11 am selben Tag entfernt.
//
// Geprueft wird nur die schmale Form { Elternpaket: { Paket: Version } }.
// Eine flache Form ({ Paket: Version }) gilt fuer den ganzen Baum und wird als
// Fehler gemeldet: die soll niemand nebenbei einfuehren.
//
// Das Lockfile fuehrt unter packages["node_modules/<eltern>"].dependencies
// die Bereiche, die das Elternpaket SELBST angibt — nicht den Override.

/** Untergrenze eines Bereichs wie "^13.0.6", "~1.2", ">=2.0.0 <3", "8.1.7" als [maj, min, patch] oder null. */
export function lowerBound(range) {
  if (typeof range !== 'string') return null;
  const first = range.split('||')[0].trim();
  const m = /(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/.exec(first);
  if (!m) return null;
  const num = (s) => (s === undefined || s === 'x' || s === '*' ? 0 : Number(s));
  return [Number(m[1]), num(m[2]), num(m[3])];
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Liefert eine Liste { eltern, paket, grund } — leer, wenn jeder Override noch
 * gebraucht wird.
 */
export function staleOverrides(pkg, lock) {
  const out = [];
  const packages = (lock && lock.packages) || {};
  for (const [eltern, wert] of Object.entries((pkg && pkg.overrides) || {})) {
    if (typeof wert !== 'object' || wert === null) {
      out.push({ eltern: '(ganzer Baum)', paket: eltern, grund: 'flacher Override — nur { Elternpaket: { Paket: Version } } ist erlaubt' });
      continue;
    }
    const eintraege = Object.entries(packages).filter(
      ([k]) => k === `node_modules/${eltern}` || k.endsWith(`/node_modules/${eltern}`)
    );
    for (const [paket, soll] of Object.entries(wert)) {
      if (paket === '.') continue;
      if (typeof soll !== 'string') {
        out.push({ eltern, paket, grund: 'mehrstufiger Override — von diesem Waechter nicht geprueft' });
        continue;
      }
      if (!eintraege.length) {
        out.push({ eltern, paket, grund: `${eltern} steht nicht mehr im Lockfile` });
        continue;
      }
      const sollMin = lowerBound(soll);
      if (!sollMin) {
        out.push({ eltern, paket, grund: `Override-Bereich "${soll}" nicht lesbar` });
        continue;
      }
      const verlangt = eintraege
        .map(([, e]) => (e.dependencies || {})[paket] ?? (e.optionalDependencies || {})[paket] ?? (e.peerDependencies || {})[paket])
        .filter((v) => v !== undefined);
      if (!verlangt.length) {
        out.push({ eltern, paket, grund: `${eltern} haengt nicht mehr an ${paket}` });
        continue;
      }
      // Gebraucht, solange IRGENDEINE Kopie des Elternpakets weniger verlangt.
      const nochNoetig = verlangt.some((v) => {
        const min = lowerBound(v);
        return !min || cmp(min, sollMin) < 0;
      });
      if (!nochNoetig) {
        out.push({ eltern, paket, grund: `${eltern} verlangt selbst ${verlangt.join(', ')} (Override ${soll})` });
      }
    }
  }
  return out;
}

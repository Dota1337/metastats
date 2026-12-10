// Zerlegt eine .sql-Datei in Einzel-Statements (fuer scripts/db-exec.mjs).
// Eigene Datei seit 10.12.2026, damit scripts/lib/sql-split.test.mjs (npm test)
// sie pruefen kann, ohne das DB-Werkzeug zu laden. Rein: kein Netz, keine
// Umgebung, kein Dateizugriff.
//
// Zerlegt eine .sql-Datei in Einzel-Statements. Ein Semikolon trennt NUR,
// wenn es nicht in einem Kommentar, String-Literal oder $$-Block steht.
export function splitStatements(sql) {
  const statements = [];
  let buf = '';
  let dollarTag = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (dollarTag) {
      // Look for the matching closing dollar tag.
      if (c === '$' && sql.slice(i, i + dollarTag.length) === dollarTag) {
        buf += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
        continue;
      }
      buf += c;
      continue;
    }
    // `--` line comment: bis zum Zeilenende opak. Ohne das trennt ein
    // Semikolon IM Kommentar das Statement und der Rest landet als eigenes
    // "Statement" beim Server ("syntax error at or near ..."). Genau das ist
    // am 2026-08-02 mit Migration 0051 passiert.
    if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? sql.length : nl;
      buf += sql.slice(i, end);
      i = end - 1;
      continue;
    }
    // `/* … */` Blockkommentar — dito. Postgres erlaubt Verschachtelung,
    // deshalb mitzaehlen statt beim ersten `*/` aufzuhoeren.
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; continue; }
        j++;
      }
      buf += sql.slice(i, j);
      i = j - 1;
      continue;
    }
    // Einfach gequoteter String — ein Semikolon darin ist Nutzlast, kein
    // Trenner. '' innerhalb ist das SQL-Escape fuer ein Apostroph.
    if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j++; break; }
        j++;
      }
      buf += sql.slice(i, j);
      i = j - 1;
      continue;
    }
    if (c === '$') {
      // Detect a `$tag$` opener.
      const rest = sql.slice(i);
      const m = rest.match(/^(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/);
      if (m) {
        dollarTag = m[1];
        buf += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }
    if (c === ';' && (sql[i + 1] === '\n' || sql[i + 1] === undefined || /\s/.test(sql[i + 1]))) {
      // Statement boundary — flush.
      statements.push(buf);
      buf = '';
      continue;
    }
    buf += c;
  }
  if (buf.trim()) statements.push(buf);
  // Strip whole-line comments (the SQL parser ignores them, but they pollute
  // the headline preview we print per statement).
  const cleaned = statements
    .map(s => s.split('\n').filter(l => !l.trim().startsWith('--')).join('\n').trim())
    // Ein Rest, der nur noch aus einem Blockkommentar besteht, ist kein
    // Statement. Postgres nimmt es zwar klaglos an, aber es taucht als
    // sinnloses "0 rows" im Protokoll auf. Die Ersetzung dient NUR dem
    // Leer-Test — abgeschickt wird der unveraenderte Text.
    .filter(s => s.replace(/\/\*[\s\S]*?\*\//g, '').trim().length > 0);
  // BEKANNTE GRENZE: die `--`-Zeilenfilterung oben greift auch INNERHALB von
  // $$-Bloecken, entfernt dort also Kommentare aus dem gespeicherten
  // Funktionsrumpf. Fuer uns bisher folgenlos (unsere Funktionen tragen keine
  // Zeilenkommentare), aber beim naechsten Anlass sauber loesen statt hier
  // still weiterzuleben.
  // Re-bind for the loop below.
  statements.length = 0;
  for (const s of cleaned) statements.push(s);
  return statements;
}

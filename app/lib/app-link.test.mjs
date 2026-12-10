// Waechter fuer die Links ohne Neuladen (Plan 10.12.2026, User: „Erst Links,
// dann eine Sprache"): ein internes <a href={withLang(…)}> laedt bei jedem
// Klick die ganze Seite neu. Neue interne Links nehmen AppLink
// (app/components/AppLink.tsx). Die Liste unten sind die bewusst gebliebenen
// <a> — sie darf nur schrumpfen; der Test verlangt sie exakt, damit ein
// entfernter Fall auch hier verschwindet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

const ALLOWED = {
  'app/components/GameStrip.tsx': 1,          // navigiert selbst per router.push
  'app/components/Nav.tsx': 1,                // /auth/login: Sprache dort aus dem Cookie
  'app/components/SideDrawer.tsx': 3,         // Schublade schliesst nicht beim Seitenwechsel; _blank
  'app/datenschutz/page.tsx': 1,              // /auth/account
  'app/error.tsx': 1,                         // Fehlerseite: volles Neuladen repariert
  'app/terms/page.tsx': 1,                    // /auth/account
  'app/tft/patch/PatchListClient.tsx': 1,     // target=_blank
  'app/tft/patch/[version]/page.tsx': 1,      // target=_blank
};

export function countPlainLangLinks(src, name = 'x.tsx') {
  const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let n = 0;
  (function visit(node) {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (opening && opening.tagName.getText(sf) === 'a') {
      const href = opening.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(sf) === 'href');
      const e = href?.initializer && ts.isJsxExpression(href.initializer) ? href.initializer.expression : null;
      if (e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'withLang') n++;
    }
    ts.forEachChild(node, visit);
  })(sf);
  return n;
}

function tsxFiles(d, out = []) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

test('Erkennung: zaehlt <a href={withLang(…)}>, nicht AppLink oder feste Adressen', () => {
  assert.equal(countPlainLangLinks(`const x = <a href={withLang('/tft')}>t</a>;`), 1);
  assert.equal(countPlainLangLinks(`const x = <a onClick={e => go(e)} href={withLang(\`/a/\${b}\`)} />;`), 1);
  assert.equal(countPlainLangLinks(`const x = <AppLink href={withLang('/tft')}>t</AppLink>;`), 0);
  assert.equal(countPlainLangLinks(`const x = <a href="https://example.org">t</a>;`), 0);
});

test('interne Links nutzen AppLink — nur die bekannten Ausnahmen bleiben <a>', () => {
  const found = {};
  for (const abs of tsxFiles(join(ROOT, 'app'))) {
    const src = readFileSync(abs, 'utf8');
    if (!src.includes('withLang(')) continue;
    const n = countPlainLangLinks(src, abs);
    if (n) found[relative(ROOT, abs).split('\\').join('/')] = n;
  }
  assert.deepEqual(found, ALLOWED,
    'Neuer interner Link als <a href={withLang(…)}>? → AppLink nehmen. Faellt eine Ausnahme weg → ALLOWED verkleinern.');
});

test('AppLink: Vorab-Laden standardmaessig aus, Notschalter vorhanden', () => {
  const src = readFileSync(join(ROOT, 'app/components/AppLink.tsx'), 'utf8');
  assert.match(src, /prefetch = false/);
  assert.match(src, /process\.env\.NEXT_PUBLIC_CLIENT_NAV !== '0'/);
});

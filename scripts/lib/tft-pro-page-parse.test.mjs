// Preisgeld aus der Liquipedia-Infobox (frueher Teil des Handtests
// scripts/test-enrich-selection.mjs, seit 10.12.2026 in npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractTotalWinnings, stripTags } from './tft-pro-page-parse.mjs';
import { parseImports } from './import-graph.mjs';

// Wie im alten Handtest: Bedingung + Name, optional ein Detail.
const check = (name, cond, detail = '') => assert.ok(cond, detail ? `${name} — ${detail}` : name);

test('extractTotalWinnings: alle Faelle des alten Handtests', () => {
  // ── extractTotalWinnings ──────────────────────────────────────────────────
  // Kritisch: null darf NIE als 0 durchgehen, sonst loescht eine
  // Markup-Aenderung stillschweigend saemtliche Preisgelder.
  {
    const real = '<div class="infobox-cell-2 infobox-description">Approx. Total Winnings:</div><div style="width:50%">$102,158</div></div>';
    check('liest die echte Infobox-Zeile', extractTotalWinnings(real) === 102158);
    check('Summe mit mehreren Trennern', extractTotalWinnings(real.replace('$102,158', '$1,392,271')) === 1392271);
    check('ohne Trenner', extractTotalWinnings(real.replace('$102,158', '$500')) === 500);
    check('fehlende Zeile -> null', extractTotalWinnings('<div>nichts hier</div>') === null);
    check('leerer Wert -> null, nicht 0', extractTotalWinnings(real.replace('$102,158', '')) === null);
    check('Text ohne Ziffern -> null', extractTotalWinnings(real.replace('$102,158', 'unbekannt')) === null);
    check('echte Null bleibt 0', extractTotalWinnings(real.replace('$102,158', '$0')) === 0);
    check('verlinkter Wert wird entpackt',
      extractTotalWinnings(real.replace('$102,158', '<a href="/x">$7,500</a>')) === 7500);
  }

});

test('stripTags: Ist-Zustand (bewusst schmaler als die Fassung in tft-tournament-parse)', () => {
  assert.equal(stripTags('<b>A&amp;B</b>&nbsp;x &#8211; y&#039;s '), "A&B x – y's");
  assert.equal(stripTags(null), '');
  assert.equal(stripTags('a  &quot;b&quot;'), 'a  &quot;b&quot;', 'kein Zusammenfassen, kein &quot;');
});

test('enrich-tft-pro-history.mjs holt beides aus dieser Datei', async () => {
  const src = readFileSync(new URL('../enrich-tft-pro-history.mjs', import.meta.url), 'utf8');
  const imp = parseImports(src).find((i) => i.spec === './lib/tft-pro-page-parse.mjs');
  assert.ok(imp, 'Import fehlt');
  const exported = Object.keys(await import('./tft-pro-page-parse.mjs'));
  for (const name of imp.names) assert.ok(exported.includes(name), `${name} wird nicht exportiert`);
  assert.doesNotMatch(src, /function extractTotalWinnings\b|const stripTags\b/, 'keine zweite Fassung im Treiber');
});

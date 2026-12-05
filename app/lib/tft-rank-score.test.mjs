import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MASTER_BASE, rankScore } from './tft-rank-score.mjs';
import { ratingSql } from '../../scripts/lib/tft-rising.mjs';

test('Leiterpunkte: Stufen, Divisionen, Apex auf dem Master-Sockel', () => {
  assert.equal(MASTER_BASE, 2800);
  assert.equal(rankScore('IRON', 'IV', 0), 0);
  assert.equal(rankScore('emerald', 'II', 50), 5 * 400 + 200 + 50);
  assert.equal(rankScore('DIAMOND', null, 10), 2400 + 10);
  assert.equal(rankScore('CHALLENGER', 'I', 900), 3700);
  assert.equal(rankScore(null, 'I', 0), null);
  assert.equal(rankScore('UNRANKED', 'I', 0), null);
});

// ratingSql (Box-SQL fuer /tft/rising) muss fuer jede Stufe dieselben Werte
// liefern — seit dem Rising-Rueckfall (05.12.2026) auch unterhalb von Smaragd.
// Ausgewertet wird der erzeugte SQL-Text mit einem Mini-Interpreter, damit kein
// Postgres noetig ist: erst die Stufen-Tabelle, dann die Divisions-Tabelle.
function evalRatingSql(tier, rank, lp) {
  const sql = ratingSql('a');
  const m = /^\(CASE a\.tier (.+?) ELSE NULL END\s+\+ CASE WHEN a\.tier IN \('MASTER','GRANDMASTER','CHALLENGER'\) THEN 0\s+ELSE CASE a\.rank (.+?) ELSE 0 END END\s+\+ a\.lp\)$/s.exec(sql);
  assert.ok(m, 'ratingSql hat eine neue Form — Test anpassen');
  const pairs = (s) => Object.fromEntries([...s.matchAll(/WHEN '([A-Z]+)' THEN (\d+)/g)].map((x) => [x[1], Number(x[2])]));
  const base = pairs(m[1]);
  const divs = pairs(m[2]);
  assert.equal(Object.keys(divs).length, 4);
  if (!(tier in base)) return null;
  const apex = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier);
  return base[tier] + (apex ? 0 : divs[rank] ?? 0) + lp;
}

test('gleich mit ratingSql fuer Eisen bis Challenger', () => {
  const tiers = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
  for (const tier of tiers) {
    for (const rank of ['IV', 'III', 'II', 'I']) {
      for (const lp of [0, 37, 99]) {
        assert.equal(rankScore(tier, rank, lp), evalRatingSql(tier, rank, lp), `${tier} ${rank} ${lp}`);
      }
    }
  }
  assert.equal(evalRatingSql('UNRANKED', 'I', 0), null);
});

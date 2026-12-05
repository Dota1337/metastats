// Gegner-Markierung auf Riots Spielerliste (ab 0.9). Das Hintergrundfenster
// legt dieses Fenster genau ueber die Liste am rechten Rand (placement.ts,
// scoreboardBox; Feinregler in den Einstellungen). Wie Riot selbst werden die
// Spieler abgedunkelt, gegen die man im naechsten Kampf nicht spielen kann
// (lib/tracker.ts, scoreboardMarks); moegliche Gegner bleiben hell.
//
// Vor Stufe 2-1 steht links neben der Liste je Spieler Rang und letzte
// Platzierungen aus unserer Datenbank (Scout, abschaltbar). Das Fenster ist
// immer durchklickbar und zeigt nichts, wenn es nichts zu markieren gibt.
import '../styles/app.css';
import { read, subscribe } from '../lib/store.ts';
import { boot } from '../lib/boot.ts';
import { scoreboardMarks, type BoardRow } from '../lib/tracker.ts';
import { rankShort, placeChips } from '../lib/track-view.ts';
import { stageToRound } from '../lib/gep.ts';
import { SCOREBOARD, SCOREBOARD_HEIGHT } from '../lib/placement.ts';
import { h, clear } from '../lib/dom.ts';

const root = document.getElementById('app')!;
const log = (...a: unknown[]) => console.log('[metastats-companion]', ...a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))));

// Scout bis einschliesslich Stufe 1-4 (vor dem ersten Spielerkampf).
const SCOUT_UNTIL = 21;
// Anteil des Scout-Streifens an der Fensterbreite.
const SCOUT_SHARE = SCOREBOARD.scout / (SCOREBOARD.scout + SCOREBOARD.width);
const pct = (units: number) => `${(units / SCOREBOARD_HEIGHT) * 100}%`;

let lastLog = '';

function render(): void {
  const live = read('ms.live');
  const settings = read('ms.settings');
  const marks = scoreboardMarks({
    pvp: live.pvp, roster: live.roster, stage: live.stage, roundKind: live.roundKind,
    queueId: live.queueId, me: read('ms.me'),
  });
  const round = stageToRound(live.stage);
  const lobby = marks && settings.scout && (round == null || round < SCOUT_UNTIL) ? read('ms.lobby')?.players ?? null : null;
  const anyDim = !!marks?.rows.some(r => r.mark === 'locked');

  // Je Stufe einmal ins Log, um die Lage an echten Spielen zu pruefen.
  const sig = marks ? `${live.stage}|${marks.rows.map(r => `${r.name}:${r.mark}`).join(',')}` : '';
  if (sig && sig !== lastLog) {
    lastLog = sig;
    log('scoreboard', { stage: live.stage, lock: marks!.lock, marking: marks!.marking, rows: marks!.rows.map(r => [r.name, r.hp, r.mark]) });
  }

  if (!marks || (!anyDim && !lobby)) { clear(root); return; }

  let y = 0;
  const rows = marks.rows.map((r: BoardRow) => {
    const height = r.local ? SCOREBOARD.ownRow : SCOREBOARD.row;
    const top = y;
    y += height;
    const scout = lobby && !r.local ? lobby[r.name] : undefined;
    const rank = scout?.found ? rankShort(scout) : null;
    return h('div', { class: 'sb-row', style: `top:${pct(top)};height:${pct(height)}` },
      h('div', { class: 'sb-scout', style: `width:${SCOUT_SHARE * 100}%` },
        scout?.found && (rank || scout.recent.length) ? h('div', { class: 'sb-scout-box' },
          h('span', { class: 'sb-scout-name' }, r.name.split('#')[0]),
          h('span', { class: 'sb-scout-line' },
            rank ? h('span', { class: 'opp-rank' }, rank) : null,
            scout.recent.length ? placeChips(scout.recent, 5) : null),
        ) : null,
      ),
      h('div', { class: r.mark === 'locked' ? 'sb-cell dim' : 'sb-cell' }),
    );
  });
  clear(root, h('div', { class: 'scoreboard' }, rows));
}

void boot(render);
subscribe(['ms.live', 'ms.lobby', 'ms.me', 'ms.settings'], render);

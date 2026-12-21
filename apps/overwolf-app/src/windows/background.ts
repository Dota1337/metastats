// Hintergrundfenster: liest die Spielereignisse, haelt ms.live aktuell, laedt
// die Daten von metastats.gg, setzt das Hauptfenster und blendet die Overlays
// ein und aus.
//
// Augmente werden NICHT angefordert: Overwolf warnt, dass Augment-Daten gegen
// Riots Regeln verstossen und die App sperren koennen.
//
// Ablauf einer Partie (ab 0.8):
//   Spielstart → Fortsetzen pruefen (match-state.ts) → Features anfordern, bis
//   Overwolf sie annimmt → sobald sicher TFT: Hauptfenster nach
//   window-policy.ts setzen → Overlays nach Einstellungen.
//   Spielende mit Platz oder match_end = echtes Ende: Paket senden, Stand
//   loeschen, Popup. Prozessende ohne beides (Absturz des Spiels): Stand 10 min
//   halten, damit ein Wiederverbinden die Partie fortsetzt.
// Alle Fenster-Aktionen laufen in einer Kette (winChain), eine nach der anderen.
//
// Ab 0.11: Abo „Werbefrei" (Status bei Overwolf, Preise bei Tebex, Kauf,
// Rueckkehr aus dem Browser) und ms.live.mainOffGame fuer die Werbung.
import { APP_SECRET, API_BASE, CLIENT_VERSION } from '../lib/config.ts';
import { TEBEX_STORE_TOKEN, type AdFreePlan } from '../../../../app/lib/companion-monetization.ts';
import {
  appIdFrom, checkoutLocked, checkoutUrl, isAdFree, parseDeeplink, parsePrices, parseSubsResponse, pricesUrl, statusUrl, subsFailed,
  CHECKOUT_RECHECK_MS, PRICES_TTL_MS, type SubsState,
} from '../lib/subs.ts';
import { read, write, subscribe, type Live, type RosterRow, type Settings } from '../lib/store.ts';
import {
  loadCompList, loadLookups, loadCompDetail, loadItemStats, loadLobby, loadPlayer, loadDelta, loadUnitList, loadUnitDetail, loadUnitBuilds,
  loadItemList, loadTables, loadBuildOptions, loadBuildBoxes, loadBuildAnswer, loadSinceIds, type ApiError,
} from '../lib/api.ts';
import {
  addGame, confirmIds, freshIds, nextAfterCheck, sinceSec, waitState, type WaitGame,
} from '../lib/profile-wait.ts';
import { retryAfterMs } from '../lib/stats-view.ts';
import { filterSig, pinFrom, pinVerdict } from '../lib/comp-list.ts';
import { show, close, front, moveTo, minimize, setTopmost, setPassThrough, obtain, isVisible, openExternal } from '../lib/ow.ts';
import { OVERLAY_NAMES, type OverlayName, type WindowName } from '../lib/windows.ts';
import { enqueue, flush, clear, idbStore, type OutboxEntry, type SendResult } from '../lib/outbox.ts';
import { recordBoard, flattenBoards, ownRounds, liveMatchId, type Boards } from '../lib/boards.ts';
import { saveLocalMatch } from '../lib/history-store.ts';
import { classifyLaunch, launchSource, type LaunchKind } from '../lib/launch.ts';
import { rectFromGame, overlayBox, scoreboardBox } from '../lib/placement.ts';
import { decide, type PolicyInput, type Step, type Trigger } from '../lib/window-policy.ts';
import { toMon, gameMonitor, monitorOf, pickTarget, centerOn, isOffscreen, type Mon } from '../lib/monitors.ts';
import {
  emptyMatchState, decideResume, recentStarts, resumedFields, type MatchSnapshot,
} from '../lib/match-state.ts';
import { matchupCheck, aliveOf, isMe } from '../lib/tracker.ts';
import {
  jsonish, parseBoardPieces, parseShop, parseLevel, parseStage, parseRoundKind, parseItemSelect, stageToRound,
  parseOpponent, gameTimeToRound, isTftMode, gameClassId, isTftGame, isTftOnlyGame, tftFromGame,
  featuresFor, parseRoster, wonMatch, fightToRound, fightsLowerBound, regionFromHandle,
  LAUNCHER_IDS, LAUNCHER_FEATURES, parseLauncherInfo,
} from '../lib/gep.ts';

const REFRESH_MS = 30 * 60 * 1000;
const SUBMIT_URL = API_BASE + '/api/tft/positions/submit';
const HOLD_MS = 10 * 60_000;           // Stand nach Spielabsturz halten
const WATCHDOG_MS = 60_000;
const NEW_PROCESS_GRACE_MS = 60_000;   // Doppelmeldung des Spielstarts kurz nach dem App-Start
const ITEM_OFFER_MAX_MS = 90_000;      // Item-Auswahl ohne Abschlussmeldung
const PROFILE_TTL = 10 * 60_000;
const SNAPSHOT_EVERY_MS = 2000;
// Jeder neue Info-Schluessel einmal mit gekuerztem Rohwert ins Log — zum
// Auswerten echter Spiele (welche Daten kommen wann).
const DEBUG_GEP = true;

// Overwolf schreibt Objekte nur als "[object Object]" ins Log, deshalb als JSON.
const asText = (x: unknown): string => {
  if (typeof x === 'string') return x;
  if (x instanceof Error) return JSON.stringify({ message: x.message });
  try { return JSON.stringify(x); } catch { return String(x); }
};
const log = (...a: unknown[]) => console.log('[metastats-companion]', ...a.map(asText));
const errMsg = (e: unknown) => (e as Error)?.message || String(e);

// ---------- Brett-Daten fuer die Positions-Heatmap ----------

function newMatch() {
  return {
    matchId: null as string | null,
    region: null as string | null,
    handle: null as string | null,
    placement: null as number | null,
    ended: false,          // match_end o. Ae. gesehen
    round: 0,
    boards: new Map() as Boards,
    startedAt: Date.now(),
    gameId: null as number | null,
    submitted: false,
    // Runde: round_type hat Vorrang, sonst Kampf-Zaehler.
    hasStageFeed: false,
    fights: 0,
    lastOutcome: '',
    lastOutcomeAt: 0,
  };
}
type MatchData = ReturnType<typeof newMatch>;
let match: MatchData = newMatch();

// Runde aus gezaehlten Kaempfen, mindestens so weit wie die Spielzeit erlaubt.
function updateRoundFromFights(): void {
  if (match.hasStageFeed) return;
  const done = Math.max(match.fights, fightsLowerBound((Date.now() - match.startedAt) / 1000));
  const r = fightToRound(done + 1);
  if (r > match.round) match.round = r;
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
  return Array.from(sig, b => b.toString(16).padStart(2, '0')).join('');
}

// Jeder Versuch wird frisch signiert: der Server nimmt den Zeitstempel im Kopf
// nur fuenf Minuten lang an.
async function send(e: OutboxEntry): Promise<SendResult> {
  try {
    const res = await fetch(e.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Companion-Signature': await hmacHex(APP_SECRET, e.body),
        'X-Companion-Timestamp': String(Date.now()),
      },
      body: e.body,
    });
    return { status: res.status };
  } catch (err) {
    return { error: errMsg(err) || 'network' };
  }
}

async function flushOutbox(): Promise<void> {
  try {
    const r = await flush(idbStore, send, () => read('ms.settings').share);
    if (r.sent || r.dropped || r.left) log('outbox', r);
  } catch (e) {
    log('outbox failed', errMsg(e));
  }
}

// Genau ein Paket pro Spiel: nach dem Senden (Ausscheiden, Spielende) werden
// weitere Brett-Updates — etwa beim Zuschauen — ignoriert.
async function submit(m: MatchData = match): Promise<void> {
  if (m.submitted) return;
  const observations = flattenBoards(m.boards);
  if (observations.length === 0) return;
  m.submitted = true;
  scheduleSnapshot();
  const boardCount = m.boards.size;
  // Eigene Bretter fuer den Spielverlauf behalten, unabhaengig vom Teilen.
  const rounds = ownRounds(m.boards);
  if (rounds.length) {
    void saveLocalMatch({
      id: `${m.startedAt}`, matchId: m.matchId, startedAt: m.startedAt,
      endedAt: Date.now(), placement: m.placement, rounds,
    }).catch(e => log('history save failed', errMsg(e)));
  }
  m.boards = new Map();
  if (!read('ms.settings').share) return;
  const timestamp = Date.now();
  // Startzeit statt Sendezeit: der Backfill vergleicht mit dem Spielbeginn.
  const seed = Math.floor(m.startedAt / 60000) * 60000;
  const matchId = m.matchId || liveMatchId(seed);
  const body = JSON.stringify({
    matchId,
    // Nur eine sichere Region, sonst leer — der Backfill sucht dann selbst.
    region: m.region,
    ownPuuid: m.handle,
    placement: m.placement,
    observationCount: observations.length,
    observations,
    sentAt: new Date(timestamp).toISOString(),
    timestamp,
    // Die Kennung erlaubt, Spiele von 28164 spaeter getrennt auszuwerten.
    clientVersion: m.gameId === 28164 ? `${CLIENT_VERSION}-28164` : CLIENT_VERSION,
  });
  log('match packet', {
    matchId, round: m.round, boards: boardCount,
    observations: observations.length, bytes: new TextEncoder().encode(body).length,
  });
  const entry: OutboxEntry = { id: `${matchId}_${timestamp}`, url: SUBMIT_URL, body, createdAt: timestamp, tries: 0 };
  try {
    await enqueue(idbStore, entry);
  } catch (e) {
    // IndexedDB gesperrt: wenigstens einmal direkt senden.
    log('outbox write failed', errMsg(e));
    log('submit', await send(entry));
    return;
  }
  await flushOutbox();
}

// ---------- Live-Zustand fuer die Overlays ----------

let live: Live = { ...emptyMatchState(), updatedAt: Date.now() };
let sawShopVisibleEvent = false;

function patchLive(p: Partial<Live>): void {
  live = { ...live, ...p, updatedAt: Date.now() };
  write('ms.live', live);
  scheduleSnapshot();
  syncOverlays();
}

const seenKeys = new Set<string>();
let lastSpectate = '';

function debugKeys(all: Record<string, Record<string, unknown>>): void {
  if (!DEBUG_GEP) return;
  for (const [feature, keys] of Object.entries(all)) {
    for (const [key, val] of Object.entries(keys || {})) {
      const id = `${feature}.${key}`;
      if (seenKeys.has(id)) continue;
      seenKeys.add(id);
      const raw = typeof val === 'string' ? val : JSON.stringify(val);
      log('info key', match.gameId, id, String(raw).slice(0, 300));
    }
  }
}

function setHandle(name: string): void {
  // 28164 meldet evtl. nur den Namen ohne #Tag. Passt der gespeicherte eigene
  // Riot-Name dazu, wird er genommen (der Backfill braucht Name#TAG).
  let handle = name;
  const me = read('ms.me');
  if (!name.includes('#') && me && me.split('#')[0].toLowerCase() === name.toLowerCase()) handle = me;
  match.handle = handle.slice(0, 100);
  if (handle.includes('#') && me !== handle) {
    // Laedt das Profil ueber den ms.me-Abonnenten (ab 0.11.1 ein Abruf zur
    // Zeit, ein zweiter Aufruf hier liesse es zweimal laden).
    write('ms.me', handle);
  }
  if (!match.region) match.region = regionFromHandle(handle);
}

// Gegner des naechsten Kampfes: das Spiel meldet ihn oft schon in der Runde
// davor (Log 08.10. 23:41: gemeldet im Karussell 4-4). Er gilt fuer die
// naechste Kampfrunde, die noch keinen Gegner hat.
let oppFresh = false;

// Item-Auswahl: offen, bis das Spiel sie leer meldet, die Stufe wechselt oder
// 90 s vergangen sind.
let itemTimer: ReturnType<typeof setTimeout> | null = null;
function setItemOffer(offer: string[], stage: string | null): void {
  const cur = read('ms.item');
  if (itemTimer) { clearTimeout(itemTimer); itemTimer = null; }
  if (!offer.length) {
    if (cur) { write('ms.item', null); syncOverlays(); }
    return;
  }
  if (cur?.offer.join() !== offer.join()) log('item select', { stage, offer });
  write('ms.item', { offer, stage, at: Date.now() });
  itemTimer = setTimeout(() => setItemOffer([], null), ITEM_OFFER_MAX_MS);
  syncOverlays();
}

function onInfo(info: overwolf.games.events.InfoUpdates2Event): void {
  const all = (info?.info || {}) as Record<string, Record<string, unknown>>;
  const p: Partial<Live> = {};
  debugKeys(all);

  const mi = all.match_info;
  if (mi) {
    const mode = isTftMode(mi.game_mode);
    // 28164/21570 sind immer TFT; ein game_mode=false dort ist ein Messfehler.
    if (mode != null && !(mode === false && isTftOnlyGame(match.gameId))) p.inTft = mode;
    if (mi.round_type) {
      const stage = parseStage(mi.round_type);
      const kind = parseRoundKind(mi.round_type);
      if (kind) p.roundKind = kind;
      if (stage) {
        match.hasStageFeed = true;
        p.stage = stage;
        const r = stageToRound(stage);
        if (r != null && r > match.round) match.round = r;
        const item = read('ms.item');
        if (item && item.stage && item.stage !== stage) setItemOffer([], null);
      }
    }
    // Rueckfall ohne round_type: jedes neue Kampfergebnis zaehlt als ein Kampf.
    // Overwolf fuehrt den Schluessel auf 28164 mit Leerzeichen am Ende.
    const ro = mi.round_outcome ?? mi['round_outcome '];
    if (ro != null && ro !== '') {
      const txt = typeof ro === 'string' ? ro : JSON.stringify(ro);
      const now = Date.now();
      // Gleicher Wert oder < 20 s seit dem letzten = derselbe Kampf.
      if (txt !== match.lastOutcome && now - match.lastOutcomeAt > 20_000) {
        match.fights++;
        match.lastOutcomeAt = now;
      }
      match.lastOutcome = txt;
    }
    if (mi.opponent !== undefined) {
      p.opponent = parseOpponent(mi.opponent);
      if (p.opponent) oppFresh = true;
    }
    if (mi.item_select !== undefined) setItemOffer(parseItemSelect(mi.item_select), p.stage ?? live.stage);
    // Probe: wessen Brett gerade gezeigt wird. Jeder neue Wert einmal ins Log.
    if (mi.board_spectate !== undefined) {
      const v = typeof mi.board_spectate === 'string' ? mi.board_spectate : asText(mi.board_spectate);
      if (v !== lastSpectate) {
        lastSpectate = v;
        log('board spectate', { value: v, stage: p.stage ?? live.stage, roster: live.roster.length, opponent: p.opponent ?? live.opponent });
      }
    }
    if (mi.match_id) match.matchId = String(mi.match_id);
    const outcome = Number(mi.match_outcome ?? mi.placement);
    if (outcome >= 1 && outcome <= 8 && !match.placement) {
      match.placement = outcome;
      void submit();
    }
  }

  const roster = all.roster;
  if (roster?.player_status !== undefined) {
    const entries = parseRoster(roster.player_status);
    if (entries.length) {
      // Sitzplatz (index): Reihenfolge bei gleichem Leben auf Riots Spielerliste.
      const rows: RosterRow[] = entries.map(({ name, health, rank, index }) => ({ name, health, rank, index }));
      if (JSON.stringify(rows) !== JSON.stringify(live.roster)) p.roster = rows;
    }
    const lp = entries.find(e => e.local);
    if (lp) {
      if (!match.handle || (lp.name.includes('#') && !match.handle.includes('#'))) setHandle(lp.name);
      // Ausgeschieden: Platz steht fest, Paket geht sofort raus. Der Sieger
      // scheidet nie aus: Platz 1, sobald alle anderen einen Platz haben.
      const place = lp.rank ?? (wonMatch(entries) ? 1 : null);
      if (place != null && !match.placement) {
        match.placement = place;
        void submit();
      }
    }
  }

  const me = all.me;
  if (me?.summoner_name && !match.handle) setHandle(String(me.summoner_name));
  // Zweite Quelle fuer den Platz: me.rank (waehrend des Spiels 0).
  if (me?.rank !== undefined) {
    const r = Number(me.rank);
    if (Number.isInteger(r) && r >= 1 && r <= 8 && !match.placement) {
      match.placement = r;
      void submit();
    }
  }
  if (me?.xp !== undefined) {
    const lvl = parseLevel(me.xp);
    if (lvl != null) p.level = lvl;
  }

  const store = all.store;
  if (store?.shop_pieces !== undefined) {
    p.shop = parseShop(store.shop_pieces);
    if (!sawShopVisibleEvent) p.shopVisible = p.shop.some(Boolean);
  }
  if (store?.shop_visible !== undefined) {
    sawShopVisibleEvent = true;
    p.shopVisible = String(store.shop_visible) === 'true';
  }

  const lcd = all.live_client_data;
  if (lcd) {
    const ap = jsonish<{ riotId?: string; riotIdGameName?: string; riotIdTagLine?: string; summonerName?: string }>(lcd.active_player);
    if (ap) {
      const riotId = ap.riotIdGameName && ap.riotIdTagLine ? `${ap.riotIdGameName}#${ap.riotIdTagLine}` : ap.riotId || null;
      const handle = riotId || ap.summonerName;
      if (handle) setHandle(String(handle));
    }
    const gd = jsonish<{ gameTime?: number }>(lcd.game_data);
    if (gd?.gameTime != null) {
      if (!match.matchId) {
        const seed = Math.floor((Date.now() - gd.gameTime * 1000) / 60000) * 60000;
        match.matchId = liveMatchId(seed);
      }
      const r = gameTimeToRound(gd.gameTime);
      if (r > match.round) match.round = r;
    }
  }

  if (!lcd) updateRoundFromFights();

  const boardFeed = all.board;
  if (boardFeed?.board_pieces) {
    const pieces = parseBoardPieces(boardFeed.board_pieces);
    if (!match.submitted) recordBoard(match.boards, 'own', match.round, null, pieces);
    const mine = pieces.filter(x => x.unit).map(x => ({ id: x.unit, star: x.level || 1 }))
      .sort((a, b) => a.id.localeCompare(b.id) || a.star - b.star);
    if (JSON.stringify(mine) !== JSON.stringify(live.myUnits)) p.myUnits = mine;
  }
  if (boardFeed?.opponent_board_pieces && !match.submitted) {
    const opp = p.opponent !== undefined ? p.opponent : live.opponent;
    const pieces = parseBoardPieces(boardFeed.opponent_board_pieces);
    // Nur fuer die Aufstellungs-Statistik (ohne Gegnernamen, flattenBoards).
    // Was die Gegner spielen, zeigt die App seit 0.8.3 nicht mehr (Riot-Regeln).
    recordBoard(match.boards, 'opp', match.round, opp, pieces);
  }

  // Gegner-Tracker: nur Spielerkaempfe (round_type PVP), je Stufe ein Gegner.
  const stage = p.stage ?? live.stage;
  const kind = p.roundKind ?? live.roundKind;
  const opp = p.opponent !== undefined ? p.opponent : live.opponent;
  if (stage && kind === 'pvp' && opp && !isMe(opp, match.handle)) {
    const known = live.pvp[stage];
    if (!known ? oppFresh : known !== opp && p.opponent !== undefined) {
      oppFresh = false;
      p.pvp = { ...live.pvp, [stage]: opp };
      if (!known) log('matchup check', matchupCheck(p.pvp, stage, aliveOf(p.roster ?? live.roster)));
      else log('matchup corrected', { stage, before: known, now: opp });
    }
  }

  if (Object.keys(p).length) {
    const becameTft = p.inTft === true && !live.wasTft;
    if (becameTft) p.wasTft = true;
    patchLive(p);
    if (p.roster) void loadLobbyFor(live.roster);
    if (pending && (p.roster || p.stage)) evaluatePending('info');
    if (becameTft) onTftConfirmed();
  }
}

function onEvents(e: overwolf.games.events.NewGameEvents): void {
  for (const ev of e?.events || []) {
    if (ev.name === 'match_start' || ev.name === 'matchStart') {
      // Neue Partie im selben Spielprozess (bisher nicht beobachtet): alles neu.
      log('match_start event', { stage: live.stage });
      match = { ...newMatch(), gameId: match.gameId, handle: match.handle, region: match.region };
      oppFresh = false;
      patchLive({
        level: null, shop: [], stage: null, opponent: null, roster: [], pvp: {}, roundKind: null,
        myUnits: [], dismissed: [], startedAt: match.startedAt,
      });
    } else if (ev.name === 'shop_visible' || ev.name === 'shop_hidden') {
      sawShopVisibleEvent = true;
      const visible = ev.name === 'shop_visible' && String(ev.data) !== 'false';
      patchLive({ shopVisible: visible });
    } else if (END_EVENTS.has(ev.name)) {
      match.ended = true;
      const place = Number(ev.data);
      if (place >= 1 && place <= 8 && !match.placement) match.placement = place;
      void submit();
    }
  }
}
const END_EVENTS = new Set(['match_end', 'matchEnd', 'match_outcome', 'gameEnd', 'tft_match_end']);

// ---------- Partie: Start, Fortsetzen, Ende ----------

// Overwolf lehnt setRequiredFeatures kurz nach Spielstart oft ab ("Not in a
// game", Log 07.10.: Erfolg erst beim 5. Versuch). Neuversuch ohne Obergrenze,
// solange die Partie laeuft: 3 s, steigend bis 10 s. armGen beendet eine alte
// Schleife.
let armGen = 0;

function armFeatures(classId: number | null): void {
  const gen = ++armGen;
  const features = featuresFor(classId);
  let tries = 0;
  const attempt = () => {
    if (gen !== armGen) return;
    overwolf.games.events.setRequiredFeatures(features, r => {
      const res = r as { success?: boolean; error?: string; supportedFeatures?: string[] };
      tries++;
      if (res?.success || tries <= 5 || tries % 10 === 0) {
        log('features', classId, res?.success, res?.error || '', res?.supportedFeatures || '', tries);
      }
      if (gen !== armGen) return;
      if (res?.success) {
        void runningGame().then(g => { if (g && gen === armGen) updateSession(sessionOf(g)); });
        return;
      }
      setTimeout(attempt, Math.min(10_000, 3000 + (tries - 1) * 1000));
    });
  };
  attempt();
}

interface ActiveGame { classId: number; sessionId: string | null; seenAt: number }
let activeGame: ActiveGame | null = null;
const appStartedAt = Date.now();

// Fortsetzen: Entscheidung steht noch aus (Spielerliste fehlt).
let pending: { snap: MatchSnapshot; starts: number[] } | null = null;
let starts: number[] = [];
let mainHandled = false;

// Nach einem Spielabsturz gehaltene Partie.
let held: MatchData | null = null;
let holdTimer: ReturnType<typeof setTimeout> | null = null;

function clearHold(): void {
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
}

function releaseHeld(reason: string): void {
  clearHold();
  const h = held;
  held = null;
  if (!h) return;
  log('held match released', { reason, boards: h.boards.size });
  void submit(h);
}

let snapTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSnapshot(): void {
  if (!activeGame || snapTimer) return;
  snapTimer = setTimeout(() => { snapTimer = null; saveSnapshot(); }, SNAPSHOT_EVERY_MS);
}

function saveSnapshot(): void {
  // Solange die Fortsetzen-Entscheidung aussteht, bleibt der alte Stand stehen —
  // sonst vergleicht der Fingerabdruck die Partie mit sich selbst.
  if (!activeGame || pending || !live.wasTft) return;
  const snap: MatchSnapshot = {
    sessionId: activeGame.sessionId, classId: activeGame.classId, startedAt: match.startedAt, updatedAt: Date.now(),
    stage: live.stage, roster: live.roster, pvp: live.pvp, queueId: live.queueId,
    dismissed: live.dismissed, submitted: match.submitted, mainHandled, wasTft: live.wasTft,
    placement: match.placement, matchId: match.matchId, handle: match.handle, starts,
  };
  write('ms.resume', snap);
}

function applyResume(snap: MatchSnapshot, reason: string): void {
  pending = null;
  if (held) {
    // Was waehrend des Wartens schon ankam, gehoert zur selben Partie.
    const cur = match;
    match = held;
    held = null;
    clearHold();
    for (const [k, v] of cur.boards) match.boards.set(k, v);
    match.submitted = match.submitted || cur.submitted;
    match.ended = match.ended || cur.ended;
    match.placement = match.placement ?? cur.placement;
    match.matchId = match.matchId ?? cur.matchId;
    match.handle = match.handle ?? cur.handle;
    match.region = match.region ?? cur.region;
    match.round = Math.max(match.round, cur.round);
  }
  match.startedAt = snap.startedAt;
  match.submitted = match.submitted || snap.submitted;
  match.placement = match.placement ?? snap.placement;
  match.matchId = match.matchId ?? snap.matchId;
  if (!match.handle && snap.handle) match.handle = snap.handle;
  if (!match.region) match.region = regionFromHandle(match.handle);
  mainHandled = snap.mainHandled;
  const r = resumedFields(snap);
  const wasTft = r.wasTft || live.wasTft;
  log('resume', { reason, startedAt: snap.startedAt, pvp: Object.keys(r.pvp).length, mainHandled });
  patchLive({
    roster: live.roster.length ? live.roster : r.roster, pvp: { ...r.pvp, ...live.pvp },
    dismissed: [...new Set([...r.dismissed, ...live.dismissed])], startedAt: r.startedAt, wasTft,
    inTft: live.inTft || wasTft, queueId: live.queueId ?? snap.queueId,
  });
  if (live.inTft) onTftConfirmed();
}

function startFresh(reason: string, crashLoop: boolean, ctxStarts: number[], atStartup: boolean): void {
  pending = null;
  if (held) releaseHeld('new match');
  starts = crashLoop ? ctxStarts : atStartup ? [Date.now()] : [];
  log('fresh match', { reason });
  saveSnapshot();
  if (live.inTft) onTftConfirmed();
}

function evaluatePending(source: string): void {
  if (!pending || !activeGame) return;
  const d = decideResume(pending.snap, {
    now: Date.now(), seenAt: activeGame.seenAt, sessionId: activeGame.sessionId, classId: activeGame.classId,
    names: live.roster.map(r => r.name), stage: live.stage, starts: pending.starts,
  });
  if (d.verdict === 'wait') return;
  log('resume decision', { source, ...d });
  if (d.verdict === 'resume') applyResume(pending.snap, d.reason);
  else {
    // Doch eine neue Partie: die beim Warten vorlaeufig zu gehaltenen Overlays
    // wieder zulassen.
    const prov = new Set(pending.snap.dismissed ?? []);
    if (prov.size) patchLive({ dismissed: live.dismissed.filter(n => !prov.has(n)) });
    startFresh(d.reason, d.reason === 'crash loop', pending.starts, false);
  }
}

// newProcess: Overwolf meldet einen neu gestarteten Spielprozess. Laeuft dann
// noch eine Partie, deren Ende verpasst wurde, ist das eine neue Partie (nicht
// bei der Doppelmeldung direkt nach dem App-Start).
function onGameStart(classId: number | null, sessionId: string | null, atStartup: boolean, newProcess = false): void {
  if (classId == null || !isTftGame(classId)) return; // anderes Spiel
  if (activeGame?.classId === classId) {
    if (!newProcess || Date.now() - activeGame.seenAt < NEW_PROCESS_GRACE_MS) { updateSession(sessionId); return; }
    endGame('new process');
  }
  if (activeGame) endGame('other game');
  const now = Date.now();
  const snap = read('ms.resume');
  const ctxStarts = atStartup ? recentStarts(snap?.starts, now) : (snap?.starts ?? []).filter(t => now - t < 120_000);
  activeGame = { classId, sessionId, seenAt: now };
  const keep = held;
  match = newMatch();
  held = keep;
  match.gameId = classId;
  sawShopVisibleEvent = false;
  oppFresh = false;
  mainHandled = false;
  const tft = tftFromGame(classId) === true;
  live = {
    ...emptyMatchState(), inTft: tft, wasTft: tft, lobby: sessionId, startedAt: match.startedAt,
    queueId: launcher.queueId, updatedAt: now,
  };
  write('ms.live', live);
  write('ms.lobby', null);
  lobbyKey = '';
  setItemOffer([], null);
  const d = decideResume(snap, { now, seenAt: now, sessionId, classId, names: [], stage: null, starts: ctxStarts });
  log('game start', { classId, sessionId, atStartup, queueId: launcher.queueId, decision: d });
  // App mitten im Spiel gestartet: der Client meldet den Modus nicht von
  // selbst neu. Ohne Modus keine Gegner-Markierung (Double Up sieht genauso aus).
  if (launcher.queueId == null) askQueueId();
  armFeatures(classId);
  // Die Starts dieser Partie sofort sichern, sonst zaehlt der Schutz gegen
  // Absturz-Schleifen nie bis CRASH_MAX_STARTS.
  if (d.verdict === 'resume') {
    starts = ctxStarts;
    applyResume(snap!, d.reason);
    saveSnapshot();
  } else if (d.verdict === 'wait') {
    pending = { snap: snap!, starts: ctxStarts };
    starts = ctxStarts;
    write('ms.resume', { ...snap!, starts: ctxStarts });
    // Bis zur Entscheidung bleiben weggeklickte Overlays zu.
    live.dismissed = [...(snap!.dismissed ?? [])];
    write('ms.live', live);
  } else startFresh(d.reason, d.reason === 'crash loop', ctxStarts, atStartup);
  syncOverlays();
}

// Overwolf traegt die sessionId manchmal erst spaeter nach. Eine andere als
// die bekannte heisst: neue Partie.
function updateSession(sessionId: string | null): void {
  if (!activeGame || !sessionId) return;
  if (activeGame.sessionId === sessionId) return;
  if (activeGame.sessionId == null) {
    activeGame.sessionId = sessionId;
    log('session id', sessionId);
    patchLive({ lobby: sessionId });
    if (pending) evaluatePending('session');
    return;
  }
  const classId = activeGame.classId;
  log('session changed', { from: activeGame.sessionId, to: sessionId });
  endGame('session changed');
  onGameStart(classId, sessionId, false);
}

// Sicher TFT (28164/21570 sofort, 5426 erst nach game_mode): Hauptfenster
// einmal je Partie setzen. Steht das Fortsetzen noch aus, wartet es darauf.
function onTftConfirmed(): void {
  if (!activeGame || pending || mainHandled) return;
  mainHandled = true;
  void runPolicy('game-start', { handled: false });
  scheduleSnapshot();
  void loadLobbyFor(live.roster);
}

function endGame(reason: string): void {
  if (!activeGame) return;
  const wasTft = live.wasTft;
  const real = match.placement != null || match.ended;
  log('game end', { reason, wasTft, real, placement: match.placement, ended: match.ended, pending: !!pending });
  const finished: WaitGame | null = wasTft && real
    ? { start: match.startedAt, end: Date.now(), placement: match.placement }
    : null;
  if (wasTft && !real && !pending) saveSnapshot();
  activeGame = null;
  armGen++;
  pending = null;
  if (wasTft && !real) {
    // Spielabsturz oder Verbindung weg: kein Paket, kein Popup — wer sich
    // wieder verbindet, setzt die Partie fort. Eine noch gehaltene aeltere
    // Partie geht vorher raus, statt verloren zu gehen.
    if (held) releaseHeld('replaced');
    held = match;
    clearHold();
    holdTimer = setTimeout(() => {
      log('hold expired');
      write('ms.resume', null);
      releaseHeld('hold expired');
    }, HOLD_MS);
  } else {
    void submit();
    if (wasTft) write('ms.resume', null);
  }
  match = newMatch();
  sawShopVisibleEvent = false;
  oppFresh = false;
  setItemOffer([], null);
  live = { ...emptyMatchState(), updatedAt: Date.now() };
  write('ms.live', live);
  syncOverlays();
  void runPolicy('game-end', { wasTft: wasTft && real });
  winChain(async () => { await setTopmost('main', false); });
  if (finished) startWait(finished);
}

// Waechter: haengt eine Partie, obwohl das Spiel nicht mehr laeuft (verpasstes
// Ereignis), oder laeuft schon die naechste?
async function watchdog(source: string): Promise<void> {
  if (!activeGame) return;
  const g = await runningGame();
  if (!activeGame) return;
  const cls = g ? gameClassId(g) : null;
  if (!g || cls !== activeGame.classId) {
    log('watchdog', { source, action: 'end', running: cls });
    endGame('watchdog');
    if (g && isTftGame(cls)) onGameStart(cls, sessionOf(g), false);
    return;
  }
  updateSession(sessionOf(g));
  if (pending) evaluatePending('watchdog');
  // Fenster kann ohne Meldung den Bildschirm gewechselt haben (Werbung, ab 0.11).
  checkMainOffGame(source);
}

// ---------- League-Client (Launcher 10902) ----------

const launcher = { running: false, queueId: null as number | null, phase: null as string | null, platform: null as string | null };
const isLauncher = (classId: unknown) => (LAUNCHER_IDS as readonly number[]).includes(Number(classId));

function armLauncher(tries = 0): void {
  overwolf.games.launchers.events.setRequiredFeatures(LAUNCHER_IDS[0], LAUNCHER_FEATURES, r => {
    log('launcher features', r?.success, (r as { error?: string })?.error || '', r?.supportedFeatures || '', tries + 1);
    if (!r?.success && launcher.running && tries < 20) setTimeout(() => armLauncher(tries + 1), 5000);
  });
}

function onLauncherInfo(e: unknown): void {
  const u = parseLauncherInfo((e as { info?: unknown })?.info);
  if (!Object.keys(u).length) return;
  if (u.queueId !== undefined) {
    launcher.queueId = u.queueId ?? null;
    if (activeGame && u.queueId && live.queueId !== u.queueId) patchLive({ queueId: u.queueId });
  }
  if (u.phase !== undefined) launcher.phase = u.phase ?? null;
  if (u.platform) launcher.platform = u.platform;
  log('launcher info', u);
}

// Modus der laufenden Partie beim Client nachfragen (bis 6 Versuche alle 5 s:
// die Client-Features greifen erst nach armLauncher).
function askQueueId(tries = 0): void {
  if (!activeGame || live.queueId != null) return;
  try {
    overwolf.games.launchers.events.getInfo(LAUNCHER_IDS[0], r => {
      const u = parseLauncherInfo((r as { res?: unknown })?.res);
      log('launcher getInfo', { ok: r?.success ?? null, queueId: u.queueId ?? null, tries: tries + 1 });
      if (u.queueId) {
        launcher.queueId = u.queueId;
        if (activeGame && live.queueId !== u.queueId) patchLive({ queueId: u.queueId });
      } else if (tries < 5) {
        setTimeout(() => askQueueId(tries + 1), 5000);
      }
    });
  } catch (e) {
    log('launcher getInfo failed', errMsg(e));
  }
}

function runningLaunchers(): Promise<overwolf.games.launchers.LauncherInfo[]> {
  return new Promise(res => {
    try {
      overwolf.games.launchers.getRunningLaunchersInfo(r => res(r?.launchers || []));
    } catch {
      res([]);
    }
  });
}

// ---------- Hauptfenster ----------

function runningGame(): Promise<overwolf.games.GetRunningGameInfoResult | null> {
  return new Promise(res => overwolf.games.getRunningGameInfo(r => res(r?.isRunning ? r : null)));
}

const sessionOf = (g: { sessionId?: string } | null | undefined): string | null => (g?.sessionId ? String(g.sessionId) : null);
const gameHandle = (g: unknown): number | null => {
  const v = (g as { monitorHandle?: { value?: number } } | null)?.monitorHandle?.value;
  return typeof v === 'number' ? v : null;
};

function monitors(): Promise<Mon[]> {
  return new Promise(res => {
    try {
      overwolf.utils.getMonitorsList(r => res((r?.displays || []).map(toMon).filter((m): m is Mon => !!m)));
    } catch {
      res([]);
    }
  });
}

const rectOf = (w: overwolf.windows.WindowInfo) => ({ left: w.left, top: w.top, width: w.width, height: w.height });

// Fenster-Aktionen nacheinander: zwei gleichzeitige Umzuege oder Minimieren
// waehrend eines Zeigens ergaben vorher Zufallsergebnisse.
let chain: Promise<void> = Promise.resolve();
// Bleibt ein Overwolf-Rueckruf aus, haengt sonst die ganze Kette und kein
// Fenster oeffnet oder schliesst sich mehr.
const WIN_STEP_MAX_MS = 10_000;
function winChain(fn: () => Promise<void>, label = 'window'): Promise<void> {
  chain = chain.then(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ${WIN_STEP_MAX_MS} ms`)), WIN_STEP_MAX_MS);
    });
    return Promise.race([fn(), timeout]).finally(() => clearTimeout(timer));
  }).catch(e => log('window step failed', label, errMsg(e)));
  return chain;
}

// Zeitpunkt, zu dem der Nutzer das Hauptfenster selbst geoeffnet hat. Kurz
// danach wird es beim Spielstart nicht minimiert.
let userShownAt = 0;
const USER_SHOWN_GRACE_MS = 10_000;

function runPolicy(trigger: Trigger, extra: Partial<PolicyInput> = {}): Promise<void> {
  return winChain(async () => {
    const s = read('ms.settings');
    const [g, mons, mainVisible, overlayVisible] = await Promise.all([runningGame(), monitors(), isVisible('main'), isVisible('main_overlay')]);
    const input: PolicyInput = {
      trigger, mode: s.mode, monitors: mons.length || null, inTft: !!activeGame && live.inTft,
      gameFocused: g ? !!g.isInFocus : null, mainVisible, overlayVisible, autoMove: s.autoMove,
      startWithClient: s.startWithClient, popupOnEnd: s.popupOnEnd, wasTft: false, coldStart: false,
      handled: false, userShown: Date.now() - userShownAt < USER_SHOWN_GRACE_MS, ...extra,
    };
    const d = decide(input);
    log('window policy', { trigger, layout: d.layout, why: d.why, steps: d.steps, monitors: mons.length, gameFocused: input.gameFocused, mainVisible });
    for (const step of d.steps) await runStep(step, g, mons);
  }, trigger);
}

async function runStep(step: Step, g: overwolf.games.GetRunningGameInfoResult | null, mons: Mon[]): Promise<void> {
  switch (step.op) {
    case 'main-show':
      await show('main');
      if (step.move) await moveMainOffGame(g, mons);
      await bringBack(mons);
      await front('main', step.focus);
      await updateTopmost(g, mons);
      return;
    case 'main-minimize':
      if (activeGame) await rememberMainMonitor(g, mons);
      if (await isVisible('main')) await minimize('main');
      return;
    case 'main-park': {
      const w = await obtain('main');
      if (!w || !(await isVisible('main'))) return;
      const gm = gameMonitor(mons, gameHandle(g));
      const on = monitorOf(mons, rectOf(w), w.monitorId);
      if (!gm || !on || on.id === gm.id) await minimize('main');
      else await updateTopmost(g, mons);
      return;
    }
    case 'overlay-show':
      await show('main_overlay');
      await front('main_overlay', true);
      return;
    case 'overlay-close':
      await close('main_overlay');
      return;
  }
}

async function moveMainOffGame(g: overwolf.games.GetRunningGameInfoResult | null, mons: Mon[]): Promise<void> {
  const target = pickTarget(mons, gameHandle(g), read('ms.winpos')?.monitorId);
  const w = await obtain('main');
  if (!target || !w) { log('main move', { action: 'no target', monitors: mons.length }); return; }
  const on = monitorOf(mons, rectOf(w), w.monitorId);
  if (on?.id === target.id) return;
  const r = centerOn(target, { width: w.width, height: w.height });
  const resize = r.width !== w.width || r.height !== w.height;
  await moveTo('main', r.left, r.top, resize ? r.width : undefined, resize ? r.height : undefined);
  log('main move', { from: on?.id ?? null, to: target.id, left: r.left, top: r.top, resize });
}

// Liegt das Hauptfenster neben allen Bildschirmen (abgesteckt, Aufloesung
// gewechselt), kommt es mittig auf den Hauptbildschirm zurueck.
async function bringBack(mons: Mon[]): Promise<void> {
  const w = await obtain('main');
  if (!w || !isOffscreen(mons, rectOf(w))) return;
  const primary = mons.find(m => m.primary) ?? mons[0];
  if (!primary) return;
  const r = centerOn(primary, { width: w.width, height: w.height });
  await moveTo('main', r.left, r.top, r.width, r.height);
  log('main brought back', { to: primary.id });
}

// Immer oben nur, wenn das Hauptfenster auf dem Spiel-Bildschirm liegt (sonst
// verdeckt es auf dem zweiten Bildschirm andere Fenster ohne Grund).
async function updateTopmost(g: overwolf.games.GetRunningGameInfoResult | null, mons: Mon[]): Promise<void> {
  if (!activeGame || !live.inTft) { setMainOffGame(false, 'topmost'); await setTopmost('main', false); return; }
  const w = await obtain('main');
  if (!w) return;
  const gm = mons.length ? gameMonitor(mons, gameHandle(g)) : null;
  const on = mons.length ? monitorOf(mons, rectOf(w), w.monitorId) : null;
  setMainOffGame(!!gm && !!on && gm.id !== on.id, 'topmost');
  await setTopmost('main', !gm || !on || gm.id === on.id);
}

// ms.live.mainOffGame (ab 0.11): das Hauptfenster liegt nachweislich auf einem
// anderen Bildschirm als das Spiel. Nur dann Werbung und Kaufknopf waehrend
// der Partie (Riot). Ohne Bildschirmliste, Fensterlage oder Spiel-Bildschirm:
// nein. Jede Partie beginnt mit false (emptyMatchState); gesetzt hier, nach
// dem Zeigen/Ziehen des Fensters, bei Fensterzustand normal/maximiert und im
// 60-s-Waechter.
function setMainOffGame(value: boolean, source: string): void {
  if (live.mainOffGame === value) return;
  log('main off game', { value, source });
  patchLive({ mainOffGame: value });
}

function checkMainOffGame(source: string): void {
  if (!activeGame || !live.inTft) { setMainOffGame(false, source); return; }
  void winChain(async () => {
    const [g, mons, w] = await Promise.all([runningGame(), monitors(), obtain('main')]);
    if (!activeGame || !live.inTft) return;
    const gm = w && mons.length ? gameMonitor(mons, gameHandle(g)) : null;
    const on = w && mons.length ? monitorOf(mons, rectOf(w), w.monitorId) : null;
    setMainOffGame(!!gm && !!on && gm.id !== on.id, source);
  }, 'main-off-game');
}

// Hat der Nutzer das Hauptfenster waehrend einer Partie auf einen anderen
// Bildschirm gelegt, kommt es beim naechsten Mal wieder dorthin.
async function rememberMainMonitor(g: overwolf.games.GetRunningGameInfoResult | null, mons: Mon[]): Promise<void> {
  if (mons.length < 2) return;
  const w = await obtain('main');
  if (!w || !(await isVisible('main'))) return;
  const gm = gameMonitor(mons, gameHandle(g));
  const on = monitorOf(mons, rectOf(w), w.monitorId);
  if (on && gm && on.id !== gm.id && read('ms.winpos')?.monitorId !== on.id) {
    write('ms.winpos', { monitorId: on.id });
    log('main monitor remembered', on.id);
  }
}

// Wie wurde die App geoeffnet? cold = erster Start dieser Instanz.
function handleLaunch(kind: LaunchKind | null, origin: string | null, cold: boolean): void {
  log('launch', { origin, kind, cold, launcher: launcher.running, game: activeGame?.classId ?? null });
  if (kind === 'click') {
    userShownAt = Date.now();
    void watchdog('click').then(() => runPolicy('click'));
    return;
  }
  if (kind === 'unknown') { void runPolicy('unknown'); return; }
  // Selbststart: nur der League-Client holt das Hauptfenster (Schalter
  // „Mit dem League-Client starten“), und nur beim Kaltstart der App.
  if (cold && launcher.running && !activeGame) void runPolicy('client', { coldStart: true });
}

// ---------- Overlays ----------

// Lagen: src/lib/placement.ts. Shop, Item-Leiste und (ab 0.9) die
// Gegner-Markierung mit fester Groesse; die Markierung liegt auf Riots
// Spielerliste (scoreboardBox, Feinregler in den Einstellungen).
const PLACED = new Set<OverlayName>(['shop', 'matchup', 'items']);
const placed = new Set<OverlayName>();
const shown = new Set<OverlayName>();

async function place(name: OverlayName): Promise<void> {
  if (name !== 'shop' && name !== 'matchup' && name !== 'items') return;
  const g = await runningGame();
  const r = g ? rectFromGame(g.logicalWidth || g.width, g.logicalHeight || g.height) : null;
  if (!r) return;
  const box = name === 'matchup' ? scoreboardBox(r, read('ms.settings').matchupNudge) : overlayBox(name, r, null);
  let ok = await moveTo(name, box.left, box.top, box.width, box.height);
  // Direkt nach dem Oeffnen nimmt Overwolf die Lage manchmal nicht an.
  if (!ok) {
    await new Promise(res => setTimeout(res, 800));
    ok = await moveTo(name, box.left, box.top, box.width, box.height);
  }
  if (name === 'matchup') log('overlay placed', { name, ok, box: { l: Math.round(box.left), t: Math.round(box.top), w: Math.round(box.width ?? 0), h: Math.round(box.height ?? 0) }, rect: r });
  if (ok) placed.add(name);
}

// Lage neu setzen (Aufloesung gewechselt, Lage verschoben oder zurueckgesetzt).
function replace(name: OverlayName): void {
  placed.delete(name);
  if (shown.has(name)) void winChain(() => place(name), `place ${name}`);
}

async function setOverlay(name: OverlayName, want: boolean): Promise<void> {
  if (want === shown.has(name)) return;
  if (want) {
    shown.add(name);
    await show(name);
    if (PLACED.has(name) && !placed.has(name)) await place(name);
  } else {
    shown.delete(name);
    if (name === 'matchup') {
      // Welche Bedingung aus wantedOverlays() das Overlay schliesst.
      log('overlay hidden', { name, tft: !!activeGame && live.inTft, setting: read('ms.settings').opponent, dismissed: live.dismissed.includes(name) });
    }
    await close(name);
    placed.delete(name);
  }
}

function wantedOverlays(): Record<OverlayName, boolean> {
  const s = read('ms.settings');
  const pin = read('ms.pin');
  const tft = !!activeGame && live.inTft;
  const off = new Set(live.dismissed);
  return {
    // Comp-Overlay: mit angehefteter Comp, sonst als Comp-Auswahl (Schalter).
    pinned: tft && s.pinned && (!!pin || s.compPicker) && !off.has('pinned'),
    // Shop bleibt offen und blendet seinen Inhalt aus, wenn der Shop zu ist.
    shop: tft && s.shop && !!pin && !off.has('shop'),
    matchup: tft && s.opponent && !off.has('matchup'),
    items: tft && s.items && !!read('ms.item')?.offer.length,
  };
}

// Mehrere Aenderungen kurz hintereinander = ein Abgleich.
let syncQueued = false;
function syncOverlays(): void {
  if (syncQueued) return;
  syncQueued = true;
  void winChain(async () => {
    syncQueued = false;
    const want = wantedOverlays();
    for (const name of OVERLAY_NAMES) await setOverlay(name, want[name]);
    if (!activeGame && shownMainOverlay) { shownMainOverlay = false; await close('main_overlay'); }
  }, 'overlays');
}
let shownMainOverlay = false;

// Vom Spieler mit × geschlossen: bleibt zu bis zur naechsten Partie oder bis
// er den Schalter in den Einstellungen neu einschaltet.
function dismiss(name: string): void {
  if (!(OVERLAY_NAMES as readonly string[]).includes(name)) return;
  const n = name as OverlayName;
  log('overlay dismissed', n);
  if (!live.dismissed.includes(n)) patchLive({ dismissed: [...live.dismissed, n] });
}

// ---------- Daten ----------

// Detail der angehefteten Comp (Aufstellung, fruehe Boards) fuer das Overlay.
// Die Overlays laden nie selbst, deshalb holt es das Hintergrundfenster.
let pinDetailFor = '';

async function loadPinDetail(force = false): Promise<void> {
  const pin = read('ms.pin');
  if (!pin) {
    pinDetailFor = '';
    if (read('ms.pinDetail')) write('ms.pinDetail', null);
    return;
  }
  const filter = read('ms.compFilter');
  const want = `${filterSig(filter)}|${pin.key}|${pin.slug}|${pin.guideId ?? ''}`;
  const cur = read('ms.pinDetail');
  if (!force && want === pinDetailFor && cur?.key === pin.key && Date.now() - cur.fetchedAt < REFRESH_MS) return;
  pinDetailFor = want;
  try {
    // Dieselbe MetaTFT-Comp wie die Comp-Liste (guide), wie im Hauptfenster.
    const data = await loadCompDetail(pin.slug, pin.units.map(u => u.id), [...new Set([...pin.carries, ...pin.itemCarriers])], pin.guideId ?? null, filter);
    if (read('ms.pin')?.key === pin.key) write('ms.pinDetail', { key: pin.key, fetchedAt: Date.now(), data });
  } catch (e) {
    pinDetailFor = '';
    log('pin detail failed', errMsg(e));
  }
}

// Angeheftete Comp nach einer neuen Liste (comp-list.ts pinVerdict): frische
// Zahlen, auch wenn sie inzwischen als Teil einer anderen Comp gefuehrt wird;
// weg bei neuem Set oder wenn sie in der breiten Liste zweimal im Abstand von
// mindestens 30 min fehlt. Nie waehrend einer Partie.
const PIN_MISSING_MS = 30 * 60_000;
let pinMissingAt = 0;

function checkPin(resp: NonNullable<Awaited<ReturnType<typeof loadCompList>>>): void {
  const pin = read('ms.pin');
  if (!pin) { pinMissingAt = 0; return; }
  const v = pinVerdict(pin, resp);
  if (v.action === 'replace') {
    pinMissingAt = 0;
    const next = pinFrom(v.comp, resp.set ?? null, pin.slug);
    if (next.key !== pin.key) log('pin re-anchored', { from: pin.key, to: next.key });
    if (JSON.stringify(next) !== JSON.stringify(pin)) write('ms.pin', next);
    return;
  }
  if (v.action === 'keep' || activeGame) return;
  if (v.action === 'drop') {
    log('pin dropped', { key: pin.key, reason: v.reason, pinSet: pin.set ?? null, set: resp.set });
    write('ms.pin', null);
    return;
  }
  const now = Date.now();
  if (!pinMissingAt) { pinMissingAt = now; log('pin missing', { key: pin.key, first: true }); return; }
  if (now - pinMissingAt < PIN_MISSING_MS) return;
  log('pin dropped', { key: pin.key, reason: 'missing', since: new Date(pinMissingAt).toISOString() });
  pinMissingAt = 0;
  write('ms.pin', null);
}

// ---- Listen der Reiter (ab 0.10) --------------------------------------------
//
// NACHEINANDER: erst die Comp-Liste (Overlays, angeheftete Comp), dann was der
// sichtbare Reiter des Hauptfensters braucht (ms.view). Laeuft schon eine
// Runde, folgt genau eine weitere (die neuesten Wuensche), nie zwei parallel.
let visibleRunning = false;
let visibleAgain = false;
let visibleForce = false;
let buildsRetry: ReturnType<typeof setTimeout> | null = null;
let boxesRetry: ReturnType<typeof setTimeout> | null = null;
const buildsTries = new Map<string, number>();

async function loadVisible(force = false): Promise<void> {
  visibleForce ||= force;
  if (visibleRunning) { visibleAgain = true; return; }
  visibleRunning = true;
  try {
    do {
      visibleAgain = false;
      const f = visibleForce;
      visibleForce = false;
      const list = await loadCompList(f);
      if (list) checkPin(list);
      const view = read('ms.view');
      switch (view.tab) {
        case 'comps': await loadDelta('comp', f); break;
        case 'units':
          if (view.unitId) await loadUnitView(view.unitId, f);
          else { await loadUnitList(f); await loadDelta('unit', f); }
          break;
        case 'unlocks': await loadUnitList(f); break;
        case 'items': await loadItemList(f); await loadDelta('item', f); break;
        case 'tables': await loadTables(f); break;
        case 'build':
          await loadBuildOptions(f);
          await loadBuildAnswer();
          await loadBuildBoxes(retryBoxes, f);
          break;
      }
    } while (visibleAgain);
  } catch (e) {
    log('visible load failed', errMsg(e));
  } finally {
    visibleRunning = false;
  }
}

// Unit-Detail, danach der teure Explorer-Teil (nur mit Explorer und Schalter an).
async function loadUnitView(id: string, force: boolean): Promise<void> {
  const d = await loadUnitDetail(id, force) ?? (read('ms.unitDetail')?.data.id === id ? read('ms.unitDetail')!.data : null);
  if (!d || !d.explorer || read('ms.lookups')?.data.features?.unitBuilds === false) return;
  const v = read('ms.view');
  if (v.unitId !== id) return;
  await loadUnitBuilds(id, v.star, v.n, e => {
    // 503 belegt / 429 Sperre je IP: nach Retry-After von selbst neu (hoechstens 5-mal je Abfrage).
    if (e.status !== 503 && e.status !== 429) return {};
    const key = `${id}|${v.star}|${v.n}`;
    const tries = (buildsTries.get(key) ?? 0) + 1;
    buildsTries.set(key, tries);
    if (tries > 5) return {};
    const wait = retryAfterMs(e.retryAfter, e.status === 429 ? 30_000 : 10_000);
    if (buildsRetry) clearTimeout(buildsRetry);
    buildsRetry = setTimeout(() => { buildsRetry = null; void loadVisible(); }, wait);
    return { retryAt: Date.now() + wait };
  });
}

function retryBoxes(ms: number): void {
  if (boxesRetry) clearTimeout(boxesRetry);
  boxesRetry = setTimeout(() => { boxesRetry = null; if (read('ms.view').tab === 'build') void loadBuildBoxes(retryBoxes); }, ms);
}

async function refreshData(force = false): Promise<void> {
  await Promise.all([loadVisible(force), loadLookups(force), loadItemStats(force)]);
  await loadPinDetail(force);
}

// Kurz warten, bis der Nutzer fertig ist (mehrere Klicks = ein Abruf).
function debounced(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; fn(); }, ms);
  };
}

// Filter gewechselt (Hauptfenster oder Overlay): neue Liste und neuer Reiter-Inhalt.
let lastFilterSig = filterSig(read('ms.compFilter'));
const onFilter = debounced(() => { void loadVisible(); void loadPinDetail(); }, 300);
subscribe(['ms.compFilter'], () => {
  const sig = filterSig(read('ms.compFilter'));
  if (sig === lastFilterSig) return;
  lastFilterSig = sig;
  onFilter();
});

// Reiter, Unit oder Builds-Wahl im Hauptfenster gewechselt.
const onView = debounced(() => void loadVisible(), 50);
subscribe(['ms.view'], onView);

// What to build: Boxen geaendert (eine nach der anderen laden), Satz der Suchleiste.
const onBoxes = debounced(() => { if (read('ms.view').tab === 'build') void loadBuildBoxes(retryBoxes); }, 300);
subscribe(['ms.buildBoxes'], onBoxes);
subscribe(['ms.buildAsk'], () => { void loadBuildAnswer(); });

// Mitspieler der Partie: einmal je neuer Namensliste, nur aus unserer
// Datenbank (keine Riot-Abrufe). Leer = Anzeige leer.
let lobbyKey = '';
async function loadLobbyFor(roster: RosterRow[]): Promise<void> {
  if (!activeGame || !live.inTft || !read('ms.settings').scout) return;
  const names = roster.map(r => r.name).filter(n => n.includes('#') && !isMe(n, match.handle ?? read('ms.me')));
  if (names.length < 2) return;
  const key = [...names].sort().join('|');
  if (key === lobbyKey) return;
  lobbyKey = key;
  const region = match.region ?? launcher.platform ?? null;
  try {
    const r = await loadLobby(names, region);
    if (lobbyKey !== key) return;
    const players = Object.fromEntries(r.players.map(p => [p.name, p]));
    write('ms.lobby', { names: key, at: Date.now(), players });
    log('lobby', { asked: names.length, found: r.players.filter(p => p.found).length, ranked: r.players.filter(p => p.tier).length, region });
  } catch (e) {
    log('lobby failed', errMsg(e));
    lobbyKey = '';
  }
}

// Eigenes Profil fuer die Live-Spalte: Rang und letzte Platzierungen. Bei 429
// (Riot-Grenze) kein sofortiger Neuversuch, erst beim naechsten Anlass.
// Ab 0.11.1: ein Abruf zur Zeit; wer waehrenddessen mit force ruft, laedt danach
// neu (bis 0.11.0 ging der Aufruf still verloren, z. B. nach einem Kontowechsel).
// Ergebnis fuer die Nachfrage nach dem Spiel: ok | kept (Riot lieferte die
// Spiel-Liste nicht, gespeicherter Stand bleibt) | failed | skipped.
// after = neueste Spiel-ID, siehe loadPlayer.
type ProfileResult = 'ok' | 'kept' | 'failed' | 'skipped';
let profileJob: Promise<ProfileResult> | null = null;
async function loadProfile(force: boolean, after: string | null = null): Promise<ProfileResult> {
  while (profileJob) {
    await profileJob;
    if (!force) return 'skipped';
  }
  const me = read('ms.me');
  if (!me || !me.includes('#')) return 'skipped';
  const cur = read('ms.profile');
  if (!force && cur?.name === me && Date.now() - cur.fetchedAt < PROFILE_TTL) return 'skipped';
  const job = (async (): Promise<ProfileResult> => {
    try {
      const data = await loadPlayer(me, 0, { lobby: false, region: regionFromHandle(me) ?? launcher.platform, after });
      // Konto waehrenddessen gewechselt: Antwort gehoert dem alten.
      if (read('ms.me') !== me) return 'failed';
      const partial = !!data.missing?.includes('matches');
      const old = read('ms.profile');
      // Nie eine volle Liste durch eine leere ersetzen, nur weil Riot gerade nicht lieferte.
      if (partial && old?.name === me && old.data.matches.length > 0) {
        log('profile kept', { missing: data.missing });
        return 'kept';
      }
      write('ms.profile', { name: me, fetchedAt: Date.now(), data });
      log('profile', { matches: data.matches.length, ranked: !!data.ranked, newest: data.matches[0]?.id ?? null, after, missing: data.missing ?? null });
      return partial ? 'kept' : 'ok';
    } catch (e) {
      log('profile failed', { status: (e as { status?: number }).status ?? null, error: errMsg(e) });
      return 'failed';
    }
  })();
  profileJob = job;
  try {
    return await job;
  } finally {
    if (profileJob === job) profileJob = null;
  }
}

// ---------- Nachfrage nach dem Spiel (ab 0.11.1) ----------
//
// Riot traegt ein Spiel erst ein, wenn die ganze Lobby fertig ist (bis ~21 min
// nach dem eigenen Ausscheiden). Regeln: lib/profile-wait.ts. Je Takt ein
// leichter Abruf (nur Spiel-IDs); das volle Profil erst bei einer neuen ID. Der
// Zustand steht in ms.profileWait und uebersteht einen Neustart der App.
let waitTimer: ReturnType<typeof setTimeout> | null = null;
let waitBusy = false;

function scheduleWait(): void {
  if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
  const w = read('ms.profileWait');
  if (!w || w.open.length === 0) return;
  waitTimer = setTimeout(() => { waitTimer = null; void waitTick(); }, Math.max(1000, w.next - Date.now()));
}

function startWait(g: WaitGame): void {
  const me = read('ms.me');
  if (!me || !me.includes('#')) return;
  const cur = read('ms.profile');
  const known = cur?.name === me ? cur.data.matches.map(m => m.id) : [];
  const w = addGame(read('ms.profileWait'), { me, ...g }, known, Date.now());
  write('ms.profileWait', w);
  log('wait start', { open: w.open.length, placement: g.placement, firstInS: Math.round((w.next - Date.now()) / 1000) });
  scheduleWait();
}

/** Netz wieder da: offene Nachfrage gleich ausfuehren. */
function pokeWait(): void {
  const w = read('ms.profileWait');
  if (waitState(w, Date.now()) !== 'active' || !w) return;
  write('ms.profileWait', { ...w, next: Math.min(w.next, Date.now() + 2000) });
  scheduleWait();
}

async function waitTick(): Promise<void> {
  if (waitBusy) return;
  const w0 = read('ms.profileWait');
  const me = read('ms.me');
  if (!w0 || w0.open.length === 0) return;
  if (!me || w0.me !== me) { write('ms.profileWait', null); return; }
  if (waitState(w0, Date.now()) === 'expired') {
    // Frist um: einmal voll laden, dann aufhoeren.
    log('wait expired', { open: w0.open.length });
    write('ms.profileWait', { ...w0, open: [] });
    void loadProfile(true);
    return;
  }
  waitBusy = true;
  try {
    const prof = read('ms.profile');
    const puuid = prof?.name === me ? prof.data.player.puuid : null;
    const region = prof?.name === me ? prof.data.region : null;
    if (!puuid || !region) {
      // Noch kein Profil (erste Partie mit der App): volles Profil holen, danach weiter wie gewohnt.
      const r = await loadProfile(true);
      const w1 = read('ms.profileWait');
      if (w1 && w1.me === me) write('ms.profileWait', nextAfterCheck(w1, Date.now(), r === 'ok'));
      return;
    }
    let ids: string[];
    try {
      ids = (await loadSinceIds(puuid, region, sinceSec(w0))).ids;
    } catch (e) {
      const err = e as ApiError;
      const rateLimited = err.status === 429 || err.code === 'riot_rate_limit' || err.code === 'rate_limited';
      log('wait check failed', { status: err.status ?? null, code: err.code ?? null });
      // Kennung passt nicht mehr: Profil (mit neuer Kennung) neu holen.
      if (err.code === 'bad_puuid') await loadProfile(true);
      const w1 = read('ms.profileWait');
      if (w1 && w1.me === me) write('ms.profileWait', nextAfterCheck(w1, Date.now(), false, rateLimited));
      return;
    }
    const fresh = freshIds(w0, ids);
    if (fresh.length === 0) {
      const w1 = read('ms.profileWait');
      if (w1 && w1.me === me) write('ms.profileWait', nextAfterCheck(w1, Date.now(), true));
      log('wait check', { ids: ids.length, open: w0.open.length });
      return;
    }
    const r = await loadProfile(true, fresh[0]);
    const w1 = read('ms.profileWait');
    if (!w1 || w1.me !== me) return;
    if (r !== 'ok') {
      write('ms.profileWait', nextAfterCheck(w1, Date.now(), false));
      log('wait found, profile not loaded', { fresh: fresh.length, result: r });
      return;
    }
    const done = confirmIds(w1, fresh);
    write('ms.profileWait', done.open.length ? nextAfterCheck(done, Date.now(), true) : done);
    log('wait found', { fresh: fresh.length, open: done.open.length });
  } finally {
    waitBusy = false;
    scheduleWait();
  }
}

// ---------- Abo „Werbefrei" (ab 0.11) ----------
//
// Status fragt das Hintergrundfenster direkt bei Overwolf, wie Overwolfs
// Beispiel-App: Bearer-Token aus generateUserSessionToken (15 min gueltig).
// Scheitert der Abruf mit TypeError, hat ihn der Browser geblockt (CORS, die
// Schnittstelle sendet keine CORS-Koepfe) oder das Netz fehlt — dann steht
// 'subs-cors' im Log, und der Weg ueber eine eigene Route waere noetig (Plan B3).
//
// Eine Pruefung zur Zeit; kommt waehrend einer ein neuer Anlass, folgt genau
// eine weitere (Nachlauf, nicht verwerfen wie beim Profil). Geschrieben wird
// nur, wenn die Laufnummer noch die neueste ist und am Ende dasselbe Konto
// angemeldet ist wie am Anfang. Jeder Overwolf-Rueckruf und jeder Abruf hat
// ein Zeitlimit, sonst haengt eine ausbleibende Antwort alle weiteren Pruefungen.
// Scheitert eine Pruefung, bleibt der alte Stand stehen (Gnadenfrist, subs.ts).
const SUBS_EVERY_MS = 6 * 60 * 60_000;
const SUBS_CALL_MAX_MS = 10_000;
const SUBS_FETCH_MAX_MS = 15_000;
const SUBS_MAX_ROUNDS = 5;
// Overwolf meldet nach einem Anmelde-Wechsel den neuen Nutzer verspaetet
// (bekannter Fehler, die Beispiel-App wartet ebenfalls 5 s).
const LOGIN_SETTLE_MS = 5000;
const LOGIN_LATE_MS = 30_000;
const appId = appIdFrom(location.hostname);
let subsRunning = false;
let subsAgain = false;
let subsRun = 0;

function patchSubs(p: Partial<SubsState>): void {
  const cur = read('ms.subs');
  const next = { ...cur, ...p };
  if (JSON.stringify(next) !== JSON.stringify(cur)) write('ms.subs', next);
}

// Overwolf-Rueckruf als Promise mit Zeitlimit. Fehlt overwolf.profile, wirft
// es hier (abgefangen) und nicht beim Start der App.
function owCall<T>(label: string, call: (cb: (r: T) => void) => void): Promise<T> {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`${label} timeout ${SUBS_CALL_MAX_MS} ms`)), SUBS_CALL_MAX_MS);
    try {
      call(r => { clearTimeout(timer); res(r); });
    } catch (e) {
      clearTimeout(timer);
      rej(e);
    }
  });
}

// uuid '' = niemand angemeldet. „Abgemeldet" kommt nur von hier, nie aus dem
// Inhalt eines Anmelde-Ereignisses.
async function owUser(): Promise<{ uuid: string; username: string }> {
  const r = await owCall<overwolf.profile.GetCurrentUserResult>('getCurrentUser', cb => overwolf.profile.getCurrentUser(cb));
  if (!r?.success) throw new Error(`getCurrentUser: ${(r as { error?: string })?.error || 'failed'}`);
  return { uuid: String(r.uuid ?? ''), username: String(r.username ?? '') };
}

async function owToken(): Promise<string> {
  const r = await owCall<overwolf.profile.GenerateUserSessionTokenResult>('generateUserSessionToken', cb => overwolf.profile.generateUserSessionToken(cb));
  if (!r?.success || !r.token) throw new Error(`token: ${(r as { error?: string })?.error || 'failed'}`);
  return r.token;
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SUBS_FETCH_MAX_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Abo-Status pruefen — eine Funktion fuer alle Anlaesse (Start, Anmeldung, Rueckkehr, Einstellungen, Takt, online). */
async function checkSubs(reason: string): Promise<void> {
  if (!TEBEX_STORE_TOKEN) return;
  if (subsRunning) { subsAgain = true; return; }
  subsRunning = true;
  try {
    let rounds = 0;
    do {
      subsAgain = false;
      await checkSubsOnce(rounds ? `${reason}+again` : reason);
    } while (subsAgain && ++rounds < SUBS_MAX_ROUNDS);
  } finally {
    subsRunning = false;
  }
}

async function checkSubsOnce(reason: string): Promise<void> {
  const run = ++subsRun;
  const fresh = () => run === subsRun;
  let step = 'user';
  try {
    const user = await owUser();
    if (fresh()) patchSubs({ currentUuid: user.uuid });
    if (!user.uuid) {
      // Abgemeldet: Werbung, nichts zu fragen.
      if (fresh()) patchSubs({ lastCheckedAt: Date.now() });
      log('subs', { reason, user: false });
      return;
    }
    step = 'token';
    const token = await owToken();
    step = 'fetch';
    let body: unknown;
    try {
      body = await fetchJson(statusUrl(TEBEX_STORE_TOKEN, appId), { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      if (e instanceof TypeError) log('subs-cors', { reason, online: navigator.onLine, error: errMsg(e) });
      throw e;
    }
    step = 'parse';
    const v = parseSubsResponse(body);
    if (!v) throw new Error('unknown format');
    if (v.unknown.length) log('subs unknown state', v.unknown);
    step = 'recheck';
    const after = await owUser();
    if (!fresh() || after.uuid !== user.uuid) {
      log('subs stale', { reason, newer: !fresh(), sameUser: after.uuid === user.uuid });
      if (fresh()) subsAgain = true;
      return;
    }
    const now = Date.now();
    patchSubs(v.adFree
      ? { currentUuid: user.uuid, adFreeUuid: user.uuid, adFreeConfirmedAt: now, lastCheckedAt: now }
      : { currentUuid: user.uuid, adFreeUuid: '', adFreeConfirmedAt: 0, lastCheckedAt: now });
    log('subs', { reason, adFree: v.adFree });
    if (v.adFree) stopCheckoutRechecks();
  } catch (e) {
    log('subs failed', { reason, step, status: (e as { status?: number }).status ?? null, error: errMsg(e) });
    if (fresh()) patchSubs({ failedAt: Date.now() });
  }
}

// Anmelde-Wechsel: Kennung sofort (ohne Netz), Pruefung nach 5 s; meldet
// Overwolf dann noch einen anderen Namen als das Ereignis, in 30 s noch einmal.
let loginTimer: ReturnType<typeof setTimeout> | null = null;
function onLoginChanged(e: overwolf.profile.LoginStateChangedEvent): void {
  subsRun++;   // eine laufende Pruefung gehoert zum alten Konto
  log('login state', { status: e?.status ?? null, connection: e?.connectionState ?? null });
  void owUser().then(u => patchSubs({ currentUuid: u.uuid })).catch(err => log('subs user failed', errMsg(err)));
  if (loginTimer) clearTimeout(loginTimer);
  const named = String(e?.username ?? '');
  loginTimer = setTimeout(() => {
    loginTimer = null;
    void owUser()
      .then(u => {
        if (u.username !== named) loginTimer = setTimeout(() => { loginTimer = null; void checkSubs('login-late'); }, LOGIN_LATE_MS);
      })
      .catch(() => { /* checkSubs meldet den Fehler selbst */ })
      .finally(() => void checkSubs('login'));
  }, LOGIN_SETTLE_MS);
}

// Nachpruefen nach einem Kauf-Klick oder der Rueckkehr aus dem Browser:
// 0/15/45/120 s, danach jede Minute bis 5 min, bis „werbefrei" bestaetigt ist.
// Ein neuer Satz ersetzt den alten.
let recheckTimers: Array<ReturnType<typeof setTimeout>> = [];
function stopCheckoutRechecks(): void {
  for (const timer of recheckTimers) clearTimeout(timer);
  recheckTimers = [];
}
function scheduleCheckoutRechecks(from: number, reason: string): void {
  stopCheckoutRechecks();
  recheckTimers = CHECKOUT_RECHECK_MS.map(off => setTimeout(() => void checkSubs(reason), Math.max(0, from + off - Date.now())));
}

// Rueckkehr aus dem Browser (url_protocol metastats-companion). Fenster oeffnet
// handleLaunch (launch.ts: urlscheme = Klick), hier nur der Abo-Status.
// assumeSuccess: Kaltstart, Format der Startadresse ungeprueft — ausser
// „cancel" wie nach einem Kauf nachpruefen.
function onDeeplink(param: unknown, how: string, assumeSuccess = false): void {
  const result = parseDeeplink(param);
  log('deeplink', { how, result });
  if (result === 'success' || (assumeSuccess && result !== 'cancel')) scheduleCheckoutRechecks(Date.now(), `deeplink-${how}`);
  else void checkSubs(`deeplink-${how}`);
}

// Kauf-Klick in der Karte „Werbefrei": Kennung frisch lesen; weicht sie vom
// gespeicherten Konto ab, erst neu pruefen statt fuer das falsche Konto zu kaufen.
let checkoutBusy = false;
async function startCheckout(plan: string): Promise<void> {
  if (!TEBEX_STORE_TOKEN || checkoutBusy || (plan !== 'month' && plan !== 'year')) return;
  const s = read('ms.subs');
  const now = Date.now();
  // Die Karte zeigt die Knoepfe dann nicht; hier doppelt (Riot: keine Abo-Knoepfe ueber dem Spiel).
  if (isAdFree(s, now) || checkoutLocked(s, now) || subsFailed(s) || (live.inTft && !live.mainOffGame)) {
    log('checkout refused', { adFree: isAdFree(s, now), locked: checkoutLocked(s, now), failed: subsFailed(s), inTft: live.inTft });
    return;
  }
  checkoutBusy = true;
  try {
    const u = await owUser();
    if (!u.uuid || u.uuid !== s.currentUuid) {
      log('checkout user changed');
      void checkSubs('checkout');
      return;
    }
    openExternal(checkoutUrl(TEBEX_STORE_TOKEN, plan as AdFreePlan, appId, u.uuid));
    const at = Date.now();
    patchSubs({ checkoutAt: at });
    log('checkout', { plan });
    scheduleCheckoutRechecks(at, 'checkout');
  } catch (e) {
    log('checkout failed', errMsg(e));
    void checkSubs('checkout');
  } finally {
    checkoutBusy = false;
  }
}

// Preise mit Landeswaehrung aus Tebex Headless (nach Kunden-IP, inkl. Steuer).
// Laden, wenn sie fehlen oder aelter als 24 h sind, ausserdem bei online und
// beim Oeffnen der Einstellungen. Bei Fehler bleiben die alten.
let pricesBusy = false;
async function loadPrices(force: boolean): Promise<void> {
  if (!TEBEX_STORE_TOKEN || pricesBusy) return;
  const cur = read('ms.subs').prices;
  const age = Date.now() - cur.fetchedAt;
  if (!force && cur.month && cur.year && age >= 0 && age < PRICES_TTL_MS) return;
  pricesBusy = true;
  try {
    const p = parsePrices(await fetchJson(pricesUrl(TEBEX_STORE_TOKEN)));
    if (!p) { log('prices missing'); return; }
    patchSubs({ prices: { ...p, fetchedAt: Date.now() } });
  } catch (e) {
    log('prices failed', errMsg(e));
  } finally {
    pricesBusy = false;
  }
}

// ---------- Start ----------

overwolf.games.events.onInfoUpdates2.addListener(onInfo);
overwolf.games.events.onNewEvents.addListener(onEvents);
overwolf.games.onGameInfoUpdated.addListener(e => {
  const gi = e?.gameInfo;
  const cls = gameClassId(gi);
  if (e?.runningChanged || e?.gameChanged) {
    if (gi?.isRunning) onGameStart(cls, sessionOf(gi), false, !!e?.runningChanged);
    else if (activeGame && (cls == null || cls === activeGame.classId)) endGame('process end');
  } else if (gi?.isRunning && activeGame && cls === activeGame.classId) {
    updateSession(sessionOf(gi));
  }
  if (e?.resolutionChanged) { replace('shop'); replace('matchup'); replace('items'); }
});

try {
  overwolf.games.launchers.onLaunched.addListener(l => {
    if (!isLauncher(l?.classId)) return;
    launcher.running = true;
    log('launcher start', { classId: l.classId });
    armLauncher();
  });
  overwolf.games.launchers.onTerminated.addListener(l => {
    if (!isLauncher(l?.classId)) return;
    launcher.running = false;
    log('launcher end');
  });
  overwolf.games.launchers.events.onInfoUpdates.addListener(onLauncherInfo);
} catch (e) {
  log('launcher api missing', errMsg(e));
}

// Fensterzustand: jede Aenderung ins Log; schliesst sich ein Overlay ohne ×
// (Overwolf, Absturz des Fensters), geht es beim naechsten Abgleich wieder auf.
overwolf.windows.onStateChanged.addListener(e => {
  const name = e?.window_name as WindowName;
  if (!name || name === 'background') return;
  log('window state', { name, state: e.window_state_ex, prev: e.window_previous_state_ex });
  if (name === 'main' && (e.window_state_ex === 'normal' || e.window_state_ex === 'maximized')) checkMainOffGame('state');
  const closed = e.window_state_ex === 'closed' || e.window_state_ex === 'hidden';
  if (name === 'main_overlay') { shownMainOverlay = !closed; return; }
  if (closed && (OVERLAY_NAMES as readonly string[]).includes(name) && shown.has(name as OverlayName)) {
    shown.delete(name as OverlayName);
    placed.delete(name as OverlayName);
    syncOverlays();
  }
});

overwolf.settings.hotkeys.onPressed.addListener(e => {
  if (e?.name === 'toggle_main') void watchdog('hotkey').then(() => runPolicy('hotkey'));
});

// Nachrichten der Fenster: × an einem Overlay, Neu laden (die Comp-Liste laedt
// ab 0.9 nur das Hintergrundfenster). Ab 0.11: Hauptfenster gezogen, Abo-Status
// neu (Einstellungen geoeffnet, Knoepfe der Karte), Kauf-Klick.
overwolf.windows.onMessageReceived.addListener(m => {
  if (m?.id === 'dismiss') dismiss(String(m.content ?? ''));
  else if (m?.id === 'refresh') void refreshData(true);
  // What to build: gescheiterte Boxen neu (frische bleiben).
  else if (m?.id === 'build-retry') void loadBuildBoxes(retryBoxes, true);
  else if (m?.id === 'main_overlay_shown') shownMainOverlay = true;
  else if (m?.id === 'main-moved') checkMainOffGame('drag');
  else if (m?.id === 'subs-refresh') { void checkSubs('refresh'); void loadPrices(true); }
  else if (m?.id === 'subs-checkout') void startCheckout(String(m.content ?? ''));
});

// Klick auf die App, waehrend sie schon laeuft. Ab 0.11 danach, eigens
// abgefangen: Rueckkehr aus dem Browser nach dem Kauf (origin urlscheme).
overwolf.extensions.onAppLaunchTriggered.addListener(e => {
  handleLaunch(classifyLaunch(e?.origin), e?.origin ?? null, false);
  try {
    if (String(e?.origin ?? '').toLowerCase() === 'urlscheme') onDeeplink(e?.parameter, 'warm');
  } catch (err) {
    log('deeplink failed', errMsg(err));
  }
});

// Anmelden/Abmelden bei Overwolf (Abo je Konto). Fehlt overwolf.profile, laeuft
// die App ohne Abo weiter (Werbung).
try {
  overwolf.profile.onLoginStateChanged.addListener(onLoginChanged);
} catch (e) {
  log('profile api missing', errMsg(e));
}

// Einstellungs-Schalter, die ein Overlay wieder einschalten, heben das × auf.
const REOPEN: Array<[keyof Settings, OverlayName]> = [['pinned', 'pinned'], ['compPicker', 'pinned'], ['shop', 'shop'], ['opponent', 'matchup'], ['items', 'items']];
let lastSettings = read('ms.settings');
subscribe(['ms.settings', 'ms.pin', 'ms.me'], key => {
  if (key === 'ms.me') {
    // Anderes Konto: die offenen Spiele gehoeren dem alten.
    const w = read('ms.profileWait');
    if (w && w.me !== read('ms.me')) { write('ms.profileWait', null); scheduleWait(); }
    void loadProfile(true);
    return;
  }
  if (key === 'ms.settings') {
    const settings = read('ms.settings');
    const prev = lastSettings;
    lastSettings = settings;
    // Feinregler der Gegner-Markierung: an die neue Lage.
    if (JSON.stringify(settings.matchupNudge) !== JSON.stringify(prev.matchupNudge)) {
      log('overlay nudge', settings.matchupNudge);
      replace('matchup');
    }
    const reopen = REOPEN.filter(([k, n]) => settings[k] && !prev[k] && live.dismissed.includes(n)).map(([, n]) => n);
    if (reopen.length) patchLive({ dismissed: live.dismissed.filter(n => !reopen.includes(n)) });
    if (settings.scout && !prev.scout) { lobbyKey = ''; void loadLobbyFor(live.roster); }
    // Neue Sprache: Texte vom Server (Nachschlagewerte, Unit-Faehigkeit, Tabellen, Boxen) neu.
    if (settings.lang !== prev.lang) { void loadLookups(true); void loadVisible(); }
    // Teilen aus: noch wartende Pakete duerfen nicht mehr rausgehen.
    if (!settings.share) {
      void clear(idbStore)
        .then(n => { if (n) log('outbox cleared', n); })
        .catch(e => log('outbox clear failed', errMsg(e)));
    }
  }
  void loadPinDetail();
  syncOverlays();
});

// Fensterzustaende nach einem Neustart der App: offene Overlays uebernehmen,
// das Gegner-Overlay sicher durchklickbar (bis 0.8.5 gab es einen
// Verschiebe-Modus, der es kurz klickbar machte).
async function restoreWindowStates(): Promise<void> {
  const states = await Promise.all(OVERLAY_NAMES.map(async n => [n, await isVisible(n)] as const));
  for (const [n, vis] of states) if (vis) shown.add(n);
  shownMainOverlay = await isVisible('main_overlay');
  if (shown.has('matchup')) await setPassThrough('matchup', true);
  log('window states', { overlays: [...shown], mainOverlay: shownMainOverlay });
}

async function startup(): Promise<void> {
  const source = launchSource(location.href);
  log('ready', CLIENT_VERSION, { href: location.href, source });
  await restoreWindowStates();
  const [launchers, g] = await Promise.all([runningLaunchers(), runningGame()]);
  if (launchers.some(l => isLauncher(l.classId))) {
    launcher.running = true;
    armLauncher();
  }
  // Ein alter Stand ohne laufendes Spiel bleibt stehen: verbindet sich der
  // Spieler nach einem Spielabsturz wieder, entscheidet decideResume (Alter).
  if (g && isTftGame(gameClassId(g))) onGameStart(gameClassId(g), sessionOf(g), true);
  handleLaunch(classifyLaunch(source), source, Date.now() - appStartedAt < 60_000);
  // App aus dem Browser nach dem Kauf gestartet (war geschlossen).
  if (String(source ?? '').toLowerCase() === 'urlscheme') {
    try { onDeeplink(location.href, 'cold', true); } catch (e) { log('deeplink failed', errMsg(e)); }
  }
  syncOverlays();
  setTimeout(() => void loadProfile(false), 5000);
  // Nachfrage nach dem Spiel ueber einen Neustart hinweg fortsetzen (laeuft sie ab, laedt waitTick einmal voll).
  const w = read('ms.profileWait');
  if (w && w.open.length) {
    log('wait resume', { open: w.open.length, inS: Math.round((w.next - Date.now()) / 1000) });
    write('ms.profileWait', { ...w, next: Math.max(w.next, Date.now() + 10_000) });
    scheduleWait();
  }
}

write('ms.live', live);
// Jede Liste startet mit „Alle Ränge“ wie die Seite (kein gespeicherter Rang);
// die uebrigen Filter bleiben. Einziger Schreibzugriff des Hintergrundfensters
// auf ms.compFilter.
{
  const f = read('ms.compFilter');
  if (f.bucket !== 'all') write('ms.compFilter', { ...f, bucket: 'all' });
  lastFilterSig = filterSig(read('ms.compFilter'));
}
void refreshData();
void flushOutbox();
setInterval(() => { void refreshData(true); void flushOutbox(); }, REFRESH_MS);
setInterval(() => void watchdog('timer'), WATCHDOG_MS);
window.addEventListener('online', () => { void flushOutbox(); pokeWait(); });
void startup();
// Abo „Werbefrei" (ab 0.11): eigener Start, ein Fehler hier haelt startup() nie auf.
void checkSubs('start');
void loadPrices(false);
setInterval(() => { void checkSubs('timer'); void loadPrices(false); }, SUBS_EVERY_MS);
window.addEventListener('online', () => {
  if (subsFailed(read('ms.subs'))) void checkSubs('online');
  void loadPrices(true);
});

// Werbekasten im Desktop-Hauptfenster (ab 0.11). Er steht in main.html
// ausserhalb von #app: render() ersetzt nur #app, die Werbung laedt also beim
// Neuzeichnen nie neu. main_overlay hat keinen Kasten (und IS_OVERLAY) — ueber
// dem Spiel laeuft nie Werbung.
//
// adMode() (lib/ads.ts) entscheidet, syncAd() gleicht nur bei einer Aenderung ab
// (ms.live kommt im Spiel mehrmals pro Sekunde):
// - on: Werbe-Skript einmal laden, dann genau ein OwAd. Die Body-Klasse ad-on
//   reserviert den Platz (rechte Spalte 312 px, unten frei fuer den Kasten).
// - paused (ab 0.11.1: Spiel auf demselben Bildschirm, schmales oder minimiertes
//   Fenster): nur ausblenden, der OwAd bleibt — kein removeAd, kein shutdown.
// - hidden (Einstellungs-Reiter, Overwolf-Regel): Kasten aus, removeAd() — nicht beendet.
// - off (Overlay, Abo, Server-Schalter): shutdown() abwarten, danach kurze Pause vor einem neuen OwAd.
// Scheitert das Skript (offline, Werbeblocker): Skript und Kasten weg, kein
// leerer Platz; neuer Versuch bei 'online' mit einem neuen Skript-Element und
// (ab 0.11.1) nach 5 Minuten, hoechstens dreimal je Fenster.
import type { OwAd, OwAdOptions } from '@overwolf/types/owads';
import { AD_CONTAINER_ID, AD_SIZE, OWADS_SCRIPT } from '../../../../../app/lib/companion-monetization.ts';
import { read, subscribe } from '../../lib/store.ts';
import { t } from '../../lib/i18n.ts';
import { adMode, AD_NARROW_QUERY, type AdMode } from '../../lib/ads.ts';
import { isAdFree } from '../../lib/subs.ts';
import { IS_OVERLAY, nav, lookups } from './ctx.ts';

type OwAdCtor = new (el: HTMLElement, o: OwAdOptions) => OwAd;

const SHUTDOWN_COOLDOWN_MS = 2000; // Abkuehlzeit zwischen shutdown() und neuem OwAd
const FAIL_RETRY_MS = 5 * 60_000;  // neuer Versuch nach einem Skript-Fehler ohne 'online'
const FAIL_RETRY_MAX = 3;
// Ereignisse des Werbe-Skripts, nur fuers Log (wann erscheint eine Anzeige).
const AD_EVENTS = ['display_ad_loaded', 'play', 'impression', 'error'];
const log = (...a: unknown[]) => console.log('[metastats-companion] ad', ...a);

const dock = IS_OVERLAY ? null : document.getElementById('ad-dock');
const slot = IS_OVERLAY ? null : document.getElementById('ad-slot');
const removeBtn = dock?.querySelector<HTMLButtonElement>('.ad-remove') ?? null;
const narrow = window.matchMedia(AD_NARROW_QUERY);

let ad: OwAd | null = null;
let adHidden = false;          // removeAd() auf dem Einstellungs-Reiter
let stopping: Promise<void> | null = null;
let stoppedAt = 0;
let script: HTMLScriptElement | null = null;
let scriptState: 'none' | 'loading' | 'ready' | 'failed' = 'none';
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let failTimer: ReturnType<typeof setTimeout> | null = null;
let failRetries = 0;
let shownAt = 0;               // seit wann der Kasten sichtbar ist (Log)
let lastKey = '';
let onLayout: () => void = () => {};
let openSettings: () => void = () => {};

/** Platz fuer die Werbung reserviert (rechte Spalte breiter, auch ohne Profil). */
export function adsShown(): boolean {
  return document.body.classList.contains('ad-on');
}

function mode(): AdMode {
  const live = read('ms.live');
  return adMode({
    overlay: IS_OVERLAY || !slot || !dock,
    tab: nav.tab,
    adFree: isAdFree(read('ms.subs'), Date.now()),
    inTft: live.inTft,
    mainOffGame: live.mainOffGame,
    wide: !narrow.matches,
    enabled: lookups()?.features?.ads !== false,
  });
}

function setReserved(on: boolean): void {
  if (adsShown() === on) return;
  if (on) shownAt = Date.now();
  document.body.classList.toggle('ad-on', on);
  // Spalte erscheint bzw. verschwindet (ohne Profil steht sie nur fuer die Werbung).
  onLayout();
}

function loadScript(): void {
  if (scriptState !== 'none') return;
  scriptState = 'loading';
  const s = document.createElement('script');
  s.src = OWADS_SCRIPT;
  s.async = true;
  s.onload = () => {
    if (script !== s) return;
    if (typeof (window as { OwAd?: unknown }).OwAd !== 'function') { fail('no OwAd'); return; }
    scriptState = 'ready';
    log('script loaded');
    syncAd(true);   // Tor neu pruefen: es kann inzwischen „aus" sagen
  };
  s.onerror = () => { if (script === s) fail('script error'); };
  script = s;
  document.head.append(s);
}

function fail(why: string): void {
  log('failed', why);
  script?.remove();
  script = null;
  scriptState = 'failed';
  ad = null;
  adHidden = false;
  slot?.replaceChildren();
  dock?.remove();
  setReserved(false);
  if (!failTimer && failRetries < FAIL_RETRY_MAX) {
    failTimer = setTimeout(() => {
      failTimer = null;
      if (scriptState !== 'failed') return;
      failRetries++;
      scriptState = 'none';
      syncAd(true);
    }, FAIL_RETRY_MS);
  }
}

function create(): void {
  if (!slot || ad || stopping) return;
  const wait = SHUTDOWN_COOLDOWN_MS - (Date.now() - stoppedAt);
  if (stoppedAt && wait > 0) {
    if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; syncAd(true); }, wait);
    return;
  }
  try {
    const Ctor = (window as unknown as { OwAd: OwAdCtor }).OwAd;
    const a = new Ctor(slot, { size: { width: AD_SIZE.width, height: AD_SIZE.height }, containerId: AD_CONTAINER_ID });
    ad = a;
    adHidden = false;
    log('created');
    for (const ev of AD_EVENTS) {
      try {
        a.addEventListener(ev, () => { if (ad === a) log(ev, { visibleMs: adsShown() ? Date.now() - shownAt : null }); });
      } catch { /* aeltere Skripte ohne diese Ereignisse */ }
    }
  } catch (e) {
    fail(`create: ${(e as Error)?.message || e}`);
  }
}

function stop(): void {
  const a = ad;
  ad = null;
  adHidden = false;
  if (!a || stopping) return;
  stopping = (async () => {
    try { await a.shutdown(); } catch (e) { log('shutdown failed', (e as Error)?.message || String(e)); }
  })().finally(() => {
    stopping = null;
    stoppedAt = Date.now();
    slot?.replaceChildren();
    log('shut down');
    syncAd(true);
  });
}

/**
 * Abgleich mit dem Tor. Auszuloesen am Ende von render(), bei ms.subs/ms.live/
 * ms.lookups, Breitenwechsel und jede Minute (Gnadenfrist des Abos laeuft ab).
 * force = auch ohne geaenderte Eingaben (Skript geladen, shutdown fertig).
 */
export function syncAd(force = false): void {
  if (!slot || !dock) return;
  // Sprachwechsel zeichnet neu (boot), der Link steht ausserhalb von #app.
  const label = t('ads.remove');
  if (removeBtn && removeBtn.textContent !== label) removeBtn.textContent = label;
  const m = mode();
  const key = `${m}|${scriptState}`;
  if (!force && key === lastKey) return;
  if (key !== lastKey) {
    const live = read('ms.live');
    log('gate', { mode: m, script: scriptState, inTft: live.inTft, mainOffGame: live.mainOffGame, width: window.innerWidth, vis: document.visibilityState });
  }
  lastKey = key;
  if (m === 'off') {
    stop();
    setReserved(false);
    return;
  }
  if (m === 'paused') {
    // Nur ausblenden (#ad-dock ohne ad-on = display:none); der OwAd bleibt und
    // zeigt beim Wiedereinblenden weiter, ohne neu anzufangen.
    setReserved(false);
    return;
  }
  if (m === 'hidden') {
    if (ad && !adHidden) { try { ad.removeAd(); } catch { /* Baustein schon weg */ } adHidden = true; }
    setReserved(false);
    return;
  }
  if (scriptState === 'failed') return;
  if (!dock.isConnected) document.body.append(dock);
  setReserved(true);
  if (scriptState !== 'ready') { loadScript(); return; }
  if (ad && adHidden) {
    // Scheitert refreshAd (in der heutigen Overwolf-Doku nicht mehr gefuehrt),
    // den Baustein ersetzen — bis 0.11.0 blieb der Kasten dann leer, weil
    // lastKey schon stimmte und create() bei gesetztem ad abbricht.
    if (typeof ad.refreshAd !== 'function') { log('refresh missing'); stop(); return; }
    try {
      ad.refreshAd({});
      adHidden = false;
    } catch (e) {
      log('refresh failed', (e as Error)?.message || String(e));
      stop();
    }
    return;
  }
  create();
}

export function initAd(o: { onLayout: () => void; openSettings: () => void }): void {
  if (!slot || !dock) return;
  onLayout = o.onLayout;
  openSettings = o.openSettings;
  removeBtn?.addEventListener('click', () => openSettings());
  subscribe(['ms.subs', 'ms.live', 'ms.lookups'], () => syncAd());
  narrow.addEventListener('change', () => syncAd());
  setInterval(() => syncAd(), 60_000);
  window.addEventListener('online', () => {
    if (scriptState !== 'failed') return;
    scriptState = 'none';
    syncAd(true);
  });
}

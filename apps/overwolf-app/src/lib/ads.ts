// Werbung im Desktop-Hauptfenster (ab 0.11): wann sie laeuft. Reine Funktion
// (ads.test.ts); den Kasten selbst fuehrt windows/main/ad.ts.
//
// Regeln (Overwolf + Riot, Plan 0.11):
// - nie im Overlay main_overlay, nie ueber dem Spiel: waehrend einer TFT-Partie
//   nur, wenn das Hauptfenster nachweislich auf einem anderen Bildschirm liegt
//   (ms.live.mainOffGame, Standard false)
// - nicht auf dem Einstellungs-Reiter: dort nur ausgeblendet, nicht beendet
// - nicht mit Abo „Werbefrei", nicht wenn der Server sie abschaltet
//   (lookups features.ads, fehlt = an)
// - nicht unter 900 px Breite: dort blendet app.css die rechte Spalte aus

/** Kleinste Fensterbreite mit Werbung — gleiche Schwelle wie die Live-Spalte in app.css (ads.test.ts). */
export const AD_MIN_WIDTH = 900;
export const AD_NARROW_QUERY = `(max-width: ${AD_MIN_WIDTH - 1}px)`;

export interface AdGateInput {
  overlay: boolean;       // main_overlay oder kein Werbekasten im Fenster
  tab: string;            // sichtbarer Reiter
  adFree: boolean;        // Abo „Werbefrei" (subs.ts isAdFree)
  inTft: boolean;
  mainOffGame: boolean;
  wide: boolean;          // Fenster mindestens AD_MIN_WIDTH breit
  enabled: boolean;       // Server-Schalter features.ads
}

/** on = zeigen · hidden = nur ausblenden (Einstellungen) · off = beenden (shutdown). */
export type AdMode = 'on' | 'hidden' | 'off';

export function adMode(i: AdGateInput): AdMode {
  if (i.overlay || !i.enabled || i.adFree || !i.wide) return 'off';
  if (i.inTft && !i.mainOffGame) return 'off';
  return i.tab === 'settings' ? 'hidden' : 'on';
}

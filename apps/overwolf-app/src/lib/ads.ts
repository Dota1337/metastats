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
//
// Ab 0.11.1: Spiel auf demselben Bildschirm und schmales Fenster heissen
// 'paused' — der Kasten wird nur ausgeblendet (display:none), der Werbe-
// Baustein bleibt. So beschreibt es Overwolf fuers voruebergehende Aussetzen
// (dev.overwolf.com …/advertising/overview: „set the css display property of
// the ad's container to none. This stops the container from displaying ads
// until it is made to display again."); shutdown nur zum Entfernen. Bis 0.11.0
// war das 'off': bei jedem Spielstart (inTft kommt ~50 ms vor mainOffGame) und
// beim Minimieren (gilt als schmal) wurde der Baustein beendet und neu angelegt
// und musste jedes Mal erst wieder eine Anzeige holen (Log 20.12.2026: 4x je Abend).
// Minimieren behandelt das Werbe-Skript ausserdem selbst.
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

/**
 * on = zeigen · paused = Kasten ausgeblendet, Baustein bleibt (Spiel, schmal) ·
 * hidden = Anzeige entfernt (removeAd, Einstellungs-Reiter) · off = beenden (shutdown).
 */
export type AdMode = 'on' | 'paused' | 'hidden' | 'off';

export function adMode(i: AdGateInput): AdMode {
  if (i.overlay || !i.enabled || i.adFree) return 'off';
  if (!i.wide || (i.inTft && !i.mainOffGame)) return 'paused';
  return i.tab === 'settings' ? 'hidden' : 'on';
}

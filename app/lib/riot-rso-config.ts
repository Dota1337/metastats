// Schalter und feste Adressen der Riot-Anmeldung (Riot Sign-On, RSO).
//
// An ist sie nur, wenn Riot uns Zugangsdaten gegeben hat UND das eigene
// Geheimnis gesetzt ist — vorher gibt es keinen Knopf und /auth/riot/* antwortet
// 404. Notschalter: RIOT_RSO_ENABLED=0 (Vercel, danach neu deployen).
//
// Variablen (nur Server):
//   RIOT_RSO_CLIENT_ID — von Riot nach der Freigabe
//   Ausweis beim Token-Tausch, mindestens eins davon, Vorrang von oben nach
//   unten (Regeln in riot-rso-client-auth.ts):
//     RIOT_RSO_PRIVATE_KEY      — privater Schluessel von Riot („private key
//                                 JWT"); PEM, woertliches \n wird zum
//                                 Zeilenumbruch, oder JWK (Wert beginnt mit {)
//     RIOT_RSO_CLIENT_ASSERTION — Riots Muster-Token (100 Jahre gueltig)
//     RIOT_RSO_CLIENT_SECRET    — Client-Secret (alter Weg, Basic-Kopf)
//   Ein nicht lesbarer Schluessel ohne Alternative schaltet die Anmeldung AUS
//   (kein Knopf), statt sie anzuzeigen und beim Tausch scheitern zu lassen.
//   Protokoll: einmal je Instanz „[riot-rso] auth: <Weg> [Fehlercodes]" —
//   nie Schluessel, Token oder Fehlermeldungen.
//   RIOT_RSO_LINK_SECRET — eigenes Geheimnis fuer das Ablauf-Cookie, die
//     Platzhalter-Adresse und die Konto-Kennung. NIE drehen: die Wiederaufnahme
//     einer halb angelegten Anmeldung haengt daran (logic-flow-critic 14.11.2026).
//
// Rueckleit-Adressen sind fest und muessen 1:1 im Riot-Formular stehen. Sie
// werden nie aus dem Host-Kopf gebaut; ein fremder Host (Vercel-Vorschau)
// bekommt 404, weil Riot dorthin ohnehin nicht zurueckleitet.

import { RSO_TOKEN_URL } from './riot-rso';
import { resolveRsoClientAuth } from './riot-rso-client-auth';
import type { RsoAuthMode, RsoClientAuth, RsoClientAuthSetup } from './riot-rso-client-auth';

const ORIGINS: Record<string, string> = {
  'www.metastats.gg': 'https://www.metastats.gg',
};
const LOCAL_HOST = 'local.metastats.gg';

export type RsoConfig = {
  enabled: boolean;
  clientId: string;
  authMode: RsoAuthMode;
  /** null nur bei authMode 'none' (dann ist enabled false). */
  clientAuth: RsoClientAuth | null;
  linkSecret: string;
};

// Schluessel nur einmal je Wert lesen: rsoConfig() laeuft bei jedem Aufruf der
// Login-Seite. Aendert sich eine Variable, wird neu gelesen (und neu gemeldet).
let memo: { inputs: string; setup: RsoClientAuthSetup } | null = null;

function clientAuthSetup(clientId: string): RsoClientAuthSetup {
  const privateKey = process.env.RIOT_RSO_PRIVATE_KEY || '';
  const clientAssertion = process.env.RIOT_RSO_CLIENT_ASSERTION || '';
  const clientSecret = process.env.RIOT_RSO_CLIENT_SECRET || '';
  const inputs = JSON.stringify([clientId, privateKey, clientAssertion, clientSecret]);
  if (memo?.inputs === inputs) return memo.setup;
  const setup = resolveRsoClientAuth({ clientId, privateKey, clientAssertion, clientSecret, tokenUrl: RSO_TOKEN_URL });
  memo = { inputs, setup };
  // Nur der Weg und feste Codes; ohne jede Zugangsdaten (Normalzustand vor der
  // Freigabe durch Riot) bleibt es still.
  if (privateKey || clientAssertion || clientSecret) {
    console.log(`[riot-rso] auth: ${setup.mode}${setup.problems.length ? ` ${setup.problems.join(' ')}` : ''}`);
  }
  return setup;
}

export function rsoConfig(): RsoConfig {
  const clientId = process.env.RIOT_RSO_CLIENT_ID || '';
  const linkSecret = process.env.RIOT_RSO_LINK_SECRET || '';
  const { mode: authMode, clientAuth } = clientAuthSetup(clientId);
  const enabled = !!clientId && authMode !== 'none' && !!clientAuth && linkSecret.length >= 32
    && process.env.RIOT_RSO_ENABLED !== '0';
  return { enabled, clientId, authMode, clientAuth, linkSecret };
}

export function riotRsoEnabled(): boolean {
  return rsoConfig().enabled;
}

/** Herkunft fuer Rueckleitung und Weiterleitungen, oder null fuer fremde Hosts.
 *  local.metastats.gg nur ausserhalb von Vercel (lokaler Test mit https). */
export function rsoOrigin(host: string | null | undefined): string | null {
  const h = (host || '').toLowerCase();
  if (ORIGINS[h]) return ORIGINS[h];
  if (h === LOCAL_HOST && !process.env.VERCEL_ENV) return `https://${LOCAL_HOST}`;
  return null;
}

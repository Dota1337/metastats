// Aktuelle TFT-Set-Nummer fuer den App-/Browser-Pfad.
//
// Bewusst als JSON-Import, nicht als fs-Read — dasselbe Muster wie
// app/lib/tft-patch-label.ts:11. Gruende:
//   - funktioniert im Browser-Bundle UND in Server-Components/Routes,
//   - kein Verlass auf Next' File-Tracing fuer public/ in Vercel-Functions
//     (outputFileTracingIncludes ist in next.config nicht gesetzt),
//   - kein Laufzeit-I/O auf einem Pfad, der pro Request laeuft.
//
// Preis: der Wert ist build-zeit-gebacken. Das ist hier kein Nachteil —
// public/tft-set.json aendert sich ausschliesslich per Commit aus dem
// Daily-Crawl, und dieser Commit loest ohnehin einen Vercel-Deploy aus.
//
// Die Quelle ist tft-set.json und NICHT tft-assets.json: nur erstere kennt das
// Bump-Gate aus detect-tft-set.mjs und bleibt bis zum Live-Go auf dem alten
// Set stehen. Ausfuehrliche Begruendung in scripts/lib/current-set.mjs.

// `with { type: 'json' }` ist Pflicht, nicht Kosmetik: ohne das Attribut
// bricht jeder node --test-Lauf, der diese Datei ueber den TS-Hook zieht
// (ERR_IMPORT_ATTRIBUTE_MISSING). Webpack/SWC ist es egal, Node ESM nicht.
import tftSet from '../../public/tft-set.json' with { type: 'json' };

const resolved: unknown = (tftSet as { setNumber?: unknown }).setNumber;

if (typeof resolved !== 'number') {
  // Build-Zeit-Fehler, nicht Laufzeit: faellt beim naechsten `next build` auf,
  // nicht erst im Betrieb mit stillschweigend falschen Cluster-Keys.
  throw new Error(
    '[current-set] public/tft-set.json hat kein numerisches setNumber — '
    + 'ohne aktuelles Set ist jede Klassifikation falsch.',
  );
}

export const CURRENT_SET: number = resolved;

// Marketing-Name des Sets ("Space Gods"), sofern Riot ihn schon veroeffentlicht
// hat. detect-tft-set.mjs traegt bewusst KEINEN geratenen Namen ein und faellt
// auf `Set N` zurueck (SET_NAMES / displayName in scripts/detect-tft-set.mjs). Genau dieser
// Fallback darf nicht als Name durchgereicht werden — sonst steht in der
// TFT-Kopfzone ab dem Set-18-Bump am 26.08. "Set 18 · Set 18".
//
// `null` heisst also: es gibt noch keinen Namen, nicht "Name fehlt kaputt".
const rawName: unknown = (tftSet as { setName?: unknown }).setName;
const trimmedName = typeof rawName === 'string' ? rawName.trim() : '';
const isFallbackName =
  trimmedName === `Set ${CURRENT_SET}` || trimmedName === `Set${CURRENT_SET}`;

export const CURRENT_SET_NAME: string | null =
  trimmedName && !isFallbackName ? trimmedName : null;

/** "Set 17 · Space Gods" — oder nur "Set 17", solange kein Name veroeffentlicht ist. */
export const CURRENT_SET_LABEL: string = CURRENT_SET_NAME
  ? `Set ${CURRENT_SET} · ${CURRENT_SET_NAME}`
  : `Set ${CURRENT_SET}`;

// Startdatum des laufenden Sets, ISO YYYY-MM-DD, oder null wenn tft-set.json
// keins fuehrt. Wird gebraucht, um Zeitreihen am Set-Wechsel zu schneiden:
// ein Marktwert aus Set 17 und einer aus Set 18 stehen auf verschiedenen
// Populationen und gehoeren nicht in dieselbe Linie.
//
// null heisst "unbekannt" und darf NICHT als "kein Schnitt noetig" gelesen
// werden — der Aufrufer entscheidet, was er dann tut.
const rawStart: unknown = (tftSet as { setStartDate?: unknown }).setStartDate;
export const CURRENT_SET_START_DATE: string | null =
  typeof rawStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : null;

// Genauer Zeitpunkt des Set-Wechsels (ms seit Epoch): detectedAt ist der Moment,
// in dem der Crawl das neue Set live gesehen hat. Faellt zurueck auf
// Mitternacht UTC des Startdatums. Gebraucht, wo ein Tag zu grob ist — z. B.
// Set-17-Spiele vom Vormittag des 26.08. duerfen nicht als Set 18 zaehlen.
const rawDetected: unknown = (tftSet as { detectedAt?: unknown }).detectedAt;
const detectedMs = typeof rawDetected === 'string' ? Date.parse(rawDetected) : NaN;
export const CURRENT_SET_STARTED_AT_MS: number | null = Number.isFinite(detectedMs)
  ? detectedMs
  : CURRENT_SET_START_DATE ? Date.parse(`${CURRENT_SET_START_DATE}T00:00:00Z`) : null;

// Ab hier fragen die Spielerseiten bei Riot nach Spielen (Sekunden): der ganze
// Starttag. Nicht detectedAt: Riot schaltet die Regionen ueber Stunden um, am
// 01.12.2026 lagen die ersten rund 2.100 Set-19-Spiele aus kr, vn2, jp1, oc1, sg2
// und tw2 davor. Spiele des alten Sets vom selben Tag sortiert set_number aus.
export const CURRENT_SET_HISTORY_START_SEC: number | null = CURRENT_SET_START_DATE
  ? Date.parse(`${CURRENT_SET_START_DATE}T00:00:00Z`) / 1000
  : CURRENT_SET_STARTED_AT_MS !== null ? Math.floor(CURRENT_SET_STARTED_AT_MS / 1000) - 3600 : null;

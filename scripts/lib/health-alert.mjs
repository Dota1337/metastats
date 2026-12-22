// Meldungen der Box-Waechter als GitHub-Aufgaben (Label health-alert): reine
// Logik fuer scripts/health-alert.mjs (.github/workflows/health-alert.yml).
//
// Die Box sendet je Quelle den gewuenschten Endzustand: die Liste der gerade
// aktiven Arten. Der Abgleich legt fuer jede neue Art eine Aufgabe an (die
// Zuweisung an den Besitzer loest die Mail aus), oeffnet eine geschlossene
// wieder (mit Kommentar = Mail) und schliesst Aufgaben inaktiver Arten still.
// Mehrfaches Senden desselben Zustands aendert nichts.
//
// Das Repo ist oeffentlich: Titel und Text nur aus dieser festen Liste, keine
// Adressen, keine Fehlertexte von der Box.

export const ALERT_LABEL = 'health-alert';

export const KINDS = Object.freeze({
  health: Object.freeze({
    'db-down': {
      title: 'Datenbank antwortet seit 30 Minuten nicht',
      hint: 'Die Gesundheitspruefung bekommt von der Datenbank keine Antwort. Ein Neustart wird automatisch versucht, sobald auch die Supabase-Verwaltung keinen gesunden Zustand meldet.',
    },
    'db-slow': {
      title: 'Datenbank seit 30 Minuten langsam',
      hint: 'Die Datenbank antwortet, aber langsam oder mit Zeitabbruechen. Ein Neustart hilft dabei nicht; meist laeuft ein schwerer Job (Nachtlauf, Publisher, Vertraege).',
    },
    'restart-failed': {
      title: 'Datenbank-Neustart gescheitert',
      hint: 'Die Supabase-Verwaltung hat den Neustart abgelehnt oder nicht beantwortet, und die Datenbank antwortet weiter nicht.',
    },
    'restart-limit': {
      title: 'Datenbank-Neustart: Tageslimit erreicht',
      hint: 'Die Datenbank antwortet nicht, aber in den letzten 24 Stunden gab es schon 4 Neustart-Versuche. Weitere startet die Pruefung nicht von selbst.',
    },
    'restarts-24h': {
      title: 'Datenbank in 24 Stunden mehrfach neu gestartet',
      hint: 'Mindestens zwei Neustart-Versuche innerhalb von 24 Stunden. Ein Neustart beendet laufende Jobs; wiederholt sich das, steckt eine Ursache dahinter.',
    },
    'monitor-broken': {
      title: 'Gesundheitspruefung gestoert',
      hint: 'Die Pruefung selbst kann nicht richtig arbeiten: ein Schluessel fehlt oder wird abgelehnt, oder die Datenbank-Probe ist falsch eingestellt. Ohne sie gibt es keinen automatischen Neustart.',
    },
    'runner-stuck': {
      title: 'GitHub-Laeufe warten auf den eigenen Rechenplatz',
      hint: 'Ein Rechenplatz auf der Box nimmt keine Arbeit an: ms-kurz seit ueber 75 Minuten oder ms-lang seit ueber 10 Stunden. Auf der Box pruefen: systemctl status metastats-gh-runner-kurz metastats-gh-runner-lang. Schnellster Ausweg: die Repo-Variablen RUNNER_KURZ und RUNNER_LANG loeschen und die wartenden Laeufe abbrechen, dann rechnet GitHub wieder.',
    },
    'web-down': {
      title: 'Seite antwortet nicht, Datenbank in Ordnung',
      hint: 'Die Seite liefert seit 15 Minuten keinen Erfolg, obwohl die Datenbank antwortet. Ein Datenbank-Neustart hilft hier nicht.',
    },
  }),
  build: Object.freeze({
    'build-failed': {
      title: 'Bau der Seite gescheitert',
      hint: 'Der letzte Bau auf Vercel ist gescheitert und wurde nicht automatisch geheilt (Commit zu alt, Tageslimit erreicht oder Neustart gescheitert). Die Seite zeigt weiter den letzten guten Stand.',
    },
  }),
  riot: Object.freeze({
    'lol-key-rejected': {
      title: 'LoL-Riot-Schluessel abgelehnt',
      hint: 'Riot lehnt den LoL-Schluessel zweimal in Folge ab, der TFT-Schluessel geht — meist ist der 24-Stunden-Entwicklerschluessel abgelaufen. LoL-Rangliste, LoL-Spielersuche und die LoL-Sammler liefern dann Fehler. Neuen Schluessel in .env.local eintragen, dann node scripts/refresh-riot-key.mjs.',
    },
  }),
});

const SOURCE_NAME = { health: 'Gesundheit', build: 'Bau', riot: 'Riot' };
const DETAILS = {
  health: 'journalctl -u metastats-health',
  build: 'journalctl -u metastats-build-check',
  riot: 'journalctl -u metastats-lol-key-check',
};

/**
 * Ein Zustand, der aelter als eine Stunde ist, wird nicht mehr angewendet:
 * ein spaeter wiederholter alter Lauf (Hand-Wiederholung, Warteschlange)
 * ueberschriebe sonst einen neueren Endzustand. Die Box sendet ihren Stand
 * ohnehin alle 6 h erneut.
 */
export const STALE_MS = 60 * 60_000;
export const isStale = (at, now) => Number.isFinite(at) && now - at > STALE_MS;

export const marker = (source, kind) => `<!-- health-alert:${source}/${kind} -->`;

/**
 * Eingaben des Workflows pruefen. Wirft bei allem, was nicht in KINDS steht —
 * die Eingaben kommen von aussen und landen in einem oeffentlichen Repo.
 */
export function parseInputs({ source, active = '', at = '' }) {
  if (!Object.hasOwn(KINDS, source)) throw new Error(`unbekannte Quelle ${JSON.stringify(String(source).slice(0, 20))}`);
  const kinds = String(active).split(',').map((k) => k.trim()).filter(Boolean);
  for (const k of kinds) {
    if (!Object.hasOwn(KINDS[source], k)) throw new Error(`unbekannte Art ${JSON.stringify(k.slice(0, 40))}`);
  }
  let when = null;
  if (at) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(at) || !Number.isFinite(Date.parse(at))) throw new Error('Zeitpunkt ungueltig');
    when = Date.parse(at);
  }
  return { source, active: new Set(kinds), at: when };
}

/** Zeit fuer den Text, deutsche Ortszeit. */
export function berlinTime(ms) {
  if (!Number.isFinite(ms)) return 'unbekannt';
  const s = new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(ms));
  return s;
}

export function issueTitle(source, kind) {
  return `[${SOURCE_NAME[source]}] ${KINDS[source][kind].title}`;
}

export function issueBody(source, kind, at) {
  return [
    KINDS[source][kind].hint,
    '',
    `Gemeldet von der Box: ${berlinTime(at)}. Details auf der Box: \`${DETAILS[source]}\`.`,
    'Die Aufgabe schliesst sich von selbst, sobald die Box zweimal in Folge keinen Befund mehr sieht.',
    '',
    marker(source, kind),
  ].join('\n');
}

/**
 * Operationen fuer den Abgleich. issues: alle Aufgaben mit ALERT_LABEL
 * (offen und geschlossen), Form wie listIssues in gh-issues.mjs.
 * owner: wer die Mail bekommt — einer offenen Aufgabe ohne ihn wird er
 * nachtraeglich zugewiesen (sonst ginge die Meldung nie per Mail raus).
 * @returns {{op:'create'|'reopen'|'close'|'assign', kind:string, number?:number, title?:string, body?:string, comment?:string}[]}
 */
export function planOps({ source, active, issues, at, owner = null }) {
  const ops = [];
  for (const kind of Object.keys(KINDS[source])) {
    const mine = issues.filter((i) => (i.body || '').includes(marker(source, kind)));
    const open = mine.filter((i) => i.state === 'open').sort((a, b) => b.number - a.number);
    const newest = [...mine].sort((a, b) => b.number - a.number)[0];
    if (active.has(kind)) {
      if (open.length) {
        const mine0 = open[0];
        const has = (mine0.assignees || []).some((a) => String(a).toLowerCase() === String(owner).toLowerCase());
        if (owner && !has) ops.push({ op: 'assign', kind, number: mine0.number });
        continue;
      }
      if (newest) {
        ops.push({ op: 'reopen', kind, number: newest.number, comment: `Wieder aufgetreten: ${berlinTime(at)}.` });
      } else {
        ops.push({ op: 'create', kind, title: issueTitle(source, kind), body: issueBody(source, kind, at) });
      }
    } else {
      for (const i of open) ops.push({ op: 'close', kind, number: i.number });
    }
  }
  return ops;
}

// Zerlegt einen zeilenweisen JSON-Strom (NDJSON) in Zeilen.
// Eine Zeile gilt erst mit ihrem Zeilenumbruch als vollstaendig: der Server
// beendet jede Zeile mit \n (app/api/summoner/route.ts, streamSummoner). Ein
// Rest ohne Umbruch am Strom-Ende ist abgerissen und wird nie geliefert.
export function createLineSplitter() {
  let rest = '';
  return {
    /** Neues Stueck Text; liefert die damit vollstaendigen, nicht leeren Zeilen. */
    push(chunk: string): string[] {
      rest += chunk;
      const parts = rest.split('\n');
      rest = parts.pop() ?? '';
      return parts.filter((line) => line.trim() !== '');
    },
    /** Unvollstaendiger Rest (nur zur Pruefung, ob der Strom abgerissen ist). */
    pending(): string {
      return rest;
    },
  };
}

/** Eine Zeile als Objekt mit Typfeld `t`, sonst null (kaputte Zeile = Abbruch). */
export function parseStreamLine(line: string): { t: string; [key: string]: unknown } | null {
  try {
    const value: unknown = JSON.parse(line);
    if (value && typeof value === 'object' && typeof (value as { t?: unknown }).t === 'string') {
      return value as { t: string; [key: string]: unknown };
    }
  } catch {
    // kaputte Zeile
  }
  return null;
}

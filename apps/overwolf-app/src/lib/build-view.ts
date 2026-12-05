// Reiter „What to build" (ab 0.10): Adressen, Signaturen und die Regeln der
// Seite fuer das Bedienen der Boxen (WhatToBuildView/BuildBoxCard). Die Zeilen,
// den Standard-Stern, das Urteil und das Bereinigen der Box rechnet der Server
// (build?…); die App haelt nur die Einstellungen und zeigt an.
// Reine Rechnung (build-view.test.ts).
import type {
  CompanionBuildBox, CompanionBuildBoxState, CompanionBuildKind, CompanionBuildQuestion, CompanionBuildRow, CompanionBuildStar,
} from '../../../../app/lib/companion-types.ts';

const enc = encodeURIComponent;

export const BUILD_KINDS: CompanionBuildKind[] = ['standard', 'artifact', 'emblem', 'radiant'];

// Raenge wie die Website-Seite What to build (Alle + EXPLORER_RANK_STAGES): darunter hat der Explorer
// keine Daten. Steht der gemeinsame Filter tiefer, nimmt der Reiter „Alle Raenge" (Standard der Seite).
export const BUILD_BUCKETS: readonly string[] = ['all', 'challenger', 'grandmaster_plus', 'master_plus', 'diamond_plus', 'emerald_plus'];
export const buildBucketOf = (bucket: string): string => (BUILD_BUCKETS.includes(bucket) ? bucket : 'all');

/** Rang und Region des gemeinsamen Filters (Patch immer der neueste, Tage zaehlen hier nicht). */
export interface BuildScope { bucket: string; region: string; lang: string }

export const emptyBuildBox = (unit: string): CompanionBuildBoxState =>
  ({ unit, combo: 1, fixed: [], compare: [], star: 'auto', trait: null, kind: 'standard' });

/** Eine Zeile braucht mindestens ein Item mehr, als fest stehen (minCombo der Seite). */
export const minComboOf = (fixed: number): 1 | 2 | 3 => Math.min(3, fixed + 1) as 1 | 2 | 3;

// Feste Reihenfolge: gleiche Box = gleiche Adresse = gleiche Kopie im Edge-Cache.
// lang an jeder Box: gleich viele Spiele ordnet der Server nach dem Item-Namen der Sprache.
export function buildBoxQuery(b: CompanionBuildBoxState, s: BuildScope): string {
  return `unit=${enc(b.unit)}&combo=${b.combo}&fixed=${enc(b.fixed.join(','))}&compare=${enc(b.compare.join(','))}`
    + `&star=${b.star}&trait=${enc(b.trait ?? '')}&kind=${b.kind}&region=${enc(s.region)}&bucket=${enc(s.bucket)}&lang=${enc(s.lang)}`;
}
export const buildBoxPath = (b: CompanionBuildBoxState, s: BuildScope) => `/api/companion/v1/build?${buildBoxQuery(b, s)}`;
export const buildBoxSig = buildBoxQuery;
export const buildOptionsPath = (lang: string) => `/api/companion/v1/build?part=options&lang=${enc(lang)}`;

export interface BuildAsk { text: string; choices: Record<string, string> }

export function buildAskSig(a: BuildAsk, lang: string): string {
  const ch = Object.keys(a.choices).sort().map(k => `${k}:${a.choices[k]}`).join(',');
  return `${lang}|${a.text.trim()}|${ch}`;
}

export function buildQuestionPath(a: BuildAsk, lang: string): string {
  const ch = Object.keys(a.choices).sort().map(k => `&choice=${enc(`${k}:${a.choices[k]}`)}`).join('');
  return `/api/companion/v1/build?part=question&text=${enc(a.text.trim())}&lang=${enc(lang)}${ch}`;
}

/** Gueltige Box-Einstellungen aus dem Speicher (alter Stand, Handarbeit): Unsinn faellt weg. */
export function normalizeBoxes(raw: unknown, max = 6): CompanionBuildBoxState[] {
  if (!Array.isArray(raw)) return [];
  const out: CompanionBuildBoxState[] = [];
  const seen = new Set<string>();
  for (const r of raw as Array<Partial<CompanionBuildBoxState>>) {
    if (!r || typeof r.unit !== 'string' || !/^[A-Za-z0-9_]{2,64}$/.test(r.unit) || seen.has(r.unit)) continue;
    seen.add(r.unit);
    const star: CompanionBuildStar = r.star === 'all' || r.star === 1 || r.star === 2 || r.star === 3 ? r.star : 'auto';
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_|]{2,200}$/.test(x)) : []);
    out.push({
      unit: r.unit,
      combo: r.combo === 2 || r.combo === 3 ? r.combo : 1,
      fixed: ids(r.fixed).slice(0, 2),
      compare: ids(r.compare).slice(-2),
      star,
      trait: typeof r.trait === 'string' && /^[A-Za-z0-9_]{2,64}$/.test(r.trait) ? r.trait : null,
      kind: BUILD_KINDS.includes(r.kind as CompanionBuildKind) ? r.kind as CompanionBuildKind : 'standard',
    });
    if (out.length >= max) break;
  }
  return out;
}

// ---- Bedienregeln der Seite (BuildBoxCard) ---------------------------------

/** Zeile antippen: ihre Items fest, combo 1 (der Server hebt auf das Minimum), Vergleich leer. */
export const boxFixRow = (b: CompanionBuildBoxState, row: Pick<CompanionBuildRow, 'items'>): CompanionBuildBoxState =>
  ({ ...b, fixed: [...b.fixed, ...row.items], combo: 1, compare: [] });

/** Festes Item entfernen: kleinste Itemzahl dazu, Vergleich leer. */
export function boxUnfix(b: CompanionBuildBoxState, id: string): CompanionBuildBoxState {
  const fixed = b.fixed.filter(x => x !== id);
  return { ...b, fixed, combo: minComboOf(fixed.length), compare: [] };
}

export const boxCombo = (b: CompanionBuildBoxState, combo: 1 | 2 | 3): CompanionBuildBoxState => ({ ...b, combo, compare: [] });
export const boxKind = (b: CompanionBuildBoxState, kind: CompanionBuildKind): CompanionBuildBoxState => ({ ...b, kind, compare: [] });
// Stern und Synergie behalten den Vergleich.
export const boxStar = (b: CompanionBuildBoxState, star: CompanionBuildStar): CompanionBuildBoxState => ({ ...b, star });
export const boxTrait = (b: CompanionBuildBoxState, trait: string | null): CompanionBuildBoxState => ({ ...b, trait });

/** Vergleich: Zeile entfernen oder anhaengen, die letzten zwei bleiben. */
export function boxCompare(b: CompanionBuildBoxState, key: string): CompanionBuildBoxState {
  const compare = b.compare.includes(key) ? b.compare.filter(k => k !== key) : [...b.compare, key].slice(-2);
  return { ...b, compare };
}

/**
 * Boxen aus der Suchleiste einsetzen (applyQuestion der Seite): gleiche Unit
 * vorhanden → nur die erste Box ersetzt sie; sonst anhaengen, solange Platz ist;
 * bei voller Liste ersetzt die erste die letzte Box.
 */
export function applyQuestionBoxes(boxes: readonly CompanionBuildBoxState[], add: readonly CompanionBuildBoxState[], max: number): CompanionBuildBoxState[] {
  let next = [...boxes];
  add.forEach((box, i) => {
    const at = next.findIndex(b => b.unit === box.unit);
    if (at >= 0) next[at] = i === 0 ? box : next[at];
    else if (next.length < max) next = [...next, box];
    else if (i === 0) next[next.length - 1] = box;
  });
  return next;
}

/** Neue Box aus dem Plus-Feld: mit Vorlage der Suchleiste (pending) oder leer. */
export function boxFromPick(unit: string, pending: CompanionBuildQuestion['pending']): CompanionBuildBoxState {
  return pending ? { ...pending, unit, fixed: [...pending.fixed], compare: [...pending.compare] } : emptyBuildBox(unit);
}

/** Erkannt, aber noch nicht eingesetzt: Knopf „Uebernehmen" zeigen. */
export const questionHasAny = (q: CompanionBuildQuestion | null | undefined): boolean =>
  !!q && q.units.length + q.fixed.length + q.compare.length + q.ambiguous.length > 0;

/** Antwort zur gezeigten Box: zur gefragten oder zur bereinigten Einstellung. */
export interface BuildBoxEntry { sig: string; asked: string; fetchedAt: number; data: CompanionBuildBox }

export const boxEntryFits = (e: BuildBoxEntry | null | undefined, sig: string): boolean => !!e && (e.sig === sig || e.asked === sig);

// ---- Anzeige ----------------------------------------------------------------

/** Name einer Zeile bzw. Vergleichsseite: Items mit „ + " verbunden. */
export const rowLabel = (ids: readonly string[], label: (id: string) => string): string => ids.map(label).join(' + ');

/** Urteil wie die Seite: Stern davor, Sieger/Verlierer aus box.compare; null = keins. */
export function verdictText(
  d: Pick<CompanionBuildBox, 'verdict' | 'star' | 'box'>, label: (id: string) => string,
  words: { few: string; tie: string; better: (a: string, b: string, diff: string) => string },
): string | null {
  const v = d.verdict;
  if (!v || d.box.compare.length !== 2) return null;
  const name = (k: string) => rowLabel(k.split('|'), label);
  const line = v.state === 'few' ? words.few
    : v.state === 'tie' ? words.tie
    : words.better(name(d.box.compare[v.winner]), name(d.box.compare[1 - v.winner]), v.diff.toFixed(2));
  return (d.star ? `${'★'.repeat(d.star)} · ` : '') + line;
}

/** Spiele einer Zeile: „<5" bzw. „—" (Antwort voll) ohne Zeile vom Dienst. */
export function rowGamesText(r: CompanionBuildRow, capped: boolean, num: (n: number) => string): string {
  if (r.noData) return capped ? '—' : '<5';
  return num(r.games);
}

/** Ganze Prozent wie die Seite (Math.round). */
export const pctRound = (v: number | null): string => (v == null ? '—' : `${Math.round(v * 100)}%`);

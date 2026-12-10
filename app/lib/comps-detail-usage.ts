// Eine Protokollzeile je Abruf im Detailpfad von /api/tft/comps (seit 10.12.2026).
//
// Warum: Vercels Protokolle und Metriken kennen die Filter einer Anfrage nicht
// (keine Query-Dimension, `vercel metrics schema vercel.request.count`). Die
// Detailseite fragt aber zweimal je Aufruf: die Comp selbst und den
// Profi-Vergleich (bucket=pro_pool, nie vorgerechnet). Von 115 Fehlern (502)
// echter Besucher in 24 h lagen 112 im Detailpfad — welche der beiden Abfragen
// scheitert und warum (Katalog fehlt → Vorrat verworfen, kein Vorrat, Live-
// Abfrage zu langsam), zeigt erst diese Zeile.
//
// Auswerten: npx vercel logs --environment production --since 24h --json
//   --query '"[comps-detail-usage]"'   (Vercel Pro haelt Protokolle 1 Tag)
// Weg: http = Besucher/Bot ueber das Netz; inproc = Aufruf im selben Prozess
// (Brett-Route, Companion, families) — beim Zaehlen trennen, sonst doppelt.

export interface DetailUsageDiag {
  /** Katalog-Zustand vor dem Vorrat: ok, none (kein Katalog gewollt), failed
   *  (gescheitert, keine letzte gute Sicht), last-good (letzte gute Sicht statt
   *  Fehler), merge-failed (Zuordnung gescheitert, keine letzte gute Sicht). */
  cat?: 'ok' | 'none' | 'failed' | 'last-good' | 'merge-failed';
  /** Millisekunden bis der Katalog da war (oder scheiterte). */
  catMs?: number;
  /** Vorrat: hit, skip (exact/editorial/Publisher) oder miss (kein passender Stand). */
  snap?: 'hit' | 'skip' | 'miss';
  /** Grund, wenn die Antwort hasData:false ist. */
  noData?: string;
}

export interface DetailUsageInput {
  params: URLSearchParams;
  headers: { get(name: string): string | null };
  status: number;
  snapshotTag: string | null;
  fallbackTag: string | null;
  ms: number;
  diag: DetailUsageDiag;
}

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|gpt|claude|perplexity|ahrefs|semrush/i;

export const DETAIL_USAGE_TAG = '[comps-detail-usage]';

export function detailUsageRow(i: DetailUsageInput) {
  const p = i.params;
  const bucket = p.get('bucket') ?? '';
  const viaHttp = i.headers.get('x-vercel-id') != null || i.headers.get('x-forwarded-for') != null;
  return {
    k: bucket === 'pro_pool' ? 'pro' : 'detail',
    slug: (p.get('slug') ?? '').slice(0, 80),
    r: p.get('region') ?? '',
    b: bucket,
    d: p.get('days') ?? '',
    v: p.get('variant') === 'exact' ? 'exact' : 'family',
    mg: p.get('minGames') ?? '',
    end: p.has('end') ? 1 : 0,
    patch: p.get('patch') ?? '',
    cat: i.diag.cat ?? '-',
    catMs: i.diag.catMs ?? null,
    snap: i.diag.snap ?? '-',
    st: i.status,
    src: i.snapshotTag ? `snap:${i.snapshotTag}` : i.fallbackTag ? `fb:${i.fallbackTag}` : 'live',
    nd: i.diag.noData ?? null,
    ms: Math.round(i.ms),
    via: viaHttp ? 'http' : 'inproc',
    bot: BOT_RE.test(i.headers.get('user-agent') ?? '') ? 1 : 0,
  };
}

export function detailUsageLine(i: DetailUsageInput): string {
  return `${DETAIL_USAGE_TAG} ${JSON.stringify(detailUsageRow(i))}`;
}

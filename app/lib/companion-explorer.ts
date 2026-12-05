// Explorer-Abfragen der Companion-Huellen im selben Prozess (units?part=builds,
// build): IP des App-Nutzers durchreichen, Frist der ganzen Huelle, Fehlerart wie
// fetchExplorer der Seite, Fehler-Antwort mit Retry-After.
//
// Der Explorer-Handler (app/api/tft/explorer/route.ts GET) kommt als Argument,
// damit app/lib nicht von app/api abhaengt.
import { NextRequest } from 'next/server';
import { COMPANION_API_VERSION, companionJson } from './companion-api';
import {
  COMPANION_EXPLORER_FAIL_CACHE, COMPANION_SHORT_CACHE, explorerErrorCode, type CompanionExplorerError,
} from './companion-unit-detail';
import { serializeExplorerQuery, type ExplorerQuery, type ExplorerResponse } from './tft-explorer-query';

export type ExplorerHandler = (req: NextRequest) => Promise<Response>;

export type CompanionExplorerResult =
  | { ok: true; body: ExplorerResponse; cdn: string }
  | { ok: false; status: number; code: CompanionExplorerError; retryAfter: string | null };

// Edge-Cache einer inneren Antwort: Vercel-CDN-Cache-Control, sonst kurz
// (degradierte oder nicht cachebare Antworten tragen keinen).
export const innerCdn = (res: Response): string => res.headers.get('Vercel-CDN-Cache-Control') || COMPANION_SHORT_CACHE;

// IP des App-Nutzers an die innere Anfrage, sonst zaehlt die Sperre des
// Explorers (30/min je IP, rate-limit.ts) alle App-Nutzer als „unknown".
export const COMPANION_EXPLORER_IP_HEADERS = ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for'];

const NO_STORE = { cdn: 'no-store', browser: 'no-store' };

/** Eine Explorer-Abfrage; `deadline` = Ende der Frist der ganzen Huelle (ms seit 1970). */
export async function companionExplorerCall(
  handler: ExplorerHandler, request: NextRequest, q: ExplorerQuery, deadline: number,
): Promise<CompanionExplorerResult> {
  const url = new URL(`/api/tft/explorer?${serializeExplorerQuery(q, { forApi: true })}`, request.nextUrl.origin);
  const headers = new Headers();
  for (const h of COMPANION_EXPLORER_IP_HEADERS) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  const left = deadline - Date.now();
  if (left <= 0) return { ok: false, status: 504, code: 'timeout', retryAfter: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const res = await Promise.race([
    handler(new NextRequest(url, { headers })),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), left); }),
  ]).finally(() => clearTimeout(timer));
  if (!res) return { ok: false, status: 504, code: 'timeout', retryAfter: null };
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) {
    return { ok: false, status: res.status, code: explorerErrorCode(res.status, body), retryAfter: res.headers.get('retry-after') };
  }
  return { ok: true, body: body as ExplorerResponse, cdn: innerCdn(res) };
}

/** Fehler-Antwort der Huelle: 429 bei der Sperre je IP, sonst 503 kurz zwischengespeichert. */
export function companionExplorerFailure(r: Extract<CompanionExplorerResult, { ok: false }>) {
  // Sperre je IP nie im Edge-Cache: sonst trifft sie alle App-Nutzer derselben Adresse.
  const limited = r.code === 'rateLimited';
  const res = companionJson(
    { v: COMPANION_API_VERSION, error: r.code },
    limited ? { status: 429, ...NO_STORE } : { status: 503, cdn: COMPANION_EXPLORER_FAIL_CACHE, browser: 'no-store' },
  );
  if (r.retryAfter) res.headers.set('Retry-After', r.retryAfter);
  res.headers.set('Access-Control-Expose-Headers', 'Retry-After');
  return res;
}

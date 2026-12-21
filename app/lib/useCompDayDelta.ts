'use client';
// Tages-Pfeile der Comp-Liste im Browser (tft-comp-day-delta.ts). Eigene Abfrage
// neben der Liste: sie steht sofort, die Pfeile kommen nach. Eine Antwort traegt
// alle sieben Zeitfenster — umschalten laedt nichts nach.
import { useEffect, useState } from 'react';
import { dayDeltaQuery, type DayDeltaResponse } from './tft-comp-day-delta';

const FETCH_TIMEOUT_MS = 15_000;
const CACHE_MAX = 12;
const cache = new Map<string, DayDeltaResponse>();

export interface CompDayDeltaState { res: DayDeltaResponse | null; loading: boolean }

/** null = keine Pfeilzeile (anderer Patch, keine Daten, Notschalter). */
export function useCompDayDelta({ region, bucket, end, enabled }: {
  region: string; bucket: string; end: string | null; enabled: boolean;
}): CompDayDeltaState | null {
  const url = enabled && end ? dayDeltaQuery(region, bucket, end) : null;
  const [fetched, setFetched] = useState<{ url: string; res: DayDeltaResponse | null } | null>(null);
  const res = !url ? null : fetched?.url === url ? fetched.res : cache.get(url);

  useEffect(() => {
    if (!url || cache.has(url)) return;
    let cancelled = false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    fetch(url, { signal: ctl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then((d: DayDeltaResponse | null) => {
        if (cancelled) return;
        if (d?.hasData) {
          cache.set(url, d);
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
        }
        setFetched({ url, res: d?.hasData ? d : null });
      })
      .catch(() => { if (!cancelled) setFetched({ url, res: null }); })
      .finally(() => clearTimeout(timer));
    return () => { cancelled = true; clearTimeout(timer); ctl.abort(); };
  }, [url]);

  if (!url || res === null) return null;
  return { res: res ?? null, loading: res === undefined };
}

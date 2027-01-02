'use client';
// Nachladen der Builds mit bestimmten Items (Item-Suche der Unit-Seite, Plan
// 02.01.2027). Die Grundabfrage liefert hoechstens EXPLORER_ROW_LIMIT Builds;
// seltene Items fehlen darin. Eigener Zustand, damit Laden/Fehler der Suche nie
// die Grundansicht (useUnitExplorer) beruehren. Alte Antworten werden verworfen,
// nicht abgebrochen: fetchExplorer teilt sie mit anderen Ansichten.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { serializeExplorerQuery, type ExplorerQuery, type ExplorerResponse } from '../../../lib/tft-explorer-query';
import type { ExplorerError } from '../../../lib/useTftExplorer';
import { EXPLORER_ROW_LIMIT, pickSearchResponse, sameDataState, unitItemSearchQuery, type LoadedItemSearch } from '../../../lib/tft-unit-item-search';
import { fetchWithRetry } from '../what-to-build/useBuildExplorer';

// Kurz warten: mehrere Items schnell nacheinander geben nur eine Abfrage.
const WAIT_MS = 300;

export interface UnitBuildSearchState {
  extra: ExplorerResponse | null;
  loading: boolean;
  error: ExplorerError | null;
  retry: () => void;
}

export function useUnitBuildSearch({ unitId, query, builds, picks, enabled }: {
  unitId: string;
  /** Grundabfrage der Builds mit den aktuellen Filtern. */
  query: ExplorerQuery;
  /** Ihre Antwort; enabled nur, wenn sie zu `query` gehoert. */
  builds: ExplorerResponse | null;
  picks: string[];
  enabled: boolean;
}): UnitBuildSearchState {
  const [loaded, setLoaded] = useState<LoadedItemSearch[]>([]);
  const [failed, setFailed] = useState<{ key: string; code: ExplorerError } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const active = enabled && !!builds && picks.length > 0;
  const baseKey = useMemo(() => `${serializeExplorerQuery(query, { forApi: true })}#${builds?.meta.builtAt ?? ''}`, [query, builds]);
  const { best, complete } = pickSearchResponse(loaded, baseKey, picks);
  const wanted = active && (builds?.rows?.length ?? 0) >= EXPLORER_ROW_LIMIT && !complete;
  const picksKey = [...picks].sort().join('|');
  const runKey = `${baseKey}#${picksKey}#${attempt}`;

  useEffect(() => {
    if (!wanted || !builds) return;
    let alive = true;
    const ids = picksKey.split('|');
    const timer = setTimeout(() => {
      fetchWithRetry(unitItemSearchQuery(query, unitId, ids)).then(resp => {
        if (!alive) return;
        // Neuer Datenstand zwischen beiden Antworten: nicht mischen.
        if (!sameDataState(builds, resp)) { setFailed({ key: runKey, code: 'failed' }); return; }
        setLoaded(prev => [...prev.filter(l => l.base === baseKey), { base: baseKey, picks: ids, resp }]);
      }, err => {
        if (alive) setFailed({ key: runKey, code: (err as { code?: ExplorerError })?.code || 'failed' });
      });
    }, WAIT_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [wanted, builds, query, unitId, picksKey, baseKey, runKey]);

  const retry = useCallback(() => setAttempt(n => n + 1), []);
  const error = wanted && failed?.key === runKey ? failed.code : null;
  return { extra: active ? best : null, loading: wanted && !error, error, retry };
}

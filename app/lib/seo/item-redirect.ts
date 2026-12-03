// Alte Item-Adressen → gleichnamiges Item des laufenden Sets (Middleware).
//
// Anlass: Google-Meldung „Duplikat – Google hat eine andere Seite als kanonische
// bestimmt“ (03.12.2026). Item-Seiten beendeter Sets zeigen keine Daten mehr und
// sehen fast gleich aus. Hat das laufende Set ein Item mit demselben Namen
// (TFT_Item_InfinityEdge → DA_InfinityEdge), landet der Besucher dort; die
// uebrigen alten Item-Seiten tragen noindex (itemInCurrentSet, tft-item-path.ts).
//
// Die Zuordnung erzeugt scripts/build-known-ids.mjs (itemRedirectMap). Kein
// node:-Import: laeuft in der Edge-Middleware.
// Notschalter ITEM_REDIRECT=0; ITEM_REDIRECT_STATUS=307 fuer voruebergehend.
import known from './known-ids.generated.json';

const PREFIX = '/tft/items/';

let fallback: Map<string, string> | null = null;
function defaultMap(): Map<string, string> {
  const raw = (known as { itemRedirects?: Record<string, string> }).itemRedirects;
  return (fallback ??= new Map(Object.entries(raw && typeof raw === 'object' ? raw : {})));
}

/** Zielpfad ohne Sprach-Vorsatz (`/tft/items/DA_InfinityEdge`) oder null. */
export function itemRedirectTarget(pathname: string, map: Map<string, string> = defaultMap()): string | null {
  if (!pathname.startsWith(PREFIX)) return null;
  const segment = pathname.slice(PREFIX.length);
  if (!segment || segment.includes('/')) return null;
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return null;
  }
  const target = map.get(id);
  return target && target !== id ? `${PREFIX}${encodeURIComponent(target)}` : null;
}

export function itemRedirectEnabled(raw: string | undefined = process.env.ITEM_REDIRECT): boolean {
  return raw !== '0';
}

/** 308 (dauerhaft, mit 1 Tag Browser-Cache) oder per Schalter 307. */
export function itemRedirectStatus(raw: string | undefined = process.env.ITEM_REDIRECT_STATUS): 307 | 308 {
  return raw === '307' ? 307 : 308;
}

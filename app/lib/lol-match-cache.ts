// LoL-Spiele dauerhaft zwischenspeichern. Ein gespieltes Spiel aendert sich nie, wurde aber bei
// jeder Rechnung neu bei Riot geholt: bis zu 60 Abrufe je Profil bei einer Grenze von 100 je
// 2 Minuten (20.12.2026). Genutzt von /api/summoner und /api/matches.
//
// Speicher: Vercels Data Cache ueber unstable_cache. Er gilt fuer alle Server und ueberlebt ein
// Deployment; wird er voll, fliegt das am laengsten Ungenutzte raus. Je Spiel ~11 KB gepackt.
// Der fetch-Speicher von Next taugt nicht: dort steckt der Riot-Schluessel im Cache-Schluessel,
// und der LoL-Schluessel wechselt taeglich.
//
// Notschalter LOL_MATCH_CACHE=0 (Vercel, danach neu deployen): jedes Spiel live bei Riot.
import { gunzipSync, gzipSync } from 'node:zlib';
import { unstable_cache } from 'next/cache';

/** Wechselt die Form der Ablage oder vergibt Riot neue Spieler-Kennungen: hochzaehlen. */
const VERSION = 'lol-match-v1';

/** Antwort von Riot ohne Spiel. Geworfen statt zurueckgegeben — sonst wuerde sie gespeichert. */
class RiotMiss extends Error {
  status: number;
  constructor(status: number) { super(`riot ${status}`); this.status = status; }
}

type RawMatch = { metadata?: { matchId?: string; participants?: string[] } };
type Store = (make: () => Promise<string>, key: string[]) => () => Promise<string>;

const dataCache: Store = (make, key) => {
  // unstable_cache mischt den Quelltext der Funktion in den Schluessel. Verkleinert sieht der je
  // Route und Build anders aus — der Speicher waere getrennt und nach Deployments still leer.
  make.toString = () => VERSION;
  return unstable_cache(make, key, { revalidate: false });
};

/**
 * Spiele fuer die Rechnung eines Spielers.
 * get(): das Spiel, undefined = gibt es bei Riot nicht (404), null = voruebergehend nicht zu
 * haben. Wirft, wenn `load` wirft. `load` ist der Abruf der Route, mit deren Wiederholungen.
 */
export function lolMatchReader(puuid: string, store: Store = dataCache) {
  let hits = 0;
  let total = 0;

  const parsed = async (load: () => Promise<Response>) => {
    const res = await load();
    if (res.ok) return res.json();
    return res.status === 404 ? undefined : null;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rohes Riot-Spiel, wie in beiden Routen
  async function get(id: string, load: () => Promise<Response>): Promise<any> {
    total++;
    if (process.env.LOL_MATCH_CACHE === '0') return parsed(load);
    let started = false;
    let fresh: string | null = null;
    try {
      const packed = await store(async () => {
        started = true;
        const res = await load();
        if (!res.ok) throw new RiotMiss(res.status);
        fresh = await res.text();
        return gzipSync(fresh).toString('base64');
      }, [VERSION, id])();
      if (fresh !== null) return JSON.parse(fresh);
      const raw: RawMatch = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf8'));
      // Riots Kennungen haengen an der App des Schluessels. Fehlt der Spieler, ist die Ablage alt.
      if (!raw.metadata?.participants?.includes(puuid)) return parsed(load);
      hits++;
      return raw;
    } catch (err) {
      if (err instanceof RiotMiss) return err.status === 404 ? undefined : null;
      // Der Speicher klemmt, nicht Riot: das schon geholte Spiel nehmen oder live laden.
      if (fresh !== null) return JSON.parse(fresh);
      if (started) throw err;
      return parsed(load);
    }
  }

  return {
    get,
    /** Trefferquote ins Protokoll: ein still geleerter Speicher faellt sonst nicht auf. */
    log(route: string) {
      if (total > 0) console.log(`[${route}] LoL-Spiele: ${hits} von ${total} aus dem Speicher`);
    },
  };
}

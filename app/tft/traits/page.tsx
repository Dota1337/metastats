import { traitsStart, toSearchParams } from '../../lib/seo/initial-data';
import { STATS_PENDING_CSS } from '../../lib/seo/stats-pending';
import TraitsClient, { type TraitRow } from './TraitsClient';

// Server-Huelle der Traits-Liste (SEO-Plan Schritt 3), wie app/tft/units/page.tsx.
// Titel/Beschreibung: layout.tsx.
export default async function Page({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const start = await traitsStart<TraitRow>(toSearchParams(await searchParams));
  return (
    <>
      {/* Gespeicherte Filter (E3), siehe app/lib/seo/stats-pending.ts. */}
      <style dangerouslySetInnerHTML={{ __html: STATS_PENDING_CSS }} />
      <TraitsClient initialFilters={start.filters} initial={start.data} patchList={start.patchList} />
    </>
  );
}

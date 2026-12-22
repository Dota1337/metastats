import { unitsStart, toSearchParams } from '../../lib/seo/initial-data';
import { STATS_PENDING_CSS } from '../../lib/seo/stats-pending';
import type { UnitRow } from '../units/UnitsClient';
import UnlocksClient from './UnlocksClient';

// Server-Huelle wie /tft/units: dieselben Startdaten (Units-Liste der Standard-
// ansicht), die Seite zeigt daraus nur die Unlock-Units. Titel: layout.tsx.
export default async function Page({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const start = await unitsStart<UnitRow>(toSearchParams(await searchParams));
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: STATS_PENDING_CSS }} />
      <UnlocksClient initialFilters={start.filters} initial={start.data} patchList={start.patchList} />
    </>
  );
}

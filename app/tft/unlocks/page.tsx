import { unitsStart, toSearchParams } from '../../lib/seo/initial-data';
import { statsPendingCss } from '../../lib/seo/stats-pending';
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
      <style dangerouslySetInnerHTML={{ __html: statsPendingCss(start.filters.bucketAuto ? start.filters.bucket : null) }} />
      <UnlocksClient initialFilters={start.filters} initial={start.data} />
    </>
  );
}

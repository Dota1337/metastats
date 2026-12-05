// Regionen der Filterleiste (/tft/comps, Units, Items …) — eine Quelle fuer
// StatsFilterBar und die Overwolf-App (kommt dort mit der Comp-Liste,
// companion/v1/comps?list=2). Ohne Importe.
// Mit tft-supabase-reader.ts abgleichen: kommt dort eine Region dazu, auch hier.
export interface RegionOption { value: string; labelKey?: string; label?: string }

export const REGION_OPTIONS: readonly RegionOption[] = [
  { value: 'all',   labelKey: 'tft.filter.allRegions' },
  { value: 'euw1',  label: 'EUW' },
  { value: 'eun1',  label: 'EUNE' },
  { value: 'kr',    label: 'KR' },
  { value: 'na1',   label: 'NA' },
  { value: 'br1',   label: 'BR' },
  { value: 'jp1',   label: 'JP' },
  { value: 'la1',   label: 'LAN' },
  { value: 'la2',   label: 'LAS' },
  { value: 'oc1',   label: 'OCE' },
  { value: 'tr1',   label: 'TR' },
  { value: 'ru',    label: 'RU' },
  { value: 'me1',   label: 'ME' },
  { value: 'sg2',   label: 'SG' },
  { value: 'tw2',   label: 'TW' },
  { value: 'vn2',   label: 'VN' },
];

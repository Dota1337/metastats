'use client';
import { useEffect, useMemo, useState } from 'react';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import StatsListPending from '../../components/tft/StatsListPending';
import StatsFilterBar from '../../components/tft/StatsFilterBar';
import TftHero from '../../components/tft/TftHero';
import { heroPatch } from '../../lib/tft-patch-label';
import type { Filters } from '../../lib/tft-filters';
import type { StatsInitial } from '../../lib/seo/initial-data';
import { useTftStatsList } from '../../lib/useTftStatsList';
import { useI18n } from '../../lib/i18n';
import {
  tftChampionTileUrl, tftLabel, tftTraitDisplayName, tftTraitLabelByName, tftUnlockTexts,
  type TftAssetsBundle,
} from '../../lib/tft-cdragon';
import { costColor } from '../../lib/tft-ui';
import { tipAttrs } from '../../lib/tft-tip';
import UnitUnlockLock from '../../components/tft/UnitUnlockLock';
import { tierLetterOf } from '../../lib/tft-tier-letter';
import { familyLinkKey, SHOWN_BOARD_UNITS, standardListFamilies, type CompApiRow } from '../../lib/tft-comp-families';
import { namedCarries } from '../../lib/tft-comp-roles';
import { compPath } from '../../lib/tft-comp-path';
import type { CompFamily } from '../../components/tft/CompFamilyRow';
import type { UnitRow } from '../units/UnitsClient';
import { unlockLabels, unlockRowsOf, type UnlockRow } from '../../lib/tft-unlock-rows';

// Unlock-Units (Set 19): stehen erst nach einer Aufgabe im eigenen Laden. Je Unit
// die Bedingung (MetaTFT, eine Zeile je Bedingung, ohne Bindewort — Baron braucht
// alle, bei Rakan ist es ungeklaert), die Mindeststufe nur aus MetaTFTs Feld, und
// aus echten Spielen Ø-Platz, Top 4, Pickrate (= auf dem Endbrett) und die Comps,
// in denen sie steht. Kein Tier-Buchstabe (domain-expert 01.12.2026).
//
// Formen zaehlen zusammen (Sona: 5 Formen, Akali True Damage: 3-Sterne-Kopie):
// alle Kennungen mit `aliasOf` auf die Haupt-Kennung. Die beiden Akalis sind zwei
// Unlock-Units mit eigener Bedingung und bleiben getrennt.
const COMPS_PER_UNIT = 3;

export default function UnlocksClient({ initialFilters, initial }: {
  initialFilters: Filters;
  initial: StatsInitial<UnitRow> | null;
}) {
  const { t, lang, withLang } = useI18n();
  const { filters, setFilters, rows: units, hasData, patches, dataEnd, partialAt, loading, awaitingStored, assets } =
    useTftStatsList<UnitRow>({ endpoint: '/api/tft/units', field: 'units', initialFilters, initial });
  const [costFilter, setCostFilter] = useState<number | null>(null);
  const [traitFilter, setTraitFilter] = useState<string | null>(null);

  // Comps wie auf der Unit-Detailseite: eine Liste, je Unit die Familien mit ihr
  // auf dem gezeigten Brett.
  const [compRows, setCompRows] = useState<CompApiRow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/tft/comps?region=${filters.region}&bucket=${filters.bucket}&days=${filters.days}&patch=${encodeURIComponent(filters.patch)}&source=data`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled) setCompRows(d?.comps ?? null); })
      .catch(() => { if (!cancelled) setCompRows(null); });
    return () => { cancelled = true; };
  }, [filters.region, filters.bucket, filters.days, filters.patch]);

  const unlockRows = useMemo(() => unlockRowsOf(assets, units), [assets, units]);

  // Gleicher Name zweimal (Akali K/DA und True Damage): die eigene Synergie dazu.
  // Gleicher Name zweimal (Akali K/DA und True Damage): die eigene Synergie dazu.
  const labels = useMemo(
    () => unlockLabels(unlockRows, r => tftLabel(r.ch, lang) || prettyChar(r.id), tr => tftTraitLabelByName(assets, tr, lang)),
    [unlockRows, assets, lang],
  );

  const costs = useMemo(() => [...new Set(unlockRows.map(r => r.ch.cost))].sort((a, b) => a - b), [unlockRows]);
  const traitOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const r of unlockRows) for (const k of r.ch.unlockInfo?.keys ?? []) keys.add(k);
    return [...keys]
      .map(id => ({ id, name: tftTraitDisplayName(assets, id, lang) || prettyChar(id) }))
      .sort((a, b) => a.name.localeCompare(b.name, lang));
  }, [unlockRows, assets, lang]);

  const compsByUnit = useMemo(() => {
    const out = new Map<string, CompFamily[]>();
    if (!compRows || !assets) return out;
    const families = standardListFamilies(compRows, assets);
    // Brett der Hauptzeile wie familyShowsUnit, aber ueber alle Formen und ohne
    // Gross/Klein-Unterschied.
    const boards = families.map(f => new Set([...(f.mainComp.typicalUnits || [])]
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, SHOWN_BOARD_UNITS)
      .map(u => String(u.characterId).toLowerCase())));
    for (const r of unlockRows) {
      const hits = families.filter((_, i) => r.members.some(m => boards[i].has(m)));
      hits.sort((a, b) => b.totalGames - a.totalGames);
      out.set(r.id, hits.slice(0, COMPS_PER_UNIT));
    }
    return out;
  }, [compRows, assets, unlockRows]);

  const shown = useMemo(() => {
    const pass = unlockRows.filter(r =>
      (costFilter == null || r.ch.cost === costFilter)
      && (!traitFilter || (r.ch.unlockInfo?.keys ?? []).includes(traitFilter)));
    // Wie /tft/units: Units unter der Spiele-Grenze der Tier-Buchstaben nach unten.
    const enough = (r: UnlockRow) => tierLetterOf({ avgPlacement: r.avgPlacement, games: r.games }, 'units') != null;
    return pass.sort((a, b) =>
      Number(enough(b)) - Number(enough(a))
      || (a.avgPlacement ?? 9) - (b.avgPlacement ?? 9)
      || b.games - a.games
      || a.ch.cost - b.ch.cost
      || (labels.get(a.id) ?? a.id).localeCompare(labels.get(b.id) ?? b.id, lang));
  }, [unlockRows, costFilter, traitFilter, labels, lang]);

  const grid = 'md:grid-cols-[3rem_minmax(8rem,12rem)_minmax(0,1fr)_4.5rem_4.5rem_4.5rem_4rem_minmax(11rem,15rem)]';
  const pct = (v: number | null) => (v != null ? `${(v * 100).toFixed(1)}%` : '—');
  const compHref = (f: CompFamily) =>
    withLang(`${compPath(familyLinkKey(f))}?bucket=${filters.bucket}&region=${filters.region}&days=${filters.days}`);

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="units" />
      <TftHero pageTitle={t('nav.unlocks')} patch={heroPatch(patches[0]?.patch)} />
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pt-2 pb-6">
        {/* Ohne Δ-Spalte: die Seite vergleicht nicht mit dem Vorpatch. */}
        <StatsFilterBar filters={filters} patches={patches} dataEnd={dataEnd} partialAt={partialAt} onChange={setFilters} showDelta={false} />

        <div className="flex flex-wrap gap-1 mb-4 items-center">
          <button
            onClick={() => setCostFilter(null)}
            className={`px-3 py-1 rounded text-xs ${costFilter == null ? 'bg-accent-fill text-white' : 'bg-surface-raised text-fg-secondary hover:text-white'}`}
          >
            {t('tft.cost.all')}
          </button>
          {costs.map(c => (
            <button
              key={c}
              onClick={() => setCostFilter(c)}
              className={`px-3 py-1 rounded text-xs ${costFilter === c ? 'bg-accent-fill text-white' : 'bg-surface-raised text-fg-secondary hover:text-white'}`}
            >
              {t('tft.tables.costShort').replace('{c}', String(c))}
            </button>
          ))}
          {traitOptions.length > 0 && (
            <>
              <div className="w-px h-5 bg-surface-overlay mx-1" />
              <select
                value={traitFilter ?? ''}
                onChange={e => setTraitFilter(e.target.value || null)}
                aria-label={t('tft.unit.trait.allTraits')}
                className="px-2 py-1 rounded text-xs bg-surface-raised text-fg-secondary border border-border-subtle focus:outline-none focus:border-accent-a60"
              >
                <option value="">{t('tft.unit.trait.allTraits')}</option>
                {traitOptions.map(tr => <option key={tr.id} value={tr.id}>{tr.name}</option>)}
              </select>
            </>
          )}
        </div>

        <StatsListPending show={(loading && hasData === null) || awaitingStored} />

        {assets && shown.length > 0 && !awaitingStored && !(loading && hasData === null) && (
          <div data-e3-rows className="bg-surface-base border border-border-subtle rounded overflow-hidden">
            <div className={`hidden md:grid ${grid} gap-3 px-4 py-2.5 text-[11px] text-fg-secondary font-semibold whitespace-nowrap bg-surface-sunken`}>
              <div></div>
              <div>{t('tft.champion')}</div>
              <div>{t('tft.unlocks.condition')}</div>
              <div className="text-center">{t('tft.avgPlacement')}</div>
              <div className="text-right">{t('tft.top4')}</div>
              <div className="text-right">{t('tft.pickRate')}</div>
              <div className="text-right">{t('tft.gamesShort')}</div>
              <div className="text-center">{t('nav.comps')}</div>
            </div>
            {shown.map(r => {
              const url = tftChampionTileUrl(assets, r.ch);
              const level = r.ch.unlockInfo?.level ?? null;
              const conditions = tftUnlockTexts(r.ch, lang);
              const comps = compsByUnit.get(r.id) ?? [];
              const unitHref = withLang(`/tft/units/${encodeURIComponent(r.id)}?bucket=${filters.bucket}&region=${filters.region}&days=${filters.days}`);
              return (
                <div key={r.id} className={`md:grid ${grid} gap-3 px-4 py-3 md:items-center text-[13px] sm:text-sm border-t border-border-subtle`}>
                  <div className="flex items-center gap-3 md:contents">
                    <a href={unitHref} className="w-10 h-10 rounded-md border-2 overflow-hidden flex-shrink-0 shadow-sm relative" style={{ borderColor: costColor(r.ch.cost) }} {...tipAttrs('unit', r.id)}>
                      {url && <img src={url} alt={labels.get(r.id)} className="w-full h-full object-cover" />}
                      <UnitUnlockLock assets={assets} id={r.id} />
                    </a>
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <a href={unitHref} className="text-white font-medium hover:underline">{labels.get(r.id)}</a>
                      {level != null && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold text-accent bg-accent-a15 border border-accent-a50 whitespace-nowrap">
                          {t('tft.unlocks.level').replace('{n}', String(level))}
                        </span>
                      )}
                    </div>
                  </div>
                  <ul className="mt-2 md:mt-0 pl-[52px] md:pl-0 space-y-1 text-fg-primary text-[13px] leading-snug">
                    {conditions.map((c, i) => <li key={i}>{c}</li>)}
                  </ul>
                  <div className="grid grid-cols-4 gap-2 mt-2 pl-[52px] md:pl-0 md:mt-0 md:contents">
                    <Cell label={t('tft.avgPlacement')} value={r.avgPlacement?.toFixed(2) ?? '—'} accent align="center" />
                    <Cell label={t('tft.top4')} value={pct(r.top4Rate)} />
                    <Cell label={t('tft.pickRate')} value={pct(r.pickRate)} />
                    <Cell label={t('tft.gamesShort')} value={r.games > 0 ? String(r.games) : '—'} muted />
                  </div>
                  <div className="mt-2 pl-[52px] md:pl-0 md:mt-0 min-w-0 md:text-center">
                    <div className="md:hidden text-fg-muted text-[9px] uppercase tracking-widest leading-tight mb-0.5">{t('nav.comps')}</div>
                    {comps.length === 0 ? (
                      <span className="text-fg-faint">—</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {comps.map(f => (
                          <li key={f.familyKey} className="flex items-baseline md:justify-center gap-2 min-w-0">
                            <a href={compHref(f)} className="text-fg-secondary hover:text-white truncate text-[12px]">{familyLabel(f, assets, lang)}</a>
                            {f.weightedAvgPlacement != null && (
                              <span className="text-fg-muted tabular-nums text-[11px] flex-shrink-0">{f.weightedAvgPlacement.toFixed(2)}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <Footer />
    </main>
  );
}

// Name wie in der Comp-Liste (CompRow: Trait der Familie · bis zu zwei Carries).
function familyLabel(f: CompFamily, assets: TftAssetsBundle | null, lang: Parameters<typeof tftLabel>[1]): string {
  const trait = tftTraitDisplayName(assets, f.trait, lang) || prettyChar(f.trait);
  const named = namedCarries({ carries: f.carries, tanks: f.tanks, itemCarriers: f.itemCarriers }, f.carry);
  const carries = named.map(cid => tftLabel(assets?.champions[cid], lang) || prettyChar(cid));
  return carries.length ? `${trait} · ${carries.join(' & ')}` : trait;
}

function prettyChar(id: string) {
  return id.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?/, '');
}

// Handy: Bezeichnung ueber dem Wert; ab md eine Spalte des Rasters.
function Cell({ label, value, accent, muted, align = 'right' }: { label: string; value: string; accent?: boolean; muted?: boolean; align?: 'right' | 'center' }) {
  const color = accent ? 'text-white' : muted ? 'text-fg-muted' : 'text-fg-secondary';
  return (
    <>
      <div className="md:hidden">
        <div className="text-fg-muted text-[9px] uppercase tracking-widest leading-tight">{label}</div>
        <div className={`${color} tabular-nums leading-tight`}>{value}</div>
      </div>
      <div className={`hidden md:block ${align === 'center' ? 'text-center' : 'text-right'} ${color} tabular-nums`}>{value}</div>
    </>
  );
}

'use client';
import { useEffect, useMemo, useState } from 'react';
import { withAlpha } from '../../lib/color';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import TftHero from '../../components/tft/TftHero';
import { useI18n, LOCALE_MAP } from '../../lib/i18n';
import { formatPrize } from '../../lib/prize-format';
import { queryString, sameQuery, tftTournamentsQuery, TFT_TOURNAMENTS_START } from '../../lib/page-start-queries';
import AppLink from '../../components/AppLink';

// Tournament list page. Three top-level sections — Live / Upcoming / Past —
// each filterable by region + tier + set. The page mirrors /ligen for LoL
// but the data comes from Liquipedia via our crawler (not Riot Esports API)
// because TFT doesn't ship an official esports API.

export interface Tournament {
  id: string;
  liquipedia_page: string;
  name: string;
  tier: string | null;          // 'S' | 'A' | 'B' | 'C'
  region: string | null;        // 'AMER' | 'EMEA' | 'APAC' | 'INT' | 'CN'
  set_number: number | null;
  start_date: string | null;
  end_date: string | null;
  status: 'upcoming' | 'live' | 'past';
  prize_pool_usd: number | null;
  prize_pool_native: number | null;
  prize_pool_currency: string | null;
  twitch_channel: string | null;
  format: string | null;
  num_participants: number | null;
  logo_url: string | null;
  source: string;
}

const TIER_COLORS: Record<string, string> = {
  S: '#e0c75a', A: '#7B61FF', B: '#3a8ddc', C: 'var(--fg-faint)',
};

const REGION_LABELS: Record<string, string> = {
  INT: 'International', AMER: 'Americas', EMEA: 'EMEA', APAC: 'Pacific', CN: 'China',
};

// Liquipedia stores tournament names with the set codename baked in
// ("Space Gods/AMER/Regional Finals", "AMER Regional Finals (Space Gods)").
// We display only the tournament name itself — set info lives on its own
// Set-N badge or on the detail page, no point repeating it.
function cleanTournamentName(raw: string): string {
  let name = raw;
  // Strip trailing "(set codename)" suffix
  name = name.replace(/\s*\([^)]+\)\s*$/, '');
  // Strip leading "<set-codename>/" prefix from page-title-derived names
  name = name.replace(/^[^/]+\/(.+)$/, '$1');
  // Drop intermediate "/" so "AMER/Regional Finals" → "AMER Regional Finals"
  name = name.replace(/\//g, ' ');
  return name.trim();
}

export default function TftTournamentsClient({ initial }: {
  /** Antwort von /api/tft/tournaments ohne Filter (seo/page-start-mirror.ts). */
  initial: { tournaments: Tournament[] } | null;
}) {
  const { t, lang } = useI18n();
  const locale = LOCALE_MAP[lang];
  const [fetchedTournaments, setTournaments] = useState<Tournament[]>([]);
  const [fetchedLoading, setLoading] = useState(true);
  const [region, setRegion] = useState<string>('');
  const [tier, setTier] = useState<string>('');
  const [set_, setSet] = useState<string>('');
  const [search, setSearch] = useState('');

  // Ohne Filter: Startdaten vom Server. Die Route liest dieselbe Datei der Box.
  const query = tftTournamentsQuery(region, tier, set_);
  const queryKey = queryString(query);
  const start = initial && sameQuery(query, TFT_TOURNAMENTS_START) ? initial : null;
  const atStart = start !== null;
  const tournaments = start ? start.tournaments : fetchedTournaments;
  const loading = !start && fetchedLoading;

  useEffect(() => {
    if (atStart) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/tft/tournaments?${queryKey}`)
      .then(r => r.json())
      .then(d => { if (!cancelled) { setTournaments(d.tournaments || []); setLoading(false); } })
      .catch(() => { if (!cancelled) { setTournaments([]); setLoading(false); } });
    return () => { cancelled = true; };
  }, [queryKey, atStart]);

  const searchFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tournaments;
    return tournaments.filter(x =>
      cleanTournamentName(x.name).toLowerCase().includes(q)
      || (x.region || '').toLowerCase().includes(q)
      || (REGION_LABELS[x.region || ''] || '').toLowerCase().includes(q),
    );
  }, [tournaments, search]);
  const live = useMemo(() => searchFiltered.filter(x => x.status === 'live'), [searchFiltered]);
  const upcoming = useMemo(() => searchFiltered.filter(x => x.status === 'upcoming'), [searchFiltered]);
  const past = useMemo(() => searchFiltered.filter(x => x.status === 'past'), [searchFiltered]);

  // Region/tier/set option sets — derived from the loaded data so we never
  // show a filter with zero matches behind it.
  const regionOptions = [...new Set(tournaments.map(x => x.region).filter(Boolean) as string[])];
  const tierOptions = [...new Set(tournaments.map(x => x.tier).filter(Boolean) as string[])].sort();
  const setOptions = [...new Set(tournaments.map(x => x.set_number).filter(Boolean) as number[])].sort((a, b) => b - a);

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="tournaments" />
      <TftHero pageTitle={t('tft.tournaments.title')} />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-2 pb-6">
        <p className="text-fg-secondary text-sm mb-4">{t('tft.tournaments.subtitle')}</p>

        <div className="mb-3">
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('tft.search.tournaments')}
            className="w-full sm:w-80 bg-surface-raised border border-border-subtle rounded px-3 py-1.5 text-sm text-white placeholder:text-fg-faint outline-none focus:border-accent-a60"
          />
        </div>

        {/* Filter bar — only renders rows that have ≥2 options so we don't
            crowd the layout with single-choice "filters". */}
        <div className="flex flex-wrap gap-2 mb-4">
          {regionOptions.length > 1 && (
            <select value={region} onChange={e => setRegion(e.target.value)} className="bg-surface-raised border border-border-subtle rounded px-2 py-1 text-xs text-white outline-none">
              <option value="">{t('tft.tournaments.allRegions')}</option>
              {regionOptions.map(r => <option key={r} value={r}>{REGION_LABELS[r] || r}</option>)}
            </select>
          )}
          {tierOptions.length > 1 && (
            <select value={tier} onChange={e => setTier(e.target.value)} className="bg-surface-raised border border-border-subtle rounded px-2 py-1 text-xs text-white outline-none">
              <option value="">{t('tft.tournaments.allTiers')}</option>
              {tierOptions.map(t2 => <option key={t2} value={t2}>{t2}-Tier</option>)}
            </select>
          )}
          {setOptions.length > 1 && (
            <select value={set_} onChange={e => setSet(e.target.value)} className="bg-surface-raised border border-border-subtle rounded px-2 py-1 text-xs text-white outline-none">
              <option value="">{t('tft.tournaments.allSets')}</option>
              {setOptions.map(s => <option key={s} value={String(s)}>Set {s}</option>)}
            </select>
          )}
        </div>

        {loading && <div className="text-fg-muted text-center py-8">{t('tft.loading')}</div>}

        {!loading && tournaments.length === 0 && (
          <div className="bg-surface-base border border-border-subtle rounded p-6 text-center text-fg-secondary text-sm">
            {t('tft.tournaments.empty')}
          </div>
        )}

        {!loading && live.length > 0 && (
          <Section title={t('tft.tournaments.live')} accent="#e44040" labelColor="var(--pos-loss-text)" pulse>
            {live.map(x => <TournamentRow key={x.id} t={x} locale={locale} />)}
          </Section>
        )}

        {!loading && upcoming.length > 0 && (
          <Section title={t('tft.tournaments.upcoming')} accent="#3ecf8e">
            {upcoming.map(x => <TournamentRow key={x.id} t={x} locale={locale} />)}
          </Section>
        )}

        {!loading && past.length > 0 && (
          <Section title={t('tft.tournaments.past')} accent="var(--fg-secondary)">
            {past.map(x => <TournamentRow key={x.id} t={x} locale={locale} />)}
          </Section>
        )}
      </div>
      <Footer />
    </main>
  );
}

function Section({ title, accent, labelColor, pulse, children }: { title: string; accent: string; labelColor?: string; pulse?: boolean; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <div className="flex items-center gap-2 mb-2">
        <span className="relative flex h-2 w-2">
          {pulse && <span className="absolute inset-0 rounded-full opacity-75 animate-ping" style={{ backgroundColor: accent }} />}
          <span className="relative inline-flex rounded-full h-2 w-2" style={{ backgroundColor: accent }} />
        </span>
        <h2 className="text-xs uppercase tracking-widest" style={{ color: labelColor ?? accent }}>{title}</h2>
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function TournamentRow({ t, locale }: { t: Tournament; locale: string }) {
  const { withLang } = useI18n();
  const tierColor = t.tier ? (TIER_COLORS[t.tier] || 'var(--fg-secondary)') : 'var(--fg-secondary)';
  // Kalendertag (UTC): sonst zeichnete der Server (UTC) anders als ein Browser
  // westlich von Greenwich, der den Vortag zeigte.
  const dateFmt = (s: string | null) => s ? new Date(s).toLocaleDateString(locale, { day: '2-digit', month: 'short', timeZone: 'UTC' }) : '—';
  return (
    <AppLink
      href={withLang(`/tft/tournaments/${encodeURIComponent(t.id)}`)}
      className="block bg-surface-base border border-border-subtle rounded p-3 sm:p-4 hover:border-accent-a40 transition-colors"
    >
      <div className="flex items-start gap-3 flex-wrap">
        {/* Tier badge */}
        {t.tier && (
          <div
            className="flex items-center justify-center w-10 h-10 rounded font-bold text-base flex-shrink-0"
            style={{ color: tierColor, backgroundColor: `${withAlpha(tierColor, 0x20)}`, border: `1px solid ${withAlpha(tierColor, 0x55)}` }}
          >
            {t.tier}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-white text-base font-medium truncate">{cleanTournamentName(t.name)}</span>
            {t.region && (
              <span className="text-[10px] uppercase tracking-widest text-fg-secondary">
                {REGION_LABELS[t.region] || t.region}
              </span>
            )}
          </div>
          <div className="text-fg-secondary text-xs mt-1">
            {dateFmt(t.start_date)} – {dateFmt(t.end_date)}
            {t.format && ` · ${t.format}`}
            {t.num_participants && ` · ${t.num_participants} Teilnehmer`}
          </div>
        </div>
        {formatPrize(t.prize_pool_usd, t.prize_pool_native, t.prize_pool_currency, locale) !== '—' && (
          <div className="text-right">
            <div className="text-accent text-base font-semibold tabular-nums">
              {formatPrize(t.prize_pool_usd, t.prize_pool_native, t.prize_pool_currency, locale)}
            </div>
            <div className="text-fg-muted text-[10px] uppercase tracking-widest">Prize Pool</div>
          </div>
        )}
      </div>
    </AppLink>
  );
}

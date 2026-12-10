'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Nav from '../../../components/Nav';
import Footer from '../../../components/Footer';
import { useI18n, type TranslationKey } from '../../../lib/i18n';
import { loadTftAssets, tftChampionTileUrl, tftIconUrl, tftLabel, type TftAssetsBundle } from '../../../lib/tft-cdragon';
import { costColor, starColor } from '../../../lib/tft-ui';
import { toStarLevel, type BoardPlacement } from '../../../lib/tft-public-comps';
import { boardTraitCounts } from '../../../lib/tft-builder-items';
import { isElderwoodPlant, plantName, plantRules, plantStar } from '../../../lib/tft-elderwood-plants';
import { tipAttrs } from '../../../lib/tft-tip';
import UnitUnlockLock from '../../../components/tft/UnitUnlockLock';
import AppLink from '../../../components/AppLink';

interface CommunityComp {
  id: string;
  slug: string;
  name: string;
  boardConfig: { placements: BoardPlacement[]; oppPlacements?: BoardPlacement[] };
  traitLabel: string | null;
  carryUnit: string | null;
  authorHandle: string | null;
  upvotes: number;
  views: number;
  createdAt: string;
}

type Sort = 'top' | 'recent';

export default function TftCommunityGalleryPage() {
  const { t, withLang, lang } = useI18n();
  const router = useRouter();
  const [sort, setSort] = useState<Sort>('top');
  const [comps, setComps] = useState<CommunityComp[]>([]);
  const [loading, setLoading] = useState(true);
  const [assets, setAssets] = useState<TftAssetsBundle | null>(null);
  const [voting, setVoting] = useState<Set<string>>(new Set());

  // Sortierwechsel: Ladeanzeige schon beim Rendern setzen, nicht erst im Effekt.
  const [shownSort, setShownSort] = useState(sort);
  if (shownSort !== sort) {
    setShownSort(sort);
    setLoading(true);
  }

  useEffect(() => { loadTftAssets().then(setAssets); }, []);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/tft/comps/community?sort=${sort}&limit=40`)
      .then(r => r.ok ? r.json() : { comps: [] })
      .then(d => { if (!cancelled) { setComps(d.comps || []); setLoading(false); } })
      .catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [sort]);

  async function upvote(id: string) {
    if (voting.has(id)) return;
    setVoting(s => new Set(s).add(id));
    try {
      const r = await fetch(`/api/tft/comps/community/${id}/upvote`, { method: 'POST' });
      const j = await r.json();
      if (j.upvotes != null) {
        setComps(cs => cs.map(c => c.id === id ? { ...c, upvotes: j.upvotes } : c));
      }
    } catch {} finally {
      setVoting(s => { const n = new Set(s); n.delete(id); return n; });
    }
  }

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav active="comps" />
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6">
        <div className="flex items-baseline justify-between mb-1">
          <h1 className="text-white text-2xl font-medium">{t('tft.community.title')}</h1>
          <AppLink href={withLang("/tft/builder")} className="text-[#a892ff] text-xs hover:underline">{t('tft.community.buildOwn')} →</AppLink>
        </div>
        <p className="text-fg-secondary text-sm mb-5">{t('tft.community.subtitle')}</p>

        <div className="flex gap-1 mb-4">
          {(['top', 'recent'] as Sort[]).map(s => (
            <button
              key={s}
              onClick={() => setSort(s)}
              className={`px-3 py-1.5 text-xs uppercase tracking-widest rounded border transition-colors ${
                sort === s
                  ? 'bg-accent-fill border-accent-fill text-white'
                  : 'bg-surface-raised border-border-subtle text-fg-secondary hover:border-accent-a40'
              }`}
            >{t(`tft.community.sort.${s}` as TranslationKey)}</button>
          ))}
        </div>

        {loading && <div className="text-fg-secondary text-center py-8">…</div>}
        {!loading && comps.length === 0 && (
          <div className="text-fg-secondary text-center py-8">
            {t('tft.community.empty')}{' '}
            <AppLink href={withLang("/tft/builder")} className="text-[#a892ff] hover:underline">{t('tft.community.buildFirst')}</AppLink>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
          {comps.map(c => {
            const carry = c.carryUnit && assets ? assets.champions[c.carryUnit] : null;
            const carryUrl = tftChampionTileUrl(assets, carry);
            const placements = c.boardConfig?.placements || [];
            // Elderwood-Pflanzen: Stern aus der Stufe des Bretts, wie im Builder.
            const rules = plantRules(assets);
            const plantStarLevel = rules ? plantStar(rules, boardTraitCounts(assets, placements).get(rules.traitName) || 0) : 1;
            return (
              <div key={c.id} className="bg-surface-base border border-border-subtle rounded p-3 hover:border-accent-a30 transition-colors">
                <div className="flex items-start gap-3 mb-2">
                  {carryUrl && c.carryUnit && (
                    <AppLink
                      href={withLang(`/tft/units/${encodeURIComponent(c.carryUnit)}`)}
                      {...tipAttrs('unit', c.carryUnit, { title: tftLabel(carry, lang) || c.carryUnit })}
                      className="flex-shrink-0 hover:scale-105 transition-transform relative"
                    >
                      <img src={carryUrl} alt={tftLabel(carry, lang) || ''} className="w-10 h-10 rounded border border-[#c39bff]/60" />
                      <UnitUnlockLock assets={assets} id={c.carryUnit} />
                    </AppLink>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-white text-sm font-semibold truncate">{c.name}</div>
                    {c.traitLabel && (
                      <div className="text-[#a892ff] text-xs truncate">{c.traitLabel}</div>
                    )}
                    <div className="text-fg-muted text-[11px]">
                      {c.authorHandle || 'anonymous'} · {timeAgo(c.createdAt)}
                      {c.views > 0 && ` · ${c.views} views`}
                    </div>
                  </div>
                  <button
                    onClick={() => upvote(c.id)}
                    disabled={voting.has(c.id)}
                    className="flex flex-col items-center gap-0.5 px-2.5 py-1.5 bg-surface-raised border border-border-subtle rounded hover:border-[#3ecf8e]/60 transition-colors disabled:opacity-50"
                  >
                    <span className="text-[#3ecf8e] text-sm leading-none">▲</span>
                    <span className="text-white text-[11px] tabular-nums font-medium">{c.upvotes}</span>
                  </button>
                </div>

                {/* Unit row */}
                <div className="flex gap-1 flex-wrap">
                  {/* Alle Units: mit Tactician-Items stehen mehr als 10 auf dem Brett. */}
                  {placements.map((p, i) => {
                    const ch = assets?.champions[p.characterId];
                    const url = tftChampionTileUrl(assets, ch);
                    // Eintraege von vor dem 18.10.2026 haben kein Stern-Level (1★).
                    const isPlant = isElderwoodPlant(p.characterId);
                    const star = toStarLevel(isPlant ? plantStarLevel : p.star);
                    const unitName = (isPlant && plantName(p.characterId, lang)) || tftLabel(ch, lang) || p.characterId;
                    // Same nested-<a> fix as CompRow/CompCard: outer was an <a>
                    // for the unit, inner <a>s for items — invalid HTML. Outer
                    // is now a div with link semantics; inner item anchors
                    // remain real <a> tags (they stopPropagation).
                    const unitHref = withLang(`/tft/units/${encodeURIComponent(p.characterId)}`);
                    return (
                      <div
                        key={i}
                        role="link"
                        tabIndex={0}
                        onClick={(e) => {
                          if (e.defaultPrevented) return;
                          if (e.metaKey || e.ctrlKey) {
                            window.open(unitHref, '_blank', 'noopener');
                            return;
                          }
                          router.push(unitHref);
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            window.open(unitHref, '_blank', 'noopener');
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            router.push(unitHref);
                          }
                        }}
                        className="relative w-9 h-9 rounded overflow-hidden border block hover:scale-110 transition-transform cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-a60"
                        style={{ borderColor: ch ? costColor(ch.cost) : 'var(--border-subtle)' }}
                        {...tipAttrs('unit', p.characterId, { star, title: unitName })}
                      >
                        {url && <img src={url} alt={unitName} className="w-full h-full object-cover" />}
                        {/* Schloss kleiner und UNTER der Sternen-Pille: bei 3★/4★ reicht
                            die Pille in die Ecke, die Sterne bleiben lesbar. */}
                        <UnitUnlockLock assets={assets} id={p.characterId} className="top-0 right-0 w-[30%] !z-0" />
                        {/* Sterne wie auf dem Builder-Brett: Pille oben mittig. */}
                        {star && (
                          <div
                            className="absolute top-0.5 left-1/2 -translate-x-1/2 pointer-events-none px-1 py-px rounded-full bg-black/80 text-[8px] leading-none font-bold tracking-tight whitespace-nowrap"
                            style={{ color: starColor(star) }}
                          >
                            {'★'.repeat(star)}
                          </div>
                        )}
                        {p.items && p.items.length > 0 && (
                          <div className="absolute bottom-0 left-0 right-0 flex gap-px bg-black/60">
                            {p.items.slice(0, 3).map((it, j) => {
                              const item = assets?.items[it];
                              const iurl = tftIconUrl(assets, item?.icon);
                              const itemName = tftLabel(item, lang) || it;
                              return iurl ? (
                                <AppLink
                                  key={j}
                                  href={withLang(`/tft/items/${encodeURIComponent(it)}`)}
                                  onClick={e => e.stopPropagation()}
                                  {...tipAttrs('item', it, { title: itemName })}
                                >
                                  <img src={iurl} alt={itemName} className="w-[11px] h-[11px]" />
                                </AppLink>
                              ) : (
                                <div key={j} className="w-[11px] h-[11px] bg-surface-overlay" />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <Footer />
    </main>
  );
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  return `${day}d`;
}

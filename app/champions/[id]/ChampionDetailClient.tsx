'use client';
import { useState, useEffect, useRef } from 'react';
import { withAlpha } from '../../lib/color';
import { useParams } from 'next/navigation';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import ChampionBuildsSection from '../../components/ChampionBuildsSection';
import { useI18n } from '../../lib/i18n';
import { getDdragonVersion } from '../../lib/ddragon-version';
import {
  championDetailUrl, pickChampionDetail, type ChampionData, type ChampionDetailStart,
} from '../../lib/lol-champion-detail';
import type { ChampionBuildsStart } from '../../lib/lol-builds-view';
import AppLink from '../../components/AppLink';

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, '');
}

const TAG_COLORS: Record<string, string> = {
  Fighter: '#c89b3c',
  Tank: '#4a90d9',
  Mage: '#9b59b6',
  Assassin: '#e74c3c',
  Marksman: '#e67e22',
  Support: '#2ecc71',
};

const SPELL_KEYS = ['Q', 'W', 'E', 'R'];

// Skin splash on Data Dragon's CDN sometimes 404s (centered splash variants,
// late-released skins, etc.). Cascade: splash → loading → default splash.
// If all three fail, show a styled placeholder with the alt text instead of
// the browser's broken-image icon — Memory rule: no fake visuals.
function SkinImage({ championId, skinNum, alt, className }: {
  championId: string; skinNum: number; alt: string; className?: string;
}) {
  const [stage, setStage] = useState<0 | 1 | 2 | 3>(0);
  const imgRef = useRef<HTMLImageElement>(null);
  // Neue Quelle = neuer `key` beim Aufrufer: die Stufe beginnt dann von vorn.
  // Eine Stufe weiter nur, wenn die gescheiterte noch die aktuelle ist —
  // Mount-Pruefung und onError koennen denselben Fehler beide melden.
  const next = (failed: 0 | 1 | 2 | 3) => setStage(s => (s === failed && s < 3 ? (s + 1) as 0 | 1 | 2 | 3 : s));
  // Das Bild steht schon im Server-HTML (Startdaten): scheitert es vor der
  // Hydration, kommt onError nie an — dann hier die naechste Stufe.
  useEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth === 0) next(0);
  }, []);
  if (stage === 3) {
    return (
      <div className={`flex items-center justify-center bg-surface-raised text-fg-muted text-[10px] text-center px-1 ${className || ''}`}>
        {alt || '—'}
      </div>
    );
  }
  const base = 'https://ddragon.leagueoflegends.com/cdn/img/champion';
  const src =
    stage === 0 ? `${base}/splash/${championId}_${skinNum}.jpg` :
    stage === 1 ? `${base}/loading/${championId}_${skinNum}.jpg` :
    `${base}/splash/${championId}_0.jpg`;
  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      className={className}
      onError={() => next(stage)}
    />
  );
}

// `initial`: Champion vom Server in der Sprache des Besuchers (page.tsx,
// SEO-Plan Schritt 6) — dann entfaellt der erste Abruf. Fehlt er, laedt die
// Seite wie bisher im Browser. `builds`: Standardansicht des Builds-Blocks
// (Nachtrag 8), eigenes Zeitlimit — fehlt sie, laedt der Block im Browser.
export default function ChampionDetailPage({ initial = null, builds = null }: {
  initial?: ChampionDetailStart | null;
  builds?: ChampionBuildsStart | null;
}) {
  const { withLang } = useI18n();
  const { id } = useParams();
  const [champion, setChampion] = useState<ChampionData | null>(initial?.champion ?? null);
  const [version, setVersion] = useState(initial?.version ?? '');
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [selectedSkin, setSelectedSkin] = useState(0);
  const { t, lang } = useI18n();
  // Zu welcher Kennung + Sprache der gezeigte Champion gehoert. Gleich → kein
  // Abruf (Startdaten, auch beim doppelten Effekt im StrictMode); ein Wechsel
  // der Sprache oder des Champions laedt wie bisher.
  const shownKey = useRef<string | null>(initial ? `${initial.id}|${initial.lang}` : null);

  const loadChampion = async (championId: string, key: string, signal: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const ver = await getDdragonVersion();
      if (signal.aborted) return;
      if (!ver) throw new Error(t('champDetail.loadError'));
      setVersion(ver);

      const res = await fetch(championDetailUrl(ver, lang, championId), { signal });
      // Unbekannte Champions beantwortet Data Dragon mit 403 (gemessen), nicht 404.
      if (res.status === 403 || res.status === 404) throw new Error(t('champDetail.notFound'));
      if (!res.ok) throw new Error(t('champDetail.loadError'));
      // Dieselbe Auswahl wie die Startdaten (ohne Chroma-Varianten).
      const champData = pickChampionDetail(await res.json(), championId);
      if (signal.aborted) return;
      if (!champData) throw new Error(t('champDetail.notFound'));
      setChampion(champData);
      shownKey.current = key;
      // Reset selectedSkin if it no longer points to a valid index after filtering
      setSelectedSkin(0);
    } catch (e: any) {
      if (signal.aborted) return;
      setError(e.message || t('champDetail.loadError'));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  // Abbruch im Cleanup: bei schnellem Sprachwechsel (de → en → de) gewinnt
  // sonst die zuletzt EINTREFFENDE Antwort, nicht die zuletzt angeforderte.
  useEffect(() => {
    if (!id) return;
    const key = `${id}|${lang}`;
    if (shownKey.current === key) return;
    shownKey.current = null;
    const ctl = new AbortController();
    loadChampion(id as string, key, ctl.signal);
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, lang]);

  const statItems = champion
    ? [
        { label: t('champDetail.stat.hp'), value: champion.stats.hp, growth: champion.stats.hpperlevel },
        { label: t('champDetail.stat.mana'), value: champion.stats.mp, growth: champion.stats.mpperlevel },
        { label: t('champDetail.stat.ad'), value: champion.stats.attackdamage, growth: champion.stats.attackdamageperlevel },
        { label: t('champDetail.stat.armor'), value: champion.stats.armor, growth: champion.stats.armorperlevel },
        { label: t('champDetail.stat.mr'), value: champion.stats.spellblock, growth: champion.stats.spellblockperlevel },
        { label: t('champDetail.stat.as'), value: champion.stats.attackspeed, growth: champion.stats.attackspeedperlevel, isPercent: true },
        { label: t('champDetail.stat.ms'), value: champion.stats.movespeed, growth: 0 },
        { label: t('champDetail.stat.range'), value: champion.stats.attackrange, growth: 0 },
      ]
    : [];

  return (
    <main className="min-h-screen bg-surface-page">
      {/* Navigation */}
      <Nav active="champions" />

      {/* Loading State */}
      {loading && (
        <div className="flex items-center justify-center py-40">
          <div className="text-fg-secondary text-lg">{t('champDetail.loading')}</div>
        </div>
      )}

      {/* Error State */}
      {error && !loading && (
        <div className="max-w-4xl mx-auto px-6 py-20 text-center">
          <div className="text-red-400 text-xl mb-4">{error}</div>
          <AppLink
            href={withLang("/champions")}
            className="inline-block px-6 py-2 bg-surface-overlay text-fg-secondary rounded hover:text-white transition-colors"
          >
            &larr; {t('champDetail.back')}
          </AppLink>
        </div>
      )}

      {/* Champion Content */}
      {champion && !loading && (
        <>
          {/* Hero Section */}
          <div className="relative overflow-hidden">
            <div
              className="absolute inset-0 bg-cover bg-center bg-no-repeat"
              style={{
                backgroundImage: `url(https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${champion.id}_0.jpg)`,
                filter: 'brightness(0.25) blur(2px)',
              }}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-transparent to-surface-page" />
            <div className="relative max-w-4xl mx-auto px-6 py-16 flex items-center gap-6">
              <img
                src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${champion.id}.png`}
                alt={champion.name}
                className="w-24 h-24 rounded-lg border-2 border-accent shadow-lg"
              />
              <div>
                <AppLink
                  href={withLang("/champions")}
                  className="text-fg-secondary text-xs hover:text-white transition-colors mb-2 inline-block"
                >
                  &larr; {t('champDetail.back')}
                </AppLink>
                <h1 className="text-white text-3xl font-bold">{champion.name}</h1>
                <p className="text-accent text-sm mt-1">{champion.title}</p>
                <div className="flex gap-2 mt-3">
                  {champion.tags.map((tag) => (
                    <span
                      key={tag}
                      className="px-3 py-1 rounded-full text-xs font-medium"
                      style={{
                        backgroundColor: `${withAlpha(TAG_COLORS[tag] || '#c89b3c', 0x20)}`,
                        color: TAG_COLORS[tag] || '#c89b3c',
                        border: `1px solid ${withAlpha(TAG_COLORS[tag] || '#c89b3c', 0x40)}`,
                      }}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="max-w-4xl mx-auto px-6 pb-12">
            {/* Builds & Runes (op.gg-style) — renders nothing until the first crawl produces data */}
            <ChampionBuildsSection championKey={champion.key} initial={builds} />

            {/* Stats Section */}
            <section className="mb-8">
              <h2 className="text-white text-lg font-semibold mb-4">{t('champDetail.baseStats')}</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {statItems.map((stat) => (
                  <div
                    key={stat.label}
                    className="bg-surface-base border border-border-subtle rounded p-3"
                  >
                    <div className="text-fg-secondary text-xs mb-1">{stat.label}</div>
                    <div className="text-white text-lg font-medium">
                      {stat.isPercent
                        ? stat.value.toFixed(3)
                        : Math.round(stat.value)}
                    </div>
                    {stat.growth > 0 && (
                      <div className="text-accent text-xs mt-0.5">
                        +{stat.isPercent ? `${stat.growth}%` : stat.growth} / {t('champDetail.perLevel')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* Abilities Section */}
            <section className="mb-8">
              <h2 className="text-white text-lg font-semibold mb-4">{t('champDetail.abilities')}</h2>
              <div className="space-y-3">
                {/* Passive */}
                <div className="bg-surface-base border border-border-subtle rounded p-4 flex gap-4">
                  <div className="flex-shrink-0 flex flex-col items-center gap-1">
                    <span className="text-xs font-bold text-accent bg-[#c89b3c20] px-2 py-0.5 rounded">
                      P
                    </span>
                    <img
                      src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/passive/${champion.passive.image.full}`}
                      alt={champion.passive.name}
                      className="w-10 h-10 rounded border border-border-subtle"
                    />
                  </div>
                  <div>
                    <div className="text-white text-sm font-medium mb-1">
                      {champion.passive.name}
                    </div>
                    <div className="text-fg-secondary text-sm leading-relaxed">
                      {stripHtml(champion.passive.description)}
                    </div>
                  </div>
                </div>

                {/* Q/W/E/R */}
                {champion.spells.map((spell, i) => (
                  <div
                    key={spell.id}
                    className="bg-surface-base border border-border-subtle rounded p-4 flex gap-4"
                  >
                    <div className="flex-shrink-0 flex flex-col items-center gap-1">
                      <span className="text-xs font-bold text-accent bg-[#c89b3c20] px-2 py-0.5 rounded">
                        {SPELL_KEYS[i]}
                      </span>
                      <img
                        src={`https://ddragon.leagueoflegends.com/cdn/${version}/img/spell/${spell.image.full}`}
                        alt={spell.name}
                        className="w-10 h-10 rounded border border-border-subtle"
                      />
                    </div>
                    <div>
                      <div className="text-white text-sm font-medium mb-1">
                        {spell.name}
                      </div>
                      <div className="text-fg-secondary text-sm leading-relaxed">
                        {stripHtml(spell.description)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Tips Section */}
            {(champion.allytips.length > 0 || champion.enemytips.length > 0) && (
              <section className="mb-8">
                <h2 className="text-white text-lg font-semibold mb-4">{t('champDetail.tips')}</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {champion.allytips.length > 0 && (
                    <div className="bg-surface-base border border-border-subtle rounded p-4">
                      <h3 className="text-green-400 text-sm font-medium mb-3">
                        {t('champDetail.allyTips')}
                      </h3>
                      <ul className="space-y-2">
                        {champion.allytips.map((tip, i) => (
                          <li key={i} className="text-fg-secondary text-sm flex gap-2">
                            <span className="text-green-400/60 flex-shrink-0">&#x2022;</span>
                            {tip}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {champion.enemytips.length > 0 && (
                    <div className="bg-surface-base border border-border-subtle rounded p-4">
                      <h3 className="text-red-400 text-sm font-medium mb-3">
                        {t('champDetail.enemyTips')}
                      </h3>
                      <ul className="space-y-2">
                        {champion.enemytips.map((tip, i) => (
                          <li key={i} className="text-fg-secondary text-sm flex gap-2">
                            <span className="text-red-400/60 flex-shrink-0">&#x2022;</span>
                            {tip}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Skins Gallery */}
            {champion.skins && champion.skins.length > 1 && (
              <section className="mb-8">
                <h2 className="text-white text-lg font-semibold mb-4">Skins ({champion.skins.length - 1})</h2>
                <div className="bg-surface-base border border-border-subtle rounded overflow-hidden">
                  {/* Selected skin splash */}
                  <div className="relative aspect-[16/7] overflow-hidden">
                    <SkinImage
                      key={`${champion.id}_${champion.skins[selectedSkin]?.num || 0}`}
                      championId={champion.id}
                      skinNum={champion.skins[selectedSkin]?.num || 0}
                      alt={champion.skins[selectedSkin]?.name || champion.name}
                      className="w-full h-full object-cover object-top transition-opacity duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-surface-base via-transparent to-transparent" />
                    <div className="absolute bottom-4 left-4">
                      <div className="text-white text-lg font-medium">
                        {champion.skins[selectedSkin]?.name === 'default'
                          ? champion.name
                          : champion.skins[selectedSkin]?.name}
                      </div>
                    </div>
                  </div>
                  {/* Skin thumbnails */}
                  <div className="flex gap-1 p-3 overflow-x-auto">
                    {champion.skins.map((skin, i) => (
                      <button
                        key={skin.id}
                        onClick={() => setSelectedSkin(i)}
                        className={`flex-shrink-0 w-16 h-16 rounded overflow-hidden border-2 transition-all ${
                          selectedSkin === i
                            ? 'border-accent ring-1 ring-accent-a50'
                            : 'border-transparent opacity-60 hover:opacity-100'
                        }`}
                      >
                        <SkinImage
                          championId={champion.id}
                          skinNum={skin.num}
                          alt={skin.name}
                          className="w-full h-full object-cover object-top"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {/* Lore Section */}
            <section className="mb-8">
              <h2 className="text-white text-lg font-semibold mb-4">{t('champDetail.lore')}</h2>
              <div className="bg-surface-base border border-border-subtle rounded p-5">
                <p className="text-fg-secondary text-sm leading-relaxed">
                  {champion.lore}
                </p>
              </div>
            </section>

            {/* Footer */}
            <Footer />
          </div>
        </>
      )}
    </main>
  );
}

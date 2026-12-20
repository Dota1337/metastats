'use client';
import type { BannerGame, BannerId } from '../../lib/profile-banners';
import ProfileBanner, { bannerRow } from './ProfileBanner';

/** Kopf-Ausschnitt mit Banner: Auswahl-Fenster und Kontoseite. Gleiche Masse wie
 *  der TFT-Kopf, damit Zuschnitt und Abdunklung der echten Seite entsprechen. */
export function BannerPreview({ game, id, name, tag, iconUrl, corner }: {
  game: BannerGame; id: BannerId | null; name: string; tag: string; iconUrl?: string | null; corner?: string;
}) {
  return (
    <div className="bg-surface-base border border-border-subtle rounded-lg p-3 sm:p-5">
      <div className={`flex items-center gap-3 sm:gap-4 min-h-16 ${bannerRow(id)}`}>
        <ProfileBanner id={id} game="tft" />
        {iconUrl && <img src={iconUrl} alt="" className={`w-16 h-16 border-2 ${game === 'tft' ? 'rounded-lg border-accent-tft' : 'rounded-full border-accent-lol'}`} />}
        <div className="flex-1 min-w-0" data-banner-text="left">
          <div className="text-white text-xl font-medium break-words">{name}</div>
          <div className="text-fg-secondary text-sm">#{tag}</div>
        </div>
        {corner && <div className="shrink-0 rounded-full border border-border-default bg-surface-raised px-2.5 py-0.5 text-fg-secondary text-xs">{corner}</div>}
      </div>
    </div>
  );
}

'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useAuth, type RiotAccountInfo } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { riotIdKey, splitRiotId } from '../../lib/player-lookup';
import type { BannerGame, BannerId } from '../../lib/profile-banners';

// Stift im eigenen Spielerkopf. Nur Anzeige: wer was speichern darf, entscheidet
// der Server an der Sitzung. Das Fenster laedt erst beim Klick.
const ProfileEditDialog = dynamic(() => import('./ProfileEditDialog'), { ssr: false });

type Shown = { puuid: string; name: string; region: string };

/** Gehoert das gezeigte Profil dem angemeldeten Nutzer? Ueber die Kennung; nur
 *  solange die LoL-Kennung noch fehlt (kurz nach dem Verknuepfen), ueber Name + Server. */
function isOwnProfile(riot: RiotAccountInfo | null, game: BannerGame, p: Shown): boolean {
  const link = riot?.link;
  if (!link || !riot.banners) return false;
  const own = game === 'tft' ? link.tftPuuid : link.lolPuuid;
  if (own) return own === p.puuid;
  if (game === 'tft') return false;
  const id = splitRiotId(p.name);
  return !!id && link.lolRegion === p.region
    && riotIdKey(id.gameName, id.tagLine) === riotIdKey(link.gameName, link.tagLine);
}

export default function ProfileEditButton({ game, profile, iconUrl, onSaved, className = '' }: {
  game: BannerGame;
  profile: Shown;
  iconUrl?: string | null;
  onSaved: (banner: BannerId | null) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const { riot } = useAuth();
  const [open, setOpen] = useState(false);
  if (!isOwnProfile(riot, game, profile)) return null;
  return (
    <>
      <button
        type="button"
        data-banner-skip
        onClick={() => setOpen(true)}
        aria-label={t('profile.edit')}
        title={t('profile.edit')}
        className={`inline-flex items-center justify-center gap-1.5 h-6 min-w-6 px-1.5 lg:px-2.5 rounded-full border border-border-default bg-surface-raised text-fg-secondary hover:text-white hover:border-accent text-xs font-normal transition-colors ${className}`}
      >
        <PencilIcon />
        <span className="hidden lg:inline">{t('profile.edit')}</span>
      </button>
      {open && (
        <ProfileEditDialog
          initialGame={game}
          iconUrl={iconUrl}
          onClose={() => setOpen(false)}
          onSaved={(g, banner) => { if (g === game) onSaved(banner); }}
        />
      )}
    </>
  );
}

export function PencilIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

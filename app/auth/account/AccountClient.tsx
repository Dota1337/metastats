'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import { useI18n } from '../../lib/i18n';
import { useAuth } from '../../lib/auth-context';
import { authErrorKey } from '../../lib/auth-error-keys';
import AppLink from '../../components/AppLink';
import { BannerPreview } from '../../components/profile/BannerPreview';
import { PencilIcon } from '../../components/profile/ProfileEditButton';

// Kontoseite: Spielerprofil (Banner je Spiel), Riot-Verknuepfung (verknuepfen /
// trennen) und Konto loeschen mit Rueckfrage. Loeschen und Trennen haengen nicht
// am Riot-Schalter. ?edit=1 (Konto-Menue) oeffnet „Profil bearbeiten“ direkt.

const ProfileEditDialog = dynamic(() => import('../../components/profile/ProfileEditDialog'), { ssr: false });

const CARD = 'bg-surface-base border border-border-subtle rounded-lg p-4 sm:p-6';
const BTN = 'inline-flex items-center justify-center gap-2 min-h-9 px-3.5 py-1.5 rounded-md border border-border-default bg-surface-raised text-white text-sm hover:border-brand transition-colors disabled:opacity-50';
const BTN_DANGER = 'inline-flex items-center justify-center min-h-9 px-3.5 py-1.5 rounded-md border border-border-default text-pos-loss-text text-sm hover:border-pos-loss-text transition-colors disabled:opacity-50';
const LINK = 'text-brand-text hover:underline';
const H2 = 'text-white text-base font-medium';

export default function AccountClient({ errorCode, edit }: { errorCode: string | null; edit: boolean }) {
  const { t, withLang } = useI18n();
  const { user, loading, riot, refreshRiot, signOut } = useAuth();
  const [error, setError] = useState<string | null>(errorCode ? t(authErrorKey(errorCode)) : null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(edit);

  async function unlink() {
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/account/riot', { method: 'DELETE' });
      if (!res.ok) setError(t('auth.err.generic'));
      await refreshRiot();
    } catch {
      setError(t('auth.err.generic'));
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) { setError(t('auth.err.generic')); setBusy(false); return; }
      await signOut().catch(() => {});
      window.location.assign(withLang('/'));
    } catch {
      setError(t('auth.err.generic'));
      setBusy(false);
    }
  }

  function closeEditor() {
    setEditing(false);
    // ?edit=1 aus der Adresse nehmen, sonst oeffnet Neuladen das Fenster wieder.
    if (edit) window.history.replaceState(null, '', '/auth/account');
  }

  const link = riot?.link ?? null;
  const banners = link ? riot?.banners ?? null : null;
  const games = link ? [
    { game: 'tft' as const, label: 'TFT', path: link.tftPath, aria: t('nav.myTftProfile') },
    { game: 'lol' as const, label: 'LoL', path: link.lolPath, aria: t('nav.myLolProfile') },
  ].filter(g => g.path) : [];

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav />
      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-12">
        <h1 className="text-white text-2xl font-medium mb-5">{t('account.title')}</h1>
        {error && <div role="alert" className="mb-4 rounded-md border border-pos-loss-text/40 px-3 py-2.5 text-sm text-pos-loss-text">{error}</div>}

        {!loading && !user && (
          <a href={`/auth/login?next=${encodeURIComponent('/auth/account')}`} className={BTN}>{t('nav.login')}</a>
        )}

        {user && (
          <div className="space-y-4">
            <section className={`${CARD} flex items-center gap-4`}>
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="w-14 h-14 rounded-full object-cover shrink-0" />
              ) : (
                <div aria-hidden="true" className="w-14 h-14 rounded-full bg-brand-fill text-white text-xl font-medium flex items-center justify-center shrink-0">
                  {(user.name || user.email || '?').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="text-white text-lg font-medium break-words">{user.name || '—'}</div>
                {user.email && <div className="text-fg-muted text-sm break-words">{user.email}</div>}
              </div>
            </section>

            {link && banners && games.length > 0 && (
              <section className={CARD}>
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <h2 className={H2}>{t('account.profileHeading')}</h2>
                  <button type="button" onClick={() => setEditing(true)} className={BTN}><PencilIcon />{t('profile.edit')}</button>
                </div>
                <div className="space-y-3">
                  {games.map(g => (
                    <AppLink key={g.game} href={withLang(g.path!)} aria-label={g.aria} className="block rounded-lg ring-brand hover:ring-1 focus-visible:ring-2 outline-none">
                      <BannerPreview game={g.game} id={banners[g.game]} name={link.gameName} tag={link.tagLine} corner={g.label} />
                    </AppLink>
                  ))}
                </div>
              </section>
            )}

            {(link || riot?.enabled) && (
              <section className={CARD}>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                  <div className="min-w-0">
                    <h2 className={H2}>{t('account.riotHeading')}</h2>
                    {link && <div className="text-white text-sm mt-1 break-words">{link.gameName}<span className="text-fg-muted">#{link.tagLine}</span></div>}
                  </div>
                  {link ? !riot?.riotOnly && (
                    <button type="button" onClick={unlink} disabled={busy} className={BTN}>{t('nav.unlinkRiot')}</button>
                  ) : (
                    // Einfacher Link statt next/link: kein Vorab-Laden der Riot-Anmeldung.
                    <a href={`/auth/riot/start?mode=link&next=${encodeURIComponent('/auth/account')}`} className={BTN}>{t('nav.linkRiot')}</a>
                  )}
                </div>
                {games.length > 0 && (
                  <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm mt-3">
                    {games.map(g => <AppLink key={g.game} href={withLang(g.path!)} className={LINK}>{g.aria}</AppLink>)}
                  </div>
                )}
              </section>
            )}

            <section className={CARD}>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <h2 className={H2}>{t('nav.deleteAccount')}</h2>
                {!confirmDelete && <button type="button" onClick={() => setConfirmDelete(true)} className={BTN_DANGER}>{t('nav.deleteAccount')}</button>}
              </div>
              {confirmDelete && (
                <div className="mt-3 space-y-4">
                  <p className="text-sm text-fg-secondary">{t('account.deleteConfirm')}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={deleteAccount} disabled={busy} className={BTN_DANGER}>{t('account.deleteYes')}</button>
                    <button type="button" onClick={() => setConfirmDelete(false)} disabled={busy} className={BTN}>{t('account.cancel')}</button>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
      {editing && banners && games.length > 0 && (
        <ProfileEditDialog initialGame={games[0].game} onClose={closeEditor} />
      )}
      <Footer />
    </main>
  );
}

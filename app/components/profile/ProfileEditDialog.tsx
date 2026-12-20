'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../lib/auth-context';
import { useI18n } from '../../lib/i18n';
import { bannersFor, type BannerGame, type BannerId } from '../../lib/profile-banners';
import { BannerPreview } from './BannerPreview';
import { BANNER_THUMBS } from './banner-thumbs';

// Fenster „Profil bearbeiten“ (Spielerkopf und Kontoseite). Je Spiel ein Banner;
// gespeichert wird nur, was sich geaendert hat, je Spiel eine Anfrage. Haengt am
// body, nicht im Kopf: dort misst ProfileBanner die Breite der Schrift.
//
// Vorschau und Knoepfe bleiben stehen, nur die Kacheln rollen. In niedrigen
// Fenstern (Handy quer, unter 520 px) bliebe dafuer kein Platz: dort rollt das
// ganze Fenster, die Knoepfe bleiben unten stehen, und die Abstaende sind enger,
// damit die erste Kachelreihe schon beim Oeffnen hineinragt.

type Draft = Partial<Record<BannerGame, BannerId | null>>;
type Failure = null | 'session' | 'relink' | 'generic';

const GAME_LABEL: Record<BannerGame, string> = { tft: 'TFT', lol: 'LoL' };
const BTN = 'h-10 px-5 rounded-md text-sm font-medium disabled:opacity-50';

export default function ProfileEditDialog({ initialGame, iconUrl, onClose, onSaved }: {
  initialGame: BannerGame;
  iconUrl?: string | null;
  onClose: () => void;
  onSaved?: (game: BannerGame, banner: BannerId | null) => void;
}) {
  const { t } = useI18n();
  const { riot, refreshRiot } = useAuth();
  const ref = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [game, setGame] = useState<BannerGame>(initialGame);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // Fokus auf das Fenster statt auf das „X“, sonst steht dort ein Rahmen.
      dialog.focus();
    }
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = before; };
  }, []);

  // Nach showModal() (Reihenfolge der Effekte) und beim Spielwechsel, nicht bei
  // jeder Auswahl — sonst springt die Liste unter der Maus weg.
  useEffect(() => {
    const box = list.current;
    const tile = box?.querySelector<HTMLElement>('label:has(:checked)');
    if (box && tile) box.scrollTop = tile.offsetTop - (box.clientHeight - tile.offsetHeight) / 2;
  }, [game]);

  const link = riot?.link;
  const saved = riot?.banners ?? null;
  const games = (['tft', 'lol'] as const).filter(g => g === initialGame || (g === 'tft' ? link?.tftPath : link?.lolPath));
  const pick = (g: BannerGame) => (g in draft ? draft[g] ?? null : saved?.[g] ?? null);
  const selected = pick(game);
  const changed = games.filter(g => saved && pick(g) !== saved[g]);

  async function save() {
    setBusy(true); setFailure(null);
    try {
      for (const g of changed) {
        const banner = pick(g);
        const res = await fetch('/api/account/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ game: g, banner }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null) as { error?: string } | null;
          setFailure(res.status === 401 ? 'session' : body?.error === 'relink' ? 'relink' : 'generic');
          return;
        }
        onSaved?.(g, banner);
      }
      await refreshRiot();
      ref.current?.close();
    } catch {
      setFailure('generic');
    } finally {
      setBusy(false);
    }
  }

  return createPortal((
    <dialog
      ref={ref}
      tabIndex={-1}
      style={{ outline: 'none' }}
      aria-labelledby="profile-edit-title"
      onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget && !busy) ref.current?.close(); }}
      className="m-auto max-sm:mb-0 w-full max-w-[720px] max-sm:max-w-none max-h-[calc(100dvh-2rem)] overflow-y-auto [@media(min-height:520px)]:overflow-hidden overscroll-contain bg-surface-base text-white border border-border-subtle rounded-lg max-sm:rounded-b-none p-0 backdrop:bg-black/70"
    >
      <div className="@container flex flex-col [@media(min-height:520px)]:max-h-[calc(100dvh-2rem-2px)]">
        <div className="shrink-0 px-4 pt-4 sm:px-6 sm:pt-6 [@media(max-height:519px)]:pt-2!">
          <div className="flex items-center justify-between gap-4 mb-4 [@media(max-height:519px)]:mb-1!">
            <h2 id="profile-edit-title" className="text-lg font-medium">{t('profile.edit')}</h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label={t('profile.close')} className="w-8 h-8 -mr-1 inline-flex items-center justify-center rounded-md text-fg-secondary hover:text-white hover:bg-surface-raised">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19" /></svg>
            </button>
          </div>

          {games.length > 1 && (
            <div className="grid grid-cols-2 gap-1 p-1 mb-4 [@media(max-height:519px)]:mb-2! rounded-md bg-surface-page" role="group">
              {games.map(g => (
                <button key={g} type="button" aria-pressed={g === game} onClick={() => setGame(g)} className={`h-9 rounded text-sm ${g === game ? 'bg-surface-overlay text-white font-medium' : 'text-fg-secondary hover:text-white'}`}>
                  {GAME_LABEL[g]}
                </button>
              ))}
            </div>
          )}

          <BannerPreview game={game} id={selected} name={link?.gameName ?? ''} tag={link?.tagLine ?? ''} iconUrl={game === initialGame ? iconUrl : null} />
        </div>

        {/* Breite aus dem Fenster (cqw) statt aus diesem Kasten: der Rollbalken
            liegt so im Rand, und die Kacheln enden genau unter der Vorschau. */}
        <div key={game} ref={list} className="relative mt-2 [@media(max-height:519px)]:mt-0! px-4 py-2 sm:px-6 scroll-py-2 overflow-x-hidden [scrollbar-width:thin] [@media(min-height:520px)]:min-h-0 [@media(min-height:520px)]:overflow-y-auto [@media(min-height:520px)]:overscroll-contain">
          <fieldset className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 w-[calc(100cqw-2rem)] sm:w-[calc(100cqw-3rem)]" disabled={busy}>
            <legend className="sr-only">{t('profile.banner')}</legend>
            <Tile checked={selected === null} label={t('profile.noBanner')} onPick={() => setDraft(d => ({ ...d, [game]: null }))} className="col-span-full">
              <span className="flex h-11 items-center justify-center bg-surface-raised text-fg-secondary text-sm">{t('profile.noBanner')}</span>
            </Tile>
            {bannersFor(game).map(b => (
              <Tile key={b.id} checked={selected === b.id} label={b.name} onPick={() => setDraft(d => ({ ...d, [game]: b.id }))}>
                <img src={BANNER_THUMBS[b.id]} alt="" width={480} height={200} className="block w-full h-auto" draggable={false} />
              </Tile>
            ))}
          </fieldset>
        </div>

        <div className="shrink-0 sticky bottom-0 border-t border-border-subtle bg-surface-base px-4 py-4 sm:px-6 [@media(max-height:519px)]:py-2!">
          {failure && (
            <div role="alert" className="mb-4 text-sm text-pos-loss-text">
              {failure === 'session' ? t('profile.errSession') : failure === 'relink' ? t('profile.errRelink') : t('auth.err.generic')}{' '}
              {failure === 'session' && <a className="text-white underline" href={`/auth/login?next=${encodeURIComponent('/auth/account?edit=1')}`}>{t('nav.login')}</a>}
              {/* Einfacher Link statt next/link: kein Vorab-Laden der Riot-Anmeldung. */}
              {failure === 'relink' && <a className="text-white underline" href={`/auth/riot/start?mode=link&next=${encodeURIComponent('/auth/account?edit=1')}`}>{t('nav.linkRiot')}</a>}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => ref.current?.close()} disabled={busy} className={`${BTN} border border-border-default text-fg-secondary hover:text-white hover:bg-surface-raised`}>{t('account.cancel')}</button>
            <button type="button" onClick={save} disabled={busy || changed.length === 0} className={`${BTN} bg-brand-fill text-white hover:bg-brand-fill-hover`}>{busy ? '…' : t('profile.save')}</button>
          </div>
        </div>
      </div>
    </dialog>
  ), document.body);
}

// Das Auswahlfeld liegt unsichtbar ueber der ganzen Kachel: so rollt der Browser
// bei den Pfeiltasten die ganze Kachel ins Bild, nicht nur ihren oberen Rand.
function Tile({ checked, label, onPick, className = '', children }: {
  checked: boolean; label: string; onPick: () => void; className?: string; children: React.ReactNode;
}) {
  return (
    <label className={`relative block cursor-pointer overflow-hidden rounded-md ring-1 ring-border-subtle hover:ring-border-default has-checked:ring-2 has-checked:ring-brand has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-white ${className}`}>
      <input type="radio" name="profile-banner" checked={checked} onChange={onPick} aria-label={label} className="absolute inset-0 w-full h-full m-0 opacity-0 cursor-pointer" />
      {children}
      {checked && (
        <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-brand-fill text-white flex items-center justify-center" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 13 4 4L19 7" /></svg>
        </span>
      )}
    </label>
  );
}

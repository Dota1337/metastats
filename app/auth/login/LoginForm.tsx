'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Nav from '../../components/Nav';
import Footer from '../../components/Footer';
import { useI18n } from '../../lib/i18n';
import { getSupabaseBrowser } from '../../lib/supabase-client';
import { safeNext } from '../../lib/safe-next';
import { authErrorKey } from '../../lib/auth-error-keys';
import riotMark from '../../assets/brand/riot-logomark.png';
import loginArt from '../../assets/banners/login-bg.webp';

// Anmelden: Riot ist der grosse erste Knopf (User 20.12.2026), Discord und
// E-Mail stehen darunter. Das E-Mail-Formular klappt auf; es ist von Anfang an
// offen, wenn es ohne Riot geht oder ein Bestaetigungslink aus der Mail
// gescheitert ist — sonst legte „Mit Riot anmelden“ ein zweites Konto an.
// Das Riot-Zeichen steht nur auf diesem Knopf: Riots Regeln erlauben Logos nur,
// wo sie unvermeidbar sind.

const SECONDARY = 'flex items-center justify-center gap-2.5 min-h-11 px-3 py-2 rounded-md border text-sm text-white transition-colors';
const INPUT = 'w-full h-11 bg-surface-raised border border-border-subtle rounded-md px-3 text-sm text-white mt-1';
const LABEL = 'text-fg-muted text-[11px] uppercase tracking-widest';

export default function LoginForm({ riotEnabled, next, errorCode }: {
  riotEnabled: boolean;
  next: string;
  errorCode: string | null;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const redirectTo = safeNext(next);

  const [emailOpen, setEmailOpen] = useState(!riotEnabled || errorCode === 'oauth');
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'err'>('idle');
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const openedByClick = useRef(false);

  useEffect(() => {
    if (emailOpen && openedByClick.current) emailRef.current?.focus();
  }, [emailOpen]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email || !password) return;
    setStatus('sending'); setError(null);
    const supabase = getSupabaseBrowser();
    const result = mode === 'login'
      ? await supabase.auth.signInWithPassword({ email, password })
      : await supabase.auth.signUp({
          email, password,
          options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}` },
        });
    if (result.error) {
      setStatus('err'); setError(result.error.message); return;
    }
    if (mode === 'signup' && !result.data.session) {
      setStatus('sent');
      return;
    }
    router.push(redirectTo);
  }

  async function oauth(provider: 'discord') {
    const supabase = getSupabaseBrowser();
    await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}` },
    });
  }

  const divider = (
    <div className="flex items-center gap-3 my-5 text-fg-faint text-[10px] uppercase tracking-widest">
      <div className="flex-1 h-px bg-surface-overlay" />
      {t('auth.or')}
      <div className="flex-1 h-px bg-surface-overlay" />
    </div>
  );

  const discord = (
    <button type="button" onClick={() => oauth('discord')} className={`${SECONDARY} bg-surface-raised border-border-subtle hover:border-brand-a60`}>
      <DiscordIcon />Discord
    </button>
  );

  const emailForm = (
    <div id="email-login">
      <div className="grid grid-cols-2 gap-1 p-1 mb-4 rounded-md bg-surface-page" role="group">
        {(['login', 'signup'] as const).map(m => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => { setMode(m); setError(null); setStatus('idle'); }}
            className={`min-h-9 px-2 py-1 rounded text-sm ${mode === m ? 'bg-surface-overlay text-white font-medium' : 'text-fg-secondary hover:text-white'}`}
          >{t(m === 'login' ? 'auth.login' : 'auth.signup')}</button>
        ))}
      </div>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label htmlFor="login-email" className={LABEL}>{t('auth.email')}</label>
          <input
            ref={emailRef}
            id="login-email"
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
            autoComplete="email"
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="login-password" className={LABEL}>{t('auth.password')}</label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            minLength={6}
            className={INPUT}
          />
        </div>
        {error && <div role="alert" className="text-pos-loss-text text-sm">{error}</div>}
        {status === 'sent' && <div role="status" className="text-pos-win text-sm">{t('auth.confirmEmail')}</div>}
        <button
          type="submit"
          disabled={status === 'sending'}
          className="w-full min-h-11 px-3 py-2 rounded-md bg-brand-fill text-white text-sm font-medium hover:bg-brand-fill-hover disabled:opacity-50"
        >
          {status === 'sending' ? '…' : mode === 'login' ? t('auth.login') : t('auth.signup')}
        </button>
      </form>
    </div>
  );

  return (
    <main className="min-h-screen bg-surface-page">
      <Nav />
      <div className="relative flex items-center justify-center px-4 py-10 sm:py-16 sm:min-h-[calc(100dvh-7rem)]">
        {/* lazy + hidden: am Handy wird das Bild gar nicht erst geladen. */}
        <div className="hidden sm:block absolute inset-0 overflow-hidden" aria-hidden="true">
          <img src={loginArt.src} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover object-[50%_30%] opacity-50" />
          <div className="login-scrim absolute inset-0" />
        </div>

        <div className="relative w-full max-w-[420px] bg-surface-base border border-border-subtle rounded-lg p-5 sm:p-8 shadow-2xl">
          <div className="text-center mb-6">
            <img src="/brand/icon-192.png" alt="" width={56} height={56} className="w-14 h-14 mx-auto mb-3.5 rounded-xl" />
            <h1 className="text-white text-2xl font-medium">{t('auth.login')}</h1>
          </div>

          {errorCode && (
            <div role="alert" className="mb-5 rounded-md border border-pos-loss-text/40 px-3 py-2.5 text-sm text-pos-loss-text">
              {t(authErrorKey(errorCode))}
              {errorCode === 'already_signed_in' && (
                <> <a href="/auth/account" className="text-white underline whitespace-nowrap">{t('account.title')}</a></>
              )}
            </div>
          )}

          {riotEnabled ? (
            <>
              {/* Einfacher Link statt next/link: Vorab-Laden wuerde im Hintergrund
                  ein Anmelde-Cookie setzen (architect 14.11.2026). Google und
                  Twitch sind in Supabase aus und deshalb nicht hier. */}
              <a
                href={`/auth/riot/start?mode=login&next=${encodeURIComponent(redirectTo)}`}
                className="flex items-center justify-center gap-3 w-full min-h-13 px-4 py-2.5 rounded-md bg-riot-red hover:bg-riot-red-hover text-white text-base font-semibold text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <img src={riotMark.src} alt="" width={riotMark.width} height={riotMark.height} className="h-6 w-auto shrink-0" />
                {t('auth.riotLogin')}
              </a>
              {divider}
              <div className="grid grid-cols-2 gap-2.5">
                {discord}
                <button
                  type="button"
                  aria-expanded={emailOpen}
                  aria-controls="email-login"
                  onClick={() => { openedByClick.current = true; setEmailOpen(o => !o); }}
                  className={`${SECONDARY} ${emailOpen ? 'bg-surface-overlay border-brand' : 'bg-surface-raised border-border-subtle hover:border-brand-a60'}`}
                >
                  <MailIcon />{t('auth.email')}
                </button>
              </div>
              {emailOpen && <div className="mt-5">{emailForm}</div>}
            </>
          ) : (
            <>
              {emailForm}
              {divider}
              <div className="grid">{discord}</div>
            </>
          )}
        </div>
      </div>
      <Footer />
    </main>
  );
}

function DiscordIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="shrink-0">
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
    </svg>
  );
}

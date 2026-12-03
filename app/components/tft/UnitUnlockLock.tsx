'use client';
// Riots Schloss-Symbol oben rechts auf dem Bild einer Unlock-Unit (Set 19).
// Liegt absolut im Bildbehaelter (der braucht `relative`), verschiebt nichts,
// faengt keine Klicks ab (Builder/Explorer ziehen ungestoert). Groesse relativ
// zur Kachel. Regel: showUnlockLock (tft-cdragon.ts), Schalter
// NEXT_PUBLIC_TFT_UNLOCK_LOCK=0.
import { useI18n } from '../../lib/i18n';
import { showUnlockLock, TFT_UNLOCK_ICON, type TftAssetsBundle } from '../../lib/tft-cdragon';

export default function UnitUnlockLock({ assets, id, className = 'top-0 right-0 w-[42%]' }: {
  assets: TftAssetsBundle | null | undefined;
  id: string | null | undefined;
  /** Lage und Groesse; Standard oben rechts, 42 % der Kachel. */
  className?: string;
}) {
  if (!showUnlockLock(assets, id)) return null;
  return <UnlockBadge className={className} />;
}

/** Das Schloss-Bild selbst (ohne Pruefung) — fuer Bausteine, die nur „ist Unlock-Unit“ kennen (OptIcon). */
export function UnlockBadge({ className = 'top-0 right-0 w-[42%]' }: { className?: string }) {
  const { t } = useI18n();
  return (
    <img
      src={TFT_UNLOCK_ICON}
      alt={t('tft.unlocks.badge')}
      draggable={false}
      className={`absolute z-[1] min-w-[10px] max-w-[22px] aspect-square pointer-events-none select-none drop-shadow ${className}`}
    />
  );
}

/**
 * Huelle fuer ein nacktes Unit-<img> ohne eigenen Bildbehaelter: legt das
 * Schloss darueber. Nur fuer Unlock-Units — alle anderen Kacheln bleiben
 * unveraendert (kein zusaetzliches Element).
 */
export function UnitLockFrame({ assets, id, className = '', children }: {
  assets: TftAssetsBundle | null | undefined;
  id: string | null | undefined;
  /** Klassen der Huelle, z. B. Abstaende, die vorher am <img> standen. */
  className?: string;
  children: React.ReactNode;
}) {
  if (!showUnlockLock(assets, id)) return <>{children}</>;
  return (
    <span className={`relative inline-flex shrink-0 ${className}`}>
      {children}
      <UnitUnlockLock assets={assets} id={id} />
    </span>
  );
}

'use client';
// Bild des Helden-Augments oben rechts auf der Kachel der Helden-Unit, wie bei
// MetaTFT (User 06.12.2026). Regel: heroBadgeAugment (tft-hero-augments.ts).
// Liegt absolut im Bildbehaelter (der braucht `relative`), verschiebt nichts.
// Keine Helden-Unit ist eine Unlock-Unit — die Ecke teilt es nie mit dem
// Schloss (UnitUnlockLock). Beim Drueberfahren die Augment-Infokarte.
// Schalter NEXT_PUBLIC_TFT_HERO_BADGE=0.
import { useI18n } from '../../lib/i18n';
import { tftAugmentLocalised, tftIconUrl, type TftAssetsBundle } from '../../lib/tft-cdragon';
import { heroBadgeAugment, type HeroBadgeUnit } from '../../lib/tft-hero-augments';
import { tipAttrs } from '../../lib/tft-tip';

export default function UnitHeroBadge({ assets, unit, items, className = 'top-0 right-0 w-[50%]' }: {
  assets: TftAssetsBundle | null | undefined;
  unit: HeroBadgeUnit | null | undefined;
  /** Die unter der Kachel gezeigten Items (Kennungen). */
  items: readonly string[];
  /** Lage und Groesse; Standard oben rechts, halbe Kachel, hoechstens 22 px. */
  className?: string;
}) {
  const { lang } = useI18n();
  if (process.env.NEXT_PUBLIC_TFT_HERO_BADGE === '0' || !assets) return null;
  const id = heroBadgeAugment(assets, unit, items);
  const aug = id ? assets.augments[id] : null;
  const src = aug ? tftIconUrl(assets, aug.icon) : null;
  if (!id || !aug || !src) return null;
  const name = tftAugmentLocalised(aug, lang).name;
  return (
    <img
      src={src}
      alt={name}
      draggable={false}
      {...tipAttrs('augment', id, { set: assets.set, title: name })}
      className={`absolute z-[1] min-w-[10px] max-w-[22px] aspect-square select-none drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)] ${className}`}
    />
  );
}

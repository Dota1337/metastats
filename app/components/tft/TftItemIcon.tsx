'use client';
import { useI18n } from '../../lib/i18n';
import { tftIconUrl, tftLabel, type TftAssetsBundle } from '../../lib/tft-cdragon';
import { tipAttrs } from '../../lib/tft-tip';

// Reines Item-Bild ohne eigenen Link — fuer Stellen, die schon in einem Link
// stecken (z. B. die Zeilen der Champion-Liste, die komplett auf die
// Detailseite verlinken; ein <a> im <a> waere ungueltiges HTML).
// Hover-Titel = Item-Name aus dem Bundle, ausser der Aufrufer gibt einen eigenen.
export default function TftItemIcon({
  apiName,
  assets,
  className = 'w-6 h-6',
  title: titleOverride,
  tip = true,
  note,
}: {
  apiName: string;
  assets: TftAssetsBundle | null;
  className?: string;
  title?: string;
  /** false: keine Infokarte, nur Browser-Titel (Filter-Chips). */
  tip?: boolean;
  /** Werte-Zeile unten in der Infokarte (sonst nur im Browser-Titel). */
  note?: string | null;
}) {
  const { lang } = useI18n();
  const item = assets?.items[apiName];
  const url = tftIconUrl(assets, item?.icon);
  const title = titleOverride || tftLabel(item, lang) || apiName;
  const hover = tip ? tipAttrs('item', apiName, { title, note }) : { title };
  if (!url) {
    return (
      <span
        className={`${className} rounded bg-surface-overlay flex items-center justify-center text-[7px] text-fg-muted text-center leading-none overflow-hidden`}
        {...hover}
      >
        {apiName.replace(/^(?:TFT\d*|Set\d+|DA)_(?:\d+_)?(?:Item_)?/, '').slice(0, 6)}
      </span>
    );
  }
  return <img src={url} alt={title} {...hover} className={`${className} rounded`} loading="lazy" />;
}

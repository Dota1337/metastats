// Kacheln der Banner-Auswahl. Eigene Datei, damit sie nur mit dem Fenster
// geladen werden (ProfileEditDialog), nicht mit jeder Spielerseite.
import type { BannerId } from '../../lib/profile-banners';
import lolAurelionSol from '../../assets/banners/lol-aurelion-sol-t.webp';
import lolAshe from '../../assets/banners/lol-ashe-t.webp';
import lolViego from '../../assets/banners/lol-viego-t.webp';
import lolAatrox from '../../assets/banners/lol-aatrox-t.webp';
import lolAzir from '../../assets/banners/lol-azir-t.webp';
import lolYone from '../../assets/banners/lol-yone-t.webp';
import lolThresh from '../../assets/banners/lol-thresh-t.webp';
import lolJinx from '../../assets/banners/lol-jinx-t.webp';
import tftNunu from '../../assets/banners/tft-nunu-t.webp';
import tftKarma from '../../assets/banners/tft-karma-t.webp';
import tftShen from '../../assets/banners/tft-shen-t.webp';
import tftZed from '../../assets/banners/tft-zed-t.webp';
import tftZoe from '../../assets/banners/tft-zoe-t.webp';
import tftEkko from '../../assets/banners/tft-ekko-t.webp';
import tftTahmKench from '../../assets/banners/tft-tahm-kench-t.webp';
import tftAmumu from '../../assets/banners/tft-amumu-t.webp';

export const BANNER_THUMBS: Record<BannerId, string> = {
  'lol-aurelion-sol': lolAurelionSol.src,
  'lol-ashe': lolAshe.src,
  'lol-viego': lolViego.src,
  'lol-aatrox': lolAatrox.src,
  'lol-azir': lolAzir.src,
  'lol-yone': lolYone.src,
  'lol-thresh': lolThresh.src,
  'lol-jinx': lolJinx.src,
  'tft-nunu': tftNunu.src,
  'tft-karma': tftKarma.src,
  'tft-shen': tftShen.src,
  'tft-zed': tftZed.src,
  'tft-zoe': tftZoe.src,
  'tft-ekko': tftEkko.src,
  'tft-tahm-kench': tftTahmKench.src,
  'tft-amumu': tftAmumu.src,
};

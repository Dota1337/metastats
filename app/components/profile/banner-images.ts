// Bilder der Banner im Spielerkopf. Statische Importe, damit sie dauerhaft im
// Browser bleiben (public/ fragt bei jedem Besuch nach). Getrennt von der Liste
// in app/lib/profile-banners.ts: Routen und Tests brauchen keine Bilder.
// Record<BannerId, …>: fehlt ein Bild, meldet es tsc.
import type { BannerId } from '../../lib/profile-banners';
import lolAurelionSolW from '../../assets/banners/lol-aurelion-sol-w.webp';
import lolAurelionSolM from '../../assets/banners/lol-aurelion-sol-m.webp';
import lolAsheW from '../../assets/banners/lol-ashe-w.webp';
import lolAsheM from '../../assets/banners/lol-ashe-m.webp';
import lolViegoW from '../../assets/banners/lol-viego-w.webp';
import lolViegoM from '../../assets/banners/lol-viego-m.webp';
import lolAatroxW from '../../assets/banners/lol-aatrox-w.webp';
import lolAatroxM from '../../assets/banners/lol-aatrox-m.webp';
import lolAzirW from '../../assets/banners/lol-azir-w.webp';
import lolAzirM from '../../assets/banners/lol-azir-m.webp';
import lolYoneW from '../../assets/banners/lol-yone-w.webp';
import lolYoneM from '../../assets/banners/lol-yone-m.webp';
import lolThreshW from '../../assets/banners/lol-thresh-w.webp';
import lolThreshM from '../../assets/banners/lol-thresh-m.webp';
import lolJinxW from '../../assets/banners/lol-jinx-w.webp';
import lolJinxM from '../../assets/banners/lol-jinx-m.webp';
import tftNunuW from '../../assets/banners/tft-nunu-w.webp';
import tftNunuM from '../../assets/banners/tft-nunu-m.webp';
import tftKarmaW from '../../assets/banners/tft-karma-w.webp';
import tftKarmaM from '../../assets/banners/tft-karma-m.webp';
import tftShenW from '../../assets/banners/tft-shen-w.webp';
import tftShenM from '../../assets/banners/tft-shen-m.webp';
import tftZedW from '../../assets/banners/tft-zed-w.webp';
import tftZedM from '../../assets/banners/tft-zed-m.webp';
import tftZoeW from '../../assets/banners/tft-zoe-w.webp';
import tftZoeM from '../../assets/banners/tft-zoe-m.webp';
import tftEkkoW from '../../assets/banners/tft-ekko-w.webp';
import tftEkkoM from '../../assets/banners/tft-ekko-m.webp';
import tftTahmKenchW from '../../assets/banners/tft-tahm-kench-w.webp';
import tftTahmKenchM from '../../assets/banners/tft-tahm-kench-m.webp';
import tftAmumuW from '../../assets/banners/tft-amumu-w.webp';
import tftAmumuM from '../../assets/banners/tft-amumu-m.webp';

/** wide ab 640 px Fensterbreite, mobile darunter (eigener Zuschnitt). */
export const BANNER_IMAGES: Record<BannerId, { wide: string; mobile: string }> = {
  'lol-aurelion-sol': { wide: lolAurelionSolW.src, mobile: lolAurelionSolM.src },
  'lol-ashe': { wide: lolAsheW.src, mobile: lolAsheM.src },
  'lol-viego': { wide: lolViegoW.src, mobile: lolViegoM.src },
  'lol-aatrox': { wide: lolAatroxW.src, mobile: lolAatroxM.src },
  'lol-azir': { wide: lolAzirW.src, mobile: lolAzirM.src },
  'lol-yone': { wide: lolYoneW.src, mobile: lolYoneM.src },
  'lol-thresh': { wide: lolThreshW.src, mobile: lolThreshM.src },
  'lol-jinx': { wide: lolJinxW.src, mobile: lolJinxM.src },
  'tft-nunu': { wide: tftNunuW.src, mobile: tftNunuM.src },
  'tft-karma': { wide: tftKarmaW.src, mobile: tftKarmaM.src },
  'tft-shen': { wide: tftShenW.src, mobile: tftShenM.src },
  'tft-zed': { wide: tftZedW.src, mobile: tftZedM.src },
  'tft-zoe': { wide: tftZoeW.src, mobile: tftZoeM.src },
  'tft-ekko': { wide: tftEkkoW.src, mobile: tftEkkoM.src },
  'tft-tahm-kench': { wide: tftTahmKenchW.src, mobile: tftTahmKenchM.src },
  'tft-amumu': { wide: tftAmumuW.src, mobile: tftAmumuM.src },
};

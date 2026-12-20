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
import lolGarenW from '../../assets/banners/lol-garen-w.webp';
import lolGarenM from '../../assets/banners/lol-garen-m.webp';
import lolOrnnW from '../../assets/banners/lol-ornn-w.webp';
import lolOrnnM from '../../assets/banners/lol-ornn-m.webp';
import lolLeeSinW from '../../assets/banners/lol-lee-sin-w.webp';
import lolLeeSinM from '../../assets/banners/lol-lee-sin-m.webp';
import lolKindredW from '../../assets/banners/lol-kindred-w.webp';
import lolKindredM from '../../assets/banners/lol-kindred-m.webp';
import lolLuxW from '../../assets/banners/lol-lux-w.webp';
import lolLuxM from '../../assets/banners/lol-lux-m.webp';
import lolKatarinaW from '../../assets/banners/lol-katarina-w.webp';
import lolKatarinaM from '../../assets/banners/lol-katarina-m.webp';
import lolKaisaW from '../../assets/banners/lol-kaisa-w.webp';
import lolKaisaM from '../../assets/banners/lol-kaisa-m.webp';
import lolEzrealW from '../../assets/banners/lol-ezreal-w.webp';
import lolEzrealM from '../../assets/banners/lol-ezreal-m.webp';
import lolPykeW from '../../assets/banners/lol-pyke-w.webp';
import lolPykeM from '../../assets/banners/lol-pyke-m.webp';
import lolSennaW from '../../assets/banners/lol-senna-w.webp';
import lolSennaM from '../../assets/banners/lol-senna-m.webp';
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
import tftAhriW from '../../assets/banners/tft-ahri-w.webp';
import tftAhriM from '../../assets/banners/tft-ahri-m.webp';
import tftAkaliW from '../../assets/banners/tft-akali-w.webp';
import tftAkaliM from '../../assets/banners/tft-akali-m.webp';
import tftSonaW from '../../assets/banners/tft-sona-w.webp';
import tftSonaM from '../../assets/banners/tft-sona-m.webp';
import tftKarthusW from '../../assets/banners/tft-karthus-w.webp';
import tftKarthusM from '../../assets/banners/tft-karthus-m.webp';
import tftSettW from '../../assets/banners/tft-sett-w.webp';
import tftSettM from '../../assets/banners/tft-sett-m.webp';
import tftYasuoW from '../../assets/banners/tft-yasuo-w.webp';
import tftYasuoM from '../../assets/banners/tft-yasuo-m.webp';
import tftTwistedFateW from '../../assets/banners/tft-twisted-fate-w.webp';
import tftTwistedFateM from '../../assets/banners/tft-twisted-fate-m.webp';
import tftTeemoW from '../../assets/banners/tft-teemo-w.webp';
import tftTeemoM from '../../assets/banners/tft-teemo-m.webp';
import tftJhinW from '../../assets/banners/tft-jhin-w.webp';
import tftJhinM from '../../assets/banners/tft-jhin-m.webp';
import tftKayleW from '../../assets/banners/tft-kayle-w.webp';
import tftKayleM from '../../assets/banners/tft-kayle-m.webp';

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
  'lol-garen': { wide: lolGarenW.src, mobile: lolGarenM.src },
  'lol-ornn': { wide: lolOrnnW.src, mobile: lolOrnnM.src },
  'lol-lee-sin': { wide: lolLeeSinW.src, mobile: lolLeeSinM.src },
  'lol-kindred': { wide: lolKindredW.src, mobile: lolKindredM.src },
  'lol-lux': { wide: lolLuxW.src, mobile: lolLuxM.src },
  'lol-katarina': { wide: lolKatarinaW.src, mobile: lolKatarinaM.src },
  'lol-kaisa': { wide: lolKaisaW.src, mobile: lolKaisaM.src },
  'lol-ezreal': { wide: lolEzrealW.src, mobile: lolEzrealM.src },
  'lol-pyke': { wide: lolPykeW.src, mobile: lolPykeM.src },
  'lol-senna': { wide: lolSennaW.src, mobile: lolSennaM.src },
  'tft-nunu': { wide: tftNunuW.src, mobile: tftNunuM.src },
  'tft-karma': { wide: tftKarmaW.src, mobile: tftKarmaM.src },
  'tft-shen': { wide: tftShenW.src, mobile: tftShenM.src },
  'tft-zed': { wide: tftZedW.src, mobile: tftZedM.src },
  'tft-zoe': { wide: tftZoeW.src, mobile: tftZoeM.src },
  'tft-ekko': { wide: tftEkkoW.src, mobile: tftEkkoM.src },
  'tft-tahm-kench': { wide: tftTahmKenchW.src, mobile: tftTahmKenchM.src },
  'tft-amumu': { wide: tftAmumuW.src, mobile: tftAmumuM.src },
  'tft-ahri': { wide: tftAhriW.src, mobile: tftAhriM.src },
  'tft-akali': { wide: tftAkaliW.src, mobile: tftAkaliM.src },
  'tft-sona': { wide: tftSonaW.src, mobile: tftSonaM.src },
  'tft-karthus': { wide: tftKarthusW.src, mobile: tftKarthusM.src },
  'tft-sett': { wide: tftSettW.src, mobile: tftSettM.src },
  'tft-yasuo': { wide: tftYasuoW.src, mobile: tftYasuoM.src },
  'tft-twisted-fate': { wide: tftTwistedFateW.src, mobile: tftTwistedFateM.src },
  'tft-teemo': { wide: tftTeemoW.src, mobile: tftTeemoM.src },
  'tft-jhin': { wide: tftJhinW.src, mobile: tftJhinM.src },
  'tft-kayle': { wide: tftKayleW.src, mobile: tftKayleM.src },
};

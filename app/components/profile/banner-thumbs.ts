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
import lolGaren from '../../assets/banners/lol-garen-t.webp';
import lolOrnn from '../../assets/banners/lol-ornn-t.webp';
import lolLeeSin from '../../assets/banners/lol-lee-sin-t.webp';
import lolKindred from '../../assets/banners/lol-kindred-t.webp';
import lolLux from '../../assets/banners/lol-lux-t.webp';
import lolKatarina from '../../assets/banners/lol-katarina-t.webp';
import lolKaisa from '../../assets/banners/lol-kaisa-t.webp';
import lolEzreal from '../../assets/banners/lol-ezreal-t.webp';
import lolPyke from '../../assets/banners/lol-pyke-t.webp';
import lolSenna from '../../assets/banners/lol-senna-t.webp';
import tftNunu from '../../assets/banners/tft-nunu-t.webp';
import tftKarma from '../../assets/banners/tft-karma-t.webp';
import tftShen from '../../assets/banners/tft-shen-t.webp';
import tftZed from '../../assets/banners/tft-zed-t.webp';
import tftZoe from '../../assets/banners/tft-zoe-t.webp';
import tftEkko from '../../assets/banners/tft-ekko-t.webp';
import tftTahmKench from '../../assets/banners/tft-tahm-kench-t.webp';
import tftAmumu from '../../assets/banners/tft-amumu-t.webp';
import tftAhri from '../../assets/banners/tft-ahri-t.webp';
import tftAkali from '../../assets/banners/tft-akali-t.webp';
import tftSona from '../../assets/banners/tft-sona-t.webp';
import tftKarthus from '../../assets/banners/tft-karthus-t.webp';
import tftSett from '../../assets/banners/tft-sett-t.webp';
import tftYasuo from '../../assets/banners/tft-yasuo-t.webp';
import tftTwistedFate from '../../assets/banners/tft-twisted-fate-t.webp';
import tftTeemo from '../../assets/banners/tft-teemo-t.webp';
import tftJhin from '../../assets/banners/tft-jhin-t.webp';
import tftKayle from '../../assets/banners/tft-kayle-t.webp';

export const BANNER_THUMBS: Record<BannerId, string> = {
  'lol-aurelion-sol': lolAurelionSol.src,
  'lol-ashe': lolAshe.src,
  'lol-viego': lolViego.src,
  'lol-aatrox': lolAatrox.src,
  'lol-azir': lolAzir.src,
  'lol-yone': lolYone.src,
  'lol-thresh': lolThresh.src,
  'lol-jinx': lolJinx.src,
  'lol-garen': lolGaren.src,
  'lol-ornn': lolOrnn.src,
  'lol-lee-sin': lolLeeSin.src,
  'lol-kindred': lolKindred.src,
  'lol-lux': lolLux.src,
  'lol-katarina': lolKatarina.src,
  'lol-kaisa': lolKaisa.src,
  'lol-ezreal': lolEzreal.src,
  'lol-pyke': lolPyke.src,
  'lol-senna': lolSenna.src,
  'tft-nunu': tftNunu.src,
  'tft-karma': tftKarma.src,
  'tft-shen': tftShen.src,
  'tft-zed': tftZed.src,
  'tft-zoe': tftZoe.src,
  'tft-ekko': tftEkko.src,
  'tft-tahm-kench': tftTahmKench.src,
  'tft-amumu': tftAmumu.src,
  'tft-ahri': tftAhri.src,
  'tft-akali': tftAkali.src,
  'tft-sona': tftSona.src,
  'tft-karthus': tftKarthus.src,
  'tft-sett': tftSett.src,
  'tft-yasuo': tftYasuo.src,
  'tft-twisted-fate': tftTwistedFate.src,
  'tft-teemo': tftTeemo.src,
  'tft-jhin': tftJhin.src,
  'tft-kayle': tftKayle.src,
};

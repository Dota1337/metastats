// Gemeinsamer Start jedes sichtbaren Fensters: Sprache setzen und bei
// Sprachwechsel neu zeichnen.
import { read, subscribe, patchSettings } from './store.ts';
import { resolveLang, setLang, lang } from './i18n.ts';

export async function boot(render: () => void): Promise<void> {
  // Umstellung auf 0.9, einmal: die Gegner-Markierung sitzt jetzt auf Riots
  // Spielerliste — wer das alte, falsch platzierte Overlay ausgeschaltet hatte,
  // bekommt sie einmal wieder. Hier und nicht im Hintergrundfenster: das
  // schreibt ms.settings nie.
  if (!read('ms.settings').v09) patchSettings({ opponent: true, v09: true });
  setLang(await resolveLang(read('ms.settings').lang));
  render();
  subscribe(['ms.settings'], async () => {
    const next = await resolveLang(read('ms.settings').lang);
    if (next !== lang()) {
      setLang(next);
      render();
    }
  });
}

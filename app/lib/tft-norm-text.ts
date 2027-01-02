// Namen vergleichbar machen — Explorer, What to build, Item-Suche der Unit-Seite.
/** Kleinschreibung, ohne Akzente, Apostrophe und Punkte — „Kog'Maw" = „kogmaw". */
export const normText = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae') // Franzoesisch: „Cœur“ = „coeur“
  .replace(/['’`.\-]/g, '').replace(/\s+/g, ' ').trim();

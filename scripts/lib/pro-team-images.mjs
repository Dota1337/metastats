/**
 * Kaderbilder und Teamlogos in public/pro-teams.json ueber die Wochenlaeufe
 * behalten (Plan „Kaderbilder + Teamlogos im Wochenlauf", 10.12.2026).
 *
 * Der Crawl baut Kader frisch aus Leaguepedia; dort steht je Spieler nur ein
 * Dateiname (`Faker 2024.png`), keine Adresse — die Seite zeigte dafuer „?".
 * Echte Adressen kommen erst aus enrich-roster-images.mjs. Ohne Uebernahme
 * verlor jeder Crawl die Bilder der frisch gebauten Kader wieder.
 *
 * carryRosterImages: echte Adresse bleibt; fehlt sie (null oder nur
 * Dateiname), die Adresse desselben Mitglieds (Name, ohne Gross/Klein) aus dem
 * alten Kader des Teams, sonst null — dann fuellt der Anreicherungs-Schritt.
 */

export const isImageUrl = v => typeof v === 'string' && /^https?:\/\//i.test(v);

/**
 * Grauer Ersatzkopf von lolesports (`players/default-headshot.png`,
 * `players/silhouette.png`): eine Adresse, aber kein Foto. Gemessen 10.12.2026:
 * 38 von 325 Bildern live, die Anreicherung haette 31 weitere geschrieben.
 * Die Anreicherung schreibt keinen neuen und ersetzt einen vorhandenen durch
 * ein echtes Foto, sobald eines gefunden wird.
 */
export const isPlaceholderImage = v =>
  isImageUrl(v) && /\/players\/(?:default-headshot|silhouette)\.png(?:[?#]|$)/i.test(v);

/** Echtes Foto: Adresse und kein Ersatzkopf. */
export const isRealImage = v => isImageUrl(v) && !isPlaceholderImage(v);

const memberKey = name => String(name ?? '').trim().toLowerCase();

export function carryRosterImages(roster, oldRoster) {
  const old = new Map();
  for (const m of oldRoster || []) {
    const k = memberKey(m?.name);
    if (k && isImageUrl(m.image) && !old.has(k)) old.set(k, m.image);
  }
  return (roster || []).map(m => {
    if (isImageUrl(m.image)) return m;
    const image = old.get(memberKey(m.name)) ?? null;
    return m.image === image ? m : { ...m, image };
  });
}

/** Kennzahlen fuer das Gatter im Wochenlauf und fuer Protokolle. */
export function proTeamsCounts(data) {
  const teams = Array.isArray(data?.teams) ? data.teams : [];
  let members = 0, images = 0, placeholders = 0, bareImages = 0;
  for (const t of teams) {
    for (const m of t.roster || []) {
      members++;
      if (isImageUrl(m.image)) { images++; if (isPlaceholderImage(m.image)) placeholders++; }
      else if (typeof m.image === 'string' && m.image.trim()) bareImages++;
    }
  }
  return {
    teams: teams.length,
    logos: teams.filter(t => isImageUrl(t.logo)).length,
    members,
    images,
    placeholders,
    bareImages,
  };
}

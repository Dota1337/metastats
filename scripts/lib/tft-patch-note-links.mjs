// Verlinkung der Patch-Notes-Eintraege auf die Detailseiten (Units, Traits, Items,
// Augments). Riot schreibt nur Anzeigenamen; die Kennung kommt aus dem Bundle des
// laufenden Sets (public/tft-assets.json).
//
// Regeln (User-Entscheid 16.12.2026: „eindeutige verlinken, mehrdeutige ohne Link“):
//   • Gesucht wird nur in der Art, die der Abschnitt nennt (TRAITS → Traits …).
//     Nennt er keine, gibt es keinen Link: „Superstar“ unter „Opening Encounters“
//     ist ein Encounter, im Bundle aber ein Trait (gemessen 19.1/19.2, 16.12.2026);
//     „Ionic Spark“ ist Trait UND Item.
//   • Exakter Namensvergleich, nie ungefaehr. Mehrdeutig → kein Link.
//   • Units ohne Doppelkennung (aliasOf), Items und Augments nur die aktiven.
//   • Zwei Kennungen, von denen eine die andere plus Zusatz ist (DA_Shyvana19 und
//     DA_Shyvana19_Dragon), meinen dieselbe Unit — die kuerzere gilt.
//   • Riots Klammer-Zusatz („Akali (K/DA)“) waehlt unter mehreren Units die mit
//     diesem Trait.

const KINDS = ['unit', 'trait', 'item', 'augment'];

const KIND_WORDS = [
  ['trait', /\bTRAITS?\b/i],
  ['unit', /\b(CHAMPIONS?|UNITS?)\b/i],
  ['augment', /\bAUGMENTS?\b/i],
  ['item', /\b(ITEMS?|ARTIFACTS?|EMBLEMS?)\b/i],
];

/** Art eines Abschnitts: der hinterste Teil der Ueberschrift, der genau eine Art nennt. */
export function kindOfCategory(category) {
  const parts = String(category ?? '').split('·').map(s => s.trim()).reverse();
  for (const part of parts) {
    const hits = KIND_WORDS.filter(([, re]) => re.test(part)).map(([k]) => k);
    if (hits.length === 1) return hits[0];
  }
  return null;
}

/** Vergleichsschluessel: klein, ohne Klammer-Zusatz, nur Buchstaben und Ziffern. */
export const linkKey = s => String(s ?? '').replace(/\(.*?\)/g, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');

function add(map, key, id) {
  if (!key) return;
  (map.get(key) ?? map.set(key, []).get(key)).push(id);
}

/** Namensverzeichnis je Art aus dem Bundle. */
export function buildLinkIndex(bundle) {
  const idx = { unit: new Map(), trait: new Map(), item: new Map(), augment: new Map(), unitTraits: new Map() };
  for (const [id, u] of Object.entries(bundle?.champions ?? {})) {
    if (!u || u.aliasOf) continue;
    add(idx.unit, linkKey(u.name), id);
    idx.unitTraits.set(id, (u.traits ?? []).map(linkKey));
  }
  for (const [id, t] of Object.entries(bundle?.traits ?? {})) add(idx.trait, linkKey(t?.name), id);
  for (const id of bundle?.active?.items ?? []) add(idx.item, linkKey(bundle.items?.[id]?.name), id);
  for (const id of bundle?.active?.augments ?? []) add(idx.augment, linkKey(bundle.augments?.[id]?.name), id);
  return idx;
}

function narrow(ids, kind, name, idx) {
  let list = [...new Set(ids)];
  if (list.length > 1) {
    const base = list.find(a => list.every(b => b === a || b.startsWith(`${a}_`)));
    if (base) list = [base];
  }
  if (list.length > 1 && kind === 'unit') {
    const hint = /\(([^)]+)\)/.exec(name)?.[1];
    if (hint) {
      const want = linkKey(hint);
      const hit = list.filter(id => (idx.unitTraits.get(id) ?? []).includes(want));
      if (hit.length === 1) list = hit;
    }
  }
  return list.length === 1 ? list[0] : null;
}

/** { apiName, kind } fuer einen Anzeigenamen in einem Abschnitt der Art `kind`, sonst null. */
export function resolveEntity(name, kind, idx) {
  const key = linkKey(name);
  if (!key || !KINDS.includes(kind)) return null;
  const id = narrow(idx[kind].get(key) ?? [], kind, name, idx);
  return id ? { apiName: id, kind } : null;
}

/** Setzt apiName/kind je Eintrag; Eintraege ohne eindeutigen Treffer bekommen apiName null. */
export function linkSections(sections, idx) {
  return sections.map(sec => {
    const kind = kindOfCategory(sec.category);
    return {
      ...sec,
      entries: sec.entries.map(e => {
        const hit = e.displayName ? resolveEntity(e.displayName, kind, idx) : null;
        return hit ? { apiName: hit.apiName, kind: hit.kind, displayName: e.displayName, change: e.change }
          : { apiName: null, displayName: e.displayName, change: e.change };
      }),
    };
  });
}

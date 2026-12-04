// Abgleich der Trait-Stufen des Bundles gegen Riots Spiele (04.12.2026).
//
// Riot schreibt je Brett und Synergie die Stufe (tier_current), die Farbe
// (style) und die Unit-Zahl (num_units). Das Bundle muss dazu passen, sonst
// zeigen Comp-Karten, Trait-Seiten und Explorer falsche Stufen (Set 19:
// MetaTFT lieferte Heartsteel/Pentakill/True Damage mit fehlenden Stufen).
// Gerechnet im naechtlichen Explorer-Bau auf den Brettern des neuesten Patches
// (ohne Patch-Randtage), ohne Mindestzahl: Riot ist je Brett eindeutig, schon
// ein Brett heisst, das Bundle stimmt nicht.
//
// Ergebnis in status.json `traitAxis`; Vertrag explorer/trait-stufen
// (infra/contracts.json) verlangt `traitAxis.alarms` leer. Absichtlich NICHT
// in `alarms` (sonst wird explorer/datei-frische rot, obwohl die Datei gut ist).

// Riot-Farbe → Bundle-Farbe, gleich dem Vertrag tft/trait-style-axis `expected`
// (Test haelt beide gleich): Bronze, Silber, Einzigartig, Gold, Prismatisch.
export const RIOT_TO_BUNDLE_STYLE = { 1: 1, 2: 3, 3: 4, 4: 5, 5: 6 };

const STYLE_NAME = { 1: 'Bronze', 3: 'Silber', 4: 'Einzigartig', 5: 'Gold', 6: 'Prismatisch' };
const MAX_ALARMS = 10;

/** Zeilen (trait, lvl, style, boards, min_n) des neuesten Patches; `nb`, `b0`
 *  wie im Bau. Randtage (patch_edge) zaehlen nicht: dort mischen sich Patches. */
export const traitAxisSql = `
  WITH np AS (SELECT patch FROM nb WHERE patch IS NOT NULL AND NOT patch_edge ORDER BY day DESC LIMIT 1),
  t AS (SELECT bid, x.name AS trait, x.tier_current AS lvl, x.style AS style, x.num_units AS n
        FROM (SELECT bid, unnest(tl) AS x FROM b0))
  SELECT t.trait, t.lvl::INTEGER AS lvl, t.style::INTEGER AS style, count(*)::BIGINT AS boards,
    min(t.n)::INTEGER AS min_n, (SELECT patch FROM np) AS patch
  FROM t JOIN nb USING (bid)
  WHERE nb.patch = (SELECT patch FROM np) AND NOT nb.patch_edge AND t.lvl > 0 AND t.n > 0
  GROUP BY ALL ORDER BY 1, 2, 3`;

/**
 * Prueft je (Synergie, Stufe, Riot-Farbe): (a) Stufe im Bundle vorhanden,
 * (b) keine Unit-Zahl unter der Bundle-Schwelle, (c) Farbe wie im Bundle.
 * `traits` = bundle.traits. Synergien ohne Bundle-Eintrag zaehlen nur mit
 * (Aliase, Spielmodus-Synergien), Synergien ohne Stufen werden uebersprungen.
 */
export function evaluateTraitAxis(rows, traits, { expected = RIOT_TO_BUNDLE_STYLE } = {}) {
  const issues = [];
  let checked = 0;
  let unknownTraits = 0;
  let patch = null;
  for (const r of rows || []) {
    const n = Number(r.boards) || 0;
    patch ??= r.patch ?? null;
    const tr = traits?.[r.trait];
    if (!tr) { unknownTraits += n; continue; }
    const tiers = Array.isArray(tr.tiers) ? tr.tiers : [];
    if (!tiers.length) continue;
    checked += n;
    const t = tiers[r.lvl - 1];
    if (!t) { issues.push({ n, text: `${r.trait} Stufe ${r.lvl}: fehlt im Bundle (${tiers.length} Stufen)` }); continue; }
    if (Number.isFinite(r.min_n) && r.min_n < t.minUnits) {
      issues.push({ n, text: `${r.trait} Stufe ${r.lvl}: Riot ab ${r.min_n} Units, Bundle ab ${t.minUnits}` });
    }
    const want = expected[String(r.style)];
    if (want == null || want !== t.style) {
      issues.push({
        n,
        text: `${r.trait} Stufe ${r.lvl}: Riot ${STYLE_NAME[want] ?? `Farbe ${r.style}`}, Bundle ${STYLE_NAME[t.style] ?? `Farbe ${t.style}`}`,
      });
    }
  }
  // Je Meldung die Brettzahl; gleiche Meldung aus mehreren Zeilen zusammen.
  const merged = new Map();
  for (const i of issues) merged.set(i.text, (merged.get(i.text) ?? 0) + i.n);
  const list = [...merged].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([text, n]) => `${text} (${n} Bretter)`);
  const alarms = list.length > MAX_ALARMS
    ? [...list.slice(0, MAX_ALARMS), `… und ${list.length - MAX_ALARMS} weitere`]
    : list;
  return { patch, checked, unknownTraits, alarms };
}

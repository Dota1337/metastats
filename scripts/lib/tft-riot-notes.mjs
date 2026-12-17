// Aenderungszeilen aus Riots Patch-Notes (richText-HTML der Notes-Seite).
//
// Riot schreibt jede Aenderung als verschachtelte Liste:
//   <li><strong>Riftbeast (7)</strong><ul><li>AD/AP: 6% <span>⇒ </span>5%</li></ul></li>
// Daraus wird { entity, label, old, new }. Massstab fuer alle Zahlen-Korrekturen
// (tft-value-corrections.mjs), weil nur diese Seite den Mid-Patch-Teil hat: die
// tactics.tools-Datei public/tft-patch-notes-*.json fuehrt ihn nicht und klebt
// Eintraege zusammen (gemessen 01.11.2026 an 18.5).
//
// Reihenfolge der Rueckgabe ist die zeitliche: erst der Patch, dann die
// Mid-Patch-Updates, aeltestes zuerst. Auf der Seite steht es umgekehrt.
//
// Seit Set 19 (19.1, 01.12.2026) schreibt Riot „→“ statt „⇒“ und legt jeden
// Abschnitt als eigenen Seitenblock ab (bodyFromBlades). Gemessen 16.12.2026:
// 19.2 hat 113× „→“ und 0× „⇒“, 18.7 hat 39× „⇒“ und 0× „→“.

/** Pfeil zwischen altem und neuem Wert. Die eine Stelle fuer alle Leser. */
export const ARROW = /⇒|&rArr;|&#8658;|→|&rarr;|&#8594;/;

const DECODE = [[/&nbsp;/g, ' '], [/&amp;/g, '&'], [/&#x27;|&#39;|&rsquo;|’/g, "'"], [/&gt;/g, '>'], [/&lt;/g, '<'], [/&quot;/g, '"']];

function plain(html) {
  let s = String(html).replace(/<[^>]+>/g, ' ');
  for (const [re, to] of DECODE) s = s.replace(re, to);
  return s.replace(/\s+/g, ' ').trim();
}

function splitChange(text) {
  const cut = text.search(ARROW);
  if (cut < 0) return null;
  const left = text.slice(0, cut).trim();
  const right = text.slice(cut).replace(ARROW, '').trim();
  const colon = left.lastIndexOf(':');
  // Ohne Doppelpunkt („Riftbeast (7) Stats 6% ⇒ 5%“) kein sicherer Alt-Wert.
  if (colon < 0) return null;
  const old = left.slice(colon + 1).trim();
  if (!old || !right) return null;
  return { label: left.slice(0, colon).trim(), old, new: right };
}

// Beschreibende Zeile zwischen Name und Zahl („Cooking Pot · Is now excluded from … ·
// HP per Emblem: 60 ⇒ 70“, 18.5). Sie ist kein Name und darf den echten nicht ersetzen.
const SENTENCE = /^(is|are|now|no longer|can|cannot|will|does|do)\b/i;

// Eine Aenderung ist nur brauchbar, wenn beide Seiten eine Zahl tragen.
// „Bonus AS: Now grants ...“ faellt damit raus.
const hasNumber = s => /\d/.test(s);

function changesOfSection(html, meta) {
  const out = [];
  // Name je Listen-Tiefe. Riot setzt die Unterliste mal in das <li> des Namens,
  // mal als Geschwister dahinter — die Tiefe stimmt in beiden Faellen.
  const names = [];
  const re = /<(\/?)(ul|li|p|h[1-6])\b[^>]*>/g;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    if (m[2] === 'p') {
      // Ab Set 19 steht der Name auch als Absatz direkt vor seiner Liste
      // („<p>Soul Awakening:</p><ul><li>True Damage Cap: 12% → 10%“). Nur ausserhalb von
      // Listen und nur ein kurzer Name; jeder andere Absatz beendet den vorigen Namen.
      if (m[1] || depth > 0) continue;
      const rest = html.slice(re.lastIndex);
      const end = rest.search(/<\/p>/i);
      const text = plain(end < 0 ? rest : rest.slice(0, end)).replace(/\s*:\s*$/, '');
      const lead = end >= 0 && /^\s*<ul\b/i.test(rest.slice(end + 4));
      names.length = 0;
      if (lead && text && !ARROW.test(text) && !text.includes(':') && !SENTENCE.test(text) && text.split(' ').length <= 6) names[0] = text;
      continue;
    }
    if (m[2] === 'ul') {
      depth = Math.max(0, depth + (m[1] ? -1 : 1));
      names.length = Math.min(names.length, depth + 1);
      continue;
    }
    if (m[2] !== 'li') {
      if (!m[1]) { names.length = 0; depth = 0; }
      continue;
    }
    if (m[1]) continue;
    // Eigener Text bis zum naechsten Listen-Tag.
    const rest = html.slice(re.lastIndex);
    const end = rest.search(/<\/?(?:ul|li)\b/);
    const text = plain(end < 0 ? rest : rest.slice(0, end));
    if (!ARROW.test(text)) { if (!SENTENCE.test(text)) names[depth] = text; continue; }
    const c = splitChange(text);
    if (!c || !hasNumber(c.old) || !hasNumber(c.new)) continue;
    // Dritte Form (18.5 Augmente): der Name steht als eigenes <li> direkt davor,
    // auf derselben Tiefe.
    out.push({ entity: names[depth - 1] ?? names[depth] ?? null, ...c, ...meta });
  }
  return out;
}

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

function dayRank(heading) {
  const m = new RegExp(`(${MONTHS.join('|')})\\s+(\\d{1,2})`).exec(heading.toUpperCase());
  return m ? MONTHS.indexOf(m[1]) * 100 + Number(m[2]) : null;
}

/**
 * Alle Aenderungszeilen einer Notes-Seite in zeitlicher Reihenfolge.
 * `patch` wird nur durchgereicht, damit Meldungen ihre Herkunft nennen.
 */
export function parseRiotChanges(body, patch = null) {
  const main = [];
  const mids = [];
  // Zerlegen an den h2: jeder Abschnitt ist Mid-Patch oder Patch.
  for (const part of String(body).split(/(?=<h2[\s>])/)) {
    if (!part.includes('patch-midpatch-updates')) {
      // Abschnitt mitgeben: „Blue Buff“ unter RADIANT ITEMS meint das Radiant-Item. Ab Set 19
      // steht die Art oft erst in der Unterueberschrift („LARGE CHANGES · RADIANT ITEMS“,
      // „SYSTEM CHANGES · Opening Encounters“) — sie gehoert mit dazu, wie in parseRiotStatus.
      const title = plain(/^<h2[^>]*>([\s\S]*?)<\/h2>/.exec(part)?.[1] ?? '') || null;
      for (const block of part.split(/(?=<h[34][\s>])/)) {
        const sub = /^<h[34][^>]*>([\s\S]*?)<\/h[34]>/.exec(block);
        const section = [title, sub ? plain(sub[1]) : null].filter(Boolean).join(' · ') || null;
        main.push(...changesOfSection(block, { patch, mid: false, section }));
      }
      continue;
    }
    // Mid-Patch: je Datums-Ueberschrift ein Block, mal h3, mal h4; darin die Art als
    // Unterueberschrift („TRAITS“, „AUGMENTS“).
    let current = null;
    for (const block of part.split(/(?=<h[34][\s>])/)) {
      const h = /^<h[34][^>]*>([\s\S]*?)<\/h[34]>/.exec(block);
      const rank = h ? dayRank(plain(h[1])) : null;
      if (rank != null) { current = { rank, blocks: [] }; mids.push(current); }
      if (current) current.blocks.push({ section: rank == null && h ? plain(h[1]) || null : null, html: block });
    }
  }
  mids.sort((a, b) => a.rank - b.rank);
  return [...main, ...mids.flatMap(b => b.blocks.flatMap(x => changesOfSection(x.html, { patch, mid: true, rank: b.rank, ...(x.section ? { section: x.section } : {}) })))];
}

// ---------------------------------------------------------------- Seitenbloecke

// Riots Abschnitts-Anker: „MID-PATCH UPDATES“ → patch-midpatch-updates,
// „COSMETICS CONVERTED IN PATCH 18.7“ → patch-cosmetics-converted-in-patch-18.7
// (Bindestriche im Titel fallen weg, so wie in den alten Seiten).
function anchorOf(title) {
  const a = `patch-${String(title).toLowerCase().replace(/[^a-z0-9 .]/g, '').trim().replace(/\s+/g, '-')}`;
  // 18.5 hiess der Abschnitt „MID-PATCH UPDATE“, der Anker trotzdem …-updates.
  return a === 'patch-midpatch-update' ? `${a}s` : a;
}
const escapeText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Ueberschriften im Text eines Blocks (Mid-Patch: „<h2>TRAITS</h2>“) duerfen den
// Abschnitt nicht beenden — sie werden zu Unterueberschriften.
const demote = html => String(html).replace(/<(\/?)h[1-3]\b/gi, '<$1h4');

/**
 * Notes-Text aller Seitenbloecke in einem HTML im alten Aufbau: Abschnitt = h2
 * mit Anker, Unterueberschrift (auch Mid-Patch-Datum) = h4, darunter die Listen.
 * Alter Aufbau (bis Set 18): ein Block `richText.body`, der wird uebernommen.
 * Neuer Aufbau (ab Set 19): Bloecke `characterChanges` mit
 * `characters[].changes[] = { title, description.body }`.
 */
export function bodyFromBlades(blades) {
  const parts = [];
  for (const b of blades || []) {
    if (b?.richText?.body) { parts.push(b.richText.body); continue; }
    if (b?.type !== 'characterChanges') continue;
    const title = String(b.title ?? '').trim();
    parts.push(`<h2 id="${anchorOf(title)}">${escapeText(title)}</h2>`);
    for (const c of b.characters || []) {
      for (const ch of c?.changes || []) {
        if (ch?.title) parts.push(`<h4 class="change-detail-title">${escapeText(String(ch.title).trim())}</h4>`);
        if (ch?.description?.body) parts.push(demote(ch.description.body));
      }
    }
  }
  return parts.join('\n');
}

// ---------------------------------------------------------------- Anzeige

// Name als Absatz direkt vor einer Liste (19.1: „<p>Advanced Loan:</p><ul><li>Gold
// 22 → 24</li></ul>“). Laengere Absaetze sind Designer-Text, kein Name.
const LEAD_NAME_MAX = 80;
// Ab so vielen Zeilen ist der Absatz eine Zwischenueberschrift („Gameplay“ ueber
// 30 Fehlerbehebungen), kein Name mit seinen Aenderungen.
const LEAD_GROUP_FROM = 7;

// Listen-Baum eines HTML-Stuecks: [{ text, children }]. Eine Unterliste gehoert zum
// letzten <li> davor — egal, ob sie in ihm oder als Geschwister dahinter steht.
function listTree(html) {
  const root = { text: '', children: [] };
  const stack = [root];
  const leads = [];
  let cur = null;
  let last = 0;
  const re = /<(\/?)(ul|ol|li)\b[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const seg = html.slice(last, m.index);
    if (cur) cur.text += seg;
    last = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[2] === 'li') {
      if (m[1]) { cur = null; continue; }
      cur = { text: '', children: [] };
      top.children.push(cur);
      continue;
    }
    cur = null;
    if (m[1]) {
      if (stack.length > 1) stack.pop();
      const lead = leads[leads.length - 1];
      if (lead && lead.end == null && stack.length === 1) lead.end = root.children.length;
      continue;
    }
    if (stack.length === 1) {
      const p = /<p[^>]*>((?:(?!<\/?p\b)[\s\S])*)<\/p>\s*$/.exec(seg);
      const name = p ? plain(p[1]).replace(/:\s*$/, '') : '';
      // Ein Satz („… so we've removed them!“) ist Designer-Text, kein Name.
      if (name && name.length <= LEAD_NAME_MAX && !/[.!?]$/.test(name)) leads.push({ name, start: root.children.length, end: null });
      stack.push(root);
      continue;
    }
    stack.push(top.children[top.children.length - 1] ?? top);
  }
  // Nur Listen aus lauter einfachen Zeilen bekommen den Absatz als Namen — hat eine
  // Zeile eine eigene Unterliste, steht der Name schon in der Liste.
  for (const lead of leads.reverse()) {
    const end = lead.end ?? root.children.length;
    const items = root.children.slice(lead.start, end);
    if (!items.length || items.some(n => n.children.length)) continue;
    root.children.splice(lead.start, items.length, { text: lead.name, children: items, group: items.length >= LEAD_GROUP_FROM });
  }
  return root.children;
}

const lineOf = n => [plain(n.text), ...n.children.map(lineOf)].filter(Boolean).join(' › ');

// Sammelueberschrift („Champions“ › „4 Cost“ › „Aurora“, „Crest & Crown Augments“):
// ein Wort fuer eine Art von Spielinhalt, und alle Kinder haben eine eigene Liste.
// „Illbeats“ › „Gold Outputs“ › „Gold Chance: …“ ist dagegen ein Name.
const GROUP_WORD = /\b(champions?|units?|augments?|items?|traits?|artifacts?|emblems?|costs?|quests?|encounters?)\b/i;
const isGroup = n => n.group === true || (n.children.length > 0
  && GROUP_WORD.test(plain(n.text))
  && n.children.every(c => c.children.length > 0 && !ARROW.test(c.text) && !/:\s*$/.test(plain(c.text))));

function entriesOf(nodes, group, out) {
  for (const n of nodes) {
    const name = plain(n.text);
    if (isGroup(n)) { entriesOf(n.children, [...group, name], out); continue; }
    if (n.children.length === 0) {
      // Satz ohne Namen (Fehlerbehebung, Hinweis).
      if (name) out.push({ group, displayName: '', change: name });
      continue;
    }
    out.push({ group, displayName: name, change: n.children.map(lineOf).filter(Boolean).join(' · ') });
  }
  return out;
}

// Abschnitte ohne Spielinhalt.
const SKIP_SECTION = /^COSMETICS\b/i;

/**
 * Eintraege einer Notes-Seite fuer die Anzeige, in Seitenreihenfolge.
 * Ein Eintrag = ein Name mit seinen Unterzeilen (Riots Text unveraendert).
 * Rueckgabe: [{ category, day?, entries: [{ displayName, change }] }].
 * `dayOf(ueberschrift)` → 'YYYY-MM-DD' oder null erkennt die Mid-Patch-Daten.
 */
export function noteSections(body, { dayOf = () => null } = {}) {
  const out = [];
  const push = (category, day, entries) => {
    const prev = out[out.length - 1];
    if (prev && prev.category === category && (prev.day ?? null) === day) { prev.entries.push(...entries); return; }
    out.push({ category, ...(day ? { day } : {}), entries: [...entries] });
  };
  for (const part of String(body).split(/(?=<h2[\s>])/)) {
    const h2 = /^<h2[^>]*>([\s\S]*?)<\/h2>/.exec(part);
    if (!h2) continue;
    const title = plain(h2[1]);
    if (!title || SKIP_SECTION.test(title)) continue;
    const mid = /\bid="patch-midpatch-updates?"/.test(h2[0]);
    let day = null;
    let dateLabel = null;
    let sub = null;
    for (const block of part.slice(h2[0].length).split(/(?=<h[34][\s>])/)) {
      const h = /^<h([34])[^>]*>([\s\S]*?)<\/h\1>/.exec(block);
      if (h) {
        const label = plain(h[2]);
        const d = mid ? dayOf(label) : null;
        if (d) { day = d; dateLabel = label; sub = null; } else sub = label || null;
      }
      const found = entriesOf(listTree(h ? block.slice(h[0].length) : block), [], []);
      for (const e of found) {
        const category = [title, mid ? dateLabel : null, sub, ...e.group].filter(Boolean).join(' · ');
        push(category, mid ? day : null, [{ displayName: e.displayName, change: e.change }]);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- Zeilen ohne Zahl

// Riot nennt Neues, Abgeschaltetes und Umbenanntes ohne Zahl (19.2: „New Augments ›
// Hundred Percent Chance Of Slay“, „Star Power › Temporarily Disabled, will be reworked
// for 19.3“, „Pandora’s Box › Renamed Supercombobulator“). parseRiotChanges verwirft
// solche Zeilen (sie brauchen „alt ⇒ neu“ mit Zahl), deshalb hier getrennt.
const NEW_GROUP = /^new augments?$/i;
const RENAMED = /^renamed(?:\s+to)?\s+(.+?)\.?$/i;
const STATUS_KINDS = [
  ['disabled', /^(?:temporarily\s+)?disabled\b/i],
  // Nur das ganze Augment: „Removed 4-loss pattern“ entfernt eine Regel, nicht das Augment.
  ['removed', /^removed(?:\s+from\s+(?:the\s+)?(?:game|pool|set))?\.?$/i],
  ['enabled', /^(?:re-?enabled|enabled again|now (?:enabled|available) again|returns?)\b/i],
];

function statusOfNodes(nodes, section, meta, out) {
  for (const n of nodes) {
    const name = plain(n.text);
    if (!n.children.length) continue;
    if (NEW_GROUP.test(name)) {
      for (const c of n.children) {
        const entity = plain(c.text);
        // Nur Namen, keine Saetze unter derselben Ueberschrift (19.2: „Crests and Crowns now grant …“).
        if (entity && entity.length <= 60 && !/[.!?]$/.test(entity)) out.push({ ...meta, section, entity, kind: 'new', text: name });
      }
      continue;
    }
    if (isGroup(n)) { statusOfNodes(n.children, [section, name].filter(Boolean).join(' · '), meta, out); continue; }
    for (const c of n.children) {
      const text = plain(c.text);
      if (!text) continue;
      if (ARROW.test(text)) {
        // Pfeil ohne Zahl: „Champions Granted: Swain → Swain and Karthus“.
        const sc = splitChange(text);
        if (sc && !(hasNumber(sc.old) && hasNumber(sc.new))) out.push({ ...meta, section, entity: name, kind: 'swap', text, label: sc.label, old: sc.old, new: sc.new });
        continue;
      }
      const ren = RENAMED.exec(text);
      if (ren) { out.push({ ...meta, section, entity: name, kind: 'renamed', to: ren[1].trim(), text }); continue; }
      const st = STATUS_KINDS.find(([, re]) => re.test(text));
      out.push({ ...meta, section, entity: name, kind: st ? st[0] : 'note', text });
    }
  }
}

/**
 * Zeilen ohne Zahlenpaar einer Notes-Seite: { patch, mid, rank, section, entity, kind,
 * text, to?, label?, old?, new? }. kind: new | disabled | removed | enabled | renamed |
 * swap (Pfeil ohne Zahl) | note (sonst). `rank` ordnet Mid-Patch-Bloecke nach Datum
 * (0 im Hauptteil), siehe compareNoteOrder in tft-riot-augments.mjs.
 */
export function parseRiotStatus(body, patch = null) {
  const out = [];
  for (const part of String(body).split(/(?=<h2[\s>])/)) {
    const h2 = /^<h2[^>]*>([\s\S]*?)<\/h2>/.exec(part);
    if (!h2) continue;
    const title = plain(h2[1]);
    if (!title || SKIP_SECTION.test(title)) continue;
    const mid = part.includes('patch-midpatch-updates');
    let rank = 0;
    let sub = null;
    for (const block of part.slice(h2[0].length).split(/(?=<h[34][\s>])/)) {
      const h = /^<h([34])[^>]*>([\s\S]*?)<\/h\1>/.exec(block);
      if (h) {
        const label = plain(h[2]);
        const r = mid ? dayRank(label) : null;
        if (r != null) { rank = r; sub = null; } else sub = label || null;
      }
      const section = [mid ? null : title, sub].filter(Boolean).join(' · ');
      statusOfNodes(listTree(h ? block.slice(h[0].length) : block), section, { patch, mid, rank: mid ? rank : 0 }, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Vergleich

/** Englischer Name in den Notes gegen Namen im Bundle: Gross/Klein, Apostroph, Bindestrich, Klammer. */
export function nameKey(s) {
  return String(s ?? '').replace(/\(.*?\)/g, '').toLowerCase().replace(/[’'`\-.\s]/g, '');
}

/** Die Zahlen einer Seite: „190/285/470 AD“ → [190, 285, 470]. */
export function seriesOf(side) {
  const m = /-?\d+(?:[.,]\d+)?(?:\s*\/\s*-?\d+(?:[.,]\d+)?)*/.exec(String(side));
  if (!m) return [];
  return m[0].split('/').map(x => Number(x.trim().replace(',', '.')));
}

export const isPercent = side => /%/.test(String(side));

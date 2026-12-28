// The poster's geometry and its text: paper, margins, the letter grid, and
// which character goes in which cell.
//
// Every cell is 2 x 3 (width x height), one character each. Text runs edge to
// edge and breaks at any character, so the grid is always full.

/** Paper sizes, portrait, in mm. */
export const PAPERS = {
  A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420], A4: [210, 297],
  Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8],
  '18x24': [457.2, 609.6], '24x36': [609.6, 914.4], '36x48': [914.4, 1219.2],
};
export const PAPER_NAMES = {
  A0: 'A0 (841 × 1189 mm)', A1: 'A1 (594 × 841 mm)', A2: 'A2 (420 × 594 mm)', A3: 'A3 (297 × 420 mm)',
  A4: 'A4 (210 × 297 mm)', Letter: 'US Letter (8.5 × 11 in)', Legal: 'US Legal (8.5 × 14 in)',
  Tabloid: 'Tabloid (11 × 17 in)', '18x24': 'Poster 18 × 24 in', '24x36': 'Poster 24 × 36 in',
  '36x48': 'Poster 36 × 48 in', custom: 'Custom',
};

export const CELL_ASPECT = 1.5;   // cell height / width
export const BLEED_MM = 3;

/** Trim size in mm, after orientation. */
export function paperSize(poster) {
  let [w, h] = poster.paper === 'custom' ? [poster.width, poster.height] : PAPERS[poster.paper] || PAPERS.A1;
  if ((poster.orientation === 'landscape') !== (w > h)) [w, h] = [h, w];
  return { W: w, H: h };
}

/**
 * The letter grid.
 * - The letter area is the trim inset by the margin. With no margin and bleed
 *   on, it grows into the bleed, so letters run off the trimmed edge.
 * - The grid is as many whole cells as fit, centered in that area.
 * @returns {{W, H, bleed, area:{x,y,w,h}, cw, ch, unit, cols, rows, gx, gy}}
 *   all in mm, origin at the trim's top-left; unit = cw / 2 (one skeleton unit)
 */
export function grid(poster, print = {}, cellOverride = null) {
  const { W, H } = paperSize(poster);
  const bleed = print.bleed ? BLEED_MM : 0;
  const m = Math.max(0, poster.margin || 0);
  const area = m === 0 && bleed
    ? { x: -bleed, y: -bleed, w: W + 2 * bleed, h: H + 2 * bleed }
    : { x: m, y: m, w: Math.max(1, W - 2 * m), h: Math.max(1, H - 2 * m) };
  const cw = cellOverride || poster.cellW, ch = cw * CELL_ASPECT;
  const cols = Math.max(1, Math.floor(area.w / cw + 1e-9)), rows = Math.max(1, Math.floor(area.h / ch + 1e-9));
  return {
    W, H, bleed, area, cw, ch, unit: cw / 2, cols, rows,
    gx: area.x + (area.w - cols * cw) / 2, gy: area.y + (area.h - rows * ch) / 2,
  };
}

/** The largest cell width (to 0.01 mm) at which `n` characters fill the area at least once. */
export function fitCellWidth(n, area) {
  const count = (cw) => Math.floor(area.w / cw + 1e-9) * Math.floor(area.h / (cw * CELL_ASPECT) + 1e-9);
  let lo = 0.2, hi = Math.min(area.w, area.h / CELL_ASPECT);
  if (count(hi) >= n) return Math.floor(hi * 100) / 100;
  for (let it = 0; it < 60; it++) {
    const mid = (lo + hi) / 2;
    if (count(mid) >= n) lo = mid; else hi = mid;
  }
  let cw = Math.floor(lo * 100) / 100;
  while (cw > 0.2 && count(cw) < n) cw -= 0.01;
  return Math.round(cw * 100) / 100;
}

// ---------- text ----------

/** Typographic characters with a plain equivalent in the set. */
const PLAIN = {
  '‘': "'", '’': "'", '‚': ',', '‛': "'", '′': "'",
  '“': '"', '”': '"', '„': '"', '″': '"', '«': '"', '»': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-',
  '…': '...', '×': 'x', '÷': '/', '·': '.', '•': '*',
  'ß': 'ss', 'Æ': 'AE', 'æ': 'ae', 'Œ': 'OE', 'œ': 'oe',
  'Ø': 'O', 'ø': 'o', 'Ł': 'L', 'ł': 'l', 'Ð': 'D', 'ð': 'd',
  'Þ': 'Th', 'þ': 'th', 'ı': 'i', ' ': ' ',
};

/**
 * Normalize text to the characters the skeleton set draws.
 *  - accents are dropped (é -> e) and typographic marks made plain (’ -> ')
 *  - capitals mode upper-cases everything
 *  - all whitespace becomes single spaces; `spaces: 'remove'` drops them
 *  - `stripPunct` removes punctuation and symbols without gluing words
 *    together (see stripMarks), leaving letters, digits and spaces
 *  - anything else is unsupported: skipped, or replaced by `replaceWith`
 * @param supported  Set of the characters the skeleton set draws
 * @returns {{text: string, unsupported: Array<[char, count]>}}
 */
/**
 * Remove punctuation and symbols without gluing words together:
 *  - apostrophes join (summer's -> summers)
 *  - a period or comma between digits joins (3.5 -> 35, 1,000 -> 1000)
 *  - any other run of marks between two letters or digits becomes a space
 *    (red,green -> red green; wait…what -> wait what; rock&roll -> rock roll)
 *  - marks anywhere else (before a space, at either end) just go
 */
function stripMarks(s) {
  s = s.replace(/['‘’ʼ]/gu, '');
  s = s.replace(/(?<=[\p{L}\p{N}])[\p{P}\p{S}]+(?=[\p{L}\p{N}])/gu, (m, off, str) =>
    (/^[.,]$/.test(m) && /\p{N}/u.test(str[off - 1]) && /\p{N}/u.test(str[off + m.length]) ? '' : ' '));
  return s.replace(/[\p{P}\p{S}]/gu, '');
}

export function normalizeText(raw, opts, supported) {
  const { caps = true, spaces = 'dot', unsupported = 'skip', replaceWith = '?', stripPunct = false } = opts;
  let s = String(raw || '');
  // stripping comes BEFORE marks are made plain, or × would become the letter x
  if (stripPunct) s = stripMarks(s);
  s = s.replace(/[‘-″«»‐-—−…×÷·•ßÆæŒœØøŁłÐðÞþı ]/g, (c) => PLAIN[c] ?? c);
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (caps) s = s.toUpperCase();
  s = s.replace(/\s+/g, ' ').trim();
  const bad = new Map();
  let out = '';
  for (const c of s) {
    if (c === ' ') { if (spaces !== 'remove') out += ' '; continue; }
    if (supported.has(c)) { out += c; continue; }
    bad.set(c, (bad.get(c) || 0) + 1);
    if (unsupported === 'replace' && supported.has(replaceWith)) out += replaceWith;
  }
  out = out.replace(/ {2,}/g, ' ');
  return { text: out, unsupported: [...bad.entries()] };
}

/**
 * Fill rows with whole words: a word that does not fit on what is left of a
 * row starts the next one. A word longer than a row is broken. "repeat"
 * starts the text again; otherwise the cells after the text are spaces.
 * Each row's spare cells (blank spaces) go where `align` puts them:
 *   left     all at the end
 *   center   half at each end (the odd one at the end)
 *   justify  between the words, as evenly as whole cells allow (the wider
 *            gaps first); a row of one word, and the text's last row, stay left
 * @returns {{chars, used, total, fits}} fits: every word was placed
 */
function wrapCells(src, n, cols, mode, align = 'left') {
  const words = src.join('').split(' ').filter((w) => w.length);
  const chars = new Array(n).fill(' ');
  const total = src.length;
  if (!words.length) return { chars, used: 0, total, fits: true };
  const rows = Math.floor(n / cols);
  let wi = 0, part = null, used = 0, done = false;
  const next = () => {
    if (part !== null) { const w = part; part = null; return w; }
    if (wi >= words.length) { if (mode !== 'repeat') return null; wi = 0; }
    return words[wi++];
  };
  for (let r = 0; r < rows && !done; r++) {
    // the words of this row
    const line = [];
    let len = 0;
    for (;;) {
      const w = next();
      if (w === null) { done = true; break; }
      const need = (line.length ? 1 : 0) + w.length;
      if (len + need <= cols) { line.push(w); len += need; continue; }
      if (!line.length) { line.push(w.slice(0, cols)); len = cols; part = w.slice(cols); break; }   // longer than a row
      part = w;
      break;
    }
    if (!line.length) break;
    const spare = cols - len;
    const last = done && mode !== 'repeat';
    let col = align === 'center' ? Math.floor(spare / 2) : 0;
    const gaps = line.length - 1;
    const stretch = align === 'justify' && gaps > 0 && !last;
    line.forEach((w, k) => {
      for (const ch of w) chars[r * cols + col++] = ch;
      used += w.length;
      if (k < gaps) col += 1 + (stretch ? Math.floor(spare / gaps) + (k < spare % gaps ? 1 : 0) : 0);
    });
  }
  const fits = mode === 'repeat' || (part === null && wi >= words.length);
  return { chars, used, total, fits };
}

/** Whether `text` wrapped at spaces fits once in cols x rows cells. */
export function wrapFits(text, cols, rows) {
  return wrapCells([...text], cols * rows, cols, 'once').fits;
}

/**
 * The character of every cell, row by row.
 *  repeat  the text again and again (a space between copies)
 *  once    the text once; any cells left over are spaces
 *  cut     the text once from the start, cut off when the grid is full
 * With `wrap`, rows break at spaces (wrapCells) instead of inside words,
 * aligned left, centered or justified.
 * @returns {{chars: string[], used: number, total: number}}
 *   used: how many characters of the text are placed (cut and once modes)
 */
export function fillCells(text, n, mode, spaces = 'dot', cols = 0, wrap = false, align = 'left') {
  const chars = new Array(n);
  const src = [...text];
  if (!src.length) { chars.fill(' '); return { chars, used: 0, total: 0 }; }
  if (wrap && cols > 0 && spaces !== 'remove') return wrapCells(src, n, cols, mode, align);
  if (mode === 'repeat') {
    const unit = spaces === 'remove' ? src : src[src.length - 1] === ' ' ? src : src.concat(' ');
    for (let i = 0; i < n; i++) chars[i] = unit[i % unit.length];
    return { chars, used: Math.min(n, src.length), total: src.length };
  }
  for (let i = 0; i < n; i++) chars[i] = i < src.length ? src[i] : ' ';
  return { chars, used: Math.min(n, src.length), total: src.length };
}

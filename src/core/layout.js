// The poster's geometry and its text: paper, margins, the letter grid, and
// which character goes in which cell.
//
// A cell is one letter wide and `poster.aspect` letter widths tall (2 x 3
// units at the usual 1 : 1.5). Letters are laid out as boxes, row by row
// (see "letter boxes" below): equal boxes for monospaced letters, letters at
// their own widths for proportional ones. Rows break at any character, or
// with wrap at spaces; either way every row is filled (with spaces if need be).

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
  const aspect = poster.aspect || CELL_ASPECT;
  const cw = cellOverride || poster.cellW, ch = cw * aspect;
  const cols = Math.max(1, Math.floor(area.w / cw + 1e-9)), rows = Math.max(1, Math.floor(area.h / ch + 1e-9));
  // image samples per cell: 9 down and about as many across as keeps them
  // square in mm (6 at the usual 2 x 3)
  const mapY = 9, mapX = Math.max(2, Math.round(mapY / aspect));
  const g = {
    W, H, bleed, area, cw, ch, unit: ch / 3, aspect, mapX, mapY, cols, rows,
    gx: area.x + (area.w - cols * cw) / 2, gy: area.y + (area.h - rows * ch) / 2,
  };
  return monoCells(g);
}

// ---------- letter boxes ----------
//
// Every grid carries its letters as boxes, row by row:
//   n          how many
//   rowStart   the first box of each row (rows + 1 entries)
//   cx, cwid   each box's left edge (mm from gx) and width
//   cn         the letter's natural width: a letter in a box wider than
//              itself sits centered in it, with paper either side
//   crow       each box's row
//   rowW, mw, mh   a row's width in mm, and the coverage map's size
// A monospaced grid is cols equal boxes per row; a proportional one has
// letters of their own widths, each row filled edge to edge (propCells).

/** Equal boxes, cols to a row. */
export function monoCells(g) {
  const n = g.cols * g.rows;
  g.n = n; g.prop = false; g.ccol = null;
  g.rowStart = Int32Array.from({ length: g.rows + 1 }, (_, r) => r * g.cols);
  g.cx = Float64Array.from({ length: n }, (_, i) => (i % g.cols) * g.cw);
  g.cwid = new Float64Array(n).fill(g.cw);
  g.cn = new Float64Array(n).fill(g.cw);
  g.crow = Int32Array.from({ length: n }, (_, i) => Math.floor(i / g.cols));
  g.rowW = g.cols * g.cw;
  g.mw = g.cols * g.mapX; g.mh = g.rows * g.mapY;
  return g;
}

/**
 * Proportional boxes: each row's letters at their natural widths (mm), the
 * row's leftover width spread equally over its boxes so it runs edge to
 * edge. The grid spans the whole letter area's width.
 * @param rows    per row, the natural widths of its letters
 * @param pieces  columns (see propColumns): per row, its runs of boxes as
 *                [count, width, column], each run spread to its own width
 *                (column -1 for a gutter). Sets g.ccol, each box's column.
 */
export function propCells(g, rows, { spread = true, pieces = null } = {}) {
  g.prop = true;
  g.rowW = g.area.w;
  g.gx = g.area.x;
  const n = rows.reduce((s2, r) => s2 + r.length, 0);
  g.n = n;
  g.rowStart = new Int32Array(g.rows + 1);
  g.cx = new Float64Array(n); g.cwid = new Float64Array(n); g.cn = new Float64Array(n); g.crow = new Int32Array(n);
  g.ccol = pieces ? new Int8Array(n) : null;
  let i = 0;
  for (let r = 0; r < g.rows; r++) {
    g.rowStart[r] = i;
    const row = rows[r] || [];
    if (pieces) {
      // each run (a column's stretch of the row, or a gutter) to its own width
      let x = 0, k = 0;
      for (const [cnt, W, col] of pieces[r]) {
        const part = row.slice(k, k + cnt), nat = part.reduce((s2, w) => s2 + w, 0);
        const extra = spread && cnt ? Math.max(0, W - nat) / cnt : 0;
        let xi = x;
        for (const w of part) { g.cx[i] = xi; g.cn[i] = w; g.cwid[i] = w + extra; g.crow[i] = r; g.ccol[i] = col; xi += w + extra; i++; }
        x += W; k += cnt;
      }
      continue;
    }
    const nat = row.reduce((s2, w) => s2 + w, 0);
    const extra = spread && row.length ? Math.max(0, g.rowW - nat) / row.length : 0;
    let x = 0;
    for (const w of row) { g.cx[i] = x; g.cn[i] = w; g.cwid[i] = w + extra; g.crow[i] = r; x += w + extra; i++; }
  }
  g.rowStart[g.rows] = i;
  // the coverage map: the letter size's pitch, across the whole row
  g.mw = Math.max(1, Math.round(g.rowW / (g.cw / g.mapX)));
  g.mh = g.rows * g.mapY;
  return g;
}

// ---------- columns ----------
//
// Long text reads better in columns. The text runs down the first column,
// then the next, like a newspaper. Each column is a narrower page of its own
// rows: the text is filled into n * rows "column rows" (fill, wrap and align
// as usual, each column row a row), then laid out side by side. The gutters
// between columns are empty paper: their cells hold null, the empty letter,
// whatever the Spaces setting.

/** Whether box i of grid g lies in a column gap (empty on purpose). */
export const isGutter = (g, i) => !!g.ccol && g.ccol[i] < 0;

/** A column gap of `mm` in whole monospaced cells of width cw: the nearest, at least one when mm > 0. */
export const monoGap = (mm, cw) => (mm > 0 ? Math.max(1, Math.round(mm / cw)) : 0);

/**
 * Monospaced columns on a row of `cols` cells: n columns of `per` letters,
 * `gap` cells apart, with any cells left over split between the two ends
 * (`left` of them before the first column). Fewer columns when the row is too
 * short for n of at least one letter.
 */
export function monoColumns(cols, n = 1, gap = 0) {
  n = Math.max(1, Math.floor(n || 1)); gap = Math.max(0, Math.round(gap || 0));
  while (n > 1 && Math.floor((cols - (n - 1) * gap) / n) < 1) n--;
  if (n === 1) return { n: 1, gap: 0, per: cols, left: 0 };
  const per = Math.floor((cols - (n - 1) * gap) / n);
  return { n, gap, per, left: Math.floor((cols - n * per - (n - 1) * gap) / 2) };
}

/**
 * Lay the characters of the column rows (per x n*rows, column by column) out
 * on a cols x rows grid; every other cell is empty (null). Sets g.ccol (each
 * cell's column, -1 off the columns).
 */
export function scatterColumns(g, virt, mc) {
  const chars = new Array(g.cols * g.rows).fill(null);
  g.ccol = new Int8Array(g.cols * g.rows).fill(-1);
  for (let c = 0; c < mc.n; c++) {
    const x0 = mc.left + c * (mc.per + mc.gap);
    for (let r = 0; r < g.rows; r++) {
      for (let j = 0; j < mc.per; j++) {
        const i = r * g.cols + x0 + j;
        chars[i] = virt[(c * g.rows + r) * mc.per + j];
        g.ccol[i] = c;
      }
    }
  }
  return chars;
}

/**
 * Proportional columns across a row of width rowW: n columns of colW mm,
 * gapW mm apart. Fewer columns when a column would be under two letter
 * widths (cw).
 */
export function propColumns(rowW, cw, n = 1, gapW = 0) {
  n = Math.max(1, Math.floor(n || 1)); gapW = Math.max(0, gapW || 0);
  while (n > 1 && (rowW - (n - 1) * gapW) / n < 2 * cw) n--;
  if (n === 1) return { n: 1, colW: rowW, gapW: 0 };
  return { n, colW: (rowW - (n - 1) * gapW) / n, gapW };
}

/**
 * The boxes of proportional columns: the column rows' characters (n * rows
 * rows, column by column) side by side, each column spread to its width,
 * with one empty box (null) the width of the gap between them.
 * @returns {{chars: Array<string|null>, widths: number[][], pieces}} per row, for propCells
 */
export function propColumnRows(colRows, rows, pc, widthOf) {
  const chars = [], widths = [], pieces = [];
  for (let r = 0; r < rows; r++) {
    const rc = [], rw = [], rp = [];
    for (let c = 0; c < pc.n; c++) {
      const row = colRows[c * rows + r] || [];
      rc.push(...row); rw.push(...row.map(widthOf)); rp.push([row.length, pc.colW, c]);
      if (c === pc.n - 1) continue;
      if (pc.gapW > 0) { rc.push(null); rw.push(pc.gapW); rp.push([1, pc.gapW, -1]); }
      else rp.push([0, 0, -1]);
    }
    chars.push(...rc); widths.push(rw); pieces.push(rp);
  }
  return { chars, widths, pieces };
}

/**
 * A proportional frame without boxes yet: the row width, the left edge and
 * the coverage map's size, which do not depend on the letters (fitted
 * characters choose their letters from that map, then propCells lays them out).
 */
export function propFrame(g) {
  g.prop = true;
  g.rowW = g.area.w;
  g.gx = g.area.x;
  g.mw = Math.max(1, Math.round(g.rowW / (g.cw / g.mapX)));
  g.mh = g.rows * g.mapY;
  // no boxes yet (the monospaced ones the grid was made with do not apply)
  g.n = 0; g.rowStart = null; g.cx = g.cwid = g.cn = g.crow = null; g.ccol = null;
  return g;
}

/** The box at x (mm from gx) in row r, or -1. */
export function cellIndexAt(g, r, x) {
  if (r < 0 || r >= g.rows) return -1;
  if (!g.prop) { const c = Math.floor(x / g.cw); return c < 0 || c >= g.cols ? -1 : r * g.cols + c; }
  let lo = g.rowStart[r], hi = g.rowStart[r + 1] - 1;
  if (hi < lo || x < 0 || x >= g.cx[hi] + g.cwid[hi]) return -1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (g.cx[m] <= x) lo = m; else hi = m - 1; }
  return lo;
}

/** A box's stretch of the coverage map, in map columns. */
export function boxSpan(g, i) {
  const p = g.mw / g.rowW;
  return [g.cx[i] * p, (g.cx[i] + g.cwid[i]) * p];
}

/** The mean of a map (mw wide) over box i: fractional columns, the row's mapY rows. */
export function boxMean(g, M, i) {
  const [x0, x1] = boxSpan(g, i);
  const r = g.crow[i];
  let s2 = 0, wsum = 0;
  const a = Math.max(0, Math.floor(x0)), b = Math.min(g.mw, Math.ceil(x1));
  for (let j = a; j < b; j++) {
    const f = Math.min(x1, j + 1) - Math.max(x0, j);
    if (f <= 0) continue;
    let col = 0;
    for (let y = 0; y < g.mapY; y++) col += M[(r * g.mapY + y) * g.mw + j];
    s2 += f * col; wsum += f * g.mapY;
  }
  return wsum ? s2 / wsum : 0;
}

/**
 * Fill rows with proportional letters (natural widths in mm from widthOf).
 * Like fillCells: repeat starts the text again; once and cut pad with
 * spaces. Rows break at any character, or with `wrap` at spaces (a word
 * longer than a row is still broken). Each row is later spread to the edge.
 * @returns {{rows: string[][], used, total, fits}}
 */
export function fillProp(text, rowW, nRows, widthOf, mode, spaces = 'dot', wrap = false) {
  const src = [...text];
  const total = src.length;
  const rows = [];
  let used = 0;
  const pad = () => ' ';
  if (!src.length) {
    for (let r = 0; r < nRows; r++) { const row = []; let x = 0; while (x + widthOf(' ') <= rowW + 1e-9) { row.push(' '); x += widthOf(' '); } rows.push(row); }
    return { rows, used: 0, total: 0, fits: true };
  }
  // the stream of tokens: words (wrap) or single characters
  const unit = mode === 'repeat' && spaces !== 'remove' && src[src.length - 1] !== ' ' ? src.concat(' ') : src;
  const tokens = wrap && spaces !== 'remove'
    ? unit.join('').split(/( )/).filter((t) => t.length).map((t) => [...t])
    : unit.map((c) => [c]);
  let ti = 0, part = null, ended = false;
  const next = () => {
    if (part) { const t = part; part = null; return t; }
    if (ti >= tokens.length) { if (mode !== 'repeat') { ended = true; return null; } ti = 0; }
    return tokens[ti++];
  };
  const w = (tok) => tok.reduce((s2, c) => s2 + widthOf(c), 0);
  for (let r = 0; r < nRows; r++) {
    const row = [];
    let x = 0;
    for (;;) {
      if (ended) {
        // after the text: spaces to the end of the row
        if (x + widthOf(' ') > rowW + 1e-9) break;
        row.push(pad()); x += widthOf(' ');
        continue;
      }
      const tok = next();
      if (tok === null) continue;
      if (wrap && tok.length === 1 && tok[0] === ' ' && row.length === 0) continue;   // no space at a row's start
      const tw = w(tok);
      if (x + tw <= rowW + 1e-9) { row.push(...tok); x += tw; used += tok.length; continue; }
      if (tok.length > 1 && row.length === 0) {
        // a word longer than a row: as much as fits
        let k = 0;
        while (k < tok.length && x + widthOf(tok[k]) <= rowW + 1e-9) { row.push(tok[k]); x += widthOf(tok[k]); k++; }
        used += k; part = tok.slice(k);
        break;
      }
      part = tok;
      break;
    }
    if (wrap) while (row.length > 1 && row[row.length - 1] === ' ') row.pop();   // no space at a row's end
    rows.push(row);
  }
  const fits = mode === 'repeat' || (ended || (part === null && ti >= tokens.length));
  return { rows, used, total, fits };
}

/**
 * The largest cell width (to 0.01 mm) at which `n` characters fill the area
 * at least once; with `columns` ({n, gapMm}), the cells of the columns only.
 */
export function fitCellWidth(n, area, aspect = CELL_ASPECT, columns = null) {
  const across = (cw) => {
    const cols = Math.floor(area.w / cw + 1e-9);
    if (!columns || columns.n <= 1) return cols;
    const mc = monoColumns(cols, columns.n, monoGap(columns.gapMm, cw));
    return mc.n * mc.per;
  };
  const count = (cw) => across(cw) * Math.floor(area.h / (cw * aspect) + 1e-9);
  let lo = 0.2, hi = Math.min(area.w, area.h / aspect);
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

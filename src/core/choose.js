// Fitted characters: instead of the user's text, every letter is drawn at
// ONE uniform stroke weight and the program picks, cell by cell, the
// character that best renders that patch of the image.
//
// Each candidate character has, at the uniform radius R, a coverage (its
// overall darkness) and a pattern: the inked share of each of the 6 x 9
// parts of its cell, the same grid as the wanted coverage map. A cell's score
// for a candidate blends
//     shape:  mean squared difference between pattern and image patch
//     tone:   squared difference of their means
// by the "match shapes" setting (0: tone only, 1: shape only). With error
// diffusion on, the tone a cell misses passes to its neighbors as in
// makePlan, so areas keep their tone even with few characters. "Variety"
// charges a little for repeating the character beside or above, so flat
// areas do not fill with one character.
//
// A character whose legibility limit is thinner than R would close up at
// that weight, so it is left out (and listed). A space in the set is a blank
// cell: the only way to get pure paper.

import { coverageTable, legibilityLimit, patternAt } from './glyphs.js';
import { charsOf, DEFAULT_CHARSET, glyphSet, glyphWidth, parseSet } from './skeletons.js';
import { makePlan, strokeLimits, MAP_X, MAP_Y } from './plan.js';
import { RowDiffuser, shares } from './diffuse.js';
import { propCells } from './layout.js';

export { DEFAULT_CHARSET };
const ERR_CAP = 0.1;
/** The score charged for repeating a neighbor's character at full variety
 *  (about a 5% tone difference, squared): enough to swap among near-equal
 *  characters, too little to pick a clearly wrong one. */
const REPEAT = 0.0025;
/** Proportional fitted characters: the score charged per letter boundary,
 *  for a letter of average width (narrower letters pay more per area). */
const BOUNDARY = 0.002;

/** The uniform radius, units (effective, like strokeLimits): never under the thinnest. */
export function uniformRadius(g, letters, print = {}) {
  const lim = strokeLimits(g, letters, print);
  return Math.max(lim.rThin, (letters.weight ?? 0.5) / 2 / g.unit + lim.spread);
}

/**
 * The characters that can be drawn at radius R.
 * @returns {{list: [{ch, cov, pat}], excluded: string[], unsupported: string[], lo, hi}}
 *   ch null for the blank space; lo..hi the coverage range they span
 */
export function candidates(charset, set, R, lim, { patterns = true, nx = MAP_X, ny = MAP_Y, unit = 0, monoWu = 2 } = {}) {
  // proportional sets: each character also gets its width (mm, needs `unit`)
  // and a pattern as many columns wide as the map has across that width
  const prop = parseSet(set).prop && unit > 0;
  const cols = (wu) => (prop ? Math.max(1, Math.round(nx * wu / monoWu)) : nx);
  const supported = new Set(charsOf(set));
  const list = [], excluded = [], unsupported = [];
  const seen = new Set();
  for (const ch of String(charset || '')) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    if (ch === ' ') {
      const wu = glyphWidth(' ', set);
      list.push({ ch: null, cov: 0, pat: new Float32Array(cols(wu) * ny), nx: cols(wu), w: wu * unit });
      continue;
    }
    if (!supported.has(ch)) { unsupported.push(ch); continue; }
    const { rLim } = legibilityLimit(ch, set, lim.rThin, lim.gap);
    if (R > Math.max(lim.rThin, lim.k * rLim) + 1e-9) { excluded.push(ch); continue; }
    const wu = glyphWidth(ch, set), cx = cols(wu);
    list.push({ ch, cov: coverageTable(ch, set, lim.margin).cov(R), pat: patterns ? patternAt(ch, set, R, lim.margin, cx, ny) : null, nx: cx, w: wu * unit });
  }
  let lo = Infinity, hi = -Infinity;
  for (const c of list) { lo = Math.min(lo, c.cov); hi = Math.max(hi, c.cov); }
  if (!list.length) { lo = 0; hi = 0; }
  return { list, excluded, unsupported, lo, hi };
}

/**
 * Pick a character for every cell.
 * @param C      wanted coverage map, (cols*g.mapX) x (rows*g.mapY)
 * @param shape  0..1, the weight of shape against tone
 * @returns {Array<string|null>} null = blank
 */
export function chooseChars(g, C, cands, { shape = 0.5, diffuse = true, variety = 0 } = {}) {
  const n = g.cols * g.rows, mw = g.cols * g.mapX;
  const out = new Array(n);
  const dif = new RowDiffuser(mw, 1, ERR_CAP, shares(g.aspect), g.mapX), inc = new Float32Array(1), left = new Float32Array(1);
  const list = cands.list;
  const NP = g.mapX * g.mapY;
  const t = new Float32Array(NP);
  for (let r = 0; r < g.rows; r++) {
    const ltr = r % 2 === 0;
    dif.startRow(ltr);
    for (let q = 0; q < g.cols; q++) {
      const c = ltr ? q : g.cols - 1 - q, i = r * g.cols + c;
      const x0 = c * g.mapX, x1 = x0 + g.mapX;
      let mean = 0;
      for (let y = 0; y < g.mapY; y++) {
        const b = (r * g.mapY + y) * mw + c * g.mapX;
        for (let x = 0; x < g.mapX; x++) { const v = C[b + x]; t[y * g.mapX + x] = v; mean += v; }
      }
      mean /= NP;
      const e = diffuse ? dif.take(x0, x1, inc)[0] : 0, want = mean + e;
      // variety: a charge for repeating the character beside or above
      const dx0 = ltr ? 1 : -1;
      const beside = c - dx0 >= 0 && c - dx0 < g.cols ? out[i - dx0] : undefined;
      const above = r > 0 ? out[i - g.cols] : undefined;
      const charge = variety * REPEAT;
      let best = Infinity, bk = 0;
      for (let k = 0; k < list.length; k++) {
        const cand = list[k];
        const md = cand.cov - want;
        let score = (1 - shape) * md * md;
        if (shape > 0) {
          let ssd = 0;
          const p = cand.pat;
          for (let j = 0; j < NP; j++) { const d = p[j] - t[j] - e; ssd += d * d; }
          score += shape * ssd / NP;
        }
        if (charge && cand.ch !== null) {
          if (cand.ch === beside) score += charge;
          if (cand.ch === above) score += charge;
        }
        if (score < best) { best = score; bk = k; }
      }
      out[i] = list.length ? list[bk].ch : null;
      if (!diffuse || !list.length) continue;
      left[0] = want - list[bk].cov;
      dif.give(x0, x1, left);
    }
  }
  return out;
}

/**
 * Proportional fitted characters: each row is walked from its start (left,
 * or right on the serpentine's return rows), and at each position every
 * character that still fits is tried at its own width against the patch of
 * image it would cover, scored as chooseChars scores cells, the error
 * waiting under that width included. The best is placed and the walk moves
 * on by its width. A row ends when not even the narrowest fits; propCells
 * then spreads what is left between its letters.
 * @param g  a proportional frame (propFrame): rows, rowW, mw, mh
 * @returns {string[][]} per row, its characters (' ' for a blank)
 */
export function chooseRowsProp(g, C, cands, { shape = 0.5, diffuse = true, variety = 0 } = {}) {
  const mw = g.mw, MY = g.mapY, pitch = g.rowW / mw;
  const list = cands.list.filter((c) => c.w > 0);
  const rows = [];
  if (!list.length) { for (let r = 0; r < g.rows; r++) rows.push([]); return rows; }
  const minW = Math.min(...list.map((c) => c.w));
  const refW = list.reduce((s2, c) => s2 + c.w, 0) / list.length;
  const dif = new RowDiffuser(mw, 1, ERR_CAP, shares(g.aspect), g.mapX);
  const inc = new Float32Array(1), left = new Float32Array(1);
  const charge = variety * REPEAT;
  let above = [];   // the previous row: [x0, x1, ch]
  for (let r = 0; r < g.rows; r++) {
    const ltr = r % 2 === 0;
    dif.startRow(ltr);
    const placed = [];
    let x = ltr ? 0 : g.rowW, beside;
    // the patch under [a, b) (map columns), as nx bins of mean coverage
    const patch = (a, b, nx) => {
      const t = new Float32Array(nx * MY);
      const bw = (b - a) / nx;
      for (let j = 0; j < nx; j++) {
        const s0 = a + j * bw, s1 = s0 + bw;
        const c0 = Math.max(0, Math.floor(s0)), c1 = Math.min(mw, Math.ceil(s1));
        for (let y = 0; y < MY; y++) {
          let sum = 0, wsum = 0;
          const base = (r * MY + y) * mw;
          for (let c = c0; c < c1; c++) { const f = Math.min(s1, c + 1) - Math.max(s0, c); if (f > 0) { sum += f * C[base + c]; wsum += f; } }
          t[y * nx + j] = wsum ? sum / wsum : 0;
        }
      }
      return t;
    };
    for (;;) {
      const room = ltr ? g.rowW - x : x;
      if (room < minW - 1e-9) break;
      const byWidth = new Map();   // patch and waiting error, per (width, bins)
      let best = Infinity, bk = -1, bspan = null, bwant = 0;
      for (let k = 0; k < list.length; k++) {
        const cand = list[k];
        if (cand.w > room + 1e-9) continue;
        const key = cand.w + ':' + cand.nx;
        let pw = byWidth.get(key);
        if (!pw) {
          const x0 = ltr ? x : x - cand.w, x1 = x0 + cand.w;
          const a = x0 / pitch, b = x1 / pitch;
          const t = patch(a, b, cand.nx);
          let mean = 0;
          for (let j = 0; j < t.length; j++) mean += t[j];
          mean /= t.length;
          const e = diffuse ? dif.take(a, b, inc)[0] : 0;
          // variety: the letter of the row above over this width's middle
          let up = null;
          if (charge) { const mid = ltr ? x + cand.w / 2 : x - cand.w / 2; up = above.find((u) => u[0] <= mid && mid < u[1]) || null; }
          pw = { a, b, t, mean, e, up: up && up[2] };
          byWidth.set(key, pw);
        }
        const want = pw.mean + pw.e, md = cand.cov - want;
        let score = (1 - shape) * md * md;
        if (shape > 0) {
          // shape as agreement, not difference: how far the patch's ups and
          // downs lie along the character's own (its pattern about its mean,
          // as a unit direction). A flat patch then prefers no shape, and a
          // character is not charged for having strokes; a plain difference
          // here let the most uniform marks (| ! :) win every flat patch.
          const pp = cand.pat, tt = pw.t, N = tt.length;
          let pm = 0, tm = 0;
          for (let j = 0; j < N; j++) { pm += pp[j]; tm += tt[j]; }
          pm /= N; tm /= N;
          let dot = 0, pn = 0;
          for (let j = 0; j < N; j++) { const dp = pp[j] - pm; dot += dp * (tt[j] - tm); pn += dp * dp; }
          const along = pn > 1e-12 ? Math.max(0, dot) / Math.sqrt(pn) : 0;
          score -= shape * along * along / N;
        }
        // every letter boundary costs a little (side margins, and more letters
        // read worse), or the narrowest marks would always fit best
        score += BOUNDARY * refW / cand.w;
        if (charge && cand.ch !== null) {
          if (cand.ch === beside) score += charge;
          if (pw.up === cand.ch) score += charge;
        }
        if (score < best) { best = score; bk = k; bspan = pw; bwant = want; }
      }
      if (bk < 0) break;
      const cand = list[bk];
      if (diffuse) { left[0] = bwant - cand.cov; dif.give(bspan.a, bspan.b, left); }
      placed.push([ltr ? x : x - cand.w, ltr ? x + cand.w : x, cand.ch === null ? ' ' : cand.ch, cand.w]);
      beside = cand.ch;
      x += ltr ? cand.w : -cand.w;
    }
    if (!ltr) placed.reverse();
    above = placed;
    rows.push(placed.map((p) => p[2]));
  }
  return rows;
}

/** Charge, in mean tone lost, for leaving out every character of the set. */
const EXCLUDE = 0.2;

/**
 * The stroke weight (mm, 0.05 steps) that best fits the image: for each
 * weight, the mean tone the cells would lose because it lies outside what
 * the usable characters reach, plus EXCLUDE times the share of the set left
 * out because it would close up, never past the weight that leaves out more
 * than half of them (a dark image would otherwise trade away most of its
 * characters for darkness). Ties go to the lighter weight, which reads
 * better: once every tone is reachable, only lighter weights keep more
 * characters.
 * @param C  the wanted coverage map (before any fitting of tones)
 * @returns {{weight, lo, hi, excluded, loss}}
 */
export function autoWeight(g, C, s) {
  // the image's tone in letter-sized patches: whole map rows, cut into
  // pieces one letter width wide (any layout: the map spans the row)
  const per = Math.max(1, Math.round(g.cw * g.mw / g.rowW)), n0 = Math.floor(g.mw / per);
  const t = new Float32Array(g.rows * n0);
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < n0; c++) {
      let sum = 0;
      for (let y = 0; y < g.mapY; y++) { const b = (r * g.mapY + y) * g.mw + c * per; for (let x = 0; x < per; x++) sum += C[b + x]; }
      t[r * n0 + c] = sum / (per * g.mapY);
    }
  }
  const n = t.length;
  const lim = strokeLimits(g, s.letters, s.print);
  const set = glyphSet(s.letters.set || 1, g.aspect, !!g.prop), charset = s.text.charset ?? DEFAULT_CHARSET;
  const w0 = Math.max(0.05, Math.ceil((s.letters.thinnest ?? 0.1) * 20) / 20);
  const wMax = Math.min(4, g.cw * 0.6);
  let best = null;
  for (let w = w0; w <= wMax + 1e-9; w = Math.round((w + 0.05) * 100) / 100) {
    const R = uniformRadius(g, { ...s.letters, weight: w }, s.print);
    const cand = candidates(charset, set, R, lim, { patterns: false, nx: g.mapX, ny: g.mapY });
    const drawn = cand.list.filter((x) => x.ch !== null).length;
    // heavier only leaves out more; and never trade away over half the set
    if (!drawn || cand.excluded.length > drawn) break;
    let loss = 0;
    for (let i = 0; i < n; i++) loss += Math.max(0, cand.lo - t[i], t[i] - cand.hi);
    loss /= n;
    const score = loss + EXCLUDE * cand.excluded.length / (cand.excluded.length + drawn);
    if (!best || score < best.score - 1e-9) best = { weight: w, score, loss, lo: cand.lo, hi: cand.hi, excluded: cand.excluded };
  }
  return best || { weight: w0, score: 0, loss: 0, lo: 0, hi: 0, excluded: [] };
}

/** The chooser's setup for a grid: radius, candidates, and its settings. */
export function chooserFor(g, s) {
  const lim = strokeLimits(g, s.letters, s.print);
  const R = uniformRadius(g, s.letters, s.print);
  const cands = candidates(s.text.charset ?? DEFAULT_CHARSET, glyphSet(s.letters.set || 1, g.aspect, g.prop), R, lim,
    { nx: g.mapX, ny: g.mapY, unit: g.unit, monoWu: g.cw / g.unit });
  return { R, cands, shape: s.text.shape ?? 0.5, diffuse: s.letters.diffuse !== false, variety: s.text.variety ?? 0 };
}

/**
 * makePlan on the chosen characters, then every vertex set to the uniform
 * radius (makePlan would vary them) and each cell's achieved coverage to
 * its character's coverage at that radius. Blank cells stay empty.
 * @param C  the coverage map the characters were chosen for
 */
export function uniformPlan(g, chars, C, s, ch) {
  const cells = chars.map((c) => (c === null ? ' ' : c));
  const plan = makePlan(g, cells, C, {
    ...s, text: { ...s.text, spaces: 'blank' }, image: { ...s.image, compress: false },
    letters: { ...s.letters, vary: 'letter', diffuse: false },
  });
  plan.Rv.fill(ch.R);
  for (let i = 0; i < plan.achieved.length; i++) {
    const gl = plan.glyphs[plan.cellGlyph[i]];
    plan.achieved[i] = gl.empty ? 0 : gl.table.cov(ch.R) * plan.share[i];
  }
  // warnings against what the whole set reaches
  let nDark = 0, nLight = 0;
  for (let i = 0; i < plan.warn.length; i++) {
    const t = plan.target[i];
    plan.warn[i] = t > ch.cands.hi + 0.03 ? 1 : t < ch.cands.lo - 0.03 ? -1 : 0;
    if (plan.warn[i] > 0) nDark++; else if (plan.warn[i] < 0) nLight++;
  }
  plan.nDark = nDark; plan.nLight = nLight;
  plan.chars = cells;
  plan.chooser = { R: ch.R, lo: ch.cands.lo, hi: ch.cands.hi, count: ch.cands.list.length, excluded: ch.cands.excluded, unsupported: ch.cands.unsupported };
  return plan;
}

/** Proportional: walk the rows, then lay the chosen letters out as boxes. Returns the characters. */
export function chooseProp(g, C, ch) {
  const rows = chooseRowsProp(g, C, ch.cands, ch);
  const width = new Map(ch.cands.list.map((c) => [c.ch === null ? ' ' : c.ch, c.w]));
  propCells(g, rows.map((row) => row.map((c) => width.get(c))));
  return rows.flat().map((c) => (c === ' ' ? null : c));
}

/** The whole fitted-characters plan in black: compress, choose, plan. */
export function makeChooserPlan(g, C, s) {
  const ch = chooserFor(g, s);
  const { lo, hi } = ch.cands;
  const Cc = s.image.compress !== false ? C.map((v) => lo + v * (hi - lo)) : C;
  const chars = g.prop ? chooseProp(g, Cc, ch) : chooseChars(g, Cc, ch.cands, ch);
  const plan = uniformPlan(g, chars, Cc, s, ch);
  plan.range = { lo, hi, compress: s.image.compress !== false };
  return plan;
}

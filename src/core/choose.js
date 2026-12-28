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
import { charsOf, DEFAULT_CHARSET, glyphSet } from './skeletons.js';
import { makePlan, strokeLimits, MAP_X, MAP_Y } from './plan.js';
import { RowDiffuser, shares } from './diffuse.js';

export { DEFAULT_CHARSET };
const ERR_CAP = 0.1;
/** The score charged for repeating a neighbor's character at full variety
 *  (about a 5% tone difference, squared): enough to swap among near-equal
 *  characters, too little to pick a clearly wrong one. */
const REPEAT = 0.0025;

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
export function candidates(charset, set, R, lim, { patterns = true, nx = MAP_X, ny = MAP_Y } = {}) {
  const supported = new Set(charsOf(set));
  const list = [], excluded = [], unsupported = [];
  const seen = new Set();
  for (const ch of String(charset || '')) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    if (ch === ' ') { list.push({ ch: null, cov: 0, pat: new Float32Array(nx * ny) }); continue; }
    if (!supported.has(ch)) { unsupported.push(ch); continue; }
    const { rLim } = legibilityLimit(ch, set, lim.rThin, lim.gap);
    if (R > Math.max(lim.rThin, lim.k * rLim) + 1e-9) { excluded.push(ch); continue; }
    list.push({ ch, cov: coverageTable(ch, set, lim.margin).cov(R), pat: patterns ? patternAt(ch, set, R, lim.margin, nx, ny) : null });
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
  const dif = new RowDiffuser(mw, 1, ERR_CAP, shares(g.aspect)), inc = new Float32Array(1), left = new Float32Array(1);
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
  const n = g.cols * g.rows, mw = g.cols * g.mapX;
  const t = new Float32Array(n);
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      let sum = 0;
      for (let y = 0; y < g.mapY; y++) { const b = (r * g.mapY + y) * mw + c * g.mapX; for (let x = 0; x < g.mapX; x++) sum += C[b + x]; }
      t[r * g.cols + c] = sum / (g.mapX * g.mapY);
    }
  }
  const lim = strokeLimits(g, s.letters, s.print);
  const set = glyphSet(s.letters.set || 1, g.aspect), charset = s.text.charset ?? DEFAULT_CHARSET;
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
  const cands = candidates(s.text.charset ?? DEFAULT_CHARSET, glyphSet(s.letters.set || 1, g.aspect), R, lim, { nx: g.mapX, ny: g.mapY });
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
    plan.achieved[i] = gl.empty ? 0 : gl.table.cov(ch.R);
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

/** The whole fitted-characters plan in black: compress, choose, plan. */
export function makeChooserPlan(g, C, s) {
  const ch = chooserFor(g, s);
  const { lo, hi } = ch.cands;
  const Cc = s.image.compress !== false ? C.map((v) => lo + v * (hi - lo)) : C;
  const chars = chooseChars(g, Cc, ch.cands, ch);
  const plan = uniformPlan(g, chars, Cc, s, ch);
  plan.range = { lo, hi, compress: s.image.compress !== false };
  return plan;
}

// The planner: from the wanted coverage map and the cell characters to a
// stroke radius at every centerline vertex of every letter.
//
// 1. Each character's reachable range [cMin, cMax]: the coverage at its
//    thinnest and its thickest radius (glyphs.js tables and limits).
// 2. Tones are compressed into the range most characters reach (optional).
// 3. Cells are visited in serpentine order; where a character cannot reach
//    its cell's tone, the shortfall goes to neighbors not yet set
//    (Floyd-Steinberg weights). The carried error is capped, because in an
//    area no character can reach it would otherwise grow without bound.
//    Optional (letters.diffuse): off, each cell just takes the nearest tone
//    its character reaches -- calmer texture, less faithful tone.
// 4. Each cell's achieved coverage gives its base radius R0 from the table.
//    "Within letters" (letters.vary; per letter is the default), each
//    vertex then moves off R0 by the table's slope
//    times how far the image under it is from the letter's own mean:
//      R_k = R0 + slope * (C(P_k) - m'),
//    m' being the mean of C along the centerline (length-weighted), so the
//    deviations cancel to first order and the cell keeps its coverage.
//
// All radii are EFFECTIVE (as printed); the export draws them thinned by the
// ink spread. Units are skeleton units (half the cell width) unless named mm.

import { geometry, coverageTable, legibilityLimit } from './glyphs.js';
import { RowDiffuser, shares } from './diffuse.js';
import { glyphSet } from './skeletons.js';
import { boxMean, boxSpan, cellIndexAt, isGutter } from './layout.js';

/** Samples of the coverage map per cell, across and down. */
export const MAP_X = 6, MAP_Y = 9;
/** Largest error a cell passes on. */
const ERR_CAP = 0.1;
/** Share of characters (by count) whose range sets the compressed range. */
const REACH = 0.75;

/**
 * Stroke limits in units for a grid and the letter settings.
 * @returns {{rThin, rThick, gap, margin, spread, k}}
 *   margin: how far inside the cell edge ink stops (half the gap, closing
 *   as the legibility control goes past 1)
 */
export function strokeLimits(g, letters, print = {}) {
  const u = g.unit;
  const spread = (print.spread || 0) / u;
  const k = letters.legibility ?? 1;
  const gap = (letters.gap ?? 0.2) / u;
  return {
    rThin: (letters.thinnest ?? 0.1) / 2 / u + spread,
    rThick: (letters.thickest ?? 1.5) / 2 / u,
    gap, spread, k,
    margin: (gap / 2) * Math.min(1, Math.max(0, (1.5 - k) / 0.5)),
  };
}

/**
 * Per-character reach for these limits.
 * @returns {{ch, empty, table, rMin, rMax, cMin, cMax, rLim, why}}
 */
export function glyphInfo(ch, set, lim) {
  if (ch === null) return { ch, empty: true, rMin: 0, rMax: 0, cMin: 0, cMax: 0, rLim: 0, why: 'blank' };
  const table = coverageTable(ch, set, lim.margin);
  const { rLim, why } = legibilityLimit(ch, set, lim.rThin, lim.gap);
  const rMin = lim.rThin;
  // a lone dot (the space, the period) is not a stroke: the thickest-stroke
  // setting does not hold it back, or spaces would stay light holes
  const ge = geometry(ch, set);
  const dotOnly = ge.segA.length === 1 && ge.segA[0] === ge.segB[0];
  const rMax = Math.max(rMin, Math.min(dotOnly ? Infinity : lim.rThick, lim.k * rLim));
  return { ch, empty: false, table, rMin, rMax, cMin: table.cov(rMin), cMax: table.cov(rMax), rLim, why };
}

/** Bilinear sample of a map at fractional sample coordinates (sample centers at k + 0.5). */
function bilinear(C, w, h, x, y) {
  x -= 0.5; y -= 0.5;
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(x))), y0 = Math.max(0, Math.min(h - 1, Math.floor(y)));
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
  const a = C[y0 * w + x0], b = C[y0 * w + x1], c = C[y1 * w + x0], d = C[y1 * w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** Weighted quantile of values with integer weights. */
function quantile(vals, weights, q) {
  const idx = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const tot = weights.reduce((s, w) => s + w, 0);
  let acc = 0;
  for (const i of idx) { acc += weights[i]; if (acc >= q * tot) return vals[i]; }
  return vals[idx[idx.length - 1]];
}

/**
 * @param g        grid (layout.grid)
 * @param chars    the character of each cell (layout.fillCells), ' ' = space
 * @param C        wanted coverage map, (cols * g.mapX) x (rows * g.mapY)
 * @param settings {letters, text, image, print}
 */
export function makePlan(g, chars, C, settings) {
  const { letters, text = {}, image = {}, print = {} } = settings;
  const set = glyphSet(letters.set || 1, g.aspect, g.prop);
  const lim = strokeLimits(g, letters, print);
  const n = g.n;
  const mw = g.mw, mh = g.mh;

  // distinct characters; a blank space is the empty glyph
  const blankSpace = text.spaces === 'blank';
  const glyphIndex = new Map();
  const glyphs = [];
  const cellGlyph = new Int16Array(n);
  const counts = [];
  for (let i = 0; i < n; i++) {
    const ch = chars[i] === ' ' && blankSpace ? null : chars[i];
    let gi = glyphIndex.get(ch);
    if (gi === undefined) {
      gi = glyphs.length; glyphIndex.set(ch, gi);
      glyphs.push(glyphInfo(ch, set, lim)); counts.push(0);
    }
    cellGlyph[i] = gi; counts[gi]++;
  }

  // the range most characters reach (letters only: spaces and marks follow)
  const real = glyphs.map((gl, i) => i).filter((i) => !glyphs[i].empty && /[A-Za-z0-9]/.test(glyphs[i].ch));
  const pool = real.length ? real : glyphs.map((_, i) => i).filter((i) => !glyphs[i].empty);
  let lo = 0, hi = 1;
  if (pool.length) {
    lo = quantile(pool.map((i) => glyphs[i].cMin), pool.map((i) => counts[i]), REACH);
    hi = quantile(pool.map((i) => glyphs[i].cMax), pool.map((i) => counts[i]), 1 - REACH);
    if (hi < lo) hi = lo;
  }
  const compress = image.compress !== false;
  const Cw = compress ? C.map((c) => lo + c * (hi - lo)) : C;

  // box means of the wanted map
  const target = new Float32Array(n), original = new Float32Array(n);
  for (let i = 0; i < n; i++) { target[i] = boxMean(g, Cw, i); original[i] = boxMean(g, C, i); }
  // a letter in a box wider than itself covers a smaller share of its box
  const share = Float32Array.from({ length: n }, (_, i) => g.cn[i] / g.cwid[i]);

  // serpentine error diffusion over the cells (letters.diffuse: false
  // leaves every cell at its own clamped tone)
  const diffuse = letters.diffuse !== false;
  const achieved = new Float32Array(n);
  const dif = new RowDiffuser(mw, 1, ERR_CAP, shares(g.aspect), g.mapX);
  const inc = new Float32Array(1), out = new Float32Array(1);
  for (let r = 0; r < g.rows; r++) {
    const ltr = r % 2 === 0;
    dif.startRow(ltr);
    const s0 = g.rowStart[r], s1 = g.rowStart[r + 1];
    for (let q = 0; q < s1 - s0; q++) {
      const i = ltr ? s0 + q : s1 - 1 - q;
      const gl = glyphs[cellGlyph[i]];
      // a column gap is an edge: it neither takes error nor passes it on
      if (isGutter(g, i)) { achieved[i] = 0; dif.skip(); continue; }
      const [x0, x1] = boxSpan(g, i);
      const want = target[i] + (diffuse ? dif.take(x0, x1, inc)[0] : 0);
      const a = Math.min(gl.cMax * share[i], Math.max(gl.cMin * share[i], want));
      achieved[i] = a;
      if (!diffuse) continue;
      out[0] = want - a;
      dif.give(x0, x1, out);
    }
  }

  // radii at every vertex
  const geo = glyphs.map((gl) => (gl.empty ? null : geometry(gl.ch, set)));
  const offsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + (geo[cellGlyph[i]] ? geo[cellGlyph[i]].verts.length / 2 : 0);
  const Rv = new Float32Array(offsets[n]);
  const within = letters.vary === 'within';   // per letter unless asked
  const pitchX = g.rowW / g.mw, pitchY = g.ch / g.mapY;
  for (let i = 0; i < n; i++) {
    const gl = glyphs[cellGlyph[i]], ge = geo[cellGlyph[i]];
    if (!ge) continue;
    const a = achieved[i] / share[i];   // the letter's coverage of its own natural box
    const R0 = Math.min(gl.rMax, Math.max(gl.rMin, gl.table.radius(a)));
    const o = offsets[i], nv = ge.verts.length / 2;
    if (!within || gl.rMax - gl.rMin < 1e-6) { Rv.fill(R0, o, o + nv); continue; }
    const da = 0.01;
    const slope = (gl.table.radius(Math.min(gl.cMax, a + da)) - gl.table.radius(Math.max(gl.cMin, a - da))) /
      Math.max(1e-6, Math.min(gl.cMax, a + da) - Math.max(gl.cMin, a - da));
    const r = g.crow[i], left = g.cx[i] + (g.cwid[i] - g.cn[i]) / 2;
    let sw = 0, sm = 0;
    for (let k = 0; k < nv; k++) {
      const mx = (left + ge.verts[2 * k] * g.unit) / pitchX, my = (r * g.ch + ge.verts[2 * k + 1] * g.unit) / pitchY;
      const v = bilinear(Cw, mw, mh, mx, my);
      Rv[o + k] = v; sw += ge.vertWeight[k]; sm += ge.vertWeight[k] * v;
    }
    const mean = sm / sw;
    for (let k = 0; k < nv; k++) {
      Rv[o + k] = Math.min(gl.rMax, Math.max(gl.rMin, R0 + (isFinite(slope) ? slope : 0) * (Rv[o + k] - mean)));
    }
  }

  // tone warnings: 3 x 3 neighborhoods of the wanted tone (after any
  // compression) against what their characters can reach. Without
  // compression that is the image's own tone.
  // (neighbors: the boxes beside it, and those above and below its middle)
  // Column gaps are empty on purpose: never warned about, and not counted
  // as neighbors, or every letter beside one would look unable to reach.
  const warn = new Int8Array(n);
  let nDark = 0, nLight = 0;
  for (let i = 0; i < n; i++) {
    if (isGutter(g, i)) continue;
    const r = g.crow[i], mid = g.cx[i] + g.cwid[i] / 2;
    let t = 0, lo3 = 0, hi3 = 0, m = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const j0 = dy ? cellIndexAt(g, r + dy, mid) : i;
      if (j0 < 0) continue;
      for (let j = j0 - 1; j <= j0 + 1; j++) {
        if (j < g.rowStart[r + dy] || j >= g.rowStart[r + dy + 1] || isGutter(g, j)) continue;
        const gl = glyphs[cellGlyph[j]];
        t += target[j]; lo3 += gl.cMin * share[j]; hi3 += gl.cMax * share[j]; m++;
      }
    }
    if (t / m > hi3 / m + 0.03) { warn[i] = 1; nDark++; } else if (t / m < lo3 / m - 0.03) { warn[i] = -1; nLight++; }
  }

  return {
    set, lim, glyphs, cellGlyph, counts, offsets, Rv, achieved, target, original, warn, share,
    range: { lo, hi, compress }, nDark, nLight, map: { C: Cw, w: mw, h: mh },
  };
}

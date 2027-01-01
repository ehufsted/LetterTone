// Color modes: letters in colored ink on a uniform background color.
//
// Every cell mixes, as seen from afar, the background P and its letter's ink
// Q in proportion to the letter's coverage a (linear light):
//     mix = (1 - a) P + a Q
// Three modes (settings.color.mode):
//   free     one background, every letter its own ink. For a target T and a
//            coverage a, the ink that reproduces T exactly is
//              Q = (T - (1 - a) P) / a,
//            in gamut once a is at least aNeed(T, P). Each letter takes the
//            least coverage that reproduces its cell (thinnest letters, most
//            contrast against the ground), within what the letter can reach.
//   palette  one background and N inks; each letter is drawn in one of them
//   duotone  one background and one ink (a palette of one)
// Colors are either fitted to the image (settings.color.auto) or the user's.
//
// FITTING. The background is searched over a grid of colors for the least
// total error, where error is what letters cannot reproduce because their
// coverage would have to exceed their reach, plus a small charge for coverage
// itself (thin letters on a matching ground read best). Palettes are fitted
// k-means style: assign each cell its best ink, refit each ink (and the
// background) by least squares, repeat.
//
// THEN THE ORDINARY PLAN. A coverage map is built from the colors (the
// coverage each sample needs) and goes through makePlan as usual, so error
// diffusion, the legibility limits and variation within letters all apply.
// Inks are then solved (free) or assigned (palette) per cell, with the color
// left over passed to neighbors (vector error diffusion).

import { makePlan, glyphInfo, strokeLimits } from './plan.js';
import { encodeSRGB } from './tone.js';
import { chooserFor, chooseChars, chooseProp, uniformPlan } from './choose.js';
import { RowDiffuser, shares } from './diffuse.js';
import { glyphSet } from './skeletons.js';
import { boxMean, boxSpan, cellIndexAt, propCells, isGutter } from './layout.js';

const CHARGE = 4;          // ΔE per unit of mean coverage, in the background search
const ERR_CAP = 0.15;      // largest color error a cell passes on, per channel
const SAMPLE = 1500;       // cells used when fitting (enough for a stable fit, measured)

// ---------- color helpers (linear RGB 0..1) ----------

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const hexToLinear = (h) => [1, 3, 5].map((k) => lin(parseInt(String(h).slice(k, k + 2), 16) / 255));
export const linearToHex = (c) => '#' + c.map((v) => Math.round(encodeSRGB(v)).toString(16).padStart(2, '0')).join('');
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

const fLab = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
/** CIE Lab (D65) of a linear RGB color. */
export function lab(r, g, b) {
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const fy = fLab(Y);
  return [116 * fy - 16, 500 * (fLab(X) - fy), 200 * (fy - fLab(Z))];
}
/** CIE76 color difference between two linear RGB colors. */
export function deltaE(a, b) {
  const p = lab(clamp01(a[0]), clamp01(a[1]), clamp01(a[2])), q = lab(clamp01(b[0]), clamp01(b[1]), clamp01(b[2]));
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** The least coverage at which some in-gamut ink reproduces T exactly on P (may exceed 1). */
export function aNeed(T, P) {
  let a = 0;
  for (let k = 0; k < 3; k++) {
    if (P[k] > 1e-6) a = Math.max(a, 1 - T[k] / P[k]);          // ink channel >= 0
    if (P[k] < 1 - 1e-6) a = Math.max(a, (T[k] - P[k]) / (1 - P[k])); // ink channel <= 1
    else if (T[k] > P[k] + 1e-6) a = Infinity;
  }
  return a;
}
/** The ink that, at coverage a on P, comes closest to T (clamped to gamut). */
export const solveInk = (T, P, a) => [0, 1, 2].map((k) => clamp01((T[k] - (1 - a) * P[k]) / Math.max(1e-6, a)));
export const mixOf = (P, Q, a) => [0, 1, 2].map((k) => (1 - a) * P[k] + a * Q[k]);
// ---------- minimum contrast ----------
//
// A letter must stand apart from the background up close, not only mix to
// the image from afar. Thin strokes are told apart by lightness far more than
// by hue, so the contrast is measured as the L* difference between ink and
// background. An ink closer than the minimum D is moved toward black or white
// (a mix with it, so it stays in gamut; toward black it keeps its hue, toward
// white it also pales) until it is D away: on its own side of the background
// if that side has room, else on the other. The letter then misses its patch
// a little; error diffusion passes that on.

/** The largest minimum contrast: up to 50, every background has room on one side. */
export const MAX_CONTRAST = 50;

const lumOf = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const lstar = (Y) => 116 * fLab(Math.max(0, Math.min(1, Y))) - 16;
const yOfL = (L) => { const f = (L + 16) / 116; return f > 6 / 29 ? f * f * f : (L / (24389 / 27)); };

/**
 * The luminances an ink must stay outside to be at least D (L*) from
 * background P: L* rises with luminance, so |L*(ink) - L*(P)| < D exactly
 * when lo < Y(ink) < hi.
 */
function tooCloseBand(P, D) {
  const lp = lstar(lumOf(P));
  return { lo: yOfL(lp - D), hi: yOfL(lp + D) };
}

/**
 * Whether solveInk(T, P, a) would come closer than the band allows. Allocates
 * nothing and takes no roots: the coverage map asks this of every sample, and
 * only the few that are too close need separate().
 */
function tooClose(T, P, a, band) {
  const ad = Math.max(1e-6, a), b = 1 - a;
  const Y = 0.2126 * clamp01((T[0] - b * P[0]) / ad) + 0.7152 * clamp01((T[1] - b * P[1]) / ad) + 0.0722 * clamp01((T[2] - b * P[2]) / ad);
  return Y > band.lo && Y < band.hi;
}

/**
 * Ink Q moved to at least D (L*) from background P. When Q is already far
 * enough it returns Q itself, the same array: callers test `!== Q` to learn
 * whether the ink moved.
 */
export function separate(Q, P, D) {
  if (!(D > 0)) return Q;
  const lp = lstar(lumOf(P)), lq = lstar(lumOf(Q));
  if (Math.abs(lq - lp) >= D) return Q;
  // its own side if it has one and there is room there; else the side with room
  let side = Math.abs(lq - lp) > 1e-3 ? Math.sign(lq - lp) : (lp > 50 ? -1 : 1);
  if (lp + side * D > 100 || lp + side * D < 0) side = -side;
  const Lt = Math.max(0, Math.min(100, lp + side * D));
  const E = side > 0 ? 1 : 0, Yq = lumOf(Q), Yt = yOfL(Lt);
  const t = Math.abs(E - Yq) > 1e-9 ? Math.max(0, Math.min(1, (Yt - Yq) / (E - Yq))) : 0;
  return [0, 1, 2].map((k) => Q[k] + t * (E - Q[k]));
}

/** Coverage of ink Q on P that comes closest to T (least squares, unclamped). */
function project(T, P, Q) {
  let num = 0, den = 0;
  for (let k = 0; k < 3; k++) { const d = Q[k] - P[k]; num += d * (T[k] - P[k]); den += d * d; }
  return den > 1e-12 ? num / den : 0;
}

// ---------- cells ----------

/** Mean linear RGB of each cell, n*3. */
export function cellTargets(maps, g) {
  const n = g.n, T = new Float32Array(3 * n);
  const ch = [maps.R, maps.G, maps.B];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) T[3 * i + k] = boxMean(g, ch[k], i);
  return T;
}

/** Each cell's reachable coverage, matching makePlan's choice of glyphs. */
function cellReach(g, chars, s) {
  const set = glyphSet(s.letters.set || 1, g.aspect, g.prop), lim = strokeLimits(g, s.letters, s.print);
  const blank = s.text.spaces === 'blank';
  const n = g.n, cMin = new Float32Array(n), cMax = new Float32Array(n);
  const memo = new Map();
  for (let i = 0; i < n; i++) {
    const ch = chars[i] === ' ' && blank ? null : chars[i];
    if (!memo.has(ch)) memo.set(ch, glyphInfo(ch, set, lim));
    const gi = memo.get(ch);
    const share = g.cn[i] / g.cwid[i];   // a letter in a wider box covers less of it
    cMin[i] = gi.cMin * share; cMax[i] = gi.cMax * share;
  }
  return { cMin, cMax };
}

const sampleIdx = (n) => { const step = Math.max(1, Math.floor(n / SAMPLE)), out = []; for (let i = 0; i < n; i += step) out.push(i); return out; };
const tOf = (T, i) => [T[3 * i], T[3 * i + 1], T[3 * i + 2]];

// ---------- fitting ----------

/** Mean cost of background P over cells idx, free inks. */
function backgroundCost(P, T, reach, idx, D = 0) {
  let tot = 0;
  const band = D > 0 ? tooCloseBand(P, D) : null;
  for (const i of idx) {
    const t = tOf(T, i), lo = reach.cMin[i], hi = reach.cMax[i];
    if (hi <= 0) { tot += deltaE(P, t); continue; }   // blank cell: paper only
    let a = Math.max(aNeed(t, P), lo);
    const over = a > hi;
    if (over) a = hi;
    const close = D > 0 && tooClose(t, P, a, band);
    const Q = over || close ? solveInk(t, P, a) : null, Q2 = Q && separate(Q, P, D);
    if (Q2 !== Q) a = Math.min(hi, Math.max(lo, project(t, P, Q2)));   // the ink moved: its best coverage
    if (over || Q2 !== Q) tot += deltaE(mixOf(P, Q2, a), t);
    tot += CHARGE * a;
  }
  return tot / idx.length;
}

/** The background that lets free inks reproduce the image best: a coarse grid, then refined. */
export function bestBackground(T, reach, idx, D = 0) {
  const sv = (v) => lin(Math.max(0, Math.min(255, v)) / 255);
  let best = null, bestCost = Infinity, bestS = null;
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
    const s = [r, g, b], P = s.map(sv), c = backgroundCost(P, T, reach, idx, D);
    if (c < bestCost) { bestCost = c; best = P; bestS = s; }
  }
  for (let step = 24; step >= 3; step /= 2) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let k = 0; k < 3; k++) for (const d of [-step, step]) {
        const s = bestS.slice(); s[k] = Math.max(0, Math.min(255, s[k] + d));
        const P = s.map(sv), c = backgroundCost(P, T, reach, idx, D);
        if (c < bestCost - 1e-9) { bestCost = c; best = P; bestS = s; improved = true; }
      }
    }
  }
  return { P: best, cost: bestCost };
}

/**
 * Fit N inks (and the background unless it is fixed) to the cells idx.
 * @returns {{P, inks: number[][]}}
 */
export function fitPalette(T, reach, idx, N, P0, fixP, seed = null, D = 0) {
  let P = P0.slice();
  // start: the ideal free ink of every sample cell, spread by farthest-point picks in Lab
  const ideal = [], labs = [];
  for (const i of idx) {
    if (reach.cMax[i] <= 0) continue;
    const t = tOf(T, i), a = Math.min(reach.cMax[i], Math.max(reach.cMin[i], aNeed(t, P)));
    const Q = solveInk(t, P, a);
    ideal.push(Q); labs.push(lab(...Q));
  }
  if (!ideal.length) return { P, inks: Array.from({ length: N }, () => [0, 0, 0]) };
  // first ink: the one farthest from the background (the most visible)
  const pl = lab(...P);
  let first = 0, fd = -1;
  labs.forEach((L, q) => { const d = Math.hypot(L[0] - pl[0], L[1] - pl[1], L[2] - pl[2]); if (d > fd) { fd = d; first = q; } });
  const centers = [first];
  const near = labs.map((L) => Math.hypot(L[0] - labs[first][0], L[1] - labs[first][1], L[2] - labs[first][2]));
  while (centers.length < N) {
    let far = 0, best = -1;
    near.forEach((d, q) => { if (d > best) { best = d; far = q; } });
    centers.push(far);
    labs.forEach((L, q) => { near[q] = Math.min(near[q], Math.hypot(L[0] - labs[far][0], L[1] - labs[far][1], L[2] - labs[far][2])); });
  }
  let inks = centers.map((q) => ideal[q].slice());
  if (seed) seed.forEach((Q, k) => { if (k < N) inks[k] = Q.slice(); });
  for (let it = 0; it < 12; it++) {
    const num = inks.map(() => [0, 0, 0]), den = inks.map(() => 0);
    const pn = [0, 0, 0];
    let pd = 0;
    for (const i of idx) {
      const t = tOf(T, i), lo = reach.cMin[i], hi = reach.cMax[i];
      let bk = -1, ba = 0, be = Infinity;
      if (hi > 0) {
        inks.forEach((Q, k) => {
          const a = Math.min(hi, Math.max(lo, project(t, P, Q)));
          const m = mixOf(P, Q, a);
          const e = (m[0] - t[0]) ** 2 + (m[1] - t[1]) ** 2 + (m[2] - t[2]) ** 2;
          if (e < be) { be = e; bk = k; ba = a; }
        });
      }
      if (bk >= 0) for (let c = 0; c < 3; c++) num[bk][c] += ba * (t[c] - (1 - ba) * P[c]);
      if (bk >= 0) den[bk] += ba * ba;
      const Qb = bk >= 0 ? inks[bk] : P;
      for (let c = 0; c < 3; c++) pn[c] += (1 - ba) * (t[c] - ba * Qb[c]);
      pd += (1 - ba) ** 2;
    }
    inks = inks.map((Q, k) => (den[k] > 1e-9 ? num[k].map((v) => clamp01(v / den[k])) : Q));
    if (!fixP && pd > 1e-9) P = pn.map((v) => clamp01(v / pd));
    // no ink closer to the background than the minimum contrast
    inks = inks.map((Q) => separate(Q, P, D));
  }
  // darkest-to-lightest order, so the list reads predictably
  inks.sort((p, q) => lab(...p)[0] - lab(...q)[0]);
  return { P, inks };
}

/** Mean ΔE of the best ink choice per sample cell (no diffusion), for comparing fits. */
function paletteCost(T, reach, idx, P, inks) {
  let tot = 0;
  for (const i of idx) {
    const t = tOf(T, i), lo = reach.cMin[i], hi = reach.cMax[i];
    if (hi <= 0) { tot += deltaE(P, t); continue; }
    let be = Infinity;
    for (const Q of inks) be = Math.min(be, deltaE(mixOf(P, Q, Math.min(hi, Math.max(lo, project(t, P, Q)))), t));
    tot += be;
  }
  return tot / idx.length;
}

/** Mean colors of the darkest and the lightest 5% of the sample cells. */
function extremes(T, idx) {
  const order = idx.slice().sort((a, b) => (0.2126 * T[3 * a] + 0.7152 * T[3 * a + 1] + 0.0722 * T[3 * a + 2]) - (0.2126 * T[3 * b] + 0.7152 * T[3 * b + 1] + 0.0722 * T[3 * b + 2]));
  const m = Math.max(1, Math.floor(order.length * 0.05));
  const avg = (list) => [0, 1, 2].map((k) => list.reduce((s2, i) => s2 + T[3 * i + k], 0) / list.length);
  return { dark: avg(order.slice(0, m)), light: avg(order.slice(-m)) };
}

// ---------- the plan ----------

/**
 * A plan for a color mode: makePlan's plan plus plan.color =
 * {mode, paper, inks (n*3, per cell), palette (palette modes), dE}.
 * @param maps  the wanted color map {R, G, B}, (cols*g.mapX) x (rows*g.mapY)
 * @param chars the cell characters, or null to fit characters (choose.js):
 *              they are then picked for the coverage map built here
 */
export function makeColorPlan(g, chars, maps, s) {
  const col = s.color;
  const mw = g.mw, mh = g.mh;
  // fitted proportional letters have no boxes until they are chosen: the
  // colors are fitted on even boxes about one letter wide (gf), and each
  // chosen letter later takes the ink of the box under its middle
  const gf = !chars && g.prop && !g.n
    ? propCells({ ...g }, Array.from({ length: g.rows }, () => new Array(Math.max(1, Math.floor(g.rowW / g.cw))).fill(g.cw)))
    : g;
  let n = gf.n;
  let T = cellTargets(maps, gf);
  // fitted characters (chars null): every cell can reach what the whole set reaches
  const ch = chars ? null : chooserFor(g, s);
  const reach = ch
    ? { cMin: new Float32Array(n).fill(ch.cands.lo), cMax: new Float32Array(n).fill(ch.cands.hi) }
    : cellReach(g, chars, s);
  const idx = sampleIdx(n);
  const palMode = col.mode === 'palette' || col.mode === 'duotone';
  const diffuse = s.letters.diffuse !== false;   // off: no color error passes between letters
  const N = col.mode === 'duotone' ? 1 : Math.max(2, Math.min(8, Math.round(col.count) || 4));  // a count from a file may not be whole
  // the least L* difference between a letter's ink and the background (0: none)
  // (capped where the slider stops: past it some backgrounds have room on neither side)
  const D = Math.min(MAX_CONTRAST, Math.max(0, +col.minContrast || 0));

  let P, palette = null;
  if (!col.auto) {
    P = hexToLinear(col.paper || '#ffffff');
    if (palMode) {
      palette = (col.inks || []).slice(0, N).map(hexToLinear);
      while (palette.length < N) palette.push([0, 0, 0]);
    }
  } else {
    P = bestBackground(T, reach, idx, D).P;
    if (palMode) {
      // several starts (k-means finds local optima): from the best free
      // background, and from the image's darkest and lightest colors either way round
      const starts = [[P, null]];
      const ext = extremes(T, idx);
      starts.push([ext.dark, [ext.light]], [ext.light, [ext.dark]]);
      let best = Infinity;
      for (const [P0, seed] of starts) {
        const fit = fitPalette(T, reach, idx, N, P0, false, seed, D);
        const cost = paletteCost(T, reach, idx, fit.P, fit.inks);
        if (cost < best) { best = cost; P = fit.P; palette = fit.inks; }
      }
    }
  }

  // per-cell ink choice for palette modes, with color error diffusion
  let cellInk = palMode ? new Int8Array(n) : null;
  if (palMode) {
    const dif = new RowDiffuser(mw, 3, ERR_CAP, shares(g.aspect), g.mapX), inc = new Float32Array(3);
    for (let r = 0; r < g.rows; r++) {
      const ltr = r % 2 === 0;
      dif.startRow(ltr);
      const s0 = gf.rowStart[r], s1 = gf.rowStart[r + 1];
      for (let q = 0; q < s1 - s0; q++) {
        const i = ltr ? s0 + q : s1 - 1 - q;
        if (isGutter(gf, i)) { dif.skip(); continue; }   // a column gap: an edge, no ink
        const [x0, x1] = boxSpan(gf, i);
        if (diffuse) dif.take(x0, x1, inc); else inc.fill(0);
        const t = [0, 1, 2].map((k) => T[3 * i + k] + inc[k]);
        const lo = reach.cMin[i], hi = reach.cMax[i];
        let bk = 0, ba = 0, be = Infinity;
        if (hi > 0) {
          palette.forEach((Q, k) => {
            const a = Math.min(hi, Math.max(lo, project(t, P, Q)));
            const e = deltaE(mixOf(P, Q, a), t);
            if (e < be) { be = e; bk = k; ba = a; }
          });
        }
        cellInk[i] = bk;
        const m = hi > 0 ? mixOf(P, palette[bk], ba) : P;
        if (diffuse) dif.give(x0, x1, [0, 1, 2].map((k) => t[k] - m[k]));
      }
    }
  }

  // the coverage map each sample needs
  const C = new Float32Array(mw * mh);
  const band = D > 0 ? tooCloseBand(P, D) : null;   // the luminances too close to the background
  // for palettes, the box each map column of each row falls in
  const colBox = palMode ? new Int32Array(g.rows * mw) : null;
  if (palMode) {
    for (let r = 0; r < g.rows; r++) {
      for (let x = 0; x < mw; x++) {
        const i = cellIndexAt(gf, r, (x + 0.5) * gf.rowW / mw);
        colBox[r * mw + x] = i < 0 ? (x < mw / 2 ? gf.rowStart[r] : gf.rowStart[r + 1] - 1) : i;
      }
    }
  }
  for (let y = 0; y < mh; y++) {
    const r = Math.floor(y / g.mapY);
    for (let x = 0; x < mw; x++) {
      const k = y * mw + x, t = [maps.R[k], maps.G[k], maps.B[k]];
      if (palMode) {
        const i = colBox[r * mw + x];
        C[k] = clamp01(project(t, P, palette[cellInk[i]]));
      } else {
        let a = clamp01(aNeed(t, P));
        if (D > 0 && tooClose(t, P, a, band)) {
          // the coverage that fits best with the ink moved apart from the background
          const Q = solveInk(t, P, a), Q2 = separate(Q, P, D);
          if (Q2 !== Q) a = clamp01(project(t, P, Q2));
        }
        C[k] = a;
      }
    }
  }
  const plan = ch
    ? uniformPlan(g, g.prop ? chooseProp(g, C, ch) : chooseChars(g, C, ch.cands, ch), C, s, ch)
    : makePlan(g, chars, C, { ...s, image: { ...s.image, compress: false } });
  if (gf !== g) {
    // the letters' own boxes: their targets, and each its fitting box's ink
    n = g.n;
    T = cellTargets(maps, g);
    if (palMode) {
      const own = new Int8Array(n);
      for (let i = 0; i < n; i++) { const j = cellIndexAt(gf, g.crow[i], g.cx[i] + g.cwid[i] / 2); own[i] = cellInk[j < 0 ? 0 : j]; }
      cellInk = own;
    }
  }

  // inks per cell
  const inks = new Float32Array(3 * n);
  let dE = 0;
  if (palMode) {
    for (let i = 0; i < n; i++) {
      const Q = palette[cellInk[i]];
      inks.set(Q, 3 * i);
      dE += deltaE(mixOf(P, Q, plan.achieved[i]), tOf(T, i));
    }
  } else {
    const dif = new RowDiffuser(mw, 3, ERR_CAP, shares(g.aspect), g.mapX), inc = new Float32Array(3);
    for (let r = 0; r < g.rows; r++) {
      const ltr = r % 2 === 0;
      dif.startRow(ltr);
      const s0 = g.rowStart[r], s1 = g.rowStart[r + 1];
      for (let q = 0; q < s1 - s0; q++) {
        const i = ltr ? s0 + q : s1 - 1 - q;
        if (isGutter(g, i)) { inks.set(P, 3 * i); dE += deltaE(P, tOf(T, i)); dif.skip(); continue; }   // a column gap shows paper
        const [x0, x1] = boxSpan(g, i);
        if (diffuse) dif.take(x0, x1, inc); else inc.fill(0);
        const t = [0, 1, 2].map((k) => T[3 * i + k] + inc[k]);
        const a = plan.achieved[i];
        const Q = a > 1e-6 ? separate(solveInk(t, P, a), P, D) : P;
        inks.set(Q, 3 * i);
        const m = mixOf(P, Q, a);
        dE += deltaE(m, tOf(T, i));
        if (diffuse) dif.give(x0, x1, [0, 1, 2].map((k) => t[k] - m[k]));
      }
    }
  }
  // contrast: letters held at the minimum (or, with your own inks, under it),
  // and each palette ink's lightness difference from the background
  const lp = lstar(lumOf(P));
  let letters = 0, held = 0, under = 0;
  for (let i = 0; i < n; i++) {
    if (plan.glyphs[plan.cellGlyph[i]].empty || plan.achieved[i] <= 1e-6) continue;
    const dl = Math.abs(lstar(lumOf([inks[3 * i], inks[3 * i + 1], inks[3 * i + 2]])) - lp);
    letters++;
    if (D > 0 && dl < D + 0.25) held++;
    if (dl < D - 0.25) under++;
  }
  const contrast = { D, letters, held, under, inkL: palette ? palette.map((Q) => Math.abs(lstar(lumOf(Q)) - lp)) : null };
  plan.color = { mode: col.mode, paper: P, inks, palette, cellInk, dE: dE / n, contrast };
  plan.mapRGB = { ...maps, w: mw, h: mh };
  return plan;
}

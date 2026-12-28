// The letter engine's per-character data, all in cell units (x 0..2, y 0..3,
// y down; see skeletons.js):
//
//   geometry   the skeleton as vertices + segments, and its convex hull
//   template   a grid of distance-to-centerline values, each with its FOOT:
//              the nearest point of the centerline, as (segment, t). Built
//              once per character and resolution and reused for every copy
//              of the character on the poster.
//   coverage   the share of the cell inked at each radius (coverage table)
//   limits     the thickest radius that keeps the letter's spaces open
//
// THE INK RULE (docs/architecture.md). A point x of a cell is inked when
//   d(x) < R(foot(x))   and   it is more than `margin` inside the cell,
// where d is the distance to the centerline and R is the stroke radius set
// for that point OF THE CENTERLINE. Taking R at the foot rather than at x makes
// every stroke a true variable-width brush stroke with smooth edges. The
// preview and the export both evaluate exactly this.

import { skeleton, parseSet, glyphWidth } from './skeletons.js';
import { components } from './edt.js';

/** Beyond this distance nothing is ever inked; the template stores DMAX there. */
export const DMAX = 1.0;

/** Coverage tables are measured on cell-centered samples at this many per unit. */
export const TABLE_RES = 64;

/** Hull points closer than this to the hull's edge do not count as open space. */
const HULL_EDGE = 0.12;
/** An open space shallower than this is a sliver, not a counter or bay. */
const SLIVER = 0.25;
/** An open space smaller than this (units^2, as open at the thinnest) is a
 *  pocket -- beside an ascender, under R's bowl -- not a counter or bay. */
const POCKET = 0.2;
/** ...and when the way round is longer than the way across by this much
 *  (units): a stem's short overhang beside a bowl (b, p, g) is no mouth. */
const DETOUR = 1.2;
/** Vertices this close are joined in the skeleton graph (crossings, junctions). */
const LINK = 0.05;
/** A stroke end "faces" a point of its own stroke when the way round is this many times the way across. */
const MOUTH = 2.5;
/** Strokes closer than this touch. */
const TOUCH = 0.02;

// ---------- geometry ----------

const geoCache = new Map();

/**
 * @returns {{ch, cap, verts: Float64Array, segA: Uint16Array, segB: Uint16Array,
 *   segStroke: Uint16Array, nStrokes, length: number, vertWeight: Float64Array,
 *   hull: number[] | null}}
 *   vertWeight[k] is the centerline length that vertex k stands for (half of
 *   each segment beside it); a dot stands for a length of 1 step.
 */
export function geometry(ch, set) {
  const key = set + ':' + ch;
  let g = geoCache.get(key);
  if (g) return g;
  const sk = skeleton(ch, set);
  if (!sk) return null;
  const vx = [], sa = [], sb = [], ss = [];
  sk.strokes.forEach((pts, si) => {
    const base = vx.length / 2;
    for (const v of pts) vx.push(v);
    const n = pts.length / 2;
    if (n === 1) { sa.push(base); sb.push(base); ss.push(si); }
    for (let k = 0; k + 1 < n; k++) { sa.push(base + k); sb.push(base + k + 1); ss.push(si); }
  });
  const verts = Float64Array.from(vx);
  const nv = verts.length / 2;
  const vertWeight = new Float64Array(nv);
  let length = 0;
  for (let s = 0; s < sa.length; s++) {
    const a = sa[s], b = sb[s];
    const L = Math.hypot(verts[2 * b] - verts[2 * a], verts[2 * b + 1] - verts[2 * a + 1]);
    if (a === b) { vertWeight[a] += 0.04; length += 0.04; continue; }
    vertWeight[a] += L / 2; vertWeight[b] += L / 2; length += L;
  }
  g = {
    ch, cap: sk.cap, verts, segA: Uint16Array.from(sa), segB: Uint16Array.from(sb),
    segStroke: Uint16Array.from(ss), nStrokes: sk.strokes.length, length, vertWeight,
    hull: convexHull(verts),
  };
  geoCache.set(key, g);
  return g;
}

/** Monotone-chain convex hull, [x0, y0, x1, y1, ...] counter-clockwise; null if degenerate. */
function convexHull(v) {
  const P = [];
  for (let i = 0; i < v.length; i += 2) P.push([v[i], v[i + 1]]);
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of P) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop();
    lower.push(p);
  }
  for (let i = P.length - 1; i >= 0; i--) {
    const p = P[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop();
    upper.push(p);
  }
  const h = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (h.length < 3) return null;
  let area = 0;
  for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; area += a[0] * b[1] - b[0] * a[1]; }
  if (Math.abs(area) < 1e-6) return null;
  return h.flat();
}

/** Signed distance to the hull's edge: positive inside. */
function hullDistance(h, x, y) {
  let inside = true, best = Infinity;
  const n = h.length / 2;
  for (let i = 0; i < n; i++) {
    const ax = h[2 * i], ay = h[2 * i + 1], bx = h[(2 * i + 2) % h.length], by = h[(2 * i + 3) % h.length];
    // monotone chain in y-down coordinates: interior is where the cross product is >= 0
    const cr = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cr < 0) inside = false;
    best = Math.min(best, segDist(x, y, ax, ay, bx, by).d);
  }
  return inside ? best : -best;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + t * dx - px, ey = ay + t * dy - py;
  return { d: Math.sqrt(ex * ex + ey * ey), t };
}

/**
 * Distance to the centerline at (x, y), with its foot. Brute force over the
 * segments; templates call this once per grid point and cache the result.
 */
export function nearest(g, x, y) {
  let best = DMAX, bs = 0, bt = 0;
  const V = g.verts, A = g.segA, B = g.segB;
  for (let s = 0; s < A.length; s++) {
    const a = A[s], b = B[s];
    const ax = V[2 * a], ay = V[2 * a + 1];
    const dx = V[2 * b] - ax, dy = V[2 * b + 1] - ay, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + t * dx - x, ey = ay + t * dy - y;
    const d2 = ex * ex + ey * ey;
    if (d2 < best * best) { best = Math.sqrt(d2); bs = s; bt = t; }
  }
  return { d: best, s: bs, t: bt };
}

// ---------- templates ----------

const tplCache = new Map();

/**
 * The distance-and-foot grid of one character at `res` points per unit. Grid
 * point (i, j) is at (i / res, j / res), i = 0..2res, j = 0..3res.
 * @returns {{ch, res, W, H, d: Float32Array, seg: Uint16Array, t: Uint8Array}}
 */
export function template(ch, set, res) {
  const key = `${set}:${ch}:${res}`;
  let tp = tplCache.get(key);
  if (tp) return tp;
  const g = geometry(ch, set);
  const wu = glyphWidth(ch, set);   // cell width in units (2 at the usual 2 x 3; a letter's own when proportional)
  const W = Math.round(wu * res) + 1, H = 3 * res + 1;
  const d = new Float32Array(W * H).fill(DMAX), seg = new Uint16Array(W * H), t = new Uint8Array(W * H);
  const V = g.verts, A = g.segA, B = g.segB;
  // per segment, visit only the grid points within DMAX of it
  for (let s = 0; s < A.length; s++) {
    const a = A[s], b = B[s];
    const ax = V[2 * a], ay = V[2 * a + 1], bx = V[2 * b], by = V[2 * b + 1];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - DMAX) * res));
    const i1 = Math.min(W - 1, Math.ceil((Math.max(ax, bx) + DMAX) * res));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - DMAX) * res));
    const j1 = Math.min(H - 1, Math.ceil((Math.max(ay, by) + DMAX) * res));
    for (let j = j0; j <= j1; j++) {
      const y = j / res;
      for (let i = i0; i <= i1; i++) {
        const x = i / res, k = j * W + i;
        let u = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = ax + u * dx - x, ey = ay + u * dy - y;
        const dd = Math.sqrt(ex * ex + ey * ey);
        if (dd < d[k]) { d[k] = dd; seg[k] = s; t[k] = Math.round(u * 255); }
      }
    }
  }
  tp = { ch, res, W, H, wu, d, seg, t };
  tplCache.set(key, tp);
  return tp;
}

/** Forget cached templates (the export's fine ones are large). */
export function dropTemplates(res = null) {
  for (const k of [...tplCache.keys()]) if (res === null || k.endsWith(':' + res)) tplCache.delete(k);
}

// ---------- coverage ----------

const sampleCache = new Map();

/** A fixed pseudo-random number in (0, 1) for integer n (integer hash). */
function jitter(n) {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return ((h >>> 0) + 0.5) / 4294967296;
}

/**
 * Samples at TABLE_RES, one per small square, each at a fixed pseudo-random
 * spot within its square (stratified sampling). Square centers would line up
 * with every straight stroke, so a whole row of samples would cross the
 * stroke's edge at once and the table would rise in steps of 1%.
 */
function tableSamples(ch, set) {
  const key = set + ':' + ch;
  let s = sampleCache.get(key);
  if (s) return s;
  const g = geometry(ch, set);
  const wu = glyphWidth(ch, set);
  const nx = Math.round(wu * TABLE_RES), ny = 3 * TABLE_RES, N = nx * ny;
  const d = new Float32Array(N), cd = new Float32Array(N), hd = new Float32Array(N);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = (i + jitter(2 * k)) / TABLE_RES, y = (j + jitter(2 * k + 1)) / TABLE_RES;
      d[k] = g.verts.length ? nearest(g, x, y).d : DMAX;
      cd[k] = Math.min(x, wu - x, y, 3 - y);
      hd[k] = g.hull ? hullDistance(g.hull, x, y) : -1;
    }
  }
  s = { nx, ny, N, d, cd, hd };
  sampleCache.set(key, s);
  return s;
}

/**
 * The coverage table of one character for a given edge margin: coverage(R)
 * is the share of the whole cell inked at a uniform radius R.
 * @returns {{N, sorted: Float32Array, cov(R): number, radius(c): number}}
 */
const tableCache = new Map();
export function coverageTable(ch, set, margin) {
  const key = `${set}:${ch}:${margin}`;
  let tb = tableCache.get(key);
  if (!tb) {
    if (tableCache.size > 2000) tableCache.clear();
    tb = buildTable(ch, set, margin);
    tableCache.set(key, tb);
  }
  return tb;
}

function buildTable(ch, set, margin) {
  const s = tableSamples(ch, set);
  const keep = [];
  for (let k = 0; k < s.N; k++) if (s.cd[k] > margin && s.d[k] < DMAX) keep.push(s.d[k]);
  const sorted = Float32Array.from(keep).sort();
  const N = s.N;
  const cov = (R) => {
    let lo = 0, hi = sorted.length; // count of sorted < R
    while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < R) lo = m + 1; else hi = m; }
    return lo / N;
  };
  // inverse: the smallest R whose coverage reaches c, interpolated between samples
  const radius = (c) => {
    const q = c * N;
    if (q <= 0) return 0;
    if (q >= sorted.length) return sorted.length ? sorted[sorted.length - 1] : 0;
    const k = Math.floor(q), f = q - k;
    const a = k > 0 ? sorted[k - 1] : 0, b = sorted[k];
    return a + (b - a) * f;
  };
  return { N, sorted, cov, radius };
}

/**
 * The thickest radius that keeps the letter's spaces open by `gap`, in units,
 * and why. Three kinds of limit, the smallest wins:
 *  - cap       the character's own largest radius (MAX_R unless overridden)
 *  - space     every open space inside the skeleton's convex hull (a counter
 *              as in A or 8, or a bay as between E's bars) keeps a point at
 *              least R + gap/2 from the centerline, i.e. a gap-wide disc of
 *              paper. Points hugging the hull's edge, and spaces shallower
 *              than SLIVER, do not count.
 *  - apart     strokes that do not touch, directly or through other strokes
 *              (i and its dot, the bars of =), stay a gap apart
 *  - mouth     a free stroke end stays a gap from any point of the
 *              skeleton much further away going round (along the strokes,
 *              through junctions) than across: the mouth of c or G; closed,
 *              it reads as o or O
 * Open spaces smaller than POCKET (beside an ascender, under R's bowl) are
 * left to fill: closing them does not change which letter it is.
 * @param rThin  the thinnest radius; a space must be open at that radius to count
 */
const limitCache = new Map();
export function legibilityLimit(ch, set, rThin, gap) {
  const key = `${set}:${ch}:${rThin}:${gap}`;
  let r = limitCache.get(key);
  if (!r) {
    if (limitCache.size > 2000) limitCache.clear();
    r = computeLimit(ch, set, rThin, gap);
    limitCache.set(key, r);
  }
  return r;
}

function computeLimit(ch, set, rThin, gap) {
  const g = geometry(ch, set);
  const s = tableSamples(ch, set);
  let rLim = g.cap, why = 'cap';
  if (g.hull) {
    const mask = new Uint8Array(s.N);
    for (let k = 0; k < s.N; k++) mask[k] = s.hd[k] >= HULL_EDGE && s.d[k] >= rThin + gap / 2 ? 1 : 0;
    const { id, sizes } = components(mask, s.nx, s.ny);
    const maxd = new Float64Array(sizes.length);
    for (let k = 0; k < s.N; k++) if (id[k] >= 0 && s.d[k] > maxd[id[k]]) maxd[id[k]] = s.d[k];
    const cellArea = 1 / (TABLE_RES * TABLE_RES);
    for (let c = 0; c < sizes.length; c++) {
      const m = maxd[c];
      // areas shrink with the cell's width, so the pocket size does too
      if (m < SLIVER || sizes[c] * cellArea < POCKET * parseSet(set).sx) continue;
      if (m - gap / 2 < rLim) { rLim = m - gap / 2; why = 'space'; }
    }
  }
  // strokes that touch, directly or through others, form one group
  const n = g.nStrokes, D = [];
  const group = Array.from({ length: n }, (_, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  for (let a = 0; a < n; a++) {
    D[a] = [];
    for (let b = 0; b < n; b++) D[a][b] = a === b ? 0 : b < a ? D[b][a] : Math.min(strokeDistance(g, a, b), strokeDistance(g, b, a));
  }
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (D[a][b] <= TOUCH) group[root(a)] = root(b);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (root(a) === root(b)) continue;
      if ((D[a][b] - gap) / 2 < rLim) { rLim = (D[a][b] - gap) / 2; why = 'apart'; }
    }
  }
  // mouths: a free stroke end keeps a gap from any point of the skeleton
  // that is much further away going round the skeleton than going across
  // (the mouth of c, C, G, 5, s). "Going round" is the shortest path along
  // the strokes, through junctions and crossings, so a bar crossing a stem
  // (4, &) is not a mouth.
  const V = g.verts, nv = V.length / 2;
  const geo = skeletonPaths(g);
  for (const e of geo.ends) {
    const dist = geo.from(e);
    for (let q = 0; q < nv; q++) {
      const d = Math.hypot(V[2 * q] - V[2 * e], V[2 * q + 1] - V[2 * e + 1]);
      if (dist[q] > MOUTH * d && dist[q] - d > DETOUR && (d - gap) / 2 < rLim) { rLim = (d - gap) / 2; why = 'mouth'; }
    }
  }
  if (rLim < rThin) { rLim = rThin; why += ' (below the thinnest)'; }
  return { rLim, why };
}

/**
 * The skeleton as a graph: vertices, joined along each stroke and wherever
 * two vertices are within LINK (junctions and crossings). `ends` are the free
 * stroke ends (degree 1 and not near any other part); from(v) is the
 * shortest path length from v to every vertex (Dijkstra).
 */
function skeletonPaths(g) {
  if (g._paths) return g._paths;
  const V = g.verts, nv = V.length / 2;
  const adj = Array.from({ length: nv }, () => []);
  const link = (a, b, w) => { adj[a].push([b, w]); adj[b].push([a, w]); };
  for (let s = 0; s < g.segA.length; s++) {
    const a = g.segA[s], b = g.segB[s];
    if (a !== b) link(a, b, Math.hypot(V[2 * b] - V[2 * a], V[2 * b + 1] - V[2 * a + 1]));
  }
  const alongDeg = adj.map((x) => x.length);
  for (let a = 0; a < nv; a++) {
    for (let b = a + 1; b < nv; b++) {
      const d = Math.hypot(V[2 * b] - V[2 * a], V[2 * b + 1] - V[2 * a + 1]);
      if (d < LINK && !adj[a].some(([q]) => q === b)) link(a, b, d);
    }
  }
  // crossings that fall between vertices (stretched letters space them out):
  // join the crossing segments' ends to each other
  const S = g.segA.length;
  for (let s = 0; s < S; s++) {
    const p0 = g.segA[s], p1 = g.segB[s];
    if (p0 === p1) continue;
    for (let t = s + 1; t < S; t++) {
      const q0 = g.segA[t], q1 = g.segB[t];
      if (q0 === q1 || q0 === p0 || q0 === p1 || q1 === p0 || q1 === p1) continue;
      if (segSegDist(V, p0, p1, q0, q1) > 0) continue;
      for (const u of [p0, p1]) for (const v of [q0, q1]) {
        if (!adj[u].some(([w]) => w === v)) link(u, v, Math.hypot(V[2 * v] - V[2 * u], V[2 * v + 1] - V[2 * u + 1]));
      }
    }
  }
  const ends = [];
  for (let v = 0; v < nv; v++) {
    if (alongDeg[v] !== 1) continue;
    // free: no vertex within LINK other than its own stroke neighbors nearby
    let free = true;
    for (let s = 0; s < g.segA.length && free; s++) {
      const a = g.segA[s], b = g.segB[s];
      if (a === v || b === v) continue;
      if (segDist(V[2 * v], V[2 * v + 1], V[2 * a], V[2 * a + 1], V[2 * b], V[2 * b + 1]).d < TOUCH) {
        // a segment of its own stroke right beside it is not a junction
        if (g.segStroke[s] === strokeOfVertex(g, v) && Math.abs(a - v) < 4) continue;
        free = false;
      }
    }
    if (free) ends.push(v);
  }
  const from = (src) => {
    const dist = new Float64Array(nv).fill(Infinity);
    const done = new Uint8Array(nv);
    dist[src] = 0;
    for (let it = 0; it < nv; it++) {
      let u = -1, best = Infinity;
      for (let k = 0; k < nv; k++) if (!done[k] && dist[k] < best) { best = dist[k]; u = k; }
      if (u < 0) break;
      done[u] = 1;
      for (const [w, c] of adj[u]) if (dist[u] + c < dist[w]) dist[w] = dist[u] + c;
    }
    return dist;
  };
  g._paths = { ends, from };
  return g._paths;
}

function strokeOfVertex(g, k) { vertexInStroke(g, k, -1); return g._vs[k]; }

/**
 * The closest two strokes come, segment against segment: 0 where they cross.
 * (Vertex against segment missed crossings that fall between vertices, as in
 * a stretched X, whose strokes then counted as apart.)
 */
function strokeDistance(g, a, b) {
  let best = Infinity;
  const V = g.verts, A = g.segA, B = g.segB;
  for (let s = 0; s < A.length; s++) {
    if (g.segStroke[s] !== a) continue;
    for (let t = 0; t < A.length; t++) {
      if (g.segStroke[t] !== b) continue;
      const r = segSegDist(V, A[s], B[s], A[t], B[t]);
      if (r < best) best = r;
      if (best === 0) return 0;
    }
  }
  return best;
}

/** Distance between segments p0-p1 and q0-q1 (vertex indices into V): 0 if they cross. */
function segSegDist(V, p0, p1, q0, q1) {
  const ax = V[2 * p0], ay = V[2 * p0 + 1], bx = V[2 * p1], by = V[2 * p1 + 1];
  const cx = V[2 * q0], cy = V[2 * q0 + 1], dx = V[2 * q1], dy = V[2 * q1 + 1];
  const cross = (ox, oy, px, py, qx, qy) => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  const d1 = cross(ax, ay, bx, by, cx, cy), d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay), d4 = cross(cx, cy, dx, dy, bx, by);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(
    segDist(ax, ay, cx, cy, dx, dy).d, segDist(bx, by, cx, cy, dx, dy).d,
    segDist(cx, cy, ax, ay, bx, by).d, segDist(dx, dy, ax, ay, bx, by).d);
}

function vertexInStroke(g, k, a) {
  if (!g._vs) {
    g._vs = new Int16Array(g.verts.length / 2).fill(-1);
    for (let s = 0; s < g.segA.length; s++) { g._vs[g.segA[s]] = g.segStroke[s]; g._vs[g.segB[s]] = g.segStroke[s]; }
  }
  return g._vs[k] === a;
}


const patternCache = new Map();

/**
 * Where a character's ink falls at a uniform radius: the inked share of each
 * of nx x ny equal parts of the cell (row-major), measured on the coverage
 * table's samples. Their mean is coverageTable(...).cov(R). Used to pick the
 * character whose shape best matches a patch of the image.
 */
export function patternAt(ch, set, R, margin, nx, ny) {
  const key = `${set}:${ch}:${R}:${margin}:${nx}:${ny}`;
  let p = patternCache.get(key);
  if (p) return p;
  if (patternCache.size > 4000) patternCache.clear();
  const s = tableSamples(ch, set);
  p = new Float32Array(nx * ny);
  const cnt = new Float32Array(nx * ny);
  for (let j = 0; j < s.ny; j++) {
    const py = Math.min(ny - 1, Math.floor(j * ny / s.ny));
    for (let i = 0; i < s.nx; i++) {
      const k = j * s.nx + i, q = py * nx + Math.min(nx - 1, Math.floor(i * nx / s.nx));
      cnt[q]++;
      if (s.d[k] < R && s.cd[k] > margin) p[q]++;
    }
  }
  for (let q = 0; q < p.length; q++) p[q] /= cnt[q];
  patternCache.set(key, p);
  return p;
}

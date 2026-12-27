// Fitting cubic Béziers to traced outlines (Schneider, "An algorithm for
// automatically fitting digitized curves", Graphics Gems, 1990).
//
// A loop is first cut at its corners -- where a stroke meets the cell's edge
// margin, or two strokes meet -- so that no curve has to round one off. Each
// piece is fitted with end tangents taken from its own points; a smooth loop
// is cut in two and fitted with tangents that agree at the joins. A piece
// whose fit misses any point by more than the tolerance is split at its worst
// point and both halves fitted again.

const CORNER_DEG = 40;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };

function bez(c, t) {
  const s = 1 - t;
  return [
    s * s * s * c[0][0] + 3 * s * s * t * c[1][0] + 3 * s * t * t * c[2][0] + t * t * t * c[3][0],
    s * s * s * c[0][1] + 3 * s * s * t * c[1][1] + 3 * s * t * t * c[2][1] + t * t * t * c[3][1],
  ];
}

function newton(c, p, u) {
  const s = 1 - u;
  const q = bez(c, u);
  const d1 = [
    3 * (s * s * (c[1][0] - c[0][0]) + 2 * s * u * (c[2][0] - c[1][0]) + u * u * (c[3][0] - c[2][0])),
    3 * (s * s * (c[1][1] - c[0][1]) + 2 * s * u * (c[2][1] - c[1][1]) + u * u * (c[3][1] - c[2][1])),
  ];
  const d2 = [
    6 * (s * (c[2][0] - 2 * c[1][0] + c[0][0]) + u * (c[3][0] - 2 * c[2][0] + c[1][0])),
    6 * (s * (c[2][1] - 2 * c[1][1] + c[0][1]) + u * (c[3][1] - 2 * c[2][1] + c[1][1])),
  ];
  const diff = sub(q, p);
  const num = dot(diff, d1), den = dot(d1, d1) + dot(diff, d2);
  if (Math.abs(den) < 1e-12) return u;
  const r = u - num / den;
  return r < 0 ? 0 : r > 1 ? 1 : r;
}

function generate(P, u, t1, t2) {
  const p0 = P[0], p3 = P[P.length - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < P.length; i++) {
    const t = u[i], s = 1 - t;
    const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    const A1 = mul(t1, b1), A2 = mul(t2, b2);
    c00 += dot(A1, A1); c01 += dot(A1, A2); c11 += dot(A2, A2);
    const tmp = sub(P[i], add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(A1, tmp); x1 += dot(A2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  const seg = len(sub(p3, p0));
  let a1 = 0, a2 = 0;
  if (Math.abs(det) > 1e-12) { a1 = (x0 * c11 - x1 * c01) / det; a2 = (c00 * x1 - c01 * x0) / det; }
  const eps = 1e-6 * seg;
  if (!(a1 > eps) || !(a2 > eps) || a1 > 3 * seg || a2 > 3 * seg) a1 = a2 = seg / 3;
  return [p0, add(p0, mul(t1, a1)), add(p3, mul(t2, a2)), p3];
}

function maxError(P, c, u) {
  let worst = 0, at = P.length >> 1;
  for (let i = 1; i < P.length - 1; i++) {
    const q = bez(c, u[i]);
    const d = (q[0] - P[i][0]) ** 2 + (q[1] - P[i][1]) ** 2;
    if (d >= worst) { worst = d; at = i; }
  }
  return { worst, at };
}

function chordParams(P) {
  const u = [0];
  for (let i = 1; i < P.length; i++) u.push(u[i - 1] + len(sub(P[i], P[i - 1])));
  const L = u[u.length - 1] || 1;
  return u.map((v) => v / L);
}

function tangentAt(P, i, dir) {
  // over up to 3 points, toward `dir` (+1 forward, -1 backward)
  const n = P.length;
  const j = Math.max(0, Math.min(n - 1, i + dir * Math.min(3, n - 1)));
  return unit(sub(P[j], P[i]));
}

function fitPiece(P, t1, t2, tol2, out) {
  if (P.length === 2) { out.push(['L', P[1]]); return; }
  let u = chordParams(P);
  let c = generate(P, u, t1, t2);
  let { worst, at } = maxError(P, c, u);
  if (worst < tol2) { out.push(['C', c[1], c[2], c[3]]); return; }
  if (worst < 16 * tol2) {
    for (let it = 0; it < 6; it++) {
      u = u.map((v, i) => newton(c, P[i], v));
      c = generate(P, u, t1, t2);
      ({ worst, at } = maxError(P, c, u));
      if (worst < tol2) { out.push(['C', c[1], c[2], c[3]]); return; }
    }
  }
  at = Math.max(1, Math.min(P.length - 2, at));
  const tc = unit(sub(P[Math.max(0, at - 1)], P[Math.min(P.length - 1, at + 1)]));
  fitPiece(P.slice(0, at + 1), t1, tc, tol2, out);
  fitPiece(P.slice(at), mul(tc, -1), t2, tol2, out);
}

/**
 * Fit one closed loop.
 * @param L    flat [x0, y0, ...], closed (last point not repeated)
 * @param tol  largest distance from any traced point to the curve
 * @returns {{start: [x, y], segs: Array<['L', p] | ['C', c1, c2, p]>}}
 */
export function fitLoop(L, tol) {
  let P = [];
  for (let i = 0; i < L.length; i += 2) {
    const p = [L[i], L[i + 1]];
    if (!P.length || len(sub(p, P[P.length - 1])) > 1e-6) P.push(p);
  }
  if (P.length > 1 && len(sub(P[0], P[P.length - 1])) <= 1e-6) P.pop();
  const n = P.length;
  if (n < 3) return { start: P[0], segs: P.slice(1).map((p) => ['L', p]) };

  // corners: the turn between the directions to points ~2 steps away
  const turn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = unit(sub(P[i], P[(i - 2 + n) % n])), b = unit(sub(P[(i + 2) % n], P[i]));
    turn[i] = Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 180 / Math.PI;
  }
  const corners = [];
  for (let i = 0; i < n; i++) {
    if (turn[i] < CORNER_DEG) continue;
    let peak = true;
    for (let k = -2; k <= 2 && peak; k++) if (k && turn[(i + k + n) % n] > turn[i] + (k > 0 ? 0 : 1e-12)) peak = false;
    if (peak) corners.push(i);
  }
  const tol2 = tol * tol;
  const segs = [];
  if (!corners.length) {
    const h = n >> 1;
    const ring = (i) => P[(i + n) % n];
    const tan0 = unit(sub(ring(1), ring(-1))), tanH = unit(sub(ring(h + 1), ring(h - 1)));
    fitPiece(P.slice(0, h + 1), tan0, mul(tanH, -1), tol2, segs);
    fitPiece(P.slice(h).concat([P[0]]), tanH, mul(tan0, -1), tol2, segs);
    return { start: P[0], segs };
  }
  const start = corners[0];
  for (let q = 0; q < corners.length; q++) {
    const a = corners[q], b = corners[(q + 1) % corners.length];
    const piece = [];
    for (let i = a; ; i = (i + 1) % n) { piece.push(P[i]); if (i === b && piece.length > 1) break; if (piece.length > n + 1) break; }
    fitPiece(piece, tangentAt(piece, 0, 1), tangentAt(piece, piece.length - 1, -1), tol2, segs);
  }
  return { start: P[start], segs };
}

/** Points along a fitted loop (for area and agreement tests). */
export function flattenFitted(F, per = 12) {
  const out = [F.start[0], F.start[1]];
  let cur = F.start;
  for (const s of F.segs) {
    if (s[0] === 'L') { out.push(s[1][0], s[1][1]); cur = s[1]; continue; }
    const c = [cur, s[1], s[2], s[3]];
    for (let k = 1; k <= per; k++) { const p = bez(c, k / per); out.push(p[0], p[1]); }
    cur = s[3];
  }
  out.length -= 2; // closed: drop the repeated start
  return Float64Array.from(out);
}

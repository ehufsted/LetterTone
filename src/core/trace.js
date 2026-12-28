// Tracing one letter cell into outlines for export.
//
// The cell's ink field f (the same rule as render.js) is sampled on the
// character's template grid at export resolution, so no interpolation of the
// template is needed. Marching squares finds the f = 0 line with linear
// interpolation along each edge, which is accurate to well under the fitting
// tolerance because f is a smooth distance difference. The grid is padded
// with paper, so every loop closes inside the cell.
//
// Loops keep ink on their LEFT in y-down coordinates: outer outlines and the
// outlines of counters come out with opposite signed areas, so even-odd
// filling draws them right without knowing which encloses which. Specks of
// ink smaller than half a thinnest-stroke dot and holes smaller than a
// gap-wide dot are dropped (a dropped hole fills in).

/** Export sampling pitch in mm. The edge error of linear interpolation at
 *  this pitch is far below the 0.02 mm fitting tolerance. */
export const SAMPLE_MM = 0.04;

/** Template resolution (points per unit) for a unit of `unitMm`. */
export const exportRes = (unitMm) => Math.max(24, Math.ceil(unitMm / SAMPLE_MM));

// reused buffers, grown as needed
let buf = { n: 0 };
function buffers(n) {
  if (buf.n < n) {
    buf = { n, f: new Float32Array(n), next: new Int32Array(2 * n), px: new Float32Array(2 * n), py: new Float32Array(2 * n) };
  }
  return buf;
}

/**
 * Fill the padded field of one cell. Returns the padded width and height.
 * @param tp     the character's template at export resolution
 * @param ge     its geometry (segA, segB)
 * @param Rv     vertex radii (effective), offset `o`
 * @param margin edge margin, units; shrink: radius taken off (ink spread)
 */
export function cellField(tp, ge, Rv, o, margin, shrink) {
  const W = tp.W, H = tp.H, PW = W + 2, PH = H + 2;
  const { f } = buffers(PW * PH);
  f.fill(-1, 0, PW * PH);
  const res = tp.res, A = ge.segA, B = ge.segB;
  for (let j = 0; j < H; j++) {
    const v = j / res, ev = Math.min(v, 3 - v);
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      const d = tp.d[k];
      const u = i / res;
      const e = Math.min(u, tp.wu - u, ev) - margin;
      if (d >= 0.999) { f[(j + 1) * PW + i + 1] = Math.min(-0.001, e); continue; }
      const s = tp.seg[k];
      const ra = Rv[o + A[s]], rb = Rv[o + B[s]];
      const val = ra + (rb - ra) * tp.t[k] / 255 - shrink - d;
      f[(j + 1) * PW + i + 1] = val < e ? val : e;
    }
  }
  return { PW, PH };
}

/**
 * Marching squares on the padded field. Ink is f > 0.
 * @returns {Array<Float64Array>} loops of [x0, y0, x1, y1, ...] in padded grid units
 */
export function marchLoops(PW, PH) {
  const { f, next, px, py } = buffers(PW * PH);
  const nE = PW * PH;                    // horizontal edges 0..nE-1, vertical nE..2nE-1
  const starts = [];
  const H_ = (i, j) => j * PW + i, V_ = (i, j) => nE + j * PW + i;
  const setPt = (e, xa, ya, va, xb, yb, vb) => {
    const t = va / (va - vb);
    px[e] = xa + t * (xb - xa); py[e] = ya + t * (yb - ya);
  };
  for (let j = 0; j + 1 < PH; j++) {
    for (let i = 0; i + 1 < PW; i++) {
      const v0 = f[j * PW + i], v1 = f[j * PW + i + 1], v2 = f[(j + 1) * PW + i + 1], v3 = f[(j + 1) * PW + i];
      const c = (v0 > 0 ? 1 : 0) | (v1 > 0 ? 2 : 0) | (v2 > 0 ? 4 : 0) | (v3 > 0 ? 8 : 0);
      if (c === 0 || c === 15) continue;
      // edges: 0 top (tl->tr), 1 right (tr->br), 2 bottom (br->bl), 3 left (bl->tl)
      const keys = [H_(i, j), V_(i + 1, j), H_(i, j + 1), V_(i, j)];
      const inn = [c & 1, c & 2, c & 4, c & 8].map(Boolean);
      const vv = [v0, v1, v2, v3];
      const cx = [i, i + 1, i + 1, i], cy = [j, j, j + 1, j + 1];
      const pt = (e) => { const a = e, b = (e + 1) & 3; setPt(keys[e], cx[a], cy[a], vv[a], cx[b], cy[b], vv[b]); };
      let pairs;
      if (c === 5 || c === 10) {
        const centerIn = (v0 + v1 + v2 + v3) / 4 > 0;
        pairs = [0, 1, 2, 3].filter((q) => inn[q] !== centerIn).map((q) => [(q + 3) & 3, q]);
      } else {
        const cr = [0, 1, 2, 3].filter((e) => inn[e] !== inn[(e + 1) & 3]);
        pairs = [cr];
      }
      for (const [e1, e2] of pairs) {
        // ink on the left: from the crossed edge whose first corner is ink
        const [from, to] = inn[e1] ? [e1, e2] : [e2, e1];
        pt(from); pt(to);
        next[keys[from]] = keys[to] + 1;  // +1 so 0 means "none"
        starts.push(keys[from]);
      }
    }
  }
  const loops = [];
  for (const s of starts) {
    if (!next[s]) continue;
    const pts = [];
    let k = s;
    for (let guard = 0; guard < 4 * nE; guard++) {
      const nx = next[k];
      if (!nx) break;
      next[k] = 0;
      pts.push(px[k], py[k]);
      k = nx - 1;
      if (k === s) break;
    }
    if (pts.length >= 6) loops.push(Float64Array.from(pts));
  }
  for (const s of starts) next[s] = 0;
  return loops;
}

/** Signed area (shoelace) of a flat loop. */
export function loopArea(P) {
  let a = 0;
  const n = P.length / 2;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    a += P[2 * i] * P[2 * j + 1] - P[2 * j] * P[2 * i + 1];
  }
  return a / 2;
}

/**
 * The outlines of one cell in mm, poster coordinates.
 * @param cell {tp, ge, Rv, o, margin, shrink, ox, oy, unit}: ox, oy = the
 *   cell's top-left in mm
 * @param clean {minInk, minHole}: smallest areas kept, mm^2
 */
export function traceCell(cell, clean) {
  const { tp, ge, Rv, o, margin, shrink, ox, oy, unit } = cell;
  const { PW, PH } = cellField(tp, ge, Rv, o, margin, shrink);
  const raw = marchLoops(PW, PH);
  const s = unit / tp.res;
  const areas = raw.map((L) => {
    for (let k = 0; k < L.length; k += 2) { L[k] = ox + (L[k] - 1) * s; L[k + 1] = oy + (L[k + 1] - 1) * s; }
    return loopArea(L);
  });
  // the largest loop of a cell is always an outer outline: its sign is ink's
  let big = 0;
  for (const a of areas) if (Math.abs(a) > Math.abs(big)) big = a;
  const out = [];
  raw.forEach((L, q) => {
    const a = areas[q], ink = Math.sign(a) === Math.sign(big);
    if (Math.abs(a) < (ink ? clean.minInk : clean.minHole)) return;
    out.push(L);
  });
  return out;
}

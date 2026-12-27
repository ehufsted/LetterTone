// The pixel renderer for the preview, the loupe and PNG export. It tests only
// the pixels asked for, with the same ink rule as the export's tracer
// (glyphs.js): f = min(R(foot) - d, edge distance - margin), ink where f > 0.
//
// Pixels are antialiased by supersampling only where the edge is near: f
// changes by at most about one unit per unit moved, so a pixel whose center
// is further than its half-diagonal from the edge is all ink or all paper.
// When a cell is under ~2.5 pixels wide, letters cannot be told apart anyway
// and each cell is drawn flat at its achieved coverage.
//
// Coverage is averaged linearly (it is light that mixes) and sRGB-encoded at
// the end.

import { template } from './glyphs.js';
import { geometry } from './glyphs.js';
import { encodeSRGB, blur } from './tone.js';

/** Template resolution for on-screen work, points per unit. */
export const PREVIEW_RES = 48;

const ENC = new Uint8ClampedArray(1025);
for (let i = 0; i <= 1024; i++) ENC[i] = Math.round(encodeSRGB(i / 1024));

/** Templates and segment tables for every glyph of a plan, at `res`. */
export function renderKit(plan, res = PREVIEW_RES) {
  return {
    res,
    tpl: plan.glyphs.map((gl) => (gl.empty ? null : template(gl.ch, plan.set, res))),
    geo: plan.glyphs.map((gl) => (gl.empty ? null : geometry(gl.ch, plan.set))),
  };
}

/**
 * Coverage of every pixel of a view, linear 0..1; NaN off the paper.
 * @param view {x0, y0, mpp, w, h}: mm at the top-left pixel corner, mm per pixel
 * @param opts {spread: bool}: draw as the file will be drawn (thinned by the
 *   ink spread) instead of as it should print
 */
export function renderCoverage(plan, g, kit, view, opts = {}) {
  const { x0, y0, mpp, w, h } = view;
  const out = new Float32Array(w * h);
  const { tpl, geo, res } = kit;
  const { cellGlyph, offsets, Rv, achieved } = plan;
  const margin = plan.lim.margin + (opts.spread ? plan.lim.spread : 0);
  const shrink = opts.spread ? plan.lim.spread : 0;
  const unit = g.unit, cw = g.cw, ch = g.ch, cols = g.cols, rows = g.rows;
  const cellPx = cw / mpp;
  const flat = cellPx < 2.5;
  const ss = cellPx < 8 ? 4 : cellPx < 30 ? 3 : 2;
  const thr = 0.75 * mpp / unit + 0.02;
  const left = Math.max(0, -g.bleed), top = Math.max(0, -g.bleed);

  // f at a point in mm; -1 outside the grid or in a blank cell
  const fAt = (x, y) => {
    const gxr = (x - g.gx) / cw, gyr = (y - g.gy) / ch;
    const c = Math.floor(gxr), r = Math.floor(gyr);
    if (c < 0 || r < 0 || c >= cols || r >= rows) return -1;
    const i = r * cols + c, gi = cellGlyph[i];
    const tp = tpl[gi];
    if (!tp) return -1;
    const u = (gxr - c) * 2, v = (gyr - r) * 3;
    const ii = Math.round(u * res), jj = Math.round(v * res);
    const k = jj * tp.W + ii;
    const s = tp.seg[k], ge = geo[gi], o = offsets[i];
    const ra = Rv[o + ge.segA[s]], rb = Rv[o + ge.segB[s]];
    const R = ra + (rb - ra) * tp.t[k] / 255 - shrink;
    const e = Math.min(u, 2 - u, v, 3 - v) - margin;
    const f = R - tp.d[k];
    return f < e ? f : e;
  };

  for (let py = 0; py < h; py++) {
    const y = y0 + (py + 0.5) * mpp;
    for (let px = 0; px < w; px++) {
      const x = x0 + (px + 0.5) * mpp;
      const idx = py * w + px;
      if (x < left || y < top || x > g.W || y > g.H) { out[idx] = NaN; continue; }
      if (flat) {
        const c = Math.floor((x - g.gx) / cw), r = Math.floor((y - g.gy) / ch);
        out[idx] = c < 0 || r < 0 || c >= cols || r >= rows ? 0 : achieved[r * cols + c];
        continue;
      }
      const f = fAt(x, y);
      if (f > thr) { out[idx] = 1; continue; }
      if (f < -thr) { out[idx] = 0; continue; }
      let n = 0;
      for (let sy = 0; sy < ss; sy++) {
        const yy = y0 + (py + (sy + 0.5) / ss) * mpp;
        for (let sx = 0; sx < ss; sx++) if (fAt(x0 + (px + (sx + 0.5) / ss) * mpp, yy) > 0) n++;
      }
      out[idx] = n / (ss * ss);
    }
  }
  return out;
}

/**
 * The view as RGBA: ink black on white paper, off-paper transparent.
 * @param opts.warn      tint cells whose tone the letters cannot reach
 * @param opts.squintMm  blur by this sigma (mm) to show the poster from afar
 */
export function renderView(plan, g, kit, view, opts = {}) {
  let cov, w = view.w, h = view.h;
  const sigPx = (opts.squintMm || 0) / view.mpp;
  if (sigPx > 0.3) {
    // blur at a scale where sigma is a few pixels, then enlarge
    const f = Math.max(1, Math.floor(sigPx / 3));
    const sw = Math.max(1, Math.ceil(w / f)), sh = Math.max(1, Math.ceil(h / f));
    const small = renderCoverage(plan, g, kit, { ...view, mpp: view.mpp * f, w: sw, h: sh }, opts);
    const mask = small.map((v) => (Number.isNaN(v) ? 1 : 0));
    const filled = small.map((v) => (Number.isNaN(v) ? 0 : v));
    const b = blur(filled, sw, sh, sigPx / f);
    cov = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
        const near = Math.min(sh - 1, Math.floor(y / f)) * sw + Math.min(sw - 1, Math.floor(x / f));
        if (mask[near]) { cov[y * w + x] = NaN; continue; }
        cov[y * w + x] = (b[y0 * sw + x0] * (1 - tx) + b[y0 * sw + x1] * tx) * (1 - ty) +
          (b[y1 * sw + x0] * (1 - tx) + b[y1 * sw + x1] * tx) * ty;
      }
    }
  } else {
    cov = renderCoverage(plan, g, kit, view, opts);
  }
  const rgba = new Uint8ClampedArray(w * h * 4);
  const warn = opts.warn ? plan.warn : null;
  for (let i = 0; i < w * h; i++) {
    const c = cov[i];
    if (Number.isNaN(c)) continue;
    const v = ENC[Math.round((1 - Math.min(1, Math.max(0, c))) * 1024)];
    let r = v, gg = v, b = v;
    if (warn) {
      const x = view.x0 + ((i % w) + 0.5) * view.mpp, y = view.y0 + (((i / w) | 0) + 0.5) * view.mpp;
      const cc = Math.floor((x - g.gx) / g.cw), rr = Math.floor((y - g.gy) / g.ch);
      if (cc >= 0 && rr >= 0 && cc < g.cols && rr < g.rows) {
        const wv = warn[rr * g.cols + cc];
        if (wv > 0) { r = 0.55 * r + 0.45 * 230; gg = 0.55 * gg + 0.45 * 60; b = 0.55 * b + 0.45 * 50; }
        else if (wv < 0) { r = 0.55 * r + 0.45 * 40; gg = 0.55 * gg + 0.45 * 120; b = 0.55 * b + 0.45 * 240; }
      }
    }
    rgba[4 * i] = r; rgba[4 * i + 1] = gg; rgba[4 * i + 2] = b; rgba[4 * i + 3] = 255;
  }
  return rgba;
}

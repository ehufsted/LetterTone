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
import { cellIndexAt } from './layout.js';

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
    const gyr = (y - g.gy) / ch, r = Math.floor(gyr);
    const xr = x - g.gx;
    const i = cellIndexAt(g, r, xr);
    if (i < 0) return -1;
    const gi = cellGlyph[i];
    const tp = tpl[gi];
    if (!tp) return -1;
    // the letter sits centered in its box; beyond its own width is paper
    const u = (xr - g.cx[i] - (g.cwid[i] - g.cn[i]) / 2) / unit, v = (gyr - r) * 3;
    if (u < 0 || u > tp.wu) return -1;
    const ii = Math.min(tp.W - 1, Math.round(u * res)), jj = Math.min(tp.H - 1, Math.round(v * res));
    const k = jj * tp.W + ii;
    const s = tp.seg[k], ge = geo[gi], o = offsets[i];
    const ra = Rv[o + ge.segA[s]], rb = Rv[o + ge.segB[s]];
    const R = ra + (rb - ra) * tp.t[k] / 255 - shrink;
    const e = Math.min(u, tp.wu - u, v, 3 - v) - margin;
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
        const i = cellIndexAt(g, Math.floor((y - g.gy) / ch), x - g.gx);
        out[idx] = i < 0 ? 0 : achieved[i];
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
 * Linear RGB of a coverage raster: each pixel mixes the background and its
 * cell's ink by coverage. Black ink on white paper unless the plan has color.
 * Off-paper pixels (NaN coverage) come back NaN.
 */
function colorize(plan, g, view, cov) {
  const { w, h } = view;
  const col = plan.color;
  const P = col ? col.paper : [1, 1, 1], inks = col ? col.inks : null;
  const out = new Float32Array(3 * w * h);
  for (let py = 0; py < h; py++) {
    const y = view.y0 + (py + 0.5) * view.mpp;
    const r = Math.floor((y - g.gy) / g.ch);
    for (let px = 0; px < w; px++) {
      const i = py * w + px, c = cov[i];
      if (Number.isNaN(c)) { out[3 * i] = NaN; continue; }
      let q0 = 0, q1 = 0, q2 = 0;
      if (inks && c > 0) {
        const x = view.x0 + (px + 0.5) * view.mpp;
        const cell = cellIndexAt(g, r, x - g.gx);
        if (cell >= 0) { const k = 3 * cell; q0 = inks[k]; q1 = inks[k + 1]; q2 = inks[k + 2]; }
      }
      out[3 * i] = (1 - c) * P[0] + c * q0; out[3 * i + 1] = (1 - c) * P[1] + c * q1; out[3 * i + 2] = (1 - c) * P[2] + c * q2;
    }
  }
  return out;
}

/**
 * The view as RGBA: the letters' ink on the background (black on white
 * unless the plan has color), off-paper transparent.
 * @param opts.warn      tint cells whose tone the letters cannot reach
 * @param opts.squintMm  blur by this sigma (mm) to show the poster from afar
 */
export function renderView(plan, g, kit, view, opts = {}) {
  const w = view.w, h = view.h;
  let rgb;
  const sigPx = (opts.squintMm || 0) / view.mpp;
  if (sigPx > 0.3) {
    // blur at a scale where sigma is a few pixels, then enlarge
    const f = Math.max(1, Math.floor(sigPx / 3));
    const sw = Math.max(1, Math.ceil(w / f)), sh = Math.max(1, Math.ceil(h / f));
    const sv = { ...view, mpp: view.mpp * f, w: sw, h: sh };
    const small = colorize(plan, g, sv, renderCoverage(plan, g, kit, sv, opts));
    const off = new Uint8Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) off[i] = Number.isNaN(small[3 * i]) ? 1 : 0;
    const P = plan.color ? plan.color.paper : [1, 1, 1];
    const chans = [0, 1, 2].map((k) => blur(Float32Array.from({ length: sw * sh }, (_, i) => (off[i] ? P[k] : small[3 * i + k])), sw, sh, sigPx / f));
    rgb = new Float32Array(3 * w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
        const i = y * w + x;
        if (off[Math.min(sh - 1, Math.floor(y / f)) * sw + Math.min(sw - 1, Math.floor(x / f))]) { rgb[3 * i] = NaN; continue; }
        for (let k = 0; k < 3; k++) {
          const b = chans[k];
          rgb[3 * i + k] = (b[y0 * sw + x0] * (1 - tx) + b[y0 * sw + x1] * tx) * (1 - ty) + (b[y1 * sw + x0] * (1 - tx) + b[y1 * sw + x1] * tx) * ty;
        }
      }
    }
  } else {
    rgb = colorize(plan, g, view, renderCoverage(plan, g, kit, view, opts));
  }
  const rgba = new Uint8ClampedArray(w * h * 4);
  const warn = opts.warn ? plan.warn : null;
  const enc = (v) => ENC[Math.round(Math.min(1, Math.max(0, v)) * 1024)];
  for (let i = 0; i < w * h; i++) {
    if (Number.isNaN(rgb[3 * i])) continue;
    let r = enc(rgb[3 * i]), gg = enc(rgb[3 * i + 1]), b = enc(rgb[3 * i + 2]);
    if (warn) {
      const x = view.x0 + ((i % w) + 0.5) * view.mpp, y = view.y0 + (((i / w) | 0) + 0.5) * view.mpp;
      const cell = cellIndexAt(g, Math.floor((y - g.gy) / g.ch), x - g.gx);
      if (cell >= 0) {
        const wv = warn[cell];
        if (wv > 0) { r = 0.55 * r + 0.45 * 230; gg = 0.55 * gg + 0.45 * 60; b = 0.55 * b + 0.45 * 50; }
        else if (wv < 0) { r = 0.55 * r + 0.45 * 40; gg = 0.55 * gg + 0.45 * 120; b = 0.55 * b + 0.45 * 240; }
      }
    }
    rgba[4 * i] = r; rgba[4 * i + 1] = gg; rgba[4 * i + 2] = b; rgba[4 * i + 3] = 255;
  }
  return rgba;
}

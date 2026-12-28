// From image to wanted ink coverage.
//
// EVERY AVERAGE IS TAKEN IN LINEAR LIGHT. Resampling and smoothing mix light,
// and averaging the stored (gamma-encoded) values instead darkens every
// midtone mix; the letters then come out too light from a distance. The tone
// controls work on lightness (CIE L*), where equal steps look equal, and
// coverage is 1 - linear luminance: the share of paper that ink must hide.

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB-encoded 0..255 from linear 0..1. */
export function encodeSRGB(v) {
  v = v <= 0 ? 0 : v >= 1 ? 1 : v;
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}

/** Linear luminance (Rec. 709 weights) of an RGBA image. Transparent pixels count as white paper. */
export function linearLuma(img) {
  const { width: w, height: h, data } = img;
  const Y = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = 4 * i;
    const y = 0.2126 * LIN[data[p]] + 0.7152 * LIN[data[p + 1]] + 0.0722 * LIN[data[p + 2]];
    const a = data[p + 3] / 255;
    Y[i] = y * a + (1 - a);
  }
  return { w, h, Y };
}

/**
 * The crop of an image that fills a frame of aspect `aspect` (w / h): the
 * largest such rectangle, divided by `zoom`, centered on (cx, cy) as fractions
 * of the image and slid back inside it. The app draws its crop box from this
 * same function, so the two cannot disagree.
 */
export function planCrop(iw, ih, aspect, crop = {}) {
  const zoom = Math.max(1, crop.zoom || 1);
  let w = iw, h = iw / aspect;
  if (h > ih) { h = ih; w = ih * aspect; }
  w /= zoom; h /= zoom;
  let x = (crop.cx ?? 0.5) * iw - w / 2, y = (crop.cy ?? 0.5) * ih - h / 2;
  x = Math.min(Math.max(0, x), iw - w); y = Math.min(Math.max(0, y), ih - h);
  return { x, y, w, h };
}

/**
 * Resample one axis: `n` outputs spanning source [a, a + len) of a line of
 * `m` samples. Shrinking averages each output's footprint by its exact
 * fractional overlap; enlarging interpolates linearly. Returns, per output, a
 * list of (index, weight) as two flat arrays plus offsets.
 */
function axisWeights(m, a, len, n) {
  const idx = [], wt = [], off = [0];
  const step = len / n;
  for (let o = 0; o < n; o++) {
    const x0 = a + o * step, x1 = x0 + step;
    if (step >= 1) {
      let tot = 0;
      for (let k = Math.floor(x0); k < Math.ceil(x1); k++) {
        const w = Math.min(x1, k + 1) - Math.max(x0, k);
        if (w <= 0) continue;
        idx.push(Math.min(m - 1, Math.max(0, k))); wt.push(w); tot += w;
      }
      for (let q = off[o]; q < idx.length; q++) wt[q] /= tot;
    } else {
      const c = (x0 + x1) / 2 - 0.5;
      const k = Math.floor(c), f = c - k;
      idx.push(Math.min(m - 1, Math.max(0, k)), Math.min(m - 1, Math.max(0, k + 1)));
      wt.push(1 - f, f);
    }
    off.push(idx.length);
  }
  return { idx: Int32Array.from(idx), wt: Float32Array.from(wt), off: Int32Array.from(off) };
}

/** Resample the rectangle `r` of a w x h raster to ow x oh (separable). */
export function resample(Y, w, h, r, ow, oh) {
  const X = axisWeights(w, r.x, r.w, ow), V = axisWeights(h, r.y, r.h, oh);
  // rows first, only the rows the vertical pass will read
  const rowsNeeded = new Uint8Array(h);
  for (const k of V.idx) rowsNeeded[k] = 1;
  const tmp = new Float32Array(ow * h);
  for (let y = 0; y < h; y++) {
    if (!rowsNeeded[y]) continue;
    const base = y * w;
    for (let o = 0; o < ow; o++) {
      let s = 0;
      for (let q = X.off[o]; q < X.off[o + 1]; q++) s += X.wt[q] * Y[base + X.idx[q]];
      tmp[y * ow + o] = s;
    }
  }
  const out = new Float32Array(ow * oh);
  for (let o = 0; o < oh; o++) {
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let q = V.off[o]; q < V.off[o + 1]; q++) s += V.wt[q] * tmp[V.idx[q] * ow + x];
      out[o * ow + x] = s;
    }
  }
  return out;
}

/** Separable Gaussian blur, edges clamped; sigma in samples. */
export function blur(A, w, h, sigma) {
  if (!(sigma > 0.05)) return Float32Array.from(A);
  const r = Math.ceil(3 * sigma);
  const k = new Float32Array(2 * r + 1);
  let tot = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); tot += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= tot;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const b = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) { const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i; s += k[i + r] * A[b + xx]; }
      tmp[b + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) { const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i; s += k[i + r] * tmp[yy * w + x]; }
      out[y * w + x] = s;
    }
  }
  return out;
}

// CIE lightness, 0..1
const EPS = 216 / 24389, KAPPA = 24389 / 27;
const toL = (Y) => (Y > EPS ? 116 * Math.cbrt(Y) - 16 : KAPPA * Y) / 100;
const fromL = (L) => { const l = L * 100; return l > KAPPA * EPS ? ((l + 16) / 116) ** 3 : l / KAPPA; };

/**
 * The tone controls, on lightness: contrast about the middle, then
 * brightness, then midtones (a power curve that keeps black and white). Each
 * is -1..1 with 0 meaning no change.
 */
export function toneCurve({ brightness = 0, contrast = 0, midtones = 0 } = {}) {
  const k = Math.exp(1.5 * contrast), g = 2 ** (-1.5 * midtones);
  return (Y) => {
    let L = toL(Math.max(0, Math.min(1, Y)));
    L = (L - 0.5) * k + 0.5 + 0.5 * brightness;
    L = L <= 0 ? 0 : L >= 1 ? 1 : L ** g;
    return fromL(L);
  };
}

/**
 * Tone settings that stretch an image's lightness to the full range: the
 * darkest 1% to black, the lightest 1% to white (contrast and brightness),
 * and the median to middle gray (midtones). The inverse of toneCurve, with
 * each setting clamped to its slider's -1..1 and rounded to its 1% steps.
 * @param Y  linear luminance samples (with no tone settings applied)
 */
export function autoLevels(Y) {
  const step = Math.max(1, Math.floor(Y.length / 200000));
  const L = [];
  for (let i = 0; i < Y.length; i += step) L.push(toL(Math.max(0, Math.min(1, Y[i]))));
  L.sort((a, b) => a - b);
  const at = (q) => L[Math.min(L.length - 1, Math.max(0, Math.round(q * (L.length - 1))))];
  const lo = at(0.01), hi = at(0.99), med = at(0.5);
  const clamp = (v) => Math.round(Math.max(-1, Math.min(1, v)) * 100) / 100;
  if (!(hi - lo > 1e-3)) return { brightness: 0, contrast: 0, midtones: 0 };
  const contrast = clamp(Math.log(1 / (hi - lo)) / 1.5);
  const k = Math.exp(1.5 * contrast);
  // (L - 0.5) k + 0.5 + 0.5 b = 0 at the dark end
  const brightness = clamp(-2 * ((lo - 0.5) * k + 0.5));
  const m = Math.max(0.02, Math.min(0.98, (med - 0.5) * k + 0.5 + 0.5 * brightness));
  // m^g = 0.5, and g = 2^(-1.5 midtones)
  const midtones = clamp(-Math.log2(Math.log(0.5) / Math.log(m)) / 1.5);
  return { brightness, contrast, midtones };
}

/**
 * The wanted coverage map: the crop resampled to mw x mh in linear light,
 * smoothed (sigma in map samples), the tone controls applied, as 1 - Y.
 */
export function coverageMap(luma, rect, mw, mh, image = {}, sigma = 0) {
  let Y = resample(luma.Y, luma.w, luma.h, rect, mw, mh);
  Y = blur(Y, mw, mh, sigma);
  const curve = toneCurve(image);
  const lut = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) lut[i] = 1 - curve(i / 1024);
  const C = new Float32Array(mw * mh);
  for (let i = 0; i < C.length; i++) {
    const q = Math.max(0, Math.min(1, Y[i])) * 1024, k = Math.min(1023, Math.floor(q)), f = q - k;
    C[i] = lut[k] + (lut[k + 1] - lut[k]) * f;
  }
  return C;
}

/**
 * Linear RGB and luminance of an RGBA image, for the color modes.
 * Transparent pixels count as white paper.
 * @returns {{w, h, Y, R, G, B}} Float32Arrays, linear 0..1
 */
export function linearRGB(img) {
  const { width: w, height: h, data } = img;
  const n = w * h, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), Y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = 4 * i, a = data[p + 3] / 255;
    R[i] = LIN[data[p]] * a + (1 - a); G[i] = LIN[data[p + 1]] * a + (1 - a); B[i] = LIN[data[p + 2]] * a + (1 - a);
    Y[i] = 0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i];
  }
  return { w, h, Y, R, G, B };
}

/**
 * The wanted COLOR map: each linear channel resampled and smoothed like
 * coverageMap, with the tone curve applied to every channel (it works on
 * lightness, so on a gray it is exactly coverageMap's), then saturation.
 * @returns {{R, G, B}} linear 0..1, mw x mh
 */
export function colorMaps(img, rect, mw, mh, image = {}, sigma = 0) {
  const curve = toneCurve(image);
  const lut = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) lut[i] = curve(i / 1024);
  const out = {};
  for (const k of ['R', 'G', 'B']) {
    const src = img[k] || img.Y;
    const A = blur(resample(src, img.w, img.h, rect, mw, mh), mw, mh, sigma);
    for (let i = 0; i < A.length; i++) {
      const q = Math.max(0, Math.min(1, A[i])) * 1024, j = Math.min(1023, Math.floor(q)), f = q - j;
      A[i] = lut[j] + (lut[j + 1] - lut[j]) * f;
    }
    out[k] = A;
  }
  saturate(out, image.saturation || 0);
  return out;
}

/**
 * Saturation, -1..1 (0: no change, -1: gray, 1: three times as colorful).
 * Each color moves toward or away from the gray of its own luminance, in
 * linear light, so the luminance (and with it everything black mode sees)
 * stays put wherever no channel clips.
 */
export function saturate(maps, amount) {
  if (!amount) return;
  const f = amount < 0 ? 1 + amount : 1 + 2 * amount;
  const { R, G, B } = maps;
  for (let i = 0; i < R.length; i++) {
    const y = 0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i];
    R[i] = Math.max(0, Math.min(1, y + f * (R[i] - y)));
    G[i] = Math.max(0, Math.min(1, y + f * (G[i] - y)));
    B[i] = Math.max(0, Math.min(1, y + f * (B[i] - y)));
  }
}

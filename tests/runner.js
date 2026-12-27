// Shared harness machinery: output accumulation, pass/fail lines, fixtures.
//
// NOTHING HERE TOUCHES THE DOM. tests/report.js paints the accumulated HTML in a
// browser; run-tests.mjs strips it to text under node/deno. Same test modules both
// ways. (Adapted from ChimeraCollage's runner.)

import { mulberry32 } from '../src/shim/random.js';

const html = [];
export const say = (s) => html.push(s);
export const getHtml = () => html.join('\n');
export const reset = () => { html.length = 0; tally.pass = 0; tally.fail = 0; };

export const num = (v, dp = 3) => (isFinite(v) ? v.toFixed(dp) : String(v));

const tally = { pass: 0, fail: 0 };
export const getTally = () => ({ ...tally });

/** One checked claim. `detail` is the measurement, so a failure says by how much. */
export function check(label, ok, detail = '') {
  if (ok) tally.pass++; else tally.fail++;
  say(`<p><span class="${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</span> ${label}` +
      (detail ? ` <span class="note">— ${detail}</span>` : '') + '</p>');
  return ok;
}

export const section = (title, blurb = '') => {
  say(`<h2>${title}</h2>`);
  if (blurb) say(`<p class="note">${blurb}</p>`);
};

/**
 * A measurement reported without a pass/fail (timings: they vary by machine).
 * Under run-tests.ps1 the clock is virtual and timings read 0; open verify.html
 * in a browser for real ones.
 */
export const measure = (label, detail) => say(`<p><span class="note">INFO</span> ${label} <span class="note">— ${detail}</span></p>`);

export const mkRand = mulberry32;

/** An RGBA fixture from fn(x, y) -> [r, g, b] in 0-255. */
export function makeRGBA(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const p = 4 * (y * w + x);
      data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/** Seeded per-pixel noise. */
export function noiseRGBA(w, h, seed) {
  const rand = mulberry32(seed);
  return makeRGBA(w, h, () => [rand() * 255, rand() * 255, rand() * 255]);
}

/** A smooth color picture: hue sweep across, a bright blob, darker toward the bottom. */
export function pictureRGBA(w, h, phase = 0) {
  return makeRGBA(w, h, (x, y) => {
    const u = x / (w - 1), v = y / (h - 1);
    const blob = Math.exp(-((u - 0.4) ** 2 + (v - 0.35) ** 2) * 12);
    const a = 2 * Math.PI * (u + phase);
    const base = 0.55 - 0.35 * v + 0.4 * blob;
    return [0, 2.1, 4.2].map((o) => 255 * Math.min(1, Math.max(0, base * (0.6 + 0.4 * Math.cos(a + o)))));
  });
}

/** Seeded random floats in [0, 1). */
export function randFloats(n, seed) {
  const rand = mulberry32(seed);
  return Float32Array.from({ length: n }, () => rand());
}

/** Seeded random permutation of 0..n-1 (Fisher-Yates). */
export function randPerm(n, seed) {
  const rand = mulberry32(seed);
  const p = Int32Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p;
}

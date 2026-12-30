// Footprint error diffusion: identical to Floyd-Steinberg on a grid, and
// sensible for letters of different widths.

import { section, check, num, mkRand } from './runner.js';
import { RowDiffuser, FS, shares } from '../src/core/diffuse.js';

/** The old cell-grid Floyd-Steinberg, kept here as the reference. */
function fsGrid(target, cols, rows, lo, hi, cap) {
  const n = cols * rows, err = new Float32Array(n), out = new Float32Array(n);
  for (let r = 0; r < rows; r++) {
    const ltr = r % 2 === 0;
    for (let q = 0; q < cols; q++) {
      const c = ltr ? q : cols - 1 - q, i = r * cols + c;
      const want = target[i] + err[i];
      const a = Math.min(hi[i], Math.max(lo[i], want));
      out[i] = a;
      const e = Math.max(-cap, Math.min(cap, want - a));
      const dx = ltr ? 1 : -1;
      if (c + dx >= 0 && c + dx < cols) err[i + dx] += e * 7 / 16;
      if (r + 1 < rows) {
        if (c - dx >= 0 && c - dx < cols) err[i + cols - dx] += e * 3 / 16;
        err[i + cols] += e * 5 / 16;
        if (c + dx >= 0 && c + dx < cols) err[i + cols + dx] += e * 1 / 16;
      }
    }
  }
  return out;
}

/** The same through RowDiffuser, cells `w` map columns wide. */
function viaRows(target, cols, rows, lo, hi, cap, w = 6) {
  const out = new Float32Array(cols * rows), d = new RowDiffuser(cols * w, 1, cap, FS, w), inc = new Float32Array(1), e = new Float32Array(1);
  for (let r = 0; r < rows; r++) {
    const ltr = r % 2 === 0;
    d.startRow(ltr);
    for (let q = 0; q < cols; q++) {
      const c = ltr ? q : cols - 1 - q, i = r * cols + c;
      const want = target[i] + d.take(c * w, (c + 1) * w, inc)[0];
      const a = Math.min(hi[i], Math.max(lo[i], want));
      out[i] = a; e[0] = want - a;
      d.give(c * w, (c + 1) * w, e);
    }
  }
  return out;
}

export function run() {
  section('diffuse', 'Error diffusion in image space: Floyd-Steinberg exactly on a grid, and tone kept for letters of any width.');
  const rand = mkRand(5);
  const cols = 37, rows = 23, n = cols * rows;
  const target = Float32Array.from({ length: n }, () => rand());
  const lo = Float32Array.from({ length: n }, () => 0.05 + 0.1 * rand());
  const hi = Float32Array.from({ length: n }, (_, i) => lo[i] + 0.2 + 0.4 * rand());
  const a = fsGrid(target, cols, rows, lo, hi, 0.1), b = viaRows(target, cols, rows, lo, hi, 0.1);
  let worst = 0;
  for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  check('on a regular grid it gives exactly the old Floyd-Steinberg result', worst < 1e-5, `worst ${worst.toExponential(1)} over ${n} cells`);

  // letters of different widths: tone is still carried (mean kept) on a flat target
  {
    const len = 600, rowsN = 40, d = new RowDiffuser(len, 1, 0.5), inc = new Float32Array(1), e = new Float32Array(1);
    let want = 0, got = 0;
    for (let r = 0; r < rowsN; r++) {
      const ltr = r % 2 === 0;
      d.startRow(ltr);
      // a row of boxes 3..9 columns wide, each reaching only 0, 0.3 or 0.6
      const boxes = [];
      for (let x = 0; x < len;) { const w = Math.min(len - x, 3 + Math.floor(rand() * 7)); boxes.push([x, x + w]); x += w; }
      if (!ltr) boxes.reverse();
      for (const [x0, x1] of boxes) {
        const wantHere = 0.42 + d.take(x0, x1, inc)[0];
        const a2 = Math.max(0, Math.min(0.6, Math.round(wantHere / 0.3) * 0.3));
        e[0] = wantHere - a2;
        d.give(x0, x1, e);
        want += 0.42 * (x1 - x0); got += a2 * (x1 - x0);
      }
    }
    check('with letters of mixed widths and only three tones, the mean tone is kept (within 2%)', Math.abs(got - want) / want < 0.02,
      `wanted ${num(want / (len * rowsN), 3)}, got ${num(got / (len * rowsN), 3)}`);
  }

  // shares for other cell shapes
  const s15 = shares(1.5), s25 = shares(2.5), s1 = shares(1);
  check('shares are Floyd-Steinberg at the usual 2:3 cell, and add to one at every shape',
    Math.abs(s15.next - FS.next) < 1e-12 && Math.abs(s15.below - FS.below) < 1e-12 && [s1, s25].every((s) => Math.abs(s.next + s.below + s.behind + s.ahead - 1) < 1e-12));
  check('narrow cells (rows further apart) keep more of the error in the row; wide cells pass more down',
    s25.next > s15.next && s1.next < s15.next, `next share: wide ${num(s1.next, 3)}, usual ${num(s15.next, 3)}, narrow ${num(s25.next, 3)}`);
}

// Error diffusion in image space ("footprint" diffusion).
//
// Letters are visited row by row, serpentine. Each letter covers a stretch
// [x0, x1) of its row (in map columns, any width). What it cannot reach is
// passed on as Floyd-Steinberg would, but by place rather than by cell:
//   next    to the next letter in the row
//   below   onto the strip under the letter, in the next row's error line
//   behind  onto the strip under the letter's width behind it
//   ahead   onto the strip under the letter's width ahead of it
// A letter of the next row then collects whatever was passed into the
// stretch it covers, whatever its width and wherever it falls. On a regular
// grid (every letter one cell, cells on whole map columns) this is exactly
// Floyd-Steinberg; it also serves narrow or wide cells and letters of
// different widths, where cell-to-cell weights have nothing to attach to.
// Error passed off either end of a row is lost, as at the grid's edges.
//
// What travels is AMOUNTS of ink (coverage times width), measured in
// reference cells of `ref` map columns: a letter `ref` columns wide that
// misses by e passes on e; one twice as wide passes on 2e, and a letter
// that collects an amount E over a stretch twice the reference width takes
// E / 2 as its change of coverage. On a grid of reference cells this is
// plain Floyd-Steinberg; with letters of different widths it keeps a wide
// letter from taking the error of its whole stretch as its own coverage.

/** Floyd-Steinberg's shares. */
export const FS = { next: 7 / 16, behind: 3 / 16, below: 5 / 16, ahead: 1 / 16 };

/**
 * Floyd-Steinberg's shares rescaled for cells whose height is `aspect` times
 * their width: each share times the square of its neighbor's distance at the
 * usual 1.5 over its distance at this aspect, then normalized. At 1.5 they
 * are FS's own; narrower cells (rows further apart, letters closer) keep more
 * of the error in the row.
 */
export function shares(aspect = 1.5) {
  const d2 = (dx, dy) => dx * dx + dy * dy;
  const ref = 1.5;
  const w = {
    next: FS.next * d2(1, 0) / d2(1, 0),
    below: FS.below * d2(0, ref) / d2(0, aspect),
    behind: FS.behind * d2(1, ref) / d2(1, aspect),
    ahead: FS.ahead * d2(1, ref) / d2(1, aspect),
  };
  const tot = w.next + w.below + w.behind + w.ahead;
  for (const k of Object.keys(w)) w[k] /= tot;
  return w;
}

export class RowDiffuser {
  /**
   * @param len       row length in map columns
   * @param channels  1 for tone, 3 for color
   * @param cap       the most a letter passes on, per channel
   * @param w         shares (FS by default)
   */
  constructor(len, channels = 1, cap = 0.1, w = FS, ref = 6) {
    this.len = len; this.ch = channels; this.cap = cap; this.w = w; this.ref = ref;
    this.cur = new Float32Array(len * channels);
    this.nxt = new Float32Array(len * channels);
    this.carry = new Float32Array(channels);
    this.ltr = true;
  }

  /** Begin a row; ltr: visited left to right. */
  startRow(ltr) {
    const t = this.cur; this.cur = this.nxt; this.nxt = t; this.nxt.fill(0);
    this.carry.fill(0);
    this.ltr = ltr;
  }

  /**
   * The error waiting for a letter over [x0, x1), as a change of its
   * coverage: what the row passed on plus what the row above left there,
   * spread over the letter's width.
   */
  take(x0, x1, out = new Float32Array(this.ch)) {
    for (let k = 0; k < this.ch; k++) out[k] = this.carry[k];
    const a = Math.max(0, Math.floor(x0)), b = Math.min(this.len, Math.ceil(x1));
    for (let j = a; j < b; j++) {
      const f = Math.min(x1, j + 1) - Math.max(x0, j);
      if (f <= 0) continue;
      for (let k = 0; k < this.ch; k++) out[k] += this.cur[j * this.ch + k] * f;
    }
    const widths = (x1 - x0) / this.ref;
    if (widths > 0) for (let k = 0; k < this.ch; k++) out[k] /= widths;
    return out;
  }

  /** Pass on what a letter over [x0, x1) could not reach (e per channel, as coverage). */
  give(x0, x1, e) {
    const w = this.w, wd = x1 - x0, widths = wd / this.ref;
    for (let k = 0; k < this.ch; k++) {
      // the cap is on the letter's coverage; what travels is the amount of ink
      const v = Math.max(-this.cap, Math.min(this.cap, e[k])) * widths;
      this.carry[k] = v * w.next;
      if (!v) continue;
      this.deposit(x0, x1, v * w.below, k);
      if (this.ltr) { this.deposit(x0 - wd, x0, v * w.behind, k); this.deposit(x1, x1 + wd, v * w.ahead, k); }
      else { this.deposit(x1, x1 + wd, v * w.behind, k); this.deposit(x0 - wd, x0, v * w.ahead, k); }
    }
  }

  /** A box that takes no part (a column gap, like the poster's edge): the row's carry stops here. */
  skip() { this.carry.fill(0); }

  deposit(s0, s1, amount, k) {
    const span = s1 - s0;
    if (!(span > 0) || !amount) return;
    const a = Math.max(0, Math.floor(s0)), b = Math.min(this.len, Math.ceil(s1));
    for (let j = a; j < b; j++) {
      const f = (Math.min(s1, j + 1) - Math.max(s0, j)) / span;
      if (f > 0) this.nxt[j * this.ch + k] += amount * f;
    }
  }
}

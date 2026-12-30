// The whole chain from image + settings to a plan: text, grid, wanted
// coverage, plan. Pure (no DOM, no worker); the engine worker and the harness
// both call it. Each stage is cached on the settings it reads, so moving a
// letter slider does not resample the image.

import { charsOf, glyphSet, glyphWidth } from './core/skeletons.js';
import { grid, fitCellWidth, normalizeText, fillCells, wrapFits, fillProp, propCells, propFrame } from './core/layout.js';
import { planCrop, coverageMap, colorMaps, autoLevels } from './core/tone.js';
import { makePlan } from './core/plan.js';
import { makeColorPlan } from './core/color.js';
import { makeChooserPlan, autoWeight } from './core/choose.js';
import { withDefaults } from './core/project.js';

export { withDefaults };

/** A blank white image, for when there is none yet. */
export const WHITE = { w: 1, h: 1, Y: new Float32Array([1]), R: new Float32Array([1]), G: new Float32Array([1]), B: new Float32Array([1]) };

export class Pipeline {
  constructor() { this.cache = {}; this.lumaId = 0; this.luma = WHITE; }

  /** @param luma {w, h, Y} linear luminance, with R, G, B (linear) for the color modes */
  setImage(luma) { this.luma = luma || WHITE; this.lumaId++; this.cache = {}; }

  /** Tone settings that stretch this image's crop to the full range (tone.autoLevels). */
  autoLevels(settingsIn) {
    const r = this.run(settingsIn);
    const { g, s } = r;
    const sigma = (s.image.smoothing || 0) / (g.cw / g.mapX);
    // the crop with NO tone settings: coverage is 1 - luminance
    const C = coverageMap(this.luma, r.info.crop, g.mw, g.mh, {}, sigma);
    return autoLevels(C.map((c) => 1 - c));
  }

  /** The stroke weight that best fits the image (choose.autoWeight). */
  autoWeight(settingsIn) {
    const r = this.run(settingsIn);
    return autoWeight(r.g, this.cache.map, r.s);
  }

  /** Proportional letters' natural widths (mm) for grid g. */
  widthsFor(g, s) {
    const gs = glyphSet(s.letters.set || 1, g.aspect, true);
    const memo = new Map();
    return (ch) => { let w = memo.get(ch); if (w === undefined) { w = glyphWidth(ch, gs) * g.unit; memo.set(ch, w); } return w; };
  }

  /** Whether the text fits once in grid g (breaking at spaces wastes row ends; proportional rows hold what their widths allow). */
  fitsOnce(text, n0, s, g, prop = false) {
    if (prop) return fillProp(text, g.area.w, g.rows, this.widthsFor(g, s), 'once', s.text.spaces, !!s.text.wrap).fits;
    if (s.text.wrap && s.text.spaces !== 'remove') return wrapFits(text, g.cols, g.rows);
    return n0 <= g.cols * g.rows;
  }

  /** The largest letter size (0.01 mm steps) at which the text fits once. */
  fitOnceWidth(text, n0, s, area, prop = false) {
    let cw = fitCellWidth(n0, area, s.poster.aspect);
    if (prop) {
      // proportional rows: search between the monospaced size and twice it
      let lo = 0.3, hi = Math.min(cw * 2.5, area.w);
      if (this.fitsOnce(text, n0, s, grid(s.poster, s.print, hi), true)) return Math.floor(hi * 100) / 100;
      for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if (this.fitsOnce(text, n0, s, grid(s.poster, s.print, mid), true)) lo = mid; else hi = mid; }
      return Math.floor(lo * 100) / 100;
    }
    if (!(s.text.wrap && s.text.spaces !== 'remove')) return cw;
    // shrink until the wrapped text fits
    let g = grid(s.poster, s.print, cw);
    while (cw > 0.5 && !wrapFits(text, g.cols, g.rows)) { cw = Math.round((cw - 0.02) * 100) / 100; g = grid(s.poster, s.print, cw); }
    return cw;
  }

  /**
   * @returns {{g, chars, plan, info}}
   *   info: {unsupported, textLength, used, fitCell, lowRes, pxPerCell, crop}
   */
  run(settingsIn) {
    const s = withDefaults(settingsIn);
    const set = s.letters.set || 1;
    const supported = new Set(charsOf(set));
    const norm = normalizeText(s.text.text, s.text, supported);
    const n0 = [...norm.text].length;

    // fitted characters ignore the text: the plan chooses each cell's character
    const choose = s.text.source === 'choose';
    // proportional letters
    const prop = s.poster.widths === 'prop';

    // the grid; "fit once" sizes the letters to the text
    let g = grid(s.poster, s.print);
    let fitCell = null;
    if (choose) {
      // the letter size is the user's
    } else if (s.text.fill === 'once' && n0) {
      g = grid(s.poster, s.print, this.fitOnceWidth(norm.text, n0, s, g.area, prop));
    } else if (s.text.fill === 'cut' && n0 && !this.fitsOnce(norm.text, n0, s, g, prop)) {
      fitCell = this.fitOnceWidth(norm.text, n0, s, g.area, prop);
    }
    let chars = null, used = 0, total = 0;
    if (prop && !choose) {
      // rows of letters at their own widths, each spread to the edge
      const widthOf = this.widthsFor(g, s);
      const f = fillProp(norm.text, g.area.w, g.rows, widthOf, s.text.fill, s.text.spaces, !!s.text.wrap);
      propCells(g, f.rows.map((row) => row.map(widthOf)));
      chars = f.rows.flat(); used = f.used; total = f.total;
    } else if (prop && choose) {
      propFrame(g);   // the letters, and so the boxes, come from the plan
    } else if (!choose) {
      ({ chars, used, total } = fillCells(norm.text, g.n, s.text.fill, s.text.spaces, g.cols, !!s.text.wrap, s.text.align));
    }
    const n = g.n;

    // the wanted coverage map
    const mw = g.mw, mh = g.mh;
    const crop = planCrop(this.luma.w, this.luma.h, g.rowW / (g.rows * g.ch), s.image.crop);
    // everything the map depends on: the image, its crop, and the map's size
    const mapKey = JSON.stringify([this.lumaId, s.image, crop, g.mw, g.mh]);
    this.timing = {};
    let t = performance.now();
    if (this.cache.mapKey !== mapKey) {
      const sigma = (s.image.smoothing || 0) / (g.cw / g.mapX);
      this.cache.map = coverageMap(this.luma, crop, mw, mh, s.image, sigma);
      this.cache.mapKey = mapKey;
      this.cache.planKey = null;
      this.timing.map = performance.now() - t; t = performance.now();
    }
    const colorMode = s.color.mode !== 'black';
    if (colorMode && this.cache.rgbKey !== mapKey) {
      const sigma = (s.image.smoothing || 0) / (g.cw / g.mapX);
      this.cache.rgb = colorMaps(this.luma, crop, mw, mh, s.image, sigma);
      this.cache.rgbKey = mapKey;
      this.timing.colorMaps = performance.now() - t; t = performance.now();
    }
    // ...and the plan also on the whole poster setting (letter widths and shape
    // change the characters, the boxes and the glyphs without changing the map's size)
    // (fitted characters ignore the text; only they use the stroke weight)
    const planKey = JSON.stringify([mapKey, s.poster, s.print.bleed,
      choose ? { ...s.text, text: null } : s.text, choose ? s.letters : { ...s.letters, weight: null },
      s.print.spread, colorMode ? s.color : null]);
    if (this.cache.planKey !== planKey) {
      this.cache.plan = colorMode ? makeColorPlan(g, chars, this.cache.rgb, s)
        : choose ? makeChooserPlan(g, this.cache.map, s) : makePlan(g, chars, this.cache.map, s);
      this.cache.planKey = planKey;
      this.cache.planGrid = g;   // fitted proportional letters lay their boxes out on it
      this.timing.plan = performance.now() - t;
    }
    // a reused plan goes with the grid it was made on (identical, but with its boxes)
    g = this.cache.planGrid;
    const pxPerCell = Math.min(crop.w * g.cw / g.rowW, crop.h / g.rows);   // per letter width
    if (choose) chars = this.cache.plan.chars;
    return {
      s, g, chars, plan: this.cache.plan,
      info: {
        unsupported: norm.unsupported, textLength: n0, used, total, fitCell,
        lowRes: this.luma !== WHITE && pxPerCell < 2, pxPerCell, crop, cells: g.n,
        chooser: choose ? this.cache.plan.chooser : null,
      },
    };
  }
}

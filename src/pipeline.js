// The whole chain from image + settings to a plan: text, grid, wanted
// coverage, plan. Pure (no DOM, no worker); the engine worker and the harness
// both call it. Each stage is cached on the settings it reads, so moving a
// letter slider does not resample the image.

import { charsOf } from './core/skeletons.js';
import { grid, fitCellWidth, normalizeText, fillCells, wrapFits } from './core/layout.js';
import { planCrop, coverageMap, colorMaps, autoLevels } from './core/tone.js';
import { makePlan, MAP_X, MAP_Y } from './core/plan.js';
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
    const sigma = (s.image.smoothing || 0) / (g.cw / MAP_X);
    // the crop with NO tone settings: coverage is 1 - luminance
    const C = coverageMap(this.luma, r.info.crop, g.cols * MAP_X, g.rows * MAP_Y, {}, sigma);
    return autoLevels(C.map((c) => 1 - c));
  }

  /** The stroke weight that best fits the image (choose.autoWeight). */
  autoWeight(settingsIn) {
    const r = this.run(settingsIn);
    return autoWeight(r.g, this.cache.map, r.s);
  }

  /** Whether the text fits once in grid g (breaking at spaces wastes row ends). */
  fitsOnce(text, n0, s, g) {
    if (s.text.wrap && s.text.spaces !== 'remove') return wrapFits(text, g.cols, g.rows);
    return n0 <= g.cols * g.rows;
  }

  /** The largest letter size (0.01 mm steps) at which the text fits once. */
  fitOnceWidth(text, n0, s, area) {
    let cw = fitCellWidth(n0, area);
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

    // the grid; "fit once" sizes the letters to the text
    let g = grid(s.poster, s.print);
    let fitCell = null;
    if (choose) {
      // the letter size is the user's
    } else if (s.text.fill === 'once' && n0) {
      g = grid(s.poster, s.print, this.fitOnceWidth(norm.text, n0, s, g.area));
    } else if (s.text.fill === 'cut' && n0 && !this.fitsOnce(norm.text, n0, s, g)) {
      fitCell = this.fitOnceWidth(norm.text, n0, s, g.area);
    }
    const n = g.cols * g.rows;
    let { chars, used, total } = choose ? { chars: null, used: 0, total: 0 } : fillCells(norm.text, n, s.text.fill, s.text.spaces, g.cols, !!s.text.wrap, s.text.align);

    // the wanted coverage map
    const mw = g.cols * MAP_X, mh = g.rows * MAP_Y;
    const crop = planCrop(this.luma.w, this.luma.h, (g.cols * g.cw) / (g.rows * g.ch), s.image.crop);
    const mapKey = JSON.stringify([this.lumaId, s.image, g.cols, g.rows, g.cw]);
    this.timing = {};
    let t = performance.now();
    if (this.cache.mapKey !== mapKey) {
      const sigma = (s.image.smoothing || 0) / (g.cw / MAP_X);
      this.cache.map = coverageMap(this.luma, crop, mw, mh, s.image, sigma);
      this.cache.mapKey = mapKey;
      this.cache.planKey = null;
      this.timing.map = performance.now() - t; t = performance.now();
    }
    const colorMode = s.color.mode !== 'black';
    if (colorMode && this.cache.rgbKey !== mapKey) {
      const sigma = (s.image.smoothing || 0) / (g.cw / MAP_X);
      this.cache.rgb = colorMaps(this.luma, crop, mw, mh, s.image, sigma);
      this.cache.rgbKey = mapKey;
      this.timing.colorMaps = performance.now() - t; t = performance.now();
    }
    const planKey = JSON.stringify([mapKey, s.text, s.letters, s.print.spread, colorMode ? s.color : null]);
    if (this.cache.planKey !== planKey) {
      this.cache.plan = colorMode ? makeColorPlan(g, chars, this.cache.rgb, s)
        : choose ? makeChooserPlan(g, this.cache.map, s) : makePlan(g, chars, this.cache.map, s);
      this.cache.planKey = planKey;
      this.timing.plan = performance.now() - t;
    }
    const pxPerCell = Math.min(crop.w / g.cols, crop.h / g.rows);
    if (choose) chars = this.cache.plan.chars;
    return {
      s, g, chars, plan: this.cache.plan,
      info: {
        unsupported: norm.unsupported, textLength: n0, used, total, fitCell,
        lowRes: this.luma !== WHITE && pxPerCell < 2, pxPerCell, crop, cells: n,
        chooser: choose ? this.cache.plan.chooser : null,
      },
    };
  }
}

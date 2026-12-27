// The whole chain from image + settings to a plan: text, grid, wanted
// coverage, plan. Pure (no DOM, no worker); the engine worker and the harness
// both call it. Each stage is cached on the settings it reads, so moving a
// letter slider does not resample the image.

import { charsOf } from './core/skeletons.js';
import { grid, fitCellWidth, normalizeText, fillCells } from './core/layout.js';
import { planCrop, coverageMap, colorMaps } from './core/tone.js';
import { makePlan, MAP_X, MAP_Y } from './core/plan.js';
import { makeColorPlan } from './core/color.js';
import { makeChooserPlan } from './core/choose.js';
import { withDefaults } from './core/project.js';

export { withDefaults };

/** A blank white image, for when there is none yet. */
export const WHITE = { w: 1, h: 1, Y: new Float32Array([1]), R: new Float32Array([1]), G: new Float32Array([1]), B: new Float32Array([1]) };

export class Pipeline {
  constructor() { this.cache = {}; this.lumaId = 0; this.luma = WHITE; }

  /** @param luma {w, h, Y} linear luminance, with R, G, B (linear) for the color modes */
  setImage(luma) { this.luma = luma || WHITE; this.lumaId++; this.cache = {}; }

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
      g = grid(s.poster, s.print, fitCellWidth(n0, g.area));
    } else if (s.text.fill === 'cut' && n0 > g.cols * g.rows) {
      fitCell = fitCellWidth(n0, g.area);
    }
    const n = g.cols * g.rows;
    let { chars, used, total } = choose ? { chars: null, used: 0, total: 0 } : fillCells(norm.text, n, s.text.fill, s.text.spaces);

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

// Automatic settings: auto levels and auto stroke weight.

import { section, check, num, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB, coverageMap } from '../src/core/tone.js';
import { MAP_X, MAP_Y } from '../src/core/plan.js';

const poster = { paper: 'custom', width: 60, height: 90, orientation: 'portrait', margin: 0, cellW: 3 };
const pipeFor = (img) => { const P = new Pipeline(); P.setImage(linearRGB(img)); return P; };
const pct = (A, q) => { const s = Float32Array.from(A).sort(); return s[Math.round(q * (s.length - 1))]; };

export async function run() {
  section('auto', 'Auto levels stretches an image to the full range; auto weight picks the stroke weight that loses the least tone.');

  // 1. a dull image (sRGB 90..170) is stretched to black and white
  {
    const dull = makeRGBA(40, 60, (x, y) => { const v = 90 + 80 * ((x + y) / 98); return [v, v, v]; });
    const P = pipeFor(dull);
    const s = { poster, image: { smoothing: 0 } };
    const lv = P.autoLevels(s);
    const r = P.run({ ...s, image: { ...s.image, ...lv } });
    const C = coverageMap(P.luma, r.info.crop, r.g.cols * MAP_X, r.g.rows * MAP_Y, { ...lv }, 0);
    const lo = pct(C, 0.01), hi = pct(C, 0.99), med = pct(C, 0.5);
    check('a dull image gets more contrast, and then runs from about white to about black',
      lv.contrast > 0 && lo < 0.06 && hi > 0.94, `contrast ${lv.contrast}, brightness ${lv.brightness}, midtones ${lv.midtones}; coverage 1% ${num(lo, 3)}, 99% ${num(hi, 3)}`);
    check('its median lands near middle gray (L* 50, 82% coverage)', Math.abs(med - 0.816) < 0.06, `median coverage ${num(med, 3)}`);
  }

  // 2. an image that already spans black to white is left about as it is
  {
    const full = makeRGBA(40, 60, (x, y) => { const v = 255 * ((x + y) / 98); return [v, v, v]; });
    const lv = pipeFor(full).autoLevels({ poster, image: { smoothing: 0 } });
    check('a full-range image needs almost no change', Math.abs(lv.contrast) <= 0.1 && Math.abs(lv.brightness) <= 0.1 && Math.abs(lv.midtones) <= 0.15,
      `contrast ${lv.contrast}, brightness ${lv.brightness}, midtones ${lv.midtones}`);
  }

  // 3. auto weight: darker images want heavier strokes
  {
    const shade = (v) => makeRGBA(40, 60, (x, y) => { const t = Math.max(0, Math.min(255, v + 40 * Math.sin(x / 5 + y / 7))); return [t, t, t]; });
    const s = { poster, text: { source: 'choose' }, image: { smoothing: 0 } };
    const light = pipeFor(shade(215)).autoWeight(s), dark = pipeFor(shade(70)).autoWeight(s);
    check('a dark image gets a heavier stroke weight than a light one', dark.weight > light.weight,
      `light ${light.weight} mm (reaches ${num(light.hi * 100, 0)}%), dark ${dark.weight} mm (reaches ${num(dark.hi * 100, 0)}%, leaves out ${dark.excluded.join(' ') || 'nothing'})`);
    check('the chosen weight is never under the thinnest stroke', light.weight >= 0.1 - 1e-9 && dark.weight >= 0.1 - 1e-9);
    const total = (w) => w.excluded.length;
    check('even for a very dark image, auto weight leaves out at most half the characters', total(dark) <= 31, `${total(dark)} left out`);
    const r = pipeFor(shade(215)).run({ ...s, letters: { weight: light.weight } });
    check('at the chosen weight a light image is fully reachable (no tone lost)', light.loss < 0.005, `loss ${num(light.loss, 4)}; poster ink ${num(r.plan.achieved.reduce((a, b) => a + b, 0) / r.plan.achieved.length * 100, 1)}%`);
  }
}

// Letter proportions: cells of other shapes, stretched letters with round
// strokes, square image samples, and tone accuracy at every shape.

import { section, check, num, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB } from '../src/core/tone.js';
import { grid } from '../src/core/layout.js';
import { glyphSet, parseSet, skeleton } from '../src/core/skeletons.js';
import { legibilityLimit, template, geometry, nearest } from '../src/core/glyphs.js';
import { makeJobs, traceChunk, fittedArea } from '../src/core/export.js';

const poster = (aspect, cols = 20, rows = 6, cellW = 3) => ({
  paper: 'custom', width: cols * cellW, height: rows * cellW * aspect,
  orientation: cols * cellW > rows * cellW * aspect ? 'landscape' : 'portrait', margin: 0, cellW, aspect,
});

export async function run() {
  section('shape', 'Letter proportions: cells from 1 : 1 to 1 : 2.5, letters stretched with round strokes, tone kept.');

  // 1. the grid
  const g25 = grid(poster(2.5)), g1 = grid(poster(1)), g15 = grid(poster(1.5));
  check('cell height follows the shape, and image samples stay about square (9 down; 6, 9 or 4 across)',
    Math.abs(g25.ch - 7.5) < 1e-9 && g15.mapX === 6 && g1.mapX === 9 && g25.mapX === 4 && g25.unit === g25.ch / 3,
    `1:2.5 -> ${g25.ch} mm tall, ${g25.mapX} x ${g25.mapY} samples; 1:1 -> ${g1.mapX} x ${g1.mapY}`);

  // 2. the set key
  check('the usual shape is the set itself; others get their own key', glyphSet(1, 1.5) === 1 && glyphSet(1, 2) === '1@2' && Math.abs(parseSet('1@2').wu - 1.5) < 1e-12);

  // 3. letters are stretched across the cell, strokes stay round
  const o15 = skeleton('O', 1), o1 = skeleton('O', glyphSet(1, 1));
  const xs = (sk) => { let lo = Infinity, hi = -Infinity; for (const st of sk.strokes) for (let i = 0; i < st.length; i += 2) { lo = Math.min(lo, st[i]); hi = Math.max(hi, st[i]); } return hi - lo; };
  check('at 1 : 1, O is 1.5 times as wide as at 2 : 3 (its height unchanged)', Math.abs(xs(o1) / xs(o15) - 1.5) < 1e-9, `${num(xs(o15), 3)} -> ${num(xs(o1), 3)} units`);
  {
    // the distance field of a stretched I is still Euclidean: across the stem, d grows 1 unit per unit
    const gs = glyphSet(1, 2.5), tp = template('I', gs, 20), ge = geometry('I', gs);
    const j = Math.round(1.5 * 20), stemX = 1 * parseSet(gs).sx;   // halfway down; I's stem is at x = 1 before stretching
    const i0 = Math.round(stemX * 20);
    const d1 = tp.d[j * tp.W + i0 + 3], d2 = tp.d[j * tp.W + i0 + 6];
    check('a stretched letter\'s strokes stay round: the distance across a stem grows one unit per unit',
      Math.abs((d2 - d1) - 3 / 20) < 0.02 && tp.W === Math.round(parseSet(gs).wu * 20) + 1, `d at +3 ${num(d1, 3)}, at +6 ${num(d2, 3)}; template ${tp.W} wide`);
    void nearest;
  }

  // 4. narrow cells squeeze M and W: their limits drop; wide cells relax them
  const lim = (ch, a) => legibilityLimit(ch, glyphSet(1, a), 0.033, 0.133).rLim;
  check('narrow cells lower the legibility limit of M, wide cells raise it', lim('M', 2.5) < lim('M', 1.5) && lim('M', 1) > lim('M', 1.5),
    `M: 1:1 ${num(lim('M', 1), 3)}, 2:3 ${num(lim('M', 1.5), 3)}, 1:2.5 ${num(lim('M', 2.5), 3)}`);

  // a crossing that falls between sample points still joins the strokes (a wide X was pinned thin)
  const xw = legibilityLimit('X', glyphSet(1, 1), 0.033, 0.133);
  check('a wide X\'s crossing strokes count as touching, so X still gets heavy', xw.rLim > 0.3 && !xw.why.startsWith('apart'), `X at 1 : 1: ${num(xw.rLim, 3)} (${xw.why})`);

  // 5. tone accuracy and a whole plan at other shapes
  for (const a of [1, 2.5]) {
    const P = new Pipeline();
    const img = makeRGBA(40, 40, (x, y) => { const v = 60 + 3 * x + 2 * y; return [v, v, v]; });
    P.setImage(linearRGB(img));
    const r = P.run({ poster: poster(a, 16, 5), text: { text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', caps: true, fill: 'repeat' }, image: { smoothing: 0, compress: false } });
    const res = makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops').map(traceChunk);
    let worst = 0, k = 0;
    const cellA = r.g.cw * r.g.ch;
    for (const jr of res) for (const f of jr.loops) { worst = Math.max(worst, Math.abs(fittedArea(f) / cellA - r.plan.achieved[k])); k++; }
    check(`at 1 : ${a}, exported letters match their planned coverage (within 1% of the cell)`, worst < 0.01 && k === r.g.cols * r.g.rows,
      `worst ${num(worst * 100, 2)}% over ${k} cells; ${r.g.cols} x ${r.g.rows} cells of ${num(r.g.cw, 2)} x ${num(r.g.ch, 2)} mm`);
  }
}

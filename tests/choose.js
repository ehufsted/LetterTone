// Fitted characters: uniform weight, characters picked by tone and shape.

import { section, check, num, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB } from '../src/core/tone.js';
import { candidates, chooseChars, uniformRadius } from '../src/core/choose.js';
import { strokeLimits, MAP_X, MAP_Y } from '../src/core/plan.js';
import { grid } from '../src/core/layout.js';
import { makeJobs, traceChunk, fittedArea, testStripPDF } from '../src/core/export.js';

const poster = (cols, rows, cellW = 3) => ({
  paper: 'custom', width: cols * cellW, height: rows * cellW * 1.5,
  orientation: cols * cellW > rows * cellW * 1.5 ? 'landscape' : 'portrait', margin: 0, cellW,
});
const build = (img, text = {}, extra = {}) => {
  const P = new Pipeline(); P.setImage(linearRGB(img));
  return P.run({ text: { source: 'choose', ...text }, poster: poster(30, 10), image: { smoothing: 0.2 }, ...extra });
};
const ramp = makeRGBA(60, 30, (x) => { const v = 255 * (1 - x / 59); return [v, v, v]; });   // the poster's 2:1 shape, so no crop

export async function run() {
  section('choose', 'Fitted characters: one stroke weight for every letter, and each cell gets the character that renders its patch best.');

  // 1. every letter at one radius
  const r = build(ramp);
  const R = r.plan.chooser.R;
  check('every vertex of every letter has the same radius', r.plan.Rv.every((v) => v === Math.fround(R)), `R ${num(R, 4)} units (${num(R * r.g.unit * 2, 3)} mm stroke)`);
  check('the source text is ignored: the cells hold the chosen characters', r.chars.length === r.g.cols * r.g.rows && r.chars.join('') !== '');

  // 2. darker patches get darker characters
  const col = (c) => { let s = 0; for (let y = 0; y < r.g.rows; y++) s += r.plan.achieved[y * r.g.cols + c]; return s / r.g.rows; };
  const thirds = [0, 1, 2].map((k) => { let s = 0; const w = r.g.cols / 3; for (let c = k * w; c < (k + 1) * w; c++) s += col(c); return s / w; });
  check('on a white-to-black ramp the chosen characters get darker left to right', thirds[0] < thirds[1] && thirds[1] < thirds[2], thirds.map((v) => num(v * 100, 1) + '%').join(' < '));
  check('the white end is mostly blank cells (the space)', [...Array(r.g.rows).keys()].filter((y) => r.chars[y * r.g.cols] === ' ').length >= r.g.rows / 2);

  // 3. with diffusion, tone is kept on average
  let want = 0, got = 0;
  for (let i = 0; i < r.plan.achieved.length; i++) { want += r.plan.target[i]; got += r.plan.achieved[i]; }
  check('error diffusion keeps the mean tone (within 2%)', Math.abs(want - got) / r.plan.achieved.length < 0.02, `${num(got / r.plan.achieved.length, 4)} vs ${num(want / r.plan.achieved.length, 4)}`);

  // 3b. variety: fewer repeats of the neighbor's character, tone still kept
  {
    const flatGray = makeRGBA(60, 30, () => [120, 120, 120]);
    const repeats = (res) => { let n = 0; for (let i = 1; i < res.chars.length; i++) if (i % res.g.cols && res.chars[i] === res.chars[i - 1]) n++; return n; };
    const meanAch = (res) => res.plan.achieved.reduce((a, b) => a + b, 0) / res.plan.achieved.length;
    const v0 = build(flatGray, { shape: 0.5, variety: 0 }), v1 = build(flatGray, { shape: 0.5, variety: 1 });
    check('variety cuts repeats of the neighbor’s character on a flat gray, keeping the tone within 2%',
      repeats(v1) < repeats(v0) * 0.6 && Math.abs(meanAch(v1) - meanAch(v0)) < 0.02,
      `side-by-side repeats ${repeats(v0)} -> ${repeats(v1)}; ink ${num(meanAch(v0) * 100, 1)}% -> ${num(meanAch(v1) * 100, 1)}%`);
  }

  // 4. the character set is respected; too-heavy characters are left out
  const caps = build(ramp, { charset: ' AEIOU' });
  check('only characters from the set are used', caps.chars.every((c) => ' AEIOU'.includes(c)));
  const heavy = build(ramp, { charset: ' AIO@' }, { letters: { weight: 1.2 } });
  check('characters that would close up at the weight are left out and listed', heavy.plan.chooser.excluded.includes('@') && heavy.plan.chooser.excluded.includes('A') && !heavy.chars.includes('@'),
    `left out: ${heavy.plan.chooser.excluded.join(' ')}`);

  // 5. shape matching: a patch drawn exactly like a character picks that character
  {
    const g = grid(poster(1, 1));
    const lim = strokeLimits(g, { thinnest: 0.1, gap: 0.2, legibility: 1 });
    const Rr = uniformRadius(g, { weight: 0.5 });
    const cands = candidates(' LTIX', 1, Rr, lim);
    let ok = true;
    const picks = [];
    for (const target of cands.list.filter((c) => c.ch)) {
      const C = Float32Array.from(target.pat);
      const pick = chooseChars(g, C, cands, { shape: 1, diffuse: false })[0];
      picks.push(`${target.ch}->${pick}`);
      if (pick !== target.ch) ok = false;
    }
    check('matching shapes, a patch drawn like L, T, I or X picks that very character', ok, picks.join(' '));
    // tone only can't tell L from T if they are equally dark; shape can
    void MAP_X; void MAP_Y;
  }

  // 6. color modes work with fitted characters
  const pic = makeRGBA(60, 20, (x, y) => [40 + 3 * x, 60 + 5 * y, 200 - 2 * x]);
  const fc = build(pic, {}, { color: { mode: 'free', auto: true } });
  check('fitted characters work in color: uniform radius, inks solved', fc.plan.Rv.every((v) => v === Math.fround(fc.plan.chooser.R)) && fc.plan.color && fc.plan.color.dE < 25,
    `ΔE ${num(fc.plan.color.dE, 1)} on ${fc.plan.color.paper.map((v) => v.toFixed(2)).join(',')}`);
  const fp = build(pic, {}, { color: { mode: 'palette', auto: true, count: 3 } });
  check('and with a palette', fp.plan.color.palette.length === 3 && fp.chars.length === fp.g.cols * fp.g.rows);

  // 6b. the test strip's ramp follows the poster: one weight, characters per step
  {
    const strip = await testStripPDF(r, async (jobs) => jobs.map(traceChunk), null, { paper: 'A4' });
    check('in fitted mode the test strip still builds (its ramp uses fitted characters at the one weight)', /\/R10 /.test(new TextDecoder('latin1').decode(strip)), `${strip.length} bytes`);
  }

  // 7. export draws the chosen characters at the uniform weight
  {
    const jobs = makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops');
    const res = jobs.map(traceChunk);
    let worst = 0, k = 0;
    const cellA = r.g.cw * r.g.ch;
    for (const jr of res) for (const f of jr.loops) { worst = Math.max(worst, Math.abs(fittedArea(f) / cellA - r.plan.achieved[k])); k++; }
    check('exported letters match their planned coverage (within 1% of the cell)', worst < 0.01, `worst ${num(worst * 100, 2)}%`);
  }
}

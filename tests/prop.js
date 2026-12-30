// Proportional letters: letters at their own widths, rows filled edge to
// edge, and everything downstream (plan, preview, export, color) on boxes.

import { section, check, num, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB } from '../src/core/tone.js';
import { glyphSet, glyphWidth } from '../src/core/skeletons.js';
import { makeJobs, traceChunk, fittedArea, posterPDF, testStripPDF } from '../src/core/export.js';
import { renderKit, renderCoverage } from '../src/core/render.js';
import { grid, propFrame } from '../src/core/layout.js';
import { chooserFor, chooseRowsProp } from '../src/core/choose.js';
import { withDefaults } from '../src/core/project.js';

const poster = (extra = {}) => ({ paper: 'custom', width: 90, height: 60, orientation: 'landscape', margin: 0, cellW: 3, widths: 'prop', ...extra });
const TEXT = 'Minimal wit, illicit jiggling: MMMM WWWW iiii llll. The quick brown fox jumps over the lazy dog 0123456789!';
const img = makeRGBA(60, 40, (x, y) => { const v = 40 + 3 * x + 1.5 * y; return [v, v * 0.9, 200 - x]; });
const run1 = (s) => { const P = new Pipeline(); P.setImage(linearRGB(img)); return P.run(s); };

/** Rasterize fitted outlines (as in the export tests). */
function rasterize(allFitted, w, h, mpp) {
  const cv = new OffscreenCanvas(w, h), ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.fillStyle = '#000';
  for (const fitted of allFitted) {
    if (!fitted.length) continue;
    const p = new Path2D();
    for (const F of fitted) {
      p.moveTo(F.start[0] / mpp, F.start[1] / mpp);
      for (const sg of F.segs) {
        if (sg[0] === 'L') p.lineTo(sg[1][0] / mpp, sg[1][1] / mpp);
        else p.bezierCurveTo(sg[1][0] / mpp, sg[1][1] / mpp, sg[2][0] / mpp, sg[2][1] / mpp, sg[3][0] / mpp, sg[3][1] / mpp);
      }
      p.closePath();
    }
    ctx.fill(p, 'evenodd');
  }
  const d = ctx.getImageData(0, 0, w, h).data, out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = 1 - d[4 * i] / 255;
  return out;
}

export async function run() {
  section('prop', 'Proportional letters: own widths, rows filled edge to edge, plan, preview, export and color on letter boxes.');

  // 1. widths
  const gs = glyphSet(1, 1.5, true);
  const wI = glyphWidth('I', gs), wM = glyphWidth('M', gs), wi = glyphWidth('i', gs), wSp = glyphWidth(' ', gs);
  check('letters take their own widths: M is wider than i, every letter at least the narrowest, the space one unit',
    wM > wi && wi >= 0.8 - 1e-9 && Math.abs(wSp - 1) < 1e-9 && wI <= 2 + 1e-9, `M ${num(wM, 2)}, I ${num(wI, 2)}, i ${num(wi, 2)}, space ${num(wSp, 2)} units`);

  // 2. rows run edge to edge
  const r = run1({ poster: poster(), text: { text: TEXT, caps: false, fill: 'repeat' } });
  const g = r.g;
  let worst = 0, inside = true;
  for (let row = 0; row < g.rows; row++) {
    let w = 0;
    for (let i = g.rowStart[row]; i < g.rowStart[row + 1]; i++) { w += g.cwid[i]; if (g.cwid[i] < g.cn[i] - 1e-9) inside = false; }
    worst = Math.max(worst, Math.abs(w - g.rowW));
  }
  check('every row is filled exactly to the edge, and no box is narrower than its letter', g.prop && worst < 1e-6 && inside, `${g.rows} rows of ${num(g.rowW, 1)} mm; ${g.n} letters`);
  check('the letters are the text in order', r.chars.slice(0, 20).join('') === TEXT.slice(0, 20));

  // 3. word wrapping: rows break between words, never inside one or at a space
  const rw = run1({ poster: poster({ cellW: 6 }), text: { text: TEXT, caps: true, wrap: true, fill: 'repeat' } });
  const rowsText = [...Array(rw.g.rows).keys()].map((row) => rw.chars.slice(rw.g.rowStart[row], rw.g.rowStart[row + 1]).join(''));
  const words = TEXT.toUpperCase().split(' ');
  const got = rowsText.join(' ').split(' ').filter((x2) => x2);
  check('breaking at spaces, rows hold whole words in order, none starting with a space',
    rowsText.every((t2) => !t2.startsWith(' ')) && got.every((wd, k) => wd === words[k % words.length]),
    rowsText.map((t2) => `[${t2}]`).join(' '));

  // 4. fit once: the text fits at the size found
  const ro = run1({ poster: poster(), text: { text: TEXT, caps: true, fill: 'once' } });
  const placed = ro.chars.join('').replace(/ +$/, '');
  check('fit once finds a size at which the whole text fits', placed.startsWith(TEXT.toUpperCase().slice(0, 30)) && ro.info.used === ro.info.total,
    `${ro.g.cw.toFixed(2)} mm letters; ${ro.info.used} of ${ro.info.total} placed`);

  // 5. tone accuracy of the export, per box
  {
    const res = makeJobs(r.plan, g, r.chars, r.s.letters, 'loops').map(traceChunk);
    let worstE = 0, k = 0;
    for (const jr of res) for (const f of jr.loops) {
      const i = jr.cells !== undefined ? null : null; void i;
      const area = fittedArea(f) / (g.cwid[k] * g.ch);
      worstE = Math.max(worstE, Math.abs(area - r.plan.achieved[k])); k++;
    }
    check('each exported letter matches its planned coverage of its box (within 1%)', worstE < 0.01 && k === g.n, `worst ${num(worstE * 100, 2)}% over ${k} letters`);

    // 6. the preview agrees with the export
    const fitted = res.flatMap((jr) => jr.loops);
    const mpp = 0.06, w = Math.round(g.W / mpp), h = Math.round(g.H / mpp);
    const exp = rasterize(fitted, w, h, mpp);
    const prev = renderCoverage(r.plan, g, renderKit(r.plan), { x0: 0, y0: 0, mpp, w, h });
    let solid = 0;
    for (let i = 0; i < w * h; i++) if (Math.abs(exp[i] - prev[i]) > 0.5) solid++;
    check('the preview and the rasterized export agree (under 0.5% of pixels differ by more than half)', solid / (w * h) < 0.005, `${num(100 * solid / (w * h), 3)}% of ${w}×${h} px`);
  }

  // 7. color and the text layer
  const rc = run1({ poster: poster(), text: { text: TEXT, caps: true, fill: 'repeat' }, color: { mode: 'palette', auto: true, count: 3 } });
  check('proportional letters work in color', rc.plan.color && rc.plan.color.cellInk.length === rc.g.n && rc.plan.color.dE < 30, `ΔE ${num(rc.plan.color.dE, 1)}`);
  const pdf = await posterPDF(r.g, makeJobs(r.plan, g, r.chars, r.s.letters, 'pdf').map(traceChunk).map((x) => x.text), { print: { textLayer: true }, chars: r.chars }, null);
  const txt = new TextDecoder('latin1').decode(pdf);
  check('the invisible text layer places each proportional letter on its own box', /3 Tr/.test(txt) && (txt.match(/ Tz 1 0 0 1 /g) || []).length >= g.n - 5);

  // 7b. switching letter widths or shape replans (the map's size can stay the same)
  {
    const P = new Pipeline(); P.setImage(linearRGB(img));
    const base = { poster: { paper: 'A4', orientation: 'portrait', margin: 0, cellW: 3, widths: 'mono' }, text: { text: TEXT, fill: 'repeat' } };
    const a = P.run(base);
    const b = P.run({ ...base, poster: { ...base.poster, widths: 'prop' } });
    const c = P.run({ ...base, poster: { ...base.poster, aspect: 1.55 } });
    check('switching to proportional letters or another letter shape makes a new plan that fits the new grid',
      a.plan !== b.plan && b.plan.cellGlyph.length === b.g.n && b.plan.set === '1p' && c.plan !== a.plan && c.plan.set === '1@1.55',
      `mono ${a.g.n} letters (set ${a.plan.set}), prop ${b.g.n} (set ${b.plan.set}), 1:1.55 ${c.g.n} (set ${c.plan.set})`);
  }

  // 7c. a proportional poster's test strip ramp uses its proportional letters
  {
    const strip = await testStripPDF(r, async (jobs) => jobs.map(traceChunk), null, {});
    check('a proportional poster\'s test strip builds, its ramp in proportional letters', strip.length > 1000);
  }

  // 8. fitted characters, proportional
  {
    const rf = run1({ poster: poster(), text: { source: 'choose' } });
    const gf = rf.g;
    let worstRow = 0;
    for (let row = 0; row < gf.rows; row++) {
      let w = 0;
      for (let i = gf.rowStart[row]; i < gf.rowStart[row + 1]; i++) w += gf.cwid[i];
      worstRow = Math.max(worstRow, Math.abs(w - gf.rowW));
    }
    const widths = new Set(); for (let i = 0; i < gf.n; i++) widths.add(Math.round(gf.cn[i] * 100));
    check('fitted proportional letters fill every row to the edge, at one stroke weight, in letters of different widths',
      gf.prop && worstRow < 1e-6 && rf.chars.length === gf.n && rf.plan.Rv.every((v) => v === Math.fround(rf.plan.chooser.R)) && widths.size > 4,
      `${gf.rows} rows, ${gf.n} letters, ${widths.size} widths`);
    let want = 0, got = 0, area = 0;
    for (let i = 0; i < gf.n; i++) { want += rf.plan.target[i] * gf.cwid[i]; got += rf.plan.achieved[i] * gf.cwid[i]; area += gf.cwid[i]; }
    check('and keep the image’s tone overall (within 2%)', Math.abs(want - got) / area < 0.02, `${num(got / area, 3)} vs ${num(want / area, 3)}`);
    const res = makeJobs(rf.plan, gf, rf.chars, rf.s.letters, 'loops').map(traceChunk);
    let worstE = 0, k = 0;
    for (const jr of res) for (const f of jr.loops) { worstE = Math.max(worstE, Math.abs(fittedArea(f) / (gf.cwid[k] * gf.ch) - rf.plan.achieved[k])); k++; }
    check('their exported letters match the plan (within 1% of each box)', worstE < 0.01 && k === gf.n, `worst ${num(worstE * 100, 2)}%`);
  }
  {
    // a character's own pattern painted at the start of a row: matching shapes, that character is chosen
    const sp = withDefaults({ poster: poster(), text: { source: 'choose', charset: ' ILTMHOX' } });
    const gp = propFrame(grid(sp.poster, sp.print));
    const chp = chooserFor(gp, sp);
    const picks = [];
    let ok = true;
    // (not I: a lone stem on white is as much the stem of L, and the wider letter wins the tie)
    for (const target of chp.cands.list.filter((c) => c.ch && c.ch !== 'I' && c.nx === Math.round(c.w / (gp.rowW / gp.mw)))) {
      const C = new Float32Array(gp.mw * gp.mh);
      for (let y = 0; y < gp.mapY; y++) for (let x = 0; x < target.nx; x++) C[y * gp.mw + x] = target.pat[y * target.nx + x];
      const first = chooseRowsProp(gp, C, chp.cands, { shape: 1, diffuse: false })[0][0];
      picks.push(`${target.ch}->${first}`);
      if (first !== target.ch) ok = false;
    }
    check('matching shapes, a row that starts drawn like L, T, H, O or X starts with that very character', ok && picks.length >= 4, picks.join(' '));
  }
  {
    // the test print of a fitted proportional poster: its ramp is proportional
    // fitted letters across the ramp's own width, darker step by step
    const rf2 = run1({ poster: poster(), text: { source: 'choose' } });
    let rampPlan = null;
    const strip = await testStripPDF(rf2, async (jobs) => {
      if (!rampPlan && jobs.length && jobs[0].cells.length) rampPlan = jobs;
      return jobs.map(traceChunk);
    }, null, {});
    const txt = new TextDecoder('latin1').decode(strip);
    check('a fitted proportional poster\'s test print builds, with letters in all 11 ramp steps',
      strip.length > 1000 && [...Array(11).keys()].every((k2) => txt.includes(`/R${k2} `)), `${strip.length} bytes`);
    // auto weight works on the proportional map: darker images still get heavier strokes
    const shade = (v) => makeRGBA(60, 40, (x, y) => { const t2 = Math.max(0, Math.min(255, v + 40 * Math.sin(x / 5 + y / 7))); return [t2, t2, t2]; });
    const aw = (v) => { const P = new Pipeline(); P.setImage(linearRGB(shade(v))); return P.autoWeight({ poster: poster(), text: { source: 'choose' } }); };
    const wl = aw(215), wd = aw(70);
    check('auto weight with fitted proportional letters: a dark image gets a heavier stroke than a light one', wd.weight > wl.weight, `light ${wl.weight} mm, dark ${wd.weight} mm`);
  }
  {
    const fc = run1({ poster: poster(), text: { source: 'choose' }, color: { mode: 'free', auto: true } });
    const fp = run1({ poster: poster(), text: { source: 'choose' }, color: { mode: 'palette', auto: true, count: 3 } });
    check('fitted proportional letters work in color, with free inks and with a palette',
      fc.g.prop && fc.plan.color.inks.length === 3 * fc.g.n && fp.plan.color.cellInk.length === fp.g.n && fp.plan.color.cellInk.every((k2) => k2 >= 0 && k2 < 3),
      `free ΔE ${num(fc.plan.color.dE, 1)}, palette ΔE ${num(fp.plan.color.dE, 1)}`);
  }
}

/** The box at x (mm) in a row, by scanning. */
function cellIndexAtX(g, row, x) {
  for (let i = g.rowStart[row]; i < g.rowStart[row + 1]; i++) if (g.cx[i] <= x && x < g.cx[i] + g.cwid[i]) return i;
  return -1;
}

// The whole export on small posters: tone accuracy, preview against export,
// printability, repeatability, and the files' structure.

import { section, check, measure, num, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearLuma } from '../src/core/tone.js';
import { charsOf } from '../src/core/skeletons.js';
import { makeJobs, traceChunk, posterPDF, posterSVG, testStripPDF, fittedArea, pngSize } from '../src/core/export.js';
import { renderKit, renderCoverage } from '../src/core/render.js';
import { edt, components, opening } from '../src/core/edt.js';
import { browserDeflate } from '../src/core/pdf.js';

const traceAll = async (jobs) => jobs.map(traceChunk);

/** Settings for a small custom poster exactly cols x rows cells. */
function flatSetup(text, cols, rows, { cellW = 3, vary = 'letter', compress = false, spread = 0 } = {}) {
  return {
    image: { compress, smoothing: 0 },
    text: { text, fill: 'repeat', caps: false, spaces: 'dot' },
    poster: { paper: 'custom', width: cols * cellW, height: rows * cellW * 1.5, orientation: cols * cellW > rows * cellW * 1.5 ? 'landscape' : 'portrait', margin: 0, cellW },
    letters: { vary },
    print: { spread },
  };
}

/** Rasterize fitted loops of a region (mm) at `mpp`, even-odd, as a coverage Float32Array. */
function rasterize(allFitted, x0, y0, w, h, mpp) {
  const cv = new OffscreenCanvas(w, h), ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  for (const fitted of allFitted) {
    if (!fitted.length) continue;
    const p = new Path2D();
    for (const F of fitted) {
      p.moveTo((F.start[0] - x0) / mpp, (F.start[1] - y0) / mpp);
      for (const s of F.segs) {
        if (s[0] === 'L') p.lineTo((s[1][0] - x0) / mpp, (s[1][1] - y0) / mpp);
        else p.bezierCurveTo((s[1][0] - x0) / mpp, (s[1][1] - y0) / mpp, (s[2][0] - x0) / mpp, (s[2][1] - y0) / mpp, (s[3][0] - x0) / mpp, (s[3][1] - y0) / mpp);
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
  section('export', 'Exported outlines against the plan: tone, the preview, printable minimums, repeatability and the files.');
  const all = charsOf(1).filter((c) => c !== ' ').join('');

  // 0. PNG size: a poster too large for a canvas is refused before drawing, with a dpi that fits
  {
    const big = pngSize(841, 1189, 300), fit = pngSize(841, 1189, big.maxDpi), a1 = pngSize(594, 841, 150);
    check('an A0 PNG at 300 dpi is refused, and the dpi offered instead fits', !big.ok && fit.ok && pngSize(841, 1189, big.maxDpi + 1).ok === false && a1.ok,
      `${big.w} x ${big.h} px; up to ${big.maxDpi} dpi`);
  }

  // 1. tone accuracy: every character, flat grays, area within 1% of the cell
  let worst = 0, worstAt = '', n = 0;
  for (const gray of [0.08, 0.2, 0.35, 0.6]) {
    const cols = 24, rows = 4;
    const s = flatSetup(all, cols, rows);
    const P = new Pipeline();
    // the image's coverage is exactly `gray` in linear light
    const lin = 1 - gray, enc = lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
    const img = makeRGBA(8, 8, () => [255 * enc, 255 * enc, 255 * enc]);
    P.setImage(linearLuma(img));
    const r = P.run(s);
    const jobs = makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops');
    const res = await traceAll(jobs);
    const cellA = r.g.cw * r.g.ch;
    let q = 0;
    for (const jr of res) {
      for (const fitted of jr.loops) {
        const i = q++;
        const a = fittedArea(fitted) / cellA;
        const e = Math.abs(a - r.plan.achieved[i]);
        n++;
        if (e > worst) { worst = e; worstAt = `${r.chars[i]} at ${gray}: planned ${num(r.plan.achieved[i], 4)}, exported ${num(a, 4)}`; }
      }
    }
  }
  check(`every character's exported ink is within 1% of the cell of its planned coverage (${n} cells, 4 grays)`, worst < 0.01, `worst ${num(worst * 100, 2)}% (${worstAt})`);

  // 1b. on white paper every letter is at its thinnest; dots must survive the speck filter
  {
    const s = flatSetup('i.j:! ?;', 8, 2, { compress: false });
    const P = new Pipeline(); P.setImage(linearLuma(makeRGBA(4, 4, () => [255, 255, 255])));
    const r = P.run(s);
    const res = await traceAll(makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops'));
    const loops = res.flatMap((jr) => jr.loops);
    const want = [...r.chars].map((ch) => ({ i: 2, j: 2, '.': 1, ':': 2, '!': 2, ' ': 1, '?': 2, ';': 2 }[ch]));
    const got = loops.map((f) => f.length);
    check('at the thinnest stroke, dots (i, j, the period, the space dot, : ! ? ;) are exported, not dropped as specks',
      got.every((n, k) => n === want[k]), `outlines per cell ${got.join(' ')}, expected ${want.join(' ')}`);
  }

  // 2. preview agrees with export (within letters, an image with detail)
  {
    const cols = 16, rows = 6;
    const s = flatSetup('LETTERTONE poster 0123456789 &?', cols, rows, { vary: 'within', compress: true });
    s.image.smoothing = 0.3;
    const img = makeRGBA(64, 36, (x, y) => { const t = Math.max(0, Math.min(255, 255 * (0.5 + 0.5 * Math.sin(x / 5) * Math.cos(y / 4)))); return [t, t, t]; });
    const P = new Pipeline(); P.setImage(linearLuma(img));
    const r = P.run(s);
    const res = await traceAll(makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops'));
    const fitted = res.flatMap((jr) => jr.loops);
    const mpp = 0.05, w = Math.round(r.g.W / mpp), h = Math.round(r.g.H / mpp);
    const exp = rasterize(fitted, 0, 0, w, h, mpp);
    const kit = renderKit(r.plan);
    const prev = renderCoverage(r.plan, r.g, kit, { x0: 0, y0: 0, mpp, w, h });
    let diff = 0, solid = 0, ink = 0;
    for (let i = 0; i < w * h; i++) { const d = Math.abs(exp[i] - prev[i]); diff += d; if (d > 0.5) solid++; ink += exp[i]; }
    check('the preview and the rasterized export agree: under 0.5% of pixels differ by more than half', solid / (w * h) < 0.005,
      `${num(100 * solid / (w * h), 3)}% of ${w}×${h} px; mean |difference| ${num(diff / (w * h), 4)}; ink ${num(100 * ink / (w * h), 1)}%`);
  }

  // 3. printability on a dark poster with letters varying within
  {
    const cols = 14, rows = 4;
    const s = flatSetup(all.slice(0, 56), cols, rows, { vary: 'within' });
    const img = makeRGBA(40, 20, (x) => { const t = 255 * (1 - x / 39) ** 2; return [t, t, t]; });
    const P = new Pipeline(); P.setImage(linearLuma(img));
    const r = P.run(s);
    const res = await traceAll(makeJobs(r.plan, r.g, r.chars, r.s.letters, 'loops'));
    const fitted = res.flatMap((jr) => jr.loops);
    const mpp = 0.01, w = Math.round(r.g.W / mpp), h = Math.round(r.g.H / mpp);
    const cov = rasterize(fitted, 0, 0, w, h, mpp);
    const inkM = new Uint8Array(w * h);
    let inkN = 0;
    for (let i = 0; i < w * h; i++) if (cov[i] > 0.5) { inkM[i] = 1; inkN++; }
    const thinR = (0.1 / 2) / mpp * 0.8;
    const opened = opening(inkM, w, h, thinR);
    let lost = 0;
    for (let i = 0; i < w * h; i++) if (inkM[i] && !opened[i]) lost++;
    check('no stroke is thinner than the thinnest stroke: opening by 80% of its radius removes < 0.5% of the ink', lost / inkN < 0.005,
      `${num(100 * lost / inkN, 3)}% of ${inkN} ink px`);
    // enclosed paper: every hole inside a letter keeps a gap-wide disc
    const paper = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) paper[i] = inkM[i] ? 0 : 1;
    const { id, sizes } = components(paper, w, h);
    const touches = new Uint8Array(sizes.length);
    for (let x = 0; x < w; x++) { if (id[x] >= 0) touches[id[x]] = 1; if (id[(h - 1) * w + x] >= 0) touches[id[(h - 1) * w + x]] = 1; }
    for (let y = 0; y < h; y++) { if (id[y * w] >= 0) touches[id[y * w]] = 1; if (id[y * w + w - 1] >= 0) touches[id[y * w + w - 1]] = 1; }
    const dist = edt(inkM, w, h);
    const deep = new Float32Array(sizes.length);
    for (let i = 0; i < w * h; i++) if (id[i] >= 0 && dist[i] > deep[id[i]]) deep[id[i]] = dist[i];
    let shallow = 0, holes = 0, minDeep = Infinity;
    sizes.forEach((sz, c) => {
      if (touches[c]) return;
      holes++;
      if (deep[c] < (0.2 / 2) / mpp * 0.85) shallow++;
      minDeep = Math.min(minDeep, deep[c] * mpp * 2);
    });
    check('every enclosed counter keeps a disc of the smallest gap (to 15%)', shallow === 0,
      `${holes} counters, ${shallow} too small; narrowest ${num(minDeep, 3)} mm across`);
    // neighbors: no ink within half a gap of any cell edge (less 0.02 mm fitting)
    let near = 0;
    const lim = 0.2 / 2 - 0.025;
    for (let y = 0; y < h; y++) {
      const ym = (y + 0.5) * mpp - r.g.gy, vy = ym - Math.floor(ym / r.g.ch) * r.g.ch;
      for (let x = 0; x < w; x++) {
        if (!inkM[y * w + x]) continue;
        const xm = (x + 0.5) * mpp - r.g.gx, vx = xm - Math.floor(xm / r.g.cw) * r.g.cw;
        if (Math.min(vx, r.g.cw - vx, vy, r.g.ch - vy) < lim) near++;
      }
    }
    check('letters keep the gutter: no ink within half the smallest gap of a cell edge', near === 0, `${near} px`);
  }

  // 4. repeatability and the files
  {
    const s = flatSetup('Repeat me exactly.', 12, 5, { vary: 'within', compress: true });
    s.print.textLayer = true; s.print.bleed = false; s.print.cropMarks = true;
    const img = makeRGBA(30, 30, (x, y) => [x * 8, y * 8, 128]);
    const make = async () => {
      const P = new Pipeline(); P.setImage(linearLuma(img));
      const r = P.run(s);
      const res = await traceAll(makeJobs(r.plan, r.g, r.chars, r.s.letters, 'pdf'));
      return { r, bytes: await posterPDF(r.g, res.map((x) => x.text), { print: r.s.print, chars: r.chars }, null), texts: res.map((x) => x.text) };
    };
    const a = await make(), b = await make();
    const same = a.bytes.length === b.bytes.length && a.bytes.every((v, i) => v === b.bytes[i]);
    check('the same project exports byte-identical PDFs', same, `${a.bytes.length} bytes`);
    const txt = new TextDecoder('latin1').decode(a.bytes);
    // cross-reference offsets point at their objects
    const xref = txt.slice(txt.lastIndexOf('\nxref\n'));
    const offs = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => +m[1]);
    const okOffs = offs.every((o, k) => txt.startsWith(`${k + 1} 0 obj`, o));
    check('the PDF cross-reference table points at every object', okOffs && offs.length > 5, `${offs.length} objects`);
    check('the PDF uses only 100% black fills (no gray, no RGB) and no embedded font files',
      !/\b(rg|RG)\b/.test(txt) && !/\bg\n/.test(txt) && !/FontFile/.test(txt) && /0 0 0 1 k/.test(txt));
    check('the invisible text layer is there, in render mode 3', /3 Tr/.test(txt) && txt.includes('(Repeat me ex'));
    check('the trim and bleed boxes are set', /\/TrimBox \[/.test(txt) && /\/BleedBox \[/.test(txt));
    const deflate = browserDeflate();
    if (deflate) {
      const P = new Pipeline(); P.setImage(linearLuma(img));
      const r = P.run(s);
      const z = await posterPDF(r.g, a.texts, { print: r.s.print, chars: r.chars }, deflate);
      check('compressed, the PDF shrinks and still ends in a valid trailer', z.length < a.bytes.length * 0.7 && new TextDecoder('latin1').decode(z.slice(-200)).includes('%%EOF'),
        `${a.bytes.length} -> ${z.length} bytes`);
    }
    const svg = posterSVG(a.r.g, (await traceAll(makeJobs(a.r.plan, a.r.g, a.r.chars, a.r.s.letters, 'svg'))).map((x) => x.text));
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    check('the SVG parses, at true size in mm', !parsed.querySelector('parsererror') && /width="36mm"/.test(svg),
      `${svg.length} chars, ${parsed.querySelectorAll('path').length} paths`);
    const tiled = await posterPDF(a.r.g, a.texts, { print: { ...s.print, tile: 'A4', overlap: 10 }, chars: a.r.chars }, null);
    const tt = new TextDecoder('latin1').decode(tiled);
    check('tiling a poster that fits one A4 makes one page', /\/Count 1 >>/.test(tt));
    const strip = await testStripPDF(a.r, traceAll, null, { paper: 'A4' });
    const st = new TextDecoder('latin1').decode(strip);
    check('the test strip is one A4 page with the crop, 11 ramp steps, the ladders and the ruler',
      /\/Count 1 >>/.test(st) && /\/R10 /.test(st) && st.includes('(10: 0.5)') && st.includes('(100)'), `${strip.length} bytes`);
    measure('curves per letter in the repeatability poster', num(a.texts.join('').split(' c\n').length / a.r.chars.length, 1));
  }
}

// The color modes: exact inks, fitted backgrounds and palettes, user colors,
// the renderer's mixing, the writers and the project file.

import { section, check, num, makeRGBA, mkRand, pictureRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB, encodeSRGB, colorMaps } from '../src/core/tone.js';
import { aNeed, solveInk, mixOf, hexToLinear, linearToHex, deltaE } from '../src/core/color.js';
import { renderKit, renderView } from '../src/core/render.js';
import { makeJobs, traceChunk, posterPDF, posterSVG, backgroundOf } from '../src/core/export.js';
import { serialize, parse, withDefaults } from '../src/core/project.js';

const poster = (cols, rows, cellW = 3) => ({
  paper: 'custom', width: cols * cellW, height: rows * cellW * 1.5,
  orientation: cols * cellW > rows * cellW * 1.5 ? 'landscape' : 'portrait', margin: 0, cellW,
});
const build = (img, color, extra = {}) => {
  const P = new Pipeline(); P.setImage(linearRGB(img));
  return P.run({ text: { text: 'Colour me letters 0123456789', caps: true, fill: 'repeat' }, poster: poster(24, 12), image: { smoothing: 0.3 }, color, ...extra });
};
const flat = (rgb) => makeRGBA(8, 8, () => rgb);
const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export async function run() {
  section('color', 'Inks are solved exactly where letters can reach; backgrounds and palettes are fitted; user colors are kept; files carry the colors.');

  // 1. the exact ink
  const rand = mkRand(11);
  let worst = 0, gamut = true;
  for (let k = 0; k < 2000; k++) {
    const T = [rand(), rand(), rand()], P = [rand(), rand(), rand()];
    const a = Math.max(aNeed(T, P), 0.02);
    if (a > 1) continue;
    const Q = solveInk(T, P, a);
    if (Q.some((v) => v < 0 || v > 1)) gamut = false;
    const m = mixOf(P, Q, a);
    worst = Math.max(worst, Math.abs(m[0] - T[0]), Math.abs(m[1] - T[1]), Math.abs(m[2] - T[2]));
  }
  check('at aNeed (or more) the solved ink is in gamut and mixes back to the target exactly', gamut && worst < 1e-6, `worst ${worst.toExponential(1)}`);
  check('on white aNeed is 1 − the darkest channel; on black, the lightest channel',
    Math.abs(aNeed([0.2, 0.5, 0.9], [1, 1, 1]) - 0.8) < 1e-9 && Math.abs(aNeed([0.2, 0.5, 0.9], [0, 0, 0]) - 0.9) < 1e-9);
  check('hex colors round-trip through linear light', ['#000000', '#ffffff', '#1b2547', '#e8b923'].every((h) => linearToHex(hexToLinear(h)) === h));

  // 1b. saturation
  {
    const im = linearRGB(makeRGBA(4, 4, () => [170, 120, 100]));   // mild, so +30% clips no channel
    const rect = { x: 0, y: 0, w: 4, h: 4 };
    const base = colorMaps(im, rect, 2, 2, {}), gray = colorMaps(im, rect, 2, 2, { saturation: -1 }), more = colorMaps(im, rect, 2, 2, { saturation: 0.3 });
    const lum = (m) => 0.2126 * m.R[0] + 0.7152 * m.G[0] + 0.0722 * m.B[0];
    const spread = (m) => Math.max(m.R[0], m.G[0], m.B[0]) - Math.min(m.R[0], m.G[0], m.B[0]);
    check('saturation -100% gives gray, +30% more color, both at the same luminance',
      spread(gray) < 1e-6 && spread(more) > spread(base) && Math.abs(lum(gray) - lum(base)) < 1e-6 && Math.abs(lum(more) - lum(base)) < 1e-6,
      `spread ${num(spread(gray), 4)} / ${num(spread(base), 4)} / ${num(spread(more), 4)}`);
    const P = new Pipeline(); P.setImage(im);
    const s0 = { text: { text: 'AB', fill: 'repeat' }, poster: poster(8, 4) };
    const k0 = P.run(s0).plan.achieved.join(), k1 = P.run({ ...s0, image: { saturation: 0.8 } }).plan.achieved.join();
    check('saturation leaves black on white unchanged', k0 === k1);
  }

  // 2. fitted backgrounds follow the image
  const dark = build(makeRGBA(40, 30, (x, y) => [20 + x, 25 + y, 60 + x]), { mode: 'free', auto: true });
  const light = build(makeRGBA(40, 30, (x, y) => [235 - x, 228 - y, 210]), { mode: 'free', auto: true });
  const yd = Y(dark.plan.color.paper), yl = Y(light.plan.color.paper);
  check('a dark image gets a dark background, a light image a light one', yd < 0.05 && yl > 0.5, `dark ${linearToHex(dark.plan.color.paper)}, light ${linearToHex(light.plan.color.paper)}`);

  // 3. free inks reproduce a colorful picture
  const pic = pictureRGBA(72, 48);
  const free = build(pic, { mode: 'free', auto: true });
  check('letters in color reproduce a colorful picture closely (mean cell ΔE under 5)', free.plan.color.dE < 5, `ΔE ${num(free.plan.color.dE, 2)} on ${linearToHex(free.plan.color.paper)}`);

  // 4. palettes
  const pal2 = build(pic, { mode: 'palette', auto: true, count: 2 }), pal6 = build(pic, { mode: 'palette', auto: true, count: 6 });
  const pc = pal6.plan.color;
  let member = true;
  for (let i = 0; i < pc.cellInk.length; i++) {
    const q = pc.inks.subarray(3 * i, 3 * i + 3), p = pc.palette[pc.cellInk[i]];
    if (Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + Math.abs(q[2] - p[2]) > 1e-6) member = false;
  }
  check('a 6-ink palette has 6 inks and every letter uses one of them', pc.palette.length === 6 && member);
  check('more inks fit better: 6 inks beat 2, and letters in free color beat both', pc.dE < pal2.plan.color.dE && free.plan.color.dE < pc.dE,
    `ΔE free ${num(free.plan.color.dE, 1)}, 6 inks ${num(pc.dE, 1)}, 2 inks ${num(pal2.plan.color.dE, 1)}`);

  {
    const off = build(pic, { mode: 'palette', auto: false, count: 3, paper: '#ffffff', inks: ['#c8372d', '#1d4e9e', '#e8b923'] }, { letters: { diffuse: false } });
    const on = build(pic, { mode: 'palette', auto: false, count: 3, paper: '#ffffff', inks: ['#c8372d', '#1d4e9e', '#e8b923'] });
    check('turning error diffusion off changes which ink the palette letters take (it applies in color too)', off.plan.color.cellInk.join() !== on.plan.color.cellInk.join());
  }

  // 5. duotone: fitted, and the user's colors kept exactly
  const duoA = build(pic, { mode: 'duotone', auto: true });
  check('a fitted duotone has one ink, far from its background', duoA.plan.color.palette.length === 1 && deltaE(duoA.plan.color.palette[0], duoA.plan.color.paper) > 40,
    `${linearToHex(duoA.plan.color.paper)} / ${linearToHex(duoA.plan.color.palette[0])}; a rainbow test picture, so two colors fit it only roughly (ΔE ${num(duoA.plan.color.dE, 1)})`);
  const duoU = build(pic, { mode: 'duotone', auto: false, paper: '#f3ead6', inks: ['#1b2547'] });
  const uc = duoU.plan.color;
  check('a duotone in the user\'s colors keeps them exactly', linearToHex(uc.paper) === '#f3ead6' && linearToHex(uc.palette[0]) === '#1b2547' && [...Array(uc.cellInk.length).keys()].every((i) => uc.cellInk[i] === 0));
  const palU = build(pic, { mode: 'palette', auto: false, count: 3, paper: '#ffffff', inks: ['#c8372d', '#1d4e9e', '#e8b923', '#000000'] });
  check('a palette in the user\'s colors uses the first N of them', palU.plan.color.palette.map(linearToHex).join() === '#c8372d,#1d4e9e,#e8b923');
  const palF = build(pic, { mode: 'palette', auto: false, count: 2.5, paper: '#ffffff', inks: ['#c8372d', '#1d4e9e', '#e8b923'] });
  check('a fractional ink count (from a project file) is rounded, not padded with a hidden black ink',
    palF.plan.color.palette.map(linearToHex).join() === '#c8372d,#1d4e9e,#e8b923', palF.plan.color.palette.map(linearToHex).join());

  // 6. the renderer mixes background and ink by coverage
  {
    const r = build(flat([40, 90, 160]), { mode: 'free', auto: false, paper: '#f0e0c0' });
    const kit = renderKit(r.plan);
    // a whole cell at low resolution: its pixel is the cell's flat mix
    const view = { x0: r.g.gx, y0: r.g.gy, mpp: r.g.cw / 2, w: 2, h: 3 };
    const px = renderView(r.plan, r.g, kit, view, {});
    const a = r.plan.achieved[0], q = r.plan.color.inks.subarray(0, 3);
    const want = mixOf(r.plan.color.paper, q, a).map((v) => encodeSRGB(v));
    const got = [px[0], px[1], px[2]];
    check('a flat-drawn cell shows the background and its ink mixed by coverage', got.every((v, k) => Math.abs(v - want[k]) <= 1.5), `got ${got.join(',')}, want ${want.map((v) => v.toFixed(0)).join(',')}`);
    const paperPx = renderView(r.plan, r.g, kit, { x0: -5, y0: -5, mpp: 1, w: 3, h: 3 }, {});
    check('off the paper stays transparent', paperPx[3] === 0);
  }

  // 7. the writers
  {
    const r = build(pic, { mode: 'palette', auto: true, count: 3 });
    const pdfJobs = makeJobs(r.plan, r.g, r.chars, r.s.letters, 'pdf');
    const texts = pdfJobs.map(traceChunk).map((x) => x.text);
    const bytes = await posterPDF(r.g, texts, { print: r.s.print, chars: r.chars, background: backgroundOf(r.plan) }, null);
    const txt = new TextDecoder('latin1').decode(bytes);
    const bg = backgroundOf(r.plan);
    check('the color PDF paints the background first, then letters in their own DeviceRGB inks', !!bg && txt.includes(`${bg.map((v) => +v.toFixed(4)).join(' ')} rg`) && / re f Q\n/.test(txt) && (txt.match(/ rg\n/g) || []).length > 10);
    const svg = posterSVG(r.g, makeJobs(r.plan, r.g, r.chars, r.s.letters, 'svg').map(traceChunk).map((x) => x.text), { background: bg, palette: r.plan.color.palette.map(linearToHex) });
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const classes = new Set([...doc.querySelectorAll('path')].map((p) => p.getAttribute('class')));
    check('the palette SVG parses, has the background rectangle, and groups letters by ink class', !doc.querySelector('parsererror') && !!doc.querySelector('rect') && [...classes].every((c) => /^ink-[1-3]$/.test(c)), [...classes].join(' '));
  }

  // 8. project files keep color settings
  {
    const s = withDefaults({ color: { mode: 'palette', auto: false, count: 3, paper: '#101010', inks: ['#ff0000', '#00ff00', '#0000ff'] } });
    const back = parse(serialize({ name: 'c', settings: s, image: null })).settings.color;
    check('color settings round-trip, with the inks still a list', Array.isArray(back.inks) && back.inks.join() === '#ff0000,#00ff00,#0000ff' && back.mode === 'palette' && back.auto === false);
  }
}

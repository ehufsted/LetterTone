// Tone, layout and text, the planner, the curve fitter and the project file.

import { section, check, num, makeRGBA, mkRand } from './runner.js';
import { linearLuma, resample, coverageMap, planCrop, toneCurve, encodeSRGB } from '../src/core/tone.js';
import { grid, fitCellWidth, normalizeText, fillCells, paperSize } from '../src/core/layout.js';
import { charsOf } from '../src/core/skeletons.js';
import { fitLoop, flattenFitted } from '../src/core/fit.js';
import { serialize, parse, withDefaults, FORMAT_VERSION } from '../src/core/project.js';
import { Pipeline } from '../src/pipeline.js';

export function run() {
  section('core.tone', 'Averages are taken in linear light; the tone controls keep black and white; the crop keeps the frame\'s shape.');
  {
    // a checkerboard of black and white averages to half the LIGHT, not to stored 128
    const img = makeRGBA(64, 64, (x, y) => ((x + y) % 2 ? [255, 255, 255] : [0, 0, 0]));
    const L = linearLuma(img);
    const out = resample(L.Y, 64, 64, { x: 0, y: 0, w: 64, h: 64 }, 8, 8);
    const mean = out.reduce((s, v) => s + v, 0) / out.length;
    check('a black/white checkerboard shrinks to 50% linear light (it would look like stored 188, not 128)', Math.abs(mean - 0.5) < 1e-4 && Math.abs(encodeSRGB(mean) - 188) < 1, `${num(mean, 4)} -> sRGB ${num(encodeSRGB(mean), 1)}`);
    const c = toneCurve({ brightness: 0.3, contrast: 0.5, midtones: -0.4 });
    check('tone controls keep black black and white white at any midtones setting', Math.abs(toneCurve({ midtones: 0.7 })(0)) < 1e-9 && Math.abs(toneCurve({ midtones: -0.7 })(1) - 1) < 1e-9);
    check('brightness raises a midtone, contrast spreads tones apart', c(0.2) > 0.2 && toneCurve({ contrast: 0.5 })(0.1) < 0.1 && toneCurve({ contrast: 0.5 })(0.6) > 0.6);
    const r = planCrop(1000, 500, 2 / 3, { cx: 0.9, cy: 0.5, zoom: 1 });
    check('the crop has the frame\'s aspect, fills the image height, and slides back inside', Math.abs(r.w / r.h - 2 / 3) < 1e-9 && Math.abs(r.h - 500) < 1e-9 && r.x + r.w <= 1000 + 1e-9, `x ${num(r.x, 1)} w ${num(r.w, 1)}`);
    const flat = makeRGBA(10, 10, () => [128, 128, 128]);
    const C = coverageMap(linearLuma(flat), { x: 0, y: 0, w: 10, h: 10 }, 6, 9, {}, 1);
    const want = 1 - ((128 / 255 + 0.055) / 1.055) ** 2.4;
    check('a flat sRGB 128 wants 78.4% coverage (1 - linear 0.216)', C.every((v) => Math.abs(v - want) < 2e-3), `${num(C[0], 4)} vs ${num(want, 4)}`);
  }

  section('core.layout', 'Paper, the grid, fitting text once, and text normalization.');
  {
    const g = grid({ paper: 'A1', orientation: 'portrait', margin: 0, cellW: 3 });
    check('A1 with 3 mm cells is 198 × 186 letters (36,828), as in the design', g.cols === 198 && g.rows === 186, `${g.cols} × ${g.rows}`);
    const g2 = grid({ paper: 'A1', orientation: 'portrait', margin: 0, cellW: 2 });
    const g6 = grid({ paper: 'A1', orientation: 'portrait', margin: 0, cellW: 6 });
    check('2 mm cells give 297 × 280 and 6 mm give 99 × 93', g2.cols === 297 && g2.rows === 280 && g6.cols === 99 && g6.rows === 93, `${g2.cols}×${g2.rows}, ${g6.cols}×${g6.rows}`);
    const L = paperSize({ paper: 'A4', orientation: 'landscape' });
    check('landscape swaps the paper', L.W === 297 && L.H === 210);
    const gb = grid({ paper: 'A4', orientation: 'portrait', margin: 0, cellW: 3 }, { bleed: true });
    check('with no margin and bleed on, the letters run 3 mm past the trim', gb.area.x === -3 && gb.area.w === 216);
    const area = { w: 594, h: 841 };
    let ok = true;
    for (const n of [10, 500, 5000, 36828, 50000]) {
      const cw = fitCellWidth(n, area);
      const fits = (w) => Math.floor(594 / w + 1e-9) * Math.floor(841 / (1.5 * w) + 1e-9);
      if (!(fits(cw) >= n && fits(cw + 0.01) < n + 1e9)) ok = false;
      if (fits(cw + 0.02) >= n && cw < 500) ok = ok && fits(cw + 0.02) < n; // largest to 0.01 mm
    }
    check('"fit once" finds a letter size at which the text fits', ok);
    check('A1 holds 36,828 characters at 3 mm, so 36,828 characters fit once at 3 mm', fitCellWidth(36828, area) === 3, String(fitCellWidth(36828, area)));
    const sup = new Set(charsOf(1));
    const t = normalizeText('Crème brûlée — “très” ½ ★ naïve', { caps: true, spaces: 'dot' }, sup);
    check('accents dropped, dashes and quotes made plain, capitals; ½ and ★ reported', t.text === 'CREME BRULEE - "TRES" NAIVE' &&
      t.unsupported.map(([c]) => c).join('') === '½★', `"${t.text}", unsupported ${t.unsupported.map(([c, n]) => c + '×' + n).join(' ')}`);
    const t2 = normalizeText('a ★ b', { caps: false, unsupported: 'replace', replaceWith: '?' }, sup);
    check('unsupported characters can be replaced instead', t2.text === 'a ? b', t2.text);
    const tp = normalizeText('Shall I compare thee to a summer’s day? Rough—winds; “May” & 5€ / 18!\\x', { caps: true, stripPunct: true }, sup);
    check('removing punctuation keeps letters, digits and spaces; dashes and slashes become spaces; nothing is reported unsupported',
      tp.text === 'SHALL I COMPARE THEE TO A SUMMERS DAY ROUGH WINDS MAY 5 18 X' && tp.unsupported.length === 0, `"${tp.text}"`);
    const tj = normalizeText('wait…what red,green rock&roll 3×4 3.5 1,000 summer’s O\'Neill', { caps: true, stripPunct: true }, sup);
    check('marks between letters become spaces (× too, not the letter X); apostrophes and digit separators join',
      tj.text === 'WAIT WHAT RED GREEN ROCK ROLL 3 4 35 1000 SUMMERS ONEILL', `"${tj.text}"`);
    const t3 = normalizeText('one  two\n\nthree', { caps: false, spaces: 'remove' }, sup);
    check('spaces can be removed; runs of white space count once', t3.text === 'onetwothree');
    const f = fillCells('AB', 7, 'repeat');
    const c = fillCells('ABCDE', 3, 'cut');
    check('repeat puts a space between copies; cut stops when full', f.chars.join('') === 'AB AB A' && c.chars.join('') === 'ABC');
    // breaking lines at spaces: rows of 8
    const rows = (r) => { const s2 = r.chars.join(''); return [0, 8, 16, 24].map((k) => s2.slice(k, k + 8)); };
    const w1 = fillCells('THE QUICK BROWN FOX', 32, 'once', 'dot', 8, true);
    check('breaking at spaces moves a word that does not fit to the next row, padding with blanks',
      rows(w1).join('|') === 'THE     |QUICK   |BROWN   |FOX     ' && w1.fits, rows(w1).join('|'));
    const w2 = fillCells('ANTIDISESTABLISHMENT IS', 24, 'once', 'dot', 8, true);
    check('a word longer than a row is broken across rows', rows(w2).slice(0, 3).join('|') === 'ANTIDISE|STABLISH|MENT IS ', rows(w2).join('|'));
    const wc = fillCells('THE QUICK BROWN FOX', 32, 'once', 'dot', 8, true, 'center');
    check('centered: each row\'s spare cells split between its ends (the odd one at the end)',
      rows(wc).join('|') === '  THE   | QUICK  | BROWN  |  FOX   ', rows(wc).join('|'));
    const wj = fillCells('A BC DE F GH IJ', 24, 'once', 'dot', 8, true, 'justify');
    check('justified: spare cells go between the words, wider gaps first, and the last line stays left',
      rows(wj).slice(0, 2).join('|') === 'A  BC DE|F GH IJ ', rows(wj).join('|'));
    const wj1 = fillCells('ONE TWO THREE', 24, 'cut', 'dot', 8, true, 'justify');
    const wj2 = fillCells('AB CD EFGH IJ', 8, 'cut', 'dot', 8, true, 'justify');
    check('justified: a row of one word stays left; a row the grid cuts off mid-text is still justified',
      rows(wj1).slice(0, 2).join('|') === 'ONE  TWO|THREE   ' && rows(wj2)[0] === 'AB    CD', `${rows(wj1).join('|')} / ${rows(wj2)[0]}`);
    const wr = fillCells('AB CD EF', 24, 'repeat', 'dot', 8, true, 'justify');
    check('justified while repeating: every row runs edge to edge', rows(wr).slice(0, 3).every((r) => r[0] !== ' ' && r[7] !== ' '), rows(wr).join('|'));
    const w3 = fillCells('AB CD', 16, 'repeat', 'dot', 8, true);
    check('repeating while breaking at spaces starts the text again', rows(w3).slice(0, 2).join('|') === 'AB CD AB|CD AB CD', rows(w3).join('|'));
  }

  section('core.plan', 'Error diffusion keeps the mean; varying within letters keeps each letter\'s coverage.');
  {
    const P = new Pipeline();
    const rand = mkRand(7);
    const img = makeRGBA(60, 90, (x, y) => { const v = 255 * (0.5 + 0.4 * Math.sin(x / 6) * Math.cos(y / 9)) + 20 * (rand() - 0.5); return [v, v, v]; });
    P.setImage(linearLuma(img));
    const s = {
      text: { text: 'The quick brown fox jumps over the lazy dog 0123456789', caps: true, fill: 'repeat' },
      poster: { paper: 'custom', width: 120, height: 180, orientation: 'portrait', margin: 0, cellW: 3 },
      image: { compress: true },
    };
    const r = P.run(s);
    const p = r.plan;
    let want = 0, got = 0;
    for (let i = 0; i < p.target.length; i++) { want += p.target[i]; got += p.achieved[i]; }
    want /= p.target.length; got /= p.target.length;
    // error is lost only off the grid's edges and where it is capped
    check('mean achieved coverage is within 2% of the mean wanted tone (error diffusion carries the shortfalls)', Math.abs(got - want) < 0.02, `${num(got, 4)} vs ${num(want, 4)}`);
    let inRange = true;
    for (let i = 0; i < p.achieved.length; i++) { const gl = p.glyphs[p.cellGlyph[i]]; if (p.achieved[i] < gl.cMin - 1e-6 || p.achieved[i] > gl.cMax + 1e-6) inRange = false; }
    check('every cell stays within its character\'s reach', inRange);
    let rr = true;
    for (let i = 0; i < p.cellGlyph.length; i++) {
      const gl = p.glyphs[p.cellGlyph[i]];
      for (let k = p.offsets[i]; k < p.offsets[i + 1]; k++) if (p.Rv[k] < gl.rMin - 1e-6 || p.Rv[k] > gl.rMax + 1e-6) rr = false;
    }
    check('every vertex radius stays between the character\'s thinnest and thickest', rr);
    const flatR = P.run({ ...s, letters: { vary: 'letter' } }).plan;
    let same = true;
    for (let i = 0; i < flatR.cellGlyph.length; i++) for (let k = flatR.offsets[i] + 1; k < flatR.offsets[i + 1]; k++) if (flatR.Rv[k] !== flatR.Rv[flatR.offsets[i]]) same = false;
    check('"per letter" gives each letter one radius throughout', same);
    // diffusion off: every cell takes its own wanted tone, clamped to its character's reach
    const nd = P.run({ ...s, letters: { diffuse: false } }).plan;
    let own = true;
    for (let i = 0; i < nd.achieved.length; i++) {
      const gl = nd.glyphs[nd.cellGlyph[i]];
      if (Math.abs(nd.achieved[i] - Math.min(gl.cMax, Math.max(gl.cMin, nd.target[i]))) > 1e-6) own = false;
    }
    check('with error diffusion off, every cell takes its own tone clamped to its reach (nothing passed on)', own);
    // "cut" with lines broken at spaces: the too-long note must count the
    // cells wrapping leaves empty, and its size must really fit
    {
      const words = Array.from({ length: 120 }, (_, k) => ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO'][k % 5]).join(' ');
      const small = { poster: { paper: 'custom', width: 60, height: 90, orientation: 'portrait', margin: 0, cellW: 3 } };
      const wrapped = P.run({ ...small, text: { text: words, fill: 'cut', wrap: true } });
      const plain = P.run({ ...small, text: { text: words, fill: 'cut', wrap: false } });
      const fc = wrapped.info.fitCell;
      const atFit = P.run({ ...small, text: { text: words, fill: 'once', wrap: true } });
      check('cut with lines broken at spaces offers a size that really fits once (smaller than without wrapping)',
        fc && plain.info.fitCell && fc < plain.info.fitCell && atFit.g.cw <= fc + 1e-9,
        `wrapped ${fc} mm, unwrapped ${plain.info.fitCell} mm; fit once picks ${atFit.g.cw} mm`);
    }
    const cache1 = P.run(s), cache2 = P.run(s);
    check('an unchanged run reuses the cached plan', cache1.plan === cache2.plan);
    // settings a mode does not read must not make a new plan
    const heavier = P.run({ ...s, letters: { ...s.letters, weight: 1.2 } });
    const fitted = { ...s, text: { ...s.text, source: 'choose' } };
    const f1 = P.run(fitted), f2 = P.run({ ...fitted, text: { ...fitted.text, text: 'SOMETHING ELSE' } });
    check('the stroke weight does not replan your text, nor the text fitted characters', heavier.plan === cache2.plan && f1.plan === f2.plan);
  }

  section('core.fit', 'Fitted curves stay within the tolerance of the traced points.');
  {
    // a circle of radius 1 mm sampled every 0.04 mm, and a rounded rectangle with corners
    const loops = [];
    const circ = [];
    for (let k = 0; k < 157; k++) { const a = (2 * Math.PI * k) / 157; circ.push(Math.cos(a), Math.sin(a)); }
    loops.push(['circle', circ]);
    const rect = [];
    for (let x = 0; x < 2; x += 0.04) rect.push(x, 0);
    for (let y = 0; y < 1; y += 0.04) rect.push(2, y);
    for (let x = 2; x > 0; x -= 0.04) rect.push(x, 1);
    for (let y = 1; y > 0; y -= 0.04) rect.push(0, y);
    loops.push(['rectangle', rect]);
    for (const [name, L] of loops) {
      const F = fitLoop(L, 0.01);
      const pts = flattenFitted(F, 400);
      const n = pts.length / 2;
      let worst = 0;
      for (let i = 0; i < L.length; i += 2) {
        let best = Infinity;
        for (let k = 0; k < n; k++) {
          const ax = pts[2 * k], ay = pts[2 * k + 1], bx = pts[(2 * k + 2) % pts.length], by = pts[(2 * k + 3) % pts.length];
          const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
          const t = L2 ? Math.max(0, Math.min(1, ((L[i] - ax) * dx + (L[i + 1] - ay) * dy) / L2)) : 0;
          best = Math.min(best, Math.hypot(ax + t * dx - L[i], ay + t * dy - L[i + 1]));
        }
        worst = Math.max(worst, best);
      }
      check(`${name}: every traced point within 0.01 mm of the fitted curve, in few curves`, worst < 0.0105 && F.segs.length <= 12, `worst ${num(worst, 4)} mm, ${F.segs.length} curves`);
    }
  }

  section('core.project', 'Projects round-trip through their JSON file; foreign or newer files are refused.');
  {
    const settings = withDefaults({ text: { text: 'Hello' }, poster: { cellW: 4.2 }, letters: { set: 1, legibility: 1.2 } });
    const json = serialize({ name: 'Test', settings, image: { name: 'a.png', dataURL: 'data:image/png;base64,AAAA' } });
    const back = parse(json);
    check('settings, name and image come back unchanged', JSON.stringify(back.settings) === JSON.stringify(settings) && back.name === 'Test' && back.image.dataURL.endsWith('AAAA'));
    check('the skeleton set is saved with the project', JSON.parse(json).letters.set === 1);
    let refused = 0;
    for (const bad of ['not json', '{"manifest":{"format":"other"}}', `{"manifest":{"format":"lettertone-project","formatVersion":${FORMAT_VERSION + 1}}}`]) {
      try { parse(bad); } catch { refused++; }
    }
    check('a non-project file, another format and a newer version are all refused', refused === 3);
    const old = parse('{"manifest":{"format":"lettertone-project","formatVersion":1},"text":{"text":"x"}}');
    check('missing settings are filled with defaults', old.settings.poster.paper === 'Letter' && old.settings.text.text === 'x');
  }
}

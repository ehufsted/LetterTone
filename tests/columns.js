// Columns: the text in n columns that read top to bottom, then on to the
// next, with empty gutters between them, monospaced and proportional.

import { section, check, makeRGBA } from './runner.js';
import { Pipeline } from '../src/pipeline.js';
import { linearRGB } from '../src/core/tone.js';
import { monoColumns, propColumns, monoGap, grid, scatterColumns } from '../src/core/layout.js';
import { posterPDF } from '../src/core/export.js';

const WORDS = 'ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIET KILO LIMA MIKE NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY XRAY YANKEE ZULU';
const TEXT = [WORDS, WORDS, WORDS].join(' ');
const img = makeRGBA(40, 30, (x, y) => { const v = 30 + 5 * x + 2 * y; return [v, v, v]; });
const poster = (extra = {}) => ({ paper: 'custom', width: 60, height: 45, orientation: 'landscape', margin: 0, cellW: 3, ...extra });
const run1 = (s) => { const P = new Pipeline(); P.setImage(linearRGB(img)); return P.run(s); };

/** The characters of the columns, read column by column (gutters left out). */
function readColumns(r, rowSep = '') {
  const { g, chars } = r, nCol = Math.max(...g.ccol) + 1;
  let out = '';
  for (let c = 0; c < nCol; c++) for (let row = 0; row < g.rows; row++) {
    if (out) out += rowSep;
    for (let i = g.rowStart[row]; i < g.rowStart[row + 1]; i++) if (g.ccol[i] === c) out += chars[i];
  }
  return out;
}

export async function run() {
  section('columns', 'Text in columns reads down each column, then on to the next; gutters are empty paper; fill, wrap and the text layer follow the columns.');

  // 1. monospaced column arithmetic
  const a = monoColumns(30, 3, 2), b = monoColumns(5, 4, 2);
  check('three columns of a 30-letter row, 2 apart, take 8 letters each, the spare letter split between the ends',
    a.n === 3 && a.per === 8 && a.left === 1, JSON.stringify(a));
  check('columns too narrow for a letter are dropped (5 letters cannot hold 4 columns 2 apart)', b.n === 2 && b.per === 1, JSON.stringify(b));

  check('a monospaced gap in mm rounds to the nearest whole letter, at least one, and 0 stays 0',
    monoGap(7, 3) === 2 && monoGap(1, 3) === 1 && monoGap(0, 3) === 0 && monoGap(4.4, 3) === 1);

  // 2. monospaced: reading order and gutters
  const mono = run1({ poster: poster(), text: { text: TEXT, fill: 'cut', columns: 2, columnGap: 6 } });
  const g = mono.g, mc = monoColumns(g.cols, 2, 2);
  const read = readColumns(mono);
  check('monospaced: the text reads down the first column, then on down the second',
    read === TEXT.slice(0, read.length) && read.length === 2 * mc.per * g.rows, `${g.cols} × ${g.rows} letters, columns of ${mc.per}`);
  let gutters = true;
  for (let i = 0; i < g.n; i++) if (g.ccol[i] < 0 && (mono.chars[i] !== null || !mono.plan.glyphs[mono.plan.cellGlyph[i]].empty || mono.plan.achieved[i] !== 0)) gutters = false;
  check('monospaced: every cell outside the columns is empty paper, with no dots though spaces are dots', gutters && g.ccol.some((c) => c < 0));
  check('the note counts only the letters the columns hold', mono.info.cells === 2 * mc.per * g.rows, `${mono.info.cells} of ${g.n} cells`);

  // 3. wrapping and fit once work per column
  const wrapped = run1({ poster: poster(), text: { text: TEXT, fill: 'cut', wrap: true, columns: 2, columnGap: 6 } });
  const words = new Set(WORDS.split(' '));
  let whole = true;
  for (let c = 0; c < 2; c++) for (let row = 0; row < wrapped.g.rows; row++) {
    let line = '';
    for (let i = wrapped.g.rowStart[row]; i < wrapped.g.rowStart[row + 1]; i++) if (wrapped.g.ccol[i] === c) line += wrapped.chars[i];
    for (const w of line.trim().split(/ +/)) if (w && !words.has(w)) whole = false;
  }
  check('breaking lines at spaces breaks them at each column\'s edge: every column row holds whole words', whole);
  const once = run1({ poster: poster(), text: { text: TEXT, fill: 'once', columns: 3, columnGap: 3 } });
  const onceWrap = run1({ poster: poster(), text: { text: TEXT, fill: 'once', wrap: true, columns: 3, columnGap: 3 } });
  check('fit once sizes the letters so the whole text fits in the columns (with or without breaking at spaces)',
    once.info.used === once.info.total && readColumns(once).startsWith(TEXT) && readColumns(onceWrap, ' ').replace(/ +/g, ' ').trim() === TEXT && once.info.cells >= TEXT.length,
    `${once.g.cw} mm in columns of ${monoColumns(once.g.cols, 3, monoGap(3, once.g.cw)).per}; ${onceWrap.g.cw} mm wrapped`);

  // 4. proportional columns
  const prop = run1({ poster: poster({ widths: 'prop' }), text: { text: TEXT, fill: 'cut', columns: 3, columnGap: 6 } });
  const pg = prop.g, pc = propColumns(pg.area.w, pg.cw, 3, 6);
  let edges = true, gutterSpaces = true;
  for (let row = 0; row < pg.rows; row++) {
    for (let c = 0; c < 3; c++) {
      const idx = [];
      for (let i = pg.rowStart[row]; i < pg.rowStart[row + 1]; i++) if (pg.ccol[i] === c) idx.push(i);
      const x0 = c * (pc.colW + pc.gapW);
      if (Math.abs(pg.cx[idx[0]] - x0) > 1e-6 || Math.abs(pg.cx[idx[idx.length - 1]] + pg.cwid[idx[idx.length - 1]] - (x0 + pc.colW)) > 1e-6) edges = false;
    }
    for (let i = pg.rowStart[row]; i < pg.rowStart[row + 1]; i++) if (pg.ccol[i] < 0 && (prop.chars[i] !== null || !prop.plan.glyphs[prop.plan.cellGlyph[i]].empty || Math.abs(pg.cwid[i] - 6) > 1e-9)) gutterSpaces = false;
  }
  check('proportional: every column row runs exactly from its column\'s left edge to its right edge', edges, `columns ${pc.colW.toFixed(1)} mm, gaps ${pc.gapW} mm`);
  const pread = readColumns(prop);
  check('proportional: the text reads down each column in turn, and each gutter is one empty box exactly the gap wide', gutterSpaces && pread === TEXT.slice(0, pread.length) && pread.length > 50);
  check('proportional: the plan covers every box', prop.plan.achieved.length === pg.n && prop.plan.achieved.every(Number.isFinite));

  // 5. the PDF's invisible text layer reads in column order
  const bytes = await posterPDF(mono.g, [], { print: { textLayer: true }, chars: mono.chars }, null);
  const pdf = new TextDecoder('latin1').decode(bytes);
  const layer = [...pdf.matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]).join('');
  check('the invisible text layer gives the text in reading order, column by column', layer === read, `${layer.slice(0, 30)}…`);
  // ...also on a poster too big to spread its boxes into one call (A0, 2 mm letters)
  const big = grid({ paper: 'A0', orientation: 'portrait', margin: 0, cellW: 2 });
  const bmc = monoColumns(big.cols, 3, monoGap(6, big.cw));
  const bchars = scatterColumns(big, new Array(bmc.per * bmc.n * big.rows).fill('A'), bmc);
  let bigOk = true, tjs = 0;
  try {
    const bb = new TextDecoder('latin1').decode(await posterPDF(big, [], { print: { textLayer: true }, chars: bchars }, null));
    tjs = (bb.match(/\) Tj/g) || []).length;
  } catch (e) { bigOk = false; tjs = e.message; }
  check('a big poster in columns writes its text layer (one entry per column letter)', bigOk && tjs === bmc.per * bmc.n * big.rows, `${big.n.toLocaleString()} boxes, ${tjs} entries`);

  // 6. gaps are edges: no tone warnings there, and the letters beside them are not darkened
  const gray = makeRGBA(64, 48, () => [119, 119, 119]);
  const flatRun = (cols, color) => { const P = new Pipeline(); P.setImage(linearRGB(gray)); return P.run({ poster: poster({ width: 120, height: 90 }), text: { text: TEXT, fill: 'repeat', columns: cols, columnGap: 6 }, ...(color ? { color } : {}) }); };
  const one = flatRun(1), three = flatRun(3);
  let gutWarn = 0, besideInk = 0, besideN = 0, otherInk = 0, otherN = 0;
  const tg = three.g;
  for (let i = 0; i < tg.n; i++) {
    if (tg.ccol[i] < 0) { if (three.plan.warn[i]) gutWarn++; continue; }
    const c = i % tg.cols, beside = (c > 0 && tg.ccol[i - 1] < 0) || (c < tg.cols - 1 && tg.ccol[i + 1] < 0);
    if (beside) { besideInk += three.plan.achieved[i]; besideN++; } else { otherInk += three.plan.achieved[i]; otherN++; }
  }
  const w1 = one.plan.nDark + one.plan.nLight, w3 = three.plan.nDark + three.plan.nLight;
  check('tone warnings skip the gaps: none on a gap, and no more on the letters than with one column', gutWarn === 0 && w3 <= w1 + 2, `one column ${w1}, three ${w3}`);
  besideInk /= besideN; otherInk /= otherN;
  check('error diffusion stops at a gap: the letters beside one keep the tone of the rest (within 1%)', Math.abs(besideInk - otherInk) < 0.01, `${besideInk.toFixed(3)} beside gaps, ${otherInk.toFixed(3)} elsewhere`);

  // 7. columns in color: gaps show the background, and only letters count
  const col = flatRun(3, { mode: 'free', auto: true });
  const cp = col.plan.color;
  let paperGaps = true, letters = 0;
  for (let i = 0; i < col.g.n; i++) {
    if (col.g.ccol[i] < 0) { for (let k = 0; k < 3; k++) if (Math.abs(cp.inks[3 * i + k] - cp.paper[k]) > 1e-6) paperGaps = false; if (col.plan.achieved[i] !== 0) paperGaps = false; }
    else if (!col.plan.glyphs[col.plan.cellGlyph[i]].empty) letters++;
  }
  check('in color, the gaps stay bare background and the contrast note counts letters only',
    paperGaps && cp.contrast.letters <= letters && Number.isFinite(cp.dE), `ΔE ${cp.dE.toFixed(1)}, ${cp.contrast.letters} letters`);
}

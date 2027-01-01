// Export: tracing letters into outlines and writing PDF or SVG, plus the
// printed test strip.
//
// Tracing is cut into jobs of whole rows. A job is plain data (it can be
// posted to a worker) and traceChunk turns it into the outline text of its
// cells, in the target format. Jobs are independent, so they run in
// parallel; their results are joined in order, so the file is the same
// whichever finishes first.
//
// The outlines are written ONCE, in mm with y down, into a form XObject; its
// matrix maps mm to points. The poster page draws it once; tiled pages each
// draw it clipped and shifted. Only filled shapes, no strokes, no embedded
// fonts: in black, 100% black only (DeviceCMYK 0 0 0 1, no grays); in color,
// the background as one rectangle and each letter in its own sRGB fill.

import { template, geometry } from './glyphs.js';
import { traceCell, exportRes, loopArea } from './trace.js';
import { fitLoop, flattenFitted } from './fit.js';
import { PdfDoc, PT_PER_MM, fmt, pdfString } from './pdf.js';
import { PAPERS, monoCells, propFrame } from './layout.js';
import { glyphSet, glyphWidth } from './skeletons.js';
import { makePlan } from './plan.js';
import { APP_VERSION } from './project.js';
import { makeChooserPlan } from './choose.js';
import { encodeSRGB } from './tone.js';

/** Fitting tolerance, mm. Half the 0.02 mm budget: at 0.02 the fits bulge
 *  enough to add up to 1% ink to a cell (measured); at 0.01, 0.25%. */
export const FIT_TOL = 0.01;
/** Gaps on the test strip's ladder, mm. */
export const GAP_LADDER = [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5];
const LINE_LADDER = [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3];
/** The largest PNG, in pixels: its canvas alone takes 4 bytes a pixel, and
 *  browsers refuse canvases much past a quarter of a billion pixels. */
export const PNG_MAX_PX = 100e6;

/** A PNG's size in pixels at `dpi` for a poster W x H mm, and the highest whole dpi under PNG_MAX_PX. */
export function pngSize(W, H, dpi) {
  const mpp = 25.4 / dpi;
  const w = Math.round(W / mpp), h = Math.round(H / mpp);
  return { w, h, ok: w * h <= PNG_MAX_PX, maxDpi: Math.floor(25.4 * Math.sqrt(PNG_MAX_PX / (W * H))) };
}

/**
 * Trace the cells of one job.
 * @param job {set, res, unit, cw, ch, gx, gy, cols, cells: [{c, r, ch}], Rv, offs,
 *   margin, shrink, tol, clean, format: 'pdf' | 'svg' | 'loops'}
 * @returns {{text, curves, cells, loops?}}
 */
export function traceChunk(job) {
  const out = [];
  const loopsOut = job.format === 'loops' ? [] : null;
  let curves = 0;
  job.cells.forEach((cell, q) => {
    if (cell.ch === null) { if (loopsOut) loopsOut.push([]); return; }
    const tp = template(cell.ch, job.set, job.res), ge = geometry(cell.ch, job.set);
    const loops = traceCell({
      tp, ge, Rv: job.Rv, o: job.offs[q], margin: job.margin, shrink: job.shrink,
      ox: cell.ox, oy: cell.oy, unit: job.unit,
    }, job.clean);
    const fitted = loops.map((L) => fitLoop(L, job.tol));
    for (const F of fitted) curves += F.segs.length;
    if (loopsOut) { loopsOut.push(fitted); return; }
    if (!fitted.length) return;
    const fill = job.fills ? job.fills[q] : null;
    if (job.format === 'pdf') {
      let s = fill ? `${fill.pdf} rg\n` : '';
      for (const F of fitted) {
        s += `${fmt(F.start[0])} ${fmt(F.start[1])} m\n`;
        for (const g of F.segs) {
          s += g[0] === 'L' ? `${fmt(g[1][0])} ${fmt(g[1][1])} l\n`
            : `${fmt(g[1][0])} ${fmt(g[1][1])} ${fmt(g[2][0])} ${fmt(g[2][1])} ${fmt(g[3][0])} ${fmt(g[3][1])} c\n`;
        }
        s += 'h\n';
      }
      out.push(s + 'f*\n');
    } else {
      let d = '';
      for (const F of fitted) {
        d += `M${fmt(F.start[0])} ${fmt(F.start[1])}`;
        for (const g of F.segs) {
          d += g[0] === 'L' ? `L${fmt(g[1][0])} ${fmt(g[1][1])}`
            : `C${fmt(g[1][0])} ${fmt(g[1][1])} ${fmt(g[2][0])} ${fmt(g[2][1])} ${fmt(g[3][0])} ${fmt(g[3][1])}`;
        }
        d += 'Z';
      }
      out.push(fill
        ? `<path${fill.ink !== null ? ` class="ink-${fill.ink + 1}"` : ''} fill="${fill.svg}" d="${d}"/>\n`
        : `<path d="${d}"/>\n`);
    }
  });
  return { text: out.join(''), curves, cells: job.cells.length, loops: loopsOut };
}

/** The tracing settings common to every job of a plan, in units and mm. */
export function traceSettings(plan, g, letters) {
  return {
    set: plan.set, res: exportRes(g.unit), unit: g.unit, cw: g.cw, ch: g.ch, gx: g.gx, gy: g.gy, cols: g.cols,
    margin: plan.lim.margin + plan.lim.spread, shrink: plan.lim.spread, tol: FIT_TOL,
    // half a thinnest-stroke dot: a dot drawn at the thinnest stroke (the
    // space, a period, the dot of i in a light area) traces a little smaller
    // than its true area, and must not be taken for a speck
    clean: { minInk: 0.5 * Math.PI * ((letters.thinnest ?? 0.1) / 2) ** 2, minHole: Math.PI * ((letters.gap ?? 0.2) / 2) ** 2 },
  };
}

/**
 * Jobs for a rectangle of cells (default: the whole grid), `rowsPerJob` rows each.
 * @param region {c0, c1, r0, r1}, end-exclusive
 */
export function makeJobs(plan, g, chars, letters, format, { region = null, rowsPerJob = 6 } = {}) {
  const base = traceSettings(plan, g, letters);
  // a region is rows r0..r1 and boxes whose middle lies in x0..x1 (mm from gx)
  const R = region || { x0: -Infinity, x1: Infinity, r0: 0, r1: g.rows };
  const jobs = [];
  for (let r0 = R.r0; r0 < R.r1; r0 += rowsPerJob) {
    const r1 = Math.min(R.r1, r0 + rowsPerJob);
    const cells = [], offs = [], parts = [];
    let total = 0;
    for (let r = r0; r < r1; r++) {
      for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) {
        const mid = g.cx[i] + g.cwid[i] / 2;
        if (mid < R.x0 || mid >= R.x1) continue;
        const gl = plan.glyphs[plan.cellGlyph[i]];
        // the letter sits centered in its box
        cells.push({ i, r, ch: gl.empty ? null : gl.ch, ox: g.gx + g.cx[i] + (g.cwid[i] - g.cn[i]) / 2, oy: g.gy + r * g.ch });
        offs.push(total);
        const a = plan.offsets[i], b = plan.offsets[i + 1];
        parts.push(plan.Rv.subarray(a, b)); total += b - a;
      }
    }
    const Rv = new Float32Array(total);
    let p = 0;
    for (const s of parts) { Rv.set(s, p); p += s.length; }
    const job = { ...base, format, cells, offs: Int32Array.from(offs), Rv };
    if (plan.color) job.fills = cells.map(({ i }) => fillOf(plan, i));
    jobs.push(job);
  }
  return jobs;
}

/** A cell's ink as PDF DeviceRGB operands and an SVG color (sRGB). */
function fillOf(plan, i) {
  const q = plan.color.inks.subarray(3 * i, 3 * i + 3);
  const e = [...q].map((v) => encodeSRGB(v) / 255);
  return {
    pdf: e.map((v) => fmt(v, 4)).join(' '),
    svg: '#' + e.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join(''),
    ink: plan.color.cellInk ? plan.color.cellInk[i] : null,
  };
}

/** An sRGB 0..1 triple as #rrggbb. */
const hexOf = (e) => '#' + e.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

/** The plan's background as sRGB 0..1, or null for white paper. */
export function backgroundOf(plan) {
  if (!plan.color) return null;
  const e = plan.color.paper.map((v) => encodeSRGB(v) / 255);
  return e.every((v) => v > 0.998) ? null : e;
}

// ---------- PDF ----------

const K = PT_PER_MM;
const MARKS_MM = 12;          // room outside the bleed for crop marks
const TILE_MARGIN_MM = 8;     // unprintable edge of a home printer page

function fontObjects(doc) {
  return {
    helv: doc.add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    cour: doc.add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'),
  };
}

/** The outlines as one form XObject: mm, y down, top-left of the trim at (0, 0). */
function artObject(doc, g, H, texts, bbox) {
  const body = '0 0 0 1 k\n' + texts.join('');
  return doc.addStream(
    `/Type /XObject /Subtype /Form /BBox [${bbox.map((v) => fmt(v)).join(' ')}] /Matrix [${fmt(K, 6)} 0 0 ${fmt(-K, 6)} 0 ${fmt(H * K)}] /Resources << >>`,
    body);
}

/** Helvetica text at (x, y) mm from the page's top-left (page height pageH mm). */
const label = (x, y, size, s, pageH) => `BT /F1 ${size} Tf ${fmt(x * K)} ${fmt((pageH - y) * K)} Td ${pdfString(s)} Tj ET\n`;

/**
 * The poster as a PDF.
 * @param texts  traceChunk(...).text of every job, in order
 * @param opts   {print, chars, name}
 */
export async function posterPDF(g, texts, opts, deflate) {
  const { print = {}, chars = null, name = 'LetterTone poster', background = null } = opts;
  const bgOp = background ? `${background.map((v) => fmt(v, 4)).join(' ')} rg\n` : '';
  const doc = new PdfDoc();
  const catalog = doc.ref(), pagesRef = doc.ref();
  const fonts = fontObjects(doc);
  const b = g.bleed, mk = print.cropMarks ? MARKS_MM : 0;
  const art = artObject(doc, g, g.H, texts, [-b, -b, g.W + b, g.H + b]);
  const res = `<< /XObject << /Art ${art} 0 R >> /Font << /F1 ${fonts.helv} 0 R /F2 ${fonts.cour} 0 R >> >>`;
  const pageRefs = [];

  if (print.tile && print.tile !== 'off') {
    const [pw, ph] = PAPERS[print.tile] || PAPERS.A4;
    const ov = Math.max(0, print.overlap ?? 10);
    const rw = pw - 2 * TILE_MARGIN_MM, rh = ph - 2 * TILE_MARGIN_MM;
    const nx = Math.max(1, Math.ceil((g.W - ov) / (rw - ov) - 1e-9)), ny = Math.max(1, Math.ceil((g.H - ov) / (rh - ov) - 1e-9));
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x0 = i * (rw - ov), y0 = j * (rh - ov);
        const w = Math.min(rw, g.W - x0), h = Math.min(rh, g.H - y0);
        const L = TILE_MARGIN_MM, T = TILE_MARGIN_MM;
        let c = 'q\n';
        c += `${fmt(L * K)} ${fmt((ph - T - h) * K)} ${fmt(w * K)} ${fmt(h * K)} re W n\n`;
        if (bgOp) c += `${bgOp}${fmt(L * K)} ${fmt((ph - T - h) * K)} ${fmt(w * K)} ${fmt(h * K)} re f\n`;
        // put poster point (x0, y0) at the region's top-left: the art maps
        // trim (0, 0) to page (0, H*K), so shift by (L - x0, (ph - T) - (H - y0))
        c += `1 0 0 1 ${fmt((L - x0) * K)} ${fmt((ph - T - g.H + y0) * K)} cm /Art Do Q\n`;
        // alignment: crosses at the region's corners, ticks where the overlap ends
        c += '0 0 0 1 K 0.3 w\n';
        const cross = (x, y) => `${fmt((x - 3) * K)} ${fmt((ph - y) * K)} m ${fmt((x + 3) * K)} ${fmt((ph - y) * K)} l ${fmt(x * K)} ${fmt((ph - y - 3) * K)} m ${fmt(x * K)} ${fmt((ph - y + 3) * K)} l S\n`;
        c += cross(L, T) + cross(L + w, T) + cross(L, T + h) + cross(L + w, T + h);
        if (i > 0) c += `[2 2] 0 d ${fmt((L + ov) * K)} ${fmt((ph - T + 4) * K)} m ${fmt((L + ov) * K)} ${fmt((ph - T) * K)} l S ${fmt((L + ov) * K)} ${fmt((ph - T - h) * K)} m ${fmt((L + ov) * K)} ${fmt((ph - T - h - 4) * K)} l S [] 0 d\n`;
        if (j > 0) c += `[2 2] 0 d ${fmt((L - 4) * K)} ${fmt((ph - T - ov) * K)} m ${fmt(L * K)} ${fmt((ph - T - ov) * K)} l S ${fmt((L + w) * K)} ${fmt((ph - T - ov) * K)} m ${fmt((L + w + 4) * K)} ${fmt((ph - T - ov) * K)} l S [] 0 d\n`;
        c += '0 0 0 1 k\n' + label(L, ph - 3, 7, `${name} - row ${j + 1} of ${ny}, column ${i + 1} of ${nx}. Print at 100%. ` +
          `Sheets overlap by ${ov} mm: trim a sheet at its dashed marks and lay it over the sheet to its left or above.`, ph);
        const content = doc.addStream('', c);
        pageRefs.push(doc.add(`<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${fmt(pw * K)} ${fmt(ph * K)}] /Resources ${res} /Contents ${content} 0 R >>`));
      }
    }
  } else {
    const o = b + mk;
    const PW = g.W + 2 * o, PH = g.H + 2 * o;
    let c = bgOp ? `q ${bgOp}${fmt((o - b) * K)} ${fmt((o - b) * K)} ${fmt((g.W + 2 * b) * K)} ${fmt((g.H + 2 * b) * K)} re f Q\n` : '';
    c += `q 1 0 0 1 ${fmt(o * K)} ${fmt(o * K)} cm /Art Do Q\n`;
    if (mk) {
      c += '0 0 0 1 K 0.25 w\n';
      const gap = b + 2, len = MARKS_MM - 4;
      for (const [x, sx] of [[o, -1], [o + g.W, 1]]) {
        for (const [y, sy] of [[o, -1], [o + g.H, 1]]) {
          const yy = PH - y;
          c += `${fmt((x + sx * gap) * K)} ${fmt(yy * K)} m ${fmt((x + sx * (gap + len)) * K)} ${fmt(yy * K)} l S\n`;
          c += `${fmt(x * K)} ${fmt((yy - sy * gap) * K)} m ${fmt(x * K)} ${fmt((yy - sy * (gap + len)) * K)} l S\n`;
        }
      }
    }
    if (print.textLayer && chars) {
      // invisible (render mode 3) Courier, stretched so each character sits on its cell;
      // proportional rows place every character on its own box
      const fs = g.ch * 0.8 * K;
      c += `BT 3 Tr /F2 ${fmt(fs, 2)} Tf\n`;
      const box = (i, r) => `${fmt((g.cwid[i] * K) / (0.6 * fs) * 100, 2)} Tz 1 0 0 1 ${fmt((o + g.gx + g.cx[i]) * K)} ${fmt((PH - (o + g.gy + (r + 0.8) * g.ch)) * K)} Tm ${pdfString(chars[i])} Tj\n`;
      // in columns, each column top to bottom, then the next, so the text
      // copies out in reading order (gutters are left out)
      let nCol = 0;   // (a loop: spreading a big poster's boxes into Math.max overflows the stack)
      if (g.ccol) for (let i = 0; i < g.n; i++) if (g.ccol[i] + 1 > nCol) nCol = g.ccol[i] + 1;
      for (let col = 0; col < nCol; col++) {
        for (let r = 0; r < g.rows; r++) {
          for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) if (g.ccol[i] === col) c += box(i, r);
        }
      }
      if (!nCol) {
        for (let r = 0; r < g.rows; r++) {
          if (g.prop) { for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) c += box(i, r); continue; }
          const y = (PH - (o + g.gy + (r + 0.8) * g.ch)) * K;
          const row = chars.slice(g.rowStart[r], g.rowStart[r + 1]).join('');
          c += `${fmt((g.cw * K) / (0.6 * fs) * 100, 2)} Tz 1 0 0 1 ${fmt((o + g.gx) * K)} ${fmt(y)} Tm ${pdfString(row)} Tj\n`;
        }
      }
      c += 'ET\n';
    }
    const content = doc.addStream('', c);
    const trim = [o, o, o + g.W, o + g.H].map((v) => fmt(v * K)).join(' ');
    const bl = [o - b, o - b, o + g.W + b, o + g.H + b].map((v) => fmt(v * K)).join(' ');
    pageRefs.push(doc.add(`<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${fmt(PW * K)} ${fmt(PH * K)}] /TrimBox [${trim}] /BleedBox [${bl}] /Resources ${res} /Contents ${content} 0 R >>`));
  }
  doc.set(pagesRef, `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`);
  doc.set(catalog, `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`);
  return doc.bytes(catalog, deflate, `<< /Producer ${pdfString('LetterTone ' + APP_VERSION)} /Title ${pdfString(name)} >>`);
}

/** The poster as SVG, at true size in mm. */
export function posterSVG(g, texts, { name = 'LetterTone poster', background = null, palette = null } = {}) {
  const b = g.bleed;
  const W = g.W + 2 * b, H = g.H + 2 * b;
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(W)}mm" height="${fmt(H)}mm" viewBox="${fmt(-b)} ${fmt(-b)} ${fmt(W)} ${fmt(H)}">\n` +
    `<title>${name.replace(/[<&]/g, '')}</title>\n` +
    (b ? `<!-- the trim is 0 0 ${fmt(g.W)} ${fmt(g.H)}; ${b} mm of bleed around it -->\n` : '') +
    (background ? `<rect x="${fmt(-b)}" y="${fmt(-b)}" width="${fmt(W)}" height="${fmt(H)}" fill="${hexOf(background)}"/>\n` : '') +
    (palette ? `<!-- inks: ${palette.map((h, k) => `ink-${k + 1} ${h}`).join(', ')} -->\n` : '') +
    `<g fill="#000" fill-rule="evenodd">\n${texts.join('')}</g>\n</svg>\n`;
}

// ---------- test strip ----------

/**
 * A one-page test print at true size: a crop of the poster, a gray ramp in
 * letters, a ladder of fine lines and gaps, and a 100 mm ruler.
 * @param trace  async (jobs) => results, in order (a worker pool or traceChunk)
 */
export async function testStripPDF(result, trace, deflate, { paper = 'A4', name = 'LetterTone' } = {}) {
  const { g, plan, s, chars } = result;
  const [pw, ph] = PAPERS[paper] || PAPERS.A4;
  const M = 12, usable = pw - 2 * M;
  const doc = new PdfDoc();
  const catalog = doc.ref(), pagesRef = doc.ref();
  const fonts = fontObjects(doc);
  let c = '0 0 0 1 k\n';
  c += label(M, M + 4, 11, `${name} test strip - print at 100% (actual size), no scaling`, ph);
  c += label(M, M + 9, 7, `Poster ${fmt(g.W, 1)} x ${fmt(g.H, 1)} mm, letters ${fmt(g.cw, 2)} x ${fmt(g.ch, 2)} mm; thinnest ${s.letters.thinnest} mm, ` +
    `smallest gap ${s.letters.gap} mm, ink spread ${s.print.spread || 0} mm.`, ph);

  // 1. the poster crop, centered, whole cells
  const cropTop = M + 13, cropH = 110;
  // the middle `usable` mm of the rows (whole boxes; with monospaced letters, whole columns)
  const nr = Math.max(1, Math.min(g.rows, Math.floor(cropH / g.ch)));
  const r0 = Math.max(0, Math.floor((g.rows - nr) / 2));
  let rx0 = Math.max(0, (g.rowW - usable) / 2), rx1 = Math.min(g.rowW, rx0 + usable);
  if (!g.prop) { const nc = Math.max(1, Math.min(g.cols, Math.floor(usable / g.cw))), c0 = Math.max(0, Math.floor((g.cols - nc) / 2)); rx0 = c0 * g.cw; rx1 = (c0 + nc) * g.cw; }
  const cropJobs = makeJobs(plan, g, chars, s.letters, 'pdf', { region: { x0: rx0, x1: rx1, r0, r1: r0 + nr } });
  // the boxes actually taken: their outer edges
  let bx0 = Infinity, bx1 = -Infinity;
  for (const job of cropJobs) for (const cell of job.cells) { bx0 = Math.min(bx0, g.cx[cell.i]); bx1 = Math.max(bx1, g.cx[cell.i] + g.cwid[cell.i]); }
  if (!isFinite(bx0)) { bx0 = rx0; bx1 = rx1; }
  const nc = (bx1 - bx0) / g.cw;   // the crop's width, in letter widths
  const cropTexts = (await trace(cropJobs)).map((r) => r.text);
  const ax = g.gx + bx0, ay = g.gy + r0 * g.ch;
  const art = artObject(doc, g, g.H, cropTexts, [ax, ay, ax + nc * g.cw, ay + nr * g.ch]);
  const ox = M + (usable - nc * g.cw) / 2;
  const bg = backgroundOf(plan);
  if (bg) c += `q ${bg.map((v) => fmt(v, 4)).join(' ')} rg ${fmt(ox * K)} ${fmt((ph - cropTop - nr * g.ch) * K)} ${fmt(nc * g.cw * K)} ${fmt(nr * g.ch * K)} re f Q\n`;
  c += `q 1 0 0 1 ${fmt((ox - ax) * K)} ${fmt((ph - cropTop - g.H + ay) * K)} cm /Art Do Q\n`;
  c += label(M, cropTop + nr * g.ch + 4, 7, `Above: the middle of the poster at true size (rows ${r0 + 1}-${r0 + nr}).`, ph);

  // 2. gray ramp in letters: 11 flat steps 0..100%, each clamped to its letters' reach
  const rampTop = cropTop + nr * g.ch + 9;
  const steps = 11, blockW = usable / steps;
  const bc = Math.max(1, Math.floor((blockW - 2) / g.cw)), br = Math.max(1, Math.min(3, Math.floor(18 / g.ch)));
  const rg = monoCells({ ...g, cols: bc * steps, rows: br, gx: 0, gy: 0,
    area: { x: 0, y: 0, w: bc * steps * g.cw, h: br * g.ch } });
  const rampChars = [];
  const textChars = chars.filter((ch) => ch && ch !== ' ');   // not spaces, nor the empty cells of column gaps
  for (let i = 0; i < rg.cols * rg.rows; i++) rampChars.push(textChars.length ? textChars[i % textChars.length] : 'A');
  if (g.prop && s.text.source !== 'choose') {
    // a proportional poster's ramp uses its letters: each at its natural
    // width, centered in its ramp box, as letters sit in the poster's boxes
    rg.prop = true;
    const gs = glyphSet(s.letters.set || 1, g.aspect, true);
    for (let i = 0; i < rg.n; i++) rg.cn[i] = Math.min(rg.cwid[i], glyphWidth(rampChars[i], gs) * rg.unit);
  }
  const MX = rg.mapX, MY = rg.mapY;
  const C = new Float32Array(rg.cols * MX * rg.rows * MY);
  for (let y = 0; y < rg.rows * MY; y++) for (let x = 0; x < rg.cols * MX; x++) C[y * rg.cols * MX + x] = Math.floor(x / (bc * MX)) / (steps - 1);
  // fitted characters: the ramp is drawn as the poster is, one weight with
  // characters chosen for each step; otherwise the text's letters, thicker per step
  const fitted = s.text.source === 'choose';
  // fitted proportional: the chooser lays the ramp's rows out across the
  // ramp's own width (its area); each block takes the letters whose middle
  // falls in it
  if (fitted && g.prop) propFrame(rg);
  const rplan = fitted
    ? makeChooserPlan(rg, C, { ...s, image: { ...s.image, compress: false } })
    : makePlan(rg, rampChars, C, { ...s, image: { ...s.image, compress: false }, letters: { ...s.letters, vary: 'letter' } });
  if (fitted) rampChars.splice(0, rampChars.length, ...rplan.chars);
  const rampRefs = [];
  // each block sits in its own slot: shift block k right by k * (blockW - bc * cw)
  for (let k = 0; k < steps; k++) {
    const sub = makeJobs(rplan, rg, rampChars, s.letters, 'pdf', { region: { x0: k * bc * g.cw, x1: (k + 1) * bc * g.cw, r0: 0, r1: br }, rowsPerJob: 3 });
    const t = (await trace(sub)).map((r) => r.text);
    const a = artObject(doc, rg, rg.rows * rg.ch, t, [k * bc * g.cw, 0, (k + 1) * bc * g.cw, br * g.ch]);
    const bx = M + k * blockW + (blockW - bc * g.cw) / 2 - k * bc * g.cw;
    c += `q 1 0 0 1 ${fmt(bx * K)} ${fmt((ph - rampTop - br * g.ch) * K)} cm /R${k} Do Q\n`;
    c += label(M + k * blockW + blockW / 2 - 3, rampTop + br * g.ch + 4, 7, `${k * 10}%`, ph);
    rampRefs.push(a);
  }

  // 3. ladders: lines of each width, then numbered gaps between solid bars
  const lt = rampTop + br * g.ch + 12;
  c += label(M, lt - 2, 8, 'Lines (mm):', ph);
  let x = M;
  for (const w of LINE_LADDER) {
    for (let q = 0; q < 4; q++) c += `${fmt((x + q * 1.2) * K)} ${fmt((ph - lt - 10) * K)} ${fmt(w * K)} ${fmt(10 * K)} re f\n`;
    c += label(x, lt + 14, 6, String(w), ph);
    x += 8;
  }
  x += 6;
  c += label(x, lt - 2, 8, 'Gaps (number: mm). Note the widest gap that has CLOSED UP.', ph);
  GAP_LADDER.forEach((gw, n) => {
    c += `${fmt(x * K)} ${fmt((ph - lt - 10) * K)} ${fmt(3 * K)} ${fmt(10 * K)} re f\n`;
    c += `${fmt((x + 3 + gw) * K)} ${fmt((ph - lt - 10) * K)} ${fmt(3 * K)} ${fmt(10 * K)} re f\n`;
    c += label(x, lt + 14, 6, `${n + 1}: ${gw}`, ph);
    x += 9.2;
  });

  // 4. ruler
  const rt = lt + 24;
  c += `${fmt(M * K)} ${fmt((ph - rt) * K)} ${fmt(100 * K)} ${fmt(0.3 * K)} re f\n`;
  for (let mm = 0; mm <= 100; mm++) {
    const hgt = mm % 10 === 0 ? 5 : mm % 5 === 0 ? 3.5 : 2;
    c += `${fmt((M + mm - 0.075) * K)} ${fmt((ph - rt - hgt) * K)} ${fmt(0.15 * K)} ${fmt(hgt * K)} re f\n`;
    if (mm % 10 === 0) c += label(M + mm - 1.5, rt + 9, 6, String(mm), ph);
  }
  c += label(M + 104, rt + 4, 8, '<- this ruler must measure exactly 100 mm', ph);
  c += label(M, rt + 16, 7, 'Then in LetterTone, under Export, set "Widest closed gap" to the gap you noted: the ink spread is half of it.', ph);

  const xo = [`/Art ${art} 0 R`];
  rampRefs.forEach((r, k) => xo.push(`/R${k} ${r} 0 R`));
  const resources = `<< /XObject << ${xo.join(' ')} >> /Font << /F1 ${fonts.helv} 0 R /F2 ${fonts.cour} 0 R >> >>`;
  const content = doc.addStream('', c);
  const page = doc.add(`<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${fmt(pw * K)} ${fmt(ph * K)}] /Resources ${resources} /Contents ${content} 0 R >>`);
  doc.set(pagesRef, `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  doc.set(catalog, `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`);
  return doc.bytes(catalog, deflate, `<< /Producer ${pdfString('LetterTone ' + APP_VERSION)} /Title ${pdfString(name + ' test strip')} >>`);
}

/** Area inked by fitted loops (even-odd), mm^2. */
export function fittedArea(fitted) {
  let a = 0, big = 0;
  const areas = fitted.map((F) => loopArea(flattenFitted(F, 24)));
  for (const v of areas) if (Math.abs(v) > Math.abs(big)) big = v;
  for (const v of areas) a += Math.sign(v) === Math.sign(big) ? Math.abs(v) : -Math.abs(v);
  return a;
}

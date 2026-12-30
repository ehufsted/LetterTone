// The engine: all heavy work, off the main thread. Holds the image and the
// current plan; answers render requests for the preview and the loupe; runs
// exports over a pool of tracer workers.
//
// Messages in:
//   {type:'image', luma}                 linear {w, h, Y, R, G, B}
//   {type:'update', id, settings}        replan; answers 'plan'
//   {type:'render', id, view, opts}      answers 'pixels' (RGBA, transferred)
//   {type:'specimen', id, settings, w, h} every character at five weights
//   {type:'export', id, kind, name}      kind: pdf | svg | png | strip;
//                                        answers 'progress'..., then 'file'
//   {type:'cancel', id}                  stop that export; answers 'cancelled'
//   {type:'auto', id, what, settings}    what: levels | weight; answers 'auto'
// Every answer carries the request's id; the app drops stale ones.

import { Pipeline } from './pipeline.js';
import { renderKit, renderView } from './core/render.js';
import { makeJobs, traceChunk, posterPDF, posterSVG, testStripPDF, backgroundOf, pngSize } from './core/export.js';
import { linearToHex } from './core/color.js';
import { browserDeflate } from './core/pdf.js';
import { encodeSRGB } from './core/tone.js';
import { charsOf, glyphSet, glyphWidth } from './core/skeletons.js';
import { monoCells, propCells, boxSpan } from './core/layout.js';
import { makePlan, glyphInfo } from './core/plan.js';

const pipe = new Pipeline();
let cur = null;        // last pipeline result
let kit = null;        // render templates for cur.plan
const exports = new Map();   // id -> {pool, cancelled}

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

function summarize(r) {
  const { g, plan, info } = r;
  // the wanted image, as the letters aim for it (after tones and compression)
  const { C, w, h } = plan.map;
  const px = new Uint8ClampedArray(w * h * 4);
  const rgb = plan.mapRGB;
  for (let i = 0; i < w * h; i++) {
    if (rgb) { px[4 * i] = encodeSRGB(rgb.R[i]); px[4 * i + 1] = encodeSRGB(rgb.G[i]); px[4 * i + 2] = encodeSRGB(rgb.B[i]); }
    else { const v = encodeSRGB(1 - C[i]); px[4 * i] = px[4 * i + 1] = px[4 * i + 2] = v; }
    px[4 * i + 3] = 255;
  }
  const color = plan.color ? {
    mode: plan.color.mode, paper: linearToHex(plan.color.paper), dE: plan.color.dE,
    palette: plan.color.palette ? plan.color.palette.map(linearToHex) : null, contrast: plan.color.contrast,
  } : null;
  // reach of the characters in use, for the Letters note
  const reach = plan.glyphs.filter((gl) => !gl.empty).map((gl, k) => ({ ch: gl.ch, cMin: gl.cMin, cMax: gl.cMax, count: plan.counts[k] }));
  let ink = 0;
  for (const a of plan.achieved) ink += a;
  return {
    g: { W: g.W, H: g.H, bleed: g.bleed, cw: g.cw, ch: g.ch, cols: g.cols, rows: g.rows, gx: g.gx, gy: g.gy, unit: g.unit, area: g.area, n: g.n, prop: g.prop, rowW: g.rowW },
    info, range: plan.range, nDark: plan.nDark, nLight: plan.nLight, reach,
    meanInk: ink / plan.achieved.length, lim: plan.lim, color,
    target: { w, h, data: px },
  };
}

function poolSize() { return Math.max(1, Math.min(8, (self.navigator.hardwareConcurrency || 4) - 1)); }

/** Run jobs over a fresh pool of tracers; resolves with results in job order. */
function runPool(jobs, ex, onDone) {
  return new Promise((resolve, reject) => {
    const n = Math.min(poolSize(), jobs.length) || 1;
    const workers = [];
    const results = new Array(jobs.length);
    let next = 0, done = 0;
    ex.pool = workers;
    const feed = (w) => {
      if (next >= jobs.length) return;
      const id = next++;
      w.postMessage({ id, job: jobs[id] });
    };
    for (let k = 0; k < n; k++) {
      const w = new Worker(new URL('./tracer.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.error) { workers.forEach((x) => x.terminate()); reject(new Error(m.error)); return; }
        results[m.id] = m;
        done++;
        onDone(done, jobs.length);
        if (done === jobs.length) { workers.forEach((x) => x.terminate()); resolve(results); return; }
        feed(w);
      };
      w.onerror = (e) => { workers.forEach((x) => x.terminate()); reject(new Error(e.message || 'tracer failed')); };
      workers.push(w);
      feed(w);
    }
  });
}

async function doExport(msg) {
  const ex = { pool: null, cancelled: false };
  exports.set(msg.id, ex);
  const r = cur;
  const name = msg.name || 'LetterTone poster';
  const progress = (f, stage) => { if (!ex.cancelled) post({ type: 'progress', id: msg.id, f, stage }); };
  const trace = (jobs, from = 0, span = 1) => (typeof Worker === 'undefined'
    ? Promise.resolve(jobs.map(traceChunk))
    : runPool(jobs, ex, (d, n) => progress(from + span * d / n, 'tracing letters')));
  let bytes, mime, ext;
  const t0 = performance.now();
  let curves = 0;
  if (msg.kind === 'png') {
    const dpi = r.s.print.pngDpi || 150, mpp = 25.4 / dpi;
    const { w, h, ok, maxDpi } = pngSize(r.g.W, r.g.H, dpi);
    if (!ok) throw new Error(`a ${dpi} dpi PNG of this poster would be ${w.toLocaleString()} × ${h.toLocaleString()} pixels, too large for the browser; choose ${maxDpi} dpi or less, or export PDF`);
    const k2 = renderKit(r.plan);
    const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    const strip = 256;
    for (let y = 0; y < h; y += strip) {
      if (ex.cancelled) return;
      const sh = Math.min(strip, h - y);
      const px = renderView(r.plan, r.g, k2, { x0: 0, y0: y * mpp, mpp, w, h: sh }, {});
      ctx.putImageData(new ImageData(px, w, sh), 0, y);
      progress(Math.min(1, (y + sh) / h), 'drawing pixels');
      await new Promise((res) => setTimeout(res, 0));
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    bytes = new Uint8Array(await blob.arrayBuffer()); mime = 'image/png'; ext = 'png';
  } else if (msg.kind === 'strip') {
    bytes = await testStripPDF(r, (jobs) => trace(jobs, 0, 0.5), browserDeflate(), { paper: r.s.print.stripPaper || 'A4', name });
    mime = 'application/pdf'; ext = 'test-strip.pdf';
  } else {
    const fmtName = msg.kind === 'svg' ? 'svg' : 'pdf';
    const jobs = makeJobs(r.plan, r.g, r.chars, r.s.letters, fmtName, { rowsPerJob: 4 });
    const res = await trace(jobs, 0, 0.9);
    if (ex.cancelled) return;
    curves = res.reduce((s, x) => s + x.curves, 0);
    progress(0.92, 'writing the file');
    const texts = res.map((x) => x.text);
    if (fmtName === 'svg') {
      bytes = new TextEncoder().encode(posterSVG(r.g, texts, { name, background: backgroundOf(r.plan), palette: r.plan.color && r.plan.color.palette ? r.plan.color.palette.map(linearToHex) : null })); mime = 'image/svg+xml'; ext = 'svg';
    } else {
      bytes = await posterPDF(r.g, texts, { print: r.s.print, chars: r.chars, name, background: backgroundOf(r.plan) }, browserDeflate());
      mime = 'application/pdf'; ext = 'pdf';
    }
  }
  if (ex.cancelled) return;
  exports.delete(msg.id);
  post({ type: 'file', id: msg.id, bytes, mime, ext, seconds: (performance.now() - t0) / 1000, curves, cells: r.g.n }, [bytes.buffer]);
}

/**
 * Every character in rows at five weights, from thinnest to thickest. With
 * proportional letters, each row of characters at their own widths.
 */
function specimen(msg) {
  const r = pipe.run(msg.settings);
  const prop = !!r.g.prop;
  const set = glyphSet(r.s.letters.set || 1, r.g.aspect, prop);
  const chars = charsOf(set);
  const steps = 5, perRow = 24;
  const lines = Math.ceil(chars.length / perRow);
  const rows = lines * steps + (steps - 1);
  // a blank row between the weights
  const lineOf = (row) => row % (lines + 1), blockOf = (row) => Math.floor(row / (lines + 1));
  const rowChars = (row) => (lineOf(row) < lines ? chars.slice(lineOf(row) * perRow, (lineOf(row) + 1) * perRow) : []);
  let g, cells;
  if (prop) {
    const width = (ch) => glyphWidth(ch, set) * r.g.unit;
    const rowsW = Array.from({ length: rows }, (_, row) => rowChars(row).map(width));
    const W = Math.max(...rowsW.map((rw) => rw.reduce((a2, b2) => a2 + b2, 0)));
    const H = rows * r.g.ch;
    g = { ...r.g, rows, gy: 0, W, H, bleed: 0, area: { x: 0, y: 0, w: W, h: H } };
    propCells(g, rowsW, { spread: false });
    cells = Array.from({ length: rows }, (_, row) => rowChars(row)).flat();
  } else {
    g = monoCells({ ...r.g, cols: perRow, rows, gx: 0, gy: 0, W: perRow * r.g.cw, H: rows * r.g.ch, bleed: 0 });
    cells = [];
    for (let row = 0; row < rows; row++) { const rc = rowChars(row); for (let c = 0; c < perRow; c++) cells.push(rc[c] ?? ' '); }
  }
  // weight: a fraction of the way from each character's own lightest to darkest
  const lim = r.plan.lim;
  const infos = new Map();
  const infoOf = (ch) => { if (!infos.has(ch)) infos.set(ch, glyphInfo(ch, set, lim)); return infos.get(ch); };
  const C = new Float32Array(g.mw * g.mh);
  for (let i = 0; i < g.n; i++) {
    const row = g.crow[i], f = blockOf(row) / (steps - 1);
    const info = infoOf(cells[i]);
    const v = cells[i] === ' ' ? 0 : info.cMin + f * (info.cMax - info.cMin);
    const [x0, x1] = boxSpan(g, i);
    for (let y = 0; y < g.mapY; y++) {
      for (let j = Math.max(0, Math.floor(x0)); j < Math.min(g.mw, Math.ceil(x1)); j++) C[(row * g.mapY + y) * g.mw + j] = v;
    }
  }
  const s = { ...r.s, image: { ...r.s.image, compress: false }, text: { ...r.s.text, spaces: 'blank' }, letters: { ...r.s.letters, vary: 'letter' } };
  const plan = makePlan(g, cells, C, s);
  const k2 = renderKit(plan);
  const mpp = Math.max(g.W / msg.w, g.H / msg.h);
  const w = Math.ceil(g.W / mpp), h = Math.ceil(g.H / mpp);
  const px = renderView(plan, g, k2, { x0: 0, y0: 0, mpp, w, h }, {});
  post({ type: 'pixels', id: msg.id, w, h, data: px, specimen: true }, [px.buffer]);
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'image') { pipe.setImage(msg.luma); return; }
    if (msg.type === 'update') {
      const t0 = performance.now();
      cur = pipe.run(msg.settings);
      const t1 = performance.now();
      kit = renderKit(cur.plan);
      const sum = summarize(cur);
      sum.ms = performance.now() - t0;
      sum.timing = { ...pipe.timing, pipeline: t1 - t0, kit: performance.now() - t1 };
      post({ type: 'plan', id: msg.id, ...sum }, [sum.target.data.buffer]);
      return;
    }
    if (msg.type === 'render') {
      if (!cur) return;
      const px = renderView(cur.plan, cur.g, kit, msg.view, msg.opts || {});
      post({ type: 'pixels', id: msg.id, kind: msg.kind, view: msg.view, w: msg.view.w, h: msg.view.h, data: px }, [px.buffer]);
      return;
    }
    if (msg.type === 'specimen') { specimen(msg); return; }
    if (msg.type === 'auto') {
      const values = msg.what === 'levels' ? pipe.autoLevels(msg.settings) : pipe.autoWeight(msg.settings);
      post({ type: 'auto', id: msg.id, what: msg.what, values });
      return;
    }
    if (msg.type === 'export') { await doExport(msg); return; }
    if (msg.type === 'cancel') {
      const ex = exports.get(msg.id);
      if (ex) { ex.cancelled = true; if (ex.pool) ex.pool.forEach((w) => w.terminate()); exports.delete(msg.id); }
      post({ type: 'cancelled', id: msg.id });
    }
  } catch (err) {
    post({ type: 'error', id: msg.id, message: String((err && err.message) || err), stack: err && err.stack });
  }
};

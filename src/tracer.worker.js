// One tracer of the export pool: traces the cells of a job (core/export.js)
// and returns their outline text. Templates are cached here between jobs.

import { traceChunk } from './core/export.js';

self.onmessage = (ev) => {
  const { id, job } = ev.data;
  try {
    const r = traceChunk(job);
    self.postMessage({ id, text: r.text, curves: r.curves, cells: r.cells });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};

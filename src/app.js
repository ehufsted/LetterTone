// UI. The only DOM user. All heavy work is in the engine worker
// (src/engine.worker.js); this file holds the project state, wires the
// controls, draws the preview from the worker's pixels, and writes the
// downloads.

import { withDefaults, serialize, parse } from './core/project.js';
import { DEFAULT_CHARSET } from './core/skeletons.js';
import { PAPER_NAMES } from './core/layout.js';
import { linearRGB, planCrop } from './core/tone.js';
import { GAP_LADDER, pngSize } from './core/export.js';
import { SAMPLE_IMAGE, SAMPLE_NAME, SAMPLE_TEXT } from './app/sample.js';

const $ = (id) => document.getElementById(id);
const MAX_IN = 2400;                    // longest side an image is reduced to for planning
const ACTUAL = 96 / 25.4;               // CSS px per mm at "100%" (CSS inch = 96 px)
const SIDE_GAP = 20;                    // mm between the poster and the image, side by side

const state = {
  settings: withDefaults({ text: { text: SAMPLE_TEXT } }),
  image: null,                          // {name, dataURL, canvas}
  name: 'Untitled poster', created: null,
  sum: null,                            // the worker's last plan summary
  view: { mode: 'poster', zoom: 1, cx: 0, cy: 0, fitted: false },
  px: null,                             // {bitmap, view}: last rendered pixels
  specimen: null,                       // ImageBitmap
  targetCanvas: null,
  history: [], hIndex: -1,
  exportId: null,
};
window.letterTone = state;              // for poking at from the console / a test driver

// ---------- worker ----------

const engine = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
let seq = 0, planId = 0, renderBusy = false, renderAgain = false, loupeBusy = false, loupeAgain = null;
const nextId = () => ++seq;

engine.onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'plan') { if (m.id === planId) onPlan(m); return; }
  if (m.type === 'pixels') {
    if (m.specimen) { state.specimen = await createImageBitmap(new ImageData(m.data, m.w, m.h)); draw(); setStatus('ready'); return; }
    const bmp = await createImageBitmap(new ImageData(m.data, m.w, m.h));
    if (m.kind === 'loupe') {
      loupeBusy = false;
      drawLoupe(bmp, m.view);
      if (loupeAgain) { const p = loupeAgain; loupeAgain = null; requestLoupe(p); }
      return;
    }
    renderBusy = false;
    if (state.px) state.px.bitmap.close();
    state.px = { bitmap: bmp, view: m.view };
    draw();
    setStatus('ready');
    if (renderAgain) { renderAgain = false; requestRender(); }
    return;
  }
  if (m.type === 'auto') { onAuto(m); return; }
  if (m.type === 'progress') { if (m.id === state.exportId) showProgress(m.f, m.stage); return; }
  if (m.type === 'file') { if (m.id === state.exportId) onFile(m); return; }
  if (m.type === 'cancelled') { if (m.id === state.exportId) endExport('Export cancelled.'); return; }
  if (m.type === 'error') {
    console.error(m.message, m.stack);
    clearTimeout(busyTimer); setBusy(false);
    if (m.id === planId) planSettled();
    if (m.id === state.exportId) endExport('Export failed: ' + m.message, true);
    renderBusy = false; loupeBusy = false;
    setStatus('error: ' + m.message, 'bad');
  }
};

// One plan at a time: the worker cannot stop a plan once begun, so while one
// runs, later changes wait and only the newest settings are sent after it
// (a slow plan would otherwise queue one plan per pause in a slider drag).
let planTimer = 0, busyTimer = 0, planInFlight = false, planWanted = false;
/** Dim the preview, with a note, while a slow plan runs. */
function setBusy(on) { $('stage').classList.toggle('busy', on); $('busy').hidden = !on; }
function replan(delay = 30) {
  clearTimeout(planTimer);
  planTimer = setTimeout(sendPlan, delay);
}
function sendPlan() {
  planTimer = 0;
  if (planInFlight) { planWanted = true; return; }
  planInFlight = true;
  planId = nextId();
  setStatus('planning…');
  clearTimeout(busyTimer);
  busyTimer = setTimeout(() => setBusy(true), 300);
  engine.postMessage({ type: 'update', id: planId, settings: state.settings });
}
/** The plan in flight has answered: send the one waiting, if any. */
function planSettled() {
  planInFlight = false;
  if (planWanted) { planWanted = false; sendPlan(); }
}
/**
 * Send a waiting plan now, so that a request posted next (an export) is
 * answered from the newest settings: the worker takes messages in order.
 * The plan in flight, if any, is superseded; its answer will be dropped.
 */
function flushPlan() {
  if (!planTimer && !planWanted) return;
  clearTimeout(planTimer);
  planWanted = false; planInFlight = false;
  sendPlan();
}

function onPlan(m) {
  clearTimeout(busyTimer); setBusy(false);
  planSettled();
  state.sum = m;
  const t = m.target;
  const c = state.targetCanvas || document.createElement('canvas');
  c.width = t.w; c.height = t.h;
  c.getContext('2d').putImageData(new ImageData(t.data, t.w, t.h), 0, 0);
  state.targetCanvas = c;
  if (!state.view.fitted) fitView();
  // draw first: a fault in the notes must never leave the preview stale
  if (state.view.mode === 'specimen') requestSpecimen();
  requestRender();
  try { updateNotes(); } catch (err) { console.error(err); setStatus('could not update the notes: ' + err.message, 'bad'); }
}

function stageSize() {
  const r = $('stage').getBoundingClientRect();
  return { w: Math.max(1, r.width), h: Math.max(1, r.height), dpr: window.devicePixelRatio || 1 };
}

/** The worker's view for the canvas: mm at the top-left pixel, mm per device pixel. */
function renderViewFor() {
  const { w, h, dpr } = stageSize();
  const z = state.view.zoom;
  return {
    x0: state.view.cx - w / 2 / z, y0: state.view.cy - h / 2 / z,
    mpp: 1 / (z * dpr), w: Math.round(w * dpr), h: Math.round(h * dpr),
  };
}

function renderOpts() {
  return {
    warn: $('warnOn').checked,
    squintMm: $('squintOn').checked ? +$('squintD').value * 1000 * Math.tan(Math.PI / 180 / 60) : 0,
  };
}

function requestRender() {
  if (!state.sum || state.view.mode !== 'poster') { draw(); return; }
  if (renderBusy) { renderAgain = true; return; }
  renderBusy = true;
  setStatus('drawing…');
  engine.postMessage({ type: 'render', id: nextId(), kind: 'main', view: renderViewFor(), opts: renderOpts() });
}

function requestSpecimen() {
  const { w, h, dpr } = stageSize();
  setStatus('drawing the letters…');
  engine.postMessage({ type: 'specimen', id: nextId(), settings: state.settings, w: Math.round((w - 40) * dpr), h: Math.round((h - 40) * dpr) });
}

// ---------- drawing ----------

const canvas = $('view'), ctx = canvas.getContext('2d');

function fitView() {
  if (!state.sum) return;
  const { w, h } = stageSize();
  const g = state.sum.g;
  const side = $('compare').value === 'side';
  const W = side ? 2 * g.W + SIDE_GAP : g.W;
  state.view.zoom = Math.min((w - 40) / W, (h - 40) / g.H);
  state.view.cx = W / 2; state.view.cy = g.H / 2;
  state.view.fitted = true;
  updateZoomLabel();
}

function updateZoomLabel() { $('zoomLabel').textContent = `${Math.round(100 * state.view.zoom / ACTUAL)}%`; }

const toScreen = (x, y) => {
  const { w, h } = stageSize();
  return [(x - state.view.cx) * state.view.zoom + w / 2, (y - state.view.cy) * state.view.zoom + h / 2];
};
const toMM = (sx, sy) => {
  const { w, h } = stageSize();
  return [(sx - w / 2) / state.view.zoom + state.view.cx, (sy - h / 2) / state.view.zoom + state.view.cy];
};

function draw() {
  const { w, h, dpr } = stageSize();
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (state.view.mode === 'crop') { drawCrop(w, h); return; }
  if (state.view.mode === 'specimen') {
    if (state.specimen) {
      const b = state.specimen, s = Math.min((w - 40) / (b.width / dpr), (h - 40) / (b.height / dpr), 1);
      const bw = b.width / dpr * s, bh = b.height / dpr * s;
      ctx.fillStyle = '#fff'; ctx.fillRect((w - bw) / 2 - 10, (h - bh) / 2 - 10, bw + 20, bh + 20);
      ctx.drawImage(b, (w - bw) / 2, (h - bh) / 2, bw, bh);
    }
    return;
  }
  if (!state.sum) return;
  const g = state.sum.g, z = state.view.zoom;
  const [px0, py0] = toScreen(0, 0);
  // paper
  ctx.save();
  ctx.shadowColor = '#0009'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#fff'; ctx.fillRect(px0, py0, g.W * z, g.H * z);
  ctx.restore();
  // the last pixels, placed by their own view (they may lag a pan or zoom)
  if (state.px) {
    const v = state.px.view;
    const [sx, sy] = toScreen(v.x0, v.y0);
    const s = z * v.mpp;
    ctx.imageSmoothingEnabled = s < 1;
    ctx.drawImage(state.px.bitmap, sx, sy, v.w * s, v.h * s);
  }
  const cmp = $('compare').value;
  if (state.targetCanvas && cmp !== 'off') {
    const gw = g.rowW, gh = g.rows * g.ch;
    if (cmp === 'side') {
      const [qx, qy] = toScreen(g.W + SIDE_GAP, 0);
      ctx.save(); ctx.shadowColor = '#0009'; ctx.shadowBlur = 18; ctx.fillStyle = '#fff'; ctx.fillRect(qx, qy, g.W * z, g.H * z); ctx.restore();
      const [tx, ty] = toScreen(g.W + SIDE_GAP + g.gx, g.gy);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(state.targetCanvas, tx, ty, gw * z, gh * z);
    } else {
      const cut = g.W * $('wipe').value / 100;
      const [tx, ty] = toScreen(g.gx, g.gy), [cx] = toScreen(cut, 0);
      ctx.save();
      ctx.beginPath(); ctx.rect(px0, py0, cx - px0, g.H * z); ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(state.targetCanvas, tx, ty, gw * z, gh * z);
      ctx.restore();
      ctx.strokeStyle = '#ababff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, py0 - 6); ctx.lineTo(cx, py0 + g.H * z + 6); ctx.stroke();
    }
  }
  if (state.view.mode === 'poster' && g.bleed) {
    ctx.strokeStyle = '#e3982088'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    ctx.strokeRect(px0, py0, g.W * z, g.H * z); ctx.setLineDash([]);
  }
}

// ---------- crop ----------

function cropAspect() {
  const g = state.sum && state.sum.g;
  return g ? g.rowW / (g.rows * g.ch) : 594 / 841;
}

let cropLayout = null;
function drawCrop(w, h) {
  const im = state.image;
  if (!im) return;
  const c = im.canvas, s = Math.min((w - 40) / c.width, (h - 40) / c.height);
  const ox = (w - c.width * s) / 2, oy = (h - c.height * s) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(c, ox, oy, c.width * s, c.height * s);
  const r = planCrop(c.width, c.height, cropAspect(), state.settings.image.crop);
  ctx.fillStyle = '#000a';
  ctx.beginPath(); ctx.rect(ox, oy, c.width * s, c.height * s);
  ctx.rect(ox + r.x * s, oy + r.y * s, r.w * s, r.h * s); ctx.fill('evenodd');
  ctx.strokeStyle = '#ababff'; ctx.lineWidth = 2; ctx.strokeRect(ox + r.x * s, oy + r.y * s, r.w * s, r.h * s);
  cropLayout = { ox, oy, s, iw: c.width, ih: c.height, r };
}

// ---------- interaction on the stage ----------

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, cx: state.view.cx, cy: state.view.cy, crop: { ...state.settings.image.crop } };
  canvas.classList.add('drag');
});
canvas.addEventListener('pointermove', (e) => {
  if ($('loupeOn').checked && state.view.mode === 'poster') {
    const r = canvas.getBoundingClientRect();
    requestLoupe({ sx: e.clientX - r.left, sy: e.clientY - r.top });
  }
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (state.view.mode === 'crop' && cropLayout) {
    const L = cropLayout;
    const crop = state.settings.image.crop;
    crop.cx = Math.min(1, Math.max(0, drag.crop.cx + dx / L.s / L.iw));
    crop.cy = Math.min(1, Math.max(0, drag.crop.cy + dy / L.s / L.ih));
    draw();
    return;
  }
  if (state.view.mode !== 'poster') return;
  state.view.cx = drag.cx - dx / state.view.zoom; state.view.cy = drag.cy - dy / state.view.zoom;
  draw(); requestRender();
});
const endDrag = () => {
  if (!drag) return;
  canvas.classList.remove('drag');
  if (state.view.mode === 'crop') {
    // keep the stored center where the clamped crop actually is
    const L = cropLayout;
    if (L) {
      const r = planCrop(L.iw, L.ih, cropAspect(), state.settings.image.crop);
      state.settings.image.crop.cx = (r.x + r.w / 2) / L.iw; state.settings.image.crop.cy = (r.y + r.h / 2) / L.ih;
    }
    commit(); replan(0);
  }
  drag = null;
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', () => { $('loupe').style.display = 'none'; $('loupeLabel').style.display = 'none'; });

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.view.mode === 'crop') {
    const crop = state.settings.image.crop;
    crop.zoom = Math.min(4, Math.max(1, crop.zoom * Math.exp(-e.deltaY / 500)));
    $('zoom').value = crop.zoom; $('zoomVal').textContent = crop.zoom.toFixed(2) + '×';
    draw();
    clearTimeout(wheelTimer); wheelTimer = setTimeout(() => { commit(); replan(0); }, 300);
    return;
  }
  if (state.view.mode !== 'poster') return;
  const r = canvas.getBoundingClientRect();
  zoomAbout(Math.exp(-e.deltaY / 400), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
let wheelTimer = 0;

function zoomAbout(f, sx, sy) {
  const [mx, my] = toMM(sx, sy);
  const z = Math.min(40 * ACTUAL, Math.max(0.05, state.view.zoom * f));
  state.view.zoom = z;
  const [nx, ny] = toMM(sx, sy);
  state.view.cx += mx - nx; state.view.cy += my - ny;
  updateZoomLabel(); draw(); requestRender();
}

canvas.addEventListener('keydown', (e) => {
  if (state.view.mode !== 'poster') return;
  const { w, h } = stageSize();
  const step = 60 / state.view.zoom;
  const k = e.key;
  if (k === 'ArrowLeft') state.view.cx -= step; else if (k === 'ArrowRight') state.view.cx += step;
  else if (k === 'ArrowUp') state.view.cy -= step; else if (k === 'ArrowDown') state.view.cy += step;
  else if (k === '+' || k === '=') { zoomAbout(1.25, w / 2, h / 2); e.preventDefault(); return; }
  else if (k === '-') { zoomAbout(0.8, w / 2, h / 2); e.preventDefault(); return; }
  else if (k === '0') { fitView(); draw(); requestRender(); return; }
  else if (k === '1') { setActual(); return; }
  else return;
  e.preventDefault(); draw(); requestRender();
});

function setActual() {
  const { w, h } = stageSize();
  zoomAbout(ACTUAL / state.view.zoom, w / 2, h / 2);
}
$('zoomFit').addEventListener('click', () => { fitView(); draw(); requestRender(); });
$('zoomActual').addEventListener('click', setActual);
new ResizeObserver(() => { draw(); requestRender(); }).observe($('stage'));

// ---------- loupe ----------

function requestLoupe(p) {
  if (!state.sum) return;
  if (loupeBusy) { loupeAgain = p; return; }
  const dpr = window.devicePixelRatio || 1;
  const z = state.view.zoom < ACTUAL * 0.98 ? ACTUAL : state.view.zoom * 4;
  const [mx, my] = toMM(p.sx, p.sy);
  const n = Math.round(240 * dpr);
  const view = { x0: mx - 120 / z, y0: my - 120 / z, mpp: 1 / (z * dpr), w: n, h: n, sx: p.sx, sy: p.sy, z };
  loupeBusy = true;
  engine.postMessage({ type: 'render', id: nextId(), kind: 'loupe', view, opts: renderOpts() });
}

function drawLoupe(bmp, v) {
  const L = $('loupe'), lc = L.getContext('2d');
  L.width = v.w; L.height = v.h;
  lc.fillStyle = '#2a2a2a'; lc.fillRect(0, 0, v.w, v.h);
  lc.drawImage(bmp, 0, 0);
  bmp.close();
  L.style.display = 'block';
  L.style.left = `${v.sx - 120}px`; L.style.top = `${v.sy - 260}px`;
  const lab = $('loupeLabel');
  lab.style.display = 'block'; lab.style.left = `${v.sx - 40}px`; lab.style.top = `${v.sy - 16}px`;
  lab.textContent = `${Math.round(100 * v.z / ACTUAL)}% (${v.z === ACTUAL ? 'actual size' : '4× the view'})`;
}

// ---------- settings, undo, autosave ----------

function setByPath(path, v) {
  const [g, k] = path.split('.');
  state.settings[g][k] = v;
}
function getByPath(path) { const [g, k] = path.split('.'); return state.settings[g][k]; }

function snapshot() { return { s: JSON.stringify(state.settings), image: state.image, name: state.name, created: state.created }; }
function commit() {
  const snap = snapshot();
  const top = state.history[state.hIndex];
  if (top && top.s === snap.s && top.image === snap.image && top.name === snap.name) return;
  state.history.splice(state.hIndex + 1);
  state.history.push(snap);
  if (state.history.length > 200) state.history.shift();
  state.hIndex = state.history.length - 1;
  updateUndo();
  scheduleAutosave();
}
function restore(snap) {
  state.settings = withDefaults(JSON.parse(snap.s));
  if (snap.name !== undefined) { state.name = snap.name; state.created = snap.created; $('projectName').value = state.name; }
  if (snap.image !== state.image) setImageObject(snap.image, false);
  syncControls(); replan(0);
}
function undo() { if (state.hIndex > 0) { state.hIndex--; restore(state.history[state.hIndex]); updateUndo(); scheduleAutosave(); } }
function redo() { if (state.hIndex < state.history.length - 1) { state.hIndex++; restore(state.history[state.hIndex]); updateUndo(); scheduleAutosave(); } }
function updateUndo() { $('undo').disabled = state.hIndex <= 0; $('redo').disabled = state.hIndex >= state.history.length - 1; }
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  // Ctrl+S saves the project from anywhere, even while typing (not the web page)
  if (k === 's') { e.preventDefault(); saveProject(); return; }
  // in a text field, undo and redo are the field's own
  if (e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && e.target.type === 'text'))) return;
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
});

// IndexedDB autosave (crash recovery only; projects live in files)
const DB = 'lettertone', STORE = 'autosave';
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(key) {
  try { const db = await idb(); return await new Promise((res) => { const q = db.transaction(STORE).objectStore(STORE).get(key); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); }
  catch { return null; }
}
async function idbPut(key, v) {
  try { const db = await idb(); db.transaction(STORE, 'readwrite').objectStore(STORE).put(v, key); } catch { /* private mode: no autosave */ }
}
let autosaveTimer = 0, autosaveReady = false;
function scheduleAutosave() {
  if (!autosaveReady) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    idbPut('current', { when: Date.now(), json: projectJSON() });
  }, 1500);
}

// ---------- project files ----------

function projectJSON() {
  return serialize({ name: state.name, created: state.created, settings: state.settings, image: state.image ? { name: state.image.name, dataURL: state.image.dataURL } : null });
}
function download(bytes, mime, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const baseName = () => (state.name || 'poster').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'poster';
function saveProject() {
  if (!state.created) state.created = new Date().toISOString();
  download(projectJSON(), 'application/json', `${baseName()}.lettertone.json`);
  setStatus('project saved');
}
$('saveProject').addEventListener('click', saveProject);
$('openProject').addEventListener('click', () => $('projectFile').click());
$('projectFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { await applyProject(parse(await f.text()), f.name); } catch (err) { setStatus(err.message, 'bad'); }
});

async function applyProject(p, fileName = '') {
  state.settings = p.settings;
  state.name = p.name || fileName.replace(/\.lettertone\.json$|\.json$/i, '') || 'Untitled poster';
  $('projectName').value = state.name;
  state.created = p.created || null;
  if (p.image) await loadDataURL(p.image.name, p.image.dataURL, false);
  else setImageObject(null, false);   // a project saved without an image must not keep the current one
  syncControls();
  state.view.fitted = false;
  commit(); replan(0);
  setStatus(`opened ${state.name}`);
}

// ---------- images ----------

function readAsDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}
function loadDataURL(name, dataURL, record = true) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, MAX_IN / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
      const cx = c.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(img, 0, 0, c.width, c.height);
      setImageObject({ name, dataURL, canvas: c, natural: [img.naturalWidth, img.naturalHeight] }, record);
      resolve(true);
    };
    img.onerror = () => { setStatus(`could not load ${name}`, 'bad'); resolve(false); };
    img.src = dataURL;
  });
}
function setImageObject(im, record = true) {
  state.image = im;
  if (im) {
    const data = im.canvas.getContext('2d').getImageData(0, 0, im.canvas.width, im.canvas.height);
    const luma = linearRGB(data);
    engine.postMessage({ type: 'image', luma }, [luma.Y.buffer, luma.R.buffer, luma.G.buffer, luma.B.buffer]);
    const t = document.createElement('canvas'), s = Math.min(1, 160 / Math.max(im.canvas.width, im.canvas.height));
    t.width = Math.round(im.canvas.width * s); t.height = Math.round(im.canvas.height * s);
    t.getContext('2d').drawImage(im.canvas, 0, 0, t.width, t.height);
    const img = document.createElement('img'); img.src = t.toDataURL(); img.alt = '';
    $('drop').replaceChildren(img);
    $('imageName').textContent = `${im.name} · ${(im.natural || [im.canvas.width, im.canvas.height]).join('×')}`;
  } else {
    engine.postMessage({ type: 'image', luma: null });
    $('drop').textContent = 'Drop an image or click';
    $('imageName').textContent = '';
  }
  if (record) { state.settings.image.crop = { cx: 0.5, cy: 0.5, zoom: 1 }; syncControls(); commit(); replan(0); }
}
async function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) { setStatus('that is not an image file', 'bad'); return; }
  await loadDataURL(file.name, await readAsDataURL(file));
}
const drop = $('drop');
drop.addEventListener('click', () => $('imageFile').click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('imageFile').click(); } });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); loadImageFile(e.dataTransfer.files[0]); });
$('imageFile').addEventListener('change', (e) => { loadImageFile(e.target.files[0]); e.target.value = ''; });

// ---------- controls ----------

/** A range input bound to a setting: `scale` maps the slider to the stored value. */
function bindRange(id, path, { scale = 1, fmt = (v) => String(v) } = {}) {
  const el = $(id), out = $(id + 'Val');
  const show = () => { if (out) out.textContent = fmt(+el.value); };
  el.addEventListener('input', () => { setByPath(path, +el.value / scale); show(); replan(); });
  el.addEventListener('change', commit);
  return { sync: () => { el.value = getByPath(path) * scale; show(); } };
}
function bindNumber(id, path, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const el = $(id);
  el.addEventListener('change', () => {
    let v = parseFloat(el.value);
    if (!isFinite(v)) { el.value = getByPath(path); return; }
    v = Math.min(max, Math.max(min, integer ? Math.round(v) : v)); el.value = v;
    setByPath(path, v); commit(); replan(0); updateVisibility();
  });
  return { sync: () => { el.value = getByPath(path); } };
}
function bindSelect(id, path, { toValue = (v) => v, fromValue = (v) => v } = {}) {
  const el = $(id);
  el.addEventListener('change', () => { setByPath(path, toValue(el.value)); commit(); replan(0); updateVisibility(); });
  return { sync: () => { el.value = fromValue(getByPath(path)); } };
}
function bindCheck(id, path) {
  const el = $(id);
  el.addEventListener('change', () => { setByPath(path, el.checked); commit(); replan(0); updateVisibility(); });
  return { sync: () => { el.checked = !!getByPath(path); } };
}
function bindSeg(id, attr, path) {
  const host = $(id);
  const btns = [...host.querySelectorAll('button')];
  btns.forEach((b) => b.addEventListener('click', () => { setByPath(path, b.dataset[attr]); sync(); updateVisibility(); commit(); replan(0); }));
  const sync = () => btns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === getByPath(path))));
  return { sync };
}

$('paper').replaceChildren(...Object.entries(PAPER_NAMES).map(([k, v]) => { const o = document.createElement('option'); o.value = k; o.textContent = v; return o; }));
$('closedGap').replaceChildren(...[['0', 'None closed (no spread)'], ...GAP_LADDER.map((g, n) => [String(g), `Gap ${n + 1}: ${g} mm`])].map(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; }));

const bindings = [
  bindRange('brightness', 'image.brightness', { scale: 100 }),
  bindRange('contrast', 'image.contrast', { scale: 100 }),
  bindRange('midtones', 'image.midtones', { scale: 100 }),
  bindRange('saturation', 'image.saturation', { scale: 100 }),
  bindRange('smoothing', 'image.smoothing', { fmt: (v) => `${v.toFixed(2)} mm` }),
  bindCheck('compress', 'image.compress'),
  bindSelect('fill', 'text.fill'),
  bindSelect('caps', 'text.caps', { toValue: (v) => v === 'caps', fromValue: (v) => (v ? 'caps' : 'typed') }),
  bindSelect('spaces', 'text.spaces'),
  bindCheck('stripPunct', 'text.stripPunct'),
  bindCheck('wrap', 'text.wrap'),
  bindSeg('alignSeg', 'align', 'text.align'),
  bindNumber('columns', 'text.columns', { min: 1, max: 8, integer: true }),
  bindNumber('columnGap', 'text.columnGap', { min: 0, max: 100 }),
  bindRange('variety', 'text.variety', { scale: 100, fmt: (v) => `${v}%` }),
  { sync: () => { $('projectName').value = state.name; } },
  bindSeg('sourceSeg', 'source', 'text.source'),
  bindRange('shape', 'text.shape', { scale: 100, fmt: (v) => `${v}%` }),
  bindNumber('weight', 'letters.weight', { min: 0.05, max: 10 }),
  { sync: () => { $('charset').value = state.settings.text.charset; } },
  bindSelect('unsupported', 'text.unsupported'),
  bindSelect('paper', 'poster.paper'),
  bindNumber('paperW', 'poster.width', { min: 20, max: 5000 }),
  bindNumber('paperH', 'poster.height', { min: 20, max: 5000 }),
  bindSeg('orientSeg', 'orient', 'poster.orientation'),
  bindNumber('margin', 'poster.margin', { min: 0, max: 200 }),
  bindNumber('cellW', 'poster.cellW', { min: 1, max: 40 }),
  bindSeg('widthsSeg', 'widths', 'poster.widths'),
  bindRange('aspect', 'poster.aspect', { scale: 100, fmt: (v) => `1 : ${+(v / 100).toFixed(2)}` }),
  bindSeg('varySeg', 'vary', 'letters.vary'),
  bindNumber('thinnest', 'letters.thinnest', { min: 0.03, max: 2 }),
  bindNumber('thickest', 'letters.thickest', { min: 0.1, max: 20 }),
  bindNumber('gap', 'letters.gap', { min: 0.03, max: 3 }),
  bindRange('legibility', 'letters.legibility', { scale: 100, fmt: (v) => `${v}%` }),
  bindCheck('diffuse', 'letters.diffuse'),
  bindSelect('format', 'print.format'),
  bindCheck('bleed', 'print.bleed'),
  bindCheck('cropMarks', 'print.cropMarks'),
  bindCheck('textLayer', 'print.textLayer'),
  bindSelect('tile', 'print.tile'),
  bindNumber('overlap', 'print.overlap', { min: 0, max: 50 }),
  bindSelect('pngDpi', 'print.pngDpi', { toValue: Number, fromValue: String }),
  bindSelect('stripPaper', 'print.stripPaper'),
  bindSelect('colorMode', 'color.mode'),
  bindNumber('inkCount', 'color.count', { min: 2, max: 8, integer: true }),
  bindRange('minContrast', 'color.minContrast', { fmt: (v) => (v ? String(v) : 'off') }),
  { sync: () => { for (const b of $('colorAutoSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String((b.dataset.auto === 'auto') === !!state.settings.color.auto)); } },
];
for (const b of $('colorAutoSeg').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    const auto = b.dataset.auto === 'auto';
    if (!auto && state.settings.color.auto) adoptFittedColors();
    state.settings.color.auto = auto;
    syncControls(); commit(); replan(0);
  });
}

/** Copy the fitted colors into the settings, so "My own" starts from them. */
function adoptFittedColors() {
  const fc = state.sum && state.sum.color;
  if (!fc) return;
  const c = state.settings.color;
  c.paper = fc.paper;
  if (fc.palette) c.inks = fc.palette.concat(c.inks.slice(fc.palette.length));
}

/** The background and ink swatches: the fitted colors, or the user's (editing one makes them the user's). */
function renderSwatches() {
  const c = state.settings.color, fc = state.sum && state.sum.color;
  if (c.mode === 'black') return;
  const pal = c.mode === 'palette' || c.mode === 'duotone';
  const n = c.mode === 'duotone' ? 1 : Math.max(2, Math.min(8, Math.round(c.count) || 4));
  const paper = c.auto && fc ? fc.paper : c.paper;
  const inks = pal ? (c.auto && fc && fc.palette ? fc.palette : c.inks.slice(0, n)) : [];
  const box = (label, value, onPick, cls = '') => {
    const d = document.createElement('label');
    d.className = 'swatch ' + cls;
    const inp = document.createElement('input');
    inp.type = 'color'; inp.value = value; inp.title = `${label}: ${value}`;
    inp.setAttribute('aria-label', label);
    inp.addEventListener('change', () => {
      if (state.settings.color.auto) { adoptFittedColors(); state.settings.color.auto = false; }
      onPick(inp.value); syncControls(); commit(); replan(0);
    });
    d.append(inp, document.createTextNode(label));
    return d;
  };
  const items = [box('background', paper, (v) => { state.settings.color.paper = v; }, 'paper')];
  inks.forEach((h, k) => items.push(box(n === 1 ? 'ink' : `ink ${k + 1}`, h, (v) => { state.settings.color.inks[k] = v; })));
  $('swatches').replaceChildren(...items);
}
// crop zoom
$('zoom').addEventListener('input', () => {
  state.settings.image.crop.zoom = +$('zoom').value; $('zoomVal').textContent = (+$('zoom').value).toFixed(2) + '×';
  if (state.view.mode === 'crop') draw();
  replan();
});
$('zoom').addEventListener('change', commit);
$('resetCrop').addEventListener('click', () => { state.settings.image.crop = { cx: 0.5, cy: 0.5, zoom: 1 }; syncControls(); commit(); replan(0); });
$('editCrop').addEventListener('click', () => setMode('crop'));
// ink spread from the test strip
$('closedGap').addEventListener('change', () => { state.settings.print.spread = +$('closedGap').value / 2; commit(); replan(0); updateNotes(); });
$('replaceWith').addEventListener('change', () => { state.settings.text.replaceWith = $('replaceWith').value || '?'; commit(); replan(0); });
// text
let textTimer = 0;
$('text').addEventListener('input', () => {
  state.settings.text.text = $('text').value;
  replan(150);
  clearTimeout(textTimer); textTimer = setTimeout(commit, 800);
});
$('loadText').addEventListener('click', () => $('textFile').click());
$('textFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  state.settings.text.text = await f.text();
  $('text').value = state.settings.text.text;
  commit(); replan(0);
});
$('useFitSize').addEventListener('click', () => {
  const fit = state.sum && state.sum.info.fitCell;
  if (!fit) return;
  state.settings.poster.cellW = fit; syncControls(); commit(); replan(0);
});

function syncControls() {
  for (const b of bindings) b.sync();
  const s = state.settings;
  $('zoom').value = s.image.crop.zoom; $('zoomVal').textContent = (+s.image.crop.zoom).toFixed(2) + '×';
  $('text').value = s.text.text;
  $('replaceWith').value = s.text.replaceWith;
  const sp = s.print.spread || 0;
  const opt = [...$('closedGap').options].find((o) => Math.abs(+o.value / 2 - sp) < 1e-9);
  if (opt) $('closedGap').value = opt.value;
  updateVisibility();
}

function updateVisibility() {
  const s = state.settings;
  const choose = s.text.source === 'choose';
  $('chooseGroup').hidden = !choose;
  // proportional rows always run edge to edge, so alignment does not apply
  $('alignRow').hidden = !s.text.wrap || s.text.spaces === 'remove' || s.poster.widths === 'prop';
  $('columnGapRow').hidden = !(s.text.columns > 1);
  $('textGroup').hidden = choose;
  $('weightRow').hidden = !choose;
  $('varyRow').hidden = choose;
  $('thickestRow').hidden = choose;
  $('customGroup').hidden = s.poster.paper !== 'custom';
  $('overlapRow').hidden = s.print.tile === 'off';
  $('pdfGroup').hidden = s.print.format !== 'pdf';
  $('dpiRow').hidden = $('dpiNote').hidden = s.print.format !== 'png';
  // "fit once" sizes the letters only when they come from the text
  const fitOnce = s.text.fill === 'once' && s.text.source !== 'choose';
  $('cellW').disabled = fitOnce;
  const cm = s.color.mode;
  $('colorGroup').hidden = cm === 'black';
  $('countRow').hidden = cm !== 'palette';
  // controls that do nothing in this mode are hidden, not grayed out
  $('compressRow').hidden = cm !== 'black';     // color sets coverage itself
  $('saturationRow').hidden = cm === 'black';   // black sees lightness only
  renderSwatches();
}

// fitted characters: the character set
let charsetTimer = 0;
$('charset').addEventListener('input', () => {
  state.settings.text.charset = $('charset').value;
  replan(200);
  clearTimeout(charsetTimer); charsetTimer = setTimeout(commit, 800);
});
const CHARSETS = {
  charsetDefault: DEFAULT_CHARSET,
  charsetCaps: ' ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  charsetLower: ' abcdefghijklmnopqrstuvwxyz',
  charsetMarks: ' .,:;!\'"-+=*/\\|()[]<>#%&@$^~_`{}',
};
for (const [id, set] of Object.entries(CHARSETS)) {
  $(id).addEventListener('click', () => { state.settings.text.charset = set; syncControls(); commit(); replan(0); });
}

// ---------- automatic settings ----------

// Each request remembers the settings and image it was asked about: an
// answer that arrives after either has changed is stale and is dropped,
// rather than overwriting what the user has done since.
const autoPending = new Map();   // id -> {what, key, image}
const autoKey = () => JSON.stringify(state.settings);
function requestAuto(what) {
  const id = nextId();
  autoPending.set(id, { what, key: autoKey(), image: state.image });
  setStatus(what === 'levels' ? 'measuring the image…' : 'trying stroke weights…');
  engine.postMessage({ type: 'auto', id, what, settings: state.settings });
}
function onAuto(m) {
  const req = autoPending.get(m.id);
  if (!req) return;
  autoPending.delete(m.id);
  if (req.key !== autoKey() || req.image !== state.image) { setStatus('automatic setting dropped: things changed while it was worked out'); return; }
  const v = m.values;
  // the result stays in a note (the status line is overwritten by the replan)
  if (m.what === 'levels') {
    Object.assign(state.settings.image, { brightness: v.brightness, contrast: v.contrast, midtones: v.midtones });
    showNote('autoLevelsNote', `Auto levels: brightness ${Math.round(v.brightness * 100)}, contrast ${Math.round(v.contrast * 100)}, midtones ${Math.round(v.midtones * 100)}.`);
  } else {
    state.settings.letters.weight = v.weight;
    showNote('autoWeightNote', `Auto chose ${v.weight} mm: the characters reach ${Math.round(v.lo * 100)}–${Math.round(v.hi * 100)}% ink` +
      (v.excluded.length ? `, leaving out ${v.excluded.length}.` : ', leaving none out.'));
  }
  syncControls(); commit(); replan(0);
}
function showNote(id, text) { const el = $(id); el.textContent = text; el.hidden = !text; }
// a hand on the controls makes the automatic note out of date
for (const id of ['brightness', 'contrast', 'midtones']) $(id).addEventListener('input', () => showNote('autoLevelsNote', ''));
$('weight').addEventListener('change', () => showNote('autoWeightNote', ''));
$('autoLevels').addEventListener('click', () => requestAuto('levels'));
$('autoWeight').addEventListener('click', () => requestAuto('weight'));
$('resetTones').addEventListener('click', () => {
  Object.assign(state.settings.image, { brightness: 0, contrast: 0, midtones: 0 });
  showNote('autoLevelsNote', '');
  syncControls(); commit(); replan(0);
});

// ---------- help, project name, New, presets ----------

// each section's "?" shows or hides its explanations (without folding the section)
for (const b of document.querySelectorAll('.help-btn')) {
  b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const d = b.closest('details');
    const on = d.classList.toggle('show-help');
    b.setAttribute('aria-expanded', String(on));
    if (on) d.open = true;
  });
}

$('projectName').addEventListener('input', () => { state.name = $('projectName').value.trim() || 'Untitled poster'; scheduleAutosave(); });
$('projectName').addEventListener('change', commit);   // a finished rename is an undo step

$('newProject').addEventListener('click', async () => {
  state.settings = withDefaults({ text: { text: SAMPLE_TEXT } });
  state.name = 'Untitled poster'; state.created = null;
  try {
    const blob = await (await fetch(SAMPLE_IMAGE.url)).blob();
    await loadDataURL(SAMPLE_IMAGE.name, await readAsDataURL(blob), false);
  } catch { setImageObject(null, false); }
  syncControls(); state.view.fitted = false;
  commit(); replan(0);
  setStatus('new poster (Undo brings back the last one)');
});

// a custom paper with the image's proportions, as wide as the paper is now
$('matchImage').addEventListener('click', () => {
  const im = state.image;
  if (!im || !state.sum) return;
  const [iw, ih] = im.natural || [im.canvas.width, im.canvas.height];
  // the crop fills the letter area: the paper less its margins, or with no
  // margin and bleed on, the paper plus the bleed
  const W = state.sum.g.W, m = state.settings.poster.margin || 0, b = state.sum.g.bleed || 0;
  const inset = m > 0 ? 2 * m : -2 * b;
  const H = Math.round(((W - inset) * ih / iw + inset) * 10) / 10;
  Object.assign(state.settings.poster, {
    paper: 'custom', width: Math.round(W * 10) / 10, height: H,
    orientation: W > H ? 'landscape' : 'portrait',
  });
  state.settings.image.crop = { cx: 0.5, cy: 0.5, zoom: 1 };
  syncControls(); state.view.fitted = false; commit(); replan(0);
});

$('whiteOnBlack').addEventListener('click', () => {
  const c = state.settings.color;
  Object.assign(c, { mode: 'duotone', auto: false, paper: '#000000' });
  c.inks = ['#ffffff', ...c.inks.slice(1)];
  syncControls(); commit(); replan(0);
});

// ---------- view bar ----------

function setMode(mode) {
  state.view.mode = mode;
  for (const b of $('viewSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.view === mode));
  canvas.classList.toggle('crop', mode === 'crop');
  $('hint').textContent = mode === 'crop' ? 'Drag to move the crop, scroll to zoom it.'
    : mode === 'specimen' ? 'Every character from its thinnest (top) to its thickest (bottom), at these settings.'
      : 'Drag to pan, scroll to zoom.';
  if (mode === 'specimen') requestSpecimen();
  draw(); requestRender();
}
for (const b of $('viewSeg').querySelectorAll('button')) b.addEventListener('click', () => setMode(b.dataset.view));
$('showSpecimen').addEventListener('click', () => setMode('specimen'));
$('squintOn').addEventListener('change', () => { $('squintD').hidden = $('squintVal').hidden = !$('squintOn').checked; requestRender(); });
$('squintD').addEventListener('input', () => { $('squintVal').textContent = `${$('squintD').value} m`; requestRender(); });
$('warnOn').addEventListener('change', () => { $('statWarnWrap').hidden = !$('warnOn').checked; requestRender(); });
$('loupeOn').addEventListener('change', () => { if (!$('loupeOn').checked) { $('loupe').style.display = 'none'; $('loupeLabel').style.display = 'none'; } });
$('compare').addEventListener('change', () => { $('wipe').hidden = $('compare').value !== 'wipe'; fitView(); draw(); requestRender(); });
$('wipe').addEventListener('input', draw);

// ---------- notes and footer ----------

const pct = (v) => `${Math.round(v * 100)}%`;
function updateNotes() {
  const m = state.sum;
  if (!m) return;
  const { g, info } = m;
  const s = state.settings;
  $('statGrid').textContent = g.prop ? `${g.rows} rows, ${g.n.toLocaleString()} letters` : `${g.cols} × ${g.rows} = ${g.n.toLocaleString()} letters`;
  $('statLetter').textContent = `${g.cw.toFixed(2)} × ${g.ch.toFixed(2)} mm`;
  $('statRangeLabel').textContent = m.color ? 'color error' : 'tones';
  $('statRange').textContent = m.color ? `ΔE ${m.color.dE.toFixed(1)}` : m.range.compress ? `${pct(m.range.lo)}–${pct(m.range.hi)}` : 'as the image';
  $('statInk').textContent = pct(m.meanInk);
  const nw = m.nDark + m.nLight;
  $('statWarn').textContent = nw ? `${m.nDark.toLocaleString()} too dark, ${m.nLight.toLocaleString()} too light` : 'none';
  $('statWarn').className = nw ? 'warn' : '';
  // the plan time is worth showing only when planning is slow
  $('statTimeWrap').hidden = m.ms < 1000;
  $('statTime').textContent = `${(m.ms / 1000).toFixed(1)} s`;

  const ptSize = Math.round(g.ch * 72 / 25.4);
  $('cellUnit').textContent = `× ${g.ch.toFixed(2)} mm`;
  const fitOnce = s.text.fill === 'once' && s.text.source !== 'choose';
  if (fitOnce) $('cellW').value = g.cw;
  $('gridNote').textContent = `${g.prop ? `${g.rows} rows of proportional letters (${g.n.toLocaleString()})` : `${g.cols} × ${g.rows} letters`} on ${g.W.toFixed(0)} × ${g.H.toFixed(0)} mm` +
    `${fitOnce ? ', letter size set by the text' : ''}; type about ${ptSize} pt, readable from about ${(g.ch * 0.4).toFixed(1)} m.`;

  // fitted characters
  const ci = info.chooser;
  if (ci) {
    const parts = [`${ci.count} characters at ${s.letters.weight} mm reach ${pct(ci.lo)}–${pct(ci.hi)} ink.`];
    if (ci.excluded.length) parts.push(`Left out, because they would close up at this weight: ${ci.excluded.join(' ')}`);
    if (ci.unsupported.length) parts.push(`Not in the letter set: ${ci.unsupported.join(' ')}`);
    if (!ci.count) parts.push('No usable characters: add some, or use a thinner weight.');
    $('chooseNote').textContent = parts.join(' ');
    $('chooseNote').className = ci.count ? 'note' : 'note warn';
  }

  // text states
  $('textCount').textContent = `${info.textLength.toLocaleString()} characters; the poster holds ${info.cells.toLocaleString()}`;
  const un = info.unsupported;
  $('unsupportedGroup').hidden = !un.length;
  if (un.length) {
    const n = un.reduce((a, [, c]) => a + c, 0);
    $('unsupportedNote').textContent = `${n} character${n === 1 ? '' : 's'} the letters do not include:`;
    $('unsupportedChips').replaceChildren(...un.map(([c, k]) => { const e = document.createElement('span'); e.className = 'chip'; e.textContent = `${c} ×${k}`; e.title = `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`; return e; }));
  }
  $('tooLongGroup').hidden = !info.fitCell;
  if (info.fitCell) {
    $('tooLongNote').textContent = `The text is longer than the poster holds (${info.textLength.toLocaleString()} characters, ${info.cells.toLocaleString()} cells), so it is cut off. At a letter size of ${info.fitCell} mm it fits once.`;
    $('useFitSize').textContent = `Use ${info.fitCell} mm`;
  }
  $('lowResNote').hidden = !info.lowRes;
  if (info.lowRes) $('lowResNote').textContent = `This image gives only ${info.pxPerCell.toFixed(1)} pixels per letter (at least 2 are needed in each direction): the letters will show its pixels. Use a larger image, a smaller crop zoom or bigger letters.`;

  // letters
  const k = s.letters.legibility;
  $('legibilityNote').textContent = k < 1
    ? `${Math.round(k * 100)}%: letters stop short of their limit; lighter shadows, more open shapes.`
    : k > 1 ? `${Math.round(k * 100)}%: past the limit; dark areas get darker, but spaces inside letters close up and letters may join their neighbors.`
      : `At 100%, every space inside a letter stays at least ${s.letters.gap} mm open, and letters stay ${s.letters.gap} mm apart.`;
  const reach = m.reach.filter((r) => /[A-Za-z0-9]/.test(r.ch));
  if (info.chooser) {
    $('reachNote').textContent = '';
  } else if (reach.length && !m.color) {
    const lo = Math.min(...reach.map((r) => r.cMin)), hi = Math.max(...reach.map((r) => r.cMax));
    $('reachNote').textContent = `The letters of this text reach ${pct(lo)} to ${pct(hi)} ink; tones are fitted into ${pct(m.range.lo)}–${pct(m.range.hi)}, the range most of them reach.`;
  } else if (m.color) {
    $('reachNote').textContent = 'In color, each letter takes the weight its color needs on the background; Fit tones does not apply.';
  }
  $('exportNote').textContent = m.color
    ? 'PDF and SVG are filled outlines: the background as one rectangle, each letter in its own sRGB color. No strokes, no fonts. The PDF is at true size.'
    : 'PDF and SVG are filled outlines in 100% black only: no grays, no strokes, no fonts. The PDF is at true size.';
  renderSwatches();
  if (m.color) {
    const mode = m.color.mode;
    const what = mode === 'free' ? 'Every letter has its own ink, solved so that, from afar, it and the background mix to the image.'
      : mode === 'palette' ? `Every letter is drawn in one of ${m.color.palette.length} inks, chosen per letter with its weight.`
        : 'One ink on one background color; the weight of the letters does the rest.';
    $('colorNote').textContent = `${what} Mean color error from afar: ΔE ${m.color.dE.toFixed(1)} (under about 3 is hard to see). ` +
      (s.color.auto ? 'Colors are fitted to the image; edit a swatch to set your own.' : 'Using your colors; choose "Fitted" to fit them again.');
    // minimum contrast: how many letters it holds back, and your own inks that break it
    const c = m.color.contrast, parts = [];
    let weak = [];
    if (c && c.D > 0) {
      weak = c.inkL ? c.inkL.map((dl, k) => [dl, k]).filter(([dl]) => dl < c.D - 0.25) : [];
      if (weak.length) {
        const name = (k) => (c.inkL.length === 1 ? 'The ink' : `Ink ${k + 1}`);
        parts.push(weak.map(([dl, k]) => `${name(k)} is only ${Math.round(dl)} steps of lightness from the background`).join('; ') +
          `, under the minimum of ${c.D}: its letters will be hard to read up close.`);
      } else if (c.held) {
        parts.push(`${c.held.toLocaleString()} letters (${Math.round(100 * c.held / Math.max(1, c.letters))}%) are held at the minimum contrast, ${c.D} steps of lightness from the background; their neighbors make up the difference from afar.`);
      }
    }
    $('contrastNote').textContent = parts.join(' ');
    $('contrastNote').className = weak.length ? 'note warn' : 'note';   // red only for your own inks that break it
    $('contrastNote').hidden = !parts.length;
  }
  const png = pngSize(g.W, g.H, s.print.pngDpi || 150);
  $('dpiNote').textContent = `${png.w.toLocaleString()} × ${png.h.toLocaleString()} pixels.` +
    (png.ok ? '' : ` Too large for the browser: choose ${png.maxDpi} dpi or less, or export PDF.`);
  $('dpiNote').className = png.ok ? 'note' : 'note warn';
  $('spreadNote').textContent = s.print.spread
    ? `Ink spread ${s.print.spread} mm: every edge is drawn ${s.print.spread} mm inside, so it prints where it should.`
    : 'Print the test strip at 100%, find the widest gap in its ladder that closed up, and choose it here. Every edge is then drawn thinner by half that, the ink spread.';
}

function setStatus(msg, cls = '') {
  const el = $('status');
  el.textContent = msg; el.className = cls;
}

// ---------- export ----------

function startExport(kind) {
  if (!state.sum) return;
  // the export reads the worker's current plan: bring it up to date first
  flushPlan();
  if (state.exportId) engine.postMessage({ type: 'cancel', id: state.exportId });
  state.exportId = nextId();
  $('progressBox').hidden = false; $('cancelExport').hidden = false;
  $('exportPoster').disabled = $('exportStrip').disabled = true;
  showProgress(0, 'starting');
  engine.postMessage({ type: 'export', id: state.exportId, kind, name: state.name });
}
function showProgress(f, stage) {
  $('progress').value = f;
  $('progressNote').textContent = `${stage}… ${Math.round(f * 100)}%`;
  setStatus(`exporting: ${stage}`);
}
function endExport(msg, bad = false) {
  state.exportId = null;
  $('cancelExport').hidden = true;
  $('exportPoster').disabled = $('exportStrip').disabled = false;
  $('progressNote').textContent = msg; $('progressNote').className = bad ? 'note bad' : 'note';
  setStatus(msg, bad ? 'bad' : '');
}
function onFile(m) {
  download(m.bytes, m.mime, `${baseName()}.${m.ext}`);
  $('progress').value = 1;
  const mb = (m.bytes.length / 1048576).toFixed(m.bytes.length > 1048576 ? 1 : 2);
  endExport(`Saved ${baseName()}.${m.ext}: ${mb} MB in ${m.seconds.toFixed(1)} s${m.curves ? `, ${(m.curves / m.cells).toFixed(0)} curves per letter` : ''}.`);
  state.lastExport = { bytes: m.bytes.length, seconds: m.seconds, curves: m.curves, cells: m.cells, ext: m.ext };
}
$('exportPoster').addEventListener('click', () => startExport(state.settings.print.format));
$('exportStrip').addEventListener('click', () => startExport('strip'));
$('cancelExport').addEventListener('click', () => { if (state.exportId) engine.postMessage({ type: 'cancel', id: state.exportId }); });

// ---------- start ----------

async function start() {
  syncControls();
  setMode('poster');
  try {
    const blob = await (await fetch(SAMPLE_IMAGE.url)).blob();
    await loadDataURL(SAMPLE_IMAGE.name, await readAsDataURL(blob), false);
  } catch { setImageObject(null, false); }
  state.name = SAMPLE_NAME;
  $('projectName').value = state.name;
  commit();
  replan(0);
  const saved = await idbGet('current');
  // while the offer to restore is open, do not overwrite what it offers
  autosaveReady = !(saved && saved.json);
  if (saved && saved.json) {
    $('bannerText').textContent = `An autosaved poster from ${new Date(saved.when).toLocaleString()} is here.`;
    $('banner').hidden = false;
    $('bannerYes').onclick = async () => { $('banner').hidden = true; autosaveReady = true; try { await applyProject(parse(saved.json)); } catch (e) { setStatus(e.message, 'bad'); } };
    $('bannerNo').onclick = () => { $('banner').hidden = true; autosaveReady = true; scheduleAutosave(); };
  }
}
start();

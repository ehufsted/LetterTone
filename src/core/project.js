// Settings, their defaults, and the project file.
//
// A project is one JSON file: a manifest, the original image (as a data URL)
// and every setting. Generated outlines are never saved; they are recreated
// from these. `letters.set` names the skeleton set, so a saved poster keeps
// its letterforms after they are improved (planning may still change between
// versions; docs/architecture.md, "Versions").

import { DEFAULT_CHARSET } from './skeletons.js';

export const APP_VERSION = '1.1.0';
export const FORMAT = 'lettertone-project';
export const FORMAT_VERSION = 1;

export const DEFAULTS = {
  image: { crop: { cx: 0.5, cy: 0.5, zoom: 1 }, brightness: 0, contrast: 0, midtones: 0, saturation: 0, smoothing: 0.5, compress: true },
  text: { text: '', fill: 'once', caps: true, spaces: 'dot', unsupported: 'skip', replaceWith: '?', stripPunct: false, source: 'text', charset: DEFAULT_CHARSET, shape: 0.5, variety: 0, wrap: false, align: 'left', columns: 1, columnGap: 6 },
  poster: { paper: 'Letter', width: 279.4, height: 215.9, orientation: 'landscape', margin: 0, cellW: 3, aspect: 1.5, widths: 'mono' },
  letters: { set: 1, thinnest: 0.1, thickest: 1.5, gap: 0.2, legibility: 1, vary: 'letter', diffuse: true, weight: 0.5 },
  color: { mode: 'black', auto: true, paper: '#ffffff', count: 4, minContrast: 20, inks: ['#1b2547', '#c8372d', '#1d4e9e', '#e8b923', '#2f7d4f', '#7a3e9d', '#e07b28', '#5c5c5c'] },
  print: { format: 'pdf', spread: 0, bleed: false, cropMarks: false, tile: 'off', overlap: 10, textLayer: false, pngDpi: 150, stripPaper: 'A4' },
};

const clone = (o) => JSON.parse(JSON.stringify(o));

/** Settings with every missing field filled from the defaults. */
export function withDefaults(s = {}) {
  const out = clone(DEFAULTS);
  for (const g of Object.keys(out)) {
    const src = s[g];
    if (!src || typeof src !== 'object') continue;
    for (const k of Object.keys(out[g])) {
      if (src[k] === undefined) continue;
      const d = out[g][k];
      out[g][k] = d && typeof d === 'object' && !Array.isArray(d) ? { ...d, ...src[k] } : Array.isArray(d) ? [...src[k]] : src[k];
    }
  }
  return out;
}

/** The project file's JSON text. */
export function serialize({ name, created, settings, image }) {
  const now = new Date().toISOString();
  return JSON.stringify({
    manifest: { format: FORMAT, formatVersion: FORMAT_VERSION, app: APP_VERSION, name: name || 'Untitled', created: created || now, modified: now },
    image: image ? { name: image.name, dataURL: image.dataURL, ...settings.image } : { ...settings.image },
    text: settings.text, poster: settings.poster, letters: settings.letters, color: settings.color, print: settings.print,
  }, null, 1);
}

/**
 * Read a project file.
 * @returns {{name, created, settings, image: {name, dataURL} | null}}
 * @throws on a file that is not a LetterTone project, or from a newer format
 */
export function parse(text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('This file is not a LetterTone project (not JSON).'); }
  const m = j && j.manifest;
  if (!m || m.format !== FORMAT) throw new Error('This file is not a LetterTone project.');
  if (!(m.formatVersion <= FORMAT_VERSION)) throw new Error(`This project was saved by a newer LetterTone (format ${m.formatVersion}).`);
  const { name: imName, dataURL, ...imageSettings } = j.image || {};
  return {
    name: m.name, created: m.created,
    settings: withDefaults({ image: imageSettings, text: j.text, poster: j.poster, letters: j.letters, color: j.color, print: j.print }),
    image: dataURL ? { name: imName || 'image', dataURL } : null,
  };
}

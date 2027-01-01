// The ordered section list. Order is part of the contract: the transcript is
// diffed between runs, so a reordering reads as a change.

import { reset, say, getTally } from './runner.js';
import * as glyphs from './core.glyphs.js';
import * as exporter from './export.js';
import * as core from './core.js';
import * as color from './color.js';
import * as choose from './choose.js';
import * as auto from './auto.js';
import * as diffuse from './diffuse.js';
import * as shape from './shape.js';
import * as prop from './prop.js';
import * as columns from './columns.js';

export const SECTIONS = [
  ['core.glyphs', glyphs],
  ['core', core],
  ['export', exporter],
  ['color', color],
  ['choose', choose],
  ['auto', auto],
  ['diffuse', diffuse],
  ['shape', shape],
  ['prop', prop],
  ['columns', columns],
];

/** Headless: run every section (or those named). */
export async function runAll(only = null) {
  reset();
  for (const [name, mod] of SECTIONS) {
    if (only && !only.includes(name)) continue;
    await mod.run();
  }
  summary();
}

export function summary() {
  const t = getTally();
  say(`<h2>Summary</h2><p class="${t.fail ? 'fail' : 'pass'}">${t.pass} passed, ${t.fail} failed</p>`);
}

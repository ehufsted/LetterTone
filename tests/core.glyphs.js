// Skeletons, templates, coverage tables and legibility limits.

import { section, check, measure, num, say } from './runner.js';
import { SETS, CURRENT_SET, charsOf, skeleton } from '../src/core/skeletons.js';
import { geometry, template, coverageTable, legibilityLimit, nearest, DMAX } from '../src/core/glyphs.js';
import { strokeLimits, glyphInfo } from '../src/core/plan.js';
import { grid } from '../src/core/layout.js';

export function run() {
  section('core.glyphs', 'Every character parses and stays inside its cell; distances, tables and limits behave as the ink rule needs.');
  const chars = charsOf(CURRENT_SET);

  // 1. parsing and bounds
  let bad = [];
  for (const ch of chars) {
    try {
      const sk = skeleton(ch);
      for (const st of sk.strokes) for (let i = 0; i < st.length; i += 2) {
        if (!(st[i] >= 0.25 && st[i] <= 1.75 && st[i + 1] >= 0.25 && st[i + 1] <= 2.8)) { bad.push(`${ch} (${num(st[i], 2)}, ${num(st[i + 1], 2)})`); break; }
      }
    } catch (e) { bad.push(`${ch}: ${e.message}`); }
  }
  check(`all ${chars.length} characters parse, with every point inside x 0.25..1.75, y 0.25..2.8`, bad.length === 0, bad.slice(0, 6).join('; '));
  const need = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:;!?\'"-()&/';
  const missing = [...need].filter((c) => !SETS[CURRENT_SET][c]);
  check('the set covers A-Z, a-z, 0-9, the space and common punctuation', missing.length === 0, missing.join(' '));

  // 2. templates agree with brute force
  const tp = template('R', CURRENT_SET, 20), ge = geometry('R', CURRENT_SET);
  let worst = 0;
  for (let k = 0; k < tp.d.length; k += 7) {
    const x = (k % tp.W) / 20, y = Math.floor(k / tp.W) / 20;
    const b = nearest(ge, x, y);
    worst = Math.max(worst, Math.abs(Math.min(b.d, DMAX) - tp.d[k]));
  }
  check('template distances equal brute-force distances (R, every 7th point)', worst < 1e-5, `worst ${worst.toExponential(2)}`);

  // 3. tables: monotone, inverse consistent
  let mono = true, inv = 0;
  for (const ch of chars) {
    const t = coverageTable(ch, CURRENT_SET, 0.05);
    let prev = -1;
    for (let R = 0; R <= 0.9; R += 0.01) { const c = t.cov(R); if (c < prev) mono = false; prev = c; }
    for (const c of [0.05, 0.15, 0.3]) {
      if (c > t.cov(0.9)) continue;
      inv = Math.max(inv, Math.abs(t.cov(t.radius(c)) - c));
    }
  }
  check('coverage rises with radius for every character', mono);
  check('the inverse table hits its coverage to one sample', inv < 2 / (128 * 192) + 1e-9, `worst ${inv.toExponential(2)}`);

  // 4. limits at the default poster (A1, 3 mm cells)
  const g = grid({ paper: 'A1', orientation: 'portrait', margin: 0, cellW: 3 });
  const lim = strokeLimits(g, { thinnest: 0.1, thickest: 1.5, gap: 0.2, legibility: 1 });
  const rows = [];
  let opened = true;
  for (const ch of chars) {
    const gi = glyphInfo(ch, CURRENT_SET, lim);
    rows.push(`${ch === ' ' ? '␠' : ch} ${num(gi.cMin * 100, 1)}–${num(gi.cMax * 100, 1)}% (${gi.why}, r ${num(gi.rMax * g.unit * 2, 2)} mm)`);
    if (!(gi.cMax > gi.cMin)) opened = false;
  }
  check('every character has a real tone range at A1 / 3 mm', opened);
  const L = (c) => legibilityLimit(c, CURRENT_SET, lim.rThin, lim.gap);
  const A = L('A'), B = L('B'), I = L('I'), eq = L('='), i = L('i');
  check("A and B are held back by their counters, A harder than I, which has none",
    A.why === 'space' && B.why === 'space' && A.rLim < I.rLim,
    `A ${num(A.rLim, 3)}, B ${num(B.rLim, 3)}, I ${num(I.rLim, 3)}`);
  check("the bars of = and the dot of i stay at least a gap apart",
    eq.rLim <= (0.7 - lim.gap) / 2 + 1e-9 && i.rLim <= (0.7 - lim.gap) / 2 + 1e-9,
    `=: ${num(eq.rLim, 3)} (${eq.why}), i: ${num(i.rLim, 3)} (${i.why}); gap ${num(lim.gap, 3)}`);
  measure('reach at A1, 3 × 4.5 mm cells, thinnest 0.1 mm, gap 0.2 mm (coverage range; limit; thickest stroke)', '');
  say(`<pre>${rows.join('\n').replace(/</g, '&lt;')}</pre>`);
}

// The letter skeletons: one single-stroke centerline drawing per character, in
// a monospace 2 x 3 cell (x 0..2 right, y 0..3 DOWN, one unit = half the cell
// width).
//
// A SAVED POSTER NAMES ITS SET. Improving a letterform means adding a new
// numbered set and making it the default, never editing a published one:
// project files carry `letters.set`, and an old file must keep drawing the
// same letterforms (docs/architecture.md, "Versions").
//
// Path mini-language, one string per character (tokens are space-separated):
//   M x y              start a stroke at (x, y)
//   L x y              line to (x, y)
//   A cx cy rx ry a b  elliptical arc from angle a to angle b in degrees (b < a
//                      runs the other way); 0 deg is +x and 90 deg is DOWN.
//                      With a stroke open it joins it by a line from the pen
//                      to the arc's start; with none it starts one there.
//   O cx cy rx ry      a closed ellipse, a stroke of its own
//   D x y              a dot: a stroke that is a single point
//   |                  lift the pen (the next A starts a new stroke)
// An entry is either that string or {d, cap}: `cap` overrides the largest
// radius the character may reach (MAX_R by default), for marks such as the
// period that are only a dot and would otherwise stay light.
//
// Capitals sit on x 0.35..1.65, y 0.35..2.65. Lowercase has its x-height at
// 1.0, baseline 2.3, ascender 0.3 and descender 2.75. Sparse characters are
// drawn to fill the cell: I, l, i and 1 have slab serifs, and the
// punctuation is oversized.

/** The characters "fitted characters" may use unless told otherwise (the space is a blank cell). */
export const DEFAULT_CHARSET = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:;!?\'"-+=*/\\|()[]<>#%&@$';

/** The largest stroke radius any character may reach, in units. */
export const MAX_R = 0.5;

/** How finely the curves are cut into straight pieces, in units. */
const STEP = 0.04;

const SET_1 = {
  'A': 'M0.35 2.65 L0.8 0.35 L1.2 0.35 L1.65 2.65 | M0.487 1.95 L1.513 1.95',
  'B': 'M0.35 0.35 L0.35 2.65 | M0.35 0.35 L1.15 0.35 A1.15 0.9 0.45 0.55 -90 90 L0.35 1.45 | M0.35 1.45 L1.2 1.45 A1.2 2.05 0.45 0.6 -90 90 L0.35 2.65',
  'C': 'A1 1.5 0.65 1.15 -40 -320',
  'D': 'M0.35 0.35 L0.35 2.65 L0.85 2.65 A0.85 1.5 0.8 1.15 90 -90 L0.35 0.35',
  'E': 'M1.65 0.35 L0.35 0.35 L0.35 2.65 L1.65 2.65 | M0.35 1.5 L1.4 1.5',
  'F': 'M1.65 0.35 L0.35 0.35 L0.35 2.65 | M0.35 1.45 L1.4 1.45',
  'G': 'A1 1.5 0.65 1.15 -55 -360 L1.2 1.5',
  'H': 'M0.35 0.35 L0.35 2.65 | M1.65 0.35 L1.65 2.65 | M0.35 1.5 L1.65 1.5',
  'I': 'M0.35 0.35 L1.65 0.35 | M1 0.35 L1 2.65 | M0.35 2.65 L1.65 2.65',
  'J': 'M0.6 0.35 L1.65 0.35 | M1.35 0.35 L1.35 2.05 A0.875 2.05 0.475 0.6 0 180',
  'K': 'M0.35 0.35 L0.35 2.65 | M1.65 0.35 L0.35 1.75 | M0.8 1.265 L1.65 2.65',
  'L': 'M0.35 0.35 L0.35 2.65 L1.65 2.65',
  'M': 'M0.35 2.65 L0.35 0.35 L1 1.9 L1.65 0.35 L1.65 2.65',
  'N': 'M0.35 2.65 L0.35 0.35 L1.65 2.65 L1.65 0.35',
  'O': 'O1 1.5 0.65 1.15',
  'P': 'M0.35 2.65 L0.35 0.35 L1.1 0.35 A1.1 0.95 0.55 0.6 -90 90 L0.35 1.55',
  'Q': 'O1 1.5 0.65 1.15 | M1.1 2.1 L1.65 2.7',
  'R': 'M0.35 2.65 L0.35 0.35 L1.1 0.35 A1.1 0.95 0.55 0.6 -90 90 L0.35 1.55 | M1.0 1.55 L1.65 2.65',
  'S': 'A1 0.92 0.6 0.57 -20 -270 A1 2.07 0.65 0.58 -90 160',
  'T': 'M0.35 0.35 L1.65 0.35 | M1 0.35 L1 2.65',
  'U': 'M0.35 0.35 L0.35 2.0 A1 2.0 0.65 0.65 180 0 L1.65 0.35',
  'V': 'M0.35 0.35 L1 2.65 L1.65 0.35',
  'W': 'M0.35 0.35 L0.6 2.65 L1 1.1 L1.4 2.65 L1.65 0.35',
  'X': 'M0.35 0.35 L1.65 2.65 | M1.65 0.35 L0.35 2.65',
  'Y': 'M0.35 0.35 L1 1.5 L1.65 0.35 | M1 1.5 L1 2.65',
  'Z': 'M0.35 0.35 L1.65 0.35 L0.35 2.65 L1.65 2.65',

  'a': 'O1 1.65 0.65 0.65 | M1.65 1.0 L1.65 2.3',
  'b': 'M0.35 0.3 L0.35 2.3 | O1 1.65 0.65 0.65',
  'c': 'A1 1.65 0.65 0.65 -40 -320',
  'd': 'O1 1.65 0.65 0.65 | M1.65 0.3 L1.65 2.3',
  'e': 'M0.35 1.65 L1.65 1.65 A1 1.65 0.65 0.65 0 -300',
  'f': 'A1.15 0.75 0.4 0.42 -60 -180 L0.75 2.3 | M0.35 1.0 L1.3 1.0 | M0.4 2.3 L1.15 2.3',
  'g': 'O1 1.5 0.65 0.5 | M1.65 1.0 L1.65 2.25 A1 2.25 0.65 0.5 0 140',
  'h': 'M0.35 0.3 L0.35 2.3 | M0.35 1.65 A1 1.65 0.65 0.65 180 360 L1.65 2.3',
  'i': 'M0.55 1.0 L1 1.0 L1 2.3 | M0.45 2.3 L1.55 2.3 | D1 0.3',
  'j': 'M0.6 1.0 L1.25 1.0 L1.25 2.35 A0.8 2.35 0.45 0.4 0 160 | D1.25 0.3',
  'k': 'M0.35 0.3 L0.35 2.3 | M1.55 1.0 L0.35 1.9 | M0.85 1.525 L1.6 2.3',
  'l': 'M0.55 0.3 L1 0.3 L1 2.3 | M0.45 2.3 L1.55 2.3',
  'm': 'M0.25 2.3 L0.25 1.0 | M0.25 1.4 A0.625 1.4 0.375 0.4 180 360 L1 2.3 | M1 1.4 A1.375 1.4 0.375 0.4 180 360 L1.75 2.3',
  'n': 'M0.35 2.3 L0.35 1.0 | M0.35 1.65 A1 1.65 0.65 0.65 180 360 L1.65 2.3',
  'o': 'O1 1.65 0.65 0.65',
  'p': 'M0.35 1.0 L0.35 2.75 | O1 1.65 0.65 0.65',
  'q': 'O1 1.65 0.65 0.65 | M1.65 1.0 L1.65 2.75',
  'r': 'M0.45 2.3 L0.45 1.0 | M0.45 1.6 A1.15 1.6 0.7 0.6 180 290 | M0.3 2.3 L1.0 2.3',
  's': 'A1 1.33 0.6 0.33 -40 -270 A1 1.98 0.65 0.32 -90 140',
  't': 'M0.8 0.4 L0.8 1.95 A1.2 1.95 0.4 0.35 180 45 | M0.35 1.0 L1.55 1.0',
  'u': 'M0.35 1.0 L0.35 1.65 A1 1.65 0.65 0.65 180 0 | M1.65 1.0 L1.65 2.3',
  'v': 'M0.35 1.0 L1 2.3 L1.65 1.0',
  'w': 'M0.35 1.0 L0.6 2.3 L1 1.3 L1.4 2.3 L1.65 1.0',
  'x': 'M0.35 1.0 L1.65 2.3 | M1.65 1.0 L0.35 2.3',
  'y': 'M0.35 1.0 L0.944 2.3 | M1.65 1.0 L0.7 2.75',
  'z': 'M0.35 1.0 L1.65 1.0 L0.35 2.3 L1.65 2.3',

  '0': 'O1 1.5 0.65 1.15 | M1.325 0.504 L0.675 2.496',
  '1': 'M0.6 0.65 L1.05 0.35 L1.05 2.65 | M0.45 2.65 L1.65 2.65',
  '2': 'A1 0.95 0.62 0.6 -165 30 L0.35 2.65 L1.65 2.65',
  '3': 'A1 0.92 0.6 0.57 -160 90 A1 2.07 0.65 0.58 -90 160',
  '4': 'M0.5 0.35 L0.35 1.95 L1.65 1.95 | M1.3 0.75 L1.3 2.65',
  '5': 'M1.6 0.35 L0.45 0.35 L0.4 1.45 A0.98 1.97 0.67 0.68 -125 155',
  '6': 'O1 1.97 0.65 0.68 | A1.35 1.97 1.0 1.62 180 265',
  '7': 'M0.35 0.35 L1.65 0.35 L0.75 2.65 | M0.7 1.5 L1.4 1.5',
  '8': 'O1 0.92 0.55 0.57 | O1 2.07 0.65 0.58',
  '9': 'O1 1.03 0.65 0.68 | A0.65 1.03 1.0 1.62 0 85',

  ' ': { d: 'D1 1.5', cap: 0.9 },
  '.': { d: 'D1 2.0', cap: 0.85 },
  ',': { d: 'M1.1 1.95 L0.75 2.7', cap: 0.7 },
  ':': 'D1 0.95 | D1 2.1',
  ';': 'D1 0.95 | M1.1 1.95 L0.75 2.7',
  '!': 'M1 0.35 L1 1.9 | D1 2.5',
  '?': 'A1 0.9 0.6 0.55 -160 60 L1 1.85 | D1 2.5',
  "'": { d: 'M1 0.35 L1 1.2', cap: 0.6 },
  '"': 'M0.65 0.35 L0.65 1.2 | M1.35 0.35 L1.35 1.2',
  '`': { d: 'M0.75 0.4 L1.2 1.0', cap: 0.6 },
  '-': { d: 'M0.35 1.5 L1.65 1.5', cap: 0.6 },
  '_': 'M0.3 2.65 L1.7 2.65',
  '(': 'A1.7 1.5 1.0 1.3 -120 -240',
  ')': 'A0.3 1.5 1.0 1.3 -60 60',
  '[': 'M1.45 0.3 L0.65 0.3 L0.65 2.7 L1.45 2.7',
  ']': 'M0.55 0.3 L1.35 0.3 L1.35 2.7 L0.55 2.7',
  '{': 'M1.45 0.3 L1.15 0.3 L1.0 0.45 L1.0 1.3 L0.6 1.5 L1.0 1.7 L1.0 2.55 L1.15 2.7 L1.45 2.7',
  '}': 'M0.55 0.3 L0.85 0.3 L1.0 0.45 L1.0 1.3 L1.4 1.5 L1.0 1.7 L1.0 2.55 L0.85 2.7 L0.55 2.7',
  '<': 'M1.6 0.6 L0.4 1.5 L1.6 2.4',
  '>': 'M0.4 0.6 L1.6 1.5 L0.4 2.4',
  '/': 'M1.55 0.35 L0.45 2.65',
  '\\': 'M0.45 0.35 L1.55 2.65',
  '|': 'M1 0.3 L1 2.7',
  '+': 'M0.35 1.5 L1.65 1.5 | M1 0.85 L1 2.15',
  '=': 'M0.35 1.15 L1.65 1.15 | M0.35 1.85 L1.65 1.85',
  '*': 'M1 0.8 L1 2.2 | M0.4 1.15 L1.6 1.85 | M1.6 1.15 L0.4 1.85',
  '^': 'M0.45 1.2 L1 0.4 L1.55 1.2',
  '~': 'A0.68 1.6 0.33 0.3 180 360 A1.34 1.6 0.33 0.3 180 0',
  '#': 'M0.75 0.5 L0.6 2.5 | M1.4 0.5 L1.25 2.5 | M0.35 1.1 L1.65 1.1 | M0.35 1.9 L1.65 1.9',
  '$': 'A1 0.95 0.6 0.5 -20 -270 A1 1.98 0.62 0.53 -90 160 | M1 0.3 L1 2.7',
  '%': 'O0.55 0.75 0.22 0.32 | O1.45 2.25 0.22 0.32 | M1.65 0.35 L0.35 2.65',
  '&': 'M1.65 2.65 L0.66 1.25 A0.95 0.82 0.45 0.47 124 405 L0.5 1.85 A0.98 2.15 0.6 0.5 212 -25 L1.65 1.6',
  '@': 'O0.9 1.55 0.25 0.35 | M1.15 1.2 L1.15 1.95 L1.4 1.95 A1 1.5 0.65 1.1 25 -300',
};

/**
 * Proportional text swaps these in: the letters drawn wide to fill a
 * monospaced cell (slab serifs on I, l, i, 1; feet on f and r) go narrow,
 * and M, W, w spread a little wider, as in proportional type.
 */
const PROP_1 = {
  'I': 'M1 0.35 L1 2.65',
  'l': 'M1 0.3 L1 2.3',
  'i': 'M1 1.0 L1 2.3 | D1 0.3',
  'j': 'M1.1 1.0 L1.1 2.35 A0.7 2.35 0.4 0.4 0 160 | D1.1 0.3',
  '1': 'M0.7 0.65 L1.05 0.35 L1.05 2.65',
  'f': 'A1.15 0.75 0.4 0.42 -60 -180 L0.75 2.3 | M0.4 1.0 L1.2 1.0',
  'r': 'M0.45 2.3 L0.45 1.0 | M0.45 1.6 A1.15 1.6 0.7 0.6 180 290',
  'M': 'M0.2 2.65 L0.2 0.35 L1 1.9 L1.8 0.35 L1.8 2.65',
  'W': 'M0.2 0.35 L0.5 2.65 L1 1.1 L1.5 2.65 L1.8 0.35',
  'w': 'M0.2 1.0 L0.5 2.3 L1 1.3 L1.5 2.3 L1.8 1.0',
};
const PROP_SETS = { 1: PROP_1 };

/** Every skeleton set ever published, by number. Never edit one in place. */
export const SETS = { 1: SET_1 };
export const CURRENT_SET = 1;

/**
 * Parse one entry into strokes: arrays of points [x0, y0, x1, y1, ...], cut
 * into straight pieces no longer than STEP. A dot is a one-point stroke.
 */
export function parseGlyph(entry) {
  const d = typeof entry === 'string' ? entry : entry.d;
  const tok = d.trim().split(/\s+/);
  const strokes = [];
  let cur = null;
  const end = () => { if (cur && cur.length) strokes.push(cur); cur = null; };
  const lineTo = (x, y) => {
    const x0 = cur[cur.length - 2], y0 = cur[cur.length - 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / STEP));
    if (n === 1 && Math.hypot(x - x0, y - y0) < 1e-9) return;
    for (let k = 1; k <= n; k++) cur.push(x0 + (x - x0) * k / n, y0 + (y - y0) * k / n);
  };
  const arc = (cx, cy, rx, ry, a0, a1) => {
    const t0 = a0 * Math.PI / 180, t1 = a1 * Math.PI / 180;
    const n = Math.max(2, Math.ceil(Math.abs(t1 - t0) * Math.max(rx, ry) / STEP));
    const px = (t) => cx + rx * Math.cos(t), py = (t) => cy + ry * Math.sin(t);
    if (cur) lineTo(px(t0), py(t0)); else cur = [px(t0), py(t0)];
    for (let k = 1; k <= n; k++) { const t = t0 + (t1 - t0) * k / n; cur.push(px(t), py(t)); }
  };
  let i = 0;
  const num = () => {
    const v = parseFloat(tok[i++]);
    if (!isFinite(v)) throw new Error(`bad number in "${d}"`);
    return v;
  };
  while (i < tok.length) {
    const t = tok[i++];
    const c = t[0];
    if (t.length > 1 && c !== '|') tok[--i] = t.slice(1); // "M0.3" -> "M", "0.3"
    if (c === 'M') { end(); cur = [num(), num()]; }
    else if (c === 'L') { if (!cur) throw new Error(`L before M in "${d}"`); lineTo(num(), num()); }
    else if (c === 'A') { const v = [num(), num(), num(), num(), num(), num()]; arc(...v); }
    else if (c === 'O') { end(); const [cx, cy, rx, ry] = [num(), num(), num(), num()]; arc(cx, cy, rx, ry, 0, 360); end(); }
    else if (c === 'D') { end(); strokes.push([num(), num()]); }
    else if (c === '|') end();
    else throw new Error(`unknown command "${t}" in "${d}"`);
  }
  end();
  return strokes;
}

/**
 * A set drawn for cells of another shape. Letters are stretched across the
 * cell (x times 1.5 / aspect) before anything is measured, so strokes stay
 * round and even; the usual 2 x 3 cell (aspect 1.5) is the set itself.
 * The key travels everywhere a set number does, and caches keep the shapes
 * apart.
 */
export function glyphSet(set, aspect = 1.5, prop = false) {
  const a = Math.round((aspect || 1.5) * 1000) / 1000;
  if (a === 1.5 && !prop) return set;
  return `${set}${a === 1.5 ? '' : '@' + a}${prop ? 'p' : ''}`;
}
/**
 * {base, sx, wu, prop}: the set number, the x stretch, the cell width in units
 * (2 at 2 x 3; in a proportional set each letter has its own, see skeleton),
 * and whether letters are proportional.
 */
export function parseSet(gs) {
  if (typeof gs === 'number') return { base: gs, sx: 1, wu: 2, prop: false };
  let str = String(gs);
  const prop = str.endsWith('p');
  if (prop) str = str.slice(0, -1);
  const [b, a] = str.split('@');
  const sx = a ? 1.5 / +a : 1;
  return { base: +b, sx, wu: 2 * sx, prop };
}

/** Proportional letters: the space each side of a letter's strokes, and the narrowest letter, in units (before stretching). */
const SIDE = 0.35, NARROWEST = 0.8, SPACE_WIDTH = 1.0;

/** A character's cell width in units (see skeleton). */
export const glyphWidth = (ch, set) => { const sk = skeleton(ch, set); return sk ? sk.wu : parseSet(set).wu; };

/** The characters a set draws (with the space). */
export const charsOf = (set = CURRENT_SET) => Object.keys(SETS[parseSet(set).base]);

/**
 * The parsed skeleton of one character: {strokes, cap, wu}. wu is its cell's
 * width in units: the set's in a monospaced set; in a proportional one the
 * letter's own (its strokes plus SIDE each side, at least NARROWEST), with
 * the strokes moved to start SIDE from its left edge. Cached per set.
 */
const cache = new Map();
export function skeleton(ch, set = CURRENT_SET) {
  const key = set + ':' + ch;
  let g = cache.get(key);
  if (!g) {
    const { base, sx, prop } = parseSet(set);
    const entry = (prop && PROP_SETS[base] && PROP_SETS[base][ch]) || SETS[base][ch];
    if (entry === undefined) return null;
    const strokes = parseGlyph(entry);
    if (sx !== 1) for (const st of strokes) for (let i = 0; i < st.length; i += 2) st[i] *= sx;
    let wu = 2 * sx;
    if (parseSet(set).prop) {
      let lo = Infinity, hi = -Infinity;
      for (const st of strokes) for (let i = 0; i < st.length; i += 2) { lo = Math.min(lo, st[i]); hi = Math.max(hi, st[i]); }
      wu = ch === ' ' ? SPACE_WIDTH * sx : Math.max(NARROWEST * sx, hi - lo + 2 * SIDE * sx);
      const shift = (wu - (hi - lo)) / 2 - lo;   // centered in its own width
      for (const st of strokes) for (let i = 0; i < st.length; i += 2) st[i] += shift;
    }
    g = { ch, strokes, cap: (typeof entry === 'object' && entry.cap) || MAX_R, wu };
    cache.set(key, g);
  }
  return g;
}

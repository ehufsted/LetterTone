# Architecture

This page covers the rules that span several modules. Each module's own
header explains its local reasoning.

## Layers

```
core/      skeletons (the letters, versioned sets), glyphs (geometry,
           distance templates, coverage tables, legibility limits),
           tone (linear light, resampling, tone curve), layout (paper, grid,
           text), plan (reach, compression, error diffusion, vertex radii),
           render (pixels), trace (marching squares), fit (Béziers),
           export (jobs, PDF/SVG writers, test strip), pdf (object writer),
           project (settings, defaults, the JSON file), edt (copied)
pipeline.js        text -> grid -> wanted coverage -> plan, cached per stage
engine.worker.js   holds the plan; renders views; runs exports over a pool
tracer.worker.js   one tracer of that pool
app.js             UI; the only DOM user. app/sample.js holds the first-open sample
```

Dependencies run downward only. The harness (`tests/`) calls `pipeline.js`
and `core/` directly on the main thread.

## The ink rule

A point x of a cell is inked when

    d(x) < R(foot(x))  and  x is more than `margin` inside the cell

- d is the distance to the character's centerline.
- foot(x) is the nearest point of that centerline.
- R is the stroke radius planned for that point.
- margin is half the smallest gap, so neighbors stay a gap apart.

`render.js` and `trace.js` evaluate exactly this function, f = min(R − d,
edge − margin), with ink where f > 0.

- **R is taken at the foot, not at x.** Taking it at x would give two edge
  points of one stroke different radii, so edges would go ragged. Taken at
  the foot, every stroke is a true variable-width brush stroke.
- **Templates.** Every copy of a character shares one grid of (d, foot)
  values: `glyphs.template(ch, set, res)`. Each foot is stored as a
  (segment, t) pair. A cell's R is a radius per centerline vertex,
  interpolated along the segment. A lookup is therefore two array reads, and
  an A1 export is about 300 million of them.

## Coverage tables and limits

- **Coverage.** For a character and an edge margin, coverage(R) is the share
  of the whole cell inked at a uniform R. It is measured on 64 samples per
  unit, one per small square at a fixed pseudo-random spot in it. Square
  centers would line up with straight strokes and make the table rise in
  steps of 1%.
- **Limits.** The thickest radius is the smallest of:
  - the character's cap;
  - every open space inside its convex hull keeping a gap-wide disc of paper
    (counters, bays);
  - strokes that do not touch staying a gap apart;
  - a free stroke end staying a gap from any point of the skeleton that is
    much further away going round than across (mouths). "Going round" is the
    shortest path along the strokes, through junctions and crossings, so a
    bar crossing a stem is not a mouth. It must also be a real detour, more
    than 1.2 units longer than the way across, so a stem's short overhang
    beside a bowl is not a mouth either.
  Points near the hull's edge and spaces shallower than 0.25 units are
  slivers, and spaces under 0.2 units² are pockets (beside an ascender,
  under R's bowl). Neither counts: filling them does not change the letter.
- **Legibility control (k).** It scales the thickest radius. Above 1 it also
  shrinks the edge margin to 0 at k = 1.5, so letters may join.
- **Lone dots.** A dot alone (the space, the period) ignores the
  thickest-stroke setting, so spaces do not stay light holes.

## Tones

- **Linear light.** Resampling and smoothing average linear light, and
  wanted coverage is 1 − Y. The tone controls act on L*.
- **Compression.** The wanted map is compressed into [lo, hi]:
  - lo is the 75th percentile, by count, of the letters' lightest coverage;
  - hi is the 25th percentile of their darkest.
  Characters that cannot reach a tone pass the shortfall on. The carried
  error is capped at 0.1, because in an area no character reaches it would
  otherwise grow without bound.
- **Within letters.** Each vertex radius is
  `R0 + slope × (C(vertex) − m')`, where m' is the mean of C along the
  centerline (length-weighted). The deviations cancel to first order, so the
  cell keeps its planned coverage.

## Error diffusion and cell shapes

`core/diffuse.js`. Error diffusion works in image space, not cell to cell.
Each letter covers a stretch of its row, in map columns. What it cannot
reach goes to the next letter in the row, and onto the strips under it and
beside it in the next row's error line, with Floyd–Steinberg's shares. A
letter of the next row collects what lies under its own stretch.

- On a regular grid this is exactly Floyd–Steinberg (tested against the old
  loop).
- It does not care how wide letters are, which is what proportional letters
  need.
- Shares follow the cell shape: each share is scaled by the square of its
  neighbor's distance at 2 : 3 over its distance at this shape. Narrow cells,
  whose rows are further apart, keep more of the error in the row.

**Cell shapes** (`poster.aspect`, the height-to-width ratio):
- `glyphSet(set, aspect)` names a stretched copy of a set, such as "1@2.5";
  the usual 2 : 3 is the set number itself. Skeletons are stretched across
  the cell before anything is measured, so distance fields, coverage tables
  and legibility limits come out right for that shape, and strokes stay round.
- The cell's width in units (`wu`, 2 at 2 : 3) travels with each template.
- Grids carry `mapX × mapY` image samples per cell, kept square in mm: 9 down,
  and 6 across at 2 : 3.
- Strokes touch where their segments cross, even between vertices, so a
  stretched X stays one letter.

## Columns

`text.columns` (1–8) and `text.columnGap` (mm), in
`layout.js`. Each column is treated as a narrower page: the text is filled
into n × rows *column rows* with the ordinary fill (repeat, once, cut; wrap
and align per column row), then the column rows are laid side by side.
Downstream they are ordinary boxes, except that error diffusion and tone
warnings (in the planner and the color planner) treat gaps as edges
(`isGutter`).

- **Monospaced** (`monoColumns`, `scatterColumns`): columns of `per`
  letters, the gap rounded to whole cells (`monoGap`: the nearest, at least
  one). Spare cells, when the columns do not divide the row, are split
  between the two ends of the row and left empty.
- **Proportional** (`propColumns`, `propColumnRows`): columns of
  `colW` mm, exactly the gap apart. Each column row is spread to its
  column's width (`propCells` with `pieces`); each gutter is one empty box
  the width of the gap.
- **Gutters are empty paper.** Their cells hold `null`, the empty letter
  (as a blank space does), whatever the Spaces setting: no dots. They act
  like the poster's edge: error diffusion neither takes from nor passes
  through them (so the letters beside them do not darken), and tone
  warnings neither flag them nor count them as neighbors.
- `g.ccol` gives each box its column (-1 in a gutter). The notes count only
  column cells, and the PDF's text layer is written column by column.
- Too many columns for the width are reduced (a monospaced column needs a
  letter; a proportional one two letter widths). Fitted characters ignore
  the text, so they ignore columns too.

## Letter boxes and proportional letters

Every grid carries its letters as boxes (`layout.js`):
- `rowStart`, each box's left edge `cx`, its width `cwid`, the letter's
  natural width `cn`, and its row `crow`;
- `rowW`, a row's width, and the coverage map's size `mw × mh`.

A monospaced grid is equal boxes (`monoCells`). The planner, the renderer
(`cellIndexAt`), export (each traced letter at its box), the color planner
and the text layer all read boxes, so neither layout needs code of its own.

**Proportional letters** (`poster.widths: 'prop'`):
- **Widths.** `glyphSet(set, aspect, true)` (key "1p") gives each letter its
  own width: its strokes plus a side bearing each side, at least a narrowest
  width, centered. Letters drawn wide to fill a monospaced cell (slab-serif
  I, l, i, 1; f and r with feet) are swapped for narrow ones, and M, W and w
  spread wider (`PROP_SETS`).
- **Rows.** `fillProp` fills rows at natural widths, at any character or
  (with wrap) at spaces. `propCells` spreads each row's leftover width
  equally over its boxes, so every row runs edge to edge.
- **Wider boxes.** A letter in a box wider than itself covers a smaller share
  of it (`share = cn / cwid`). Its reach and its achieved coverage are scaled
  by that share, and its radius comes from its coverage of its own natural
  width. It sits centered, with paper either side.
- **Sizing.** Fit once and Cut search the letter size with the real fill.
- **Fitted characters** (`chooseRowsProp`) walk each row instead of filling
  cells. At each position every character that fits is tried at its own
  width against the patch it would cover:
  - **tone,** with the error waiting under that width;
  - **shape, as agreement:** how far the patch's ups and downs lie along the
    character's pattern, so a flat patch prefers no shape;
  - **a small charge per letter boundary.**

  The rows are then laid out by `propCells`. Without the agreement measure
  and the charge, the most uniform narrow marks (| ! :) won every patch. In
  color, inks are fitted on even boxes one letter wide, and each chosen
  letter takes the ink of the box under its middle.
- **Error diffusion amounts.** Error diffusion passes amounts of ink measured
  in reference cells (`ref` map columns). A letter takes what it collects
  spread over its own width, so wide and narrow letters weigh error fairly.

## Fitted characters

`core/choose.js` (`text.source: 'choose'`). Every letter is drawn at one
radius R (from `letters.weight`, never under the thinnest), and the program
picks each cell's character.

- **Candidates.** The allowed characters whose legibility limit is at least
  R; heavier characters would close up and are left out. Each has its
  coverage at R and a 6 × 9 pattern of where its ink falls
  (`glyphs.patternAt`), on the same grid as the wanted coverage map. The
  space is a blank cell.
- **Choice.** Cells are visited in serpentine order. Each candidate is scored
  as `shape × mean squared pattern difference + (1 − shape) × squared mean
  difference`, and the best is kept. With error diffusion on, the tone a cell
  misses passes on with Floyd–Steinberg weights.
- **The plan.** makePlan runs on the chosen characters with blank spaces, one
  weight per letter and no diffusion of its own. Every vertex is then set to
  R, and each cell's achieved coverage to its character's coverage at R. Tone
  warnings compare the wanted tone with the whole set's range.
- **In color,** makeColorPlan is given no characters. Every cell can then
  reach the set's range, the coverage map is built as usual, and the
  characters are chosen for it before the inks are solved or assigned.
- **Tones.** In black, *Fit tones* compresses the image into the set's
  coverage range.

## Color

`core/color.js`. Seen from afar, every cell mixes the background P and its
letter's ink Q by coverage a, in linear light: `(1 − a) P + a Q`.

- **Letters in color.** For a target T, the ink `Q = (T − (1 − a) P) / a`
  reproduces it exactly once a reaches `aNeed(T, P)`, the least coverage that
  keeps Q in gamut. On white, aNeed is 1 − the darkest channel; on black, the
  lightest channel. The map of aNeed goes through the ordinary makePlan, so
  diffusion, limits and variation within letters all apply. Inks are then
  solved per cell from the achieved coverage, and the color left over passes
  to neighbors (vector Floyd–Steinberg).
- **The background** is searched over a 6×6×6 sRGB grid, then refined
  locally. Each candidate is scored by the error of cells whose aNeed exceeds
  their letter's reach, plus a small charge per unit of coverage, because
  thin letters on a matching ground read best. 1,500 sample cells are enough
  for a stable fit.
- **Palettes and duotone** (one ink) are fitted k-means style. Each sample
  cell gets its best ink, with coverage from a least-squares projection
  clamped to its reach; then each ink and the background are refitted by
  least squares, 12 rounds. The fit starts three ways (from the best free
  background, and from the image's darkest and lightest colors either way
  round) and keeps the fit with the least ΔE, because k-means finds local
  optima. Letters then take inks with vector error diffusion. The coverage
  map is each sample projected onto its cell's ink.
- **Rendering and files.** `render.js` colorizes coverage per cell before the
  squint blur, so blur mixes light. The PDF and SVG paint the background as
  one rectangle, then each letter with its own sRGB fill. Palette SVGs give
  each path an `ink-N` class, for separations. The test strip stays black,
  apart from the background behind its crop, because it calibrates the ink
  spread.
- **Fit tones** does not apply in color: coverage there is set by color, not
  squeezed into a range.
- **Minimum contrast** (`color.minContrast`, D in L* steps, at most 50). Thin strokes
  are told apart by lightness far more than by hue, so a letter must differ
  from the background by at least D in L*, not in ΔE. `separate(Q, P, D)`
  moves an ink that is closer toward black or white (a mix with it: in
  gamut, hue kept), on its own side of the background if that side has room.
  It is applied wherever inks are made:
  - free inks, after solving; the coverage map uses the coverage that fits
    best with the moved ink, and what the letter then misses is diffused;
  - the background search, which counts the error of moved inks, so it
    moves away from backgrounds that match large parts of the image;
  - fitted palettes, after every refitting round. Your own inks are only
    checked (`plan.color.contrast`).
  Measured on six images (`experiments/contrast-results.md`): with D = 0, up
  to 61% of letters were within 10 L* of the background (a white surround,
  a palette ink matching a dark ground, red on equally light gray); D = 20
  removed all of them for at most 0.9 ΔE (0.1–0.7 in most cases).

## Export

- **Jobs.** Rows are cut into plain-data jobs, traced in parallel, and joined
  in order. The file is the same whichever job finishes first, and the
  harness checks that two exports are byte-identical. The PDF carries no
  dates for the same reason.
- **Sampling.** The pitch is 0.04 mm (linear interpolation of a distance
  field is far more accurate than that). The fit tolerance is 0.01 mm. At
  0.02 mm the fits bulged enough to add up to 1% ink to a cell (measured);
  at 0.01 mm the error is 0.25%.
- **One form XObject.** The outlines are written once, in mm with y down,
  into a form XObject whose matrix maps them to points. The poster page draws
  it once; tiled pages draw it clipped and shifted.
- **Ink.** Fill is DeviceCMYK 0 0 0 1 only. Labels and the invisible text
  layer use the base-14 Helvetica and Courier, which are not embedded.
- **Ink spread.** All radii are *effective* (as printed). The file draws
  them thinner by the spread, and the edge margin grows by the same amount.

## Versions

- **Skeleton sets.** A project file names its skeleton set
  (`letters.set`). Sets are never edited in place: an improvement is a new
  numbered set in `skeletons.SETS`, and a saved poster keeps its
  letterforms. Generated outlines are never saved.
- **What a saved poster keeps.** Its settings, image and letterforms. The
  planning (tone fitting, error diffusion, the choice of fitted characters)
  may improve between versions, so a poster reopened in a newer LetterTone
  can come out slightly different stroke by stroke. Within one version the
  same project always exports the same file. `manifest.app` records the
  version that saved it.
- **Project format.** The project format has its own version
  (`manifest.formatVersion`). A newer file is refused rather than misread.

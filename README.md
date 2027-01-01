# LetterTone

An HTML5 app that turns an image and a text into a poster-size vector drawing.
Up close it reads as text. From a distance, the varying stroke thickness of
the letters forms the image.

Each letter is drawn from its own single-stroke skeleton rather than set in a
font, so strokes can thicken and thin within one letter. The result is a
black-only PDF or SVG at true print size. It is laid out like
`ImagePieceSwap/` (ChimeraCollage).

## Use

```
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Then open <http://localhost:8080/>. The page must be served; opened from disk,
browsers block its ES modules. Any static server works. Everything runs in the
browser.

Work down the panel, or jump to any group; every change updates the preview.
Each group's **?** shows what its controls do. Controls that do nothing in
the current mode are hidden.

1. **Image.** Drop an image or click to choose one. *Edit crop…* (or the
   *Crop* view) drags the crop, and the wheel zooms it. *Brightness*,
   *Contrast* and *Midtones* work on lightness; *Auto levels* sets
   them so the image runs from black to white with its middle tones at middle
   gray (*Reset tones* puts them back to 0). *Smoothing* blurs detail the
   letters cannot follow. *Saturation* (color modes only) makes colors stronger
   or grayer at the same lightness. *Fit tones* compresses the image into the range most
   of the text's letters can reach.
2. **Poster.** A and US paper sizes or custom, orientation, margins, and the
   letter size (a cell's width). *Match the image's shape* makes a custom
   size with the image's proportions, as wide as the paper was, so nothing is
   cropped.
3. **Text.** *Letters from*: *My text*, or *Fitted* (to the image). Fitted
   characters ignore the text: every letter is drawn at one *Stroke weight*
   (under Letters; *Auto* picks the weight that loses the least of the
   image's tones, never leaving out more than half the characters), and for each cell the program picks, from the
   *Characters* you allow, the one that renders that patch of the image best.
   *Match shapes* sets how much that choice looks at where the strokes fall
   (0%: darkness only), and *Variety* how much it avoids repeating a
   neighbor's character. A space in the set is a blank cell. Characters that
   would close up at the chosen weight are left out and listed. All the color
   modes and error diffusion work with it.

   With your own text: paste it or load a `.txt`.
   - *Fill*: *Repeat* fills the poster. *Fit once* sizes the letters so the
     text fits exactly once (the default). *Once, cut off* keeps your letter
     size and offers the size that would fit.
   - *Case*: all capitals or as typed. *Spaces*: a dot that can grow,
     blank, or removed. *Break lines at spaces* moves a word that does not fit
     to the next row (words longer than a row are still broken). *Align* puts
     each row's spare cells at its end (*Left*), half at each end
     (*Centered*), or between its words so rows run edge to edge
     (*Justified*; the text's last line stays left). Spare cells are spaces,
     so they show as dots unless *Spaces* is *Blank*. *Remove punctuation and symbols* leaves only letters,
     digits and spaces. A mark between two words becomes a space (red,green
     -> RED GREEN); apostrophes and digit separators join (summer's ->
     SUMMERS, 1,000 -> 1000).
   - *Columns* split long text into 1–8 narrower columns, easier to read:
     the text runs down the first column, then on to the next, like a
     newspaper. *Column gap* is the empty space between them, in mm (with
     monospaced letters, rounded to whole letter widths). Fit once, breaking
     lines at spaces and alignment all work per column, and the PDF's
     invisible text layer reads column by column.
   - Accents are dropped and curly quotes made plain. Anything else the
     letters do not include is listed, and you can skip or replace it.
4. **Letters.**
   - *Letter widths*: *Monospaced* (every letter one cell) or *Proportional*
     (I narrow, M wide, as in normal type), with each row's spare width
     spread between its letters so rows run edge to edge. Fitted characters
     work either way: proportional, each row is walked letter by letter, each
     character tried at its own width.
   - *Letter shape* sets a letter's height to its width, from 1 : 1 (wide
     letters) through the usual 1 : 1.5 to 1 : 2.5 (condensed letters, more to
     a row); letters stretch with the cell and their strokes stay round.
   - *Within letters* lets one letter be thick at one end and thin at
     the other; *Per letter* (the default) gives each letter one weight.
   - *Thickest stroke* caps how heavy any letter may get (not used by fitted
     characters, which have one stroke weight).
   - *Thinnest stroke* and *Smallest gap* are what your printer can hold: no
     stroke is drawn thinner, and no space inside or between letters
     narrower. The test print (under Export) shows what yours holds.
   - *Legibility limit* at 100% keeps every space inside a letter, and
     between letters, at least the smallest gap. Below 100% letters stay
     lighter and more open; above it, darks get darker and letters close up.
   - *Error diffusion* (on by default) passes what a letter cannot reach to
     the letters around it, so areas keep their overall tone or color. Off,
     each letter just takes the nearest tone it can reach: a calmer, more even
     texture, but tones beyond the letters' reach are lost.
   - *Show every letter at five weights* opens the *Specimen* view (proportional
     letters at their own widths when they are on).
5. **Color.** *Ink* is one of:
   - *Black on white*, the default.
   - *Letters in color*: one background color, and every letter in its own
     ink, solved so that from afar letter and background mix to the image.
   - *Limited palette*: the same with 2–8 inks, each letter in one of them.
     This is the mode for screen printing or several plotter pens.
   - *Duotone*: one ink on one background color. *White on black* sets a
     white-ink duotone on black.

   *Colors* are either *Fitted* (background and inks chosen for
   the least color error) or *My own*. Editing any swatch switches to your own
   colors, starting from the fitted ones. The note gives the mean color error
   from afar (ΔE; under about 3 is hard to see). Dark images get dark
   backgrounds with light letters, and light images the reverse.

   *Minimum contrast* (20 by default; 0 turns it off) keeps every letter at
   least that many steps of lightness (L*, 0–100) lighter or darker than the
   background, so the text can be read up close even where the image is the
   background's color. A letter whose ink would come closer is drawn lighter
   or darker, and its neighbors make up the difference from afar; the note
   says how many letters that holds. Fitted inks keep to it. Your own inks are
   kept as you set them, and the note warns about any that come too close.
6. **Export.** Choose the format, then *Export poster*:
     - PDF: filled outlines at true size. In black mode it is 100% black only;
       in color the background is one rectangle and each letter has its own
       sRGB fill. Optional bleed, crop marks, an invisible selectable text
       layer, or tiling on A4 or Letter with overlap and alignment marks.
     - SVG: for editing.
     - PNG: for screens, at 72–300 dpi (up to 100 million pixels; the note under
       *Resolution* gives the size).

   *Test print and ink spread* (folded away):
   - *Print test…* makes one A4 or Letter page at true size: a crop of the
     poster, a gray ramp drawn in letters, a ladder of fine lines and gaps,
     and a 100 mm ruler. Choose the widest gap that closed up under *Widest
     closed gap*. Every edge is then drawn thinner by half of it (the ink
     spread).

**Preview.**
- *Fit* and *100%* (actual print size); drag to pan, scroll to zoom. While a
  slow plan runs, the preview dims with a note.
- *Loupe* shows the area under the pointer at actual size.
- *Squint* blurs the view to a chosen viewing distance.
- *Compare* shows the image the letters aim for, side by side or behind a
  wipe.
- *Tone warnings* tints letters that cannot reach their tone: red where too
  dark, blue where too light, and counts them in the footer.
- Keys on the preview: arrows pan, + and − zoom, 0 fits, 1 shows actual size.

**Projects.**
- The name at the top names the files you save and export.
- *New* starts over with the sample and default settings (Undo brings the last
  poster back).
- *Save* writes one `.lettertone.json` file with the original image and every
  setting. *Open* reads one back.
- Undo and redo: Ctrl+Z and Ctrl+Shift+Z.
- The browser keeps an autosave for crash recovery and offers to restore it.

## How it works

A point of a letter's cell is inked when its distance to the letter's
centerline is less than the stroke radius set for the nearest point of that
centerline. The preview and the export both use this rule, so they agree.

1. For each character, a coverage table records the share of the cell inked
   at each radius. Inverting it gives equal darkness for equal coverage in
   every character, which equal stroke weight does not.
2. Each character also gets two limits:
   - *Thinnest*: the thinnest printable stroke.
   - *Thickest*: the largest radius that keeps its counters, bays and mouths
     (the inside of A, between the bars of E, the opening of C) open by the
     smallest gap.
3. The image is measured in linear light and compressed into the reachable
   range.
4. Cells are visited in serpentine order. A letter that cannot reach its tone
   passes the shortfall to neighbors not yet set.
5. For export, every cell is sampled every 0.04 mm and its ink boundary
   traced. Cubic Béziers are fitted to the boundary within 0.01 mm.

See [docs/architecture.md](docs/architecture.md).

Measured in Chrome on a 12-thread laptop: an A1 poster of 3 × 4.5 mm letters
(36,828 of them) replans in about 0.15 s after a slider moves. It exports to
PDF in 4.3 s, giving 10.9 MB and about 20 curves per letter.

## Tests

```
powershell -ExecutionPolicy Bypass -File run-tests.ps1
```

The script runs `verify.html` in headless Chrome or Edge and prints the
results. To see them in a browser, serve the folder and open `verify.html`.
The checks include:
- every character's exported area is within 1% of its planned coverage;
- the rasterized export agrees with the preview;
- no stroke or counter falls below the minimums;
- the same project exports byte-identical PDFs;
- the PDF has only 100% black and valid cross-references.

## License

GPL-3.0 (see LICENSE). The sample rhinoceros photo is the author's own, under the same
license. The sample text is the start of the article "Rhinoceros" in the
*Encyclopaedia Britannica*, 11th edition (1911), which is in the public domain.

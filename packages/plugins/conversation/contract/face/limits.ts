import { FY_RENDER_LIMITS } from '../fy-render-caps.ts';

/**
 * THE NUMBERS OF A FACE, in one place, so the frame, the app, `fy render check` and the guide quote the same ones
 * (docs/standards/fact-ownership). Plain numbers, no schema. A face past a cap is slowed, then ended with a sentence.
 */
export const FACE_LIMITS = {
  /** The file: the same cap as any `html` block, never written twice. */
  fileBytes: FY_RENDER_LIMITS.htmlBytes,
  /** One drawing the face hands the drawer: bytes of HTML, and elements in it. */
  drawingBytes: 256 * 1024,
  drawingElements: 2_000,
  /** Of one tag. An SVG shape with everything it can have has about thirty. */
  attributes: 64,
  /** `scale()` in the CSS, all in one value together: a size is written as `width` and `height`. */
  scale: 4,
  /** And what `transform` may do when a pointer or a finger comes: `scale()`, and `translate()` in pixels. */
  moment: { pixels: 40, scale: 1.5 },
  /** At most this many drawings a second reach the screen; the rest are dropped. */
  drawingsPerSecond: 60,
  /** At most this many `world` messages a second go to the face. */
  worldsPerSecond: 4,
  /** Ferrets in a world; a person with more sees the first this many. */
  ferrets: 200,
  /** Elements in one another. */
  drawingDepth: 32,
  /** Pixels of all built-in pictures of one drawing together: a small file can unpack to a giant picture. */
  picturePixels: 8_000_000,
  /** Holes (`fy-part`) in one drawing that the app lays a real part over. */
  parts: 8,
  /** The smallest a real chat may be drawn; smaller opens over the whole face, with Back. */
  chatWidth: 320,
  chatHeight: 360,
  /** A face that says nothing for this long is ended, with one line saying why. */
  silentMs: 5_000,
  /** A name in a world, in characters: longer is cut by the app before it gets here, so longer is refused. */
  nameCharacters: 80,
  /** A face's title in its file. */
  titleCharacters: 80,
  /**
   * WHAT A DRAWING MAY COST. In Safari and Firefox a face's frame shares its process with the app, so a drawing alone can hold the
   * app, and nothing ends a picture while it is painted. The drawer counts first and refuses over these
   * (`app/scripts/face-shell/weight.ts`, measured by `app/tests/face-proof/cost.ts`).
   */
  cost: {
    /** Milliseconds of painting in Safari on a Mac. A phone is taken to be four times slower: A GUESS, until a real one was tried. */
    weight: 250,
    animations: 300,
    /** Elements times the steps of their animations. */
    readings: 20_000,
    /** Elements looked at to find what a pointer can change. */
    pointed: 200_000,
    /** In one another: grids and tables, boxes that scroll, `@media` in `@media`, clips and masks. */
    gridsInGrids: 5,
    /**
     * And all boxes that lay out what is in them their own way, TOGETHER. MEASURED: in Safari's engine a flex column of `height: 100%`, and a grid,
     * double the time with every one in another; twenty flex columns take four seconds.
     */
    boxesInBoxes: 8,
    /**
     * How often all is laid out together: every element, and 20 letters of its words, counts twice as much for each such box around it; one that is
     * such a box itself counts eight times. MEASURED in Safari's engine: at this sum the worst mixture stays under half a second.
     */
    layouts: 40_000,
    scrollsInScrolls: 4,
    rulesInRules: 3,
    clipsInClips: 2,
    /** Elements with an opacity, a filter, a clip or a mask in one another: each is painted again as one picture. */
    layersInLayers: 8,
    /** Rows and columns written for one grid, the highest line a thing may be put on, and all grids together. */
    tracks: 200,
    tracksTogether: 5_000,
    /** Grids with as many columns as fit (`auto-fill`). */
    fillingGrids: 12,
    /** And the smallest such a column may be, in pixels. */
    fillingColumn: 80,
    /** `colspan` times `rowspan` of every cell, added up; one of them is at most 20. */
    spans: 2_000,
    /** Of the gradients of one element, its layers counted together. MEASURED: one gradient of 800 ends the whole of Firefox 153. */
    colours: 32,
    /** The same for every element that wears one, added up. */
    coloursTogether: 2_000,
    /**
     * What a look may say at most, in pixels: what is painted outside the box of a thing, or is larger than any face needs, is refused by
     * its name. `shadows`: parts of one `box-shadow` or `text-shadow`. `dash`: one round of a `stroke-dasharray`, at least.
     */
    outlineWidth: 8,
    strokeWidth: 100,
    fontSize: 400,
    shadows: 4,
    dash: 1,
    /** All `scale()` around a shape together: beyond this the browsers count in endless numbers. */
    drawnScale: 100_000,
    /** CSS rules times elements. */
    questions: 1_000_000,
  },
} as const;

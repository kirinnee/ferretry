/**
 * THE SHORT LIST: everything a face may put on the screen. What is not named here is dropped, also what nobody has
 * thought of yet. A face is code a ferret wrote; it runs in a Worker and hands the drawer (`drawer.ts`) HTML and CSS.
 * Nothing on this list can name an address, take text, run script or take the focus.
 *
 * NEVER A SEARCH IN AUTHOR TEXT. The browser parses first; the questions below are asked of the finished tree and the
 * finished declarations. The one text check (`cssAllowed`) reads what the browser wrote back, refuses every backslash
 * (an escaped spelling survives in a custom property) and then admits FUNCTIONS by name: in CSS only a function, or a
 * rule the drawer drops, can name an address.
 */
const HTML_ELEMENTS: ReadonlySet<string> = new Set(
  'main section header footer nav div span p h1 h2 h3 h4 ul ol li b strong em small br button table caption thead tbody tfoot tr th td canvas progress img fy-part fy-ferret'.split(
    ' ',
  ),
);

const SVG_ELEMENTS: ReadonlySet<string> = new Set(
  'svg g path circle ellipse rect line polyline polygon text tspan defs clipPath mask linearGradient radialGradient stop'.split(
    ' ',
  ),
);

const CSS_FUNCTIONS: ReadonlySet<string> = new Set(
  (
    'var calc min max clamp rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark ' +
    'linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient ' +
    'matrix matrix3d translate translatex translatey translatez translate3d rotate rotatex rotatey rotatez rotate3d ' +
    'scale scalex scaley scalez scale3d skew skewx skewy perspective cubic-bezier steps linear ' +
    'blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia ' +
    'circle ellipse inset polygon path rect xywh minmax repeat fit-content env'
  ).split(' '),
);

/** Plain words on any element. `id` and `style` are the drawer's own business: a prefix, and a walk of the declarations. */
const COMMON = /^(?:class|role|alt|aria-[a-z]+)$/u;

/** The numbers and paints of a shape. Each value must also pass `cssAllowed`, or be a reference inside the drawing. */
const SVG_ATTRIBUTES: ReadonlySet<string> = new Set(
  (
    'viewBox preserveAspectRatio d points x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy width height pathLength transform ' +
    'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit ' +
    'stroke-dasharray stroke-dashoffset opacity clip-path clip-rule mask offset stop-color stop-opacity gradientUnits ' +
    'gradientTransform spreadMethod clipPathUnits maskUnits maskContentUnits text-anchor dominant-baseline font-size font-weight'
  ).split(' '),
);

/** Per element, beyond `COMMON`: what its value must look like. */
const HTML_ATTRIBUTES: Readonly<Record<string, RegExp>> = {
  'canvas height': /^\d{1,4}$/u,
  'canvas width': /^\d{1,4}$/u,
  'fy-ferret ferret': /^\d{1,4}$/u,
  'fy-ferret pose': /^[a-z]{1,20}$/u,
  'fy-part ferret': /^\d{1,4}$/u,
  'fy-part name': /^[a-z]{1,20}$/u,
  'img height': /^\d{1,4}$/u,
  'img src': /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u,
  'img width': /^\d{1,4}$/u,
  'progress max': /^[\d.]{1,8}$/u,
  'progress value': /^[\d.]{1,8}$/u,
  'td colspan': /^\d{1,2}$/u,
  'td rowspan': /^\d{1,2}$/u,
  'th colspan': /^\d{1,2}$/u,
  'th rowspan': /^\d{1,2}$/u,
};

/** What a press on an element does: `data-open` a ferret's real chat, `data-go` a page of the app, `data-tap` a word to the face. */
const PRESSES: Readonly<Record<string, RegExp>> = {
  'data-go': /^[a-z]{1,20}$/u,
  'data-open': /^\d{1,4}$/u,
  'data-tap': /^[\w:. -]{1,64}$/u,
};

/** Only exactly this form, and the drawer checks what it leads to. In CSS it stays out: there the browser rewrites the form. */
const LOCAL_REFERENCE = /^url\(#([\w-]{1,64})\)$/u;
/** Where a reference may stand, and what it may lead to in the same drawing. */
export const REFERENCES: Readonly<Record<string, readonly string[]>> = {
  'clip-path': ['clipPath'],
  fill: ['linearGradient', 'radialGradient'],
  mask: ['mask'],
  stroke: ['linearGradient', 'radialGradient'],
};

/** An id of the face never collides with a name the drawer or the browser uses. */
export const faceId = (id: string): string => `face-${id}`;

export const cssAllowed = (text: string): boolean => {
  if (text.includes('\\')) return false;
  for (const [, name = ''] of text.matchAll(/([\w\-\u{80}-\u{10ffff}]*)\(/gu))
    if (name !== '' && !CSS_FUNCTIONS.has(name.toLowerCase())) return false;
  return true;
};

export const elementAllowed = (svg: boolean, name: string): boolean => (svg ? SVG_ELEMENTS : HTML_ELEMENTS).has(name);

/** The value to set, or null: the attribute is dropped. */
export const attributeValue = (svg: boolean, element: string, name: string, value: string): string | null => {
  if (COMMON.test(name)) return value;
  if (name === 'id') return faceId(value);
  if (name === 'tabindex') return value === '0' || value === '-1' ? value : null;
  if (name in PRESSES) return PRESSES[name]?.test(value) === true ? value : null;
  if (!svg) return HTML_ATTRIBUTES[`${element} ${name}`]?.test(value) === true ? value : null;
  if (!SVG_ATTRIBUTES.has(name)) return null;
  const reference = name in REFERENCES ? LOCAL_REFERENCE.exec(value)?.[1] : undefined;
  if (reference !== undefined) return `url(#${faceId(reference)})`;
  return cssAllowed(value) ? value : null;
};

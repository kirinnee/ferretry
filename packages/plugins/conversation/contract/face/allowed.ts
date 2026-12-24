/**
 * THE DRAWER'S LIST, AS DATA. The drawer draws only what is on this list; everything else is dropped, also what nobody has
 * thought of yet. The frame's own rules (CSP) stand behind it as the second wall. Lists and one pattern, no code: the drawer
 * walks the finished DOM and the finished CSS rules against these, `fy render check` reads a face's text against the same
 * ones — never a second list, never a search in the text (a spelling gets past that).
 */

/** HTML elements a face may draw, plus our own two: `fy-part` (a hole for a real part) and `fy-ferret`. */
export const FACE_HTML_ELEMENTS = [
  'main',
  'section',
  'header',
  'footer',
  'nav',
  'div',
  'span',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'button',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'canvas',
  'progress',
  'img',
  'br',
  'b',
  'strong',
  'em',
  'small',
  'fy-part',
  'fy-ferret',
] as const;

/** SVG elements. `foreignObject image use a script` and SMIL (`animate set`) are not here. */
export const FACE_SVG_ELEMENTS = [
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'defs',
  'clipPath',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop',
] as const;

/** Attributes any allowed element may carry (`aria-*` is a prefix, below). */
export const FACE_ATTRIBUTES = ['class', 'style', 'role', 'alt', 'id', 'tabindex'] as const;
export const FACE_ATTRIBUTE_PREFIXES = ['aria-'] as const;

/** `tabindex` takes only these two. */
export const FACE_TABINDEX_VALUES = ['0', '-1'] as const;

/** The numbers and paint of the SVG shapes. */
export const FACE_SVG_ATTRIBUTES = [
  'viewBox',
  'preserveAspectRatio',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'dx',
  'dy',
  'width',
  'height',
  'd',
  'points',
  'pathLength',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'clip-path',
  'clip-rule',
  'mask',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'clipPathUnits',
  'maskUnits',
  'maskContentUnits',
  'text-anchor',
  'dominant-baseline',
  'font-size',
  'font-weight',
  'font-family',
] as const;

/**
 * What a face presses with: `data-open="3"` opens that real chat, `data-go="agenda"` goes to one of our pages,
 * `data-tap="feed"` tells the face's own code. Only on a `button` and on SVG shapes.
 */
export const FACE_PRESS_ATTRIBUTES = ['data-open', 'data-go', 'data-tap'] as const;
export const FACE_PRESS_ELEMENTS = [
  'button',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
] as const;

/** What single elements take beyond that: plain numbers, one word, and a picture's own bytes. */
export const FACE_ELEMENT_ATTRIBUTES = {
  canvas: ['width', 'height'],
  'fy-ferret': ['ferret', 'pose'],
  'fy-part': ['name', 'ferret'],
  img: ['src', 'width', 'height'],
  progress: ['value', 'max'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan'],
} as const;

/** `fy-part` takes these, nothing else. */
export const FACE_PART_ATTRIBUTES = FACE_ELEMENT_ATTRIBUTES['fy-part'];

/** `src` only as a built-in picture of these kinds, never an address. */
export const FACE_IMAGE_TYPES = ['png', 'jpeg', 'webp'] as const;

/** Named, so a check can say what to use instead. None of these is allowed. */
export const FACE_FORBIDDEN_ELEMENTS = [
  'a',
  'form',
  'input',
  'textarea',
  'select',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'script',
  'style',
  'video',
  'audio',
  'dialog',
  'foreignObject',
  'image',
  'use',
  'animate',
  'set',
] as const;
export const FACE_FORBIDDEN_ATTRIBUTES = ['href', 'autofocus', 'popover', 'srcset', 'ping'] as const;
/** Every attribute that starts with `on` is dropped. */
export const FACE_FORBIDDEN_ATTRIBUTE_PREFIXES = ['on'] as const;

// CSS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Plain rules and these at-rules; `@import @font-face @namespace` are not here. */
export const FACE_CSS_AT_RULES = ['media', 'container', 'supports', 'keyframes'] as const;

/**
 * The only functions a CSS value may call; every other function, and `url()` in any form, is dropped. A gradient, clip or
 * mask is reached through the ATTRIBUTES below, never through CSS.
 */
export const FACE_CSS_FUNCTIONS = [
  'var',
  'calc',
  'min',
  'max',
  'clamp',
  // colours
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix',
  'light-dark',
  // gradients
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  // sizes of a grid
  'minmax',
  'repeat',
  'fit-content',
  // transforms
  'translate',
  'translateX',
  'translateY',
  'rotate',
  'scale',
  'scaleX',
  'scaleY',
  'skew',
  'skewX',
  'skewY',
  // timing of a `@keyframes` animation or a transition
  'cubic-bezier',
  'steps',
  'linear',
  // filters
  'blur',
  'brightness',
  'contrast',
  'drop-shadow',
  'grayscale',
  'hue-rotate',
  'invert',
  'opacity',
  'saturate',
  'sepia',
  // shapes
  'circle',
  'ellipse',
  'inset',
  'polygon',
] as const;

/**
 * CSS properties a face does not have, by how their name begins. Not because they load something: each one cost a browser more than a look
 * is worth (seconds in Safari), or cannot be weighed before it is painted. More may be allowed later, never less.
 */
export const FACE_CSS_NEVER = [
  'animation-range',
  'animation-timeline',
  'background-blend-mode',
  'box-reflect',
  'mask',
  'mix-blend-mode',
  'offset',
  'perspective',
  'scroll-timeline',
  'shape-',
  'text-wrap-style',
  'timeline-scope',
  'transform-style',
  'view-timeline',
  'view-transition',
  'will-change',
  'zoom',
] as const;

// url(#name) ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `url(#name)` counts ONLY as the value of one of these ATTRIBUTES, and only to a gradient, `clipPath` or `mask` of the
 * same drawing. In `style=` and in CSS rules every `url(` is dropped, this one too: the browser rewrites it there, so the
 * written form is gone. So it is a rule of these four attributes and NOT an entry of {@link FACE_CSS_FUNCTIONS}.
 */
export const FACE_URL_ATTRIBUTES = ['fill', 'stroke', 'clip-path', 'mask'] as const;

/**
 * The one form: `url(`, `#`, a letter, then letters, digits, `-` or `_`, `)`. No space, no quote, no address, no escape.
 * The drawer puts its prefix on both ends, so a face cannot name something of ours.
 */
export const FACE_URL_REFERENCE = /^url\(#[A-Za-z][A-Za-z0-9_-]*\)$/u;

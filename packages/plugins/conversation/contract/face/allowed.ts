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
export const FACE_FORBIDDEN_ATTRIBUTES = ['href', 'autofocus', 'popover', 'srcset', 'ping', 'aria-live'] as const;
/** A screen reader speaks these like a message of the app. */
export const FACE_FORBIDDEN_ROLES = ['alert', 'alertdialog', 'dialog', 'log', 'status'] as const;
/** Every attribute that starts with `on` is dropped. */
export const FACE_FORBIDDEN_ATTRIBUTE_PREFIXES = ['on'] as const;

// CSS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Plain rules and these at-rules. `@container`, `@import`, `@font-face` and rules inside rules are not here. */
export const FACE_CSS_AT_RULES = ['media', 'supports', 'keyframes'] as const;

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
 * THE CSS PROPERTIES OF A FACE: exactly this name; `font-*` is `font` and everything that
 * begins with `font-`. What is not named is
 * dropped. So nothing new in a browser is allowed by itself, and every drawing can be weighed before it is painted. More may be allowed
 * later, never less.
 *
 * A NAME (`--card: #fff`) stands once in `:root`, and is a plain value of at most {@link FACE_CSS_NAME_CHARACTERS} characters. It is put in
 * wherever `var(--card)` stands before anything else is asked.
 */
export const FACE_CSS_PROPERTIES = [
  'accent-color',
  'align-content',
  'align-items',
  'align-self',
  'animation-delay',
  'animation-direction',
  'animation-duration',
  'animation-fill-mode',
  'animation-iteration-count',
  'animation-name',
  'animation-play-state',
  'animation-timing-function',
  'appearance',
  'aspect-ratio',
  'backdrop-filter',
  'background-*',
  'border-*',
  'bottom',
  'box-shadow',
  'box-sizing',
  'caption-side',
  'clear',
  'clip-path',
  'clip-rule',
  'color',
  'column-gap',
  'content',
  'cursor',
  'direction',
  'display',
  'dominant-baseline',
  'fill',
  'fill-opacity',
  'fill-rule',
  'filter',
  'flex-*',
  'float',
  'font-*',
  'gap',
  'grid-*',
  'height',
  'hyphens',
  'inset-*',
  'isolation',
  'justify-content',
  'justify-items',
  'justify-self',
  'left',
  'letter-spacing',
  'line-height',
  'list-style-*',
  'margin-*',
  'max-height',
  'max-width',
  'min-height',
  'min-width',
  'object-fit',
  'object-position',
  'opacity',
  'order',
  'outline-*',
  'overflow',
  'overflow-x',
  'overflow-y',
  'overflow-wrap',
  'overscroll-behavior-*',
  'padding-*',
  'pointer-events',
  'position',
  'right',
  'rotate',
  'row-gap',
  'scale',
  'scroll-behavior',
  'scrollbar-color',
  'scrollbar-width',
  'stop-color',
  'stop-opacity',
  'stroke-*',
  'table-layout',
  'text-align',
  'text-anchor',
  'text-decoration',
  'text-decoration-color',
  'text-decoration-line',
  'text-decoration-style',
  'text-indent',
  'text-overflow',
  'text-shadow',
  'text-transform',
  'text-underline-offset',
  'top',
  'touch-action',
  'transform',
  'transform-box',
  'transform-origin',
  'transition-delay',
  'transition-duration',
  'transition-property',
  'transition-timing-function',
  'translate',
  'user-select',
  'vertical-align',
  'visibility',
  'white-space',
  'width',
  'word-break',
  'word-spacing',
  'z-index',
] as const;

/**
 * OUR NAMES: `var(--fg)` is the app's own colour, and so on. The app owns them (`app/src/fy-render/html-kit.ts`, and a test there holds the two
 * lists together); they stand here so that `fy render check` can say that `var(--backround)` is nobody's.
 */
export const FACE_CSS_OUR_NAMES = [
  'fg',
  'fg-soft',
  'muted',
  'faint',
  'bg',
  'surface',
  'surface-2',
  'surface-3',
  'border',
  'border-strong',
  'border-soft',
  'divider-color',
  'accent',
  'accent-soft',
  'accent-fg',
  'accent-border',
  'ok',
  'ok-bg',
  'warn',
  'warn-bg',
  'err',
  'err-bg',
  'viz-1',
  'viz-2',
  'viz-3',
  'viz-4',
  'viz-5',
  'viz-6',
  'viz-7',
  'viz-8',
  'font-body',
  'font-ui',
  'font-mono',
  'text-2xs',
  'text-xs',
  'text-sm',
  'text-base',
  'text-md',
  'text-lg',
  'leading-base',
  'leading-tight',
  'weight-normal',
  'weight-medium',
  'weight-strong',
  'code-font-size',
  'radius-xs',
  'radius-sm',
  'radius-md',
  'radius-lg',
  'radius-pill',
  'radius-control',
  'radius-input',
  'border-width',
  'gap-xs',
  'gap-sm',
  'gap-md',
  'pad-control-x',
  'control-h-sm',
  'focus-shadow',
] as const;

/** Would be meant by one above and is not allowed all the same. */
export const FACE_CSS_NEVER = ['background-blend-mode', 'border-image-*', 'list-style-image'] as const;

/** What `@keyframes` may change: nothing that makes the browser lay the page out again. */
export const FACE_CSS_MOVING_PROPERTIES = [
  'animation-timing-function',
  'background-color',
  'border-bottom-color',
  'border-left-color',
  'border-right-color',
  'border-top-color',
  'color',
  'fill',
  'opacity',
  'outline-color',
  'rotate',
  'scale',
  'stroke',
  'stroke-opacity',
  'stroke-dashoffset',
  'transform',
  'translate',
] as const;

/** What a `transition` may move; `all` means these. */
export const FACE_CSS_TRANSITIONS = [
  'transform',
  'translate',
  'rotate',
  'scale',
  'opacity',
  'color',
  'background-color',
  'border-color',
  'outline-color',
  'box-shadow',
  'fill',
  'stroke',
  'stroke-opacity',
  'stroke-dashoffset',
] as const;

/** What a rule with `:hover`, `:active` or `:focus` may change. A blur or a drop shadow in `filter` is not among it. */
export const FACE_CSS_MOMENT_PROPERTIES = [
  'background-*',
  'border-bottom-color',
  'border-left-color',
  'border-right-color',
  'border-top-color',
  'box-shadow',
  'color',
  'cursor',
  'fill',
  'filter',
  'opacity',
  'outline-*',
  'rotate',
  'scale',
  'stroke',
  'stroke-opacity',
  'stroke-dashoffset',
  'text-decoration',
  'text-decoration-color',
  'text-decoration-line',
  'text-decoration-style',
  'text-shadow',
  'transform',
  'translate',
  'visibility',
  'z-index',
] as const;

/** Only these may say `inherit`; everywhere else it hides what is asked for. */
export const FACE_CSS_INHERITS = [
  'color',
  'cursor',
  'direction',
  'fill',
  'font-*',
  'letter-spacing',
  'line-height',
  'stroke',
  'text-align',
  'text-transform',
  'visibility',
  'white-space',
  'word-spacing',
] as const;

/** What a selector may ask besides names, classes, ids and attributes. The first list never changes while a drawing stands. */
export const FACE_CSS_STEADY_SELECTORS = [
  'not',
  'is',
  'where',
  'root',
  'empty',
  'first-child',
  'last-child',
  'only-child',
  'first-of-type',
  'last-of-type',
  'only-of-type',
  'nth-child',
  'nth-last-child',
  'nth-of-type',
  'nth-last-of-type',
] as const;
export const FACE_CSS_MOMENT_SELECTORS = ['hover', 'active', 'focus', 'focus-visible', 'focus-within'] as const;
export const FACE_CSS_PARTS = ['before', 'after'] as const;

/** Characters of one `--name`, of `content: "..."`, of one value, of one selector with all its commas, and words in one of them. */
export const FACE_CSS_NAME_CHARACTERS = 64;
export const FACE_CSS_CONTENT_CHARACTERS = 32;
export const FACE_CSS_VALUE_CHARACTERS = 4_000;
export const FACE_CSS_SELECTOR_CHARACTERS = 400;
export const FACE_CSS_SELECTOR_WORDS = 10;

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

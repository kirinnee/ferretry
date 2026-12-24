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
import {
  FACE_ATTRIBUTE_PREFIXES,
  FACE_ATTRIBUTES,
  FACE_CSS_FUNCTIONS,
  FACE_ELEMENT_ATTRIBUTES,
  FACE_FORBIDDEN_ROLES,
  FACE_HTML_ELEMENTS,
  FACE_IMAGE_TYPES,
  FACE_PART_NAMES,
  FACE_PLACES,
  FACE_PRESS_ELEMENTS,
  FACE_SVG_ATTRIBUTES,
  FACE_SVG_ELEMENTS,
  FACE_TABINDEX_VALUES,
} from '../../src/fy-render/bounds.ts';

const HTML_ELEMENTS: ReadonlySet<string> = new Set(FACE_HTML_ELEMENTS);
const SVG_ELEMENTS: ReadonlySet<string> = new Set(FACE_SVG_ELEMENTS);
const CSS_FUNCTIONS: ReadonlySet<string> = new Set(FACE_CSS_FUNCTIONS.map(name => name.toLowerCase()));
const SVG_ATTRIBUTES: ReadonlySet<string> = new Set(FACE_SVG_ATTRIBUTES);
const PRESS_ELEMENTS: ReadonlySet<string> = new Set(FACE_PRESS_ELEMENTS);
const ROLES: ReadonlySet<string> = new Set(FACE_FORBIDDEN_ROLES);
const TABINDEX: ReadonlySet<string> = new Set(FACE_TABINDEX_VALUES);
/** Plain words on any element. `id`, `style` and `tabindex` have rules of their own below. */
const COMMON: ReadonlySet<string> = new Set(
  FACE_ATTRIBUTES.filter(name => !['id', 'style', 'tabindex'].includes(name)),
);
/** These name other elements of the drawing by their id. */
const NAMES_IDS = /^aria-(?:activedescendant|controls|describedby|details|flowto|labelledby|owns)$/u;

const SMALL_NUMBER = /^\d{1,4}$/u;
/** One to twenty: Safari takes seconds for a table of cells that reach over a hundred. */
const SPAN = /^(?:1?[1-9]|10|20)$/u;
/** How large a drawing is on the page: a number, with px or %. `inherit`, `calc()` and the like could be a % that `weight.ts` does not see. */
const DRAWING_SIZE = /^\d{1,5}(?:\.\d{1,4})?(?:px|%)?$/u;
/** What the value of an attribute of a single element must look like. */
const ELEMENT_VALUES: Readonly<Record<string, RegExp>> = {
  colspan: SPAN,
  ferret: SMALL_NUMBER,
  height: SMALL_NUMBER,
  max: /^[\d.]{1,8}$/u,
  name: new RegExp(`^(?:${FACE_PART_NAMES.join('|')})$`, 'u'),
  pose: /^[a-z]{1,20}$/u,
  rowspan: SPAN,
  src: new RegExp(`^data:image/(?:${FACE_IMAGE_TYPES.join('|')});base64,[A-Za-z0-9+/=]+$`, 'u'),
  value: /^[\d.]{1,8}$/u,
  width: SMALL_NUMBER,
};

/** What a press on an element does: `data-open` a ferret's real chat, `data-go` a page of the app, `data-tap` a word to the face. */
const PRESSES: Readonly<Record<string, RegExp>> = {
  'data-go': new RegExp(`^(?:${FACE_PLACES.join('|')})$`, 'u'),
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

const SHAPES: ReadonlySet<string> = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);

/** An id of the face never collides with a name the drawer or the browser uses. */
export const faceId = (id: string): string => `face-${id}`;

export const cssAllowed = (text: string): boolean => {
  if (text.includes('\\')) return false;
  // Only from where a word starts: from every letter of a long one it would take minutes.
  for (const [, name = ''] of text.matchAll(/(?<![\w\-\u{80}-\u{10ffff}])([\w\-\u{80}-\u{10ffff}]*)\(/gu))
    if (name !== '' && !CSS_FUNCTIONS.has(name.toLowerCase())) return false;
  return true;
};

export const elementAllowed = (svg: boolean, name: string): boolean => (svg ? SVG_ELEMENTS : HTML_ELEMENTS).has(name);

/** The value to set, or null: the attribute is dropped. */
export const attributeValue = (svg: boolean, element: string, name: string, value: string): string | null => {
  if (
    name === 'aria-live' ||
    (name === 'role' &&
      value
        .toLowerCase()
        .split(/\s+/u)
        .some(role => ROLES.has(role)))
  )
    return null;
  if (NAMES_IDS.test(name)) return value.trim().split(/\s+/u).map(faceId).join(' ');
  if (COMMON.has(name) || FACE_ATTRIBUTE_PREFIXES.some(prefix => name.startsWith(prefix))) return value;
  if (name === 'id') return faceId(value);
  if (name === 'tabindex') return TABINDEX.has(value) ? value : null;
  if (name in PRESSES) return PRESS_ELEMENTS.has(element) && PRESSES[name]?.test(value) === true ? value : null;
  if (!svg) {
    const own: readonly string[] =
      element in FACE_ELEMENT_ATTRIBUTES
        ? FACE_ELEMENT_ATTRIBUTES[element as keyof typeof FACE_ELEMENT_ATTRIBUTES]
        : [];
    return own.includes(name) && ELEMENT_VALUES[name]?.test(value) === true ? value : null;
  }
  if (!SVG_ATTRIBUTES.has(name)) return null;
  if (element === 'svg' && (name === 'width' || name === 'height')) return DRAWING_SIZE.test(value) ? value : null;
  const reference = name in REFERENCES ? LOCAL_REFERENCE.exec(value)?.[1] : undefined;
  if (reference !== undefined)
    // A colour on a group goes down to everything in it, and would be counted once.
    return name === 'clip-path' || name === 'mask' || SHAPES.has(element) ? `url(#${faceId(reference)})` : null;
  if (name === 'clip-path' || name === 'mask' || (value.trim().toLowerCase() === 'inherit' && name === 'opacity'))
    return null;
  return cssAllowed(value) ? value : null;
};

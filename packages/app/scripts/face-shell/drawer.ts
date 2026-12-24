/**
 * THE DRAWER: takes the HTML and CSS a face returned and draws only what `list.ts` names. The face's own tree never
 * enters this document: it is parsed into a document that loads and runs nothing, read, and a NEW tree is made from
 * the names on the list, with words as text nodes. Its CSS is parsed into a sheet nobody uses yet, cleaned rule by rule
 * in place (`css.ts`), and only then adopted. The frame's policy stands behind this as the
 * second wall; the drawer is written to hold without it, and is tested without it.
 */
import { FACE_CSS_VALUE_CHARACTERS, FACE_LIMITS } from '../../src/fy-render/bounds.ts';
import { pixelsOf } from './picture.ts';
import { crowded } from './tags.ts';
import { beforeLayout, tooHeavy } from './weight.ts';
import { cleanDeclarations, cleanSheet, type Names, settle } from './css.ts';
import { attributeValue, elementAllowed, REFERENCES } from './list.ts';

const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';

/** Thrown for a drawing over a limit: the drawing before it stays. */
export class DrawingRefused extends Error {}

/** Opened once and not closed, these are opened AGAIN by the parser in every paragraph after: a few thousand letters become a million. */
const REOPENED = /<(\/?)(a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)(?=[\s/>])/giu;
/** The frame's policy refuses a style that stands in HTML, and Chrome writes a line for each one, though the drawer sets it by itself. */
const STYLED = /(<[a-z][^<>]*?\s)style(?=\s*=)/giu;
/** So the parser reads both under a name that means nothing to it, and the drawing gets their own again. */
const calm = (html: string): string => html.replace(REOPENED, '<$1fy-$2').replace(STYLED, '$1fy-style');
const ownName = (name: string): string =>
  name.startsWith('fy-') && name !== 'fy-part' && name !== 'fy-ferret' ? name.slice('fy-'.length) : name;

/** Everything that begins like a tag, wherever it stands. The browser's parser looks through all that is open for each one of them. */
const TAGS = /<\/?[a-z]/giu;
const tooManyTags = (html: string): boolean => (html.match(TAGS)?.length ?? 0) > 3 * FACE_LIMITS.drawingElements;
const MANY = `more than ${FACE_LIMITS.drawingElements} elements`;

interface Budget {
  left: number;
  pixels: number;
}

const copy = (source: Element, depth: number, budget: Budget, names: Names, hidden = false): Element | null => {
  const svg = source.namespaceURI === SVG;
  if (!svg && source.namespaceURI !== HTML) return null;
  const name = ownName(source.localName);
  if (!elementAllowed(svg, name)) return null;
  budget.left -= 1;
  if (budget.left < 0) throw new DrawingRefused(MANY);
  if (depth > FACE_LIMITS.drawingDepth) throw new DrawingRefused(`more than ${FACE_LIMITS.drawingDepth} levels`);
  const made = svg ? document.createElementNS(SVG, name) : document.createElement(name);
  for (const attribute of Array.from(source.attributes)) {
    if (attribute.name === 'style' || attribute.name === 'fy-style') {
      if (hidden || attribute.value.length > FACE_CSS_VALUE_CHARACTERS) continue;
      const { style } = made as HTMLElement | SVGElement;
      style.cssText = attribute.value;
      cleanDeclarations(style, 'steady', names);
      continue;
    }
    // What is in a clip or a mask is painted for everybody who wears it: it has a shape and a colour, and no look of its own.
    if (hidden && attribute.name === 'opacity') continue;
    const said = svg && attribute.value.includes('var(') ? settle(attribute.value, names) : attribute.value;
    const value = said === null ? null : attributeValue(svg, name, attribute.name, said);
    if (value === null) continue;
    if (attribute.name === 'src') {
      const pixels = pixelsOf(value);
      if (pixels === null) continue;
      budget.pixels -= pixels;
      if (budget.pixels < 0)
        throw new DrawingRefused(`pictures of more than ${FACE_LIMITS.picturePixels} pixels together`);
    }
    made.setAttribute(attribute.name, value);
  }
  // A button of a face is a thing to tap and never the button of a form.
  if (name === 'button') made.setAttribute('type', 'button');
  copyChildren(source, made, depth + 1, budget, names, hidden || (svg && (name === 'clipPath' || name === 'mask')));
  return made;
};

const copyChildren = (source: Node, into: Node, depth: number, budget: Budget, names: Names, hidden = false): void => {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) into.appendChild(document.createTextNode(child.nodeValue ?? ''));
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const made = copy(child as Element, depth, budget, names, hidden);
      if (made !== null) into.appendChild(made);
    }
  }
};

/**
 * A reference leads to a gradient, clip or mask of the SAME drawing, or it goes. Inside a clip or a mask there is none: masks in
 * masks multiply: ten small levels ask for up to 10^10 paintings, and this frame is ours, not the Worker's.
 */
const checkReferences = (drawing: Element): void => {
  for (const [name, targets] of Object.entries(REFERENCES))
    for (const element of Array.from(drawing.querySelectorAll(`[${name}^="url("]`))) {
      const id = element.getAttribute(name)?.slice('url(#'.length, -1) ?? '';
      const target = drawing.querySelector(`[id="${id}"]`);
      const nested = name in { 'clip-path': 1, mask: 1 } && element.closest('clipPath, mask') !== null;
      if (nested || target === null || target.namespaceURI !== SVG || !targets.includes(target.localName))
        element.removeAttribute(name);
    }
};

/** Change only what differs, so an animation, a scroll place and the focus survive a new drawing. Both trees are ours. */
const reconcile = (live: Node, next: Node): void => {
  const wanted = Array.from(next.childNodes);
  const named = new Map(Array.from(live.childNodes, one => [(one as Element).id, one] as const));
  wanted.forEach((want, index) => {
    // What has an id is the same thing wherever it stands now: a ferret that moves up the list keeps its animation's element.
    const same = named.get((want as Element).id || '-');
    if (same !== undefined && same.parentNode === live && same !== live.childNodes[index])
      live.insertBefore(same, live.childNodes[index] ?? null);
    const have = live.childNodes[index];
    if (have === undefined) live.appendChild(want);
    else if (have.nodeName !== want.nodeName || (have as Element).id !== (want as Element).id)
      live.replaceChild(want, have);
    else if (have.nodeType === Node.TEXT_NODE) {
      if (have.nodeValue !== want.nodeValue) have.nodeValue = want.nodeValue;
    } else {
      const before = have as HTMLElement;
      const after = want as HTMLElement;
      for (const { name } of Array.from(before.attributes)) if (!after.hasAttribute(name)) before.removeAttribute(name);
      for (const { name, value } of Array.from(after.attributes))
        if (name !== 'style' && before.getAttribute(name) !== value) before.setAttribute(name, value);
      if (before.style.cssText !== after.style.cssText) before.style.cssText = after.style.cssText;
      reconcile(before, after);
    }
  });
  while (live.childNodes.length > wanted.length) live.lastChild?.remove();
};

export interface Drawer {
  /** Throws `DrawingRefused` for a drawing over a limit. */
  draw(html: string, css: string): void;
  clear(): void;
  /** The app's colours, `--bg` and the others. True: what stands still fits, now drawn with these. */
  dress(colours: Names): boolean;
  /** The window changed, and with it what the rules ask for: does what stands still fit the budget? */
  stillFits(): boolean;
}

export const createDrawer = (root: HTMLElement): Drawer => {
  const parser = new DOMParser();
  const own = Array.from(document.adoptedStyleSheets);
  let ours: Names = new Map();
  let dressed = { css: '', names: ours, ours, sheet: new CSSStyleSheet() };
  /** The drawing that stands, to go back to when the next one is too heavy. */
  let last = { css: '', html: '' };
  const cut = (css: string): typeof dressed => {
    if (css === dressed.css && ours === dressed.ours) return dressed;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return { css, names: cleanSheet(sheet, ours), ours, sheet };
  };
  const show = (html: string, css: string): void => {
    const wear = cut(css);
    const next = document.createElement('div');
    next.id = root.id;
    const budget = { left: FACE_LIMITS.drawingElements, pixels: FACE_LIMITS.picturePixels };
    copyChildren(parser.parseFromString(calm(html), 'text/html').body, next, 0, budget, wear.names);
    checkReferences(next);
    const why = beforeLayout(next, wear.sheet);
    if (why !== null) throw new DrawingRefused(why);
    if (wear !== dressed) document.adoptedStyleSheets = [...own, wear.sheet];
    dressed = wear;
    reconcile(root, next);
  };
  const fits = (): boolean => tooHeavy(root, dressed.sheet) === null;
  return {
    clear: () => {
      root.replaceChildren();
      show('', '');
      last = { css: '', html: '' };
    },
    draw: (html, css) => {
      if (html.length + css.length > FACE_LIMITS.drawingBytes) throw new DrawingRefused('the drawing is too large');
      if (tooManyTags(html)) throw new DrawingRefused(MANY);
      if (crowded(html, FACE_LIMITS.attributes))
        throw new DrawingRefused(
          `a tag of more than ${FACE_LIMITS.attributes} attributes, or a quote that is not closed`,
        );
      show(html, css);
      const why = tooHeavy(root, dressed.sheet);
      if (why !== null) {
        // Nothing was painted yet: this runs before the browser's next picture.
        show(last.html, last.css);
        throw new DrawingRefused(why);
      }
      last = { css, html };
    },
    dress: colours => {
      ours = colours;
      // The colours stand in the drawing as values, so it is made once more.
      if (last.html !== '') show(last.html, last.css);
      return fits();
    },
    stillFits: fits,
  };
};

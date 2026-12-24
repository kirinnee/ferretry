/**
 * THE DRAWER: takes the HTML and CSS a face returned and draws only what `list.ts` names. The face's own tree never
 * enters this document: it is parsed into a document that loads and runs nothing, read, and a NEW tree is made from
 * the names on the list, with words as text nodes. Its CSS is parsed into a sheet nobody uses yet, cleaned rule by rule
 * in place (never written out and read again), and only then adopted. The frame's policy stands behind this as the
 * second wall; the drawer is written to hold without it, and is tested without it.
 */
import { FACE_LIMITS } from './protocol.ts';
import { attributeValue, cssAllowed, elementAllowed, REFERENCES } from './list.ts';

const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';

/** Thrown for a drawing over a limit: the drawing before it stays. */
export class DrawingRefused extends Error {}

const cleanDeclarations = (style: CSSStyleDeclaration): void => {
  if (cssAllowed(style.cssText)) return;
  // A shorthand with `var()` reads as '' through its long names, so the whole block is asked again at the end.
  for (const name of Array.from(style)) if (!cssAllowed(style.getPropertyValue(name))) style.removeProperty(name);
  if (!cssAllowed(style.cssText)) style.cssText = '';
};

const isRule = (rule: CSSRule, kind: string): boolean => {
  const known = (globalThis as unknown as Record<string, unknown>)[kind];
  return typeof known === 'function' && rule instanceof (known as new () => CSSRule);
};

interface RuleOwner {
  readonly cssRules: CSSRuleList;
  deleteRule(index: number): void;
}

const keepRule = (rule: CSSRule): boolean => {
  if (isRule(rule, 'CSSStyleRule')) {
    cleanDeclarations((rule as CSSStyleRule).style);
    if ('cssRules' in rule) cleanRules(rule as unknown as RuleOwner);
    return true;
  }
  if (isRule(rule, 'CSSNestedDeclarations')) {
    cleanDeclarations((rule as CSSStyleRule).style);
    return true;
  }
  if (['CSSMediaRule', 'CSSSupportsRule', 'CSSContainerRule'].some(kind => isRule(rule, kind))) {
    cleanRules(rule as unknown as RuleOwner);
    return true;
  }
  if (isRule(rule, 'CSSKeyframesRule')) {
    for (const frame of Array.from((rule as CSSKeyframesRule).cssRules))
      cleanDeclarations((frame as CSSKeyframeRule).style);
    return true;
  }
  return false;
};

const cleanRules = (owner: RuleOwner): void => {
  for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = owner.cssRules[index];
    if (rule === undefined || !keepRule(rule)) owner.deleteRule(index);
  }
};

const copy = (source: Element, depth: number, budget: { left: number }): Element | null => {
  const svg = source.namespaceURI === SVG;
  if (!svg && source.namespaceURI !== HTML) return null;
  const name = source.localName;
  if (!elementAllowed(svg, name)) return null;
  budget.left -= 1;
  if (budget.left < 0) throw new DrawingRefused(`more than ${FACE_LIMITS.elements} elements`);
  if (depth > FACE_LIMITS.depth) throw new DrawingRefused(`more than ${FACE_LIMITS.depth} levels`);
  const made = svg ? document.createElementNS(SVG, name) : document.createElement(name);
  for (const attribute of Array.from(source.attributes)) {
    if (attribute.name === 'style') {
      const { style } = made as HTMLElement | SVGElement;
      style.cssText = attribute.value;
      cleanDeclarations(style);
      continue;
    }
    const value = attributeValue(svg, name, attribute.name, attribute.value);
    if (value !== null) made.setAttribute(attribute.name, value);
  }
  // A button of a face is a thing to tap and never the button of a form.
  if (name === 'button') made.setAttribute('type', 'button');
  copyChildren(source, made, depth + 1, budget);
  return made;
};

const copyChildren = (source: Node, into: Node, depth: number, budget: { left: number }): void => {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) into.appendChild(document.createTextNode(child.nodeValue ?? ''));
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const made = copy(child as Element, depth, budget);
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
  wanted.forEach((want, index) => {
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
}

export const createDrawer = (root: HTMLElement): Drawer => {
  const parser = new DOMParser();
  const own = Array.from(document.adoptedStyleSheets);
  let lastCss = '';
  const dress = (css: string): void => {
    if (css === lastCss) return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    cleanRules(sheet);
    document.adoptedStyleSheets = [...own, sheet];
    lastCss = css;
  };
  return {
    clear: () => {
      root.replaceChildren();
      dress('');
    },
    draw: (html, css) => {
      if (html.length + css.length > FACE_LIMITS.drawing) throw new DrawingRefused('the drawing is too large');
      const next = document.createElement('div');
      copyChildren(parser.parseFromString(html, 'text/html').body, next, 0, { left: FACE_LIMITS.elements });
      checkReferences(next);
      dress(css);
      reconcile(root, next);
    },
  };
};

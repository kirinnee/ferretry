/**
 * WHAT A DRAWING MAY COST. In Safari and Firefox the sealed frame shares its process with the app, so a drawing can hold the app
 * although the face's code is in a Worker, and nothing can end a picture while it is painted. So every drawing is asked twice before
 * its first picture: `beforeLayout` counts what makes the LAYOUT endless (grids in grids, words put in by rules, selectors), and `tooHeavy`
 * lays it out, which paints nothing, and multiplies the size of every element by what its look costs.
 *
 * MEASURED, not guessed, in Safari on a Mac (`tests/face-proof/cost.ts`): a point is a millisecond there for one element as large as
 * the window. A plain colour costs 3, a gradient 13, a blur more the wider it is, words almost nothing.
 *
 * IT COUNTS A SMALL LANGUAGE (`css.ts`), and is only right for that: no names, no rule outside `#face`, no layout that a pointer or an
 * animation changes. So the layout that stands is the only one there is.
 *
 * WHERE THINGS STAND DOES NOT COUNT, only how large they are: no way of scrolling or moving brings more onto the screen than was
 * counted. What only a pointer brings (`:hover`) is counted as if it were as large as the window.
 */
import { FACE_LIMITS } from '../../src/fy-render/bounds.ts';
import { bare, FILLS as FILLING, momentary, NUMBER, split } from './css.ts';

type Look = (name: string) => string;
interface Price {
  /** Points for its own box, for the shadow of that box, for the box around everything in it, and how far its look reaches beyond. */
  own: number;
  edge: number;
  group: number;
  /** For the box around everything in it, what the browser computes pixel by pixel. Like `edge` it grows with the square of what the thing is scaled up by. */
  pixels: number;
  /** For each one, however small. */
  fixed: number;
  beyond: number;
}

const set = (value: string): boolean => !/^(?:|none|normal|auto|0px|1)$/u.test(value);
const seen = (colour: string): boolean => !/^(?:|transparent|rgba\(\d+, \d+, \d+, 0\))$/u.test(colour);
const count = (value: string, what: RegExp): number => Math.max(1, value.match(what)?.length ?? 0);
const NUMBERS = NUMBER.source;
const numbersIn = (value: string): number[] => Array.from(value.matchAll(NUMBER), ([one]) => Math.abs(Number(one)));
/** All lengths of a value together, in pixels. One that cannot be read here (`em`, `calc()`) counts as a wide one. */
const LENGTH = new RegExp(`(${NUMBERS})([a-z%]*)`, 'giu');
const reach = (value: string): number => {
  let sum = /(?:calc|min|max|clamp)\(/iu.test(value) ? 1_000 : 0;
  // The numbers of a colour are no lengths, and have no unit.
  for (const [, length, unit = ''] of value
    .replaceAll(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/giu, '')
    .matchAll(LENGTH))
    if (unit !== '' && unit !== 'deg') sum += unit.toLowerCase() === 'px' ? Math.abs(Number(length)) : 200;
  return sum;
};

const SIDES = ['top', 'right', 'bottom', 'left'].map(side => `border-${side}-style`);
const listed = (value: string): number => split(value, ',')?.length ?? Number.POSITIVE_INFINITY;

const NAMED = FACE_LIMITS.cost;
/** Asked this way round because endless times nothing is not a number, and that is never "more than". */
const over = (value: number, limit: number): boolean => !(value <= limit);
const largest = (value: string): number =>
  value.includes('%') ? Number.POSITIVE_INFINITY : Math.max(0, ...numbersIn(value));
/** What is refused by its name, however little of it there is: the sentence, or null. */
const tooLarge = (look: Look): string | null => {
  if (over(reach(look('outline-width')), NAMED.outlineWidth)) return `an outline wider than ${NAMED.outlineWidth}px`;
  if (over(largest(look('stroke-width')), NAMED.strokeWidth)) return `a stroke-width over ${NAMED.strokeWidth}`;
  if (over(Number.parseFloat(look('font-size')) || 0, NAMED.fontSize)) return `letters larger than ${NAMED.fontSize}px`;
  for (const name of ['box-shadow', 'text-shadow'])
    if (set(look(name)) && over(listed(look(name)), NAMED.shadows))
      return `a ${name} of more than ${NAMED.shadows} parts`;
  const dashes = look('stroke-dasharray');
  const round = numbersIn(dashes).reduce((sum, one) => sum + one, 0);
  // Nothing but zeros is a whole line.
  if (dashes.includes('%') || (round > 0 && round < NAMED.dash)) return `a stroke-dasharray under ${NAMED.dash}px`;
  return null;
};

/** How much larger an element is drawn by its own `transform` and `scale`, as computed. */
const scaleOf = ({ transform, scale }: CSSStyleDeclaration): number => {
  const [, three, numbers = ''] = /^matrix(3d)?\(([^)]*)\)/u.exec(transform) ?? [];
  const all = numbers.split(',').map(Number);
  const [a = 1, b = 0, c = 0, d = 1] = three === undefined ? all : [all[0], all[1], all[4], all[5]];
  const turned = numbers === '' ? 1 : Math.max(Math.hypot(a, b), Math.hypot(c, d));
  return turned * (set(scale ?? '') ? Math.max(...numbersIn(scale)) : 1);
};

/** Is it turned, or does it lean? */
const leans = ({ transform, rotate }: CSSStyleDeclaration): boolean => {
  if (set(rotate ?? '') || transform.startsWith('matrix3d')) return true;
  const [, b = 0, c = 0] = /^matrix\(([^)]*)\)/u.exec(transform)?.[1]?.split(',').map(Number) ?? [];
  return b !== 0 || c !== 0;
};

const priceOf = (look: Look): Price => {
  const price: Price = { beyond: 0, edge: 0, fixed: 0, group: 0, own: 0, pixels: 0 };
  if (seen(look('background-color')) || SIDES.some(side => set(look(side)))) price.own += 3;
  if (set(look('outline-style'))) {
    price.own += 3;
    price.beyond += reach(look('outline-width')) + reach(look('outline-offset'));
  }
  if (Number.parseFloat(look('font-size')) > 80) price.own += 3;
  if (set(look('background-image'))) price.own += 15 * count(look('background-image'), /gradient\(/gu);
  for (const name of ['box-shadow', 'text-shadow'])
    if (set(look(name))) {
      price.edge += 6 * listed(look(name));
      price.beyond += 3 * reach(look(name));
    }
  const filter = look('filter');
  if (set(filter)) {
    const wide = /blur|drop-shadow/u.test(filter) ? reach(filter) : 0;
    price.fixed += 1.5 * count(filter, /\(/gu);
    price.pixels += 15 * count(filter, /\(/gu) + 1.5 * wide;
    price.beyond += 3 * wide;
  }
  if (set(look('opacity'))) price.group += 11;
  const behind = look('backdrop-filter');
  if (set(behind)) price.group += 45 * count(behind, /\(/gu) + 1.5 * reach(behind);
  if (set(look('clip-path'))) price.group += 3;
  return price;
};

const SHAPES = 'path, circle, ellipse, rect, line, polyline, polygon, text, tspan';
const PICTURES = 'img, progress, button';

/** What its clip or mask is made of, painted again for each thing that wears it, over the box around everything in that. */
const wornPrice = (inside: ReadonlyMap<string, number>, element: Element): number => {
  let points = 0;
  for (const name of ['clip-path', 'mask']) {
    const id = element.getAttribute(name)?.slice('url(#'.length, -1);
    if (id !== undefined) points += (name === 'mask' ? 15 : 0) + (inside.get(id) ?? 0);
  }
  return points;
};

/** The gradients a shape is painted with: its own, or what the groups around it hand down. */
const paints = (shape: Element): readonly string[] =>
  ['fill', 'stroke']
    .map(name => shape.closest(`[${name}^="url("]`)?.getAttribute(name) ?? '')
    .filter(paint => paint !== '')
    .map(paint => paint.slice('url(#'.length, -1));

/** What a shape costs beyond its look: how long its line is, its gradients and its dashes. */
const shapePrice = (element: Element): number => {
  // A path of a hundred thousand letters is a hundred thousand strokes.
  const written = ['d', 'points'].reduce((sum, name) => sum + (element.getAttribute(name)?.length ?? 0), 0);
  const letters = element.matches('text, tspan') ? (element.textContent?.length ?? 0) : 0;
  let points = element.matches(SHAPES) ? 3 + (written + letters) / 500 : 0;
  if (points > 0) points += 10 * paints(element).length;
  const dashes = getComputedStyle(element).getPropertyValue('stroke-dasharray');
  if (set(dashes) && 'getTotalLength' in element) {
    const pattern = numbersIn(dashes).reduce((sum, one) => sum + one, 0);
    // A browser that cannot measure a shape nobody sees throws.
    let length = 1_000_000;
    try {
      length = (element as SVGGeometryElement).getTotalLength();
    } catch {}
    if (pattern > 0) points += length / pattern / 100;
    else points += 3;
  }
  return points;
};

/** A selector that finds at least every element the given one can dress: only the tag, classes and id of its last word stay. */
export const widest = (selector: string): string => {
  if (/["'\\&|]/u.test(selector)) return '*';
  return bare(selector)
    .split(',')
    .map(part =>
      (
        part
          .trim()
          .split(/[\s>+~]+/u)
          .pop() ?? ''
      ).replace(/::?[\w-]+/gu, ''),
    )
    .map(word => (/^(?:[a-z][\w-]*)?(?:[.#][\w-]+)*$/iu.test(word) && word !== '' ? word : '*'))
    .join(',');
};

const POINTED = /:(?:hover|active|focus|focus-visible)(?![\w-])/u;

/** Everything a selector can dress: the root of the face too, which every rule is held by. */
const dressedBy = (root: Element, selector: string): Element[] => {
  const wide = widest(selector);
  return [...(root.matches(wide) ? [root] : []), ...Array.from(root.querySelectorAll(wide))];
};

/**
 * What one part of a selector (between its commas) may dress at ONE moment, as groups of which only one stands at a time: one pointer is over
 * one element and what is around it, never over sixty cards at once. A part this does not read is one group of everything it could ever
 * mean. `spend` counts what is looked at and says when it is too much.
 */
const groupsOf = function* (
  root: Element,
  part: string,
  inside: ReadonlyMap<Element, number>,
  spend: (looked: number) => boolean,
): Generator<readonly Element[]> {
  const [before = '', after, more] = part.split(POINTED);
  if (!spend(inside.get(root) ?? 1)) return;
  if (/[("'\\&|[]/u.test(part) || after === undefined || more !== undefined || momentary(after)) {
    yield dressedBy(root, part);
    return;
  }
  const pointed = new Set(dressedBy(root, before));
  const below = after.trim();
  for (const one of pointed) {
    if (below !== '') {
      if (!spend(inside.get(one) ?? 1)) return;
      yield Array.from(one.querySelectorAll(widest(below)));
      continue;
    }
    const around: Element[] = [];
    let steps = 0;
    for (let at: Element | null = one; at !== null; at = at.parentElement) {
      steps += 1;
      if (pointed.has(at)) around.push(at);
    }
    if (!spend(steps)) return;
    yield around;
  }
};

interface Rules {
  readonly cssRules?: CSSRuleList;
}
interface Found {
  readonly style: CSSStyleDeclaration;
  readonly selector: string;
  /** `@media` in one another. */
  readonly depth: number;
}

const rulesOf = (owner: Rules, depth = 0): Found[] =>
  Array.from(owner.cssRules ?? []).flatMap(rule => {
    if (rule.constructor.name === 'CSSKeyframesRule') return [];
    const { selectorText, style } = rule as CSSStyleRule;
    if (selectorText !== undefined) return [{ depth, selector: selectorText, style }];
    return rulesOf(rule as unknown as Rules, depth + 1);
  });

const keyframesOf = (owner: Rules): CSSStyleDeclaration[] =>
  Array.from(owner.cssRules ?? []).flatMap(rule =>
    rule.constructor.name === 'CSSKeyframesRule'
      ? Array.from((rule as CSSKeyframesRule).cssRules, frame => (frame as CSSKeyframeRule).style)
      : keyframesOf(rule as unknown as Rules),
  );

/** What one block of declarations asks for. */
export interface Asked {
  /** Of all gradients in it together. */
  readonly colours: number;
  /** Rows and columns of its grid, or the number of the line it stands on in one. */
  readonly tracks: number;
  /** As many columns as fit; and whether one of them may be so narrow that far too many do. */
  readonly fills: boolean;
  readonly narrow: boolean;
}

/** What stands in a `repeat(auto-fill, ...)`, up to two brackets deep. */
const FILLS = /repeat\(\s*auto-fi(?:ll|t)\s*,((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/giu;
/** Any `repeat(...)`: how often, and what. */
const REPEATS = /repeat\(([^,()]*),((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/giu;
/** A column that is wide enough in every reading. What cannot be read is narrow: `em` depends on the letters. */
const isNarrow = (columns: string): boolean => {
  const lengths: number[] = [];
  const others = columns
    .replaceAll(new RegExp(`(${NUMBERS})(px|rem)\\b`, 'giu'), (_all, many: string, unit: string) => {
      lengths.push(Number(many) * (unit.toLowerCase() === 'rem' ? 14 : 1));
      return '';
    })
    .replaceAll(/(?<![\d.])100%|(?<![\w.])[\d.]+fr\b/giu, '');
  return lengths.length === 0 || Math.min(...lengths) < FACE_LIMITS.cost.fillingColumn || /\d|calc\(/iu.test(others);
};

/** The rows and columns written in a value, each `repeat(4, 1fr 2fr)` as many times as it says; `grid-row: 900` makes nine hundred. */
const tracksOf = (value: string): number => {
  const words = (text: string): number =>
    text
      .split(/[\s/,]+/u)
      .filter(word => word !== '')
      .reduce((sum, word) => sum + Math.max(1, Math.abs(Number(word)) || 0), 0);
  let tracks = 0;
  const rest = value.replaceAll(REPEATS, (_all, many: string, columns: string) => {
    const times = many.trim();
    if (!/^auto-/iu.test(times)) tracks += (Number(times) || Number.POSITIVE_INFINITY) * words(columns);
    return ' ';
  });
  return /repeat\(/iu.test(rest) ? Number.POSITIVE_INFINITY : tracks + words(rest);
};

export const askedBy = (block: string): Asked => {
  const sum = { colours: 0, fills: false, narrow: false, tracks: 0 };
  for (const declaration of split(block, ';') ?? []) {
    const at = declaration.indexOf(':');
    const name = declaration.slice(0, at).trim();
    // The commas inside a colour are its own: what is left stands between colours.
    const value = declaration
      .slice(at + 1)
      .replaceAll(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/giu, 'x');
    if (/gradient\(/iu.test(value)) sum.colours += value.split(',').length;
    if (!name.startsWith('grid')) continue;
    const columns = Array.from(value.matchAll(FILLS), ([, one = '']) => one);
    const fills = FILLING.test(value);
    sum.tracks += tracksOf(value);
    sum.fills ||= fills;
    sum.narrow ||= columns.some(isNarrow) || (fills && columns.length === 0);
  }
  return sum;
};

/**
 * Does this make a box that scrolls? With `hidden` in one direction the browser makes `auto` of a `visible` in the other, and the two may be said in
 * two rules. So all counts but the one that says both directions, the same, and no bar.
 */
export const scrolling = (style: CSSStyleDeclaration): boolean => {
  const [across, down] = [style.getPropertyValue('overflow-x'), style.getPropertyValue('overflow-y')];
  return (across !== '' || down !== '') && !(across === down && /^(?:hidden|clip|visible)$/u.test(across));
};

/** A box that lays out what is in it is laid out itself so many times as often as a plain one: read off `height: 100%` in flex columns. */
const OWN_LAYOUT = 8;
/** A height that asks nobody. All else (`100%`, `stretch`, `max-content`, a sum) is as high as what is around it or in it, and is laid out again with it. */
const OWN_HEIGHT = /^(?:|auto|none|[\d.]+(?:e[-+]?\d+)?[a-z]*)$/iu;
/** Does this make a box that asks what is in it how large it would like to be, or lays it out in a way of its own? */
export const ownLayout = (style: CSSStyleDeclaration): boolean => {
  const is = (what: RegExp, ...names: string[]): boolean => names.some(name => what.test(style.getPropertyValue(name)));
  return (
    is(/grid|flex|box|table|ruby|inline-/u, 'display') ||
    scrolling(style) ||
    is(/left|right|inline/u, 'float') ||
    is(/absolute|fixed/u, 'position') ||
    is(/\d/u, 'aspect-ratio') ||
    ['height', 'min-height', 'max-height', 'flex-basis'].some(name => !OWN_HEIGHT.test(style.getPropertyValue(name))) ||
    is(/(?:min|max|fit)-content/u, 'width', 'min-width', 'max-width')
  );
};

/** Asked BEFORE anything is laid out. The sentence why not, or null. */
export const beforeLayout = (drawing: Element, sheet: Rules): string | null => {
  const most = FACE_LIMITS.cost;
  const elements = [drawing, ...Array.from(drawing.querySelectorAll('*'))];
  const rules = rulesOf(sheet);
  if (rules.some(({ depth }) => over(depth, most.rulesInRules)))
    return `@media more than ${most.rulesInRules} deep in one another`;
  const questions = rules.reduce((sum, { selector }) => sum + 1 + selector.length / 20, 0);
  if (over(questions * elements.length, most.questions)) return 'too many rules for so many elements';

  let made = elements.length;
  /** How many `::before` and `::after` an element may have. */
  const partsOf = new Map<Element, number>();
  for (const { selector } of rules) {
    const parts = selector.match(/::(?:before|after)/gu)?.length ?? 0;
    if (parts > 0)
      for (const element of dressedBy(drawing, selector)) {
        made += parts;
        partsOf.set(element, (partsOf.get(element) ?? 0) + parts);
      }
  }
  if (over(made, FACE_LIMITS.drawingElements))
    return `more than ${FACE_LIMITS.drawingElements} elements: what ::before and ::after make counts too`;

  const grids = new Set<Element>(drawing.querySelectorAll('table'));
  /** All that lay out what is in them their own way: most of these alone do no harm, but nobody has measured every mixture. */
  const boxes = new Set<Element>(drawing.querySelectorAll('table, svg[height*="%"]'));
  const scrolls = new Set<Element>();
  const asked: Asked[] = [];
  const wearers: number[] = [];
  const ask = (style: CSSStyleDeclaration, dressed: readonly Element[]): void => {
    asked.push(askedBy(style.cssText));
    wearers.push(dressed.length);
    const display = style.getPropertyValue('display');
    const kinds = [
      [/grid|table|ruby/u.test(display), grids],
      [ownLayout(style), boxes],
      // With bars that take room, each one is laid out twice, and what is in it with it.
      [scrolling(style), scrolls],
    ] as const;
    for (const [is, kind] of kinds) if (is) for (const element of dressed) kind.add(element);
  };
  for (const element of elements) {
    const { style } = element as HTMLElement;
    if (style.length > 0) ask(style, [element]);
  }
  for (const { style, selector } of rules) ask(style, dressedBy(drawing, selector));
  for (const style of keyframesOf(sheet)) ask(style, elements);
  const gradients = new Map(
    Array.from(
      drawing.querySelectorAll('linearGradient, radialGradient'),
      one => [one.id, one.children.length] as const,
    ),
  );
  const stops = Array.from(drawing.querySelectorAll(SHAPES), shape =>
    paints(shape).reduce((sum, name) => sum + (gradients.get(name) ?? 0), 0),
  );
  const colours = [...asked.map(one => one.colours), ...stops];
  if (over(Math.max(0, ...colours), most.colours))
    return `more than ${most.colours} colours in the gradients of one element`;
  const together = (each: (one: Asked) => number): number =>
    asked.reduce((sum, one, index) => sum + each(one) * (wearers[index] ?? 1), 0);
  if (over(together(one => one.colours) + stops.reduce((sum, many) => sum + many, 0), most.coloursTogether))
    return `more than ${most.coloursTogether} gradient colours in the whole drawing`;
  if (asked.some(one => one.narrow))
    return `repeat(auto-fill, ...) needs columns of at least ${most.fillingColumn}px, as in repeat(auto-fill, minmax(160px, 1fr))`;
  if (
    over(
      together(one => Number(one.fills)),
      most.fillingGrids,
    )
  )
    return `more than ${most.fillingGrids} grids with auto-fill or auto-fit`;
  if (asked.some(one => over(one.tracks, most.tracks))) return `a grid of more than ${most.tracks} rows and columns`;
  if (
    over(
      together(one => one.tracks),
      most.tracksTogether,
    )
  )
    return `more than ${most.tracksTogether} grid rows and columns in the whole drawing`;
  const spans = Array.from(drawing.querySelectorAll('[colspan], [rowspan]'), cell =>
    ['colspan', 'rowspan'].reduce((area, name) => area * (Number(cell.getAttribute(name)) || 1), 1),
  );
  if (
    over(
      spans.reduce((sum, area) => sum + area, 0),
      most.spans,
    )
  )
    return 'table cells that reach over too many rows and columns';

  /** How many of a kind stand in one another down to each element, itself too. */
  const levelsOf = (kind: ReadonlySet<Element>): ReadonlyMap<Element, number> => {
    const levels = new Map<Element, number>();
    // In the order of the document, so the parent is known already.
    for (const element of elements) {
      const level = (levels.get(element.parentElement as Element) ?? 0) + (kind.has(element) ? 1 : 0);
      levels.set(element, level);
    }
    return levels;
  };
  const deepest = (kind: ReadonlySet<Element>): number => Math.max(0, ...levelsOf(kind).values());
  if (over(deepest(scrolls), most.scrollsInScrolls))
    return `more than ${most.scrollsInScrolls} boxes that scroll in one another`;
  if (over(deepest(new Set(drawing.querySelectorAll('[clip-path^="url("], [mask^="url("]'))), most.clipsInClips))
    return `more than ${most.clipsInClips} clips or masks in one another`;
  if (over(deepest(grids), most.gridsInGrids)) return `more than ${most.gridsInGrids} grids or tables in one another`;
  if (over(deepest(boxes), most.boxesInBoxes))
    return `more than ${most.boxesInBoxes} boxes with their own layout in one another: grid, flex, table, inline-block, float, absolute, scrolling and a height in % count together`;
  const levels = levelsOf(boxes);
  let layouts = 0;
  for (const element of elements) {
    const level = levels.get(element) ?? 0;
    const own = boxes.has(element);
    const letters = Array.from(element.childNodes).reduce(
      (sum, child) => sum + (child.nodeType === Node.TEXT_NODE ? (child.nodeValue?.length ?? 0) : 0),
      0,
    );
    // What is in it stands one box deeper than it does itself.
    layouts +=
      (own ? OWN_LAYOUT * 2 ** (level - 1) : 2 ** level) + (letters / 20 + (partsOf.get(element) ?? 0)) * 2 ** level;
  }
  if (over(layouts, most.layouts))
    return 'too many elements in boxes with their own layout in one another (grid, flex, table, a height in %): put fewer in one another, or fewer elements in the innermost';
  return null;
};

/** A thing scaled up by this much costs so many times more to blur; a card that grows a little under the pointer costs the same. */
const enlarged = (scale: number): number => (over(scale, 1.5) ? (over(scale, 1_000) ? 1_000_000 : scale * scale) : 1);
type Moves = (name: 'transform' | 'scale') => string;
/** How much this may scale up what it dresses. What cannot be read here counts as a thousand times. */
const growth = (said: Moves): number => {
  const [transform, scale] = [said('transform'), said('scale')];
  if (/(?:calc|min|max|clamp)\(/iu.test(`${transform} ${scale}`)) return 1_000;
  const scales = Array.from(transform.matchAll(/scale\w*\(([^)]*)\)/giu), ([, numbers = '']) => numbers);
  const factor = (numbers: string): number =>
    Math.max(
      1,
      ...Array.from(
        numbers.matchAll(new RegExp(`(${NUMBERS})(%?)`, 'giu')),
        ([, one, percent]) => Math.abs(Number(one)) / (percent === '%' ? 100 : 1),
      ),
    );
  // Leaning to the side has no end near ninety degrees.
  return (/skew/iu.test(transform) ? 10 : 1) * [...scales, scale].map(factor).reduce((all, one) => all * one, 1);
};
const growthOf = (style: CSSStyleDeclaration): number => growth(name => style.getPropertyValue(name));

/** A change of these alone never makes anything larger. */
const CALM = /^(?!transform|translate|scale|rotate)/u;
/** A curve may go beyond its ends, as `css.ts` lets it: less than twice as far. */
const shoots = (easing = ''): boolean =>
  Array.from(easing.matchAll(/cubic-bezier\(([^)]*)\)/gu)).some(([, numbers = '']) => {
    const [, first = 0, , second = 0] = numbers.split(',').map(Number);
    return Math.min(first, second) < 0 || Math.max(first, second) > 1;
  });

/** What one element costs, each number the largest of all moments that were looked at: what misses each other at one moment meets at another. */
interface Worst {
  own: number;
  edge: number;
  /** It is painted as one picture with everything in it. */
  layer: boolean;
  group: number;
  pixels: number;
  fixed: number;
  parts: number;
  /** The same parts as large as the window: flat, and what grows with what they are scaled up by. */
  partsFlat: number;
  partsDeep: number;
  /** Parts of the window: of its own box, and of the box around everything in it. */
  share: number;
  around: number;
  scale: number;
}

/** What a `::before` costs as it stands, as large as the window, and where it is: null is anywhere. */
interface Part {
  readonly points: number;
  readonly flat: number;
  readonly deep: number;
  readonly box: Box | null;
}
type Sides = readonly [left: number, top: number, right: number, bottom: number];
interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
/** The box of an element, and of the words that stand in it: they may be far larger than it. */
const boxOf = (element: Element): Box => {
  const box = element.getBoundingClientRect();
  if (
    !Array.from(element.childNodes).some(child => child.nodeType === Node.TEXT_NODE && child.nodeValue?.trim() !== '')
  )
    return box;
  const range = document.createRange();
  range.selectNodeContents(element);
  const words = range.getBoundingClientRect();
  if (words.width === 0 && words.height === 0) return box;
  const [left, top] = [Math.min(box.left, words.left), Math.min(box.top, words.top)];
  const [right, bottom] = [Math.max(box.right, words.right), Math.max(box.bottom, words.bottom)];
  return { bottom, height: bottom - top, left, right, top, width: right - left };
};

const widened = ({ left, top, right, bottom, width, height }: Box, by: number): Box => ({
  bottom: bottom + by,
  height: height + 2 * by,
  left: left - by,
  right: right + by,
  top: top - by,
  width: width + 2 * by,
});

const NOTHING = { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 } as const;

/** Asked of the drawing that stands in `root` now, at its heaviest moment. Reads the layout and paints nothing. The sentence why not, or null. */
export const tooHeavy = (root: HTMLElement, sheet: Rules): string | null => {
  const heavy = `the drawing is too heavy: more than ${NAMED.weight} points. Large areas with gradients, opacity, shadows, filters or masks cost the most`;
  let named: string | null = null;
  const elements = [root, ...Array.from(root.querySelectorAll('*'))];
  const rules = rulesOf(sheet);
  const frames = keyframesOf(sheet);
  // Most drawings use few of the costly names: only those whose first word stands in a rule are read, from every element. The first three
  // can also stand in an attribute.
  const used = new Set(['opacity', 'font', 'stroke']);
  const family = (name: string): string => name.replace(/^-webkit-/u, '').split('-')[0] ?? '';
  for (const style of [
    ...rules.map(rule => rule.style),
    ...frames,
    ...elements.map(element => (element as HTMLElement).style),
  ])
    for (const name of Array.from(style)) used.add(family(name));
  const looks =
    (read: Look): Look =>
    name =>
      used.has(family(name))
        ? ([read(name), read(`-webkit-${name}`)].find(value => value !== '' && value !== 'none') ?? '')
        : '';
  /** Of every clip and mask, what the shapes in it cost. */
  const contents = new Map(
    Array.from(root.querySelectorAll('clipPath, mask'), one => {
      const shapes = Array.from(one.querySelectorAll('*'), shape => shapePrice(shape));
      return [one.id, shapes.reduce((sum, points) => sum + points, 0)] as const;
    }),
  );
  const now = (element: Element, computed: CSSStyleDeclaration): Price => {
    const look = looks(name => computed.getPropertyValue(name));
    const price = priceOf(look);
    named ??= tooLarge(look);
    if (element.namespaceURI !== root.namespaceURI) {
      price.own += shapePrice(element);
      price.group += wornPrice(contents, element);
      // Not every browser counts the line around a shape to its box.
      // And the line may still come, with the pointer.
      price.beyond +=
        largest(computed.strokeWidth) * Math.max(1, (Number.parseFloat(computed.strokeMiterlimit) || 4) / 2);
    } else if (element.matches(PICTURES)) price.own += 3;
    return price;
  };
  /** What moves; what is moved in two ways that need not meet at one moment; and by how much all of them may scale it. */
  const moved = new Set<Element>();
  const whole = new Set<Element>();
  const loose = new Set<Element>();
  const factors = new Map<Element, number>();
  /** Turned or leaning, by itself or with something around it: a pixel to the right is not one on the screen. */
  const leaning = new Set<Element>();
  /** Something in this element may be painted anywhere, so everything around it is as large as the window. */
  const everywhere = (element: Element): void => {
    for (let at: Element | null = element; at !== null && !loose.has(at); at = at.parentElement) loose.add(at);
  };
  /**
   * `::before` and `::after` have no box to ask for: their width and height as computed, or the box they stand in. Where they stand is known
   * only when they hang on their element at a place in pixels and nothing around is turned; otherwise `box` is null, which is anywhere.
   */
  const partOf = (element: Element, around: CSSStyleDeclaration, part: string, scale: number): Part | null => {
    const computed = getComputedStyle(element, part);
    if (/^(?:none|normal|)$/u.test(computed.content)) return null;
    const look = looks(name => computed.getPropertyValue(name));
    named ??= tooLarge(look);
    const { own, edge, group, pixels, fixed, beyond } = priceOf(look);
    const px = (...names: string[]): number =>
      names.reduce((sum, name) => sum + (Number.parseFloat(computed.getPropertyValue(name)) || 0), 0);
    const box = element.getBoundingClientRect();
    const wide = computed.width.endsWith('px')
      ? px('width', 'padding-left', 'padding-right', 'border-left-width', 'border-right-width')
      : Math.max(box.width, px('padding-left', 'padding-right'));
    const high = computed.height.endsWith('px')
      ? px('height', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width')
      : Math.max(box.height, 2 * px('font-size') + px('padding-top', 'padding-bottom'));
    // Letters run out of a box that is too small for them.
    const size = px('font-size');
    const spaced = Math.abs(px('letter-spacing')) + Math.abs(px('word-spacing'));
    const letters = Math.max(0, computed.content.length - 2) * (size + spaced);
    const larger = enlarged(scale * scaleOf(computed) * (factors.get(element) ?? 1));
    const turned = computed.transform !== 'none' || (computed.scale ?? 'none') !== 'none' || moved.has(element);
    const share =
      Math.min(1, (scale * (Math.max(wide, letters) + 2 * beyond)) / innerWidth) *
      Math.min(1, (scale * (Math.max(high, letters > 0 ? 1.5 * size : 0) + 2 * beyond)) / innerHeight);
    const points =
      own + edge + group + pixels + fixed === 0
        ? 0
        : (fixed + (own + group + (edge + pixels) * larger) * (turned ? 1 : Math.max(0.01, share))) *
          (moved.has(element) ? 4 : 1);
    const { position } = computed;
    const hangs = position === 'absolute' && around.position !== 'static';
    const { rotate = 'none', translate = 'none' } = computed;
    // A browser that answers `auto` does not say where.
    const placed = computed.left.endsWith('px') && computed.top.endsWith('px');
    if (turned || rotate !== 'none' || translate !== 'none' || !hangs || !placed || leaning.has(element))
      return { box: null, deep: edge + pixels, flat: fixed + own + group, points };
    const most = Math.max(wide, letters) + 2 * beyond;
    const tall = Math.max(high, letters > 0 ? 1.5 * size : 0) + 2 * beyond;
    // Letters that run out may do so on either side.
    const run = Math.max(0, letters - wide);
    const shift = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'text-indent']
      .map(name => Math.abs(px(name)))
      .reduce((sum, one) => sum + one, run);
    const left = box.left + scale * (px('left') - shift - beyond);
    const top = box.top + scale * (px('top') - shift - beyond);
    const right = left + scale * (most + 2 * shift);
    const bottom = top + scale * (tall + 2 * shift);
    return {
      box: { bottom, height: bottom - top, left, right, top, width: right - left },
      deep: edge + pixels,
      flat: fixed + own + group,
      points,
    };
  };
  const written = (style: CSSStyleDeclaration): number => {
    const { own, edge, group, pixels, fixed } = priceOf(looks(name => style.getPropertyValue(name)));
    return own + edge + group + pixels + fixed;
  };

  const moving = document.getAnimations?.() ?? [];
  if (over(moving.length, NAMED.animations)) return `more than ${NAMED.animations} animations at once`;
  const parts = new Map<Element, Set<string>>();
  const moments: Found[] = [];
  for (const rule of rules) {
    if (momentary(rule.selector)) moments.push(rule);
    for (const part of ['::before', '::after'])
      if (rule.selector.includes(part))
        for (const element of dressedBy(root, rule.selector))
          parts.set(element, (parts.get(element) ?? new Set()).add(part));
  }

  const steps = new Set<number>([0]);
  const scaled = new Map<Element, number>();
  const turnedBy = new Map<Element, number>();
  for (const { effect } of moving) {
    const target = (effect as KeyframeEffect | null)?.target;
    const keyframes = (effect as KeyframeEffect | null)?.getKeyframes() ?? [];
    const said = keyframes.map(frame => `${frame.transform ?? ''} ${frame.scale ?? ''}`);
    const over = [effect?.getTiming(), ...keyframes].some(one => shoots(one?.easing));
    const larger = Math.max(1, ...keyframes.map(frame => growth(name => String(frame[name] ?? '')))) * (over ? 2 : 1);
    const scales = keyframes.some(frame => frame.scale !== undefined) || /scale|skew|matrix/iu.test(said.join(' '));
    const moves =
      scales ||
      keyframes.some(({ transform, translate, rotate }) =>
        [transform, translate, rotate].some(set => set !== undefined),
      );
    const turns = keyframes.some(({ rotate }) => rotate !== undefined) || /rotate/iu.test(said.join(' '));
    for (const element of target ? [target, ...Array.from(target.querySelectorAll('*'))] : []) {
      moved.add(element);
      factors.set(element, (factors.get(element) ?? 1) * larger);
      if (moves) turnedBy.set(element, (turnedBy.get(element) ?? 0) + (turns ? 2 : 1));
      if (scales) scaled.set(element, (scaled.get(element) ?? 0) + (over ? 2 : 1));
    }
    // Just before the end: at the end itself the thing already stands where it stood without the animation.
    const { direction = 'normal', iterations = 1 } = effect?.getTiming() ?? {};
    for (const { computedOffset } of keyframes) {
      steps.add(Math.min(computedOffset, 0.999));
      // Backwards, the picture of 30% stands at 70%.
      if (direction.includes('reverse')) steps.add(Math.min(1 - computedOffset, 0.999));
    }
    // One that ends on the way, and what stays when it has ended.
    if (iterations < 1) steps.add(iterations * 0.999);
    if (Number.isFinite(iterations)) steps.add(iterations);
  }
  // Two that scale the same thing may hide each other at every step that is looked at, and meet on the screen.
  for (const [element, times] of scaled) if (times > 1) whole.add(element);
  // Two that move it, or one that turns it, bring it to places no step shows: what is around it is as large as the window.
  for (const [element, times] of turnedBy) if (times > 1) everywhere(element);
  if (over(steps.size * elements.length, NAMED.readings)) return 'too many steps of animations for so many elements';

  const width = Math.max(1, innerWidth);
  const height = Math.max(1, innerHeight);
  const worst = new Map<Element, Worst>();
  const boxes = new Map<Element, Sides>();
  /** Only then does anybody ask how much larger a thing is drawn than it is. */
  const scales = used.has('transform') || used.has('scale');
  const measure = (): void => {
    const looked = elements.map(element => getComputedStyle(element));
    /** Of every element, with all that is around it: one without a size of its own does not show it in its box. What is drawn
     * smaller counts in its own size: a pointer may bring it there. */
    const sizes = new Map<Element, number>();
    if (scales)
      elements.forEach((element, index) => {
        const { parentElement } = element;
        const own =
          parentElement?.namespaceURI === root.namespaceURI
            ? Math.max(1, scaleOf(looked[index] as CSSStyleDeclaration))
            : 1;
        sizes.set(element, own * (sizes.get(parentElement as Element) ?? 1));
      });
    if (used.has('transform') || used.has('rotate'))
      elements.forEach((element, index) => {
        if (leaning.has(element.parentElement as Element) || leans(looked[index] as CSSStyleDeclaration))
          leaning.add(element);
      });
    /** The same for the shapes of a drawing, which know it themselves. */
    const drawn = new Map<Element, { readonly size: number; readonly full: number }>();
    for (const element of elements) {
      const matrix = (element as SVGGraphicsElement).getScreenCTM?.();
      if (!matrix) continue;
      const size = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
      if (over(size, NAMED.drawnScale)) named ??= `a drawing scaled up more than ${NAMED.drawnScale} times`;
      const around = drawn.get(element.parentElement as Element);
      const own = around === undefined ? Math.max(1, size) : around.size > 0 ? Math.max(1, size / around.size) : 1_000;
      drawn.set(element, { full: (around?.full ?? 1) * own, size });
    }
    // From the last to the first, so everything inside an element is known before the element.
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      const element = elements[index] as Element;
      const price = now(element, looked[index] as CSSStyleDeclaration);
      const before = worst.get(element);
      const kept: Worst = before ?? {
        around: 0,
        edge: 0,
        fixed: 0,
        group: 0,
        layer: false,
        own: 0,
        parts: 0,
        partsDeep: 0,
        partsFlat: 0,
        pixels: 0,
        scale: 1,
        share: 0,
      };
      worst.set(element, kept);
      kept.own = Math.max(kept.own, price.own);
      kept.edge = Math.max(kept.edge, price.edge);
      kept.group = Math.max(kept.group, price.group);
      kept.layer ||=
        price.group + price.pixels > 0 || element.hasAttribute('clip-path') || element.hasAttribute('mask');
      kept.pixels = Math.max(kept.pixels, price.pixels);
      kept.fixed = Math.max(kept.fixed, price.fixed);
      // The boxes of all moments together: two things that pass each other are far apart at some other time.
      const inside = boxes.get(element);
      // A group is what is in it; asked for its box, Safari adds up everything below, again on every level.
      const box = element.localName === 'g' ? NOTHING : boxOf(element);
      const empty = box.width === 0 && box.height === 0;
      // Nothing of its own, nothing in it, and nothing painted around it.
      if (empty && inside === undefined && price.beyond === 0 && !parts.has(element)) continue;
      const parent = element.parentElement as Element;
      const { offsetWidth, offsetHeight } = element as HTMLElement;
      const around = sizes.get(element) ?? 1;
      const scale = Math.max(
        1,
        around,
        // Not every browser counts what is around the drawing.
        (drawn.get(element)?.full ?? 1) * Math.max(1, around),
        offsetWidth === undefined ? 1 : Math.max(box.width, box.height) / Math.max(offsetWidth, offsetHeight, 0.5),
      );
      kept.scale = Math.max(kept.scale, scale);
      let made = 0;
      let flat = 0;
      let deep = 0;
      const painted = empty && inside !== undefined && price.beyond === 0 ? [] : [widened(box, price.beyond * scale)];
      for (const part of parts.get(element) ?? []) {
        const found = partOf(element, looked[index] as CSSStyleDeclaration, part, scale);
        if (found === null) continue;
        made += found.points;
        flat += found.flat;
        deep += found.deep;
        if (found.box === null) everywhere(element);
        else painted.push(found.box);
      }
      kept.parts = Math.max(kept.parts, made);
      kept.partsFlat = Math.max(kept.partsFlat, flat);
      kept.partsDeep = Math.max(kept.partsDeep, deep);
      const all = painted.reduce<Sides>(
        ([left, top, right, bottom], one) => [
          Math.min(left, one.left),
          Math.min(top, one.top),
          Math.max(right, one.right),
          Math.max(bottom, one.bottom),
        ],
        inside ?? [box.left, box.top, box.right, box.bottom],
      );
      boxes.set(element, all);
      const [left, top, right, bottom] = boxes.get(parent) ?? all;
      boxes.set(parent, [
        Math.min(left, all[0]),
        Math.min(top, all[1]),
        Math.max(right, all[2]),
        Math.max(bottom, all[3]),
      ]);
      const beyond = 2 * price.beyond * scale;
      const share = (wide: number, high: number): number =>
        Math.min(1, (wide + beyond) / width) * Math.min(1, (high + beyond) / height);
      kept.share = Math.max(kept.share, share(box.width, box.height));
      kept.around = Math.max(
        kept.around,
        Math.min(1, (all[2] - all[0]) / width) * Math.min(1, (all[3] - all[1]) / height),
      );
    }
  };
  const clocks = moving.map(one => one.currentTime);
  if (moving.length === 0) measure();
  else
    for (const step of steps) {
      moving.forEach(one => {
        const { delay = 0, duration = 0 } = one.effect?.getTiming() ?? {};
        one.currentTime = delay + step * (typeof duration === 'number' ? duration : 0);
      });
      measure();
    }
  moving.forEach((one, index) => {
    if (clocks[index] !== null && clocks[index] !== undefined) one.currentTime = clocks[index];
  });

  let total = moving.length * 0.5;
  for (const [element, { own, edge, group, pixels, fixed, parts: made, share, around, scale }] of worst) {
    if (own + edge + group + pixels + made === 0 || (share + around + made === 0 && !whole.has(element))) continue;
    // Even the smallest thing costs something: a thousand of them are thirty points.
    const box = whole.has(element) ? 1 : Math.max(0.01, share);
    const wide = whole.has(element) || loose.has(element) ? 1 : Math.max(0.01, around);
    const larger = enlarged(whole.has(element) ? scale * (factors.get(element) ?? 1) : scale);
    // What moves is painted for every picture.
    total +=
      made + (fixed + (own + edge * larger) * box + (group + pixels * larger) * wide) * (moved.has(element) ? 4 : 1);
  }

  const layers = new Map<Element, number>();
  for (const element of elements) {
    const level = (layers.get(element.parentElement as Element) ?? 0) + (worst.get(element)?.layer === true ? 1 : 0);
    layers.set(element, level);
    if (over(level, NAMED.layersInLayers))
      return `more than ${NAMED.layersInLayers} elements with an opacity, a filter, a clip or a mask in one another`;
  }

  // The answer is only whether it fits: once it does not, nothing more is read.
  const full = NAMED.weight;
  /** Of every element, how many are in it, itself too. */
  const inside = new Map<Element, number>();
  for (const element of [...elements].reverse()) {
    const many = (inside.get(element) ?? 0) + 1;
    inside.set(element, many);
    inside.set(element.parentElement as Element, (inside.get(element.parentElement as Element) ?? 0) + many);
  }
  let left: number = NAMED.pointed;
  const spend = (looked: number): boolean => {
    left -= looked;
    if (!(left >= 0)) named ??= 'rules with :hover, :active or :focus for too many elements';
    return left >= 0;
  };
  // A thing may grow by every rule for a moment at once, and shoot over.
  const grows = moments.some(({ style }) => /scale/iu.test(style.transform))
    ? moments.reduce((all, { style }) => all * growthOf(style), 1) * 2
    : 1;
  /** How many of these stand in one another, down to this one. */
  const within = (element: Element, among: ReadonlySet<Element>): number => {
    let [many, steps] = [0, 0];
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      steps += 1;
      if (among.has(at)) many += 1;
    }
    spend(steps);
    return many;
  };
  /** An element and its parts, as large as the window; `times` that grow stand in one another. */
  const atMost = (element: Element, times: number): number => {
    const found = worst.get(element) as Worst;
    const larger = enlarged(grows ** times * found.scale * (factors.get(element) ?? 1));
    const flat = found.own + found.group + found.fixed + found.partsFlat;
    return (flat + (found.edge + found.pixels + found.partsDeep) * larger) * (moved.has(element) ? 4 : 1);
  };
  for (const { style, selector } of moments) {
    const each = written(style);
    const still = Array.from(style).every(name => CALM.test(name.replace('-webkit-', '')));
    // All parts of a list can stand at one moment, when the boxes the pointer is over stand in one another.
    for (const part of split(selector, ',') ?? [selector]) {
      let most = 0;
      for (const group of groupsOf(root, part.trim(), inside, spend)) {
        if (named !== null || over(total + most, full)) return named ?? heavy;
        let points = each * group.length;
        // It may make them, and what is in them, as large as the window.
        const larger = new Set<Element>();
        if (!still)
          for (const match of group) {
            if (larger.has(match)) continue;
            if (!spend(inside.get(match) ?? 1)) return named;
            for (const element of [match, ...Array.from(match.querySelectorAll('*'))]) larger.add(element);
          }
        const among = new Set(group);
        const times = still ? 0 : Math.max(0, ...group.map(match => within(match, among)));
        for (const element of larger) points += atMost(element, times);
        // And everything around them is painted as large as they become.
        if (!still) {
          const around = new Set<Element>();
          for (const match of group)
            for (let at: Element | null = match; at !== null && !around.has(at); at = at.parentElement) around.add(at);
          if (!spend(around.size)) return named;
          for (const element of around) {
            const found = larger.has(element) ? undefined : worst.get(element);
            if (found !== undefined) points += found.group + found.pixels * enlarged(found.scale);
          }
        }
        most = Math.max(most, points);
      }
      total += most;
    }
  }
  return named ?? (over(total, full) ? heavy : null);
};

/**
 * WHAT A DRAWING MAY COST. In Safari and Firefox the sealed frame shares its process with the app, so a drawing can hold the app
 * although the face's code is in a Worker, and nothing can end a picture while it is painted. So every drawing is asked twice before
 * its first picture: `beforeLayout` counts what makes the LAYOUT endless (grids in grids, words put in by rules, selectors), and `weigh`
 * lays it out, which paints nothing, and multiplies the size of every element by what its look costs.
 *
 * MEASURED, not guessed, in Safari on a Mac (`tests/face-proof/cost.ts`): a point is a millisecond there for one element as large as
 * the window. A plain colour costs 3, a gradient 13, a blur more the wider it is, words almost nothing.
 *
 * WHERE THINGS STAND DOES NOT COUNT, only how large they are: no way of scrolling or moving brings more onto the screen than was
 * counted. What is not on the screen yet (`:hover`, `::before`) is counted as if it were as large as the window.
 */
import { FACE_LIMITS } from '../../src/fy-render/bounds.ts';

type Look = (name: string) => string;
interface Price {
  /** Points for its own box, for the box around everything in it, and how far its look reaches beyond. */
  own: number;
  group: number;
  /** Of these, what the browser computes pixel by pixel: it grows with the square of what the thing is scaled up by. */
  pixels: number;
  /** For each one, however small. */
  fixed: number;
  beyond: number;
}

const set = (value: string): boolean => !/^(?:|none|normal|auto|0px|1)$/u.test(value);
const seen = (colour: string): boolean => !/^(?:|transparent|rgba\(\d+, \d+, \d+, 0\))$/u.test(colour);
const count = (value: string, what: RegExp): number => Math.max(1, value.match(what)?.length ?? 0);
/** All lengths of a value together, in pixels. One that cannot be read here (`var()`, `em`) counts as a wide one. */
const reach = (value: string): number => {
  const lengths = Array.from(value.matchAll(/(-?[\d.]+)px/gu), ([, length]) => Math.abs(Number(length)));
  return lengths.length === 0 || value.includes('var(') ? 100 : lengths.reduce((sum, length) => sum + length, 0);
};

const priceOf = (look: Look): Price => {
  const price: Price = { beyond: 0, fixed: 0, group: 0, own: 0, pixels: 0 };
  if (seen(look('background-color')) || set(look('border-top-style')) || set(look('outline-style'))) price.own += 3;
  if (Number.parseFloat(look('font-size')) > 80) price.own += 3;
  for (const name of ['background-image', 'border-image-source'])
    if (set(look(name))) price.own += 15 * count(look(name), /gradient\(|var\(/gu);
  for (const name of ['box-shadow', 'text-shadow'])
    if (set(look(name))) {
      price.pixels += 6 * count(look(name), /(?:rgba?|color|lab|lch|oklab|oklch)\(|var\(/gu);
      price.beyond += 3 * reach(look(name));
    }
  const filter = look('filter');
  if (set(filter)) {
    const wide = /blur|drop-shadow|var\(/u.test(filter) ? reach(filter) : 0;
    price.fixed += 1.5 * count(filter, /\(/gu);
    price.pixels += 15 * count(filter, /\(/gu) + 1.5 * wide;
    price.beyond += 3 * wide;
  }
  if (set(look('opacity'))) price.group += 11;
  if (set(look('backdrop-filter'))) price.group += 45;
  if (set(look('clip-path'))) price.group += 3;
  return price;
};

const SHAPES = 'path, circle, ellipse, rect, line, polyline, polygon, text, tspan';
const PICTURES = 'img, canvas, progress, button';

/** What a drawing of an SVG costs beyond its look: its dashes, and what its clip or mask is made of, painted again for each user. */
const shapePrice = (inside: ReadonlyMap<string, number>, element: Element): number => {
  let points = element.matches(SHAPES) ? 3 : 0;
  for (const name of ['clip-path', 'mask']) {
    const id = element.getAttribute(name)?.slice('url(#'.length, -1);
    if (id !== undefined) points += (name === 'mask' ? 15 : 0) + 3 * (inside.get(id) ?? 0);
  }
  const dashes = getComputedStyle(element).getPropertyValue('stroke-dasharray');
  if (set(dashes) && 'getTotalLength' in element) {
    const pattern = Array.from(dashes.matchAll(/[\d.]+/gu), ([length]) => Number(length)).reduce(
      (sum, one) => sum + one,
      0,
    );
    const length = Number(element.getAttribute('pathLength')) || (element as SVGGeometryElement).getTotalLength();
    if (pattern > 0) points += length / pattern / 100;
  }
  return points;
};

/** What a rule may ask by without its answer changing while the drawing stands. */
const STEADY =
  /^:(?:not|is|where|has|root|empty|(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type))$/u;

/** Does this selector speak of what is not in the laid out drawing: a moment, or a part that is no element? */
export const unsteady = (selector: string): boolean =>
  Array.from(selector.matchAll(/::?[\w-]+/gu), ([name]) => name).some(name => !STEADY.test(name));

/** A selector that finds at least every element the given one can dress: only the tag, classes and id of its last word stay. */
export const widest = (selector: string): string => {
  if (/["'\\&|]/u.test(selector)) return '*';
  let bare = selector;
  for (let before = ''; before !== bare; ) {
    before = bare;
    bare = bare.replace(/\([^()]*\)|\[[^[\]]*\]/gu, '');
  }
  return bare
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

const LAST_PART = /::(?:before|after)$/u;
const POINTED = /:(?:hover|active|focus|focus-visible)(?![\w-])/u;

/**
 * What a rule may dress at ONE moment, as groups of which only one stands at a time: one pointer is over one element and what is around
 * it, never over sixty cards at once. A selector this does not read is one group of everything it could ever mean.
 */
const groupsOf = (root: ParentNode, selector: string): Element[][] => {
  const every = (): Element[][] => [Array.from(root.querySelectorAll(widest(selector)))];
  if (/[("'\\&|[]/u.test(selector)) return every();
  const groups: Element[][] = [];
  for (const part of selector.split(',')) {
    const [before = '', after, more] = part.trim().split(POINTED);
    if (after === undefined || more !== undefined || unsteady(before) || unsteady(after.replace(LAST_PART, '')))
      return every();
    const pointed = new Set(root.querySelectorAll(widest(before)));
    const below = after.replace(LAST_PART, '').trim();
    for (const one of pointed) {
      if (below !== '') {
        groups.push(
          Array.from((/^[+~]/u.test(below) ? one.parentElement : one)?.querySelectorAll(widest(below)) ?? []),
        );
        continue;
      }
      const around: Element[] = [];
      for (let at: Element | null = one; at !== null; at = at.parentElement) if (pointed.has(at)) around.push(at);
      groups.push(around);
    }
  }
  return groups;
};

interface Rules {
  readonly cssRules?: CSSRuleList;
}
interface Found {
  readonly style: CSSStyleDeclaration;
  readonly selector: string;
  /** Rules in one another; and whether a container's size decides about it, which may change in the middle of an animation. */
  readonly depth: number;
  readonly sized: boolean;
}

const rulesOf = (owner: Rules, above = '', depth = 0, sized = false): Found[] =>
  Array.from(owner.cssRules ?? []).flatMap(rule => {
    const { selectorText = '', style } = rule as CSSStyleRule;
    const kind = rule.constructor.name;
    if (kind === 'CSSKeyframesRule') return [];
    const selector = above === '' ? selectorText : `${above} & ${selectorText}`;
    const inside = sized || kind === 'CSSContainerRule';
    const own = style === undefined || selector === '' ? [] : [{ depth, selector, sized: inside, style }];
    return [...own, ...rulesOf(rule as unknown as Rules, selector, depth + 1, inside)];
  });

const keyframesOf = (owner: Rules): CSSStyleDeclaration[] =>
  Array.from(owner.cssRules ?? []).flatMap(rule =>
    rule.constructor.name === 'CSSKeyframesRule'
      ? Array.from((rule as CSSKeyframesRule).cssRules, frame => (frame as CSSKeyframeRule).style)
      : keyframesOf(rule as unknown as Rules),
  );

/** What one block of declarations asks for, with every name (`var(--a)`) unfolded. */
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
const REPEATS = /repeat\(([^,()]*(?:\([^()]*\))?[^,()]*),((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/giu;
const PIXELS: Readonly<Record<string, number>> = { ch: 8, em: 16, px: 1, rem: 16 };
/** A column that is at least twenty pixels wide in every reading. What cannot be read is narrow. */
const isNarrow = (columns: string): boolean => {
  const lengths = Array.from(columns.matchAll(/([\d.]+)(px|rem|em|ch)\b/giu), ([, many, unit = '']) => {
    return Number(many) * (PIXELS[unit.toLowerCase()] ?? 0);
  });
  const others = columns.replaceAll('100%', '').replaceAll(/[\d.]+fr\b/giu, '');
  return lengths.length === 0 || Math.min(...lengths) < 20 || /%|var\(|calc\(|(?<![\w.])0(?![\w.])/iu.test(others);
};

/** The rows and columns written in a value, each `repeat(4, 1fr 2fr)` as many times as it says. How often a name says is not known. */
const tracksOf = (value: string): number => {
  const words = (text: string): number => text.split(/[\s/]+/u).filter(word => word !== '').length;
  let tracks = 0;
  const rest = value.replaceAll(REPEATS, (_all, many: string, columns: string) => {
    const times = many.trim();
    if (!/^auto-/iu.test(times)) tracks += (/^\d+$/u.test(times) ? Number(times) : Number.POSITIVE_INFINITY) * words(columns);
    return ' ';
  });
  return tracks + words(rest);
};

/**
 * A name counts for the longest thing that stands behind it in any block, and one that leads back to itself has no end.
 */
export const askedBy = (blocks: readonly string[]): Asked[] => {
  const names = new Map<string, string[]>();
  const all = blocks.map(block =>
    block.split(';').map(declaration => {
      const at = declaration.indexOf(':');
      const name = declaration.slice(0, at).trim();
      const value = declaration.slice(at + 1).trim();
      if (name.startsWith('--')) names.set(name, (names.get(name) ?? []).concat(value));
      return { name, value };
    }),
  );
  interface Unfolded {
    readonly colours: number;
    readonly words: number;
    readonly gradient: boolean;
    readonly fills: boolean;
    readonly narrow: boolean;
  }
  const known = new Map<string, Unfolded>();
  const unfold = (value: string): Unfolded => {
    // The commas inside a colour are its own: what is left stands between colours.
    const text = value.replaceAll(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/giu, 'x');
    const auto = Array.from(text.matchAll(FILLS), ([, columns = '']) => columns);
    const behind = Array.from(text.matchAll(/var\(\s*(--[^\s,)]+)/giu), ([, name = '']) => lookUp(name));
    return {
      // The name itself stood for one already.
      colours: behind.reduce((sum, one) => sum + Math.max(0, one.colours - 1), text.split(',').length),
      fills: /auto-fi(?:ll|t)/iu.test(text) || behind.some(one => one.fills),
      gradient: /gradient\(/iu.test(text) || behind.some(one => one.gradient),
      narrow: auto.some(isNarrow) || (auto.length === 0 && /auto-fi(?:ll|t)/iu.test(text)) || behind.some(one => one.narrow),
      words: Math.max(
        tracksOf(text),
        // `grid-row: 900` makes nine hundred rows.
        ...Array.from(text.matchAll(/(?<![\w.])\d+(?![\w.%])/gu), ([line]) => Number(line)),
        behind.reduce((sum, one) => sum + one.words, 0),
      ),
    };
  };
  const lookUp = (name: string): Unfolded => {
    const before = known.get(name);
    if (before !== undefined) return before;
    const endless = Number.POSITIVE_INFINITY;
    known.set(name, { colours: endless, fills: false, gradient: false, narrow: false, words: endless });
    const every = (names.get(name) ?? []).map(unfold);
    const found = {
      colours: Math.max(0, ...every.map(({ colours }) => colours)),
      fills: every.some(({ fills }) => fills),
      gradient: every.some(({ gradient }) => gradient),
      narrow: every.some(({ narrow }) => narrow),
      words: Math.max(0, ...every.map(({ words }) => words)),
    };
    known.set(name, found);
    return found;
  };
  return all.map(block => {
    const sum = { colours: 0, fills: false, narrow: false, tracks: 0 };
    for (const { name, value } of block) {
      const grid = /^(?:-webkit-)?(?:grid(?:-|$)|column-count|columns)/u.test(name);
      if (!grid && !/gradient\(|var\(/iu.test(value)) continue;
      const { colours, fills, gradient, narrow, words } = unfold(value);
      if (gradient) sum.colours += colours;
      if (!grid) continue;
      sum.tracks += words;
      sum.fills ||= fills;
      sum.narrow ||= narrow;
    }
    return sum;
  });
};

/** Asked BEFORE anything is laid out. The sentence why not, or null. */
export const beforeLayout = (drawing: Element, sheet: Rules): string | null => {
  const elements = Array.from(drawing.querySelectorAll('*'));
  const rules = rulesOf(sheet);
  if (rules.some(({ depth }) => depth > FACE_LIMITS.cost.rulesInRules))
    return `rules more than ${FACE_LIMITS.cost.rulesInRules} deep in one another`;
  // `:has()` looks at everything below for everything above.
  const questions = rules.reduce((sum, { selector }) => sum + 1 + 30 * (selector.match(/:has\(/gu)?.length ?? 0), 0);
  if (questions * elements.length > FACE_LIMITS.cost.questions) return 'too many rules for so many elements';

  const grids = new Set<Element>(drawing.querySelectorAll('table'));
  const flexes = new Set<Element>();
  const most = FACE_LIMITS.cost;
  let words = 0;
  let made = elements.length;
  const blocks: string[] = [];
  const wearers: number[] = [];
  const ask = (style: CSSStyleDeclaration, dressed: () => readonly Element[]): void => {
    blocks.push(style.cssText);
    wearers.push(dressed().length);
    const layout = ['display', 'columns', 'column-count', 'column-width']
      .map(name => style.getPropertyValue(name))
      .join(' ');
    // A shorthand or a value behind `var()` can be any of them.
    const hidden = /(?:^|[ ;])(?:display|columns|column-[a-z]+)\s*:[^;]*var\(/u.test(style.cssText);
    if (hidden || /grid|table|ruby|\d/u.test(layout)) for (const element of dressed()) grids.add(element);
    else if (/flex|box/u.test(layout)) for (const element of dressed()) flexes.add(element);
    if (/content|list-style|quotes|--/u.test(style.cssText)) words += style.cssText.length * dressed().length;
  };
  for (const element of elements) {
    const { style } = element as HTMLElement;
    if (style.length > 0) ask(style, () => [element]);
  }
  for (const { selector } of rules)
    if (/::(?:before|after)/u.test(selector)) made += drawing.querySelectorAll(widest(selector)).length;
  if (made > FACE_LIMITS.drawingElements)
    return `more than ${FACE_LIMITS.drawingElements} elements: what ::before and ::after make counts too`;
  for (const { style, selector } of rules) ask(style, () => Array.from(drawing.querySelectorAll(widest(selector))));
  for (const style of keyframesOf(sheet)) ask(style, () => elements);
  if (words > FACE_LIMITS.cost.cssWords) return 'the rules put too many words into the drawing';
  const gradients = new Map(
    Array.from(drawing.querySelectorAll('linearGradient, radialGradient'), one => [one.id, one.children.length] as const),
  );
  const stops = Array.from(drawing.querySelectorAll('[fill^="url("], [stroke^="url("]'), shape =>
    ['fill', 'stroke'].reduce(
      (sum, name) => sum + (gradients.get(shape.getAttribute(name)?.slice('url(#'.length, -1) ?? '') ?? 0),
      0,
    ),
  );
  const asked = askedBy(blocks);
  const colours = [...asked.map(one => one.colours), ...stops];
  if (Math.max(0, ...colours) > most.colours) return `more than ${most.colours} colours in the gradients of one element`;
  const together = (each: (one: Asked) => number): number =>
    asked.reduce((sum, one, index) => sum + each(one) * (wearers[index] ?? 1), 0);
  if (together(one => one.colours) + stops.reduce((sum, many) => sum + many, 0) > most.coloursTogether)
    return `more than ${most.coloursTogether} gradient colours in the whole drawing`;
  if (asked.some(one => one.narrow))
    return 'repeat(auto-fill, ...) needs columns of at least 20px, as in repeat(auto-fill, minmax(160px, 1fr))';
  if (together(one => Number(one.fills)) > most.fillingGrids)
    return `more than ${most.fillingGrids} grids with auto-fill or auto-fit`;
  if (asked.some(one => one.tracks > most.tracks)) return `a grid of more than ${most.tracks} rows and columns`;
  if (together(one => one.tracks) > most.tracksTogether)
    return `more than ${most.tracksTogether} grid rows and columns in the whole drawing`;
  const spans = Array.from(drawing.querySelectorAll('[colspan], [rowspan]'), cell =>
    ['colspan', 'rowspan'].reduce((area, name) => area * (Number(cell.getAttribute(name)) || 1), 1),
  );
  if (spans.reduce((sum, area) => sum + area, 0) > most.spans) return 'table cells that reach over too many rows and columns';

  const deepest = (kind: ReadonlySet<Element>): number => {
    const levels = new Map<Element, number>();
    let most = 0;
    // In the order of the document, so the parent is known already.
    for (const element of elements) {
      const level = (levels.get(element.parentElement as Element) ?? 0) + (kind.has(element) ? 1 : 0);
      levels.set(element, level);
      most = Math.max(most, level);
    }
    return most;
  };
  if (deepest(new Set(drawing.querySelectorAll('[clip-path^="url("], [mask^="url("]'))) > most.clipsInClips)
    return `more than ${most.clipsInClips} clips or masks in one another`;
  if (deepest(grids) > FACE_LIMITS.cost.gridsInGrids)
    return `more than ${FACE_LIMITS.cost.gridsInGrids} grids or tables in one another`;
  if (deepest(flexes) > FACE_LIMITS.cost.flexInFlex)
    return `more than ${FACE_LIMITS.cost.flexInFlex} flex boxes in one another`;
  return null;
};

/** A thing scaled up by this much costs so many times more to blur; a card that grows a little under the pointer costs the same. */
const enlarged = (scale: number): number => (scale > 1.5 ? scale * scale : 1);
/** How much a rule may scale up what it dresses. What cannot be read here counts as ten times. */
const growth = (style: CSSStyleDeclaration): number => {
  const said = ['transform', 'scale', 'zoom'].map(name => style.getPropertyValue(name));
  if (
    /(?:transform|scale|zoom)[^;]*var\(/u.test(style.cssText) ||
    /matrix|perspective|translatez|translate3d|rotate[xy3]/iu.test(said[0] ?? '')
  )
    return 10;
  const scales = Array.from((said[0] ?? '').matchAll(/scale\w*\(([^)]*)\)/giu), ([, numbers = '']) => numbers);
  const factor = (numbers: string): number =>
    Math.max(
      1,
      ...Array.from(
        numbers.matchAll(/([\d.]+)(%?)/gu),
        ([, one, percent]) => Number(one) / (percent === '%' ? 100 : 1),
      ),
    );
  return [...scales, said[1] ?? '', said[2] ?? ''].map(factor).reduce((all, one) => all * one, 1);
};

/** A change of these alone never makes anything larger. */
const CALM =
  /^(?:color|background-color|opacity|fill|stroke|cursor|text-decoration.*|border-.*-color|outline-color|box-shadow|text-shadow)$/u;
/** An animation that shoots beyond its ends can be larger between them than at any step. */
const shoots = (easing = ''): boolean =>
  easing.includes('linear(') ||
  Array.from(easing.matchAll(/cubic-bezier\(([^)]*)\)/gu)).some(([, numbers = '']) => {
    const [, first = 0, , second = 0] = numbers.split(',').map(Number);
    return Math.min(first, second) < 0 || Math.max(first, second) > 1;
  });

const NOTHING = { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 } as const;

/** The heaviest moment of the drawing that stands in `root` now, in points. Reads the layout and paints nothing. */
export const weigh = (root: HTMLElement, sheet: Rules): number => {
  const elements = Array.from(root.querySelectorAll('*'));
  const rules = rulesOf(sheet);
  const frames = keyframesOf(sheet);
  // Most drawings use few of the costly names: only those are read, from every element.
  const used = new Set<string>();
  for (const style of [
    ...rules.map(rule => rule.style),
    ...frames,
    ...elements.map(element => (element as HTMLElement).style),
  ])
    for (const name of Array.from(style)) used.add(name.replace(/^-webkit-/u, ''));
  const looks =
    (read: Look): Look =>
    name =>
      used.has(name)
        ? ([read(name), read(`-webkit-${name}`)].find(value => value !== '' && value !== 'none') ?? '')
        : '';
  /** Of every clip and mask, how many shapes are in it. */
  const contents = new Map(
    Array.from(root.querySelectorAll('clipPath, mask'), one => [one.id, one.querySelectorAll('*').length] as const),
  );
  const now = (element: Element): Price => {
    const computed = getComputedStyle(element);
    const price = priceOf(looks(name => computed.getPropertyValue(name)));
    if (element.namespaceURI !== root.namespaceURI) price.own += shapePrice(contents, element);
    else if (element.matches(PICTURES)) price.own += 3;
    return price;
  };
  const whole = new Set<Element>();
  const moved = new Set<Element>();
  const prices = new Map<Element, Price>();
  const known = (element: Element): Price => {
    const price = prices.get(element) ?? now(element);
    prices.set(element, price);
    return price;
  };
  /** `::before` and `::after` have no box to ask for: their width and height as computed, or the box they stand in. */
  const partPoints = (element: Element, part: string, scale: number): number => {
    const computed = getComputedStyle(element, part);
    if (/^(?:none|normal|)$/u.test(computed.content)) return 0;
    const { own, group, pixels, fixed, beyond } = priceOf(looks(name => computed.getPropertyValue(name)));
    if (own + group + pixels + fixed === 0) return 0;
    const px = (...names: string[]): number =>
      names.reduce((sum, name) => sum + (Number.parseFloat(computed.getPropertyValue(name)) || 0), 0);
    const box = element.getBoundingClientRect();
    const wide = computed.width.endsWith('px')
      ? px('width', 'padding-left', 'padding-right', 'border-left-width', 'border-right-width')
      : Math.max(box.width, px('padding-left', 'padding-right'));
    const high = computed.height.endsWith('px')
      ? px('height', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width')
      : Math.max(box.height, 2 * px('font-size') + px('padding-top', 'padding-bottom'));
    const larger = enlarged(scale * growth(computed));
    const turned = computed.transform !== 'none' || (computed.scale ?? 'none') !== 'none' || whole.has(element);
    const share =
      Math.min(1, (scale * (wide + 2 * beyond)) / innerWidth) *
      Math.min(1, (scale * (high + 2 * beyond)) / innerHeight);
    return (
      (fixed + (own + group + pixels * larger) * (turned ? 1 : Math.max(0.01, share))) * (moved.has(element) ? 4 : 1)
    );
  };
  const written = (style: CSSStyleDeclaration): number => {
    const { own, group, pixels, fixed } = priceOf(
      looks(name => style.getPropertyValue(name) || (Array.from(style).includes(name) ? 'var()' : '')),
    );
    return own + group + pixels + fixed;
  };

  const moving = document.getAnimations?.() ?? [];
  if (moving.length > FACE_LIMITS.cost.animations) return Number.POSITIVE_INFINITY;
  // The answer is only whether it fits: once it does not, nothing more is read.
  const full = FACE_LIMITS.cost.weight;
  let above = 0;
  let grows = 1;
  for (const { style, selector, sized } of rules) if (unsteady(selector) || sized) grows *= growth(style);
  const parts = new Map<Element, Set<string>>();
  for (const { style, selector, sized } of rules) {
    const steady =
      !unsteady(selector.replace(/::(?:before|after)(?=\s*(?:,|$))/gu, '')) && !(sized && moving.length > 0);
    if (steady) {
      // These parts can be read where they stand.
      for (const part of ['::before', '::after'])
        if (selector.includes(part))
          for (const element of Array.from(root.querySelectorAll(widest(selector))))
            parts.set(element, (parts.get(element) ?? new Set()).add(part));
      continue;
    }
    const each = written(style) + (used.has('animation-name') ? Math.max(0, ...frames.map(written)) : 0);
    const calm = selector.includes('::') || Array.from(style).every(name => CALM.test(name));
    const groups = sized ? [Array.from(root.querySelectorAll(widest(selector)))] : groupsOf(root, selector);
    let most = 0;
    for (const group of groups) {
      if (above + most > full) return above + most;
      let points = each * group.length;
      // It may make them, and what is in them, as large as the window.
      if (!calm)
        for (const element of new Set(group.flatMap(match => [match, ...Array.from(match.querySelectorAll('*'))]))) {
          const { own, group, pixels, fixed } = known(element);
          points += own + group + fixed + pixels * enlarged(grows);
        }
      most = Math.max(most, points);
    }
    above += most;
  }

  const steps = new Set<number>([0]);
  for (const { effect } of moving) {
    const target = (effect as KeyframeEffect | null)?.target;
    const keyframes = (effect as KeyframeEffect | null)?.getKeyframes() ?? [];
    const under = target ? [target, ...Array.from(target.querySelectorAll('*'))] : [];
    for (const element of under) moved.add(element);
    if ([effect?.getTiming(), ...keyframes].some(one => shoots(one?.easing)))
      for (const element of under) whole.add(element);
    // Just before the end: at the end itself the thing already stands where it stood without the animation.
    for (const { computedOffset } of keyframes) steps.add(Math.min(computedOffset, 0.999));
  }
  if (steps.size * elements.length > FACE_LIMITS.cost.readings) return Number.POSITIVE_INFINITY;

  const width = Math.max(1, innerWidth);
  const height = Math.max(1, innerHeight);
  const heaviest = new Map<Element, number>();
  let total = above + moving.length * 0.5;
  const measure = (): void => {
    const around = new Map<Element, readonly [number, number, number, number]>();
    const scales = new Map<Element, number>();
    // From the last to the first, so everything inside an element is known before the element.
    for (let index = elements.length - 1; index >= 0 && total <= full; index -= 1) {
      const element = elements[index] as Element;
      const inside = around.get(element);
      // A group is what is in it; asked for its box, Safari adds up everything below, again on every level.
      const box = element.localName === 'g' ? NOTHING : element.getBoundingClientRect();
      const empty = box.width === 0 && box.height === 0;
      if (empty && inside === undefined) continue;
      const all = empty
        ? (inside as readonly [number, number, number, number])
        : ([
            Math.min(box.left, inside?.[0] ?? box.left),
            Math.min(box.top, inside?.[1] ?? box.top),
            Math.max(box.right, inside?.[2] ?? box.right),
            Math.max(box.bottom, inside?.[3] ?? box.bottom),
          ] as const);
      const parent = element.parentElement as Element;
      const { offsetWidth, offsetHeight } = element as HTMLElement;
      const turned = (element as SVGGraphicsElement).getScreenCTM?.();
      const scale = Math.max(
        1,
        scales.get(element) ?? 1,
        turned ? Math.hypot(turned.a, turned.b) : 1,
        offsetWidth === undefined ? 1 : Math.max(box.width, box.height) / Math.max(offsetWidth, offsetHeight, 0.5),
      );
      // An element without a size of its own shows how it is scaled only in what is in it.
      if (!((parent as HTMLElement).offsetWidth > 0)) scales.set(parent, Math.max(scales.get(parent) ?? 1, scale));
      const [left, top, right, bottom] = around.get(parent) ?? all;
      around.set(parent, [
        Math.min(left, all[0]),
        Math.min(top, all[1]),
        Math.max(right, all[2]),
        Math.max(bottom, all[3]),
      ]);
      const price = now(element);
      const partly = Array.from(parts.get(element) ?? []).reduce(
        (sum, part) => sum + partPoints(element, part, scale),
        0,
      );
      if (price.own + price.group + price.pixels + partly === 0) continue;
      const beyond = 2 * price.beyond * scale;
      // An overshoot of an animation scales by nobody knows how much.
      const larger = whole.has(element) ? 1_000 : enlarged(scale);
      const share = (wide: number, high: number): number =>
        whole.has(element)
          ? 1
          : // Even the smallest thing costs something: a thousand of them are thirty points.
            Math.max(0.01, Math.min(1, (wide + beyond) / width) * Math.min(1, (high + beyond) / height));
      const points =
        partly +
        (price.fixed +
          price.own * share(box.width, box.height) +
          (price.group + price.pixels * larger) * share(all[2] - all[0], all[3] - all[1])) *
          // What moves is painted for every picture.
          (moved.has(element) ? 4 : 1);
      const before = heaviest.get(element) ?? 0;
      if (points <= before) continue;
      heaviest.set(element, points);
      total += points - before;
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
  return total;
};

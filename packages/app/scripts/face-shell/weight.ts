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
import { FACE_LIMITS } from './protocol.ts';

type Look = (name: string) => string;
interface Price {
  /** Points for its own box, for the box around everything in it, and how far its look reaches beyond. */
  own: number;
  group: number;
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
  const price: Price = { beyond: 0, group: 0, own: 0 };
  if (seen(look('background-color')) || set(look('border-top-style')) || set(look('outline-style'))) price.own += 3;
  if (Number.parseFloat(look('font-size')) > 80) price.own += 3;
  for (const name of ['background-image', 'border-image-source'])
    if (set(look(name))) price.own += 15 * count(look(name), /gradient\(|var\(/gu);
  for (const name of ['box-shadow', 'text-shadow'])
    if (set(look(name))) {
      price.own += 6 * count(look(name), /(?:rgba?|color|lab|lch|oklab|oklch)\(|var\(/gu);
      price.beyond += 3 * reach(look(name));
    }
  const filter = look('filter');
  if (set(filter)) {
    const wide = /blur|drop-shadow|var\(/u.test(filter) ? reach(filter) : 0;
    price.group += 15 * count(filter, /\(/gu) + 1.5 * wide;
    price.beyond += 3 * wide;
  }
  if (set(look('opacity'))) price.group += 11;
  if (set(look('backdrop-filter'))) price.group += 45;
  if (set(look('mix-blend-mode'))) price.group += 6;
  if (set(look('mask-image'))) price.group += 15 * count(look('mask-image'), /gradient\(|var\(/gu);
  if (set(look('clip-path'))) price.group += 3;
  if (set(look('will-change')) || set(look('perspective')) || look('transform').startsWith('matrix3d'))
    price.group += 5;
  return price;
};

const SHAPES = 'path, circle, ellipse, rect, line, polyline, polygon, text, tspan';
const PICTURES = 'img, canvas, progress, button';

/** What a drawing of an SVG costs beyond its look: its dashes, and what its clip or mask is made of, painted again for each user. */
const shapePrice = (root: ParentNode, element: Element): number => {
  let points = element.matches(SHAPES) ? 3 : 0;
  for (const name of ['clip-path', 'mask']) {
    const id = element.getAttribute(name)?.slice('url(#'.length, -1);
    if (id !== undefined)
      points +=
        (name === 'mask' ? 15 : 0) +
        3 * (root.querySelector(`[id="${CSS.escape(id)}"]`)?.querySelectorAll('*').length ?? 0);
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

/** Asked BEFORE anything is laid out. The sentence why not, or null. */
export const beforeLayout = (drawing: Element, sheet: Rules): string | null => {
  const elements = Array.from(drawing.querySelectorAll('*'));
  const rules = rulesOf(sheet);
  if (rules.some(({ depth }) => depth > FACE_LIMITS.rulesInRules))
    return `rules more than ${FACE_LIMITS.rulesInRules} deep in one another`;
  // `:has()` looks at everything below for everything above.
  const questions = rules.reduce((sum, { selector }) => sum + 1 + 30 * (selector.match(/:has\(/gu)?.length ?? 0), 0);
  if (questions * elements.length > FACE_LIMITS.questions) return 'too many rules for so many elements';

  const grids = new Set<Element>(drawing.querySelectorAll('table'));
  const flexes = new Set<Element>();
  let words = 0;
  const ask = (style: CSSStyleDeclaration, dressed: () => readonly Element[]): void => {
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
  for (const { style, selector } of rules) ask(style, () => Array.from(drawing.querySelectorAll(widest(selector))));
  for (const style of keyframesOf(sheet)) ask(style, () => elements);
  if (words > FACE_LIMITS.words) return 'the rules put too many words into the drawing';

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
  if (deepest(grids) > FACE_LIMITS.gridsInGrids)
    return `more than ${FACE_LIMITS.gridsInGrids} grids or tables in one another`;
  if (deepest(flexes) > FACE_LIMITS.flexInFlex) return `more than ${FACE_LIMITS.flexInFlex} flex boxes in one another`;
  return null;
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
  const now = (element: Element): Price => {
    const computed = getComputedStyle(element);
    const price = priceOf(looks(name => computed.getPropertyValue(name)));
    if (element.namespaceURI !== root.namespaceURI) price.own += shapePrice(root, element);
    else if (element.matches(PICTURES)) price.own += 3;
    return price;
  };
  const whole = new Set<Element>();
  const moved = new Set<Element>();
  const prices = new Map<Element, number>();
  const known = (element: Element): number => {
    const { own, group } = prices.has(element) ? { group: 0, own: prices.get(element) ?? 0 } : now(element);
    prices.set(element, own + group);
    return own + group;
  };
  /** `::before` and `::after` have no box to ask for: their width and height as computed, or the box they stand in. */
  const partPoints = (element: Element, part: string): number => {
    const computed = getComputedStyle(element, part);
    if (/^(?:none|normal|)$/u.test(computed.content)) return 0;
    const { own, group, beyond } = priceOf(looks(name => computed.getPropertyValue(name)));
    if (own + group === 0) return 0;
    const px = (...names: string[]): number =>
      names.reduce((sum, name) => sum + (Number.parseFloat(computed.getPropertyValue(name)) || 0), 0);
    const box = element.getBoundingClientRect();
    const wide = computed.width.endsWith('px')
      ? px('width', 'padding-left', 'padding-right', 'border-left-width', 'border-right-width')
      : Math.max(box.width, px('padding-left', 'padding-right'));
    const high = computed.height.endsWith('px')
      ? px('height', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width')
      : Math.max(box.height, 2 * px('font-size') + px('padding-top', 'padding-bottom'));
    const turned = computed.transform !== 'none' || (computed.scale ?? 'none') !== 'none' || whole.has(element);
    return (
      (own + group) *
      (moved.has(element) ? 4 : 1) *
      (turned
        ? 1
        : Math.max(
            0.01,
            Math.min(1, (wide + 2 * beyond) / innerWidth) * Math.min(1, (high + 2 * beyond) / innerHeight),
          ))
    );
  };
  const written = (style: CSSStyleDeclaration): number => {
    const { own, group } = priceOf(
      looks(name => style.getPropertyValue(name) || (Array.from(style).includes(name) ? 'var()' : '')),
    );
    return own + group;
  };

  const moving = document.getAnimations?.() ?? [];
  if (moving.length > FACE_LIMITS.animations) return Number.POSITIVE_INFINITY;
  let above = 0;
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
      let points = each * group.length;
      // It may make them, and what is in them, as large as the window.
      if (!calm)
        for (const element of new Set(group.flatMap(match => [match, ...Array.from(match.querySelectorAll('*'))])))
          points += known(element);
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
  if (steps.size * elements.length > FACE_LIMITS.readings) return Number.POSITIVE_INFINITY;

  const width = Math.max(1, innerWidth);
  const height = Math.max(1, innerHeight);
  const heaviest = new Map<Element, number>();
  const measure = (): void => {
    const around = new Map<Element, readonly [number, number, number, number]>();
    // From the last to the first, so everything inside an element is known before the element.
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      const element = elements[index] as Element;
      const box = element.getBoundingClientRect();
      const inside = around.get(element);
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
      const [left, top, right, bottom] = around.get(parent) ?? all;
      around.set(parent, [
        Math.min(left, all[0]),
        Math.min(top, all[1]),
        Math.max(right, all[2]),
        Math.max(bottom, all[3]),
      ]);
      const price = now(element);
      const partly = Array.from(parts.get(element) ?? []).reduce((sum, part) => sum + partPoints(element, part), 0);
      if (price.own + price.group + partly === 0) continue;
      const laid = (element as HTMLElement).offsetWidth ?? 0;
      const beyond = 2 * price.beyond * (laid > 0 ? Math.max(1, box.width / laid) : 1);
      const share = (wide: number, high: number): number =>
        whole.has(element)
          ? 1
          : // Even the smallest thing costs something: a thousand of them are thirty points.
            Math.max(0.01, Math.min(1, (wide + beyond) / width) * Math.min(1, (high + beyond) / height));
      const points =
        partly +
        (price.own * share(box.width, box.height) + price.group * share(all[2] - all[0], all[3] - all[1])) *
          // What moves is painted for every picture.
          (moved.has(element) ? 4 : 1);
      heaviest.set(element, Math.max(heaviest.get(element) ?? 0, points));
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
  return above + moving.length * 0.5 + Array.from(heaviest.values()).reduce((sum, points) => sum + points, 0);
};

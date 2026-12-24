/**
 * THE CSS OF A FACE: a small language on purpose. A cleverer scale would always miss a way round, so what cannot be weighed before it is
 * painted is not in the language. The words are in Conversation's contract (`contract/face/allowed.ts`); here they are held.
 *
 * - A NAME (`--card`) IS A CONSTANT. It is taken from the rules for the root once and its value stands wherever `var(--card)` stood,
 *   before anything else is asked. After that there is no `var(` and no name in the drawing.
 * - EVERY RULE STAYS INSIDE THE FACE. `#face` is put before each selector, so what it dresses is our root or something in it, whatever
 *   the selector says.
 * - A RULE FOR A MOMENT (`:hover`) AND A KEYFRAME CHANGE NO LAYOUT, so the layout that was counted is the only one.
 *
 * The browser reads the CSS first. What is asked here is what it wrote back.
 */
import {
  FACE_CSS_CONTENT_CHARACTERS,
  FACE_CSS_INHERITS,
  FACE_CSS_MOMENT_PROPERTIES,
  FACE_LIMITS,
  FACE_CSS_MOMENT_SELECTORS,
  FACE_CSS_MOVING_PROPERTIES,
  FACE_CSS_NAME_CHARACTERS,
  FACE_CSS_NEVER,
  FACE_CSS_PARTS,
  FACE_CSS_PROPERTIES,
  FACE_CSS_SELECTOR_CHARACTERS,
  FACE_CSS_SELECTOR_WORDS,
  FACE_CSS_STEADY_SELECTORS,
  FACE_CSS_TRANSITIONS,
  FACE_CSS_VALUE_CHARACTERS,
} from '../../src/fy-render/bounds.ts';
import { cssAllowed, faceId } from './list.ts';

export const ROOT = '#face';
/** Where a declaration stands: always in force, only for a moment, or in `@keyframes`. */
export type Stand = 'steady' | 'moment' | 'moving';
export type Names = ReadonlyMap<string, string>;

/** Cuts at `at` where it stands outside quotes and brackets. Null: a quote or a bracket never ends. */
export const split = (text: string, at: string): string[] | null => {
  const parts: string[] = [];
  let from = 0;
  let deep = 0;
  let quote = '';
  for (let index = 0; index < text.length; index += 1) {
    const letter = text.charAt(index);
    if (quote !== '') {
      if (letter === quote) quote = '';
    } else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === '(' || letter === '[') deep += 1;
    else if (letter === ')' || letter === ']') deep -= 1;
    else if (letter === at && deep === 0) {
      parts.push(text.slice(from, index));
      from = index + 1;
    }
  }
  return quote === '' && deep === 0 ? [...parts, text.slice(from)] : null;
};

const NAME = /var\(\s*(--[^\s,()]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/gu;
/** The value with every name put in, or null: one is not known, or it gets too long. */
export const settle = (value: string, names: Names): string | null => {
  let text = value;
  for (let turn = 0; turn < 8 && /var\(/iu.test(text); turn += 1) {
    if (text.length > FACE_CSS_VALUE_CHARACTERS) return null;
    let known = true;
    text = text.replace(/var\(/giu, 'var(').replace(NAME, (_all, name: string, or: string | undefined) => {
      const found = names.get(name) ?? or?.trim();
      if (found === undefined) known = false;
      return found ?? '';
    });
    if (!known) return null;
  }
  return /var\(/iu.test(text) || text.length > FACE_CSS_VALUE_CHARACTERS ? null : text;
};

/** `font-*` is `font` and everything that begins with `font-`; any other word is only itself. */
const oneOf = (names: readonly string[]): RegExp =>
  new RegExp(`^(?:${names.map(name => name.replace(/-\*$/u, '(?:-.*)?')).join('|')})$`, 'u');
const PROPERTIES = oneOf(FACE_CSS_PROPERTIES);
const NEVER = oneOf(FACE_CSS_NEVER);
const INHERITS = oneOf(FACE_CSS_INHERITS);
/** Browsers that write these with their maker's name in front mean the same by it. */
const MAKERS =
  /^-webkit-(?=(?:animation-.*|appearance|backdrop-filter|background-clip|filter|transform|transform-origin|transition-.*|user-select)$)/u;
const STANDS: Readonly<Record<Stand, RegExp>> = {
  moment: oneOf(FACE_CSS_MOMENT_PROPERTIES),
  moving: oneOf(FACE_CSS_MOVING_PROPERTIES),
  steady: PROPERTIES,
};
/** Words between quotes stand only here. */
const QUOTES = /^(?:content|font-family|grid|grid-template|grid-template-areas|grid-area)$/u;
const CONTENT = new RegExp(`^(?:none|normal|"[^"]{0,${FACE_CSS_CONTENT_CHARACTERS}}")$`, 'u');

/** Any number as CSS writes it, `1e+06` too. */
export const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/giu;

/** A number without a unit in `calc()` and its like can be a line of a grid, and no one sees which. */
const reckonedLine = (value: string): boolean =>
  Array.from(value.matchAll(/(?<![\w-])(?:calc|min|max|clamp)\(/giu)).some(({ index }) => {
    let deep = 0;
    let end = value.indexOf('(', index);
    do {
      const letter = value.charAt(end);
      if (letter === '(') deep += 1;
      if (letter === ')') deep -= 1;
      end += 1;
    } while (deep > 0 && end < value.length);
    return /(?<![\w.%])[-+]?[\d.]+(?:e[-+]?\d+)?(?![\w.%])/iu.test(value.slice(index, end));
  });

/** A curve may overshoot a little, and that much is counted. */
const steepCurve = (value: string): boolean =>
  Array.from(value.matchAll(/cubic-bezier\(([^)]*)\)/giu)).some(([, numbers = '']) => {
    const [, first, , second] = numbers.split(',').map(Number);
    return ![first, second].every(end => end !== undefined && end >= -1 && end <= 2);
  });

const MOVES: ReadonlySet<string> = new Set(FACE_CSS_TRANSITIONS);
/** `all` becomes the short list; what is not on it becomes a word no browser moves. */
const transitions = (value: string): string => {
  const asked = value.split(',').map(one => one.trim());
  if (asked.includes('all')) return FACE_CSS_TRANSITIONS.join(', ');
  return asked.length === 1 && asked[0] === 'none'
    ? 'none'
    : asked.map(one => (MOVES.has(one) ? one : 'fy-none')).join(', ');
};

/** `repeat(auto-fill, ...)` and `repeat(auto-fit, ...)`. */
export const FILLS = /auto-fi(?:ll|t)(?![\w-])/iu;

/** By how much a `transform` or a `scale` makes a thing larger; what cannot be read here is too much. */
const scaledBy = (name: string, value: string): number => {
  const all =
    name === 'scale' ? [value] : Array.from(value.matchAll(/scale\w*\(([^)]*)\)/giu), ([, numbers = '']) => numbers);
  if (all.length > 0 && /(?:calc|min|max|clamp)\(/iu.test(value)) return Number.POSITIVE_INFINITY;
  return all.reduce(
    (sum, numbers) =>
      sum *
      Math.max(
        1,
        ...numbers.split(/[\s,]+/u).map(one => Math.abs(Number.parseFloat(one)) / (one.endsWith('%') ? 100 : 1) || 0),
      ),
    1,
  );
};
/** `scale()` and `translate()` in pixels, and little of both. */
const littleMove = (value: string): boolean => {
  if (value === 'none') return true;
  const { pixels, scale } = FACE_LIMITS.moment;
  if (!/^(?:(?:scale[XY]?|translate[XY]?)\([^()]*\)\s*)+$/iu.test(value) || scaledBy('transform', value) > scale)
    return false;
  const ways = Array.from(value.matchAll(/translate[XY]?\(([^)]*)\)/giu), ([, by = '']) => by.split(',')).flat();
  return (
    ways.every(by => /^\s*(?:0|[-+]?[\d.]+px)\s*$/iu.test(by)) &&
    ways.reduce((sum, by) => sum + Math.abs(Number.parseFloat(by)), 0) <= pixels
  );
};

/** One declaration as the browser wrote it back: the value it may have, or null. Names were put in before. */
export const admitted = (name: string, value: string, stand: Stand): string | null => {
  const plain = name.replace(MAKERS, '');
  if (!PROPERTIES.test(plain) || NEVER.test(plain) || !STANDS[stand].test(plain)) return null;
  if (value.length > FACE_CSS_VALUE_CHARACTERS || !cssAllowed(value) || /var\(/iu.test(value)) return null;
  if (/(?<![\w-])inherit(?![\w-])/iu.test(value) && !INHERITS.test(plain)) return null;
  if (/["']/u.test(value) && !QUOTES.test(plain)) return null;
  if (plain === 'content' && !CONTENT.test(value)) return null;
  if (plain.startsWith('grid') && reckonedLine(value)) return null;
  // As many as fit, only side by side: there the window is the end (`cleanDeclarations`).
  if (plain !== 'grid-template-columns' && FILLS.test(value)) return null;
  if (/^(?:transform|scale)$/u.test(plain) && scaledBy(plain, value) > FACE_LIMITS.scale) return null;
  if (plain === 'transform' && stand === 'moment' && !littleMove(value)) return null;
  // The colour of the words may change with the pointer and goes down to everything inside: a box painted with it would come unseen.
  if (plain === 'background-color' && /currentcolor/iu.test(value)) return null;
  if (steepCurve(value)) return null;
  return plain === 'transition-property' ? transitions(value) : value;
};

const unquoted = (text: string): string => text.replace(/"[^"]*"|'[^']*'/gu, '""');

/** `name: value` of every declaration, `!important` taken off: only ours is. */
const declarations = (text: string): (readonly [string, string])[] =>
  (split(text, ';') ?? []).flatMap(one => {
    const at = one.indexOf(':');
    return at < 0
      ? []
      : [
          [
            one.slice(0, at).trim(),
            one
              .slice(at + 1)
              .replace(/!\s*important\s*$/iu, '')
              .trim(),
          ] as const,
        ];
  });

export const cleanDeclarations = (style: CSSStyleDeclaration, stand: Stand, names: Names): void => {
  // A shorthand with a name in it reads as '' through its long names, so names are put in and the browser reads it all once more.
  if (/var\(|--|!/iu.test(unquoted(style.cssText))) {
    style.cssText = declarations(style.cssText)
      .flatMap(([name, value]) => {
        const settled = name.startsWith('--') ? null : settle(value, names);
        return settled === null ? [] : [`${name}: ${settled}`];
      })
      .join('; ');
  }
  for (const name of Array.from(style)) {
    const value = style.getPropertyValue(name);
    const may = admitted(name, value, stand);
    if (may === null) style.removeProperty(name);
    else if (may !== value) {
      style.setProperty(name, may);
      // What a browser cannot read it does not take, and says nothing: then the old value would stay.
      if (style.getPropertyValue(name) === value) style.removeProperty(name);
    }
  }
  // What a browser keeps out of the list of long names is seen in the text.
  const left = unquoted(style.cssText);
  if (!cssAllowed(left) || /var\(|--|!|(?:^|;)\s*all\s*:/iu.test(left)) style.cssText = '';
  // Never more columns than fit the window, however wide the grid or what is around it would like to be.
  if (FILLS.test(style.getPropertyValue('grid-template-columns'))) {
    style.setProperty('min-width', '0px', 'important');
    style.setProperty('max-width', '100vw', 'important');
  }
};

const KNOWN: ReadonlySet<string> = new Set([
  ...FACE_CSS_STEADY_SELECTORS.map(name => `:${name}`),
  ...FACE_CSS_MOMENT_SELECTORS.map(name => `:${name}`),
  ...FACE_CSS_PARTS.flatMap(name => [`:${name}`, `::${name}`]),
]);
const PAGE = /^(?:(?:html|:root)\s*>?\s*body|html|:root|body)(?![\w-])/iu;
/** A selector without what stands in quotes and brackets. */
export const bare = (selector: string): string => {
  let text = selector.replace(/"[^"]*"|'[^']*'/gu, '');
  for (let before = ''; before !== text; ) {
    before = text;
    text = text.replace(/\([^()]*\)|\[[^[\]]*\]/gu, '');
  }
  return text;
};
/** What the browser must have read: our root, and after it only what is in it. */
const HELD = /^#face(?![\w-])/u;

/**
 * The selector with the root of the face before each of its parts, or null: the rule goes. What follows `#face ` is inside `#face` by
 * what a space means, however it is written; `html`, `:root` and `body` at the start become the root itself.
 */
export const fence = (selector: string): string | null => {
  if (selector.length > FACE_CSS_SELECTOR_CHARACTERS || /[\\|&]/u.test(selector) || beside(selector)) return null;
  // `:nth-child(1 of .a)` asks for every element all that stand before it.
  for (const [, asked = ''] of selector.matchAll(/:nth-[\w-]+\(([^)]*)/giu))
    if (!/^(?:[\s\dn+-]*|\s*(?:odd|even)\s*)$/iu.test(asked)) return null;
  const said = unquoted(selector);
  for (const [asked] of said.matchAll(/::?[\w-]+/gu)) if (!KNOWN.has(asked.toLowerCase())) return null;
  const parts = split(selector, ',');
  if (parts === null) return null;
  const held = parts.map(one => {
    // The ids of a drawing have our prefix, so a rule must ask for them with it.
    const part = one.trim().replace(/#(?=[\w-])/gu, `#${faceId('')}`);
    if (part === '' || part.split(/[\s>+~]+/u).length > FACE_CSS_SELECTOR_WORDS) return null;
    if (!PAGE.test(part)) return part.startsWith('>') ? null : `${ROOT} ${part}`;
    return `${ROOT}${part.replace(PAGE, '')}`;
  });
  return held.includes(null) ? null : held.join(', ');
};

/** `+` and `~` between two words: what stands beside a thing would have to be looked for from every thing. */
const BESIDE = /[+~]/u;
const beside = (selector: string): boolean =>
  BESIDE.test(
    unquoted(selector)
      .replace(/:nth-[\w-]+\([^()]*\)/giu, '')
      .replace(/\[[^[\]]*\]/gu, ''),
  );

const MOMENTS = new RegExp(`:(?:${FACE_CSS_MOMENT_SELECTORS.join('|')})(?![\\w-])`, 'iu');
/** Does this selector ask for what a pointer or a finger does? */
export const momentary = (selector: string): boolean => MOMENTS.test(unquoted(selector));

/** What the size of the window, the colours and the pointer decide: after a change of any of these the drawing is weighed again. */
export const WATCHED = [
  '(prefers-color-scheme: dark)',
  '(prefers-reduced-motion: reduce)',
  '(hover: hover)',
  '(pointer: coarse)',
] as const;
const MEDIA: ReadonlySet<string> = new Set(
  ' and or not only all screen width min-width max-width height min-height max-height aspect-ratio min-aspect-ratio max-aspect-ratio orientation portrait landscape prefers-color-scheme dark light prefers-reduced-motion reduce no-preference hover none pointer coarse fine'.split(
    ' ',
  ),
);
/** A question this does not know could change its answer without anybody hearing of it. */
const watched = (condition: string): boolean =>
  condition.length <= 200 &&
  condition
    .toLowerCase()
    .split(/[\s(),:<>=/]+/u)
    .every(word => MEDIA.has(word) || /^[\d.]+(?:px|em|rem)?$/u.test(word));

const isRule = (rule: CSSRule, kind: string): boolean => {
  const known = (globalThis as unknown as Record<string, unknown>)[kind];
  return typeof known === 'function' && rule instanceof (known as new () => CSSRule);
};

interface RuleOwner {
  readonly cssRules: CSSRuleList;
  deleteRule(index: number): void;
}

const keepRule = (rule: CSSRule, names: Names): boolean => {
  if (isRule(rule, 'CSSStyleRule')) {
    const styled = rule as CSSStyleRule;
    const held = fence(styled.selectorText);
    // A part has no size to ask for, so it stays what it is while a pointer comes and goes.
    if (held === null || (momentary(held) && held.includes('::'))) return false;
    styled.selectorText = held;
    // A browser that cannot read it says nothing and keeps the old one: so it is read back.
    const read = split(styled.selectorText, ',') ?? [''];
    if (read.length !== (split(held, ',') ?? []).length || !read.every(part => HELD.test(part.trim()))) return false;
    const nested = rule as unknown as RuleOwner;
    while ((nested.cssRules?.length ?? 0) > 0) nested.deleteRule(0);
    cleanDeclarations(styled.style, momentary(held) ? 'moment' : 'steady', names);
    return true;
  }
  if (isRule(rule, 'CSSMediaRule')) {
    if (!watched((rule as CSSMediaRule).media.mediaText)) return false;
    cleanRules(rule as unknown as RuleOwner, names);
    return true;
  }
  if (isRule(rule, 'CSSSupportsRule')) {
    cleanRules(rule as unknown as RuleOwner, names);
    return true;
  }
  if (isRule(rule, 'CSSKeyframesRule')) {
    for (const frame of Array.from((rule as CSSKeyframesRule).cssRules))
      cleanDeclarations((frame as CSSKeyframeRule).style, 'moving', names);
    return true;
  }
  return false;
};

const cleanRules = (owner: RuleOwner, names: Names): void => {
  for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = owner.cssRules[index];
    if (rule === undefined || !keepRule(rule, names)) owner.deleteRule(index);
  }
};

/** The names of the app's colours, and over them what the face says for its root, outside of any condition. */
export const namesOf = (sheet: CSSStyleSheet, ours: Names): Names => {
  const names = new Map(ours);
  for (const rule of Array.from(sheet.cssRules)) {
    if (!isRule(rule, 'CSSStyleRule')) continue;
    const { selectorText, style } = rule as CSSStyleRule;
    if (selectorText.length > 40 || !selectorText.split(',').every(part => /^(?::root|html|body)$/iu.test(part.trim())))
      continue;
    for (const [name, value] of declarations(style.cssText)) {
      if (!name.startsWith('--')) continue;
      const settled = settle(value, names);
      if (settled !== null && settled.length <= FACE_CSS_NAME_CHARACTERS && !/["'\\;{}]/u.test(settled))
        names.set(name, settled);
    }
  }
  return names;
};

/** Cleans a sheet nobody uses yet, in place: it is never written out and read again. */
export const cleanSheet = (sheet: CSSStyleSheet, ours: Names): Names => {
  const names = namesOf(sheet, ours);
  cleanRules(sheet, names);
  return names;
};

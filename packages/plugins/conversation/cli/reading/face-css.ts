/**
 * THE CSS HALF OF `fy render check` FOR A FACE (piece 7): a `<style>` block or a `style="..."` value, read as rules and
 * declarations, and held against the lists of the seam (`contract/face/allowed.ts`) — never a second list here, never a search
 * of the text for a word (a spelling gets past that). It never runs anything.
 *
 * Every sentence says the line, what, and what to write instead. What the drawer would drop is an error; what only paints
 * slowly is a warning, except where the seam names it as never allowed.
 */
import {
  FACE_CSS_AT_RULES,
  FACE_CSS_CONTENT_CHARACTERS,
  FACE_CSS_FUNCTIONS,
  FACE_CSS_INHERITS,
  FACE_CSS_MOMENT_PROPERTIES,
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
  FACE_LIMITS,
} from '../../contract/face/index.ts';

/** Every rule the CSS half has. `face-check.ts` lists them with its own, and a test holds one case for each. */
export const CSS_RULES = [
  'css-at-rule',
  'css-function',
  'css-url',
  'css-property',
  'css-never',
  'css-name',
  'css-selector',
  'css-nesting',
  'css-moment',
  'css-keyframes',
  'css-transition',
  'css-inherit',
  'css-content',
  'css-value',
  'css-important',
  'css-grid',
  'cost',
  'wide',
] as const;
export type CssRule = (typeof CSS_RULES)[number];

export interface CssFinding {
  readonly line: number;
  readonly level: 'error' | 'warn';
  readonly rule: CssRule;
  readonly message: string;
}

export const WIDE_SAY =
  'a fixed width over 360 px scrolls sideways on a phone. Use a percentage, `max-width`, or `min(100%, 360px)`';

/** The line of `offset` in `text`, whose first line is `first`. */
export const lineOf = (text: string, offset: number, first: number): number => {
  let line = first;
  for (let at = text.indexOf('\n'); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) line += 1;
  return line;
};

/** A name on the seam's list: exactly, or `font-*` for `font` and everything that begins `font-`. */
const onList = (list: readonly string[], name: string): boolean =>
  list.some(entry =>
    entry.endsWith('-*') ? name === entry.slice(0, -2) || name.startsWith(entry.slice(0, -1)) : entry === name,
  );

const AT_RULES: ReadonlySet<string> = new Set(FACE_CSS_AT_RULES);
const FUNCTIONS: ReadonlySet<string> = new Set(FACE_CSS_FUNCTIONS.map(name => name.toLowerCase()));
const INHERITS: readonly string[] = FACE_CSS_INHERITS;
const MOMENT_SELECTORS: ReadonlySet<string> = new Set(FACE_CSS_MOMENT_SELECTORS);
const PSEUDOS: ReadonlySet<string> = new Set([
  ...FACE_CSS_STEADY_SELECTORS,
  ...FACE_CSS_MOMENT_SELECTORS,
  ...FACE_CSS_PARTS,
]);

const PROPERTY_INSTEAD: Readonly<Record<string, string>> = {
  all: 'write the properties you mean',
  quotes: 'write the quote marks in the HTML',
  'user-modify': 'a face has no text fields',
  'text-security': 'a face has no text fields',
  'mix-blend-mode': 'use a plain colour: blending is slow to paint and is not available',
  mask: 'a mask is an SVG attribute: `mask="url(#m)"`',
  'mask-image': 'a mask is an SVG attribute: `mask="url(#m)"`',
  'will-change': 'remove it: the drawer decides',
  zoom: 'use `width` and `font-size`',
  'offset-path': 'move with `transform` or `translate`',
  'shape-outside': 'use a plain box',
  perspective: '3D is not available: use `rotate` and `scale`',
  'text-wrap': 'cut the line yourself, or use `max-width`',
  columns: 'use `display: grid` with `grid-template-columns`',
  'column-count': 'use `display: grid` with `grid-template-columns`',
  'column-width': 'use `display: grid` with `grid-template-columns`',
  'container-type': 'there is no @container: use @media, or read `world.width` in the script',
  'container-name': 'there is no @container: use @media, or read `world.width` in the script',
  container: 'there is no @container: use @media, or read `world.width` in the script',
};

const FUNCTION_INSTEAD: Readonly<Record<string, string>> = {
  attr: 'use a plain value',
  counter: 'write the number into the HTML',
  'image-set': 'there are no pictures from an address: use a gradient or SVG shapes',
  src: 'there are no pictures from an address: use a gradient or SVG shapes',
  element: 'use a gradient or SVG shapes',
  paint: 'use a gradient or SVG shapes',
  translate3d: 'use translate()',
  translatez: 'use translate()',
  rotate3d: 'use rotate()',
  scale3d: 'use scale()',
  matrix: 'use translate(), rotate() and scale()',
  matrix3d: 'use translate(), rotate() and scale()',
  perspective: '3D is not available: use rotate() and scale()',
  env: 'write the size',
  linear: 'use cubic-bezier() or steps()',
  'repeating-radial-gradient': 'use linear-gradient or radial-gradient',
  'repeating-conic-gradient': 'use conic-gradient or linear-gradient',
};

const PSEUDO_INSTEAD: Readonly<Record<string, string>> = {
  has: 'put a class on the element yourself',
  'first-letter': 'wrap the letter in a `<span>`',
  'first-line': 'cut the line yourself',
  '-webkit-scrollbar': 'a scrollbar cannot be styled',
  selection: 'a selection cannot be styled',
  placeholder: 'a face has no text fields',
};

const MOMENT_SAY = `in :hover, :active and :focus change only colours, opacity, cursor and transform (scale up to ${FACE_LIMITS.moment.scale}, translate up to ${FACE_LIMITS.moment.pixels}px). A tooltip is \`opacity\` 0 to 1, not \`display\``;

const BLUR = /\bblur\s*\(/iu;
const COSTLY_PROPERTIES: ReadonlySet<string> = new Set(['box-shadow', 'backdrop-filter', 'clip-path']);
const costSay = (what: string): string =>
  `${what} is slow to paint. The drawer counts what a drawing costs (at most ${FACE_LIMITS.cost.weight} ms in Safari) and refuses a heavy one. Use a flat colour or a border`;

const TIMING_WORDS: ReadonlySet<string> = new Set([
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'linear',
  'step-start',
  'step-end',
]);

interface Declaration {
  readonly name: string;
  readonly value: string;
  readonly raw: string;
  readonly offset: number;
}
interface Frame {
  readonly kind: 'at' | 'rule' | 'frame' | 'nested' | 'attribute';
  readonly name: string;
  readonly selector: string;
}

/** Strings and comments blanked (same length), so a `;` or `{` inside one is not structure and a word in one is not a function. */
function mask(css: string): string {
  let out = '';
  let quote = '';
  for (let at = 0; at < css.length; at += 1) {
    const ch = css[at] as string;
    if (quote !== '') {
      if (ch === '\\') {
        out += ' ';
        at += 1;
        out += css[at] === '\n' ? '\n' : ' ';
      } else if (ch === quote) {
        quote = '';
        out += ch;
      } else out += ch === '\n' ? '\n' : ' ';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === '/' && css[at + 1] === '*') {
      const end = css.indexOf('*/', at + 2);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(at, stop).replace(/[^\n]/gu, ' ');
      at = stop - 1;
    } else out += ch;
  }
  return out;
}

/** `animation` and `transition` are written whole: the browser takes them apart and the frame asks each part, so a name whose parts (`animation-name`) are on the list is on it. */
const isShorthand = (name: string): boolean => FACE_CSS_PROPERTIES.some(entry => entry.startsWith(`${name}-`) && !entry.endsWith('*'));

const hasMoment = (selector: string): boolean =>
  [...selector.matchAll(/(?<!:):([a-z-]+)/giu)].some(match => MOMENT_SELECTORS.has((match[1] as string).toLowerCase()));

function declarationFrom(masked: string, raw: string, start: number, end: number): Declaration | undefined {
  const segment = masked.slice(start, end);
  const colon = segment.indexOf(':');
  if (colon === -1) return undefined;
  const lead = segment.length - segment.trimStart().length;
  const name = segment.slice(lead, colon).trim().toLowerCase();
  if (name === '') return undefined;
  return {
    name,
    value: segment.slice(colon + 1).trim(),
    raw: raw.slice(start + colon + 1, end).trim(),
    offset: start + lead,
  };
}

/** Findings for one stretch of CSS: a `<style>` block, or the value of a `style` attribute (`attribute`). `first` is the line of its first character. */
export function cssFindings(css: string, first: number, kind: 'block' | 'attribute'): CssFinding[] {
  const found: CssFinding[] = [];
  const masked = mask(css);
  const at = (offset: number): number => lineOf(css, offset, first);
  const add = (offset: number, level: 'error' | 'warn', rule: CssRule, message: string): void => {
    found.push({ line: at(offset), level, rule, message });
  };

  for (const match of masked.matchAll(/@([A-Za-z-]+)/gu)) {
    const name = (match[1] as string).toLowerCase();
    if (AT_RULES.has(name)) continue;
    const list = FACE_CSS_AT_RULES.map(rule => `@${rule}`).join(', ');
    add(
      match.index ?? 0,
      'error',
      'css-at-rule',
      name === 'import' || name === 'font-face' || name === 'namespace'
        ? `@${match[1]} is not available: there is no network and no new fonts. Use \`font: inherit\` or a system font`
        : name === 'container'
          ? '@container is not available. Use @media, or read `world.width` in the script'
          : name === 'layer'
            ? '@layer is dropped. Write the rules in the order you want them to win'
            : `@${match[1]} is not on the list. Use ${list}`,
    );
  }

  // Structure: rules, nested rules, at-rules, declarations.
  const stack: Frame[] = kind === 'attribute' ? [{ kind: 'attribute', name: '', selector: '' }] : [];
  const declarations: { declaration: Declaration; frame: Frame; context: readonly Frame[] }[] = [];
  let start = 0;
  let parens = 0;
  for (let index = 0; index < masked.length; index += 1) {
    const ch = masked[index] as string;
    if (ch === '(') parens += 1;
    else if (ch === ')') parens = Math.max(0, parens - 1);
    if (parens > 0 || (ch !== '{' && ch !== '}' && ch !== ';')) continue;
    const top = stack[stack.length - 1];
    if (ch === '{') {
      const prelude = masked.slice(start, index).trim();
      if (prelude.startsWith('@')) {
        stack.push({ kind: 'at', name: (/^@([A-Za-z-]+)/u.exec(prelude)?.[1] ?? '').toLowerCase(), selector: prelude });
      } else if (top?.kind === 'at' && top.name.endsWith('keyframes')) {
        stack.push({ kind: 'frame', name: '', selector: prelude });
      } else if (top?.kind === 'rule' || top?.kind === 'nested' || top?.kind === 'attribute') {
        add(
          start + (masked.slice(start, index).length - masked.slice(start, index).trimStart().length),
          'error',
          'css-nesting',
          'a rule inside a rule is dropped. Write the rules side by side, each with its whole selector',
        );
        stack.push({ kind: 'nested', name: '', selector: prelude });
      } else {
        stack.push({ kind: 'rule', name: '', selector: prelude });
        selectorFindings(prelude, start, add);
      }
    } else {
      const declaration = declarationFrom(masked, css, start, index);
      if (declaration !== undefined && top !== undefined && top.kind !== 'nested' && top.kind !== 'at') {
        declarations.push({ declaration, frame: top, context: [...stack] });
      }
      if (ch === '}') stack.pop();
    }
    start = index + 1;
  }
  const tail = declarationFrom(masked, css, start, masked.length);
  const last = stack[stack.length - 1];
  if (tail !== undefined && last !== undefined && last.kind === 'attribute') {
    declarations.push({ declaration: tail, frame: last, context: [...stack] });
  }

  for (const { declaration, frame, context } of declarations) {
    declarationFindings(declaration, frame, context, add);
  }
  return found;
}

type Add = (offset: number, level: 'error' | 'warn', rule: CssRule, message: string) => void;

function selectorFindings(selector: string, offset: number, add: Add): void {
  if (selector.length > FACE_CSS_SELECTOR_CHARACTERS) {
    add(
      offset,
      'error',
      'css-selector',
      `a selector of ${selector.length} characters is too long (${FACE_CSS_SELECTOR_CHARACTERS} at most). Use a class`,
    );
  }
  const plain = selector.replace(/\[[^\]]*\]/gu, '[]');
  for (const part of plain.split(',')) {
    const words = part.trim().split(/\s+|\s*[>+~]\s*/u).length;
    if (words > FACE_CSS_SELECTOR_WORDS) {
      add(
        offset,
        'error',
        'css-selector',
        `a selector of ${words} words is too long (${FACE_CSS_SELECTOR_WORDS} at most). Use a class`,
      );
    }
  }
  for (const match of plain.matchAll(/(::?)(-?[A-Za-z][\w-]*)/gu)) {
    const name = (match[2] as string).toLowerCase();
    if (PSEUDOS.has(name)) continue;
    const instead = PSEUDO_INSTEAD[name];
    add(
      offset + (match.index ?? 0),
      'error',
      'css-selector',
      `${match[1]}${match[2]} is not on the list, so the whole rule is dropped.${instead === undefined ? ' Use a class on the element' : ` ${instead[0]?.toUpperCase()}${instead.slice(1)}`}`,
    );
  }
  if (hasMoment(plain) && /::?(?:before|after)\b/iu.test(plain)) {
    add(offset, 'error', 'css-selector', 'a :hover, :active or :focus rule with ::before or ::after is dropped. Change the element itself, or a class on it');
  }
  for (const nth of plain.matchAll(/:nth-[a-z-]+\(([^)]*)\)/giu)) {
    if (!/^\s*(?:odd|even|[+-]?\d*n?(?:\s*[+-]\s*\d+)?)\s*$/iu.test(nth[1] as string)) {
      add(offset, 'error', 'css-selector', `:nth-...(${nth[1]}) is dropped: only numbers go inside, like :nth-child(3) or :nth-child(2n+1). Give the element a class instead`);
    }
  }
  if (/[+~]/u.test(plain.replace(/:[a-z-]+\([^)]*\)/giu, ''))) {
    add(
      offset,
      'error',
      'css-selector',
      'a + or ~ in a selector does nothing, so the rule is dropped. Give the element a class and use that, or `>` for a child',
    );
  }
  if (/(?:^|[\s,>+~(])(?:html|body)(?![\w-])/iu.test(plain)) {
    add(
      offset,
      'warn',
      'css-selector',
      '`html` and `body` are the face itself. Write `:root`, or a class on your own `<main>`',
    );
  }
}

function declarationFindings(
  declaration: Declaration,
  frame: Frame,
  context: readonly Frame[],
  add: Add,
): void {
  const { name, value, raw, offset } = declaration;
  const inKeyframes = frame.kind === 'frame';
  const moment = frame.kind === 'rule' && hasMoment(frame.selector);

  if (name.startsWith('--')) {
    if (frame.kind === 'attribute') {
      add(offset, 'error', 'css-name', `${name} in style="...": a name is dropped there. Write the value itself`);
    } else if (frame.kind !== 'rule' || frame.selector.trim().toLowerCase() !== ':root' || context.length !== 1) {
      add(
        offset,
        'error',
        'css-name',
        `${name} is set outside :root (or inside @media, :hover or @keyframes), so it is dropped and every var(${name}) loses its whole line. Set it once in :root, or write the value itself`,
      );
    } else if (value.length > FACE_CSS_NAME_CHARACTERS) {
      add(
        offset,
        'error',
        'css-name',
        `${name} holds ${value.length} characters (${FACE_CSS_NAME_CHARACTERS} at most), so it is dropped. Write a plain value`,
      );
    }
    return;
  }

  if (onList(FACE_CSS_NEVER, name)) {
    add(offset, 'error', 'css-never', `${name} is never allowed: it is slow to paint. Use a plain colour`);
  } else if (!onList(FACE_CSS_PROPERTIES, name) && !isShorthand(name)) {
    const instead = PROPERTY_INSTEAD[name];
    add(
      offset,
      'error',
      'css-property',
      `${name} is not on the list, so the line is dropped.${instead === undefined ? ' Use a property the guide shows' : ` ${instead[0]?.toUpperCase()}${instead.slice(1)}`}`,
    );
  }

  if ((name.startsWith('list-style') && value.toLowerCase() !== 'none') || (name === 'display' && value.toLowerCase() === 'list-item')) {
    add(
      offset,
      'warn',
      'css-property',
      `${name}: ${value} does nothing: a list has no points and no numbers in a face. Write the dot yourself, in a <span> or in ::before`,
    );
  }
  if (value.length > FACE_CSS_VALUE_CHARACTERS) {
    add(offset, 'error', 'css-value', `${name} holds ${value.length} characters (${FACE_CSS_VALUE_CHARACTERS} at most)`);
  }
  if (/!\s*important/iu.test(value)) {
    add(offset, 'warn', 'css-important', '!important is ignored. Take it out, and put the stronger rule later');
  }
  if (value.toLowerCase() === 'inherit' && !onList(INHERITS, name)) {
    add(
      offset,
      'error',
      'css-inherit',
      `${name}: inherit is dropped, it hides what you ask for. \`inherit\` is for text and colour only; write the value itself`,
    );
  }
  if (name === 'content') {
    const inner = /^["']([\s\S]*)["']$/u.exec(raw)?.[1];
    if (inner === undefined && value.toLowerCase() !== 'none' && value.toLowerCase() !== 'normal') {
      add(offset, 'error', 'css-content', 'content takes a short quoted text of your own: no var(), no attr()');
    } else if (inner !== undefined && inner.length > FACE_CSS_CONTENT_CHARACTERS) {
      add(
        offset,
        'error',
        'css-content',
        `content of ${inner.length} characters is dropped (${FACE_CSS_CONTENT_CHARACTERS} at most). Write the text in the HTML`,
      );
    }
  }

  if (moment) {
    if (!onList(FACE_CSS_MOMENT_PROPERTIES, name) || (name === 'filter' && BLUR.test(value))) {
      add(offset, 'error', 'css-moment', `${name} in a :hover, :active or :focus rule is dropped: ${MOMENT_SAY}`);
    } else if (name === 'transform' || name === 'scale' || name === 'translate') {
      const other = [...value.matchAll(/([a-z0-9]+)\s*\(/giu)].map(call => (call[1] as string).toLowerCase()).find(call => !call.startsWith('scale') && !call.startsWith('translate'));
      if (other !== undefined) {
        add(offset, 'error', 'css-moment', `${other}() in a :hover, :active or :focus rule is dropped: ${MOMENT_SAY}`);
      }
      for (const call of value.matchAll(/scale[xyz]?\s*\(([^)]*)\)/giu)) {
        const biggest = Math.max(...(call[1] as string).split(',').map(part => Math.abs(Number.parseFloat(part))).filter(Number.isFinite), 0);
        if (biggest > FACE_LIMITS.moment.scale) {
          add(offset, 'error', 'css-moment', `scale(${biggest}) in a moment is dropped: ${MOMENT_SAY}`);
        }
      }
      for (const call of value.matchAll(/translate[xyz]?\s*\(([^)]*)\)/giu)) {
        const far = (call[1] as string).split(',').some(part => Math.abs(Number.parseFloat(part)) > FACE_LIMITS.moment.pixels);
        if (far) {
          add(offset, 'error', 'css-moment', `translate(${call[1]}) in a moment is dropped: ${MOMENT_SAY}`);
        }
      }
    }
  }
  if ((name === 'background' || name === 'background-color') && /currentcolor/iu.test(value)) {
    add(offset, 'error', 'css-value', `currentColor in ${name} is dropped (also inside color-mix). Write the colour itself. It is fine in borders, fill and stroke`);
  }
  if (name === 'transform' || name === 'scale') {
    for (const call of value.matchAll(/scale[xyz]?\s*\(([^)]*)\)|^\s*([0-9.\s]+)$/giu)) {
      const numbers = ((call[1] ?? call[2]) as string).split(/[,\s]+/u).map(part => Math.abs(Number.parseFloat(part))).filter(Number.isFinite);
      if (Math.max(...numbers, 0) > FACE_LIMITS.scale) {
        add(offset, 'error', 'css-value', `scale of ${Math.max(...numbers)} is dropped: at most ${FACE_LIMITS.scale}. Draw it that big, or use width and height`);
      }
    }
  }
  if (inKeyframes && !onList(FACE_CSS_MOVING_PROPERTIES, name)) {
    add(
      offset,
      'error',
      'css-keyframes',
      `${name} in @keyframes is dropped. Move only transform, translate, scale, rotate, opacity or a colour. To grow a bar use \`transform: scaleX(...)\``,
    );
  }
  if (name === 'transition' || name === 'transition-property') {
    for (const part of value.replace(/\([^)]*\)/gu, '()').split(',')) {
      const word = part
        .trim()
        .split(/\s+/u)
        .find(token => /^[a-z-]+$/u.test(token) && !TIMING_WORDS.has(token));
      if (word !== undefined && word !== 'all' && word !== 'none' && !onList(FACE_CSS_TRANSITIONS, word)) {
        add(
          offset,
          'error',
          'css-transition',
          `a transition of ${word} is dropped. Move only transform, translate, scale, rotate, opacity, a colour or a shadow`,
        );
      }
    }
  }

  for (const call of value.matchAll(/(?<![\w-])(?<name>-?[A-Za-z][\w-]*)\(/gu)) {
    const function_ = (call.groups as { name: string }).name.toLowerCase();
    const where = offset + (call.index ?? 0);
    const after = value.slice((call.index ?? 0) + call[0].length);
    if (function_ === 'blur' || function_ === 'drop-shadow') add(where, 'warn', 'cost', costSay(`${function_}()`));
    if (function_ === 'repeat') gridFindings(after, where, add, name);
    if (function_ === 'cubic-bezier') bezierFindings(after, where, add);
    if (function_ === 'url') {
      const sky = /^\s*["']?#/u.test(after);
      add(
        where,
        'error',
        'css-url',
        sky
          ? 'write it as an attribute: `fill="url(#sky)"` (also stroke, clip-path, mask), never in style or CSS'
          : 'url() is not available in CSS: there are no pictures from an address. Use a gradient, or SVG shapes',
      );
    } else if (!FUNCTIONS.has(function_)) {
      const instead = FUNCTION_INSTEAD[function_];
      add(
        where,
        'error',
        'css-function',
        `${function_}() is not on the list, so the value is dropped.${instead === undefined ? ' Use var(), calc(), min(), max(), clamp(), a colour, a gradient, translate, rotate or scale' : ` ${instead[0]?.toUpperCase()}${instead.slice(1)}`}`,
      );
    }
  }
  if (COSTLY_PROPERTIES.has(name)) add(offset, 'warn', 'cost', costSay(name));
  sizeFindings(name, value, offset, add);
  if (name === 'width' || name === 'min-width') {
    const pixels = /^(\d+(?:\.\d+)?)px\b/u.exec(value)?.[1];
    if (pixels !== undefined && Number.parseFloat(pixels) > 360) add(offset, 'warn', 'wide', WIDE_SAY);
  }
}

/** `repeat(` has been read: `after` is what follows it. */
function gridFindings(after: string, where: number, add: Add, property: string): void {
  const tracks = Number.parseInt(after.trim(), 10);
  if (tracks > FACE_LIMITS.cost.tracks) {
    add(
      where,
      'error',
      'cost',
      `repeat(${tracks}, ...) has more than ${FACE_LIMITS.cost.tracks} tracks, so the drawer refuses it. Use fewer, or a smaller grid`,
    );
  }
  if (!/^\s*auto-(?:fill|fit)\b/iu.test(after)) return;
  if (property !== 'grid-template-columns') {
    add(
      where,
      'error',
      'css-grid',
      `repeat(auto-fill, ...) in ${property} is dropped: it goes only in grid-template-columns. Write the number of rows yourself`,
    );
  }
  let depth = 1;
  let end = 0;
  for (; end < after.length && depth > 0; end += 1) {
    if (after[end] === '(') depth += 1;
    else if (after[end] === ')') depth -= 1;
  }
  const units = [...after.slice(0, end).matchAll(/(\d*\.?\d+)([a-z%]*)/giu)];
  const bad = units.find(unit => !['px', 'rem', 'fr', ''].includes((unit[2] as string).toLowerCase()));
  if (bad !== undefined) {
    add(
      where,
      'error',
      'css-grid',
      `repeat(auto-fill, ...) with ${bad[0]} is dropped: the columns are counted in px or rem. Write \`minmax(160px, 1fr)\``,
    );
  }
  const smallest = units.find(unit => (unit[2] as string).toLowerCase() === 'px');
  if (smallest !== undefined && Number.parseFloat(smallest[1] as string) < FACE_LIMITS.cost.fillingColumn) {
    add(
      where,
      'error',
      'css-grid',
      `repeat(auto-fill, ...) with columns of ${smallest[0]} is dropped: ${FACE_LIMITS.cost.fillingColumn}px is the smallest. Write \`minmax(160px, 1fr)\``,
    );
  }
}

/** `cubic-bezier(` has been read: the second and the fourth number are between -1 and 2. */
function bezierFindings(after: string, where: number, add: Add): void {
  const numbers = (after.split(')')[0] ?? '').split(',').map(part => Number.parseFloat(part));
  const outside = [numbers[1], numbers[3]].some(number => number !== undefined && (number < -1 || number > 2));
  if (outside) {
    add(
      where,
      'error',
      'css-value',
      'cubic-bezier(...): the second and the fourth number are between -1 and 2, or the line is dropped. Use `ease` or `ease-in-out`',
    );
  }
}

/** The pixels in a value, in order: `1px 2px`, `12px\/1.5`. A number with another unit, or none, is not read. */
const pixelsIn = (value: string): number[] =>
  [...value.matchAll(/(?<![\w.-])(-?\d*\.?\d+)px\b/giu)].map(match => Number.parseFloat(match[1] as string));

/** Parts of a comma list, not counting commas inside brackets: `0 0 2px rgb(0, 0, 0), 1px 1px red` is two. */
const partsOf = (value: string): number => {
  let depth = 0;
  let parts = 1;
  for (const ch of value) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) parts += 1;
  }
  return parts;
};

/** What a look may say at most (`FACE_LIMITS.cost`): the drawer refuses what is painted outside the box, or larger than any face needs. */
function sizeFindings(name: string, value: string, offset: number, add: Add): void {
  const { outlineWidth, strokeWidth, fontSize, shadows, dash } = FACE_LIMITS.cost;
  const over = (limit: number, first = false): boolean => {
    const found = pixelsIn(value);
    return (first ? found.slice(0, 1) : found).some(pixels => pixels > limit);
  };
  if ((name === 'outline' || name === 'outline-width') && over(outlineWidth)) {
    add(offset, 'error', 'cost', `an outline over ${outlineWidth}px is refused: it is painted outside the box. Use a border`);
  }
  if (name === 'stroke-width' && over(strokeWidth)) {
    add(offset, 'error', 'cost', `a stroke-width over ${strokeWidth}px is refused. Draw a shape of that size instead`);
  }
  if ((name === 'font-size' || name === 'font') && over(fontSize, true)) {
    add(offset, 'error', 'cost', `a font-size over ${fontSize}px is refused. Use a smaller size, or draw it with SVG`);
  }
  if ((name === 'box-shadow' || name === 'text-shadow') && partsOf(value) > shadows) {
    add(offset, 'error', 'cost', `${name} with more than ${shadows} parts is refused. Use fewer, or a border`);
  }
  if (name === 'stroke-dasharray') {
    const round = [...value.matchAll(/-?\d*\.?\d+/gu)].reduce((sum, match) => sum + Number.parseFloat(match[0]), 0);
    if (/\d/u.test(value) && round < dash) {
      add(offset, 'error', 'cost', `a stroke-dasharray whose round is under ${dash} is refused: write 4 2 or 6`);
    }
  }
}

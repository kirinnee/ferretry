/**
 * `fy render check garden.html` FOR A FACE (piece 7): the faults a cheap model makes, said with a line, what is wrong and what
 * to write instead. IT NEVER RUNS THE FACE — a plugin's command half may not run author code — it READS the text: the file's
 * shape (`readFaceFile`), the words of its code outside every string and comment, the markup in its strings, and its CSS.
 * How many faults only show when the face runs, the first 30 runs of the plan tell.
 *
 * The list of what is allowed is the seam's (`contract/face/allowed.ts`), never a second one here: an element, attribute or
 * CSS function that is not on it is dropped by the drawer, so it is told here.
 *
 * Every sentence: the line, what, what instead. Errors make the exit code 1; warnings do not.
 */
import {
  FACE_ATTRIBUTE_PREFIXES,
  FACE_ATTRIBUTES,
  FACE_CSS_AT_RULES,
  FACE_CSS_FUNCTIONS,
  FACE_ELEMENT_ATTRIBUTES,
  FACE_FORBIDDEN_ELEMENTS,
  FACE_HTML_ELEMENTS,
  FACE_IMAGE_TYPES,
  FACE_LIMITS,
  FACE_PART_ATTRIBUTES,
  FACE_PRESS_ATTRIBUTES,
  FACE_PRESS_ELEMENTS,
  FACE_SVG_ATTRIBUTES,
  FACE_SVG_ELEMENTS,
  FACE_URL_ATTRIBUTES,
  FACE_URL_REFERENCE,
  readFaceFile,
} from '../../contract/index.ts';
import type { Finding } from './check.ts';

/** The first line of a face file, as a `.html` path or this line says it is one. */
const FACE_FIRST_LINE_START = /^\uFEFF?<!--\s*fy face\b/iu;

/** True when `fy render check` should read `text` as a face rather than as a message. */
export const looksLikeFace = (path: string, text: string): boolean =>
  FACE_FIRST_LINE_START.test(text) || /\.html?$/iu.test(path);

/** Every rule the check has. A test holds one case for each, so a rule never ships without a case. */
export const FACE_CHECK_RULES = [
  'file',
  'no-face-call',
  'banned-word',
  'element',
  'attribute',
  'press-place',
  'url',
  'css-at-rule',
  'css-function',
  'css-url',
  'no-needs-you',
  'no-press',
  'wide',
  'cost',
] as const;
export type FaceCheckRule = (typeof FACE_CHECK_RULES)[number];

interface FaceFinding extends Finding {
  readonly rule: FaceCheckRule;
}

/** What the command says last, so nobody believes a green check means the face was run. */
export const FACE_CHECK_NOTE = 'this reads the file; it does not run the face';

// What a banned word of the code is told ───────────────────────────────────────────────────────────────────────────

interface Banned {
  readonly word: RegExp;
  readonly level: 'error' | 'warn';
  readonly say: (word: string) => string;
}

/** Words that are usually somebody's own property when a dot comes before them. */
const OWN_PROPERTY_NAMES: ReadonlySet<string> = new Set([
  'top',
  'parent',
  'self',
  'location',
  'history',
  'module',
  'exports',
  'cookie',
  'caches',
]);

const banned: readonly Banned[] = [
  {
    word: /\b(document)\b/u,
    level: 'error',
    say: w =>
      `there is no \`${w}\` in a face. Return the HTML from \`face(...)\`; for a press use \`data-tap\` and \`tap(name, fn)\``,
  },
  {
    word: /\b(window|globalThis|self|parent|top|navigator|location|history)\b/u,
    level: 'error',
    say: w =>
      `there is no \`${w}\` in a face. Everything a face knows is the \`world\` it is given: \`face(world => ...)\``,
  },
  {
    word: /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|Worker|SharedWorker)\b/u,
    level: 'error',
    say: w => `\`${w}\` is not available: a face has no network. Everything it can know is in \`world\``,
  },
  {
    word: /\b(localStorage|sessionStorage|indexedDB|caches|cookie)\b/u,
    level: 'error',
    say: w => `\`${w}\` is not available: to remember a value use \`state(name, start)\``,
  },
  {
    word: /\b(import|require|exports|module)\b(?=\s*[(\s{*'"])/u,
    level: 'error',
    say: w => `\`${w}\` is not available: a face is one file. Write what you need inline`,
  },
  {
    word: /\b(React|ReactDOM|useState|useEffect|useRef|createElement|Vue|jQuery)\b/u,
    level: 'error',
    say: w =>
      `there is no \`${w}\` in a face. Return HTML text from \`face(...)\`; remember a value with \`state(name, start)\``,
  },
  {
    word: /\b(addEventListener|removeEventListener|onclick|onkeydown|onpointerdown|onmousedown|ontouchstart)\b/u,
    level: 'error',
    say: w =>
      `\`${w}\` is not available. Put \`data-tap="name"\` on a button and write \`tap('name', fn)\`; arrows and Space: \`key(fn)\``,
  },
  {
    word: /\b(setTimeout|setInterval|requestAnimationFrame|clearInterval|clearTimeout)\b/u,
    level: 'error',
    say: w =>
      `\`${w}\` is not available. For a clock use \`every(seconds, fn)\`; for movement use \`glide(name, target, seconds)\``,
  },
  {
    word: /\b(eval|Function)\b(?=\s*\()/u,
    level: 'error',
    say: w => `\`${w}\` is not available: code made from text does not run in a face`,
  },
  {
    word: /\b(alert|confirm|prompt|Audio|AudioContext|Notification|speechSynthesis)\b/u,
    level: 'error',
    say: w => `\`${w}\` is not available: a face has no dialogs and no sound. Show it with HTML`,
  },
  {
    word: /\b(Math\.random)\b/u,
    level: 'warn',
    say: () =>
      'Math.random gives another number at every redraw, so the picture jumps. Use `steady(text)` for a number that stays put',
  },
  {
    word: /\b(Date\.now|new Date|performance\.now)\b/u,
    level: 'warn',
    say: w =>
      `${w} is not a clock a face can trust. Use \`every(seconds, fn)\` with \`state(name, start)\`, or \`world.ferrets[i].minutes\``,
  },
];

// The scan of the code: words outside strings and comments, and the text of every string ─────────────────────────────

interface Piece {
  readonly kind: 'code' | 'text';
  readonly text: string;
  /** 1-based line of the piece's first character, in the script. */
  readonly line: number;
}

/** What may precede a `/` that starts a regular expression instead of dividing. */
const REGEX_AFTER = /[(,=:[!&|?{};+\-*%<>~^]/u;

/**
 * Splits script text into code and string pieces. A template literal's `${...}` is code again and the string around it
 * keeps one placeholder `\uE000` (so a tag cut by an interpolation stays one tag). Comments vanish. Total: any input
 * returns, an unclosed string runs to the end.
 */
export function scanScript(source: string, firstLine = 1): readonly Piece[] {
  const pieces: Piece[] = [];
  let line = firstLine;
  let index = 0;
  let code = '';
  let codeLine = line;
  let previous = '';
  /** Open template literals: `depth` is the brace depth of the `${` that is open inside it. */
  const stack: { braces: number }[] = [];
  let braces = 0;

  const flushCode = (): void => {
    if (code.trim() !== '') pieces.push({ kind: 'code', text: code, line: codeLine });
    code = '';
  };
  const readString = (quote: string): void => {
    const startLine = line;
    let text = '';
    index += 1;
    while (index < source.length) {
      const char = source[index] as string;
      if (char === '\\') {
        text += source[index + 1] ?? '';
        if (source[index + 1] === '\n') line += 1;
        index += 2;
        continue;
      }
      if (char === '\n') line += 1;
      if (char === quote) {
        index += 1;
        break;
      }
      text += char;
      index += 1;
    }
    pieces.push({ kind: 'text', text, line: startLine });
  };
  /** Reads a template literal's text up to its end or its next `${`; returns whether a `${` opened. */
  const readTemplate = (text: { value: string; line: number }): boolean => {
    while (index < source.length) {
      const char = source[index] as string;
      if (char === '\\') {
        text.value += source[index + 1] ?? '';
        if (source[index + 1] === '\n') line += 1;
        index += 2;
        continue;
      }
      if (char === '`') {
        index += 1;
        pieces.push({ kind: 'text', text: text.value, line: text.line });
        return false;
      }
      if (char === '$' && source[index + 1] === '{') {
        index += 2;
        text.value += '\uE000';
        return true;
      }
      if (char === '\n') line += 1;
      text.value += char;
      index += 1;
    }
    pieces.push({ kind: 'text', text: text.value, line: text.line });
    return false;
  };
  // The text of the template literal whose `${` is open, per nesting level.
  const open: { value: string; line: number }[] = [];

  const startTemplate = (): void => {
    const text = { value: '', line };
    index += 1;
    if (readTemplate(text)) {
      flushCode();
      open.push(text);
      stack.push({ braces });
      codeLine = line;
    }
  };

  while (index < source.length) {
    const char = source[index] as string;
    const next = source[index + 1];
    if (code === '') codeLine = line;
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      index += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      flushCode();
      readString(char);
      previous = '"';
      continue;
    }
    if (char === '`') {
      startTemplate();
      previous = '`';
      continue;
    }
    if (char === '/' && (previous === '' || REGEX_AFTER.test(previous))) {
      // A regular expression literal: skip it, so a `/` in it is not read as code.
      index += 1;
      let inClass = false;
      while (index < source.length && source[index] !== '\n') {
        const c = source[index] as string;
        if (c === '\\') index += 1;
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        index += 1;
      }
      index += 1;
      while (/[a-z]/iu.test(source[index] ?? '')) index += 1;
      previous = '"';
      continue;
    }
    if (char === '{') braces += 1;
    if (char === '}') {
      const top = stack[stack.length - 1];
      if (top !== undefined && braces === top.braces) {
        // The `${` closes: back into the template literal.
        flushCode();
        const text = open[open.length - 1] as { value: string; line: number };
        index += 1;
        if (readTemplate(text)) {
          codeLine = line;
        } else {
          stack.pop();
          open.pop();
          codeLine = line;
        }
        previous = '`';
        continue;
      }
      braces -= 1;
    }
    if (char === '\n') line += 1;
    code += char;
    if (!/\s/u.test(char)) previous = char;
    index += 1;
  }
  flushCode();
  return pieces;
}

// Markup in strings ────────────────────────────────────────────────────────────────────────────────────────────────

const PLACEHOLDER = /\uE000/gu;
const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set(
  [...FACE_HTML_ELEMENTS, ...FACE_SVG_ELEMENTS].map(name => name.toLowerCase()),
);
const FORBIDDEN_ELEMENTS: ReadonlySet<string> = new Set(FACE_FORBIDDEN_ELEMENTS.map(name => name.toLowerCase()));
const PRESS_ELEMENTS: ReadonlySet<string> = new Set(FACE_PRESS_ELEMENTS);
const ALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set(
  [...FACE_ATTRIBUTES, ...FACE_SVG_ATTRIBUTES].map(name => name.toLowerCase()),
);
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(FACE_URL_ATTRIBUTES);

/** What to use instead of an element the drawer does not have. */
const ELEMENT_INSTEAD: Readonly<Record<string, string>> = {
  a: 'a link is not available: use `<button data-open="3">` to open a chat or `<button data-go="agenda">` for a page',
  input: 'a text field is not available: a face has no text fields. Use `<button>`s',
  textarea: 'a text field is not available: a face has no text fields. Use `<button>`s',
  select: 'a menu is not available: use `<button>`s',
  form: 'a form is not available: use `<button>`s with `data-tap`',
  iframe: 'a frame is not available: draw it with HTML, CSS or SVG shapes',
  script: 'a second script is not available: put all the code in the one `<script type="fy/face">`',
  style: 'put CSS in the `<style>` block of the file, or in a `style="..."` attribute',
  link: 'a stylesheet link is not available: put CSS in the `<style>` block',
  video: 'no video and no sound: draw it with HTML, CSS or SVG shapes',
  audio: 'no video and no sound: draw it with HTML, CSS or SVG shapes',
  dialog: 'a dialog is not available: our real questions are drawn by the app, not by the face',
  foreignobject: 'foreignObject is not available: use plain HTML next to the `<svg>`',
  image: 'an SVG `<image>` is not available: draw it with shapes',
  use: 'SVG `<use>` is not available: write the shape again',
  animate: 'SMIL animation is not available: use CSS `@keyframes`, or `glide(...)`',
  set: 'SMIL animation is not available: use CSS `@keyframes`, or `glide(...)`',
};

/** What to use instead of an attribute that is dropped. */
const ATTRIBUTE_INSTEAD: Readonly<Record<string, string>> = {
  href: 'there are no links: use `data-open="3"` to open a chat or `data-go="agenda"` for a page',
  autofocus: 'a face cannot take the focus: our chat keeps it',
  popover: 'there are no popovers: show it with HTML',
  srcset: 'there are no pictures from an address: draw it with HTML, CSS or SVG shapes',
  ping: 'there is no network in a face',
};

/** A press attribute is checked against its element: `data-open="3"` is for a button or a shape. */
const PRESS: ReadonlySet<string> = new Set(FACE_PRESS_ATTRIBUTES);
const PART_ATTRIBUTES: ReadonlySet<string> = new Set(FACE_PART_ATTRIBUTES);
/** What single elements take beyond the general list: a canvas's size, a picture's bytes, a cell's span. */
const ELEMENT_ATTRIBUTES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(FACE_ELEMENT_ATTRIBUTES).map(([element, names]) => [element, new Set<string>(names)]),
);
const IMAGE_SRC = new RegExp(`^data:image/(?:${FACE_IMAGE_TYPES.join('|')});base64,`, 'iu');

const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gu;
const ATTRIBUTE = /([^\s=/"'<>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/gu;

const lineOf = (text: string, offset: number, first: number): number => {
  let line = first;
  for (let at = text.indexOf('\n'); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) line += 1;
  return line;
};

const unquote = (value: string): string =>
  value.length >= 2 && (value[0] === '"' || value[0] === "'") ? value.slice(1, -1) : value;

function markupFindings(piece: Piece): FaceFinding[] {
  const found: FaceFinding[] = [];
  const text = piece.text;
  for (const match of text.matchAll(TAG)) {
    const closing = match[1] === '/';
    const name = (match[2] as string).toLowerCase();
    const at = lineOf(text, match.index ?? 0, piece.line);
    if (closing) continue;
    if (!ALLOWED_ELEMENTS.has(name)) {
      const instead = ELEMENT_INSTEAD[name];
      found.push({
        line: at,
        level: 'error',
        rule: 'element',
        message:
          instead !== undefined
            ? `<${match[2]}>: ${instead}`
            : FORBIDDEN_ELEMENTS.has(name)
              ? `<${match[2]}> is not available. Use div, span, button, table or SVG shapes`
              : `<${match[2]}> is not on the list, so it is dropped. Use div, span, button, table, canvas or SVG shapes`,
      });
      continue;
    }
    for (const attribute of (match[3] as string).matchAll(ATTRIBUTE)) {
      const attributeName = (attribute[1] as string).toLowerCase();
      const value = unquote((attribute[2] ?? '').replace(PLACEHOLDER, 'x'));
      if (attributeName === '/' || attributeName.includes('\uE000')) continue;
      if (attributeName.startsWith('on')) {
        found.push({
          line: at,
          level: 'error',
          rule: 'attribute',
          message: `${attribute[1]}: event attributes are dropped. Put \`data-tap="name"\` on the element and write \`tap('name', fn)\``,
        });
      } else if (ATTRIBUTE_INSTEAD[attributeName] !== undefined) {
        found.push({
          line: at,
          level: 'error',
          rule: 'attribute',
          message: `${attribute[1]}: ${ATTRIBUTE_INSTEAD[attributeName]}`,
        });
      } else if (PRESS.has(attributeName)) {
        if (!PRESS_ELEMENTS.has(name)) {
          found.push({
            line: at,
            level: 'error',
            rule: 'press-place',
            message: `${attribute[1]} works on a <button> or an SVG shape, not on <${match[2]}>. Put it on a <button>`,
          });
        }
      } else if (name === 'fy-part') {
        if (!PART_ATTRIBUTES.has(attributeName)) {
          found.push({
            line: at,
            level: 'error',
            rule: 'attribute',
            message: `<fy-part> takes name and ferret, nothing else: ${attribute[1]} is dropped`,
          });
        }
      } else if (attributeName === 'src') {
        if (name !== 'img' || !IMAGE_SRC.test(value)) {
          found.push({
            line: at,
            level: 'error',
            rule: 'attribute',
            message: 'src: there are no pictures from an address. Draw it with HTML, CSS or SVG shapes',
          });
        }
      } else if (attributeName === 'style') {
        found.push(...cssFindings(value, at, 'attribute'));
      } else if (attributeName === 'tabindex') {
        if (value !== '0' && value !== '-1') {
          found.push({
            line: at,
            level: 'warn',
            rule: 'attribute',
            message: 'tabindex is 0 or -1, nothing else',
          });
        }
      } else if (ELEMENT_ATTRIBUTES.get(name)?.has(attributeName) === true) {
        // On the list for this element alone (canvas width, td colspan, progress value): nothing to say.
      } else if (URL_ATTRIBUTES.has(attributeName) && value.trim().toLowerCase().startsWith('url(')) {
        if (!FACE_URL_REFERENCE.test(value.trim())) {
          found.push({
            line: at,
            level: 'error',
            rule: 'url',
            message: `${attribute[1]}="${value}": a gradient, clip or mask is named like \`${attribute[1]}="url(#sky)"\`: # and a name of letters, digits, - or _, nothing else`,
          });
        }
      } else if (
        !ALLOWED_ATTRIBUTES.has(attributeName) &&
        !FACE_ATTRIBUTE_PREFIXES.some(prefix => attributeName.startsWith(prefix))
      ) {
        found.push({
          line: at,
          level: 'warn',
          rule: 'attribute',
          message: `${attribute[1]} is not on the list, so it is dropped`,
        });
      }
      if (attributeName === 'width' || attributeName === 'min-width') {
        const pixels = /^\d+(?:\.\d+)?(?:px)?$/u.exec(value)?.[0];
        if (name === 'svg' && pixels !== undefined && Number.parseFloat(pixels) > 360) {
          found.push({ line: at, level: 'warn', rule: 'wide', message: WIDE_SAY });
        }
      }
    }
  }
  return found;
}

// CSS ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const CSS_FUNCTIONS: ReadonlySet<string> = new Set(FACE_CSS_FUNCTIONS.map(name => name.toLowerCase()));
const CSS_AT_RULES: ReadonlySet<string> = new Set(FACE_CSS_AT_RULES);
const WIDE_SAY =
  'a fixed width over 360 px scrolls sideways on a phone. Use a percentage, `max-width`, or `min(100%, 360px)`';

const FUNCTION_INSTEAD: Readonly<Record<string, string>> = {
  translate3d: 'use `translate(x, y)`',
  translatez: 'use `translate(x, y)`',
  rotatex: 'use `rotate(deg)`',
  rotatey: 'use `rotate(deg)`',
  rotatez: 'use `rotate(deg)`',
  rotate3d: 'use `rotate(deg)`',
  scale3d: 'use `scale(n)`',
  scalez: 'use `scale(n)`',
  perspective: 'use `scale(n)` and `translate(x, y)`',
  matrix: 'use `translate`, `rotate` and `scale`',
  matrix3d: 'use `translate`, `rotate` and `scale`',
  env: 'use a plain length',
  attr: 'use a plain value',
  counter: 'write the number into the HTML',
  'image-set': 'there are no pictures from an address: use a gradient or SVG shapes',
  src: 'there are no pictures from an address: use a gradient or SVG shapes',
  element: 'use a gradient or SVG shapes',
  paint: 'use a gradient or SVG shapes',
  linear: 'use `cubic-bezier(...)` or `steps(...)`',
};

const BODY = /\{([^{}]*)\}/gu;
const CSS_FUNCTION = /(?<![\w-])(?<name>-?[A-Za-z][\w-]*)\(/gu;
/** Properties a browser paints slowly: the drawer counts a drawing's cost and refuses a heavy one. */
const COSTLY_PROPERTY = /(?<![\w-])(?<name>box-shadow|mix-blend-mode|backdrop-filter|mask-image|mask|clip-path)\s*:/gu;
const costSay = (what: string): string =>
  `${what} is slow to paint. The drawer counts what a drawing costs (at most ${FACE_LIMITS.cost.weight} ms in Safari) and refuses a heavy one. Use a flat colour or a border`;
const CSS_WIDTH = /(?:^|[;{\s])(?<property>min-width|width)\s*:\s*(?<number>\d+(?:\.\d+)?)px/giu;

/**
 * Findings for one stretch of CSS (a `<style>` block, or the value of a `style` attribute: `attribute`). `first` is the line
 * of its first character. Reads the rules, not a search of the text for `url`: a function name must be spelled before its `(`.
 */
function cssFindings(css: string, first: number, kind: 'block' | 'attribute'): FaceFinding[] {
  const found: FaceFinding[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, ' '));
  for (const match of text.matchAll(/@([A-Za-z-]+)/gu)) {
    const name = (match[1] as string).toLowerCase();
    if (!CSS_AT_RULES.has(name)) {
      found.push({
        line: lineOf(text, match.index ?? 0, first),
        level: 'error',
        rule: 'css-at-rule',
        message:
          name === 'import' || name === 'font-face' || name === 'namespace'
            ? `@${match[1]} is not available: there is no network and no new fonts. Use \`font: inherit\` or a system font`
            : `@${match[1]} is not on the list. Use @media, @container, @supports or @keyframes`,
      });
    }
  }
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '{') depth += 1;
    else if (text[at] === '}') depth = Math.max(0, depth - 1);
    if (depth > FACE_LIMITS.cost.rulesInRules && text[at] === '{') {
      found.push({
        line: lineOf(text, at, first),
        level: 'error',
        rule: 'cost',
        message: `rules inside rules more than ${FACE_LIMITS.cost.rulesInRules} deep: the drawer refuses it. Write them side by side`,
      });
      break;
    }
  }
  const bodies: { text: string; offset: number }[] =
    kind === 'attribute'
      ? [{ text, offset: 0 }]
      : [...text.matchAll(BODY)].map(body => ({ text: body[1] as string, offset: (body.index ?? 0) + 1 }));
  for (const body of bodies) {
    for (const call of body.text.matchAll(CSS_FUNCTION)) {
      const name = (call.groups as { name: string }).name.toLowerCase();
      const line = lineOf(text, body.offset + (call.index ?? 0), first);
      if (name === 'blur' || name === 'drop-shadow') {
        found.push({ line, level: 'warn', rule: 'cost', message: costSay(`${name}()`) });
      }
      if (name === 'repeat') {
        const tracks = Number.parseInt(body.text.slice((call.index ?? 0) + 7).trim(), 10);
        if (tracks > FACE_LIMITS.cost.tracks) {
          found.push({
            line,
            level: 'error',
            rule: 'cost',
            message: `repeat(${tracks}, ...) has more than ${FACE_LIMITS.cost.tracks} tracks, so the drawer refuses it. Use fewer, or a smaller grid`,
          });
        }
      }
      if (name === 'url') {
        const sky = /^\(\s*["']?#/u.test(body.text.slice((call.index ?? 0) + 3));
        found.push({
          line,
          level: 'error',
          rule: 'css-url',
          message: sky
            ? 'write it as an attribute: `fill="url(#sky)"` (also stroke, clip-path, mask), never in style or CSS'
            : 'url() is not available in CSS: there are no pictures from an address. Use a gradient, or SVG shapes',
        });
      } else if (!CSS_FUNCTIONS.has(name)) {
        const instead = FUNCTION_INSTEAD[name];
        found.push({
          line,
          level: 'error',
          rule: 'css-function',
          message: `${name}() is not on the list, so the value is dropped.${instead === undefined ? ' Use var(), calc(), min(), max(), clamp(), a colour, a gradient, translate, rotate or scale' : ` ${instead[0]?.toUpperCase()}${instead.slice(1)}`}`,
        });
      }
    }
    for (const property of body.text.matchAll(COSTLY_PROPERTY)) {
      found.push({
        line: lineOf(text, body.offset + (property.index ?? 0), first),
        level: 'warn',
        rule: 'cost',
        message: costSay((property.groups as { name: string }).name),
      });
    }
    for (const width of body.text.matchAll(CSS_WIDTH)) {
      if (Number.parseFloat((width.groups as { number: string }).number) > 360) {
        found.push({
          line: lineOf(text, body.offset + (width.index ?? 0), first),
          level: 'warn',
          rule: 'wide',
          message: WIDE_SAY,
        });
      }
    }
  }
  return found;
}

// The whole check ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The sentence of a refused file, without its own "line N:" (the finding carries the line). */
const withoutLinePrefix = (sentence: string): string => sentence.replace(/^line \d+: /u, '');

/**
 * Every problem of a face file, in line order. Pure over its text; never runs anything. A file that is not a face file at all
 * is answered by that one finding, before the code is read.
 */
export function checkFace(text: string): readonly FaceFinding[] {
  const read = readFaceFile(text);
  if (!read.ok) return [{ line: read.line, level: 'error', rule: 'file', message: withoutLinePrefix(read.sentence) }];
  const found: FaceFinding[] = [];
  const pieces = scanScript(read.code, read.codeLine);
  const codeWords = pieces.filter(piece => piece.kind === 'code');
  if (!codeWords.some(piece => /\bface\s*\(/u.test(piece.text))) {
    found.push({
      line: read.codeLine,
      level: 'error',
      rule: 'no-face-call',
      message: 'the script never calls `face(...)`, so nothing is drawn. Write: face(world => `<main>...</main>`)',
    });
  }
  for (const piece of codeWords) {
    for (const rule of banned) {
      const hit = rule.word.exec(piece.text);
      if (hit === null) continue;
      // `x.top` and `x.parent` are somebody's own properties, not the page's; `x.addEventListener` is still the page's.
      const before = piece.text[hit.index - 1];
      if (before === '.' && OWN_PROPERTY_NAMES.has(hit[0])) continue;
      found.push({
        line: lineOf(piece.text, hit.index, piece.line),
        level: rule.level,
        rule: 'banned-word',
        message: rule.say(hit[1] ?? hit[0]),
      });
    }
  }
  const markup = pieces.filter(piece => piece.kind === 'text' && piece.text.includes('<'));
  for (const piece of markup) found.push(...markupFindings(piece));
  if (read.css !== '') found.push(...cssFindings(read.css, read.cssLine, 'block'));

  const allText = `${read.css}\n${pieces.map(piece => piece.text).join('\n')}`;
  if (!/needs-you|needsYou/u.test(allText)) {
    found.push({
      line: read.codeLine,
      level: 'warn',
      rule: 'no-needs-you',
      message:
        "nothing shows who needs the person. Look for `f.state === 'needs-you'` (or `world.needsYou`) and make it stand out",
    });
  }
  if (!/data-open|data-tap|data-go|<button|<fy-part/u.test(allText)) {
    found.push({
      line: read.codeLine,
      level: 'warn',
      rule: 'no-press',
      message: 'nothing can be pressed. Draw each ferret as `<button data-open="${f.id}">` so the real chat opens',
    });
  }
  return found
    .map((finding, order) => ({ finding, order }))
    .sort((a, b) => a.finding.line - b.finding.line || a.order - b.order)
    .map(({ finding }) => finding);
}

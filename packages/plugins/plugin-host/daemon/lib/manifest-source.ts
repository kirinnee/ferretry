/**
 * `manifest.ts` IS DATA, AND IS READ AS DATA (docs/code-plugins.md, "The manifest"). The daemon reads the manifest of a
 * version nobody has approved yet, to show the owner what it declares; if reading it could run the author's code, a ferret
 * that wrote the file would run code on the machine before the owner said yes.
 *
 * So the text is never evaluated, by anything, anywhere. It is split into tokens and read by a small recursive-descent
 * reader that knows exactly one grammar: the SDK import, then `export default definePlugin( <value> )`, where a value is a
 * string, a number, `true`, `false`, `null`, an object, an array, or a call of one of the SDK's own builders. The reader
 * BUILDS the manifest from what it reads (the builders are re-stated below, as plain functions over plain data). Anything
 * it does not know (an identifier, a member access, an operator, a function, a spread, a template substitution, a second
 * statement) is a refusal naming the thing, so what it cannot read it does not run, and there is no second reader to
 * disagree with it about where a comment or a line ends.
 *
 * Size: a manifest is a short declaration, and it is read on the daemon's main loop, so one longer than `MAX_MANIFEST_CHARS` is
 * refused before a character of it is read (a folder may hold a file of 1 MiB; reading that as a manifest cost tens of
 * milliseconds, and no manifest is a hundredth of it).
 *
 * Characters: only ASCII outside strings and comments, and no carriage return, U+2028 or U+2029 anywhere (JavaScript ends a
 * `//` comment at those, a reader that does not is a reader that disagrees with the engine).
 */

/** The longest `manifest.ts` that is read at all: 64 KiB of text is a manifest of hundreds of routes. */
export const MAX_MANIFEST_CHARS = 64 * 1024;

/** The builders a manifest may call, and the only specifiers it may import them from. */
export const SDK_BUILDERS: ReadonlySet<string> = new Set([
  'definePlugin',
  'route',
  'verb',
  'panel',
  'settingsTab',
  'screen',
  'tool',
  'renderer',
  'appAction',
  'cap',
  'audit',
]);
const SDK_SPECIFIERS: ReadonlySet<string> = new Set(['@ferretry/kernel/manifest', '@ferretry/core-gate/contract']);

const NUMBER = /^-?\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/u;
const IDENTIFIER = /^[A-Za-z_$][\w$]*/u;
const PUNCTUATION = '{}[](),:;';
const ROUTE_KEY = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S*)$/u;
const MAX_DEPTH = 40;
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
  ['b', '\b'],
  ['f', '\f'],
  ['v', '\v'],
  ['\\', '\\'],
  ["'", "'"],
  ['"', '"'],
  ['`', '`'],
  ['/', '/'],
]);

type Piece = { readonly kind: 'word' | 'string' | 'number' | 'punct'; readonly text: string };
type Fields = Record<string, unknown>;

/** A refusal: the sentence the owner or the author reads. */
class Refused extends Error {}
const refuse = (message: string): never => {
  throw new Refused(message);
};

const codePoint = (char: string): string =>
  `U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}`;

/** The character a backslash escape in a string stands for, and where the string continues. */
function escaped(source: string, at: number): { readonly text: string; readonly next: number } {
  const code = source[at + 1] ?? '';
  const simple = ESCAPES.get(code);
  if (simple !== undefined) return { text: simple, next: at + 2 };
  if (code === '0' && !/\d/u.test(source[at + 2] ?? '')) return { text: '\0', next: at + 2 };
  const hex =
    code === 'x'
      ? /^[0-9a-fA-F]{2}/u.exec(source.slice(at + 2))
      : code === 'u'
        ? (/^\{([0-9a-fA-F]{1,6})\}/u.exec(source.slice(at + 2)) ?? /^[0-9a-fA-F]{4}/u.exec(source.slice(at + 2)))
        : null;
  const digits = hex?.[1] ?? hex?.[0];
  const value = digits === undefined ? Number.NaN : Number.parseInt(digits, 16);
  if (hex === null || !(value <= 0x10ffff)) return refuse(`the escape \\${code} in a string is not allowed`);
  return { text: String.fromCodePoint(value), next: at + 2 + hex[0].length };
}

/** The end of a quoted string that starts at `at`, with the text it holds. */
function stringAt(source: string, at: number): { readonly text: string; readonly next: number } {
  const quote = source[at] as string;
  let text = '';
  let cursor = at + 1;
  while (cursor < source.length && source[cursor] !== quote) {
    const char = source[cursor] as string;
    if (char === '\\') {
      const piece = escaped(source, cursor);
      text += piece.text;
      cursor = piece.next;
    } else if (quote !== '`' && char === '\n') return refuse('a string runs past the end of its line');
    else if (quote === '`' && char === '$' && source[cursor + 1] === '{')
      return refuse('a template string substitutes a value; write the text out');
    else {
      text += char;
      cursor += 1;
    }
  }
  if (cursor >= source.length) return refuse('a string is never closed');
  return { text, next: cursor + 1 };
}

/** Line terminators other than `\n` (CR, U+2028, U+2029) and the control characters: refused wherever they appear. */
function forbiddenIn(source: string): string | undefined {
  for (const char of source) {
    const code = char.codePointAt(0) as number;
    if (
      code === 0x0d ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x7f ||
      (code < 0x20 && code !== 0x0a && code !== 0x09)
    )
      return char;
  }
  return undefined;
}

function tokens(source: string): readonly Piece[] {
  const forbidden = forbiddenIn(source);
  if (forbidden !== undefined)
    refuse(
      `${codePoint(forbidden)} is not allowed anywhere in a manifest (line ends are \\n only: a comment may end in a place a reader would not look)`,
    );
  const out: Piece[] = [];
  let at = 0;
  while (at < source.length) {
    const char = source[at] as string;
    const rest = source.slice(at);
    if (char === ' ' || char === '\t' || char === '\n') at += 1;
    else if (rest.startsWith('//')) {
      const end = source.indexOf('\n', at);
      at = end === -1 ? source.length : end;
    } else if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', at + 2);
      if (end === -1) return refuse('a comment is never closed');
      at = end + 2;
    } else if (char === "'" || char === '"' || char === '`') {
      const read = stringAt(source, at);
      out.push({ kind: 'string', text: read.text });
      at = read.next;
    } else if (PUNCTUATION.includes(char)) {
      out.push({ kind: 'punct', text: char });
      at += 1;
    } else {
      const number = NUMBER.exec(rest);
      const word = IDENTIFIER.exec(rest);
      if (number !== null) {
        out.push({ kind: 'number', text: number[0] });
        at += number[0].length;
      } else if (word !== null) {
        out.push({ kind: 'word', text: word[0] });
        at += word[0].length;
      } else {
        const point = String.fromCodePoint(source.codePointAt(at) as number);
        return refuse(
          `${point.charCodeAt(0) < 128 ? `"${point}"` : codePoint(point)} is not allowed: a manifest holds only literals and the SDK's builders`,
        );
      }
    }
  }
  return out;
}

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const fieldsOf = (value: unknown, what: string): Fields =>
  isFields(value) ? value : refuse(`${what} must be an object`);
const optionsOf = (value: unknown, what: string): Fields => (value === undefined ? {} : fieldsOf(value, what));
const textOf = (value: unknown, what: string): string =>
  typeof value === 'string' ? value : refuse(`${what} must be text`);

interface Builder {
  readonly min: number;
  readonly max: number;
  readonly make: (args: readonly unknown[]) => unknown;
}

/** The SDK's builders, restated as plain functions over plain data (`@ferretry/kernel/manifest`; `core-gate` for `cap`, `audit`). */
const BUILDERS: ReadonlyMap<string, Builder> = new Map<string, Builder>([
  [
    'route',
    {
      min: 2,
      max: 2,
      make: ([key, descriptor]) => {
        const text = textOf(key, 'a route key');
        const parsed = ROUTE_KEY.exec(text);
        if (parsed === null) return refuse(`route key ${JSON.stringify(text)} is not METHOD /path`);
        return { ...fieldsOf(descriptor, 'a route'), method: parsed[1], path: parsed[2], key: text };
      },
    },
  ],
  [
    'verb',
    {
      min: 1,
      max: 2,
      make: ([line, options]) => ({ ...optionsOf(options, 'verb options'), verb: textOf(line, 'a verb') }),
    },
  ],
  ['tool', { min: 2, max: 2, make: ([name, d]) => ({ ...fieldsOf(d, 'a tool'), name: textOf(name, 'a tool name') }) }],
  ['screen', { min: 2, max: 2, make: ([id, o]) => ({ ...fieldsOf(o, 'a screen'), id: textOf(id, 'a screen id') }) }],
  [
    'panel',
    {
      min: 2,
      max: 2,
      make: ([slot, o]) => {
        const options = fieldsOf(o, 'a panel');
        return { slot: textOf(slot, 'a panel slot'), id: options.id, order: options.order };
      },
    },
  ],
  [
    'settingsTab',
    { min: 2, max: 2, make: ([id, o]) => ({ ...fieldsOf(o, 'a settings tab'), id: textOf(id, 'a settings tab id') }) },
  ],
  [
    'renderer',
    {
      min: 2,
      max: 2,
      make: ([kind, o]) => {
        const options = fieldsOf(o, 'a renderer');
        if (kind === 'ask') return { kind, source: options.source, key: `ask:${String(options.source)}` };
        if (kind === 'reference') return { kind, prefix: options.prefix, key: `reference:${String(options.prefix)}` };
        return refuse('a renderer is "ask" or "reference"');
      },
    },
  ],
  [
    'appAction',
    { min: 2, max: 2, make: ([id, o]) => ({ ...fieldsOf(o, 'an app action'), id: textOf(id, 'an action id') }) },
  ],
  [
    'cap',
    {
      min: 2,
      max: 3,
      make: ([capability, axis, o]) => ({ capability, axis, ...optionsOf(o, 'cap options') }),
    },
  ],
  ['audit', { min: 1, max: 1, make: ([kind]) => ({ record: kind }) }],
]);

/** Reads the tokens of one expression. */
class Reader {
  #at = 0;
  constructor(private readonly pieces: readonly Piece[]) {}

  get done(): boolean {
    return this.#at >= this.pieces.length;
  }

  peek(): Piece | undefined {
    return this.pieces[this.#at];
  }

  next(): Piece {
    const piece = this.pieces[this.#at];
    if (piece === undefined) return refuse('the manifest ends too early');
    this.#at += 1;
    return piece;
  }

  /** Takes the punctuation mark when it is next. */
  take(mark: string): boolean {
    const piece = this.peek();
    if (piece?.kind === 'punct' && piece.text === mark) {
      this.#at += 1;
      return true;
    }
    return false;
  }

  expect(mark: string): void {
    if (!this.take(mark)) {
      const found = this.peek();
      refuse(`expected "${mark}" but found ${found === undefined ? 'the end of the file' : `"${found.text}"`}`);
    }
  }

  /** `a, b, c` up to the closing mark, a trailing comma allowed. */
  list<T>(close: string, one: () => T): T[] {
    const items: T[] = [];
    while (!this.take(close)) {
      items.push(one());
      if (!this.take(',')) {
        this.expect(close);
        break;
      }
    }
    return items;
  }

  value(depth: number): unknown {
    if (depth > MAX_DEPTH) return refuse('the manifest nests too deeply');
    const piece = this.next();
    if (piece.kind === 'string') return piece.text;
    if (piece.kind === 'number') return this.#number(piece.text);
    if (piece.kind === 'punct') {
      if (piece.text === '[') return this.list(']', () => this.value(depth + 1));
      if (piece.text === '{') return this.#object(depth);
      return refuse(`"${piece.text}" is not allowed here: a manifest holds only literals and the SDK's builders`);
    }
    if (piece.text === 'true') return true;
    if (piece.text === 'false') return false;
    if (piece.text === 'null') return null;
    const builder = BUILDERS.get(piece.text);
    if (builder !== undefined && this.take('(')) return this.#call(piece.text, builder, depth);
    return refuse(
      `"${piece.text}" is not allowed: a manifest holds only literals and the SDK's builders (${[...SDK_BUILDERS].join(', ')})`,
    );
  }

  #number(text: string): number {
    const value = Number(text.replaceAll('_', ''));
    return Number.isFinite(value) ? value : refuse(`the number ${text} is not finite`);
  }

  #call(name: string, builder: Builder, depth: number): unknown {
    const args = this.list(')', () => this.value(depth + 1));
    if (args.length < builder.min || args.length > builder.max)
      return refuse(
        `${name}( … ) takes ${builder.min === builder.max ? String(builder.min) : `${builder.min} or ${builder.max}`} arguments`,
      );
    return builder.make(args);
  }

  #object(depth: number): Fields {
    const out: Fields = {};
    this.list('}', () => {
      const key = this.next();
      if (key.kind !== 'string' && key.kind !== 'word')
        return refuse(`"${key.text}" cannot be a name in an object: a name is text or a plain word`);
      if (key.text === '__proto__') return refuse('"__proto__" cannot be a name in a manifest');
      if (Object.hasOwn(out, key.text)) return refuse(`"${key.text}" is written twice in one object`);
      this.expect(':');
      Object.defineProperty(out, key.text, {
        value: this.value(depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
      return undefined;
    });
    return out;
  }
}

/** `import { a, b } from '<spec>';` lines: the SDK and only its builders. */
function imports(reader: Reader): void {
  while (reader.peek()?.text === 'import' && reader.peek()?.kind === 'word') {
    reader.next();
    if (!reader.take('{'))
      refuse(`manifest.ts may import only the SDK builders: import { … } from '@ferretry/kernel/manifest'`);
    const names = reader.list('}', () => {
      const name = reader.next();
      return name.kind === 'word' ? name.text : refuse(`"${name.text}" is not a builder the SDK offers`);
    });
    const from = reader.next();
    const specifier = reader.next();
    if (from.text !== 'from' || specifier.kind !== 'string')
      refuse('an import is: import { builders } from "<the SDK>"');
    if (!SDK_SPECIFIERS.has(specifier.text))
      refuse(`manifest.ts may import only the SDK (${[...SDK_SPECIFIERS].join(', ')}), not "${specifier.text}"`);
    const unknown = names.find(name => !SDK_BUILDERS.has(name));
    if (unknown !== undefined) refuse(`"${unknown}" is not a builder the SDK offers`);
    reader.take(';');
  }
}

export type ReadManifest =
  | { readonly ok: true; readonly manifest: unknown }
  | { readonly ok: false; readonly error: string };

/**
 * The manifest `manifest.ts` declares, built straight from its tokens, or the sentence that says why it is not data. Pure:
 * nothing is evaluated, imported or run, whatever the text holds.
 */
export function readManifest(source: string): ReadManifest {
  if (source.length > MAX_MANIFEST_CHARS)
    return {
      ok: false,
      error: `manifest.ts is longer than ${String(MAX_MANIFEST_CHARS / 1024)} KiB; it is a short declaration of the plugin, and it is read on the daemon's main loop`,
    };
  try {
    const reader = new Reader(tokens(source));
    imports(reader);
    if (reader.done) return refuse('manifest.ts must export the plugin: export default definePlugin({ … })');
    const lead = reader.next();
    const word = reader.next();
    if (lead.text !== 'export' || word.text !== 'default')
      return refuse('manifest.ts may hold only the SDK import and the default export');
    const call = reader.next();
    if (call.text !== 'definePlugin' || call.kind !== 'word')
      return refuse('the default export must be a single definePlugin( … ) call');
    reader.expect('(');
    const manifest = reader.value(1);
    if (!isFields(manifest)) return refuse('definePlugin( … ) takes the plugin as an object');
    reader.take(',');
    reader.expect(')');
    reader.take(';');
    if (!reader.done) return refuse('a manifest is one expression: nothing may follow definePlugin( … )');
    return { ok: true, manifest };
  } catch (error) {
    // Anything the reader did not expect is a refusal too: what it cannot read it does not use.
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

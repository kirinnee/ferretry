/**
 * A SHELL COMMAND, READ into the simple commands it would run, in order: quotes, pipes, `&&` and `;`, redirects, heredocs, `$( )`,
 * loops, `if`, `case` and functions. It runs nothing and looks at nothing: what only the shell could know (a variable, a glob, an answer of a command)
 * stays marked in the word, and the judge (`judge.ts`) decides what that means.
 *
 * It is a reader, no shell: what it cannot read is `undefined`, and the judge then asks. Pure and total.
 */

/** One piece of a word. `text` is as typed, its quotes taken off; the rest is what only the running shell would know. */
export type Part =
  | { readonly kind: 'text'; readonly text: string }
  /** `*`, `?` or `[…]` outside quotes. */
  | { readonly kind: 'glob'; readonly text: string }
  /** `$name`, `${name…}`; `rest` is what stood behind the name inside the braces. */
  | { readonly kind: 'variable'; readonly name: string; readonly rest: string }
  /** `$( … )`, backticks, `<( … )`: `script` is what stands inside, already read as commands of its own before this one. */
  | { readonly kind: 'answer'; readonly script: string };

export interface Word {
  readonly parts: readonly Part[];
  /** A part of it stood in quotes, so it is never a keyword or an operator. */
  readonly quoted: boolean;
}

interface Redirect {
  /** `>`, `>>`, `<`, `<>`, `>|`, `&>`, `&>>`, `<<<`. */
  readonly op: string;
  readonly target: Word;
}

export interface SimpleCommand {
  readonly kind: 'command';
  readonly assigned: readonly { readonly name: string; readonly value: Word }[];
  readonly words: readonly Word[];
  readonly redirects: readonly Redirect[];
  /** The text of its heredoc. */
  readonly heredoc?: string;
  /** It reads what the command before it in the list writes. */
  readonly piped: boolean;
}

/** `for name in words`: the values the name takes. */
interface Loop {
  readonly kind: 'loop';
  readonly name: string;
  readonly values: readonly Word[];
}
interface Defined {
  readonly kind: 'function';
  readonly name: string;
}
/** A subshell begins or ends: a `cd` inside it does not outlive it. */
interface Bracket {
  readonly kind: 'open' | 'close';
}

export type Step = SimpleCommand | Loop | Defined | Bracket;

/** How deep `$( $( … ) )` is read. */
const MAX_DEPTH = 8;
/** The longest text read as a command: a longer one is not looked at. */
export const MAX_SCRIPT = 64 * 1024;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*/u;
/** Words that only shape what follows: the next word stands where a command stands. */
const SHAPES: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'while',
  'until',
  'do',
  'done',
  'esac',
  '{',
  '}',
  '!',
  'time',
  'coproc',
]);

class Unreadable extends Error {}

/** A `{` outside quotes: only there does the shell open `{a,b}`. */
export const OPENS = '\u{E010}';
export const closed = (text: string): string => text.replaceAll(OPENS, '{');

/** The word as plain text when nothing in it is left to the shell. */
export const plainText = (word: Word): string | undefined => {
  let text = '';
  for (const part of word.parts) {
    if (part.kind !== 'text') return undefined;
    text += part.text;
  }
  return closed(text);
};

class Reader {
  private at = 0;
  private readonly steps: Step[] = [];
  /** Heredocs whose body begins behind the next line break. */
  private waiting: { readonly tag: string; readonly strip: boolean; readonly live: boolean; body?: string }[] = [];

  constructor(
    private readonly source: string,
    private readonly depth: number,
  ) {
    if (depth > MAX_DEPTH) throw new Unreadable();
  }

  read(): readonly Step[] {
    this.list(undefined);
    if (this.at < this.source.length) throw new Unreadable();
    return this.steps;
  }

  private get next(): string | undefined {
    return this.source[this.at];
  }

  private sees(text: string): boolean {
    return this.source.startsWith(text, this.at);
  }

  /** Blanks, continued lines and comments between words; never a line break. */
  private blanks(): void {
    for (;;) {
      if (this.sees('\\\n')) this.at += 2;
      else if (this.next === ' ' || this.next === '\t' || this.next === '\r') this.at += 1;
      else if (this.sees('#')) while (this.next !== undefined && this.next !== '\n') this.at += 1;
      else return;
    }
  }

  private lineBreak(): void {
    this.at += 1;
    for (const heredoc of this.waiting) {
      const lines: string[] = [];
      for (;;) {
        if (this.at >= this.source.length) break;
        const end = this.source.indexOf('\n', this.at);
        const line = this.source.slice(this.at, end === -1 ? undefined : end);
        this.at = end === -1 ? this.source.length : end + 1;
        if ((heredoc.strip ? line.replace(/^\t+/u, '') : line) === heredoc.tag) break;
        lines.push(line);
      }
      heredoc.body = lines.join('\n');
    }
    this.waiting = [];
  }

  /** Commands up to `closing` (`)`), or to the end. */
  private list(closing: ')' | undefined): void {
    let piped = false;
    for (;;) {
      this.blanks();
      const char = this.next;
      if (char === undefined) {
        if (closing !== undefined) throw new Unreadable();
        return;
      }
      if (char === ')') {
        if (closing === undefined) throw new Unreadable();
        return;
      }
      if (char === '\n') {
        this.lineBreak();
        continue;
      }
      if (char === ';' || char === '&' || char === '|') {
        if (this.sees('&>')) {
          piped = this.command(piped);
          continue;
        }
        piped = char === '|' && !this.sees('||');
        while (this.next === char) this.at += 1;
        if (piped && this.next === '&') this.at += 1;
        continue;
      }
      piped = this.command(piped);
    }
  }

  private subshell(): void {
    this.at += 1;
    this.steps.push({ kind: 'open' });
    this.list(')');
    this.at += 1;
    this.steps.push({ kind: 'close' });
  }

  /** One command, with what it is made of; answers `false`, for what follows is no longer piped into. */
  private command(piped: boolean): false {
    if (this.sees('((')) {
      this.arithmetic();
      return false;
    }
    if (this.next === '(') {
      this.subshell();
      return false;
    }
    const assigned: { name: string; value: Word }[] = [];
    const words: Word[] = [];
    const redirects: Redirect[] = [];
    const heredocs: { body?: string; readonly live: boolean }[] = [];
    let inTest = false;
    for (;;) {
      this.blanks();
      const char = this.next;
      if (char === undefined || char === '\n') break;
      if (inTest && (char === '&' || char === '|' || char === '(' || char === ')' || char === '<' || char === '>')) {
        this.at += 1;
        continue;
      }
      if (char === ';' || char === '|' || char === ')') break;
      if (char === '&' && !this.sees('&>')) break;
      const redirect = this.redirect();
      if (redirect !== undefined) {
        if ('body' in redirect) heredocs.push(redirect.body);
        else if (redirect.target !== undefined) redirects.push({ op: redirect.op, target: redirect.target });
        continue;
      }
      if (char === '(' && words.length + assigned.length + redirects.length + heredocs.length === 0) {
        // Behind `do`, `then` or `!`.
        if (this.sees('((')) this.arithmetic();
        else this.subshell();
        return false;
      }
      if (char === '(') {
        // `name() { … }`: the body is read as commands that run, for it is written to be run.
        const name = words.length === 1 && assigned.length === 0 ? plainText(words[0] as Word) : undefined;
        if (name === undefined || !/^\(\s*\)/u.test(this.source.slice(this.at))) throw new Unreadable();
        this.at = this.source.indexOf(')', this.at) + 1;
        this.steps.push({ kind: 'function', name });
        return false;
      }
      const set = words.length === 0 ? this.assignment() : undefined;
      if (set !== undefined) {
        assigned.push(set);
        continue;
      }
      const word = this.word();
      const text = word.quoted ? undefined : plainText(word);
      if (words.length === 0 && text !== undefined) {
        if (SHAPES.has(text)) {
          if (redirects.length + assigned.length > 0) throw new Unreadable();
          continue;
        }
        if (text === 'for' || text === 'select') return this.loop();
        if (text === 'case') return this.cases();
        if (text === 'function') {
          this.blanks();
          this.steps.push({ kind: 'function', name: plainText(this.word()) ?? '' });
          this.blanks();
          if (/^\(\s*\)/u.test(this.source.slice(this.at))) this.at = this.source.indexOf(')', this.at) + 1;
          return false;
        }
        if (text === '[[') inTest = true;
      }
      if (text === ']]') inTest = false;
      words.push(word);
    }
    if (words.length + assigned.length + redirects.length + heredocs.length === 0) return false;
    // The body of a heredoc stands behind the end of this line: it is taken when the line is over.
    const command = { kind: 'command' as const, assigned, words, redirects, piped };
    if (heredocs.length === 0) this.steps.push(command);
    else this.withHeredoc(command, heredocs);
    return false;
  }

  /** The body comes later in the text than the command, so it is looked up now: the reader goes on behind the command itself. */
  private withHeredoc(
    command: Omit<SimpleCommand, 'heredoc'>,
    heredocs: readonly { body?: string; readonly live: boolean }[],
  ): void {
    const back = this.at;
    const end = this.lineEnd();
    if (end !== undefined) {
      const kept = this.waiting;
      this.at = end;
      this.lineBreak();
      this.waiting = kept;
      this.at = back;
    }
    const text = heredocs.map(each => each.body ?? '').join('\n');
    for (const each of heredocs) if (each.live) this.answersIn(each.body ?? '');
    this.steps.push({ ...command, heredoc: text });
  }

  /** Where the line that is being read ends, quotes and `$( )` respected. */
  private lineEnd(): number | undefined {
    const kept = this.steps.length;
    const back = this.at;
    try {
      while (this.next !== undefined && this.next !== '\n') {
        if (this.sees('\\\n')) this.at += 2;
        else if (/[\s;&|()<>#]/u.test(this.next)) this.at += 1;
        else this.word();
      }
      return this.next === '\n' ? this.at : undefined;
    } finally {
      this.at = back;
      this.steps.length = kept;
    }
  }

  /** `$( )` in a text the shell would fill in (a heredoc with a bare tag). */
  private answersIn(text: string): void {
    const inner = new Reader(text, this.depth + 1);
    while (inner.next !== undefined) {
      if (inner.next === '\\') inner.at += 2;
      else if (inner.next === '$' || inner.next === '`') inner.dollar();
      else inner.at += 1;
    }
    this.steps.push(...inner.steps);
  }

  /** `(( … ))`: a sum. A `$( )` in it is read; brackets that do not close together are two subshells, which is left unread. */
  private arithmetic(): void {
    this.pattern(2);
  }

  /** From an opening bracket to the one that closes it; `together`: so many must close side by side. */
  private pattern(together = 1): void {
    let open = 0;
    do {
      const char = this.next;
      if (char === undefined) throw new Unreadable();
      if (char === '$' || char === '`') {
        this.dollar();
        continue;
      }
      if (char === '(') open += 1;
      if (char === ')') {
        open -= 1;
        if (open === 1 && together === 2 && this.source[this.at + 1] !== ')') throw new Unreadable();
      }
      this.at += 1;
    } while (open > 0);
  }

  /** `for name in words` up to its end; what it does each time is read as the commands that follow. */
  private loop(): false {
    this.blanks();
    if (this.sees('((')) {
      this.arithmetic();
      return false;
    }
    const name = plainText(this.word());
    if (name === undefined) throw new Unreadable();
    const values: Word[] = [];
    this.blanks();
    while (this.next !== undefined && this.next !== ';' && this.next !== '\n') {
      if (this.next === '&' || this.next === '|' || this.next === ')') throw new Unreadable();
      values.push(this.word());
      this.blanks();
    }
    this.steps.push({ kind: 'loop', name, values: values.slice(1) });
    return false;
  }

  /** `case word in pattern) … ;; esac`: every branch is read as if it ran. */
  private cases(): false {
    this.blanks();
    this.word();
    for (;;) {
      this.blanks();
      if (this.next === '\n') this.lineBreak();
      else break;
    }
    if (plainText(this.word()) !== 'in') throw new Unreadable();
    for (;;) {
      this.blanks();
      if (this.next === undefined) throw new Unreadable();
      if (this.next === '\n' || this.next === ';' || this.next === '&') {
        if (this.next === '\n') this.lineBreak();
        else this.at += 1;
        continue;
      }
      if (/^esac(?![\w-])/u.test(this.source.slice(this.at, this.at + 5))) {
        this.at += 4;
        return false;
      }
      // The pattern, up to its bracket.
      if (this.next === '(') this.at += 1;
      while (this.next !== undefined && this.next !== ')') {
        if (/[\s|]/u.test(this.next)) this.at += 1;
        else this.word();
      }
      if (this.next === undefined) throw new Unreadable();
      this.at += 1;
      this.branch();
    }
  }

  /** The commands of one branch: up to `;;`, `;&` or `esac`. */
  private branch(): void {
    let piped = false;
    for (;;) {
      this.blanks();
      if (this.next === undefined) throw new Unreadable();
      if (this.sees(';;') || this.sees(';&')) return;
      if (/^esac(?![\w-])/u.test(this.source.slice(this.at, this.at + 5))) return;
      if (this.next === ')') throw new Unreadable();
      if (this.next === '\n') this.lineBreak();
      else if (this.next === ';') this.at += 1;
      else if (this.next === '|' || (this.next === '&' && !this.sees('&>'))) {
        const char = this.next;
        piped = char === '|' && !this.sees('||');
        while (this.next === char) this.at += 1;
      } else piped = this.command(piped);
    }
  }

  private assignment(): { name: string; value: Word } | undefined {
    const rest = this.source.slice(this.at, this.at + 200);
    const found = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]\s]*\])?\+?=/u.exec(rest);
    if (found === null) return undefined;
    this.at += found[0].length;
    const name = found[1] as string;
    if (this.sees('(')) {
      // A list: its words are read (they may hold `$( )`), its value is nothing the judge follows.
      this.at += 1;
      for (;;) {
        this.blanks();
        if (this.next === undefined) throw new Unreadable();
        if (this.next === '\n') this.lineBreak();
        else if (this.next === ')') break;
        else this.word();
      }
      this.at += 1;
      return { name, value: { parts: [{ kind: 'variable', name: '@', rest: '' }], quoted: false } };
    }
    if (this.next === undefined || /[\s;&|)]/u.test(this.next)) return { name, value: { parts: [], quoted: false } };
    return { name, value: this.word() };
  }

  private redirect():
    | { readonly op: string; readonly target?: Word }
    | { readonly body: { body?: string; readonly live: boolean } }
    | undefined {
    const found = /^(?:\d+|\{\w+\})?(&>>|&>|<<<|<<-|<<|<>|>>|>\||<&|>&|<|>)/u.exec(
      this.source.slice(this.at, this.at + 24),
    );
    if (found === null) return undefined;
    const op = found[1] as string;
    if ((op === '<' || op === '>') && this.source[this.at + found[0].length] === '(') {
      if (found[0].length > 1) throw new Unreadable();
      return undefined;
    }
    this.at += found[0].length;
    this.blanks();
    if (op === '<<' || op === '<<-') {
      const tag = this.word();
      const text = plainText(tag);
      if (text === undefined) throw new Unreadable();
      const heredoc = { tag: text, strip: op === '<<-', live: !tag.quoted };
      this.waiting.push(heredoc);
      return { body: heredoc };
    }
    if (this.next === undefined || this.next === '\n') throw new Unreadable();
    const target = this.word();
    // `2>&1`, `>&-`: another number, never a file.
    if (op.endsWith('&') && /^(?:\d+-?|-)$/u.test(plainText(target) ?? '')) return { op };
    return { op: op === '>&' ? '&>' : op, target };
  }

  private word(): Word {
    const parts: Part[] = [];
    let quoted = false;
    const add = (part: Part): void => {
      const last = parts.at(-1);
      if (part.kind === 'text' && last?.kind === 'text')
        parts[parts.length - 1] = { kind: 'text', text: last.text + part.text };
      else parts.push(part);
    };
    const from = this.at;
    // The test commands are names, no pattern.
    const test = /^\[\[?(?=\s)/u.exec(this.source.slice(from, from + 3))?.[0];
    if (test !== undefined) {
      this.at += test.length;
      return { parts: [{ kind: 'text', text: test }], quoted: false };
    }
    for (;;) {
      const char = this.next;
      if (char === undefined || /[\s;&|)]/u.test(char)) break;
      if ((char === '<' || char === '>') && this.source[this.at + 1] === '(' && this.at === from) {
        this.at += 1;
        add(this.inBrackets());
        continue;
      }
      if (char === '<' || char === '>') break;
      if (char === '(') {
        // `@(a|b)` and its kind: a pattern.
        if (!/[@?*+!]$/u.test(this.source.slice(from, this.at))) break;
        this.pattern();
        // The sign in front belongs to it: `!(keep)` is no name that begins with `!`.
        const last = parts.pop();
        if (last?.kind === 'text' && last.text.length > 1) parts.push({ kind: 'text', text: last.text.slice(0, -1) });
        add({ kind: 'glob', text: '*' });
      } else if (char === "'") {
        quoted = true;
        const end = this.source.indexOf("'", this.at + 1);
        if (end === -1) throw new Unreadable();
        add({ kind: 'text', text: this.source.slice(this.at + 1, end) });
        this.at = end + 1;
      } else if (char === '"') {
        quoted = true;
        this.at += 1;
        this.quotes(add);
      } else if (char === '\\') {
        quoted = true;
        if (this.source[this.at + 1] !== '\n') add({ kind: 'text', text: this.source[this.at + 1] ?? '' });
        this.at += 2;
      } else if (char === '$' && this.source[this.at + 1] === "'") {
        quoted = true;
        this.at += 2;
        add({ kind: 'text', text: this.escapes() });
      } else if (char === '$' && this.source[this.at + 1] === '"') this.at += 1;
      else if (char === '$' || char === '`') add(this.dollar());
      else if (char === '*' || char === '?' || (char === '[' && this.source.indexOf(']', this.at) !== -1)) {
        add({ kind: 'glob', text: char });
        this.at += 1;
      } else {
        add({ kind: 'text', text: char === '{' ? OPENS : char });
        this.at += 1;
      }
    }
    if (this.at === from) throw new Unreadable();
    return { parts, quoted };
  }

  /** What stands in `"…"`, its opening quote taken. */
  private quotes(add: (part: Part) => void): void {
    add({ kind: 'text', text: '' });
    for (;;) {
      const char = this.next;
      if (char === undefined) throw new Unreadable();
      if (char === '"') {
        this.at += 1;
        return;
      }
      if (char === '\\') {
        const next = this.source[this.at + 1];
        if (next !== '\n')
          add({ kind: 'text', text: next !== undefined && '$`"\\'.includes(next) ? next : `\\${next}` });
        this.at += 2;
      } else if (char === '$' || char === '`') add(this.dollar());
      else {
        add({ kind: 'text', text: char });
        this.at += 1;
      }
    }
  }

  /** `$'…'`, its opening taken: the escapes a path or a name could hide in are turned back. */
  private escapes(): string {
    let text = '';
    for (;;) {
      const char = this.next;
      if (char === undefined) throw new Unreadable();
      this.at += 1;
      if (char === "'") return text;
      if (char !== '\\') {
        text += char;
        continue;
      }
      const coded = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3}))/u.exec(
        this.source.slice(this.at, this.at + 5),
      );
      if (coded !== null) {
        const [all, hex, wide, eight] = coded;
        text += String.fromCharCode(Number.parseInt(hex ?? wide ?? (eight as string), eight === undefined ? 16 : 8));
        this.at += all.length;
        continue;
      }
      const next = this.next ?? '';
      text += { n: '\n', t: '\t', r: '\r' }[next] ?? next;
      this.at += 1;
    }
  }

  private dollar(): Part {
    if (this.next === '`') {
      let end = this.at + 1;
      while (this.source[end] !== '`') {
        if (end >= this.source.length) throw new Unreadable();
        end += this.source[end] === '\\' ? 2 : 1;
      }
      const script = this.source.slice(this.at + 1, end).replace(/\\([`$\\])/gu, (_all, char: string) => char);
      this.at = end + 1;
      return this.answer(script);
    }
    this.at += 1;
    if (this.sees('((')) {
      this.arithmetic();
      return { kind: 'text', text: '0' };
    }
    if (this.next === '(') return this.inBrackets();
    if (this.next === '{') return this.braces();
    const name = NAME.exec(this.source.slice(this.at, this.at + 200))?.[0];
    if (name !== undefined) {
      this.at += name.length;
      return { kind: 'variable', name, rest: '' };
    }
    if (this.next !== undefined && /[0-9@*#?$!_-]/u.test(this.next)) {
      this.at += 1;
      return { kind: 'variable', name: this.source[this.at - 1] as string, rest: '' };
    }
    return { kind: 'text', text: '$' };
  }

  /** `( … )` whose answer is used: the reader stands on the bracket. */
  private inBrackets(): Part {
    const from = this.at + 1;
    this.at = from;
    this.steps.push({ kind: 'open' });
    this.list(')');
    this.steps.push({ kind: 'close' });
    this.at += 1;
    return { kind: 'answer', script: this.source.slice(from, this.at - 1) };
  }

  private answer(script: string): Part {
    this.steps.push({ kind: 'open' }, ...new Reader(script, this.depth + 1).read(), { kind: 'close' });
    return { kind: 'answer', script };
  }

  /** `${…}`, the reader on its brace. A `$( )` in it is read as well. */
  private braces(): Part {
    this.at += 1;
    const from = this.at;
    let open = 1;
    while (open > 0) {
      const char = this.next;
      if (char === undefined) throw new Unreadable();
      if (char === '\\') this.at += 2;
      else if (char === '$' || char === '`') this.dollar();
      else {
        if (char === '{') open += 1;
        if (char === '}') open -= 1;
        this.at += 1;
      }
    }
    const inner = this.source.slice(from, this.at - 1);
    const name = NAME.exec(inner)?.[0];
    if (name === undefined) return { kind: 'variable', name: '@', rest: inner };
    return { kind: 'variable', name, rest: inner.slice(name.length) };
  }
}

/** The commands of a script in the order they are written, or `undefined` when it cannot be read. */
export function readShell(script: string): readonly Step[] | undefined {
  if (script.length > MAX_SCRIPT || script.includes('\0')) return undefined;
  try {
    return new Reader(script, 0).read();
  } catch {
    // Not to be read, or nested past what the reader can hold.
    return undefined;
  }
}

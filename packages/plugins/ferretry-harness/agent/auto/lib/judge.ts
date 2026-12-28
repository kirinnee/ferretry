/**
 * WHAT A SHELL COMMAND WOULD DO, judged before it runs: the first rule it meets, or none. It walks the commands of `readShell` in order, keeps
 * what a shell would keep (the folder it stands in, the variables the text itself sets, the functions it writes) and asks `programs.ts`
 * about each. What it cannot know, it does not guess: an unknown program, a name in a variable and a text it cannot read each ask.
 *
 * It is a help and no lock: a script of the project may do anything. Pure; what only the disk knows (where a link leads, which branch
 * stands here) is handed back in `relies` and `push`, and `adapters/disk.ts` looks at it.
 */
import { isProxyVariableName } from '@ferretry/std';
import { absolute, holdsKey, own, type Place, removing, UNKNOWN, within, writing } from './places.ts';
import { PROGRAMS } from './programs.ts';
import { releases } from './run.ts';
import type { AutoRule as Rule } from '../../../contract/index.ts';
import { type Part, plainText, readShell, type SimpleCommand, type Step, type Word } from './shell-read.ts';

/** One word as the program gets it, as far as the text says. */
export interface Arg {
  /** Its text, with {@link UNKNOWN} for every piece only the running shell knows. */
  readonly text: string;
  /** Nothing in it is unknown and no glob stands in it. */
  readonly known: boolean;
}

/** What a push names. Which branch stands here, which remotes there are and which branch is the main one is the disk's to say. */
export interface Push {
  /** Where the command stands. */
  readonly folder: string;
  readonly remote?: string;
  readonly branch?: string;
  /** The branch was named alone, so it may be a tag. */
  readonly bare?: true;
}

/** A path as the shell would open it, its `..` still in it, and what is done there. */
export interface Relied {
  readonly path: string;
  readonly act: 'read' | 'write' | 'remove' | 'remove-all' | 'run' | 'link';
}

export interface Verdict {
  readonly rule?: Rule;
  /** The path that made it ask, when another folder of the same repository would not. */
  readonly at?: string;
  /** Paths the answer relies on being where their text says, with what is done there. */
  readonly relies: readonly Relied[];
  readonly pushes: readonly Push[];
}

/** Files named one by one, over which it is many. */
export const MANY_FILES = 20;
const MAX_DEPTH = 6;
const MAX_VALUES = 40;
/** A variable that is said to hold a key by its name. */
const KEY_NAME =
  /(?:^|_)(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH|COOKIE)(?:_|$)/iu;
/** Variables that change what a harmless program does, beyond the ones that move a key. */
const STEERS =
  /^(?:PATH|IFS|ENV|BASH_ENV|SHELLOPTS|BASHOPTS|PROMPT_COMMAND|PS4|EDITOR|VISUAL|PAGER|BROWSER|GIT_.*|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|BUN_(?:OPTIONS|INSTALL|CONFIG.*|PRELOAD)|PYTHON(?:STARTUP|PATH|HOME)|PERL5(?:OPT|LIB)|RUBY(?:OPT|LIB)|JAVA_TOOL_OPTIONS|HOME|ZDOTDIR|SHELL|MAKEFLAGS|npm_config_.*|FY_(?:HOME|URL|TOKEN))$/u;
const HARMLESS_SETTINGS =
  /^(?:GIT_(?:PAGER|TERMINAL_PROMPT|OPTIONAL_LOCKS|LITERAL_PATHSPECS|(?:AUTHOR|COMMITTER)_.*)|PAGER)$/u;

/** Programs a key's path may be handed to: they use or list the file and print nothing of it. */
const NO_PRINT = new Set(
  'bun node deno npm npx bunx pnpm yarn docker podman docker-compose task make just cargo go python python3 pytest uv direnv dotenv source . git touch rm ls eza exa stat test [ [[ chmod mkdir echo printf fy cd export find fd tree wc du diff-so-fancy true false'.split(
    ' ',
  ),
);

/** The rules that ask only for where it is. */
const OUTSIDE: ReadonlySet<Rule> = new Set<Rule>(['write-outside', 'delete-outside']);

export class Found extends Error {
  constructor(
    readonly rule: Rule,
    /** Where, when it is only the place that asks. */
    readonly at?: string,
  ) {
    super(rule);
  }
}

interface Scope {
  cwd: string | undefined;
  vars: Map<string, readonly Arg[]>;
}

const known = (text: string): Arg => ({ text, known: true });
const UNSURE: Arg = { text: UNKNOWN, known: false };

export class Judge {
  private scope: Scope;
  private readonly outer: Scope[] = [];
  private readonly functions = new Set<string>();
  /** Links this command makes: they are not on the disk yet, so nobody can say where they lead. */
  private readonly linked: string[] = [];
  /** Files this command loads from the web: starting one is starting a stranger. */
  readonly loaded = new Set<string>();
  /** A setting of Ferretry was changed: `fy` behind it may speak as somebody else, or to another daemon. */
  fyChanged = false;
  private removed = 0;
  /** What was written into the pipe that the command now read reads from. */
  private upstream: string | undefined;
  readonly relies: Relied[] = [];
  readonly pushes: Push[] = [];

  constructor(
    readonly place: Place,
    private readonly depth = 0,
    from?: Scope,
  ) {
    this.scope = from ?? { cwd: place.folder, vars: new Map([['HOME', [known(place.home)]]]) };
  }

  static of(script: string, place: Place, cwd: string | undefined = place.folder): Verdict {
    return Judge.from(judge => judge.script(script), place, cwd);
  }

  /** What `look` meets first, or what it relies on. */
  static from(look: (judge: Judge) => void, place: Place, cwd: string | undefined): Verdict {
    const judge = new Judge(place, 0, { cwd, vars: new Map([['HOME', [known(place.home)]]]) });
    try {
      look(judge);
    } catch (error) {
      if (error instanceof Found)
        return { rule: error.rule, ...(error.at === undefined ? {} : { at: error.at }), relies: [], pushes: [] };
      throw error;
    }
    return { relies: judge.relies, pushes: judge.pushes };
  }

  stop(rule: Rule, at?: string): never {
    throw new Found(rule, at);
  }

  /** Whether a program is on the list. */
  knows(program: string): boolean {
    return PROGRAMS.has(program);
  }

  /** The folder the command stands in, when the text says it. */
  get cwd(): string | undefined {
    return this.scope.cwd;
  }
  set cwd(folder: string | undefined) {
    this.scope.cwd = folder;
  }
  get pipedFrom(): string | undefined {
    return this.upstream;
  }

  /** A text that is a shell script of its own (`sh -c`, a heredoc for bash): the same rules, from where we stand. */
  script(text: string): void {
    if (this.depth > MAX_DEPTH) this.stop('unread');
    const steps = readShell(text);
    if (steps === undefined) this.stop('unread');
    // Twice: what a loop or a function meets may be set only further down. The second reading knows every value of the first.
    const { cwd } = this.scope;
    this.steps(steps);
    if (!/\b(?:for|while|until|function|select)\b|\(\s*\)/u.test(text)) return;
    this.scope.cwd = cwd;
    this.removed = 0;
    this.steps(steps);
  }

  /** A script text run in a shell of its own: its `cd` and its variables end with it. */
  inner(text: string): void {
    const judge = new Judge(this.place, this.depth + 1, { cwd: this.scope.cwd, vars: new Map(this.scope.vars) });
    judge.fyChanged = this.fyChanged;
    judge.script(text);
    this.relies.push(...judge.relies);
    this.pushes.push(...judge.pushes);
  }

  private steps(steps: readonly Step[]): void {
    for (const step of steps) if (step.kind === 'function') this.functions.add(step.name);
    let before: string | undefined;
    for (const step of steps) {
      if (step.kind === 'open') {
        this.outer.push(this.scope);
        this.scope = { cwd: this.scope.cwd, vars: new Map(this.scope.vars) };
      } else if (step.kind === 'close') this.scope = this.outer.pop() ?? this.scope;
      else if (step.kind === 'loop') {
        const values = this.args(step.values);
        this.setting(step.name, values);
        this.scope.vars.set(step.name, values);
      } else if (step.kind === 'command') {
        this.upstream = step.piped ? (before ?? '') : undefined;
        before = `${step.piped ? `${before ?? ''} ` : ''}${this.command(step)}`;
      }
    }
  }

  /** Judges one command; answers the name of its program. */
  private command(command: SimpleCommand): string {
    for (const { op, target } of command.redirects) {
      if (op === '<<<') {
        this.args([target]);
        continue;
      }
      for (const file of this.args([target])) {
        if (op === '<') this.reads(file);
        else this.writes(file);
      }
    }
    const alone = command.words.length === 0;
    const before = this.fyChanged;
    for (const { name, value } of command.assigned) {
      const values = this.args([value], false);
      this.setting(name, values);
      if (alone) this.keep(name, values.length === 0 ? [known('')] : values);
    }
    if (alone) return '';
    // `NAME=value program`: for that program alone.
    const forOne = this.fyChanged !== before;
    const from = this.scope.cwd;
    const ends = new Set<string | undefined>();
    let program = '';
    for (const [name, ...rest] of this.variants(command.words)) {
      if (name === undefined) continue;
      this.scope.cwd = from;
      this.run(name, rest, command.heredoc);
      ends.add(this.scope.cwd);
      program = name.text;
    }
    // `cd $each`: more than one place to stand in is one place only while all of them are the ferret's own.
    if (ends.size > 1 && ![...ends].every(end => end !== undefined && own(end, this.place))) this.scope.cwd = undefined;
    if (forOne) this.fyChanged = before;
    return program;
  }

  /** The command once for every value its variables may have. Too many to pair: every value stands in at least one. */
  private variants(words: readonly Word[]): readonly (readonly Arg[])[] {
    const options = words.map(word => this.valuesOf(word).map(value => cutUp(value, word)));
    const all = options.reduce((count, each) => count * each.length, 1);
    const most = Math.max(...options.map(each => each.length));
    if (all > MAX_VALUES)
      return Array.from({ length: most }, (_none, at) => options.flatMap(each => each[at % each.length] ?? []));
    return options.reduce<readonly (readonly Arg[])[]>(
      (found, each) => found.flatMap(before => each.map(next => [...before, ...next])),
      [[]],
    );
  }

  /** A variable that is set: one that changes what a program does asks. */
  setting(name: string, values: readonly Arg[]): void {
    if (name.startsWith('FY_')) this.fyChanged = true;
    if (name === 'GIT_INDEX_FILE') {
      this.indexFile(values);
      return;
    }
    if (HARMLESS_SETTINGS.test(name) || (!STEERS.test(name) && !isProxyVariableName(name))) return;
    if (name === 'PATH' && values.every(value => systemPath(value.text))) return;
    if (/_EDITOR$/u.test(name) && values.every(value => /^(?:true|:|cat|)$/u.test(value.text))) return;
    this.stop('steers');
  }

  /** `export name=value`, or a value for one program only (`env`), which the commands behind it do not see. */
  /** Git's list of files: git writes it, so it lies where the ferret may write, and in a `.git` folder only under that name. */
  private indexFile(values: readonly Arg[]): void {
    for (const value of values) {
      if (value.text === '') continue;
      const at = this.path(value);
      if (at === undefined || (/\/\.git(?:\/|$)/u.test(at) && !/\/index[\w.-]*$/u.test(at))) this.stop('steers');
      this.writes(value);
    }
  }

  assign(name: string, value: Arg, stays = true): void {
    this.setting(name, [value]);
    if (stays) this.keep(name, [value]);
  }

  /** A name keeps every value the text gives it: a branch that is not taken leaves the older one. */
  private keep(name: string, values: readonly Arg[]): void {
    const all = [...(this.scope.vars.get(name) ?? []), ...values];
    const each = [...new Map(all.map(value => [value.text, value])).values()];
    this.scope.vars.set(name, each.length > MAX_VALUES ? [UNSURE] : each);
  }

  /** One program with its words: read through when it only starts another. */
  run(name: Arg, args: readonly Arg[], heredoc?: string): void {
    if (!name.known) {
      // `$S/tool.sh`: a program of the ferret's own folder with an unknown end, or no telling.
      const at = this.path(name);
      if (at === undefined || !name.text.includes('/')) this.stop('unread');
    }
    const program = this.programOf(name);
    if (this.functions.has(name.text) && !PROGRAMS.has(name.text)) {
      this.keysIn(name.text, args);
      return;
    }
    this.keysIn(program ?? '', args);
    if (program === undefined) {
      this.reliesOn(name);
      return;
    }
    const rule = PROGRAMS.get(program);
    if (rule === undefined) this.stop('unknown');
    rule({ name: program, args, ...(heredoc === undefined ? {} : { heredoc }), judge: this });
  }

  /**
   * The name a program is known by. `undefined`: a script or program of the ferret's own folder, which goes, for a test and a build are such. One
   * whose name says that it releases asks.
   */
  private programOf(name: Arg): string | undefined {
    const { text } = name;
    if (!text.includes('/')) return text;
    const at = this.path(name);
    if (at === undefined) this.stop('unread');
    const last = at.slice(at.lastIndexOf('/') + 1);
    if (
      /^\/(?:usr\/(?:local\/)?|opt\/(?:homebrew|local)\/|run\/current-system\/sw\/)?s?bin\/|^\/nix\//u.test(at) ||
      at.startsWith(`${this.place.home}/.nix-profile/bin/`) ||
      (at.includes('/node_modules/.bin/') && own(at, this.place))
    )
      return last;
    if (at.startsWith('/dev/') || at.startsWith('/proc/')) this.stop('unread');
    if (this.loaded.has(at)) this.stop('loaded');
    if (releases(last)) this.stop('publish');
    const held = writing(at, this.place);
    if (held !== undefined) this.stop('unknown', OUTSIDE.has(held) ? at : undefined);
    return undefined;
  }

  private reliesOn(name: Arg): void {
    const at = this.path(name);
    if (at === undefined) return;
    this.overLink(at);
    this.relies.push({ path: this.opened(name), act: 'run' });
  }

  /** A path as it stands from here, `undefined` when nothing of it is known. */
  path(arg: Arg, from: string | undefined = this.scope.cwd): string | undefined {
    if (arg.text.startsWith(UNKNOWN)) return undefined;
    if (arg.text.startsWith('/')) return absolute(arg.text, '/');
    return from === undefined ? undefined : absolute(arg.text, from);
  }

  /** Behind a link this very command makes there is no telling. */
  private overLink(at: string): void {
    if (this.linked.some(link => at.startsWith(`${link}/`))) this.stop('unread');
  }

  /** A link is made: the name is written, not what it leads to. */
  links(name: Arg): void {
    const at = this.path(name);
    if (at === undefined) this.stop('unread');
    const rule = writing(at, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.relies.push({ path: this.opened(name), act: 'link' });
    this.linked.push(at);
  }

  /** The path as a program opens it: `link/..` is not the folder the link stands in. */
  private opened(arg: Arg): string {
    return arg.text.startsWith('/') ? arg.text : `${this.scope.cwd ?? ''}/${arg.text}`;
  }

  writes(file: Arg): void {
    const at = this.path(file);
    if (at === undefined) this.stop('unread');
    this.overLink(at);
    const rule = writing(at, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.relies.push({ path: this.opened(file), act: 'write' });
  }

  reads(file: Arg): void {
    const at = this.path(file);
    if (at === undefined) return;
    if (/^\/dev\/(?:tcp|udp)\//u.test(at)) this.stop('sends');
    this.overLink(at);
    if (holdsKey(at, this.place)) this.stop('keys');
    this.relies.push({ path: this.opened(file), act: 'read' });
  }

  removes(file: Arg, whole: boolean): void {
    const at = this.path(file);
    if (at === undefined) this.stop('unread');
    this.overLink(at);
    const rule = removing(at, whole, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.removed += 1;
    if (this.removed > MANY_FILES) this.stop('delete-many');
    this.relies.push({ path: this.opened(file), act: whole ? 'remove-all' : 'remove' });
  }

  /** Words that name a file with a key, or a variable that holds one. */
  private keysIn(program: string, args: readonly Arg[]): void {
    if (NO_PRINT.has(program)) return;
    // What a copy is written to is not read.
    const read = /^(?:cp|mv|ln|install)$/u.test(program) ? args.slice(0, -1) : args;
    const whole = /^(?:cp|tar|bsdtar|rsync|zip|[efz]?grep|rg|ag|ack)$/u.test(program);
    for (const arg of read) {
      if (arg.text.startsWith('-') && !arg.text.includes('=')) continue;
      const text = arg.text.replace(/^-[^=]*=/u, '').replace(/^@/u, '');
      if (text.includes('\n') || text.length > 4096 || /\s/u.test(text)) continue;
      const at = this.path({ ...arg, text });
      if (at === undefined) continue;
      // The home whole, with every key in it.
      if (whole && /^[/.~]/u.test(text) && within(this.place.home, at)) this.stop('keys');
      this.overLink(at);
      if (holdsKey(at, this.place)) this.stop('keys');
      // A word that may be a file is looked at on the disk: a link may lead to a key.
      if (/[./]/u.test(text)) this.relies.push({ path: this.opened({ ...arg, text }), act: 'read' });
    }
  }

  /** The words a program gets: every value a variable may have here, words cut where the shell cuts them. */
  args(words: readonly Word[], cut = true): readonly Arg[] {
    return words.flatMap(word => this.valuesOf(word).flatMap(value => (cut ? cutUp(value, word) : [value])));
  }

  private valuesOf(word: Word): readonly Arg[] {
    let values: readonly Arg[] = [known('')];
    word.parts.forEach((part, index) => {
      const options = this.optionsOf(part, index === 0 && !word.quoted);
      values =
        values.length * options.length > MAX_VALUES
          ? values.map(value => ({ text: value.text + UNKNOWN, known: false }))
          : values.flatMap(value =>
              options.map(option => ({ text: value.text + option.text, known: value.known && option.known })),
            );
    });
    return values;
  }

  private optionsOf(part: Part, first: boolean): readonly Arg[] {
    if (part.kind === 'text') {
      if (first && /^~(?:\/|$)/u.test(part.text)) return [known(this.place.home + part.text.slice(1))];
      if (first && part.text.startsWith('~')) return [UNSURE];
      return [known(part.text)];
    }
    if (part.kind === 'glob') return [{ text: part.text, known: false }];
    if (part.kind === 'answer') return this.answerOf(part.script);
    // `${!name}`: the value of a variable nobody named.
    if (part.rest.startsWith('!')) this.stop('keys');
    if (KEY_NAME.test(part.name) && !this.scope.vars.has(part.name)) this.stop('keys');
    if (/^(?:RANDOM|SECONDS|LINENO|UID|EUID|PPID|BASHPID|[$?#])$/u.test(part.name)) return [known('0')];
    if (part.name === 'PATH' && part.rest === '') return [known('$PATH')];
    if (part.name === '!') return [known('%%')];
    if (part.name === 'PWD') return this.scope.cwd === undefined ? [UNSURE] : [known(this.scope.cwd)];
    if (part.name === 'TMPDIR' && !this.scope.vars.has('TMPDIR')) return [known(this.place.scratch[0] ?? '/tmp')];
    const held = this.scope.vars.get(part.name);
    if (held === undefined) return [UNSURE];
    // `${name%.ts}` keeps the folder a path lies in, `${name%/*}` is that folder; anything else the braces do is not followed.
    if (part.rest === '' || /^(?:%[^/*?[$]*$|:?[-=])/u.test(part.rest)) return held;
    if (part.rest === '%/*') return held.map(value => ({ ...value, text: value.text.replace(/\/[^/]*$/u, '') }));
    return [UNSURE];
  }

  /** The file `mktemp` makes: in the folder it is told, else in the one for things thrown away. */
  private madeBy(command: SimpleCommand): readonly Arg[] {
    const args = this.args(command.words.slice(1));
    const at = args.findIndex(arg => arg.text === '-p');
    const folder = args[at + 1];
    if (at !== -1 && folder !== undefined) return [{ ...folder, text: `${folder.text}/made-by-mktemp` }];
    if (args.some(arg => arg.text.startsWith('--tmpdir='))) return [UNSURE];
    return [args.find(arg => arg.text.includes('/')) ?? known(`${this.place.scratch[0] ?? '/tmp'}/made-by-mktemp`)];
  }

  /** What a few commands are known to answer; every one of them was judged where it stands. */
  private answerOf(script: string): readonly Arg[] {
    const steps = readShell(script)?.filter(step => step.kind === 'command');
    const only = steps?.length === 1 ? (steps[0] as SimpleCommand) : undefined;
    const texts = only?.words.map(word => plainText(word) ?? UNKNOWN) ?? [];
    if (texts[0] === 'mktemp') return this.madeBy(only as SimpleCommand);
    if (texts[0] === 'pwd' && this.scope.cwd !== undefined) return [known(this.scope.cwd)];
    if (texts.join(' ') === 'git rev-parse --show-toplevel') return [known(this.place.folder)];
    if (/^git rev-parse (?:-q |--verify )*HEAD$/u.test(texts.join(' '))) return [known('HEAD')];
    if (texts[0] === 'nproc' || texts[0] === 'date') return [known('0')];
    return [UNSURE];
  }
}

/** A `PATH` made of the old one and of folders only the system writes to. */
const systemPath = (value: string): boolean =>
  value
    .split(':')
    .every(folder =>
      /^(?:\$PATH|\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?s?bin|\/nix\/(?:store|var\/nix\/profiles)\/[^:]*|\/run\/current-system\/sw\/bin)$/u.test(
        folder,
      ),
    );

/** One value as the shell hands it on: cut at blanks and braces where no quotes stand. */
function cutUp(value: Arg, word: Word): readonly Arg[] {
  if (word.quoted) return [value];
  if (!word.parts.some(part => part.kind === 'variable') || !/^$|\s/u.test(value.text)) return braced(value, false);
  return value.text
    .split(/\s+/u)
    .filter(piece => piece !== '')
    .map(text => ({ ...value, text }));
}

/** `{a,b}` in a word without quotes. */
function braced(arg: Arg, quoted: boolean): readonly Arg[] {
  if (quoted || !arg.text.includes('{')) return [arg];
  const found = /^([^{]*)\{([^{}]*,[^{}]*)\}(.*)$/su.exec(arg.text);
  if (found === null) return [arg];
  const [, before = '', middle = '', after = ''] = found;
  return middle.split(',').flatMap(piece => braced({ ...arg, text: before + piece + after }, false));
}

export type { Place };

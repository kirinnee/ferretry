/**
 * WHAT A SHELL COMMAND WOULD DO, judged before it runs: the first rule it meets, or none. It walks the commands of `readShell` in order, keeps
 * what a shell would keep (the folder it stands in, the variables the text itself sets, the functions it writes) and asks `programs.ts`
 * about each. Local work goes, known word or not; what asks is what reaches outside the project or cannot be got back.
 *
 * It is a help and no lock: a script of the project may do anything. Pure; what only the disk knows (where a link leads, which branch
 * stands here, whether git holds what a delete would take) is handed back in `relies` and `pushes`, and `adapters/` looks at it.
 */
import { posix } from 'node:path';
import {
  absolute,
  ANSWERED,
  FILED,
  folderOf,
  holdsEveryKey,
  holdsFolder,
  holdsKey,
  KEYED,
  LOADED,
  namesKey,
  own,
  type Place,
  removing,
  sharedFolder,
  STEERS,
  UNKNOWN,
  within,
  writing,
} from './places.ts';
import { isPattern, touches } from './pattern.ts';
import { type Asked, Unseen } from './unseen.ts';
import { anyOther, PROGRAMS } from './programs.ts';
import { releases } from './run.ts';
import type { AutoRule as Rule } from '../../../contract/index.ts';
import {
  closed,
  OPENS,
  type Part,
  plainText,
  readShell,
  type SimpleCommand,
  type Step,
  type Word,
} from './shell-read.ts';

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
  /** The branch this very command changed to before it pushes; {@link UNKNOWN} when its name cannot be told. */
  readonly stands?: string;
}

/** A path as the shell would open it, its `..` still in it, and what is done there. */
export interface Relied {
  readonly path: string;
  /** The name it is carried from (`plain`), moved from (`write`), or kept by when it lands in a folder (`over`). */
  readonly from?: string;
  /**
   * `move`: the name goes to another place. `stood` and `plain`: see {@link Asked}. `stand`: the folder must be there, for a delete behind it names no folder. `changed`: every change git has not kept in this work tree would be
   * lost; `new`: every file git does not know beneath the path would be. `over`: what stands there is replaced (`over-name`: by a link, and
   * a link that stood there is only a name); `back`: it is put
   * back to what git holds.
   */
  readonly act:
    | 'read'
    | 'write'
    | 'over'
    | 'over-name'
    | 'back'
    | 'move'
    | 'remove'
    | 'remove-all'
    | 'link'
    | 'stand'
    | 'changed'
    | 'new'
    | Asked['act'];
}

export interface Verdict {
  readonly rule?: Rule;
  /** The path that made it ask, when another folder of the same repository would not. */
  readonly at?: string;
  /** Paths the answer relies on being where their text says, with what is done there. */
  readonly relies: readonly Relied[];
  readonly pushes: readonly Push[];
  /** Files it loads from the web. */
  readonly loaded: readonly string[];
}

/** The most names a range in braces is written out to, and the most a whole word is. */
const MAX_RANGE = 20;
const MAX_NAMES = 200;
const MAX_DEPTH = 6;
const MAX_VALUES = 40;
/** A variable that is said to hold a key by its name. */
const KEY_NAME =
  /(?:^|_)(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|COOKIE)(?:_|$)|(?:^|_)(?:KEY|PAT)$|PASSWORD$|(?:^|_)(?:DATABASE|DB|PG|POSTGRES(?:QL)?|MYSQL|MONGO(?:DB)?|REDIS|AMQP)_?UR[LI]$|_DSN$/iu;

/** Programs that show what stands in a file or in a value handed to them. */
const SHOWS =
  /^(?:cat|bat|head|tail|less|more|nl|tac|rev|cut|paste|join|comm|sort|uniq|column|fold|[efz]?grep|zcat|rg|ag|ack|sed|gsed|awk|gawk|mawk|perl|jq|yq|xxd|od|hexdump|strings|base(?:32|64)|diff|cmp|colordiff|delta|vim?|nano|openssl|echo|printf|logger|curl|wget|http|https|gh)$/u;
/** Of those: programs that look through whole folders, and the ones that begin with a pattern or a program text. */
const SEARCHES = /^(?:[efz]?grep|rg|ag|ack)$/u;
const LOOKS_FOR = /^(?:[efz]?grep|rg|ag|ack|jq|yq|g?sed|[gm]?awk)$/u;
/** Text with one of these in it is too much to let go unread. */
const RISKS =
  /\brm\s+-|\bgit\s+(?:push|reset|clean|stash)\b|\b(?:kubectl|helm|argocd|aws|gcloud|az|terraform|sudo|publish|deploy|pkill|killall|ssh|scp)\b|\.env\b|\.ssh\b|\.aws\b/u;

/** The rules that ask only for where it is. */
const OUTSIDE: ReadonlySet<Rule> = new Set<Rule>(['write-outside', 'delete-outside']);

class Found extends Error {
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
  /** The folder a `cd` of this command went to. */
  entered?: string | undefined;
}

const known = (text: string): Arg => ({ text, known: true });
const UNSURE: Arg = { text: UNKNOWN, known: false };

export class Judge {
  private scope: Scope;
  private readonly outer: Scope[] = [];
  private readonly functions = new Set<string>();
  /** What this command puts on the disk itself: it is not there yet, so nobody can look where it leads. */
  private readonly unseen: Unseen;
  /** Files this ferret loaded from the web: starting one is starting a stranger. */
  private readonly loaded: Set<string>;
  /** The branches this command changed to, by the folder it stood in. */
  private readonly branches: Map<string, string>;
  /** A setting of Ferretry was changed: `fy` behind it may speak as somebody else, or to another daemon. */
  fyChanged = false;
  /** The command that writes into the pipe the command now read reads from, its words side by side. */
  private upstream: string | undefined;
  /** The values the command now read is given for itself alone (`PGHOST=x psql`). */
  private given = new Map<string, readonly Arg[]>();
  /** A file is handed to the command now read (`< a.sql`). */
  private redirected = false;
  /** The heredoc the command before the pipe was given (`cat <<EOF | sh`). */
  private pipedDoc: string | undefined;
  readonly relies: Relied[] = [];
  readonly pushes: Push[] = [];

  constructor(
    readonly place: Place,
    private readonly depth = 0,
    from?: Scope,
    outer?: Judge,
  ) {
    this.unseen = outer?.unseen ?? new Unseen();
    this.loaded = outer?.loaded ?? new Set(place.loaded);
    this.branches = outer?.branches ?? new Map();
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
        return {
          rule: error.rule,
          ...(error.at === undefined ? {} : { at: error.at }),
          relies: [],
          pushes: [],
          // A person may let it go all the same.
          loaded: [...judge.loaded],
        };
      throw error;
    }
    return { relies: judge.relies, pushes: judge.pushes, loaded: [...judge.loaded] };
  }

  stop(rule: Rule, at?: string): never {
    throw new Found(rule, at);
  }

  /** The folder the command stands in, when the text says it. */
  get cwd(): string | undefined {
    return this.scope.cwd;
  }
  set cwd(folder: string | undefined) {
    this.scope.cwd = folder;
  }
  /** A `cd`: from here on a path without a folder means this one, if it is there. */
  enter(folder: string | undefined): void {
    this.scope.cwd = folder;
    this.scope.entered = folder;
  }

  /** A program that changes something where it stands, without a word of where. */
  changesHere(): void {
    this.writes(known('.'));
  }

  /** What git has not kept of this work tree's changes would be lost. */
  losesUnsaved(): void {
    if (this.scope.cwd === undefined) this.stop('lose-work');
    this.relies.push({ path: this.scope.cwd, act: 'changed' });
  }
  /** Every file git does not know would be lost, here or beneath `path`. */
  losesNew(path: Arg = known('.')): void {
    const at = this.path(path);
    if (at === undefined) this.stop('lose-work');
    this.relies.push({ path: at, act: 'new' });
  }

  /** The command changes to this branch; no name, no telling. */
  changesBranch(name: Arg | undefined): void {
    this.branches.set(this.scope.cwd ?? '', name?.known === true ? name.text : UNKNOWN);
  }
  /** The branch this command changed to in the folder it stands in, when it did. */
  get branch(): string | undefined {
    const at = this.scope.cwd ?? '';
    const near = [...this.branches.keys()].filter(folder => within(at, folder) || within(folder, at));
    return near.length === 0 ? undefined : this.branches.get(near.reduce((a, b) => (b.length > a.length ? b : a)));
  }
  get pipedFrom(): string | undefined {
    return this.upstream;
  }
  /** What a shell behind a pipe is given to run: read when the text stands here, a file of the project goes, anything else is unread. */
  fromPipe(): void {
    const from = this.upstream;
    if (from === undefined) return;
    if (/^(?:curl|wget)\b/u.test(from)) this.stop('loaded');
    const file = /^cat (\S+)$/u.exec(from)?.[1];
    if (file !== undefined) this.starts(known(file));
    else this.inner((/^cat\s*$/u.test(from) ? this.pipedDoc : saidPlainly(from)) ?? this.stop('unread'));
  }
  /** Whether something comes in from a file or a pipe. */
  get isFed(): boolean {
    return this.redirected || this.upstream !== undefined;
  }
  /** What the text says this variable is, for the command now read. */
  named(name: string): readonly Arg[] {
    return this.given.get(name) ?? this.scope.vars.get(name) ?? [];
  }

  /** A text that is a shell script of its own (`sh -c`, a heredoc for bash): the same rules, from where we stand. */
  script(text: string): void {
    if (this.depth > MAX_DEPTH) this.stop('unread');
    const steps = readShell(text);
    if (steps === undefined) {
      if (RISKS.test(text)) this.stop('unread');
      return;
    }
    // Twice: what a loop or a function meets may be set only further down. The second reading knows every value of the first.
    const { cwd } = this.scope;
    this.steps(steps);
    if (!/\b(?:for|while|until|function|select)\b|\(\s*\)/u.test(text)) return;
    this.scope.cwd = cwd;
    this.steps(steps);
  }

  /** A script text run in a shell of its own: its `cd` and its variables end with it. */
  inner(text: string): void {
    const judge = new Judge(this.place, this.depth + 1, { ...this.scope, vars: new Map(this.scope.vars) }, this);
    judge.fyChanged = this.fyChanged;
    judge.script(text);
    this.relies.push(...judge.relies);
    this.pushes.push(...judge.pushes);
  }

  private steps(steps: readonly Step[]): void {
    for (const step of steps) if (step.kind === 'function') this.functions.add(step.name);
    let before: string | undefined;
    let doc: string | undefined;
    for (const step of steps) {
      if (step.kind === 'open') {
        this.outer.push(this.scope);
        this.scope = { ...this.scope, vars: new Map(this.scope.vars) };
      } else if (step.kind === 'close') this.scope = this.outer.pop() ?? this.scope;
      else if (step.kind === 'loop') {
        this.scope.vars.set(step.name, this.args(step.values));
      } else if (step.kind === 'command') {
        this.upstream = step.piped ? (before ?? '') : undefined;
        this.pipedDoc = step.piped ? doc : undefined;
        const said = this.command(step);
        // `sort`, `head` and their kind hand on what they get.
        const handsOn = step.piped && HANDS_ON.test(said);
        before = handsOn ? before : said;
        doc = handsOn ? doc : step.heredoc;
      }
    }
  }

  /** Judges one command; answers its words as one text. */
  private command(command: SimpleCommand): string {
    const written = this.relies.length;
    this.given = new Map();
    this.redirected = command.redirects.some(({ op }) => op.startsWith('<'));
    const fed: Arg[] = [];
    for (const { op, target } of command.redirects) {
      if (op === '<<<') {
        this.args([target]);
        continue;
      }
      for (const file of this.args([target])) {
        if (op === '<') {
          this.reads(file);
          fed.push(file);
        } else if (op.endsWith('>>')) this.writes(file);
        else this.replaces(file);
      }
    }
    const alone = command.words.length === 0;
    const before = this.fyChanged;
    for (const { name, value } of command.assigned) {
      const values = this.args([value], false);
      if (STEERS.test(name)) this.fyChanged = true;
      this.given.set(name, values);
      if (alone) this.keep(name, values.length === 0 ? [known('')] : values);
    }
    if (alone) return '';
    // `NAME=value program`: for that program alone.
    const forOne = this.fyChanged !== before;
    const from = this.scope.cwd;
    const ends = new Set<string | undefined>();
    let said = '';
    for (const [name, ...rest] of this.variants(command.words)) {
      if (name === undefined) continue;
      this.scope.cwd = from;
      this.run(name, rest, command.heredoc);
      // `bash < x`: no program is named, so what is fed to it is the program.
      const isTold = /sh$/u.test(name.text) && rest.some(each => /^-[a-z]*s$/u.test(each.text));
      if (READS_PROGRAM.test(name.text) && (isTold || rest.every(each => each.text.startsWith('-'))))
        for (const file of fed) this.starts(file);
      ends.add(this.scope.cwd);
      said = [name, ...rest].map(each => each.text).join(' ');
    }
    // `cd $each`: more than one place to stand in is one place only while all of them are the ferret's own.
    if (ends.size > 1 && ![...ends].every(end => end !== undefined && own(end, this.place))) this.scope.cwd = undefined;
    if (forOne) this.fyChanged = before;
    const news = this.relies.slice(written);
    // `cat x > y`: of a file from the web.
    const isCopied =
      COPIES.test(said) && news.some(({ act, path }) => act === 'read' && this.isLoaded(absolute(path, '/')));
    // What a page was written to, by a `>` or by a program behind the pipe.
    if (isCopied || /^(?:curl|wget)\b/u.test(said) || /^(?:curl|wget)\b/u.test(this.upstream ?? ''))
      for (const { act, path } of news)
        if (act === 'write' && !path.startsWith('/dev/')) this.loaded.add(absolute(path, '/'));
    return said;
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

  /** `export name=value`, or a value for one program only (`env`), which the commands behind it do not see. */
  assign(name: string, value: Arg, stays = true): void {
    if (STEERS.test(name)) this.fyChanged = true;
    // Behind the `=` of `export` a `~` is the home, as behind the one of a plain assignment.
    const text = value.text.replace(/^~(?=\/|$)/u, this.place.home);
    this.given.set(name, [{ ...value, text }]);
    if (stays) this.keep(name, [{ ...value, text }]);
  }

  /** A name keeps every value the text gives it: a branch that is not taken leaves the older one. */
  private keep(name: string, values: readonly Arg[]): void {
    const all = [...(this.scope.vars.get(name) ?? []), ...values];
    const each = [...new Map(all.map(value => [value.text, value])).values()];
    this.scope.vars.set(name, each.length > MAX_VALUES ? [UNSURE] : each);
  }

  /** One program with its words: read through when it only starts another. */
  run(name: Arg, args: readonly Arg[], heredoc?: string): void {
    // By its last name, whatever folder it is started from.
    const program = name.text.slice(name.text.lastIndexOf('/') + 1);
    const rule = PROGRAMS.get(program);
    this.keysIn(program, args);
    if (rule === undefined && name.text.includes('/')) {
      if (releases(program)) this.stop('publish');
      this.starts(name);
      return;
    }
    if (rule === undefined && this.functions.has(program)) return;
    (rule ?? anyOther)({ name: program, args, ...(heredoc === undefined ? {} : { heredoc }), judge: this });
  }

  /** A file is started as a program. */
  starts(file: Arg): void {
    const at = this.path(file);
    if (file.text.includes(LOADED) || (at !== undefined && this.isLoaded(at))) this.stop('loaded');
  }

  private isLoaded(at: string): boolean {
    return this.loaded.has(at) || (isPattern(at) && touches(at, this.loaded));
  }

  /** A copy, or a new name, of a file from the web is one too. */
  handsOn(to: Arg, from: Arg): void {
    const [at, source] = [this.path(to), this.path(from)];
    if (at === undefined || source === undefined || !this.isLoaded(source)) return;
    this.loaded.add(at);
    this.loaded.add(`${at}/${posix.basename(source)}`);
  }

  /** A path as it stands from here, `undefined` when nothing of it is known. */
  path(arg: Arg, from: string | undefined = this.scope.cwd): string | undefined {
    if (arg.text.startsWith(UNKNOWN)) return undefined;
    if (arg.text.startsWith('/')) return absolute(arg.text, '/');
    return from === undefined ? undefined : absolute(arg.text, from);
  }

  /** A link is made: the name is written, not what it leads to. */
  links(name: Arg): void {
    const at = this.path(name);
    if (at === undefined) return;
    const rule = writing(at, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.looksAt(name, true);
    this.relies.push({ path: this.opened(name), act: 'link' });
    this.unseen.link(at);
  }

  /** A second name for the same file (`ln` without `-s`): what is written by the one stands in the other. */
  shares(file: Arg): void {
    this.writes(file);
    this.reads(file);
  }

  /** What is copied or moved takes its links with it. */
  carries(to: Arg, from: Arg): void {
    const at = this.path(to);
    if (at === undefined) return;
    if (this.path(from) === undefined) this.unseen.link(at);
    else this.unseen.carry(at, this.opened(from));
  }

  /** Files that nobody has seen come into this folder. */
  brings(folder: Arg): void {
    const at = this.path(folder);
    if (at !== undefined) this.unseen.bring(at);
  }

  /** The same for the whole work tree the command stands in. */
  bringsHere(): void {
    if (this.scope.cwd !== undefined) this.unseen.bring(folderOf(this.scope.cwd, this.place) ?? this.scope.cwd);
  }

  /** The folder the command goes to. */
  passes(folder: Arg): string | undefined {
    const at = this.path(folder);
    if (at !== undefined && this.unseen.asks(this.opened(folder)) === undefined) this.stop('steps');
    return at;
  }

  /** Before a path is used: the disk is asked about what this very command put on the way to it. */
  private looksAt(file: Arg, named = false): void {
    const asked = this.unseen.asks(this.opened(file), named);
    if (asked === undefined) this.stop('steps');
    this.relies.push(...asked);
  }

  /** The path as a program opens it: `link/..` is not the folder the link stands in. */
  private opened(arg: Arg): string {
    return arg.text.startsWith('/') ? arg.text : `${this.scope.cwd ?? ''}/${arg.text}`;
  }

  /** `from`: it is not made here, only moved from there. */
  writes(file: Arg, from?: Arg): void {
    const at = this.path(file);
    if (at === undefined) return;
    const rule = writing(at, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.looksAt(file);
    this.relies.push({
      path: this.opened(file),
      act: 'write',
      ...(from === undefined ? {} : { from: this.opened(from) }),
    });
  }

  /** The name is taken from its place: never the ferret's own folder, for another could then stand there. */
  moves(file: Arg): void {
    const at = this.path(file);
    if (at === undefined) return;
    const rule = writing(at, this.place) ?? (holdsFolder(at, this.place) ? 'delete-many' : undefined);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.looksAt(file, true);
    this.relies.push({ path: this.opened(file), act: 'move' });
  }

  /** The file is written from its beginning: what stood there is gone. `lays`: what is laid there keeps its name in a folder. */
  replaces(file: Arg, from?: Arg, lays?: Arg): void {
    this.writes(file, from);
    this.lays(file, lays);
  }

  /** `isLink`: a link takes the place of the name itself, not of what it leads to. */
  lays(file: Arg, from?: Arg, isLink = false): void {
    if (this.path(file) === undefined) return;
    const named = from === undefined || this.path(from) === undefined ? {} : { from: this.opened(from) };
    this.relies.push({ path: this.opened(file), act: isLink ? 'over-name' : 'over', ...named });
  }

  /** A file is put back to what git holds: a change it does not hold is gone. */
  putsBack(file: Arg): void {
    if (this.path(file) !== undefined) this.relies.push({ path: this.opened(file), act: 'back' });
  }

  reads(file: Arg): void {
    this.showsKey(file);
    const at = this.path(file);
    if (at === undefined) return;
    this.looksAt(file);
    this.relies.push({ path: this.opened(file), act: 'read' });
  }

  /** What stands in this file is shown; where only its name is known, the name says whether it holds a key. */
  showsKey(file: Arg): void {
    const at = this.path(file);
    if (at === undefined ? namesKey(file.text) : holdsKey(at, this.place)) this.stop('keys');
  }
  /** The value of this variable is shown. */
  showsValue(name: string): void {
    if (KEY_NAME.test(name)) this.stop('keys');
  }

  /** Everything beneath a folder is looked through. */
  searches(folder: Arg): void {
    const at = this.path(folder);
    if (at !== undefined && holdsEveryKey(at, this.place)) this.stop('keys');
  }

  removes(file: Arg, whole: boolean): void {
    const at = this.path(file);
    if (at === undefined) this.stop('unread');
    // `cd build; rm -r x`: without that folder the shell stays where it was.
    if (
      !file.text.startsWith('/') &&
      this.scope.entered !== undefined &&
      !this.relies.some(each => each.act === 'stand' && each.path === this.scope.entered)
    )
      this.relies.push({ path: this.scope.entered, act: 'stand' });
    const rule = removing(at, whole, this.place);
    if (rule !== undefined) this.stop(rule, OUTSIDE.has(rule) ? at : undefined);
    this.looksAt(file, true);
    this.relies.push({ path: this.opened(file), act: whole ? 'remove-all' : 'remove' });
  }

  /** What a program that shows things is given: a file with a key, or a variable that holds one. */
  private keysIn(program: string, args: readonly Arg[]): void {
    if (!SHOWS.test(program)) return;
    // The first word of these is what they look for or do, and no file.
    const said =
      LOOKS_FOR.test(program) &&
      !args.some(arg => /^-(?:[a-zA-Z]*[ef]$|-regexp|-file|-expression|-files)/u.test(arg.text))
        ? args.find(arg => !arg.text.startsWith('-'))
        : undefined;
    for (const arg of args) {
      if (arg.text.includes(KEYED)) this.stop('keys');
      if (/^(?:echo|printf|gh)$/u.test(program) || arg === said) continue;
      if (arg.text.startsWith('-') && !arg.text.includes('=')) continue;
      const text = arg.text.replace(/^-[^=]*=/u, '').replace(/^@/u, '');
      if (text.length > 4096 || /\s/u.test(text)) continue;
      const file = { ...arg, text };
      this.showsKey(file);
      if (SEARCHES.test(program) && /^[/.~]/u.test(text)) this.searches(file);
      // A word that may be a file is looked at on the disk: a link may lead to a key.
      if (this.path(file) === undefined) continue;
      this.looksAt(file);
      if (/[./]/u.test(text)) this.relies.push({ path: this.opened(file), act: 'read' });
    }
  }

  /** Whether a command lists files that lie here: `git ls-files`, `find src …`, `rg -l`. */
  listsHere(command: string): boolean {
    const isMine = (path: string | undefined): boolean =>
      path !== undefined && own(path, this.place) && sharedFolder(path, this.place) === undefined;
    if (!isMine(this.scope.cwd)) return false;
    if (!/^(?:find|fd|rg|ls|[ef]?grep|git (?:ls-files|diff|grep|status|ls-tree))\b/u.test(command)) return false;
    return command
      .split(' ')
      .filter(word => /^[/~]|^\.\.(?:\/|$)|\/\.\.(?:\/|$)/u.test(word) || word.includes(UNKNOWN))
      .every(word => isMine(this.path({ text: word, known: false })));
  }

  /** The words a program gets: every value a variable may have here, words cut where the shell cuts them. */
  args(words: readonly Word[], cut = true): readonly Arg[] {
    return words.flatMap(word => this.valuesOf(word).flatMap(value => (cut ? cutUp(value, word) : [shut(value)])));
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
    if (KEY_NAME.test(part.name) && !this.scope.vars.has(part.name)) return [{ text: UNKNOWN + KEYED, known: false }];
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
    if (texts[0] === 'curl' || texts[0] === 'wget') return [{ text: UNKNOWN + LOADED, known: false }];
    const said = saidPlainly(texts.join(' '));
    if (said !== undefined) return [known(said.replace(/(^|\s)~(?=\/|\s|$)/gu, `$1${this.place.home}`))];
    // `eval "$(direnv export bash)"`: made to be run.
    if (SHELL_WORDS.test(texts.join(' '))) return [UNSURE];
    if (texts[0] === 'cat' || texts[0] === '<') return [{ text: UNKNOWN + FILED, known: false }];
    if (steps !== undefined && steps.length > 0 && steps[0]?.kind === 'command') {
      const [first] = steps;
      if (
        this.listsHere(
          this.args(first.words)
            .map(each => each.text)
            .join(' '),
        ) &&
        steps.slice(1).every(step => HANDS_ON.test(plainText((step as SimpleCommand).words[0] ?? NOTHING) ?? ''))
      )
        return [{ text: `./${UNKNOWN}`, known: false }];
    }
    return [{ text: UNKNOWN + ANSWERED, known: false }];
  }
}

/** What `echo` or `printf` says when nothing in it has to be worked out. */
const saidPlainly = (command: string): string | undefined => {
  const said = /^(?:echo(?: -n)?|printf) (.+)$/su.exec(command)?.[1];
  return said === undefined || /^-|[\\%\u{E000}-\u{E004}]/u.test(said) ? undefined : said;
};
/** Programs whose answer is meant for the shell that asks. */
const SHELL_WORDS =
  /^(?:direnv|ssh-agent|gpg-agent|brew|fnm|nvm|nodenv|pyenv|rbenv|goenv|asdf|mise|rtx|starship|zoxide|atuin|opam|conda|mamba|micromamba|minikube|docker-machine|luarocks|dircolors|thefuck|keychain)(?= |$)|^\S+ (?:shellenv|env|init|hook|activate|completions?)(?= |$)/u;

/** Without a file named, what they read is the program they run. */
const READS_PROGRAM = /(?:^|\/)(?:(?:ba|da|z)?sh|node|deno|bun|python[\d.]*|ruby|php|perl)$/u;

/** What they write is what they read. */
const COPIES = /^(?:cat|tee|sed|awk|head|tail|tr|install|dd|gunzip|zcat|base64)\b/u;

/** Behind a pipe they hand on some of the lines they get, and none of their own. */
const HANDS_ON = /^(?:sort|uniq|head|tail|[efz]?grep|tee|cat|tac|shuf)\b/u;
const NOTHING: Word = { parts: [], quoted: false };

/** One value as the shell hands it on: cut at blanks and braces where no quotes stand. */
function cutUp(value: Arg, word: Word): readonly Arg[] {
  if (
    word.quoted ||
    !word.parts.some(part => part.kind === 'variable' || part.kind === 'answer') ||
    !/^$|\s/u.test(value.text)
  )
    return braced(value).map(shut);
  return shut(value)
    .text.split(/\s+/u)
    .filter(piece => piece !== '')
    .map(text => ({ ...value, text }));
}

const shut = (arg: Arg): Arg => ({ ...arg, text: closed(arg.text) });

/** `{a,b}` where no quotes stand around it, also behind a piece that has them (`"$PWD"/{a,b}`). */
function braced(arg: Arg): readonly Arg[] {
  const names: Arg[] = [];
  const open = [arg.text];
  for (let steps = 0; open.length > 0; steps += 1) {
    // More than anyone writes out: only the folder in front of them is known.
    if (steps > MAX_NAMES) return [{ text: arg.text.slice(0, arg.text.indexOf(OPENS)) + UNKNOWN, known: false }];
    const text = open.pop() as string;
    // The innermost first: `{a,{b,c}}`.
    const [, before = '', middle = '', after = ''] = /^(.*)\u{E010}([^\u{E010}}]*)\}(.*)$/su.exec(text) ?? [];
    if (before + middle + after === '') names.push({ text, known: arg.known && !text.includes(UNKNOWN) });
    else
      open.push(
        ...piecesOf(middle)
          .map(piece => before + piece + after)
          .toReversed(),
      );
  }
  return names;
}
/** What stands between two braces: a list, a range, or only a word in braces. */
function piecesOf(middle: string): readonly string[] {
  if (middle.includes(',')) return middle.split(',');
  const [, from, to] = /^(-?\d+)\.\.(-?\d+)(?:\.\.-?\d+)?$/u.exec(middle) ?? [];
  if (from === undefined || to === undefined) return [/^\w\.\.\w/u.test(middle) ? UNKNOWN : `{${middle}}`];
  const count = Math.abs(Number(to) - Number(from)) + 1;
  if (count > MAX_RANGE) return [UNKNOWN];
  return Array.from({ length: count }, (_none, at) => `${Math.min(Number(from), Number(to)) + at}`);
}

export type { Place };

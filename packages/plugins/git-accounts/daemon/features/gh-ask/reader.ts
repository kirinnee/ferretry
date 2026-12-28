/** What a plan is made with: the command taken apart, and what GitHub has there, read as the account. */
import { commandFlags, positionals } from '../../lib/gh-flags.ts';

export interface Plan {
  readonly argv: readonly string[];
  /** After "Willow wants to": `make release v2`. */
  readonly deed: string;
  /** What nobody can take back, said first; absent where there is nothing of the kind. */
  readonly first?: string;
  /** The yes cannot be taken back. */
  readonly final?: true;
  /** What decides, one line each, in Markdown. */
  readonly facts: readonly string[];
  /** What GitHub had when this was read: part of what a yes is bound to. */
  readonly seen: unknown;
}
export type Planned = Plan | { readonly refused: string };

/** One GET as the account, under `/repos/OWNER/REPO`. */
export type ReadRepository = (path: string) => Promise<{ readonly status: number; readonly body: unknown }>;

/** The most pages of a hundred releases that are looked through for a draft. */
const RELEASE_PAGES = 10;
export const UNREADABLE =
  'Ferretry could not read on GitHub what this command would change, so the person was not asked. Try again in a moment.';
/** Said first of a workflow that runs, started or repeated. */
export const AT_ONCE = 'It runs at once. What it publishes or costs cannot be taken back.';
/** A plan that ends with a sentence for the ferret. */
export class Refused extends Error {}
export const refuse = (sentence: string): never => {
  throw new Refused(sentence);
};

export type Json = Readonly<Record<string, unknown>>;
export const json = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const many = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const SHA = /^[0-9a-f]{40,64}$/u;
export const enc = (name: string): string => name.split('/').map(encodeURIComponent).join('/');

export class Reader {
  constructor(private readonly get: ReadRepository) {}

  /** The body, or `undefined` when GitHub has no such thing. Anything else is "not read", which is never "not there". */
  async find(path: string): Promise<Json | undefined> {
    const answer = await this.get(path);
    if (answer.status === 200) return json(answer.body);
    // GitHub says 422 for a commit it cannot name.
    if (answer.status === 404 || (answer.status === 422 && path.startsWith('/commits/'))) return undefined;
    return refuse(UNREADABLE);
  }

  /** Whether a draft release has this tag. `gh` takes a draft and a published release of one tag for the same, so the shown one might not be meant. */
  async draftOf(tag: string): Promise<boolean> {
    for (let page = 1; page <= RELEASE_PAGES; page++) {
      const answer = await this.get(`/releases?per_page=100&page=${page}`);
      if (answer.status !== 200 || !Array.isArray(answer.body)) return refuse(UNREADABLE);
      if (answer.body.some(each => json(each)['draft'] === true && json(each)['tag_name'] === tag)) return true;
      if (answer.body.length < 100) return false;
    }
    return refuse('This repository has too many releases to look for a draft with the same tag, so nobody was asked.');
  }

  async commit(ref: string): Promise<string | undefined> {
    const found = await this.find(`/commits/${enc(ref)}`);
    if (found === undefined) return undefined;
    const sha = text(found['sha']);
    return SHA.test(sha) ? sha : refuse(UNREADABLE);
  }

  async repository(): Promise<{ readonly branch: string; readonly seenBy: string; readonly owner: string }> {
    const found = (await this.find('')) ?? refuse(UNREADABLE);
    const branch = text(found['default_branch']) || refuse(UNREADABLE);
    const visibility = text(found['visibility']) || (found['private'] === false ? 'public' : 'private');
    return {
      branch,
      seenBy: visibility === 'public' ? 'everybody' : `who may see this ${visibility} repository`,
      owner: text(json(found['owner'])['login']),
    };
  }

  /** The commit a `--target` or `--ref` names, and that name written so that it can mean nothing else. */
  async named(name: string): Promise<{ readonly sha: string; readonly ref: string }> {
    if (SHA.test(name)) {
      const sha = (await this.commit(name)) ?? refuse(`GitHub has no commit ${name} in this repository.`);
      return { sha, ref: name };
    }
    // A branch may itself be called "heads/main": without "refs/" in front nobody can say which one is meant.
    if (/^(?:heads|tags)\//u.test(name))
      return refuse(`"${name}" can mean two things. Write refs/${name}, or the full name with refs/ in front.`);
    if (name.startsWith('refs/')) {
      if (!/^refs\/(?:heads|tags)\/./u.test(name)) return refuse('Name a branch or a tag.');
      const sha =
        (await this.commit(name.slice('refs/'.length))) ?? refuse(`GitHub has no ${name} in this repository.`);
      return { sha, ref: name };
    }
    const branch = await this.commit(`heads/${name}`);
    const tag = await this.commit(`tags/${name}`);
    if (branch !== undefined && tag !== undefined)
      return refuse(`"${name}" is a branch and a tag here. Write refs/heads/${name} or refs/tags/${name}.`);
    const sha = branch ?? tag ?? refuse(`GitHub has no branch or tag "${name}" in this repository.`);
    return { sha, ref: `refs/${branch === undefined ? 'tags' : 'heads'}/${name}` };
  }

  /** The branch or tag a workflow starts on. GitHub takes its short name, so that one must mean this branch or tag and no other. */
  async startsOn(name: string): Promise<{ readonly sha: string; readonly ref: string; readonly sent: string }> {
    const { sha, ref } = await this.named(name);
    const [, kind, sent = ''] = /^refs\/(heads|tags)\/(.+)$/su.exec(ref) ?? [];
    if (kind === undefined) return refuse('GitHub starts a workflow on a branch or a tag, not on a commit.');
    const other = kind === 'heads' ? 'tags' : 'heads';
    // A branch may be called HEAD, or like a commit: nobody knows what GitHub takes that for.
    const odd = /^(?:refs|heads|tags)\//u.test(sent) || /^head$/iu.test(sent) || SHA.test(sent);
    if (odd || (await this.commit(`${other}/${sent}`)) !== undefined)
      return refuse(
        `GitHub starts a workflow by the short name of its branch or tag, and "${sent}" can mean two things here.`,
      );
    return { sha, ref, sent };
  }
}

/** The command taken apart: its words, and the one value of each flag. */
export interface Taken {
  readonly argv: readonly string[];
  readonly words: readonly string[];
  readonly value: (flag: string) => string | undefined;
  /** Where the flag itself stands in the command: found by the walk, so a value that looks like a flag is never taken for one. */
  readonly at: (flag: string) => number | undefined;
  readonly has: (flag: string) => boolean;
}

/** The short flags, by the long one they are: `-d` is a draft, a description, a branch to delete or a debug run, each in its own commands. */
const EVERYWHERE: Readonly<Record<string, string>> = { '-R': '--repo', '-b': '--body' };
const COMMENTED = { '-c': '--comment' };
const REASON = { '-r': '--reason' };
const NEW = { '-a': '--assignee', '-l': '--label', '-m': '--milestone', '-p': '--project' };
const COLOURED = { '-c': '--color', '-d': '--description' };
const LONG: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'workflow run': { '-r': '--ref', '-f': '--raw-field' },
  'release create': { '-d': '--draft', '-n': '--notes', '-p': '--prerelease' },
  'release edit': { '-n': '--notes' },
  'release delete': { '-y': '--yes' },
  'release delete-asset': { '-y': '--yes' },
  'pr create': {
    ...NEW,
    '-d': '--draft',
    '-f': '--fill',
    '-r': '--reviewer',
    '-B': '--base',
    '-H': '--head',
    '-T': '--template',
  },
  'pr edit': { '-m': '--milestone', '-B': '--base' },
  'pr review': { ...COMMENTED, '-a': '--approve', '-r': '--request-changes' },
  'pr close': { ...COMMENTED, '-d': '--delete-branch' },
  'pr reopen': COMMENTED,
  'pr lock': REASON,
  'issue create': NEW,
  'issue edit': { '-m': '--milestone' },
  'issue close': { ...COMMENTED, ...REASON },
  'issue reopen': COMMENTED,
  'issue lock': REASON,
  'label create': { ...COLOURED, '-f': '--force' },
  'label edit': { ...COLOURED, '-n': '--name' },
  'run rerun': { '-d': '--debug', '-j': '--job' },
};
/** Flags that name one more thing each time they stand there. */
const REPEATS = /^--(?:raw-field|(?:add-|remove-)?(?:label|assignee|reviewer|project))$/u;

const longOf = (argv: readonly string[], arg: string): string => {
  const flag = arg.split('=', 1)[0] as string;
  return LONG[`${argv[0]} ${argv[1]}`]?.[flag] ?? EVERYWHERE[flag] ?? flag;
};

/** A flag twice is a question with two answers: refused, save those that add up. */
export function take(argv: readonly string[]): Taken {
  const known = commandFlags(`${argv[0]} ${argv[1]}`);
  const values = new Map<string, string>();
  const places = new Map<string, number>();
  const switches = new Set<string>();
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (!arg.startsWith('-')) continue;
    const place = at;
    const [name, inline] = arg.split(/=(.*)/su, 2) as [string, string?];
    // `gh` reads 0, f, F, False and more as off: the question would say one thing and GitHub get another.
    if (known?.boolean.has(name) === true && inline !== undefined && inline !== 'true' && inline !== 'false')
      return refuse(`${name} is a switch: write it alone, or with =true or =false.`);
    // The seam takes a short flag only alone: refused here, before a yes is used up for it.
    if (inline !== undefined && !name.startsWith('--'))
      return refuse(`Write ${name} without "=": its value stands after a space, and a switch stands alone.`);
    const value = known?.value.has(name) === true ? (inline ?? argv[++at] ?? '') : (inline ?? 'true');
    const flag = longOf(argv, name);
    if (values.has(flag) && !REPEATS.test(flag)) return refuse(`${flag} stands twice in this command. Name it once.`);
    values.set(flag, value);
    places.set(flag, place);
    if (known?.value.has(name) !== true) switches.add(flag);
  }
  return {
    argv,
    words: positionals(argv) ?? [],
    value: flag => values.get(flag),
    at: flag => places.get(flag),
    // A switch can be off; a text may be the word "false".
    has: flag => values.has(flag) && !(switches.has(flag) && values.get(flag) === 'false'),
  };
}

/** The same command with this flag at this value. */
export function withFlag({ argv, at: placeOf }: Taken, flag: string, value: string): readonly string[] {
  const at = placeOf(flag);
  if (at === undefined) return [...argv, flag, value];
  return (argv[at] as string).includes('=')
    ? [...argv.slice(0, at), `${flag}=${value}`, ...argv.slice(at + 1)]
    : [...argv.slice(0, at), argv[at] as string, value, ...argv.slice(at + 2)];
}

export type Make = (
  command: Taken,
  github: Reader,
) => Promise<Omit<Plan, 'argv'> & { readonly argv?: readonly string[] }>;

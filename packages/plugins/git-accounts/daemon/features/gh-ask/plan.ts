/**
 * WHAT A YES WOULD LET THROUGH, made before anybody is asked: the FINAL command (repository, branch and commit filled in) and what GitHub
 * has there right now. That one list is shown, bound to the yes and sent; it is made again right before the send, and a difference is
 * another question. A command that is not here cannot be asked for, and says so.
 */
import { commandFlags, positionals } from '../../lib/gh-flags.ts';
import { code, short } from './text.ts';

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
const UNREADABLE =
  'Ferretry could not read on GitHub what this command would change, so the person was not asked. Try again in a moment.';
const GONE = { first: 'This cannot be undone.', final: true } as const;

/** A plan that ends with a sentence for the ferret. */
class Refused extends Error {}
const refuse = (sentence: string): never => {
  throw new Refused(sentence);
};

type Json = Readonly<Record<string, unknown>>;
const json = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const many = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const SHA = /^[0-9a-f]{40,64}$/u;
const enc = (name: string): string => name.split('/').map(encodeURIComponent).join('/');

class Reader {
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

  async repository(): Promise<{ readonly branch: string; readonly seenBy: string }> {
    const found = (await this.find('')) ?? refuse(UNREADABLE);
    const branch = text(found['default_branch']) || refuse(UNREADABLE);
    const visibility = text(found['visibility']) || (found['private'] === false ? 'public' : 'private');
    return { branch, seenBy: visibility === 'public' ? 'everybody' : `who may see this ${visibility} repository` };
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
    if (/^(?:refs|heads|tags)\//u.test(sent) || (await this.commit(`${other}/${sent}`)) !== undefined)
      return refuse(
        `GitHub starts a workflow by the short name of its branch or tag, and "${sent}" can mean two things here.`,
      );
    return { sha, ref, sent };
  }
}

/** The command taken apart: its words, and the one value of each flag. */
interface Taken {
  readonly argv: readonly string[];
  readonly words: readonly string[];
  readonly value: (flag: string) => string | undefined;
  /** Where the flag itself stands in the command: found by the walk, so a value that looks like a flag is never taken for one. */
  readonly at: (flag: string) => number | undefined;
  readonly has: (flag: string) => boolean;
}

/** The short flags of the commands below, by the long one they are. */
const LONG: Readonly<Record<string, string>> = {
  '-R': '--repo',
  '-b': '--body',
  '-d': '--draft',
  '-n': '--notes',
  '-p': '--prerelease',
  '-r': '--ref',
  '-y': '--yes',
};
const longOf = (flag: string): string => LONG[flag] ?? flag;

/** A flag twice is a question with two answers: refused, save the inputs of a workflow. */
function take(argv: readonly string[]): Taken {
  const known = commandFlags(`${argv[0]} ${argv[1]}`);
  const values = new Map<string, string>();
  const places = new Map<string, number>();
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (!arg.startsWith('-')) continue;
    const place = at;
    const [name, inline] = arg.split(/=(.*)/su, 2) as [string, string?];
    // `gh` reads 0, f, F, False and more as off: the question would say one thing and GitHub get another.
    if (known?.boolean.has(name) === true && inline !== undefined && inline !== 'true' && inline !== 'false')
      return refuse(`${name} is a switch: write it alone, or with =true or =false.`);
    const value = known?.value.has(name) === true ? (inline ?? argv[++at] ?? '') : (inline ?? 'true');
    if (name === '-f' || name === '--raw-field') continue;
    const flag = longOf(name);
    if (values.has(flag)) return refuse(`${flag} stands twice in this command. Name it once.`);
    values.set(flag, value);
    places.set(flag, place);
  }
  return {
    argv,
    words: positionals(argv) ?? [],
    value: flag => values.get(flag),
    at: flag => places.get(flag),
    has: flag => values.has(flag) && values.get(flag) !== 'false',
  };
}

/** The same command with this flag at this value. */
function withFlag({ argv, at: placeOf }: Taken, flag: string, value: string): readonly string[] {
  const at = placeOf(flag);
  if (at === undefined) return [...argv, flag, value];
  return (argv[at] as string).includes('=')
    ? [...argv.slice(0, at), `${flag}=${value}`, ...argv.slice(at + 1)]
    : [...argv.slice(0, at), argv[at] as string, value, ...argv.slice(at + 2)];
}

/** Where a tag stands, or would be made. GitHub ignores the target of a tag that exists; its own commit is sent all the same, should it go meanwhile. */
async function tagPlan(tag: string, target: string, github: Reader) {
  const there = await github.commit(`tags/${tag}`);
  if (there !== undefined)
    return { sha: there, there: true, line: `- Tag: ${code(tag)}, which stands at commit ${code(there)}` };
  const { sha } = await github.named(target);
  const from = SHA.test(target) ? '' : ` (${code(target)})`;
  return { sha, there: false, line: `- New tag: ${code(tag)} at commit ${code(sha)}${from}` };
}

/** A published release as GitHub has it. A draft is not found by its tag. */
async function release(tag: string, github: Reader) {
  const found =
    (await github.find(`/releases/tags/${enc(tag)}`)) ??
    refuse(
      `GitHub has no published release with the tag "${tag}" here (a draft is not found by its tag), so nobody was asked.`,
    );
  if (await github.draftOf(tag))
    return refuse(
      `A draft release has the tag "${tag}" too, so nobody can say which one the command would change. Give the draft another tag first.`,
    );
  const assets = many(found['assets']).map(json);
  return {
    target: text(found['target_commitish']),
    assets,
    line: `- Release now: ${short(text(found['name']) || tag)}, published ${code(text(found['published_at']) || 'never')}, ${assets.length === 1 ? '1 file' : `${assets.length} files`}`,
    seen: [
      ...['id', 'tag_name', 'name', 'body', 'draft', 'prerelease', 'target_commitish'].map(key => found[key] ?? null),
      assets.map(asset => [asset['id'], asset['name'], asset['size'], asset['updated_at']]),
    ],
  };
}

async function workflow(name: string, github: Reader) {
  if (!/^(?:[0-9]{1,20}|[A-Za-z0-9._-]+\.ya?ml)$/u.test(name))
    return refuse(
      'Name the workflow by its file, for example release.yml, so the person can be shown which one it is.',
    );
  const found =
    (await github.find(`/actions/workflows/${enc(name)}`)) ??
    refuse(`GitHub has no workflow "${name}" in this repository.`);
  const path = text(found['path']);
  return {
    path,
    line: `- Workflow: ${short(text(found['name']))}, ${code(path)}`,
    state: text(found['state']),
    seen: [found['id'], found['name'], path, found['state']],
  };
}

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/u;
const variableName = (name: string): string =>
  VARIABLE.test(name) ? name : refuse(`"${name.slice(0, 40)}" is no name GitHub takes for this.`);

type Make = (command: Taken, github: Reader) => Promise<Omit<Plan, 'argv'> & { readonly argv?: readonly string[] }>;

const PLANS: Readonly<Record<string, Make>> = {
  'workflow run': async (command, github) => {
    const [name = ''] = command.words;
    const { branch } = await github.repository();
    const flow = await workflow(name, github);
    const { sha, ref, sent } = await github.startsOn(command.value('--ref') ?? branch);
    const versions = await Promise.all(
      [sha, branch].map(async at =>
        text((await github.find(`/contents/${enc(flow.path)}?ref=${encodeURIComponent(at)}`))?.['sha']),
      ),
    );
    return {
      argv: withFlag(command, '--ref', sent),
      deed: `start workflow ${name}`,
      first: 'It runs at once. What it publishes or costs cannot be taken back.',
      facts: [
        flow.line,
        `- Runs on ${code(ref)}, now at commit ${code(sha)}`,
        ...(versions[0] === versions[1]
          ? []
          : [`- **This branch has another version of the workflow than ${code(branch)}.**`]),
      ],
      seen: [flow.seen, ref, sha, versions],
    };
  },
  'workflow enable': async (command, github) => {
    const flow = await workflow(command.words[0] ?? '', github);
    return {
      deed: `turn on workflow ${command.words[0]}`,
      facts: [flow.line, `- Now: ${code(flow.state)}`],
      seen: flow.seen,
    };
  },
  'workflow disable': async (command, github) => {
    const flow = await workflow(command.words[0] ?? '', github);
    return {
      deed: `turn off workflow ${command.words[0]}`,
      facts: [flow.line, `- Now: ${code(flow.state)}`],
      seen: flow.seen,
    };
  },
  'release create': async (command, github) => {
    const [tag = ''] = command.words;
    const { branch, seenBy } = await github.repository();
    const at = await tagPlan(tag, command.value('--target') ?? branch, github);
    return {
      argv: withFlag(command, '--target', at.sha),
      deed: `make release ${tag}`,
      ...(command.has('--draft')
        ? { first: 'A draft: only who may write here sees it.' }
        : { first: `Seen by ${seenBy}, at once.`, final: true }),
      facts: [
        at.line,
        ...(command.has('--generate-notes') ? ['- GitHub writes the notes itself, from the merged pull requests'] : []),
      ],
      seen: [at.sha, at.there, seenBy],
    };
  },
  'release edit': async (command, github) => {
    const [tag = ''] = command.words;
    const { seenBy } = await github.repository();
    const now = await release(tag, github);
    const target = command.value('--target');
    const next = command.value('--tag');
    const moved = next === undefined || next === tag ? undefined : await tagPlan(next, target ?? now.target, github);
    const sha = target === undefined ? undefined : (await github.named(target)).sha;
    const pinned = moved === undefined ? sha : moved.sha;
    return {
      argv: pinned === undefined ? command.argv : withFlag(command, '--target', pinned),
      deed: `change release ${tag}`,
      first: command.has('--draft') ? 'It is hidden: only who may write here sees it.' : `Seen by ${seenBy}.`,
      facts: [now.line, ...(moved === undefined ? [] : [moved.line])],
      seen: [now.seen, moved?.sha ?? null, sha ?? null, seenBy],
    };
  },
  'release delete': async (command, github) => {
    const [tag = ''] = command.words;
    const now = await release(tag, github);
    const sha = command.has('--cleanup-tag') ? await github.commit(`tags/${tag}`) : undefined;
    return {
      deed: `delete release ${tag}`,
      ...GONE,
      facts: [now.line, ...(sha === undefined ? [] : [`- Deletes the tag too, which stands at commit ${code(sha)}`])],
      seen: [now.seen, sha ?? null],
    };
  },
  'release delete-asset': async (command, github) => {
    const [tag = '', name = ''] = command.words;
    const now = await release(tag, github);
    const asset = now.assets.find(each => each['name'] === name) ?? refuse(`Release "${tag}" has no file "${name}".`);
    return {
      deed: `delete a file of release ${tag}`,
      ...GONE,
      facts: [now.line, `- File: ${code(name)}, ${code(String(asset['size']))} bytes`],
      seen: now.seen,
    };
  },
  'variable set': async (command, github) => {
    const name = variableName(command.words[0] ?? '');
    const value = command.value('--body') ?? refuse('Give the value with --body, so the person can be shown it.');
    // What `gh` sends for an empty value is not known, so nobody is told that it becomes empty.
    if (value === '') return refuse('An empty value cannot be asked for. Give a value, or delete the variable.');
    const now = await github.find(`/actions/variables/${name}`);
    return {
      deed: `set variable ${name}`,
      facts: [
        now === undefined
          ? `- New variable: ${code(name)}`
          : `- Variable ${code(name)} is now ${short(text(now['value']))}`,
      ],
      seen: now === undefined ? null : [now['value'], now['updated_at']],
    };
  },
  'variable delete': async (command, github) => {
    const name = variableName(command.words[0] ?? '');
    const now = (await github.find(`/actions/variables/${name}`)) ?? refuse(`There is no variable "${name}" here.`);
    return {
      deed: `delete variable ${name}`,
      ...GONE,
      facts: [`- Variable ${code(name)} is now ${short(text(now['value']))}`],
      seen: [now['value'], now['updated_at']],
    };
  },
  'secret delete': async (command, github) => {
    const name = variableName(command.words[0] ?? '');
    const now = (await github.find(`/actions/secrets/${name}`)) ?? refuse(`There is no secret "${name}" here.`);
    return {
      deed: `delete secret ${name}`,
      ...GONE,
      facts: [`- Secret ${code(name)}, last changed ${code(text(now['updated_at']))}. Its value is not known here`],
      seen: [now['created_at'], now['updated_at']],
    };
  },
  'label delete': async (command, github) => {
    const [name = ''] = command.words;
    const now =
      (await github.find(`/labels/${encodeURIComponent(name)}`)) ?? refuse(`There is no label "${name}" here.`);
    // Without it `gh` refuses to delete a label, and the person's yes would be used up for nothing.
    if (command.value('--yes') === 'false') return refuse('Leave out --yes=false: gh deletes no label with it.');
    return {
      argv: command.has('--yes') ? command.argv : [...command.argv, '--yes'],
      deed: `delete label ${name}`,
      ...GONE,
      facts: [
        `- Label ${short(name)}, ${text(now['description']) === '' ? 'without a description' : short(text(now['description']))}`,
        '- It goes from every issue and pull request that has it',
      ],
      seen: [now['id'], now['name'], now['description'], now['color']],
    };
  },
  'issue delete': async (command, github) => {
    const number = /^(?:#|https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/)?([1-9][0-9]{0,9})\/?$/u.exec(
      command.words[0] ?? '',
    )?.[1];
    if (number === undefined || command.words.length !== 1) return refuse('Name one issue by its number.');
    const now = (await github.find(`/issues/${number}`)) ?? refuse(`There is no issue ${number} here.`);
    return {
      deed: `delete issue ${number}`,
      ...GONE,
      facts: [
        `- Issue ${number}: ${short(text(now['title']))}, ${code(text(now['state']))}, ${String(now['comments'])} comments`,
      ],
      seen: [now['id'], now['title'], now['updated_at'], now['comments']],
    };
  },
};

/** The sentence for a command of an asking row that has no plan: nobody can be shown what it would do. */
export const notAskable = (argv: readonly string[]): string | undefined =>
  Object.hasOwn(PLANS, `${argv[0]} ${argv[1]}`)
    ? undefined
    : `Refused: "gh ${argv[0]} ${argv[1]}" stands at Ask me, and Ferretry cannot ask for it yet. Ask the person to do it on GitHub.`;

/** The plan of one command, or why nobody is asked. `argv` already names its repository. */
export async function planOf(argv: readonly string[], get: ReadRepository): Promise<Planned> {
  const unasked = notAskable(argv);
  if (unasked !== undefined) return { refused: unasked };
  try {
    const plan = await (PLANS[`${argv[0]} ${argv[1]}`] as Make)(take(argv), new Reader(get));
    return { ...plan, argv: plan.argv ?? argv };
  } catch (error) {
    return { refused: error instanceof Refused ? error.message : UNREADABLE };
  }
}

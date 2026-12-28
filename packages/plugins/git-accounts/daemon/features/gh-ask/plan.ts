/**
 * WHAT A YES WOULD LET THROUGH, made before anybody is asked: the FINAL command (repository, branch and commit filled in) and what GitHub
 * has there right now. That one list is shown, bound to the yes and sent; it is made again right before the send, and a difference is
 * another question. A command that is not here cannot be asked for, and says so.
 */
import { EVERYDAY, numberIn } from './everyday.ts';
import {
  AT_ONCE,
  enc,
  json,
  type Make,
  many,
  type Planned,
  Reader,
  type ReadRepository,
  refuse,
  Refused,
  SHA,
  take,
  text,
  UNREADABLE,
  withFlag,
} from './reader.ts';
import { code, short } from './text.ts';

export type { Plan } from './reader.ts';

const GONE = { first: 'This cannot be undone.', final: true } as const;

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

const PLANS: Readonly<Record<string, Make>> = {
  ...EVERYDAY,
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
      first: AT_ONCE,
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
    const number = numberIn(command.words, 'issue');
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

/** Ferretry sends this one as the API call that names the branch's commit (`branch-update.ts`): that call is what is planned. */
const REWRITTEN = 'pr update-branch';

/** The sentence for a command of an asking row that has no plan: nobody can be shown what it would do. */
export const notAskable = (argv: readonly string[]): string | undefined =>
  Object.hasOwn(PLANS, `${argv[0]} ${argv[1]}`) || `${argv[0]} ${argv[1]}` === REWRITTEN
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

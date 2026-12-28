/**
 * The everyday commands, for a person who set "Pull requests, issues and CI", "Labels, pin and lock", "Mark a draft as ready" or "Update a
 * branch" to Ask me. What they write is a text or a small change, so what decides is which thing it goes to and what stands there now.
 */
import { code, short } from './text.ts';
import {
  AT_ONCE,
  json,
  type Json,
  many,
  type Make,
  type Reader,
  refuse,
  SHA,
  type Taken,
  text,
  withFlag,
} from './reader.ts';

const NUMBERED = /^(?:#|https:\/\/github\.com\/[^/]+\/[^/]+\/(?:pull|issues)\/)?([1-9][0-9]{0,9})\/?$/u;

/** The one issue or pull request a command names, by its number or its address. */
export function numberIn(words: readonly string[], what: 'issue' | 'pull request'): string {
  const number = words.length === 1 ? NUMBERED.exec(words[0] as string)?.[1] : undefined;
  return number ?? refuse(`Name one ${what} by its number.`);
}

interface Thing {
  readonly name: string;
  readonly line: string;
  readonly now: Json;
  readonly seen: readonly unknown[];
}

/** An issue; GitHub calls a pull request one too, and says which it is. */
async function issue(command: Taken, github: Reader): Promise<Thing> {
  const number = numberIn(command.words, 'issue');
  const now = (await github.find(`/issues/${number}`)) ?? refuse(`There is no issue ${number} here.`);
  return thing(number, now['pull_request'] === undefined ? 'issue' : 'pull request', now);
}

async function pull(
  command: Taken,
  github: Reader,
): Promise<Thing & { readonly head: string; readonly branch: string; readonly fork: boolean }> {
  const number = numberIn(command.words, 'pull request');
  const now = (await github.find(`/pulls/${number}`)) ?? refuse(`There is no pull request ${number} here.`);
  const head = text(json(now['head'])['sha']);
  const repository = (side: string): string => text(json(json(now[side])['repo'])['full_name']);
  return {
    ...thing(number, 'pull request', now),
    head: SHA.test(head) ? head : refuse(`GitHub did not say at which commit pull request ${number} stands.`),
    branch: text(json(now['head'])['ref']),
    fork: repository('head') !== repository('base'),
  };
}

const thing = (number: string, name: string, now: Json): Thing => ({
  name: `${name} ${number}`,
  line: `- ${name[0]?.toUpperCase()}${name.slice(1)} ${number}: ${short(text(now['title']))}, ${code(text(now['state']))}`,
  now,
  seen: [now['id'], now['title'], now['state'], now['locked'] ?? null],
});

const at = (head: string): string => `- Stands at commit ${code(head)}`;

/**
 * What `gh` refuses where nobody sits at a terminal is refused before anybody is asked: else the person's yes would be used up for nothing.
 * The rules are `gh`'s own.
 */
const given =
  (enough: (command: Taken) => boolean, sentence: string, make: Make): Make =>
  async (command, github) =>
    enough(command) ? await make(command, github) : refuse(sentence);
const filled = (command: Taken, flag: string): boolean => (command.value(flag) ?? '').trim() !== '';
/** What a new issue or pull request must bring; its text may be empty, its title not. */
function needsWords(command: Taken): void {
  if (command.value('--recover') !== undefined) refuse('--recover works only at a terminal. Leave it out.');
  if (command.has('--dry-run')) refuse('--dry-run makes nothing, so there is nothing to ask. Leave it out.');
  if (!filled(command, '--title') || command.value('--body') === undefined)
    refuse('Give the title with --title and the text with --body.');
}
/** GitHub opens, closes or marks as ready no pull request that is merged. */
const merged = (now: Json): boolean => now['merged'] === true || text(now['merged_at']) !== '';
const changes = (command: Taken): boolean =>
  command.argv.slice(2).some(arg => arg.startsWith('-') && !/^(?:-R|--repo)(?:=|$)/u.test(arg));
const NO_CHANGE = 'Say what to change, for example with --title.';

/** Words that go out are read, and mailed, at once: said first, although the thing itself can be closed or changed again. */
async function wordsGoOut(command: Taken, github: Reader) {
  if (!['--body', '--comment'].some(command.has)) return { said: {}, seenBy: null };
  const { seenBy } = await github.repository();
  return { said: { first: `Seen by ${seenBy}, at once.` }, seenBy };
}

/** A small change to one thing, where nothing but the thing itself decides. */
const simple =
  (read: (command: Taken, github: Reader) => Promise<Thing>, verb: string): Make =>
  async (command, github) => {
    const it = await read(command, github);
    const { said, seenBy } = await wordsGoOut(command, github);
    return { deed: `${verb} ${it.name}`, ...said, facts: [it.line], seen: [...it.seen, seenBy] };
  };

/** What an edit writes over: the person sees the text that goes, and a yes counts only while it still stands. */
const edit =
  (read: (command: Taken, github: Reader) => Promise<Thing>): Make =>
  async (command, github) => {
    if (command.value('--title') !== undefined && !filled(command, '--title'))
      return refuse('A title cannot be empty.');
    const it = await read(command, github);
    const names = (key: string, field: string): readonly unknown[] => many(it.now[key]).map(each => json(each)[field]);
    return {
      deed: `change ${it.name}`,
      facts: [it.line, ...(command.has('--body') ? [`- Its text now: ${short(text(it.now['body']))}`] : [])],
      seen: [
        ...it.seen,
        it.now['body'] ?? null,
        names('labels', 'name'),
        names('assignees', 'login'),
        json(it.now['milestone'])['number'] ?? null,
        json(it.now['base'])['ref'] ?? null,
      ],
    };
  };

/** `gh` locks nothing that is locked. */
const lock =
  (read: (command: Taken, github: Reader) => Promise<Thing>): Make =>
  async (command, github) => {
    const it = await read(command, github);
    if (it.now['locked'] === true) return refuse(`This ${it.name} is locked already.`);
    return await simple(read, 'lock')(command, github);
  };

const comment =
  (read: (command: Taken, github: Reader) => Promise<Thing>): Make =>
  async (command, github) => {
    if (['--edit-last', '--delete-last', '--create-if-none'].some(command.has))
      return refuse(
        'The person can be asked only for a new comment: which one is the last can change until they answer.',
      );
    if (!filled(command, '--body')) return refuse('Give the comment with --body.');
    return await simple(read, 'comment on')(command, github);
  };

const label = async (name: string, github: Reader) => await github.find(`/labels/${encodeURIComponent(name)}`);
const labelLine = (now: Json): string =>
  `- Label now: ${short(text(now['name']))}, colour ${code(text(now['color']))}, ${text(now['description']) === '' ? 'without a description' : short(text(now['description']))}`;
const labelSeen = (now: Json): readonly unknown[] => [now['id'], now['name'], now['color'], now['description']];

const run =
  (verb: string, first: { readonly first?: string }): Make =>
  async (command, github) => {
    const job = command.value('--job');
    const [id = '', ...more] = command.words;
    const number = /^[1-9][0-9]{0,19}$/u;
    if (more.length > 0 || !(id === '' ? job !== undefined && number.test(job) : number.test(id)))
      return refuse('Name one run by its number.');
    if (job !== undefined && !number.test(job)) return refuse('Name the job by its number.');
    const work =
      job === undefined
        ? undefined
        : ((await github.find(`/actions/jobs/${job}`)) ?? refuse(`There is no job ${job} here.`));
    const of = work === undefined ? id : String(work['run_id']);
    if (id !== '' && id !== of) return refuse(`Job ${job} is not part of run ${id}.`);
    const now = (await github.find(`/actions/runs/${of}`)) ?? refuse(`There is no run ${of} here.`);
    return {
      deed: `${verb} run ${of}`,
      ...first,
      facts: [
        `- Run: ${short(text(now['name']))}, ${code(text(now['conclusion']) || text(now['status']))}, on ${code(text(now['head_branch']))} at commit ${code(text(now['head_sha']))}`,
        ...(work === undefined ? [] : [`- Only the job ${short(text(work['name']))}`]),
      ],
      seen: [now['id'], now['run_attempt'], now['head_sha'], work?.['id'] ?? null],
    };
  };

export const EVERYDAY: Readonly<Record<string, Make>> = {
  'pr create': async (command, github) => {
    needsWords(command);
    const { branch, seenBy, owner } = await github.repository();
    const head = command.value('--head') ?? refuse('Name the branch with --head.');
    if (head.includes(':')) return refuse('The person can be asked only for a branch of this repository.');
    const base = command.value('--base') ?? branch;
    const sha = (await github.commit(`heads/${head}`)) ?? refuse(`GitHub has no branch "${head}" here. Push it first.`);
    if ((await github.commit(`heads/${base}`)) === undefined) return refuse(`GitHub has no branch "${base}" here.`);
    // GitHub takes one open pull request from a branch into another.
    const same = `head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}`;
    const [there] = many(await github.find(`/pulls?state=open&${same}`)).map(json);
    if (there !== undefined)
      return refuse(`Pull request ${String(there['number'])} is open from "${head}" into "${base}" already.`);
    return {
      argv: withFlag(command, '--base', base),
      deed: 'open a pull request',
      first: `${command.has('--draft') ? 'A draft, seen' : 'Seen'} by ${seenBy}, at once.`,
      facts: [`- From branch ${code(head)}, now at commit ${code(sha)}, into ${code(base)}`],
      seen: [sha, seenBy],
    };
  },
  'pr edit': given(changes, NO_CHANGE, edit(pull)),
  'pr comment': comment(pull),
  'pr review': async (command, github) => {
    if (['--approve', '--request-changes', '--comment'].filter(command.has).length !== 1)
      return refuse('Say which review it is: --approve, --request-changes or --comment, one of them.');
    if (!command.has('--approve') && !filled(command, '--body'))
      return refuse('Give the words of the review with --body.');
    const it = await pull(command, github);
    const verb = command.has('--approve')
      ? 'approve'
      : command.has('--request-changes')
        ? 'ask for changes on'
        : 'review';
    const { seenBy } = await github.repository();
    return {
      deed: `${verb} ${it.name}`,
      first: `Seen by ${seenBy}, at once.`,
      facts: [it.line, at(it.head)],
      seen: [...it.seen, it.head, seenBy],
    };
  },
  'pr close': async (command, github) => {
    const it = await pull(command, github);
    if (merged(it.now)) return refuse(`This ${it.name} is merged already.`);
    const { said, seenBy } = await wordsGoOut(command, github);
    return {
      deed: `close ${it.name}`,
      ...said,
      facts: [
        it.line,
        ...(!command.has('--delete-branch')
          ? []
          : it.fork
            ? [`- Its branch ${code(it.branch)} is in another repository and stays there`]
            : [`- Deletes the branch ${code(it.branch)} too, which stands at commit ${code(it.head)}`]),
      ],
      seen: [...it.seen, seenBy, command.has('--delete-branch') ? [it.branch, it.head, it.fork] : null],
    };
  },
  'pr reopen': async (command, github) => {
    const it = await pull(command, github);
    if (merged(it.now)) return refuse(`This ${it.name} is merged already.`);
    return await simple(pull, 'open again')(command, github);
  },
  'pr ready': async (command, github) => {
    const it = await pull(command, github);
    if (text(it.now['state']) !== 'open') return refuse(`This ${it.name} is not open.`);
    return {
      deed: command.has('--undo') ? `make ${it.name} a draft` : `mark ${it.name} as ready`,
      facts: [it.line, at(it.head)],
      seen: [...it.seen, it.head, it.now['draft']],
    };
  },
  'pr lock': lock(pull),
  'pr unlock': simple(pull, 'unlock'),
  'issue create': async (command, github) => {
    needsWords(command);
    const { seenBy } = await github.repository();
    return { deed: 'write an issue', first: `Seen by ${seenBy}, at once.`, facts: [], seen: [seenBy] };
  },
  'issue edit': given(changes, NO_CHANGE, edit(issue)),
  'issue comment': comment(issue),
  'issue close': simple(issue, 'close'),
  'issue reopen': simple(issue, 'open again'),
  'issue lock': lock(issue),
  'issue unlock': simple(issue, 'unlock'),
  'issue pin': simple(issue, 'pin'),
  'issue unpin': simple(issue, 'unpin'),
  'run rerun': run('repeat', { first: AT_ONCE }),
  'run cancel': run('stop', {}),
  'label create': async (command, github) => {
    const [name = '', ...more] = command.words;
    if (name === '' || more.length > 0) return refuse('Name one label.');
    const now = await label(name, github);
    if (now !== undefined && !command.has('--force')) return refuse(`There is a label "${name}" here already.`);
    return {
      deed: `make label ${name}`,
      facts: [
        now === undefined ? `- New label: ${short(name)}` : `${labelLine(now)}. It is written over`,
        ...(command.value('--color') === undefined ? ['- No colour is given: `gh` picks one by chance'] : []),
      ],
      seen: now === undefined ? null : labelSeen(now),
    };
  },
  'label edit': async (command, github) => {
    const [name = '', ...more] = command.words;
    if (name === '' || more.length > 0) return refuse('Name one label.');
    if (!['--color', '--description', '--name'].some(flag => command.value(flag) !== undefined))
      return refuse('Say what to change: --color, --description or --name.');
    const now = (await label(name, github)) ?? refuse(`There is no label "${name}" here.`);
    return { deed: `change label ${name}`, facts: [labelLine(now)], seen: labelSeen(now) };
  },
  // `gh pr update-branch` as the daemon itself rewrote it (`branch-update.ts`): by number, and only while the branch stands at this commit.
  'api -X': async (command, github) => {
    const [, number = '', sha = ''] =
      /^repos\/[^/]+\/[^/]+\/pulls\/([0-9]+)\/update-branch expected_head_sha=([0-9a-f]+)$/u.exec(
        [command.argv[3], command.argv[5]].join(' '),
      ) ?? refuse('The person can be asked only for the plain command.');
    const now = (await github.find(`/pulls/${number}`)) ?? refuse(`There is no pull request ${number} here.`);
    const it = thing(number, 'pull request', now);
    const [head, base] = [json(now['head']), json(now['base'])];
    return {
      deed: `update ${it.name}`,
      facts: [
        it.line,
        `- Puts ${code(text(base['ref']))} into ${code(text(head['ref']))}, which stands at commit ${code(sha)}`,
      ],
      seen: [...it.seen, sha, head['ref'], base['ref']],
    };
  },
};

/** The way of a pull request from GitHub to its lead: a made-up GitHub, the real watcher, board and Work service, and notices in memory. */
import type { OnMergeRequest, PrLink, PullsFile, Task, TaskId } from '../../contract/index.ts';
import { GitHubWatcher, type GhOutcome, UnfiledRefiler } from '../../daemon/lib/github/index.ts';
import { OnMergeService } from '../../daemon/lib/work/on-merge.ts';
import { DIRECTORY, NOW } from './board.ts';
import { pullWorld } from './pulls.ts';
import { workTask, workWorld } from './work.ts';

export const REPOSITORY = 'pebble/garden';
export const pullUrl = (number: number): string => `https://github.com/${REPOSITORY}/pull/${String(number)}`;
export const sha = (letter: string): string => letter.repeat(40);

/** A pull request as the made-up GitHub holds it. */
export interface HubPull {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  /** The rollup of its checks; `null`: there is none. */
  checks: 'SUCCESS' | 'FAILURE' | 'PENDING' | null;
  head: string;
  review: 'CHANGES_REQUESTED' | 'APPROVED' | 'REVIEW_REQUIRED' | null;
  /** The newest review that asked for changes. */
  asked: string | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergeSha: string | null;
  mergedAt: string | null;
  reviews: { id: string; submittedAt: string; author: { login: string } }[];
  comments: { id: string; createdAt: string; author: { login: string } }[];
}

export const linkTo = (number: number, over: Partial<PrLink> = {}): PrLink => ({
  ...{ url: pullUrl(number), number, repo: REPOSITORY, state: 'open', draft: false, checks: 'pending' },
  ...{ mergedAt: null, mergeSha: null, releasedIn: null, polledAt: NOW },
  ...over,
});

const START = Date.parse(NOW);

export const pullFlow = (
  tasks: readonly Task[],
  options: {
    readonly first?: true;
    readonly watching?: () => boolean;
    readonly gone?: ReadonlySet<string>;
    readonly helper?: string;
  } = {},
) => {
  const clock = { ms: START };
  const now = (): string => new Date(clock.ms).toISOString();
  const world = workWorld(tasks, { helpers: DIRECTORY });
  (world.ports.clock as { now: () => string }).now = now;
  const hub = new Map<number, HubPull>();
  const gh = { outcome: undefined as GhOutcome | undefined, asked: 0 };
  const pull = (number: number): HubPull => {
    const known = hub.get(number);
    if (known !== undefined) return known;
    const made: HubPull = {
      ...{
        state: 'OPEN',
        draft: false,
        checks: 'PENDING',
        head: sha('c'),
        review: null,
        mergeable: 'MERGEABLE',
        asked: null,
      },
      ...{ createdAt: NOW, updatedAt: NOW, closedAt: null, mergeSha: null, mergedAt: null, reviews: [], comments: [] },
    };
    hub.set(number, made);
    return made;
  };
  // GitHub knows the open ones from the start.
  for (const pr of tasks.flatMap(task => task.links.prs)) if (pr.state === 'open') pull(pr.number);
  const answer = (query: string): GhOutcome => {
    const repository: Record<string, unknown> = { defaultBranchRef: { name: 'main' }, releases: { nodes: [] } };
    for (const [number, each] of hub) {
      if (query.includes(`p${String(number)}:`))
        repository[`p${String(number)}`] = {
          ...{ number, url: pullUrl(number), state: each.state, isDraft: each.draft, createdAt: each.createdAt },
          ...{ updatedAt: each.updatedAt, closedAt: each.closedAt },
          ...{ mergedAt: each.mergedAt, mergeCommit: each.mergeSha === null ? null : { oid: each.mergeSha } },
          ...{ headRefName: `feat/${String(number)}`, baseRefName: 'main', headRefOid: each.head },
          ...{ reviewDecision: each.review, mergeable: each.mergeable },
          asked: { nodes: each.asked === null ? [] : [{ id: each.asked }] },
          commits: {
            nodes: [
              { commit: { oid: each.head, statusCheckRollup: each.checks === null ? null : { state: each.checks } } },
            ],
          },
        };
      if (query.includes(`t${String(number)}:`))
        repository[`t${String(number)}`] = { reviews: { nodes: each.reviews }, comments: { nodes: each.comments } };
    }
    return { kind: 'ok', stdout: JSON.stringify({ data: { repository } }) };
  };
  const service = new OnMergeService(world.workPorts, world.board, world.work, options.watching ?? (() => true));
  const fails = { carry: undefined as string | undefined };
  const pulls = pullWorld({
    now,
    ...(options.first === true ? {} : { began: new Date(START - 60_000).toISOString() }),
    tasks: async ids => await world.store.many(ids),
    carryOut: async task => {
      if (fails.carry !== undefined) throw new Error(fails.carry);
      return await service.carryOut(task);
    },
    isGone: async ferret => options.gone?.has(ferret) === true,
    spokenFor: async ferret => (ferret === options.helper ? 'lead' : ferret),
    ...(options.watching === undefined ? {} : { watching: options.watching }),
  });
  const copies = { repositoryOf: async () => null, branchOf: async () => null };
  const projects = { projects: async () => [] };
  const diagnostics = { warn: (message: string) => void pulls.warnings.push(message) };
  /** A watcher as a start makes it: it remembers nothing of the one before. */
  const started = (): GitHubWatcher =>
    new GitHubWatcher({
      board: world.board,
      gh: {
        run: async args => {
          gh.asked += 1;
          return gh.outcome ?? answer(args.find(each => each.startsWith('query=')) ?? '');
        },
      },
      ...{ copies, projects, diagnostics, pulls: pulls.looks },
      sessions: { cwdOf: async () => null },
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
      clock: { now, random: () => 0.5 },
      unfiled: new UnfiledRefiler({
        ...{ board: world.board, projects, copies, diagnostics, clock: { now } },
        sessions: { boardOf: async () => null },
      }),
    });
  let watcher = started();
  return {
    ...{ world, clock, hub, gh, pull, service, fails, now, looks: pulls.looks },
    ...{ notices: pulls.notices, kept: pulls.kept, warnings: pulls.warnings },
    task: (id = 'F1'): Task => world.store.cards.get(id as TaskId) as Task,
    notes: (id = 'F1'): readonly string[] =>
      (world.store.cards.get(id as TaskId)?.history ?? []).flatMap(each => (each.type === 'note' ? [each.text] : [])),
    /** Looks again after `minutes` (five: long enough for a repository with an open one to be due; eleven: for every one). */
    look: async (minutes = 5): Promise<void> => {
      clock.ms += minutes * 60_000;
      await watcher.run();
    },
    restart: (): void => {
      watcher = started();
    },
    merge: (number: number, letter = 'a'): void => {
      Object.assign(pull(number), { state: 'MERGED', mergeSha: sha(letter), mergedAt: now() });
    },
    say: async (request: OnMergeRequest, ferret = 'lead', id = 'F1') =>
      await service.say(id as TaskId, request, { kind: 'ferret', ferret }),
    keep: (file: Partial<PullsFile>): void => {
      pulls.kept.file = { ...pulls.kept.file, ...file };
    },
  };
};

/** A task at work with these pull requests open. */
export const withPulls = (numbers: readonly number[], over: Partial<Task> = {}): Task => {
  const base = workTask({ kind: 'make', stage: 'work' }, over);
  return { ...base, links: { ...base.links, prs: numbers.map(number => linkTo(number)) } };
};

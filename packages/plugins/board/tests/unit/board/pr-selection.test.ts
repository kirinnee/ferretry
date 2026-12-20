/**
 * THE ONE PR SELECTION (E3' fix 4): a task keeps every PR it ever linked, but only the PRs of the spec that stands decide a live
 * question. The probes are the merge gate's two ways of going wrong with an old PR (a false hold, a missing hold), and the guard
 * is the mechanism: no board daemon file reads the raw link list; each asks `livePrs` or `prHistory`.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BoardProjectId,
  type LaneSet,
  type PrLink,
  type Task,
  livePrs,
  prHistory,
  prIdentity,
  prIdentityOfUrl,
  samePr,
  PrLinkSchema,
  tryItText,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { mergeGateOf } from '../../../daemon/lib/board/merge-gate.ts';
import { workTask } from '../../support/work.ts';
import { BoardQuerySchema, type BoardPrStateFilter } from '../../../contract/index.ts';
import { passesFilters } from '../../../daemon/lib/board/index.ts';
import { NO_BOARD_FILTERS, taskMatchesQuery, toServerQuery } from '../../../app/lib/board-model.ts';
import { boardTask as appTask } from '../app/board-support.ts';
import { boardTask, lanes, MACHINE, NOW, PROJECT } from './support.ts';

const laneSets: ReadonlyMap<BoardProjectId, LaneSet> = new Map([[PROJECT as BoardProjectId, lanes()]]);
const prLink = (number: number, repo: string, over: Partial<PrLink> = {}): PrLink =>
  ({
    ...PrLinkSchema.parse({
      url: `https://github.com/${repo}/pull/${String(number)}`,
      number,
      repo,
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
    }),
    ...over,
  }) as PrLink;
const links = (...prs: PrLink[]): Pick<Task, 'links'> => ({ links: { prs, branch: null, commits: [], docs: [] } });
const v2 = workSpecOf({ version: 2, markdown: '## Goal\n\nrevised\n' });

describe('livePrs and prHistory', () => {
  it('should keep an older version’s PR in the history and out of the live set, and read an unversioned link as version 1', () => {
    const task = workTask(
      { spec: v2 },
      {
        links: links(prLink(1, 'o/r', { specVersion: 1 } as never), prLink(2, 'o/r', { specVersion: 2 } as never))
          .links,
      },
    );
    expect(prHistory(task).map(pr => pr.number)).toEqual([1, 2]);
    expect(livePrs(task).map(pr => pr.number)).toEqual([2]);
    const unversioned = workTask({ spec: v2 }, links(prLink(3, 'o/r')));
    expect(livePrs(unversioned)).toEqual([]);
    expect(livePrs(boardTask({ ...links(prLink(3, 'o/r')) })).map(pr => pr.number)).toEqual([3]);
  });
});

describe('the merge gate reads only live PRs', () => {
  const ZINC = 'https://github.com/AtomiCloud/zinc/pull/42';
  const ARGON = 'https://github.com/AtomiCloud/argon/pull/7';
  const orders = new Map([[PROJECT as string, ['atomicloud/zinc', 'atomicloud/argon']]]);

  it('should not hold a v2 task’s PR on a v1 PR of an earlier repo that is still open (a false hold)', () => {
    const task = workTask(
      { spec: v2 },
      {
        id: 'F20',
        ...links(
          prLink(42, 'AtomiCloud/zinc', { specVersion: 1 } as never),
          prLink(7, 'AtomiCloud/argon', { specVersion: 2 } as never),
        ),
      },
    );
    const answer = mergeGateOf(ARGON, {
      index: new BoardIndex([task], MACHINE),
      laneSets,
      unreadable: [],
      repoOrders: orders,
    });
    expect(answer?.repoWaits).toEqual([]);
    // Its own current PRs still sequence: with both under v2 the later repo waits on the earlier one.
    const both = workTask(
      { spec: v2 },
      {
        id: 'F20',
        ...links(
          prLink(42, 'AtomiCloud/zinc', { specVersion: 2 } as never),
          prLink(7, 'AtomiCloud/argon', { specVersion: 2 } as never),
        ),
      },
    );
    expect(
      mergeGateOf(ARGON, { index: new BoardIndex([both], MACHINE), laneSets, unreadable: [], repoOrders: orders })
        ?.repoWaits,
    ).toEqual([{ card: { id: 'F20' }, pr: ARGON, first: ZINC }]);
  });

  it('should keep a v2 child’s wait on its lead’s unit when only its old v1 PR merged (a missing hold)', () => {
    const PR = 'https://github.com/kirinnee/ferretry/pull/42';
    const tasks = [
      boardTask({ id: 'F9' }),
      boardTask({ id: 'F1', ...links(prLink(42, 'kirinnee/ferretry')) }),
      workTask(
        { spec: v2 },
        {
          id: 'F5',
          parent: { id: 'F1' },
          ...links(prLink(50, 'kirinnee/ferretry', { state: 'merged', mergedAt: NOW, specVersion: 1 } as never)),
          dependsOn: [{ task: { id: 'F9' as Task['id'] }, until: 'shipped' as const }],
        },
      ),
    ];

    const answer = mergeGateOf(PR, { index: new BoardIndex(tasks, MACHINE), laneSets, unreadable: [] });

    // F5 ships nothing of its own under v2, so it rides F1's unit and its open wait on F9 is the PR's.
    expect(answer?.unit).toEqual([{ id: 'F1' }, { id: 'F5' }]);
    expect(answer?.waits).toEqual([{ card: { id: 'F5' }, on: { id: 'F9' }, until: 'shipped' }]);
  });
});

describe('the daemon and the client read a superseded task’s PRs the same way', () => {
  const merged = { state: 'merged', mergedAt: NOW, mergeSha: 'a'.repeat(40), specVersion: 1 };
  const openLink = { state: 'open', specVersion: 2 };
  const view = (links: Record<string, unknown>[]) =>
    appTask('F1', {
      work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 0 } },
      links: {
        prs: links.map((over, index) => ({
          url: `https://github.com/o/r/pull/${String(index + 1)}`,
          number: index + 1,
          repo: 'o/r',
          state: 'open',
          draft: false,
          checks: 'passing',
          mergedAt: null,
          mergeSha: null,
          releasedIn: null,
          polledAt: NOW,
          ...over,
        })),
        branch: null,
        commits: [],
        docs: [],
      },
    });
  const both = (task: ReturnType<typeof view>, filter: BoardPrStateFilter) => ({
    daemon: passesFilters(BoardQuerySchema.parse({ state: 'all', prState: filter }), {
      view: task,
      category: undefined,
    }),
    client: taskMatchesQuery(task, null, { ...toServerQuery(NO_BOARD_FILTERS), state: 'all', pr: filter }),
  });

  it.each(['none', 'draft', 'open', 'ci_red', 'merged', 'released'] as const)(
    'should agree on %s for a v2 task with only a merged v1 PR, and for one with a live open PR',
    filter => {
      const onlyOld = view([merged]);
      const live = view([merged, openLink]);
      const a = both(onlyOld, filter);
      const b = both(live, filter);
      expect(a.client).toBe(a.daemon);
      expect(b.client).toBe(b.daemon);
      // The old PR is history: v2 has none of its own, and nothing merged for it.
      expect(a.daemon).toBe(filter === 'none');
      expect(b.daemon).toBe(filter === 'open');
    },
  );
});

describe('guard: no board file reads the raw link list', () => {
  const root = join(import.meta.dir, '../../..');
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
    });
  const code = (text: string): string =>
    text
      .split('\n')
      .filter(line => !/^\s*(\/\/|\*|\/\*)/u.test(line))
      .join('\n');

  const extra = ['plugins/loops/daemon/lib/rounds/adapters.ts', 'plugins/warden/daemon/lib/focus-task.ts'].map(path =>
    join(root, '../..', path),
  );

  it('should find every PR read in a board daemon, app, cli or contract file, and the loops and warden readers, going through livePrs or prHistory', () => {
    const raw = /\blinks\??\.prs\b|\{[^}]*\bprs\b[^}]*\}\s*=\s*[\w.]*\blinks\b/u;
    const files = [...['daemon', 'app', 'cli', 'contract'].flatMap(dir => sources(join(root, dir))), ...extra].filter(
      path => !path.endsWith('contract/pr-selection.ts'),
    );
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter(path => raw.test(code(readFileSync(path, 'utf8'))));
    expect(offenders.map(path => path.slice(root.length + 1))).toEqual([]);
  });
});

describe('the try-it guide says where the spec that stands is, not where an older version was', () => {
  it('should leave an older version’s merged PR out of the standing, and name the PR of the version that stands', () => {
    const old = { ...prLink(1, 'o/r', { state: 'merged', mergedAt: NOW, specVersion: 1 } as never) };
    const now = { ...prLink(2, 'o/r', { specVersion: 2 } as never) };
    const guide = (prs: PrLink[]) =>
      tryItText(
        { howToTest: 'open it', links: { prs, docs: [] }, work: { kind: 'make', stage: 'work', spec: v2 } },
        () => 'ptr',
        4000,
      );

    expect(guide([old])).not.toContain('pull/1');
    expect(guide([old, now])).toContain('Not merged yet, so not shipped: https://github.com/o/r/pull/2');
    expect(guide([old, now])).not.toContain('pull/1');
  });
});

describe('one PR identity', () => {
  it('should read host, owner and repository without case, and the number exactly', () => {
    expect(samePr('https://github.com/o/r/pull/7', 'https://github.com/O/R/pull/7')).toBe(true);
    expect(samePr('https://github.com/o/r/pull/7', 'https://github.com/o/r/pull/8')).toBe(false);
    expect(samePr('https://github.com/o/r/pull/7', 'not a pr')).toBe(false);
    expect(prIdentity('O/R', 7)).toBe('github.com/o/r#7');
    expect(prIdentityOfUrl('https://github.com/O/R/pull/7')).toBe(prIdentity('o/r', 7));
  });

  it('should leave a re-linked row that merged before its link out of the live PRs', () => {
    const task = workTask(
      { spec: v2 },
      {
        links: links(
          prLink(7, 'o/r', {
            specVersion: 2,
            reassociatedAt: '2026-10-30T10:00:00.000Z',
            state: 'merged',
            mergedAt: '2026-10-30T09:59:00.000Z',
            mergeSha: 'a'.repeat(40),
          } as never),
        ).links,
      },
    );
    expect(livePrs(task)).toEqual([]);
  });
});

describe('guard: project placement reads live PRs only', () => {
  const github = join(import.meta.dir, '../../../daemon/lib/github');
  const text = (name: string) => readFileSync(join(github, name), 'utf8');

  it('should place a task by livePrs in the plan, and never read the history in the refiler', () => {
    const plan = text('plan.ts');
    const body = plan.slice(plan.indexOf('export const refileTargets'));
    expect(body).toContain('livePrs(task)');
    expect(body.slice(0, body.indexOf('\n  });'))).not.toContain('prHistory');
    expect(text('unfiled.ts')).not.toContain('prHistory');
    expect(text('unfiled.ts')).not.toMatch(/links\.prs/u);
  });
});

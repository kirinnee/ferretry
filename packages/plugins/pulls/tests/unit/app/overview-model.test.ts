import { describe, expect, it } from 'bun:test';
import {
  latestOf,
  openPullsOf,
  openTotal,
  orderedRepos,
  pullsShown,
  pullWord,
  pullWordTone,
  repoShape,
  titleOnARow,
  totalWord,
  WATCH_PULL_CAP,
} from '../../../app/features/overview/overview-model.ts';
import { type WatchedRepo, WatchedRepoSchema } from '../../../contract/index.ts';
import { pull } from '../../fixtures/pulls-list-views.ts';

const repoOf = (name: string, over: Record<string, unknown> = {}): WatchedRepo =>
  WatchedRepoSchema.parse({
    repo: { provider: 'github', owner: 'octo', name },
    account: 'github-1',
    login: 'me',
    pulls: [],
    checkedAt: '2026-02-03T11:59:00Z',
    ...over,
  });

const main = (ci: string | undefined, at: string, line = 'Fix the thing') => ({
  branch: 'main',
  commits: [{ sha: 'a'.repeat(7), line, by: 'alice', at }],
  ...(ci === undefined ? {} : { ci }),
  lookedAt: '2026-02-03T11:59:00Z',
});

describe('the repositories of the Overview', () => {
  it('orders failing CI of main first, then running, then the newest commit first', () => {
    const repos = [
      repoOf('quiet-old', { main: main('passing', '2026-02-01T10:00:00Z') }),
      repoOf('quiet-new', { main: main('passing', '2026-02-03T10:00:00Z') }),
      repoOf('runs', { main: main('running', '2026-01-01T10:00:00Z') }),
      repoOf('fails', { main: main('failing', '2025-12-01T10:00:00Z') }),
    ];
    expect(orderedRepos(repos).map(model => model.repo.repo.name)).toEqual(['fails', 'runs', 'quiet-new', 'quiet-old']);
  });

  it.each([
    [0, 'wide', false, { form: 'none', shown: 0, hidden: 0 }],
    [1, 'wide', false, { form: 'one', shown: 1, hidden: 0 }],
    [3, 'narrow', false, { form: 'cards', shown: 3, hidden: 0 }],
    [10, 'wide', false, { form: 'cards', shown: 6, hidden: 4 }],
    [10, 'narrow', false, { form: 'rows', shown: 5, hidden: 5 }],
    [10, 'narrow', true, { form: 'rows', shown: 10, hidden: 0 }],
    [4, 'wide', false, { form: 'cards', shown: 4, hidden: 0 }],
  ] as const)('with %i repositories (%s, opened %s) it draws %o', (count, layout, expanded, shape) => {
    expect(repoShape(count, layout, expanded)).toEqual(shape);
  });
});

describe('the open PRs of the Overview', () => {
  it('lists the PRs of all repositories newest movement first', () => {
    const view = {
      repos: [
        repoOf('a', { pulls: [pull(1, { updatedAt: '2026-02-01T10:00:00Z' })] }),
        repoOf('b', { pulls: [pull(2, { updatedAt: '2026-02-03T10:00:00Z' })] }),
      ],
    };
    expect(openPullsOf(view).map(each => each.pull.number)).toEqual([2, 1]);
  });

  it('shows 8 wide and 5 on a phone', () => {
    expect([pullsShown('wide'), pullsShown('narrow')]).toEqual([8, 5]);
  });

  it('says one word at the end, the first that is true: your Yes, CI fails, draft, comments, ready', () => {
    expect(pullWord(pull(1, { requestedMe: true, ci: 'failing', comments: 2 }))).toBe('needs your Yes');
    expect(pullWord(pull(1, { requestedMe: true, draft: true, ci: 'passing' }))).toBe('draft');
    expect(pullWord(pull(1, { ci: 'failing', draft: true, comments: 2 }))).toBe('CI fails');
    expect(pullWord(pull(1, { draft: true, comments: 2 }))).toBe('draft');
    expect(pullWord(pull(1, { comments: 2 }))).toBe('2 comments');
    expect(pullWord(pull(1, { comments: 1 }))).toBe('1 comment');
    // green and approved by itself is nobody's question: "ready", grey, never "needs your Yes"
    expect(pullWord(pull(1, { mine: true, review: 'approved', ci: 'passing' }))).toBe('ready');
    expect(pullWord(pull(1))).toBeUndefined();
  });

  it('colours the words: needs your Yes amber, CI fails red, the rest grey', () => {
    expect(['needs your Yes', 'CI fails', 'draft', 'ready'].map(pullWordTone)).toEqual([
      'warn',
      'err',
      'muted',
      'muted',
    ]);
  });

  it('counts exactly below the cap and as a floor ("30+") at it, never an exact-looking sum', () => {
    const few = [repoOf('a', { pulls: [pull(1), pull(2)] }), repoOf('b', { pulls: [pull(3)] })];
    expect(totalWord(openTotal(few))).toBe('3');
    const many = Array.from({ length: WATCH_PULL_CAP }, (_, index) => pull(index + 1));
    expect(totalWord(openTotal([repoOf('a', { pulls: many }), repoOf('b', { pulls: [pull(99)] })]))).toBe('31+');
    expect(totalWord(openTotal([]))).toBe('0');
  });
});

describe('the latest of the Overview', () => {
  it('blends commits on main and releases of all repositories, newest first, four', () => {
    const repos = [
      repoOf('a', {
        main: main('passing', '2026-02-03T09:00:00Z', 'Newest commit'),
        release: { tag: 'v2', at: '2026-02-03T11:00:00Z', lookedAt: '2026-02-03T11:59:00Z' },
      }),
      repoOf('b', { main: main('passing', '2026-02-02T09:00:00Z', 'Older commit') }),
    ];
    const items = latestOf(repos);
    expect(items.map(item => item.text)).toEqual(['v2', 'Newest commit', 'Older commit']);
    expect(items.map(item => item.kind)).toEqual(['release', 'commit', 'commit']);
    expect(latestOf([])).toEqual([]);
  });
});

describe('a PR named on a row', () => {
  it('keeps a short title whole, cuts a long one at a word with an ellipsis, and tidies spaces', () => {
    expect(titleOnARow('Add the export button')).toBe('Add the export button');
    expect(titleOnARow('  Add   the\nexport button ')).toBe('Add the export button');
    const long = 'Add the export button to the quay list and the harbour bell timetable page';
    const cut = titleOnARow(long);
    expect(cut).toBe('Add the export button to the quay list and the…');
    expect(cut.length).toBeLessThanOrEqual(49);
    expect(titleOnARow('x'.repeat(80))).toBe(`${'x'.repeat(48)}…`);
  });
});

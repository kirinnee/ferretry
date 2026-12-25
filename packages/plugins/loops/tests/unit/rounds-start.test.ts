import { describe, expect, test } from 'bun:test';
import { RoundStartRequestSchema } from '../../contract/index.ts';
import { factsOf } from '../../daemon/lib/rounds/adapters.ts';

describe('the request words', () => {
  test('the refusal of the builder as reviewer names that runtime and says what to do', () => {
    const refused = RoundStartRequestSchema.safeParse({
      folder: '/work/x',
      runtimes: { builder: 'claude-work', reviewers: ['claude-work'] },
    });
    expect(refused.success).toBe(false);
    const message = refused.success ? '' : refused.error.issues.map(issue => issue.message).join('; ');
    expect(message).toContain('reviewer claude-work is also the builder (claude-work)');
    expect(message).toContain(
      'give --reviewer another runtime. `fy runtime ls` shows every runtime that is set up here',
    );
    expect(message).toContain('take one that is ready (`fy recommend` may leave one out)');
    expect(message).toContain('Only if that list has a single one, the owner adds a second in Settings > Runtimes.');
    const verifier = RoundStartRequestSchema.safeParse({
      folder: '/work/x',
      runtimes: { builder: 'claude-work', reviewers: ['claude-review'], verifier: 'claude-work' },
    });
    const said = verifier.success ? '' : verifier.error.issues.map(issue => issue.message).join('; ');
    expect(said).toContain(
      'verifier claude-work is also the builder (claude-work): give --verifier another runtime. `fy runtime ls` shows every runtime that is set up here',
    );
  });

  test('two reviewers must be two runtimes, and none may be the builder’s', () => {
    const base = { folder: '/work/x', runtimes: { builder: 'a', reviewers: ['b', 'b'] } };
    expect(RoundStartRequestSchema.safeParse(base).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ ...base, runtimes: { builder: 'a', reviewers: ['a'] } }).success).toBe(
      false,
    );
    expect(
      RoundStartRequestSchema.safeParse({ ...base, runtimes: { builder: 'a', reviewers: ['b', 'c'] } }).success,
    ).toBe(true);
  });

  test('the folder is an absolute path with no `..`, and a repository needs its branch', () => {
    const runtimes = { builder: 'a', reviewers: ['b'] };
    expect(RoundStartRequestSchema.safeParse({ folder: 'relative', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a/../b', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a\nb', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a', runtimes, repo: { owner: 'o', name: 'r' } }).success).toBe(
      false,
    );
    expect(RoundStartRequestSchema.safeParse({ folder: '/a', runtimes, extra: 1 }).success).toBe(false);
  });
});

describe('what a loop reads of a task', () => {
  test('factsOf flattens the work block and nothing else', () => {
    const view = {
      id: 'F12',
      projectId: 'unfiled',
      assignee: null,
      owner: 'fy-lead',
      links: { prs: [{ url: 'https://github.com/o/r/pull/1' }] },
      work: {
        kind: 'make',
        stage: 'work',
        deadline: '2026-12-20T00:00:00.000Z',
        spec: { version: 1, bytes: 3, markdown: 'abc', approved: { via: 'none', at: 'x' } },
        triage: {
          size: 'small',
          risk: { level: 'low', tags: ['security', 'money'] },
          performance: { params: ['latency'], mode: 'felt' },
        },
      },
    };
    const read = factsOf(view as never);
    expect(read).toMatchObject({
      task: 'F12',
      stage: 'work',
      kind: 'make',
      size: 'small',
      risk: 'low',
      holder: 'fy-lead',
      specApproved: true,
    });
    expect(read.reviewTags).toEqual(['security']);
    expect(read.deadlineMs).toBe(Date.parse('2026-12-20T00:00:00.000Z'));
    expect(read.performance).toEqual({ params: ['latency'], mode: 'felt' });
  });
});

describe('the pull requests a loop reads of a task', () => {
  const link = (url: string, over: object = {}) => ({
    url,
    repo: /github\.com\/([^/]+\/[^/]+)\//u.exec(url)?.[1],
    state: 'open',
    headRefName: 'work/x',
    mergedAt: null,
    ...over,
  });
  const view = (prs: object[]) => ({
    id: 'F12',
    projectId: 'unfiled',
    owner: 'fy-lead',
    links: { prs },
    work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 3, markdown: 'abc' } },
  });

  test('every live PR is handed over with its repository and branch, none is chosen here', () => {
    const read = factsOf(
      view([
        link('https://github.com/o/other/pull/8', { specVersion: 2 }),
        link('https://github.com/o/r/pull/9', { specVersion: 2, changesRevision: 'a'.repeat(40) }),
      ]) as never,
    );
    expect(read.prs).toEqual([
      {
        url: 'https://github.com/o/other/pull/8',
        repo: 'o/other',
        state: 'open',
        headRef: 'work/x',
        revision: undefined,
      },
      { url: 'https://github.com/o/r/pull/9', repo: 'o/r', state: 'open', headRef: 'work/x', revision: 'a'.repeat(40) },
    ]);
  });

  test('a PR of a replaced spec version is history, not one of them', () => {
    const read = factsOf(
      view([
        link('https://github.com/o/r/pull/3', { specVersion: 1 }),
        link('https://github.com/o/r/pull/9', { specVersion: 2 }),
      ]) as never,
    );
    expect(read.prs.map(each => each.url)).toEqual(['https://github.com/o/r/pull/9']);
  });

  test('the spec identity binds the Board version and the text: a same-text replacement is a different spec', () => {
    const view = (version: number, markdown: string) => ({
      id: 'F12',
      projectId: 'unfiled',
      links: { prs: [] },
      work: {
        kind: 'make',
        stage: 'work',
        spec: { version, bytes: markdown.length, markdown, approved: { via: 'none', at: 'x' } },
      },
    });
    const digest = (version: number, markdown: string) => factsOf(view(version, markdown) as never).specDigest;
    expect(digest(1, 'abc')).toBe(digest(1, 'abc'));
    expect(digest(2, 'abc')).not.toBe(digest(1, 'abc'));
    expect(digest(1, 'abd')).not.toBe(digest(1, 'abc'));
    expect(digest(1, 'abc')).toStartWith('1:');
    expect(
      factsOf({ id: 'F12', projectId: 'unfiled', links: { prs: [] }, work: undefined } as never).specDigest,
    ).toBeUndefined();
  });
});

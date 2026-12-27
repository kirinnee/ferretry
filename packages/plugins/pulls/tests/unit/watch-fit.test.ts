import { describe, expect, test } from 'bun:test';
import {
  MAX_WATCHED_REPOS,
  WATCH_STATE,
  type WatchedPull,
  type WatchedRepo,
  WatchSnapshotSchema,
} from '../../contract/index.ts';
import { fitSnapshot, SNAPSHOT_BUDGET_BYTES, tellablePulls } from '../../daemon/features/watch/fit.ts';

const AT = '2026-12-09T08:00:00.000Z';
const repo = (n: number) => ({
  provider: 'github' as const,
  owner: 'acme',
  name: `repo-${String(n).padStart(4, '0')}`,
});
const pull = (n: number, titleChars: number): WatchedPull => ({
  repo: repo(0),
  number: n + 1,
  title: 't'.repeat(titleChars),
  author: { login: 'a'.repeat(39), avatarUrl: `https://${'a'.repeat(100)}` },
  state: 'open',
  draft: false,
  review: 'none',
  ci: 'passing',
  headSha: 'f'.repeat(40),
  headRef: 'h'.repeat(60),
  baseRef: 'main',
  // Newer numbers were updated later, so the newest PRs are the highest numbers.
  createdAt: AT,
  updatedAt: `2026-12-09T08:${String(n % 60).padStart(2, '0')}:00.000Z`,
  url: `https://github.com/${'u'.repeat(80)}`,
  mine: true,
  requestedMe: false,
  comments: 3,
});
const watched = (r: number, pulls: number, titleChars: number): WatchedRepo => ({
  repo: repo(r),
  account: 'github-12345678901234567890',
  login: 'someone',
  pulls: Array.from({ length: pulls }, (_, n) => pull(n, titleChars)),
  checkedAt: AT,
});
const snapshot = (repos: number, pulls: number, titleChars: number) =>
  WatchSnapshotSchema.parse({ repos: Array.from({ length: repos }, (_, r) => watched(r, pulls, titleChars)) });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('the watch snapshot of a project with many repositories', () => {
  test('holds the 500 repositories a project may have, and 500 more from elsewhere, and no more', () => {
    expect(MAX_WATCHED_REPOS).toBe(1000);
    const plain = (count: number) => ({ repos: Array.from({ length: count }, (_, r) => watched(r, 0, 10)) });
    expect(WatchSnapshotSchema.safeParse(plain(MAX_WATCHED_REPOS)).success).toBe(true);
    expect(WatchSnapshotSchema.safeParse(plain(MAX_WATCHED_REPOS + 1)).success).toBe(false);
  });

  test('a real size (500 repositories, 3 PRs each) is written whole: the same object, nothing cut', () => {
    const real = snapshot(500, 3, 80);
    expect(bytes(real)).toBeLessThan(SNAPSHOT_BUDGET_BYTES);
    expect(fitSnapshot(real)).toBe(real);
  });

  test('500 repositories with 100 PRs each is cut by bytes to fit, never refused: every repository stays, the newest PRs stay, each says it holds more', () => {
    const huge = snapshot(500, 100, 256);
    expect(bytes(huge)).toBeGreaterThan(WATCH_STATE.maxBytes as number);
    const fitted = fitSnapshot(huge);
    expect(bytes(fitted)).toBeLessThanOrEqual(SNAPSHOT_BUDGET_BYTES);
    expect(bytes(fitted)).toBeLessThan(WATCH_STATE.maxBytes as number);
    expect(fitted.repos.map(each => each.repo.name)).toEqual(huge.repos.map(each => each.repo.name));
    expect(WatchSnapshotSchema.safeParse(fitted).success).toBe(true);
    const first = fitted.repos[0] as WatchedRepo;
    expect(first.morePulls).toBe(true);
    expect(first.bytesCut).toBe(true);
    expect(first.pulls.length).toBeLessThan(100);
    // The kept ones are the newest of what it had (highest updatedAt first).
    const kept = first.pulls.map(each => each.updatedAt);
    expect(kept).toEqual([...kept].sort().reverse());
    const all = (huge.repos[0] as WatchedRepo).pulls
      .map(each => each.updatedAt)
      .sort()
      .reverse();
    expect(kept).toEqual(all.slice(0, kept.length));
  });

  test('a repository with fewer PRs than the step keeps all of them and does not claim more', () => {
    const mixed = WatchSnapshotSchema.parse({
      repos: [watched(0, 2, 20), ...Array.from({ length: 499 }, (_, r) => watched(r + 1, 100, 256))],
    });
    const fitted = fitSnapshot(mixed);
    const small = fitted.repos[0] as WatchedRepo;
    expect(small.pulls).toHaveLength(2);
    expect(small.morePulls).toBeUndefined();
    expect(small.bytesCut).toBeUndefined();
  });

  test('cutting is the same twice: what is compared at the next look is exactly what was kept', () => {
    const fitted = fitSnapshot(snapshot(500, 100, 256));
    expect(fitSnapshot(fitted)).toBe(fitted);
  });

  test('a PR a cut repository no longer holds is not told as new when it shows up again; one opened since the last look is', () => {
    const earlier: WatchedRepo = { ...watched(0, 2, 20), morePulls: true, bytesCut: true };
    const old = pull(40, 20);
    const fresh = { ...pull(41, 20), createdAt: '2026-12-09T09:00:00.000Z' };
    const held = earlier.pulls[0] as WatchedPull;
    expect(tellablePulls(earlier, [held, old, fresh]).map(each => each.number)).toEqual([held.number, fresh.number]);
    // A repository that kept everything tells every PR.
    expect(tellablePulls({ ...earlier, bytesCut: undefined }, [held, old, fresh])).toHaveLength(3);
    // GitHub's own page limit (more than 30 open PRs) is not a cut by bytes: an older PR that comes back into view is still told.
    expect(tellablePulls({ ...earlier, bytesCut: undefined, morePulls: true }, [held, old, fresh])).toHaveLength(3);
  });
});

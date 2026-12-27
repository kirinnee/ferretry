import { describe, expect, test } from 'bun:test';
import { WATCH_STATE, WatchSnapshotSchema, type WatchedPull } from '../../contract/index.ts';

const MIB = 1024 * 1024;
const AT = '2026-12-09T08:00:00.000Z';
const repo = (n: number) => ({
  provider: 'github' as const,
  owner: 'o'.repeat(39),
  name: `${'r'.repeat(95)}${String(n).padStart(5, '0')}`,
});
const pull = (n: number, titleChars: number, urlChars: number, refChars: number): WatchedPull => ({
  repo: repo(0),
  number: n + 1,
  title: 't'.repeat(titleChars),
  author: { login: 'a'.repeat(39), avatarUrl: `https://${'a'.repeat(urlChars - 8)}` },
  state: 'open',
  draft: false,
  review: 'changes_requested',
  ci: 'failing',
  headSha: 'f'.repeat(40),
  headRef: 'h'.repeat(refChars),
  baseRef: 'b'.repeat(refChars),
  createdAt: AT,
  updatedAt: AT,
  url: `https://${'u'.repeat(urlChars - 8)}`,
  mine: true,
  requestedMe: true,
  comments: 999,
});
/** The parts a repository holds beside its PRs: 30 runs, main's five commits with their CI word, and the newest release. */
const parts = (titleChars: number, urlChars: number, refChars: number) => {
  const url = `https://${'u'.repeat(urlChars - 8)}`;
  return {
    runs: Array.from({ length: 30 }, (_, n) => ({
      id: n + 1,
      name: 'w'.repeat(Math.min(100, titleChars)),
      title: 't'.repeat(Math.min(200, titleChars)),
      branch: 'b'.repeat(refChars),
      headSha: 'f'.repeat(40),
      event: 'pull_request',
      ci: 'failing' as const,
      startedAt: AT,
      updatedAt: AT,
      by: 'a'.repeat(39),
      url,
    })),
    runsAt: AT,
    main: {
      branch: 'm'.repeat(refChars),
      commits: Array.from({ length: 5 }, () => ({
        sha: 'e'.repeat(40),
        line: 'c'.repeat(Math.min(200, titleChars)),
        by: 'a'.repeat(39),
        at: AT,
        url,
      })),
      ci: 'failing' as const,
      lookedAt: AT,
      problem: 'p'.repeat(60),
    },
    release: { tag: 'v'.repeat(refChars), at: AT, url, lookedAt: AT, problem: 'p'.repeat(60) },
    morePulls: true,
  };
};
const snapshot = (repos: number, pulls: number, titleChars: number, urlChars: number, refChars: number) =>
  WatchSnapshotSchema.parse({
    repos: Array.from({ length: repos }, (_, r) => ({
      repo: repo(r),
      account: 'github-12345678901234567890',
      login: 'l'.repeat(100),
      pulls: Array.from({ length: pulls }, (_, n) => pull(n, titleChars, urlChars, refChars)),
      checkedAt: AT,
      ...parts(titleChars, urlChars, refChars),
    })),
  });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('the pulls watch snapshot size', () => {
  // Measured (this test, 2026-12-09), JSON bytes: every string at its schema limit, 50 repos x 100 PRs = 15,564,011 (over the cap);
  // GitHub's own limits (title 256, refs 100, urls 120), 50 x 100 = 6,374,011 (under 8 MiB, over 4 MiB);
  // a real watch, 10 repos x 30 PRs, ordinary strings = 254,301. So 8 MiB is the smallest round cap above the largest real document.
  test('should be larger than the cap only when every string of every PR is at its schema limit (a document GitHub cannot send)', () => {
    const pathological = bytes(snapshot(50, 100, 1024, 500, 255));
    expect(pathological).toBeGreaterThan(WATCH_STATE.maxBytes as number);
  });

  test('should stay under its 8 MiB cap at the largest size GitHub itself allows: 50 repos x 100 PRs, 256-character titles', () => {
    const largest = bytes(snapshot(50, 100, 256, 120, 100));
    expect(largest).toBeLessThan(WATCH_STATE.maxBytes as number);
    // ...and that same document is over the 4 MiB default, which is why the store declares more.
    expect(largest).toBeGreaterThan(4 * MIB);
  });

  test('should stay far under 4 MiB for a real watch: 10 repos x 30 PRs, 80-character titles, 60-character urls', () => {
    expect(bytes(snapshot(10, 30, 80, 60, 30))).toBeLessThan(1 * MIB);
  });
});

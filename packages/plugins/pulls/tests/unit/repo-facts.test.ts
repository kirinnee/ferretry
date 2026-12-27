import { describe, expect, test } from 'bun:test';
import { CI_NOT_READ, repoFacts, runMinutes, type WatchedRepo } from '../../contract/index.ts';

const AT = '2026-12-26T20:10:00.000Z';
const repo = (extra: Partial<WatchedRepo> = {}): WatchedRepo => ({
  repo: { provider: 'github', owner: 'anna', name: 'shop' },
  account: 'github-1',
  login: 'anna',
  pulls: [],
  checkedAt: AT,
  ...extra,
});
const commit = { sha: 'a'.repeat(40), line: 'Fix cart', at: AT };

describe('repoFacts', () => {
  test('should say "CI not read" for a watch stored before the main part existed', () => {
    const facts = repoFacts(repo());
    expect(facts.ci.word).toBe(CI_NOT_READ);
    expect([facts.mainState, facts.releaseState, facts.runsState]).toEqual(['unread', 'unread', 'unread']);
  });
  test('should say "CI fails" and count failing PRs', () => {
    const pull = { ci: 'failing' } as WatchedRepo['pulls'][number];
    const facts = repoFacts(
      repo({
        pulls: [pull, { ...pull, ci: 'passing' }],
        main: { branch: 'main', commits: [commit], ci: 'failing', lookedAt: AT },
      }),
    );
    expect(facts.ci.word).toBe('CI fails');
    expect([facts.openPulls, facts.failingPulls]).toEqual([2, 1]);
  });
  test('should say "No CI" for a repository with no commit', () => {
    expect(repoFacts(repo({ main: { branch: 'main', commits: [], ci: 'none', lookedAt: AT } })).ci.word).toBe('No CI');
  });
  test('should keep the old numbers and say since when after a failed look', () => {
    const facts = repoFacts(
      repo({ main: { branch: 'main', commits: [commit], ci: 'passing', lookedAt: AT, problem: 'rate-limited' } }),
    );
    // The word it had stays (the same newest commit); the card says since when beside it.
    expect(facts.ci.word).toBe('CI passes');
    expect(facts.commit?.line).toBe('Fix cart');
    expect(facts.unread).toEqual({ since: AT, code: 'rate-limited' });
  });
  test('should tell "looked, no release" (null) from "never read" (undefined)', () => {
    expect(repoFacts(repo({ release: { lookedAt: AT } })).releaseState).toBe('empty');
    expect(repoFacts(repo()).releaseState).toBe('unread');
    expect(repoFacts(repo({ main: { branch: 'main', commits: [], lookedAt: AT } })).mainState).toBe('empty');
    expect(repoFacts(repo({ runs: [], runsAt: AT })).runsState).toBe('empty');
  });
  test('a release or a run list that was not read never takes the CI word away; each says its own since', () => {
    const facts = repoFacts(
      repo({
        main: { branch: 'main', commits: [commit], ci: 'failing', lookedAt: AT },
        release: { tag: 'v1', at: AT, lookedAt: '2026-12-26T20:00:00.000Z', problem: 'pulls_paused' },
        runs: [],
        runsAt: '2026-12-26T19:00:00.000Z',
        runsProblem: 'pulls_paused',
      }),
    );
    expect(facts.ci.word).toBe('CI fails');
    expect(facts.unread).toBeUndefined();
    expect(facts.releaseUnread).toEqual({ since: '2026-12-26T20:00:00.000Z', code: 'pulls_paused' });
    expect(facts.runsUnread).toEqual({ since: '2026-12-26T19:00:00.000Z', code: 'pulls_paused' });
  });
  test('a failed main with no held word reads as not read, with the last good look', () => {
    const facts = repoFacts(
      repo({ main: { branch: 'main', commits: [commit], lookedAt: AT, problem: 'pulls_paused' } }),
    );
    expect(facts.ci).toEqual({ code: 'not-read', word: CI_NOT_READ });
    expect(facts.unread).toEqual({ since: AT, code: 'pulls_paused' });
  });
  test('open PRs are counted to what is held: "30+" when GitHub said there are more', () => {
    const pulls = Array.from({ length: 30 }, () => ({ ci: 'passing' }) as WatchedRepo['pulls'][number]);
    expect(repoFacts(repo({ pulls })).openPullsWord).toBe('30');
    const more = repoFacts(repo({ pulls, morePulls: true }));
    expect([more.openPullsWord, more.openPullsMore]).toEqual(['30+', true]);
  });
  test('a newest commit with no run (a release or [skip ci] commit) shows the red below it, always with "commits ago"', () => {
    const older = { ...commit, sha: 'b'.repeat(40), line: 'Older' };
    const failing = {
      id: 4,
      name: 'ci',
      title: 't',
      branch: 'main',
      headSha: older.sha,
      event: 'push',
      ci: 'failing' as const,
      startedAt: AT,
      updatedAt: AT,
    };
    const facts = repoFacts(
      repo({
        main: { branch: 'main', commits: [commit, older], ci: 'none', lookedAt: AT },
        runs: [failing],
        runsAt: AT,
      }),
    );
    expect(facts.ci).toEqual({ code: 'failing', word: 'CI fails, 1 commit ago', commitsAgo: 1, sha: older.sha });
    // None of the five has a run: a real "No CI".
    expect(
      repoFacts(repo({ main: { branch: 'main', commits: [commit, older], ci: 'none', lookedAt: AT }, runs: [] })).ci
        .word,
    ).toBe('No CI');
  });
  test('a CUT run list never says green for an older commit; a whole one may (run number 31 was the red one)', () => {
    const b = { ...commit, sha: 'b'.repeat(40), line: 'Older', at: '2026-12-26T19:00:00.000Z' };
    const runs = (edgeAt: string) => [
      ...Array.from({ length: 29 }, (_, n) => ({
        id: n + 10,
        name: `w${n}`,
        title: 't',
        branch: 'main',
        headSha: b.sha,
        event: 'push',
        ci: 'passing' as const,
        startedAt: '2026-12-26T19:40:00.000Z',
        updatedAt: '2026-12-26T19:45:00.000Z',
      })),
      {
        id: 1,
        name: 'other',
        title: 't',
        branch: 'x',
        headSha: 'c'.repeat(40),
        event: 'push',
        ci: 'passing' as const,
        startedAt: edgeAt,
        updatedAt: edgeAt,
      },
    ];
    const main = { branch: 'main', commits: [commit, b], ci: 'none' as const, lookedAt: AT };
    // The list is full and its edge (19:30) is AFTER the older commit's own time (19:00): its red workflow may be #31.
    const cut = repoFacts(repo({ main, runs: runs('2026-12-26T19:30:00.000Z'), runsAt: AT, runsFull: true }));
    expect(cut.ci).toEqual({ code: 'not-read', word: CI_NOT_READ });
    // The same list with the edge BEFORE the commit (18:00): everything of it is held, so the green is true.
    const whole = repoFacts(repo({ main, runs: runs('2026-12-26T18:00:00.000Z'), runsAt: AT, runsFull: true }));
    expect(whole.ci.word).toBe('CI passes, 1 commit ago');
    // Not full (fewer than 30 came from GitHub): whole, whatever the times.
    expect(repoFacts(repo({ main, runs: runs('2026-12-26T19:30:00.000Z'), runsAt: AT })).ci.code).toBe('passing');
    // A red one may still be said of a cut commit.
    const red = runs('2026-12-26T19:30:00.000Z').map((run, n) => (n === 3 ? { ...run, ci: 'failing' as const } : run));
    expect(repoFacts(repo({ main, runs: red, runsAt: AT, runsFull: true })).ci.code).toBe('failing');
  });
  test('should count a finished run in whole minutes, at least one', () => {
    expect(runMinutes({ startedAt: AT, updatedAt: '2026-12-26T20:14:10.000Z' })).toBe(4);
    expect(runMinutes({ startedAt: AT, updatedAt: AT })).toBe(1);
  });
});

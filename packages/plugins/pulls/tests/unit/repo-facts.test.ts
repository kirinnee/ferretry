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
    expect(facts.ci.word).toBe(CI_NOT_READ);
    expect(facts.commit?.line).toBe('Fix cart');
    expect(facts.unread).toEqual({ since: AT, code: 'rate-limited' });
  });
  test('should tell "looked, no release" (null) from "never read" (undefined)', () => {
    expect(repoFacts(repo({ release: { lookedAt: AT } })).releaseState).toBe('empty');
    expect(repoFacts(repo()).releaseState).toBe('unread');
    expect(repoFacts(repo({ main: { branch: 'main', commits: [], lookedAt: AT } })).mainState).toBe('empty');
    expect(repoFacts(repo({ runs: [], runsAt: AT })).runsState).toBe('empty');
  });
  test('should count a finished run in whole minutes, at least one', () => {
    expect(runMinutes({ startedAt: AT, updatedAt: '2026-12-26T20:14:10.000Z' })).toBe(4);
    expect(runMinutes({ startedAt: AT, updatedAt: AT })).toBe(1);
  });
});

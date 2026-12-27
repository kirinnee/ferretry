import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import type { WatchedMain, WatchedRun } from '../../contract/index.ts';
import { readMain } from '../../daemon/features/watch/main-read.ts';
import { observeRepo } from '../../daemon/features/watch/observe.ts';

const SHA = 'a'.repeat(40);
const AT = '2026-12-26T20:10:00.000Z';
const scope = { project: 'p', account: 'github-1' as GitAccountId, owner: 'anna', name: 'shop' };
const held: WatchedMain = {
  branch: 'main',
  commits: [{ sha: SHA, line: 'Fix cart', at: AT }],
  ci: 'passing',
  lookedAt: AT,
};
const run = (id: number, ci: WatchedRun['ci']): WatchedRun => ({
  id,
  name: 'ci',
  title: 't',
  branch: 'main',
  headSha: SHA,
  event: 'push',
  ci,
  startedAt: AT,
  updatedAt: AT,
});

/** A reader that serves one commit and counts every question. */
function reader() {
  const paths: string[] = [];
  const get = async (reading: { readonly path: string }) => {
    paths.push(reading.path);
    if (reading.path.includes('/commits?'))
      return ok({ body: [{ sha: SHA, commit: { message: 'Fix cart', committer: { date: AT } } }], fromCache: true });
    return err({ code: 'pulls_not_found', message: 'none' } as never);
  };
  return { paths, github: { get } as never };
}

describe('readMain: the two check reads are made only when they can have moved', () => {
  test('the same newest commit, a finished word and the same runs of it: one question (the commits), not three', async () => {
    const { paths, github } = reader();
    const read = await readMain(github, scope, 'main', AT, {
      held,
      runsNow: [run(1, 'passing')],
      heldRuns: [run(1, 'passing')],
      slowDue: false,
    });
    expect(read.ok && read.value.ci).toBe('passing');
    expect(paths.length).toBe(1);
  });

  test('while it RUNS, its two check pages are read at most once a minute, whatever the run list does', async () => {
    const running = { ...held, ci: 'running' as const, checksAt: '2026-12-26T20:10:00.000Z' };
    const soon = await readMain(reader().github, scope, 'main', '2026-12-26T20:10:30.000Z', {
      held: running,
      runsNow: [run(1, 'running')],
      heldRuns: [run(1, 'running')],
      slowDue: false,
    });
    expect(soon.ok && soon.value.ci).toBe('running');
    const asked = reader();
    await readMain(asked.github, scope, 'main', '2026-12-26T20:11:05.000Z', {
      held: running,
      runsNow: [run(1, 'running')],
      heldRuns: [run(1, 'running')],
      slowDue: false,
    });
    expect(asked.paths.length).toBe(3);
    const again = reader();
    await readMain(again.github, scope, 'main', '2026-12-26T20:10:30.000Z', {
      held: running,
      runsNow: [run(1, 'running')],
      heldRuns: [run(1, 'running')],
      slowDue: false,
    });
    expect(again.paths.length).toBe(1);
  });

  test('a main that is RED while other jobs go on is held to once a minute too', async () => {
    const red = { ...held, ci: 'failing' as const, checksAt: '2026-12-26T20:10:00.000Z' };
    const moved = { held: red, runsNow: [run(1, 'running')], heldRuns: [run(1, 'failing')], slowDue: false };
    const soon = reader();
    await readMain(soon.github, scope, 'main', '2026-12-26T20:10:30.000Z', moved);
    expect(soon.paths.length).toBe(1);
    const later = reader();
    await readMain(later.github, scope, 'main', '2026-12-26T20:11:05.000Z', moved);
    expect(later.paths.length).toBe(3);
  });

  test('its runs moved, the five-minute check is due, or the held word was still running: the checks are read', async () => {
    for (const look of [
      { held, runsNow: [run(1, 'failing')], heldRuns: [run(1, 'passing')], slowDue: false },
      { held, runsNow: [run(1, 'passing')], heldRuns: [run(1, 'passing')], slowDue: true },
      { held: { ...held, ci: 'running' as const }, runsNow: [], heldRuns: [], slowDue: false },
    ]) {
      const { paths, github } = reader();
      await readMain(github, scope, 'main', AT, look);
      expect(paths.length).toBe(3);
    }
  });
});

describe('observeRepo: a part that failed waits for the five-minute check while the PRs go on', () => {
  test('the runs are not asked again at the next look; the PR list still is; the old runs and the problem stay', async () => {
    const paths: string[] = [];
    const get = async (reading: { readonly path: string }) => {
      paths.push(reading.path);
      return reading.path.includes('/pulls?')
        ? ok({ body: [], fromCache: true })
        : err({ code: 'pulls_not_found', message: 'none' } as never);
    };
    const client = { get, getAll: async () => err({ code: 'pulls_not_found', message: 'none' } as never) } as never;
    const target = {
      project: 'p',
      repo: { provider: 'github', owner: 'anna', name: 'shop' },
      account: scope.account,
      login: 'anna',
    } as never;
    const seen = await observeRepo(client, target, [], async () => true, [], {
      held: { runs: [run(1, 'failing')], runsAt: AT, runsProblem: 'pulls_github_error' },
      nowIso: AT,
      slowDue: false,
    });
    expect(paths.some(path => path.includes('/actions/runs?per_page='))).toBe(false);
    expect(paths.some(path => path.includes('/pulls?'))).toBe(true);
    expect(seen.ok && [seen.value.runs?.length, seen.value.runsProblem]).toEqual([1, 'pulls_github_error']);
  });
});

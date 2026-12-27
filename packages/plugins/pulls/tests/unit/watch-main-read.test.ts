import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import type { WatchedMain, WatchedRun } from '../../contract/index.ts';
import { readMain } from '../../daemon/features/watch/main-read.ts';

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

import { describe, expect, it } from 'bun:test';
import { ferretPrFor, ferretPrLine } from '../../../app/features/ferret-pr/ferret-pr-line.ts';
import type { PullsClient } from '../../../app/lib/client.ts';
import type { FerretPull } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const where = {
  project: PROJECT,
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
  branch: 'feat/x',
} as const;
const pull = (patch: Partial<Extract<FerretPull, { outcome: 'pull' }>> = {}): FerretPull => ({
  outcome: 'pull',
  ...where,
  number: 9,
  url: 'https://github.com/octo/demo/pull/9',
  state: 'open',
  review: 'none',
  ci: 'passing',
  headSha: 'a'.repeat(40),
  checks: { total: 3, passed: 3, failed: 0, running: 0, queued: 0 },
  failedJobs: [],
  fetchedAt: '2026-12-14T10:00:00.000Z',
  ...patch,
});

describe('the line under a ferret on the Overview', () => {
  it('says the PR and how its checks stand, merged and closed without checks', () => {
    expect(ferretPrLine(pull())).toBe('PR #9 · checks pass');
    expect(ferretPrLine(pull({ ci: 'failing' }))).toBe('PR #9 · CI fails');
    expect(ferretPrLine(pull({ ci: 'running' }))).toBe('PR #9 · checks running');
    expect(ferretPrLine(pull({ ci: 'none' }))).toBe('PR #9 · no checks');
    expect(ferretPrLine(pull({ state: 'merged' }))).toBe('PR #9 merged');
    expect(ferretPrLine(pull({ state: 'closed', ci: 'failing' }))).toBe('PR #9 closed');
  });

  it('has no line for a branch with no PR, an unreadable one or an unplaced ferret', () => {
    expect(ferretPrLine(undefined)).toBeUndefined();
    expect(ferretPrLine({ outcome: 'none', ...where, fetchedAt: '2026-12-14T10:00:00.000Z' })).toBeUndefined();
    expect(
      ferretPrLine({ outcome: 'unavailable', why: 'no-repo', message: 'Ferretry does not know which repository.' }),
    ).toBeUndefined();
  });

  it('asks the daemon for the ferret itself, quietly', async () => {
    const reads: unknown[] = [];
    const client: PullsClient = {
      call: (async (route: string, init: unknown) => {
        reads.push({ route, init });
        return pull({ ci: 'failing' });
      }) as PullsClient['call'],
    };
    expect(await ferretPrFor(client).pr('f1')).toBe('PR #9 · CI fails');
    expect(reads).toEqual([
      { route: 'GET /v1/pulls/for-ferret/:ferret', init: { params: { ferret: 'f1' }, quiet: true } },
    ]);
  });

  it('hears the daemon say PRs changed, and stops when asked', () => {
    const heard: Array<(change: { project: string }) => void> = [];
    let stopped = 0;
    const client = {
      call: (async () => pull()) as PullsClient['call'],
      subscribe: ((_event: unknown, listener: (change: { project: string }) => void) => {
        heard.push(listener);
        return () => {
          stopped += 1;
        };
      }) as NonNullable<PullsClient['subscribe']>,
    } satisfies PullsClient;
    let calls = 0;
    const stop = ferretPrFor(client).subscribe(() => {
      calls += 1;
    });
    for (const listener of heard) listener({ project: PROJECT });
    expect(calls).toBe(1);
    stop();
    expect(stopped).toBe(1);
    // A client with no event feed has nothing to hear: no error, nothing to stop.
    expect(ferretPrFor({ call: client.call }).subscribe(() => undefined)()).toBeUndefined();
  });
});

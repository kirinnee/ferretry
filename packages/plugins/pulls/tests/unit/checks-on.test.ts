import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Log } from '@ferretry/kernel/contract';
import { CheckOnShaSchema, MAX_CHECK_NAME, MAX_REQUIRED_CHECKS, PULLS_CACHE } from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import {
  collapseChecks,
  readChecksOn,
  readingsOf,
  statusOfRun,
  statusOfState,
} from '../../daemon/features/ci/checks-on.ts';
import { readRequiredChecks } from '../../daemon/features/ci/required.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const NOW_SEC = 1_789_990_000;
const SCOPE = {
  project: PROJECT,
  account: FAKE_ACCOUNT,
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
} as const;
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function world() {
  const github = new FakeGithub();
  github.rate(5000, NOW_SEC + 3000);
  const nowMs = NOW_SEC * 1000;
  const folder = new MemoryStateFolder(() => nowMs);
  const cache = new PullsCache(folder.port([PULLS_CACHE]), () => nowMs, quiet);
  return { github, client: new GithubClient(github.accounts, cache, () => nowMs, quiet) };
}

const RUNS = `/repos/octo/demo/commits/${SHA}/check-runs?per_page=100`;
const STATUS = `/repos/octo/demo/commits/${SHA}/status?per_page=100`;
const run = (id: number, name: string, status: string, conclusion: string | null) => ({
  id,
  name,
  status,
  conclusion,
  head_sha: SHA,
  app: { slug: 'github-actions' },
});

describe('the word of one result', () => {
  test('a check run: green passes, undecided is pending, anything else fails', () => {
    expect(['success', 'neutral', 'skipped'].map(word => statusOfRun('completed', word))).toEqual([
      'pass',
      'pass',
      'pass',
    ]);
    // `stale` is pending (it is NOT a pass, unlike the PR list's CI word), and so is a run waiting for an approval.
    expect(statusOfRun('completed', 'stale')).toBe('pending');
    expect(statusOfRun('completed', 'action_required')).toBe('pending');
    for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'something-new'])
      expect(statusOfRun(status, null)).toBe('pending');
    for (const word of ['failure', 'timed_out', 'cancelled', 'startup_failure', 'brand-new'])
      expect(statusOfRun('completed', word)).toBe('fail');
    // Completed with no conclusion is an outcome nobody knows: never a pass.
    expect(statusOfRun('completed', null)).toBe('fail');
    expect(statusOfRun('completed', undefined)).toBe('fail');
  });

  test('a commit status: success passes, pending waits, failure, error and the unknown fail', () => {
    expect(statusOfState('success')).toBe('pass');
    expect(statusOfState('pending')).toBe('pending');
    for (const state of ['failure', 'error', 'odd']) expect(statusOfState(state)).toBe('fail');
  });
});

describe('collapse: the latest result per check name', () => {
  const reading = (
    name: string,
    status: 'pass' | 'fail' | 'pending',
    order: number,
    source: 'run' | 'status' = 'run',
  ) => ({
    name,
    status,
    source,
    order,
  });

  test('a re-run replaces what it re-ran, whichever order GitHub lists them in', () => {
    const failedThenPassed = collapseChecks([reading('unit', 'fail', 1), reading('unit', 'pass', 2)]);
    expect(failedThenPassed.get('unit')).toBe('pass');
    const listedBackwards = collapseChecks([reading('unit', 'pass', 2), reading('unit', 'fail', 1)]);
    expect(listedBackwards.get('unit')).toBe('pass');
    // The other way round: a green run that is re-run and now fails is a fail.
    expect(collapseChecks([reading('unit', 'pass', 1), reading('unit', 'fail', 2)]).get('unit')).toBe('fail');
    // A re-run still going is pending, not the old green.
    expect(collapseChecks([reading('unit', 'pass', 1), reading('unit', 'pending', 2)]).get('unit')).toBe('pending');
  });

  test('a name reported by both sources keeps the worse; names come out sorted, once each', () => {
    const out = collapseChecks([
      reading('lint', 'pass', 1),
      reading('lint', 'fail', 5, 'status'),
      reading('build', 'pass', 3),
      reading('build', 'pending', 9, 'status'),
      reading('a', 'pass', 1),
    ]);
    expect([...out]).toEqual([
      ['a', 'pass'],
      ['build', 'pending'],
      ['lint', 'fail'],
    ]);
  });

  test('a skipped run never replaces a run that ran: failure then skipped is a fail (the real ids of one commit)', () => {
    const collapsed = collapseChecks(
      readingsOf(
        {
          check_runs: [
            { id: 153050243014, name: 'Quick Checks', status: 'completed', conclusion: 'failure' },
            { id: 153061297006, name: 'Quick Checks', status: 'completed', conclusion: 'skipped' },
          ],
        },
        'check_runs',
      ),
    );
    expect(collapsed.get('Quick Checks')).toBe('fail');
    // Whichever order GitHub lists them in.
    const backwards = collapseChecks(
      readingsOf(
        {
          check_runs: [
            { id: 153061297006, name: 'Quick Checks', status: 'completed', conclusion: 'skipped' },
            { id: 153050243014, name: 'Quick Checks', status: 'completed', conclusion: 'failure' },
          ],
        },
        'check_runs',
      ),
    );
    expect(backwards.get('Quick Checks')).toBe('fail');
    // A run still going is not turned green by a later skipped run either.
    const going = readingsOf(
      {
        check_runs: [
          { id: 1, name: 'unit', status: 'in_progress', conclusion: null },
          { id: 2, name: 'unit', status: 'completed', conclusion: 'skipped' },
        ],
      },
      'check_runs',
    );
    expect(collapseChecks(going).get('unit')).toBe('pending');
  });

  test('a skipped run, then a newer run that ran and failed, is a fail; one that ran and passed is a pass', () => {
    const body = (conclusion: string) => ({
      check_runs: [
        { id: 1, name: 'unit', status: 'completed', conclusion: 'skipped' },
        { id: 2, name: 'unit', status: 'completed', conclusion },
      ],
    });
    expect(collapseChecks(readingsOf(body('failure'), 'check_runs')).get('unit')).toBe('fail');
    expect(collapseChecks(readingsOf(body('success'), 'check_runs')).get('unit')).toBe('pass');
  });

  test('a name whose only results are skipped is a pass; a newer ran result still replaces an older ran one', () => {
    const skipped = readingsOf(
      {
        check_runs: [
          { id: 1, name: 'unit', status: 'completed', conclusion: 'skipped' },
          { id: 2, name: 'unit', status: 'completed', conclusion: 'skipped' },
        ],
      },
      'check_runs',
    );
    expect(collapseChecks(skipped).get('unit')).toBe('pass');
    const rerun = readingsOf(
      {
        check_runs: [
          { id: 1, name: 'unit', status: 'completed', conclusion: 'failure' },
          { id: 2, name: 'unit', status: 'completed', conclusion: 'skipped' },
          { id: 3, name: 'unit', status: 'completed', conclusion: 'success' },
        ],
      },
      'check_runs',
    );
    expect(collapseChecks(rerun).get('unit')).toBe('pass');
  });

  test('nothing in, nothing out', () => {
    expect(collapseChecks([]).size).toBe(0);
  });
});

describe('readingsOf: only what parses and has a usable name', () => {
  test('drops a malformed item, an empty name and a name too long; keeps the rest', () => {
    const body = {
      check_runs: [
        run(1, 'ok', 'completed', 'success'),
        { id: 'x', name: 'bad id', status: 'completed' },
        run(2, '', 'completed', 'success'),
        run(3, 'n'.repeat(MAX_CHECK_NAME + 1), 'completed', 'success'),
        'not an object',
      ],
    };
    expect(readingsOf(body, 'check_runs').map(each => each.name)).toEqual(['ok']);
    expect(readingsOf({ check_runs: 'nope' }, 'check_runs')).toEqual([]);
    expect(readingsOf(null, 'statuses')).toEqual([]);
  });

  test('a status is ordered by its time, else by its id', () => {
    const body = {
      statuses: [
        { id: 7, context: 'ci/x', state: 'success', updated_at: '2026-11-01T10:00:00Z' },
        { id: 9, context: 'ci/y', state: 'failure' },
      ],
    };
    const [x, y] = readingsOf(body, 'statuses');
    expect(x?.order).toBe(Date.parse('2026-11-01T10:00:00Z'));
    expect(y?.order).toBe(9);
  });
});

describe('readChecksOn over a recorded GitHub', () => {
  test('collapses a re-run, folds both sources, and stamps every result with the commit', async () => {
    const w = world();
    w.github.set(RUNS, {
      total_count: 4,
      check_runs: [
        run(11, 'unit', 'completed', 'failure'),
        run(15, 'unit', 'completed', 'success'),
        run(12, 'lint', 'completed', 'stale'),
        run(13, 'build', 'in_progress', null),
      ],
    });
    w.github.set(STATUS, {
      state: 'failure',
      total_count: 1,
      statuses: [{ id: 3, context: 'ci/legacy', state: 'error', updated_at: '2026-11-01T10:00:00Z' }],
    });
    const out = await readChecksOn(w.client, SCOPE, SHA);
    expect(out.ok && out.value).toEqual([
      { name: 'build', sha: SHA, status: 'pending' },
      { name: 'ci/legacy', sha: SHA, status: 'fail' },
      { name: 'lint', sha: SHA, status: 'pending' },
      { name: 'unit', sha: SHA, status: 'pass' },
    ]);
    if (out.ok) for (const check of out.value) expect(CheckOnShaSchema.safeParse(check).success).toBe(true);
  });

  test('a commit GitHub does not have, or one with nothing reported, is an empty answer', async () => {
    const w = world();
    const missing = await readChecksOn(w.client, SCOPE, SHA);
    expect(missing.ok && missing.value).toEqual([]);
    w.github.set(RUNS, { total_count: 0, check_runs: [] });
    w.github.set(STATUS, { state: 'pending', total_count: 0, statuses: [] });
    const none = await readChecksOn(w.client, SCOPE, SHA);
    expect(none.ok && none.value).toEqual([]);
  });

  test('a read that did not answer fails the whole answer, never a quiet gap', async () => {
    const w = world();
    w.github.set(RUNS, { check_runs: [run(1, 'unit', 'completed', 'failure')] });
    w.github.fail(STATUS, 500);
    const out = await readChecksOn(w.client, SCOPE, SHA);
    expect(out.ok).toBe(false);
  });

  test('follows the next page of check runs', async () => {
    const w = world();
    const next = `<https://api.github.com/repos/octo/demo/commits/${SHA}/check-runs?per_page=100&page=2>; rel="next"`;
    w.github.set(RUNS, { check_runs: [run(1, 'unit', 'completed', 'success')] });
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { check_runs: [run(2, 'lint', 'completed', 'failure')] } }
        : { status: 200, body: { check_runs: [run(1, 'unit', 'completed', 'success')] }, headers: { link: next } },
    );
    w.github.set(STATUS, { statuses: [] });
    const out = await readChecksOn(w.client, SCOPE, SHA);
    expect(out.ok && out.value.map(each => `${each.name}:${each.status}`)).toEqual(['lint:fail', 'unit:pass']);
  });
});

describe('readRequiredChecks: branch protection', () => {
  const PATH = '/repos/octo/demo/branches/main/protection/required_status_checks';

  test('reads the older contexts and the newer checks, sorted and once each', async () => {
    const w = world();
    w.github.set(PATH, {
      url: 'https://api.github.com/repos/octo/demo/branches/main/protection/required_status_checks',
      strict: true,
      contexts: ['unit', 'lint'],
      checks: [
        { context: 'lint', app_id: 15368 },
        { context: 'build', app_id: null },
      ],
    });
    expect(await readRequiredChecks(w.client, SCOPE, 'main')).toEqual({
      kind: 'required',
      names: ['build', 'lint', 'unit'],
    });
  });

  test('only GitHub\'s own "not protected" 404s are unprotected', async () => {
    for (const message of ['Branch not protected', 'Required status checks not enabled']) {
      const w = world();
      w.github.fail(PATH, 404, {}, message);
      expect(await readRequiredChecks(w.client, SCOPE, 'main')).toEqual({ kind: 'unprotected' });
    }
  });

  test('a 403, or a 404 that is not "not protected" (a permission miss), is unreadable, never unprotected', async () => {
    const w = world();
    // The fake's own answer for what it does not have is a plain `Not Found`.
    const missing = await readRequiredChecks(w.client, SCOPE, 'main');
    expect(missing.kind).toBe('unreadable');
    w.github.fail(PATH, 403, {}, 'Must have admin rights to Repository.');
    expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unreadable');
  });

  test('a server error, a 401, a timeout-like failure or an odd body is unknown, never unprotected', async () => {
    for (const status of [401, 500, 502, 503]) {
      const w = world();
      w.github.fail(PATH, status);
      expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unknown');
    }
    const w = world();
    w.github.set(PATH, ['not', 'an', 'object']);
    expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unknown');
  });

  test('a paused read (rate limit spent) is unknown and asks GitHub nothing', async () => {
    const w = world();
    w.github.set(PATH, { contexts: ['unit'] });
    w.github.rate(0, NOW_SEC + 3000);
    expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unknown');
  });

  test('protection with no required checks is required with no names; an unusable branch is unknown and asks nothing', async () => {
    const w = world();
    w.github.set(PATH, { contexts: [], checks: [] });
    expect(await readRequiredChecks(w.client, SCOPE, 'main')).toEqual({ kind: 'required', names: [] });
    expect((await readRequiredChecks(w.client, SCOPE, 'has space')).kind).toBe('unknown');
    expect((await readRequiredChecks(w.client, SCOPE, '')).kind).toBe('unknown');
    expect(w.github.seen.filter(call => call.path.includes('has%20space'))).toEqual([]);
  });

  test('a slash in a branch is encoded', async () => {
    const w = world();
    w.github.set('/repos/octo/demo/branches/feat%2Fx/protection/required_status_checks', { contexts: ['unit'] });
    expect(await readRequiredChecks(w.client, SCOPE, 'feat/x')).toEqual({ kind: 'required', names: ['unit'] });
  });

  test('a set that does not fit is unknown, never truncated: too many names, or one empty or too long', async () => {
    const path = '/repos/octo/demo/branches/main/protection/required_status_checks';
    const many = Array.from({ length: MAX_REQUIRED_CHECKS + 20 }, (_, i) => `check-${String(i).padStart(3, '0')}`);
    for (const contexts of [many, ['unit', ''], ['unit', 'n'.repeat(MAX_CHECK_NAME + 1)]]) {
      const w = world();
      w.github.set(path, { contexts });
      expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unknown');
    }
    // Exactly the bound still fits, whole.
    const w = world();
    w.github.set(path, { contexts: many.slice(0, MAX_REQUIRED_CHECKS) });
    const out = await readRequiredChecks(w.client, SCOPE, 'main');
    expect(out.kind === 'required' && out.names).toHaveLength(MAX_REQUIRED_CHECKS);
  });
});

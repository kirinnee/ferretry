import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Log } from '@ferretry/kernel/contract';
import { CheckOnShaSchema, MAX_CHECK_NAME, MAX_REQUIRED_CHECKS, PULLS_CACHE } from '../../contract/index.ts';
import { GithubClient } from '../../daemon/adapters/github/client.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';
import {
  MAX_PAGES,
  collapseChecks,
  readChecksOn,
  readingsPage,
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
/** The two lists of a commit whose check runs are `runs`: no statuses. */
function commit(github: FakeGithub, runs: readonly unknown[]) {
  github.set(RUNS, { total_count: runs.length, check_runs: runs });
  github.set(STATUS, { sha: SHA, state: 'success', total_count: 0, statuses: [] });
}
const checksOf = (read: Awaited<ReturnType<typeof readChecksOn>>) =>
  read.kind === 'read' ? read.checks.map(each => `${each.name}:${each.status}`) : `unknown: ${read.why}`;
/** The checks of a body of check runs, collapsed as the judge would see them. */
const collapsedRuns = (body: unknown, sha = SHA) => {
  const page = readingsPage(body, 'check_runs', sha);
  if (page === undefined) throw new Error('not a list of check runs');
  return collapseChecks(page.entries.flatMap(entry => (entry.item === undefined ? [] : [entry.item])));
};
const status = (id: number, context: string, state: string, updated = '2026-11-01T10:00:00Z') => ({
  id,
  context,
  state,
  updated_at: updated,
});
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
    // A result that cannot be read (no conclusion, or one that is not text) is pending: never a pass, never a guess.
    expect(statusOfRun('completed', null)).toBe('pending');
    expect(statusOfRun('completed', undefined)).toBe('pending');
    expect(statusOfRun('completed', 7)).toBe('pending');
    expect(statusOfRun(undefined, 'success')).toBe('pending');
  });

  test('a commit status: success passes, pending waits, failure, error and the unknown fail', () => {
    expect(statusOfState('success')).toBe('pass');
    expect(statusOfState('pending')).toBe('pending');
    for (const state of ['failure', 'error', 'odd']) expect(statusOfState(state)).toBe('fail');
    expect(statusOfState(undefined)).toBe('pending');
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
  const runsOf = (...items: [number, string, string, string | null][]) => ({
    total_count: items.length,
    check_runs: items.map(([id, name, status, conclusion]) => ({ id, name, status, conclusion, head_sha: SHA })),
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
    const real = runsOf(
      [153050243014, 'Quick Checks', 'completed', 'failure'],
      [153061297006, 'Quick Checks', 'completed', 'skipped'],
    );
    expect(collapsedRuns(real).get('Quick Checks')).toBe('fail');
    // Whichever order GitHub lists them in.
    expect(collapsedRuns({ ...real, check_runs: [...real.check_runs].reverse() }).get('Quick Checks')).toBe('fail');
    // A run still going is not turned green by a later skipped run either.
    const going = runsOf([1, 'unit', 'in_progress', null], [2, 'unit', 'completed', 'skipped']);
    expect(collapsedRuns(going).get('unit')).toBe('pending');
  });

  test('a skipped run, then a newer run that ran and failed, is a fail; one that ran and passed is a pass', () => {
    const body = (conclusion: string) =>
      runsOf([1, 'unit', 'completed', 'skipped'], [2, 'unit', 'completed', conclusion]);
    expect(collapsedRuns(body('failure')).get('unit')).toBe('fail');
    expect(collapsedRuns(body('success')).get('unit')).toBe('pass');
  });

  test('a name whose only results are skipped is pending, never a pass; a newer ran result still replaces an older ran one', () => {
    const skipped = runsOf([1, 'unit', 'completed', 'skipped'], [2, 'unit', 'completed', 'skipped']);
    expect(collapsedRuns(skipped).get('unit')).toBe('pending');
    const rerun = runsOf(
      [1, 'unit', 'completed', 'failure'],
      [2, 'unit', 'completed', 'skipped'],
      [3, 'unit', 'completed', 'success'],
    );
    expect(collapsedRuns(rerun).get('unit')).toBe('pass');
  });

  test('a run whose conclusion cannot be read makes that name pending: an older success does not stand in for it', () => {
    for (const unreadable of [
      { id: 2, name: 'unit', status: 'completed', conclusion: 7 },
      { id: 2, name: 'unit', status: 'completed' },
      { id: 2, name: 'unit', status: 'completed', conclusion: null },
      { id: 2, name: 'unit', status: 5, conclusion: 'success' },
    ]) {
      const body = {
        total_count: 2,
        check_runs: [{ id: 1, name: 'unit', status: 'completed', conclusion: 'success' }, unreadable],
      };
      expect(collapsedRuns(body).get('unit')).toBe('pending');
    }
  });

  test('nothing in, nothing out', () => {
    expect(collapseChecks([]).size).toBe(0);
  });
});

describe('readingsPage: a list is read whole or not at all', () => {
  const items = (body: unknown, key: 'check_runs' | 'statuses' = 'check_runs') =>
    readingsPage(body, key, SHA)?.entries.flatMap(entry => (entry.item === undefined ? [] : [entry.item.name]));

  test('drops a name that is empty or too long, keeps the rest; counts every entry listed', () => {
    const body = {
      total_count: 3,
      check_runs: [
        run(1, 'ok', 'completed', 'success'),
        run(2, '', 'completed', 'success'),
        run(3, 'n'.repeat(MAX_CHECK_NAME + 1), 'completed', 'success'),
      ],
    };
    const page = readingsPage(body, 'check_runs', SHA);
    expect(items(body)).toEqual(['ok']);
    expect(page?.entries.map(entry => entry.id)).toEqual([1, 2, 3]);
    expect(page?.total).toBe(3);
  });

  test('an entry nobody can read, or a body that is not a list, is no page at all (never a shorter list)', () => {
    const ok = run(1, 'ok', 'completed', 'success');
    const none = (body: unknown, key: 'check_runs' | 'statuses' = 'check_runs') =>
      expect(readingsPage(body, key, SHA)).toBeUndefined();
    none({ total_count: 1, check_runs: [{ id: 'x', name: 'bad id', status: 'completed' }] });
    none({ total_count: 2, check_runs: [ok, 'not an object'] });
    none({ total_count: 1, check_runs: [{ id: 1, status: 'completed' }] });
    none({ total_count: 1, check_runs: 'nope' });
    none({ total_count: 1 });
    none(null, 'statuses');
    none({ total_count: 1, statuses: [{ id: 1, state: 'success' }] }, 'statuses');
  });

  test('a total_count that is not a number is no page (a body with total_count "1" and no runs read as an empty list)', () => {
    for (const total of ['1', undefined, null, -1, 1.5, Number.NaN]) {
      expect(readingsPage({ total_count: total, check_runs: [] }, 'check_runs', SHA)).toBeUndefined();
      expect(readingsPage({ total_count: total, statuses: [] }, 'statuses', SHA)).toBeUndefined();
    }
  });

  test('a check run of another commit is no page; one with no head_sha is read', () => {
    const other = 'b'.repeat(40);
    expect(
      readingsPage(
        { total_count: 1, check_runs: [{ ...run(1, 'unit', 'completed', 'success'), head_sha: other }] },
        'check_runs',
        SHA,
      ),
    ).toBeUndefined();
    expect(
      items({ total_count: 1, check_runs: [{ id: 1, name: 'unit', status: 'completed', conclusion: 'success' }] }),
    ).toEqual(['unit']);
    // Case aside it is the same commit.
    expect(
      readingsPage(
        { total_count: 1, check_runs: [{ ...run(1, 'unit', 'completed', 'success'), head_sha: SHA.toUpperCase() }] },
        'check_runs',
        SHA,
      ),
    ).toBeDefined();
  });

  test('a status needs a usable id and a valid timestamp, and a body naming another commit is no page', () => {
    const good = status(7, 'ci/x', 'success');
    expect(items({ total_count: 1, sha: SHA, statuses: [good] }, 'statuses')).toEqual(['ci/x']);
    const none = (entry: unknown, sha: unknown = SHA) =>
      expect(readingsPage({ total_count: 1, sha, statuses: [entry] }, 'statuses', SHA)).toBeUndefined();
    none({ ...good, id: undefined });
    none({ ...good, id: 'x' });
    none({ ...good, updated_at: undefined });
    none({ ...good, updated_at: 'not a date' });
    none(good, 'b'.repeat(40));
  });

  test('a status is ordered by its time, then its id', () => {
    const body = {
      total_count: 2,
      statuses: [status(7, 'ci/x', 'success', '2026-11-01T10:00:00Z'), status(9, 'ci/y', 'failure')],
    };
    const [x, y] =
      readingsPage(body, 'statuses', SHA)?.entries.flatMap(entry => (entry.item ? [entry.item] : [])) ?? [];
    expect(x).toMatchObject({ order: Date.parse('2026-11-01T10:00:00Z'), tie: 7 });
    expect(y).toMatchObject({ tie: 9 });
  });
});

describe('the real commit while its CI is still running (recorded `gh api`, 3e0203c0)', () => {
  // The check runs are the saved real answer: the edited/labeled run skipped every job, the real run is still queued,
  // and `Full CI` is its LAST job, so it has no check run yet.
  const real = JSON.parse(
    readFileSync(new URL('../fixtures/check-runs-while-ci-runs.json', import.meta.url), 'utf8'),
  ) as { check_runs: { name: string; head_sha: string }[] };
  const REAL_SHA = real.check_runs[0]?.head_sha ?? '';

  test('`Full CI` and `Integration Tests` are pending, not the pass of a no-op skipped run', async () => {
    const w = world();
    const base = `/repos/octo/demo/commits/${REAL_SHA}`;
    w.github.set(`${base}/check-runs?per_page=100`, real);
    w.github.set(`${base}/status?per_page=100`, { sha: REAL_SHA, total_count: 0, statuses: [] });
    const read = await readChecksOn(w.client, SCOPE, REAL_SHA);
    if (read.kind !== 'read') throw new Error(read.why);
    const by = new Map(read.checks.map(each => [each.name, each.status]));
    expect(by.get('Full CI')).toBe('pending');
    expect(by.get('Integration Tests')).toBe('pending');
    expect(by.get('Quick Checks')).toBe('pending');
    // A name whose real run did report keeps its result.
    expect(by.get('Proof Reuse')).toBe('pass');
  });

  test('pure: the recorded body reads `Full CI` and `Integration Tests` as pending whatever else is true of the commit', () => {
    expect(collapsedRuns(real, REAL_SHA).get('Full CI')).toBe('pending');
    expect(collapsedRuns(real, REAL_SHA).get('Integration Tests')).toBe('pending');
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
      sha: SHA,
      state: 'failure',
      total_count: 1,
      statuses: [status(3, 'ci/legacy', 'error')],
    });
    const out = await readChecksOn(w.client, SCOPE, SHA);
    expect(out.kind === 'read' && out.checks).toEqual([
      { name: 'build', sha: SHA, status: 'pending' },
      { name: 'ci/legacy', sha: SHA, status: 'fail' },
      { name: 'lint', sha: SHA, status: 'pending' },
      { name: 'unit', sha: SHA, status: 'pass' },
    ]);
    if (out.kind === 'read')
      for (const check of out.checks) expect(CheckOnShaSchema.safeParse(check).success).toBe(true);
  });

  test('a commit with nothing reported (every list answered, all empty) is a read of no checks', async () => {
    const w = world();
    commit(w.github, []);
    const none = await readChecksOn(w.client, SCOPE, SHA);
    expect(none).toEqual({ kind: 'read', checks: [] });
  });

  test('a commit GitHub does not have (404) is unknown, never an empty read', async () => {
    const w = world();
    const missing = await readChecksOn(w.client, SCOPE, SHA);
    expect(missing.kind).toBe('unknown');
  });

  test('a name whose only result is skipped is pending whatever the other runs say (a cancelled real run beside a no-op skip)', async () => {
    const w = world();
    commit(w.github, [
      run(1, 'Quick Checks', 'completed', 'cancelled'),
      run(2, 'Integration Tests', 'completed', 'skipped'),
    ]);
    expect(checksOf(await readChecksOn(w.client, SCOPE, SHA))).toEqual([
      'Integration Tests:pending',
      'Quick Checks:fail',
    ]);
  });

  test('the same check seen before and after its real run appeared: skipped-only is pending, a later failure is a fail', async () => {
    const before = world();
    commit(before.github, [run(1, 'Integration Tests', 'completed', 'skipped')]);
    expect(checksOf(await readChecksOn(before.client, SCOPE, SHA))).toEqual(['Integration Tests:pending']);
    const after = world();
    commit(after.github, [
      run(1, 'Integration Tests', 'completed', 'skipped'),
      run(2, 'Integration Tests', 'completed', 'failure'),
    ]);
    expect(checksOf(await readChecksOn(after.client, SCOPE, SHA))).toEqual(['Integration Tests:fail']);
  });

  test('a run counted twice across pages is one run: total_count 2 over one distinct run is unknown', async () => {
    const w = world();
    commit(w.github, []);
    const next = `<https://api.github.com/repos/octo/demo/commits/${SHA}/check-runs?per_page=100&page=2>; rel="next"`;
    const same = run(1, 'unit', 'completed', 'success');
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { total_count: 2, check_runs: [same] } }
        : { status: 200, body: { total_count: 2, check_runs: [same] }, headers: { link: next } },
    );
    expect((await readChecksOn(w.client, SCOPE, SHA)).kind).toBe('unknown');
  });

  test('a check-run body with total_count "1" and no runs is unknown, not a pass from the status list', async () => {
    const w = world();
    commit(w.github, []);
    w.github.set(RUNS, { total_count: '1', check_runs: [] });
    w.github.set(STATUS, { sha: SHA, total_count: 1, statuses: [status(5, 'unit', 'success')] });
    expect((await readChecksOn(w.client, SCOPE, SHA)).kind).toBe('unknown');
  });

  test('a next link that does not parse (or leaves the API host) is unknown, not a read of the first page', async () => {
    for (const link of [
      '<invalid-url>; rel="next"',
      '<https://evil.example/x?page=2>; rel="next"',
      '<http://api.github.com/x>; rel="next"',
    ]) {
      const w = world();
      commit(w.github, []);
      w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, () => ({
        status: 200,
        body: { total_count: 1, check_runs: [run(1, 'unit', 'completed', 'success')] },
        headers: { link },
      }));
      expect([link, (await readChecksOn(w.client, SCOPE, SHA)).kind]).toEqual([link, 'unknown']);
    }
  });

  test('a status with no id or no valid timestamp is unknown: it must not sort to zero beside a success', async () => {
    for (const bad of [
      { context: 'unit', state: 'failure' },
      { id: 6, context: 'unit', state: 'failure', updated_at: 'not a date' },
      { context: 'unit', state: 'failure', updated_at: 'not a date' },
    ]) {
      const w = world();
      commit(w.github, []);
      w.github.set(STATUS, { sha: SHA, total_count: 2, statuses: [status(5, 'unit', 'success'), bad] });
      expect([JSON.stringify(bad), (await readChecksOn(w.client, SCOPE, SHA)).kind]).toEqual([
        JSON.stringify(bad),
        'unknown',
      ]);
    }
  });

  test('the latest status of a context is by timestamp then id, whichever page lists it: same time, higher id (a failure on page 1) wins', async () => {
    const w = world();
    commit(w.github, []);
    const next = `<https://api.github.com/repos/octo/demo/commits/${SHA}/status?per_page=100&page=2>; rel="next"`;
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/status`, ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { sha: SHA, total_count: 2, statuses: [status(5, 'unit', 'success')] } }
        : {
            status: 200,
            body: { sha: SHA, total_count: 2, statuses: [status(6, 'unit', 'failure')] },
            headers: { link: next },
          },
    );
    expect(checksOf(await readChecksOn(w.client, SCOPE, SHA))).toEqual(['unit:fail']);
    // A later timestamp beats a higher id.
    const w2 = world();
    commit(w2.github, []);
    w2.github.set(STATUS, {
      sha: SHA,
      total_count: 2,
      statuses: [
        status(9, 'unit', 'failure', '2026-11-01T10:00:00Z'),
        status(2, 'unit', 'success', '2026-11-01T11:00:00Z'),
      ],
    });
    expect(checksOf(await readChecksOn(w2.client, SCOPE, SHA))).toEqual(['unit:pass']);
  });

  test("a pagination link to another commit's list cannot stamp that commit's green on this sha", async () => {
    const other = 'b'.repeat(40);
    const w = world();
    commit(w.github, []);
    const link = `<https://api.github.com/repositories/123/commits/${other}/check-runs?per_page=100&page=2>; rel="next"`;
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, () => ({
      status: 200,
      body: { total_count: 2, check_runs: [run(1, 'lint', 'completed', 'success')] },
      headers: { link },
    }));
    w.github.on('GET', `/repositories/123/commits/${other}/check-runs`, () => ({
      status: 200,
      body: { total_count: 2, check_runs: [{ ...run(2, 'unit', 'completed', 'success'), head_sha: other }] },
    }));
    expect((await readChecksOn(w.client, SCOPE, SHA)).kind).toBe('unknown');
  });

  test('a status body naming another commit is unknown', async () => {
    const w = world();
    commit(w.github, [run(1, 'unit', 'completed', 'success')]);
    w.github.set(STATUS, { sha: 'b'.repeat(40), total_count: 0, statuses: [] });
    expect((await readChecksOn(w.client, SCOPE, SHA)).kind).toBe('unknown');
  });

  test('a failed, malformed or incomplete list from ANY source is unknown, never a partial read that certifies a pass', async () => {
    const passed = [run(1, 'unit', 'completed', 'success')];
    const cases: [string, (w: ReturnType<typeof world>) => void][] = [
      [
        'check runs 404 beside a green status',
        w => {
          commit(w.github, passed);
          w.github.set(STATUS, { total_count: 1, statuses: [status(1, 'unit', 'success')] });
          w.github.fail(RUNS, 404);
        },
      ],
      [
        'check runs 200 without check_runs',
        w => {
          commit(w.github, passed);
          w.github.set(RUNS, { total_count: 1 });
          w.github.set(STATUS, { total_count: 1, statuses: [status(1, 'unit', 'success')] });
        },
      ],
      [
        'check runs that is not JSON',
        w => {
          commit(w.github, passed);
          w.github.set(RUNS, 'not json at all');
        },
      ],
      [
        'check runs with an entry that has no name',
        w => commit(w.github, [...passed, { id: 2, status: 'completed', conclusion: 'failure' }]),
      ],
      [
        'check runs whose total_count is more than listed',
        w => {
          commit(w.github, passed);
          w.github.set(RUNS, { total_count: 2, check_runs: passed });
        },
      ],
      [
        'commit statuses 404',
        w => {
          commit(w.github, passed);
          w.github.fail(STATUS, 404);
        },
      ],
      [
        'commit statuses 200 without statuses',
        w => {
          commit(w.github, passed);
          w.github.set(STATUS, { state: 'success', total_count: 1 });
        },
      ],
    ];
    for (const [label, arrange] of cases) {
      const w = world();
      arrange(w);
      const read = await readChecksOn(w.client, SCOPE, SHA);
      expect([label, read.kind]).toEqual([label, 'unknown']);
    }
  });

  test('a 404 on a later page of check runs is unknown (the first page alone would read unit as a pass)', async () => {
    const w = world();
    commit(w.github, []);
    const next = `<https://api.github.com/repos/octo/demo/commits/${SHA}/check-runs?per_page=100&page=2>; rel="next"`;
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, ({ query }) =>
      query.get('page') === '2'
        ? { status: 404, body: { message: 'Not Found' } }
        : { status: 200, body: { check_runs: [run(1, 'unit', 'completed', 'success')] }, headers: { link: next } },
    );
    expect((await readChecksOn(w.client, SCOPE, SHA)).kind).toBe('unknown');
  });

  test('a list still linking a next page at the page bound is unknown: a later failure on the dropped page is not hidden', async () => {
    const w = world();
    commit(w.github, []);
    const total = MAX_PAGES * 100 + 1;
    // `unit` is skipped on the first page and failed on the page past the bound.
    const all = Array.from({ length: total }, (_, i) =>
      i === 0
        ? run(1, 'unit', 'completed', 'skipped')
        : i === total - 1
          ? run(9_999_999, 'unit', 'completed', 'failure')
          : run(i + 1, `job-${i}`, 'completed', 'success'),
    );
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, ({ query }) => {
      const page = Number(query.get('page') ?? '1');
      // The page bound alone must refuse the cut list: its own total_count is not what stops it.
      const body = { total_count: 1, check_runs: all.slice((page - 1) * 100, page * 100) };
      return page * 100 < total
        ? {
            status: 200,
            body,
            headers: {
              link: `<https://api.github.com/repos/octo/demo/commits/${SHA}/check-runs?per_page=100&page=${page + 1}>; rel="next"`,
            },
          }
        : { status: 200, body };
    });
    const out = await readChecksOn(w.client, SCOPE, SHA);
    expect(out.kind).toBe('unknown');
  });

  test('a list that fits in the pages is read whole across them', async () => {
    const w = world();
    commit(w.github, []);
    const next = `<https://api.github.com/repos/octo/demo/commits/${SHA}/check-runs?per_page=100&page=2>; rel="next"`;
    w.github.on('GET', `/repos/octo/demo/commits/${SHA}/check-runs`, ({ query }) =>
      query.get('page') === '2'
        ? { status: 200, body: { total_count: 2, check_runs: [run(2, 'lint', 'completed', 'failure')] } }
        : {
            status: 200,
            body: { total_count: 2, check_runs: [run(1, 'unit', 'completed', 'success')] },
            headers: { link: next },
          },
    );
    expect(checksOf(await readChecksOn(w.client, SCOPE, SHA))).toEqual(['lint:fail', 'unit:pass']);
  });

  test('two runs of one name, the newer with a conclusion nobody can read: pending, not the older pass', async () => {
    const w = world();
    commit(w.github, [
      run(1, 'unit', 'completed', 'success'),
      { id: 2, name: 'unit', status: 'completed', conclusion: 12 },
    ]);
    expect(checksOf(await readChecksOn(w.client, SCOPE, SHA))).toEqual(['unit:pending']);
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

  test('a 200 body with neither a contexts nor a checks array is unknown, never an empty required set', async () => {
    for (const body of [
      { strict: true },
      {},
      { contexts: 'unit' },
      { checks: null },
      { strict: true, contexts: null },
    ]) {
      const w = world();
      w.github.set(PATH, body);
      expect([JSON.stringify(body), (await readRequiredChecks(w.client, SCOPE, 'main')).kind]).toEqual([
        JSON.stringify(body),
        'unknown',
      ]);
    }
  });

  test('an explicit empty contexts or checks array is an answer: required, nothing named', async () => {
    for (const body of [{ contexts: [] }, { checks: [] }, { contexts: [], checks: [] }]) {
      const w = world();
      w.github.set(PATH, body);
      expect(await readRequiredChecks(w.client, SCOPE, 'main')).toEqual({ kind: 'required', names: [] });
    }
  });

  test('a paused read (rate limit spent) is unknown and asks GitHub nothing', async () => {
    const w = world();
    w.github.set(PATH, { contexts: ['unit'] });
    w.github.rate(0, NOW_SEC + 3000);
    expect((await readRequiredChecks(w.client, SCOPE, 'main')).kind).toBe('unknown');
  });

  test('an unusable branch is unknown and asks nothing', async () => {
    const w = world();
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

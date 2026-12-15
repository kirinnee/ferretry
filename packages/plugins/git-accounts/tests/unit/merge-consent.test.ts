import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MergeClaimsState, MergeRequestsState } from '../../contract/index.ts';
import { MergeClaims } from '../../daemon/features/merge-consent/claims.ts';
import { immediateMergeArgs } from '../../daemon/features/merge-consent/target.ts';
import type { GitApiAnswer, GitApiCall } from '../../contract/index.ts';
import { GhRunner } from '../../daemon/features/gh-run/gh-runner.ts';
import { fakeCheckouts } from './fake-checkouts.ts';
import { MergeConsent, type MergeSetting, type MergeTarget } from '../../daemon/features/merge-consent/resolver.ts';

const ACCOUNT = 'github-4242';
const PROJECT = '00000000-0000-4000-8000-000000000001';
const HEAD = 'a'.repeat(40);
const BASE_MS = Date.parse('2026-12-08T12:00:00.000Z');

const base64 = (text: string): string => Buffer.from(text).toString('base64');
const ok = (body: unknown, etag?: string): GitApiAnswer => ({
  status: 200,
  body,
  headers: etag === undefined ? {} : { etag },
});
const missing: GitApiAnswer = { status: 404, body: { message: 'Not Found' }, headers: {} };

interface World {
  readonly consent: MergeConsent;
  readonly store: StubAsksV2Store;
  readonly reads: string[];
  readonly clock: { now: number };
  /** Timers the consent asked the clock for; `tick` runs the ones that are due. */
  readonly timers: { at: number; fn: () => void }[];
  tick: () => Promise<void>;
  setting: MergeSetting;
  files: Record<string, string>;
  fail: boolean;
  head: string;
  defaultBranch: string;
  state: string;
  restart: () => MergeConsent;
}

function world(options: { asks?: boolean; waitMs?: number; sleep?: () => Promise<void> } = {}): World {
  const store = new StubAsksV2Store();
  const reads: string[] = [];
  const clock = { now: BASE_MS };
  const timers: { at: number; fn: () => void }[] = [];
  const w = {
    setting: 'ask' as MergeSetting,
    files: {} as Record<string, string>,
    fail: false,
    head: HEAD,
    defaultBranch: 'main',
    state: 'open',
  };
  const api = async (_account: unknown, call: GitApiCall): Promise<GitApiAnswer> => {
    reads.push(`${call.method} ${call.path}${call.ifNoneMatch === undefined ? '' : ' (conditional)'}`);
    if (w.fail) throw new Error('GitHub is down');
    const [path = '', query = ''] = call.path.split('?');
    if (path === '/repos/acme/app') return ok({ default_branch: w.defaultBranch }, '"repo"');
    if (path === '/repos/acme/app/branches/' + w.defaultBranch) return ok({ commit: { sha: w.head } });
    const file = /^\/repos\/acme\/app\/contents\/(CLAUDE\.md|AGENTS\.md)$/u.exec(path)?.[1];
    if (file !== undefined) {
      expect(query).toBe(`ref=${w.head}`);
      const text = w.files[file];
      const etag = text === undefined ? undefined : '"' + base64(text) + '"';
      if (etag !== undefined && call.ifNoneMatch === etag) return { status: 304, body: null, headers: {} };
      return text === undefined
        ? missing
        : ok({ type: 'file', encoding: 'base64', content: base64(text), size: text.length }, etag);
    }
    return missing;
  };
  const disk = new MemoryStateFolder();
  const state = disk.port([MergeClaimsState, MergeRequestsState]);
  const restart = () =>
    new MergeConsent({
      state,
      claim: (target, ask) => new MergeClaims(state).claim(target, ask),
      setting: async () => w.setting,
      api,
      asks: () => {
        store.clock = Math.max(store.clock, Math.floor((clock.now - BASE_MS) / 1_000));
        return options.asks === false ? undefined : store.view('git-accounts');
      },
      nowMs: () => clock.now,
      waitMs: options.waitMs ?? 0,
      sleep: async () => await options.sleep?.(),
      after: (ms, fn) => void timers.push({ at: clock.now + ms, fn }),
    });
  const tick = async (): Promise<void> => {
    for (const timer of timers.filter(each => each.at <= clock.now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
    await new Promise(done => setTimeout(done, 5));
  };
  return Object.assign(w, { consent: restart(), restart, store, reads, clock, timers, tick });
}

const target = (extra: Partial<MergeTarget> = {}): MergeTarget => ({
  project: PROJECT,
  account: ACCOUNT as never,
  repo: 'acme/app',
  number: 12,
  title: 'Fix the thing',
  headSha: HEAD,
  ferret: 'ferret-1',
  ...extra,
});

describe('a ferret merges only with consent, and the consent says where it came from', () => {
  test('the project setting `always` allows, and names itself', async () => {
    const w = world();
    w.setting = 'always';
    expect(await w.consent.decide(target())).toEqual({ allowed: true, source: { kind: 'settings', value: 'always' } });
    expect(w.reads).toEqual([]);
  });

  test('`never` wins over everything: a CLAUDE.md that says yes, and an owner who would say yes', async () => {
    const w = world();
    w.setting = 'never';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('never') });
    // No question was raised for the owner, and GitHub was not even asked.
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a CLAUDE.md line on the default branch allows, naming the line, the file and the commit', async () => {
    const w = world();
    w.files['CLAUDE.md'] = '# App\n\nBe kind.\n- Ferrets may merge pull requests.\n';
    expect(await w.consent.decide(target())).toEqual({
      allowed: true,
      source: {
        kind: 'claude-md',
        repo: 'acme/app',
        path: 'CLAUDE.md',
        line: 4,
        text: '- Ferrets may merge pull requests.',
        sha: HEAD,
      },
    });
    expect(w.store.asks.size).toBe(0);
  });

  test('AGENTS.md counts the same way', async () => {
    const w = world();
    w.files['AGENTS.md'] = 'You may merge.\n';
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: true,
      source: { kind: 'claude-md', path: 'AGENTS.md', line: 1 },
    });
  });

  test('the file is read from GitHub at the default branch head, never from a folder: a ferret cannot grant itself leave', async () => {
    const w = world();
    // The branch a ferret edits is not the one GitHub names: only the default branch is read, pinned by commit.
    w.files['CLAUDE.md'] = '# nothing here\n';
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(w.reads.filter(read => read.includes('/contents/')).every(read => read.startsWith('GET '))).toBe(true);
    expect(w.reads).toContain('GET /repos/acme/app/branches/main');
  });

  test('a negated or conditional CLAUDE.md line is not leave', async () => {
    for (const line of [
      'Ferrets may not merge pull requests.',
      'Ferrets may merge pull requests only after CI is green.',
    ]) {
      const w = world();
      w.files['CLAUDE.md'] = `${line}\n`;
      expect((await w.consent.decide(target())).allowed).toBe(false);
    }
  });

  test('a veto in AGENTS.md ends a grant in CLAUDE.md', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    w.files['AGENTS.md'] = 'Never merge.\n';
    expect((await w.consent.decide(target())).allowed).toBe(false);
  });

  test('GitHub unreachable is no leave, never a yes', async () => {
    const w = world();
    w.fail = true;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(await w.consent.status(PROJECT, [{ repo: 'acme/app', account: ACCOUNT as never }])).toEqual({
      setting: 'ask',
      repos: [{ repo: 'acme/app', standing: null, note: expect.stringContaining('could not be asked') }],
    });
  });

  test('the standing answer is remembered for a minute and then asked again with the ETag', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.consent.decide(target());
    const first = w.reads.length;
    await w.consent.decide(target());
    expect(w.reads.length).toBe(first);
    w.clock.now += 61_000;
    await w.consent.decide(target());
    expect(w.reads.some(read => read === 'GET /repos/acme/app (conditional)')).toBe(true);
  });

  test('the status the project page shows names the setting or the line', async () => {
    const w = world();
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    expect(await w.consent.status(PROJECT, repos)).toMatchObject({
      setting: 'ask',
      repos: [{ repo: 'acme/app', standing: { kind: 'claude-md', line: 1, sha: HEAD } }],
    });
    w.setting = 'never';
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'never',
      repos: [{ repo: 'acme/app', standing: { kind: 'settings', value: 'never' } }],
    });
    expect(await world().consent.status(PROJECT, [{ repo: 'acme/app', account: undefined }])).toMatchObject({
      repos: [{ standing: null, note: expect.stringContaining('Link a GitHub account') }],
    });
  });
});

describe('without standing consent the owner is asked, once, for this merge', () => {
  const owner = (w: World) => w.store.view('agenda');

  test('no agenda, no standing consent: refused with a sentence that says how to get it', async () => {
    const verdict = await world({ asks: false }).consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('CLAUDE.md') });
  });

  test('raises one yes/no question about the ferret, and answers "still waiting" while it is open', async () => {
    const w = world();
    const first = await w.consent.decide(target());
    expect(first).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full).toMatchObject({ type: 'yesno', state: 'open', urgency: 2 });
    expect(ask?.full.title).toContain('ferret-1 wants to merge acme/app#12');
    // Asking again does not raise a second question.
    await w.consent.decide(target());
    expect(w.store.asks.size).toBe(1);
  });

  test('the owner says yes: this merge is allowed, naming the ask', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y1', by: 'host' });
    expect(await w.consent.decide(target())).toEqual({
      allowed: true,
      source: { kind: 'owner-yes', ask: ask!.full.id },
    });
  });

  test('one yes is one merge: once it has been used it covers no second', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y1', by: 'host' });
    expect((await w.consent.decide(target())).allowed).toBe(true);
    const yes = await w.consent.decide(target());
    if (!yes.allowed) throw new Error('expected approval');
    expect((await w.consent.dispatch(target(), yes.source)).allowed).toBe(true);
    expect(await w.consent.dispatch(target(), yes.source)).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('already used'),
    });
  });

  test('a yes is for the commit the owner was asked about: a new head asks again', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y1', by: 'host' });
    const moved = await w.consent.decide(target({ headSha: 'b'.repeat(40) }));
    expect(moved).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(2);
  });

  test('the owner says no: refused, and the sentence says so', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'reject' }, { requestId: 'n1', by: 'host' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('said no'),
    });
  });

  test('an answer from a paired device counts as the owner’s', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y1', by: 'device:phone' });
    expect((await w.consent.decide(target())).allowed).toBe(true);
  });

  test('a yes goes stale after 30 minutes: the ferret may ask again, and gets a new question', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y1', by: 'host' });
    w.clock.now += 31 * 60_000;
    const later = await w.consent.decide(target());
    expect(later).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(2);
  });

  test('a question nobody answers is not a yes: it stays "still waiting", never allowed', async () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) expect((await w.consent.decide(target())).allowed).toBe(false);
  });

  test('the API route needs standing consent: the owner’s one yes cannot be pinned to it', async () => {
    const w = world();
    const verdict = await w.consent.decide(target(), { standingOnly: true });
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('standing consent') });
    expect(w.store.asks.size).toBe(0);
  });
});

/** A ferret's `gh` through the runner: the gate sits in front of the seam. */
function ferretRunner(
  w: World,
  options: {
    pull?: object | 'missing';
    run?: () => Promise<{ exitCode: number; stdout: string; stderr: string }>;
    /** Runs while an audit record is being written: the window between the last consent check and the send. */
    duringAudit?: (event: string) => Promise<void>;
  } = {},
) {
  const ran: string[][] = [];
  const poked: object[] = [];
  const audits: { outcome: string; detail: Record<string, unknown> }[] = [];
  const pull = options.pull ?? { state: 'open', title: 'Fix the thing', head: { sha: HEAD } };
  const runner = new GhRunner({
    commonDirectory: fakeCheckouts([{ path: '/w', repos: [{ path: '.' }] }] as never),
    help: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    accounts: {
      list: async () =>
        [
          {
            id: ACCOUNT,
            provider: 'github',
            host: 'github.com',
            hostUserId: '4242',
            login: 'octo',
            scopes: [],
            keys: {},
          },
        ] as never,
      api: async (_account, call) => {
        if (call.path === '/repos/acme/app/pulls/12') return pull === 'missing' ? missing : ok(pull);
        if (call.path.startsWith('/repos/acme/app/pulls?state=open&head=acme:feature')) return ok([{ number: 12 }]);
        return missing;
      },
      run: async (_account, spec) => {
        ran.push([...spec.args]);
        if (options.run !== undefined) return await options.run();
        return { exitCode: 0, stdout: 'merged', stderr: '' };
      },
    },
    consent: w.consent,
    poke: async request => {
      poked.push(request);
    },
    projects: async () =>
      [
        {
          id: PROJECT,
          name: 'app',
          path: '/w',
          source: 'existing-folder',
          createdAt: '2026-11-19T00:00:00.000Z',
          accounts: [ACCOUNT],
          repos: [{ path: '.', remote: 'https://github.com/acme/app', provider: 'github' }],
        },
      ] as never,
    workFolder: async () => '/w',
    audit: async draft => {
      await options.duringAudit?.(String(draft.event));
      audits.push({ outcome: draft.outcome, detail: draft.detail as Record<string, unknown> });
    },
  });
  const ferret = (argv: string[]) => runner.run({ actor: { kind: 'host' }, ferret: 'ferret-1' }, { argv, cwd: '/w' });
  const person = (argv: string[]) => runner.run({ actor: { kind: 'host' }, personMerge: true }, { argv, cwd: '/w' });
  return { ferret, person, ran, audits, runner, poked };
}

describe('review regressions: merge authority at dispatch', () => {
  test('revoking settings while an ask is polling refuses immediately', async () => {
    let w: World;
    w = world({
      waitMs: 4_000,
      sleep: async () => {
        w.setting = 'never';
      },
    });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('never'),
    });
  });

  test('unchanged default-branch instructions are conditionally revalidated with 304 at dispatch', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'You may merge.';
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({
      allowed: true,
      source: { kind: 'claude-md', sha: HEAD },
    });
    expect(w.reads.some(read => read.includes('/contents/CLAUDE.md') && read.endsWith('(conditional)'))).toBe(true);
  });
  const approve = async (w: World, gh: ReturnType<typeof ferretRunner>) => {
    await gh.ferret(['pr', 'merge', '12']);
    const ask = [...w.store.asks.values()].at(-1)!;
    await w.store.view('agenda').answer(ask.full.id, { effect: 'approve' }, { requestId: 'approved', by: 'host' });
    return ask.full.id;
  };

  test('P8 fences URLs and -R before reading consent from another project', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '-R', 'acme/other', '12'],
      ['pr', 'merge', 'https://github.com/acme/other/pull/12'],
      ['api', '-X', 'PUT', 'repos/acme/other/pulls/12/merge'],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('not a repo') });
    expect(gh.ran).toEqual([]);
    expect(w.reads).toEqual([]);
    expect(w.store.asks.size).toBe(0);
  });

  test('P8 refuses default-branch changes, consent-file writes and git refs', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    for (const argv of [
      ['api', '-X', 'PATCH', 'repos/acme/app', '-f', 'default_branch=feature'],
      ['api', '-X', 'PUT', 'repos/acme/app/contents/CLAUDE.md', '-f', 'content=x'],
      ['api', '-X', 'PATCH', 'repos/acme/app/git/refs/heads/main', '-f', 'sha=' + HEAD],
    ])
      expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('zero-padded merge numbers cannot bypass never or ask', async () => {
    for (const setting of ['never', 'ask'] as const) {
      const w = world();
      w.setting = setting;
      const gh = ferretRunner(w);
      for (const number of ['12', '012', '0012']) {
        expect(await gh.ferret(['api', '-X', 'PUT', '/repos/acme/app/pulls/' + number + '/merge'])).toHaveProperty(
          'refused',
        );
      }
      expect(gh.ran).toEqual([]);
    }
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/0012/merge'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('ambiguous cancellations and merge-shaped writes never dispatch', async () => {
    const w = world();
    w.setting = 'never';
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--disable-auto', '--disable-auto=false'],
      ['pr', 'merge', '12', '--disable-auto', '--auto'],
      ['pr', 'merge', '12', '--disable-auto', '--squash'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/0/merge'],
      ['api', '-X', 'DELETE', 'repos/acme/app/pulls/12/MERGE'],
      ['api', '-X', 'POST', 'repos/acme/app/merges'],
      ['api', 'graphql', '-f', 'query=mutation { enqueuePullRequest(input: {}) {clientMutationId} }'],
    ])
      expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([['pr', 'merge', '12', '-R', 'acme/app', '--disable-auto']]);
  });

  test.each(['', HEAD.slice(0, 7), 'b'.repeat(40)])(
    'one-time consent replaces caller pin %s with full approved SHA',
    async pin => {
      const w = world();
      const gh = ferretRunner(w);
      await approve(w, gh);
      expect(await gh.ferret(['pr', 'merge', 'feature', '--match-head-commit=' + pin])).toMatchObject({ exitCode: 0 });
      expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    },
  );

  test('concurrent dispatches claim one yes once, and a new resolver cannot reuse it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await approve(w, gh);
    const answers = await Promise.all([gh.ferret(['pr', 'merge', '12']), gh.ferret(['pr', 'merge', '12'])]);
    expect(answers.filter(a => 'exitCode' in a)).toHaveLength(1);
    expect(gh.ran).toHaveLength(1);
    const restarted = Object.assign(w, { consent: w.restart() });
    expect(await ferretRunner(restarted).ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('already used'),
    });
  });

  test('a dispatch that throws after sending still spends its approval', async () => {
    const w = world();
    const gh = ferretRunner(w, {
      run: async () => {
        throw new Error('connection dropped');
      },
    });
    await approve(w, gh);
    const result = await gh.ferret(['pr', 'merge', '12']).catch(error => error);
    expect(result.message).toBe('connection dropped');
    expect(await gh.ferret(['pr', 'merge', '12'])).toHaveProperty('refused');
    expect(gh.ran).toHaveLength(1);
  });

  test('a one-time immediate merge refuses a queue requirement and cannot enable auto-merge', async () => {
    const w = world();
    const gh = ferretRunner(w, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'HTTP 405: merge queue required' }),
    });
    await approve(w, gh);
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('Use GitHub to queue it'),
    });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('dispatch rechecks settings and conditionally fetches revoked standing consent', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'You may merge.';
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    w.files['CLAUDE.md'] = 'Never merge.';
    expect((await w.consent.dispatch(target(), first.source)).allowed).toBe(false);
    expect(w.reads.filter(read => read === 'GET /repos/acme/app (conditional)')).toHaveLength(1);
    expect(w.reads).toContain('GET /repos/acme/app/contents/CLAUDE.md?ref=' + HEAD + ' (conditional)');
    w.setting = 'always';
    const standing = await w.consent.decide(target());
    if (!standing.allowed) throw new Error('grant');
    w.setting = 'never';
    expect((await w.consent.dispatch(target(), standing.source)).allowed).toBe(false);
  });

  test('dispatch follows the default branch GitHub currently reports, even while the display cache is fresh', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'You may merge.';
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    w.defaultBranch = 'release';
    w.head = 'b'.repeat(40);
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({
      allowed: true,
      source: { kind: 'claude-md', sha: 'b'.repeat(40) },
    });
    expect(w.reads).toContain('GET /repos/acme/app/branches/release');
    expect(w.reads).toContain('GET /repos/acme/app/contents/CLAUDE.md?ref=' + 'b'.repeat(40));
  });

  test('an approval is bound to the requester as well as the PR head', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await approve(w, gh);
    expect((await w.consent.decide(target({ ferret: 'ferret-2' }))).allowed).toBe(false);
    expect(w.store.asks.size).toBe(2);
  });

  test('expired open asks close, and even a newly submitted answer to an old ask does not authorize', async () => {
    const w = world();
    await w.consent.decide(target());
    const first = [...w.store.asks.values()][0]!;
    w.clock.now += 31 * 60_000;
    await w.consent.decide(target());
    expect(w.store.asks.get(first.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
    expect(w.store.asks.size).toBe(2);
    const second = [...w.store.asks.values()].at(-1)!;
    expect(second.full.id).not.toBe(first.full.id);
    w.clock.now += 31 * 60_000;
    // The late yes is refused where it is given: the owner is told, and nothing is approved.
    await expect(
      w.store.view('agenda').answer(second.full.id, { effect: 'approve' }, { requestId: 'late', by: 'host' }),
    ).rejects.toThrow('expired');
    expect((await w.consent.decide(target())).allowed).toBe(false);
    expect(w.store.asks.size).toBe(3);
  });
});

describe('an unanswered ask ends at its deadline, with nobody running the command again', () => {
  const MIN = 60_000;

  test('the timer closes the ask 30 minutes after it was raised, and the next try is a new question', async () => {
    const w = world();
    await w.consent.decide(target());
    const [first] = [...w.store.asks.values()];
    expect(first?.full.state).toBe('open');
    // Not due yet: still open.
    w.clock.now += 29 * MIN;
    await w.tick();
    expect(w.store.asks.get(first!.full.id)?.full.state).toBe('open');
    // Due: closed as expired, with no merge command run since the first.
    w.clock.now += 2 * MIN;
    await w.tick();
    expect(w.store.asks.get(first!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
    expect(w.store.asks.size).toBe(1);
    // The next attempt gets a new ask with a new id.
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(2);
    expect([...w.store.asks.values()].at(-1)?.full.id).not.toBe(first!.full.id);
  });

  test('a yes that arrives after the deadline is refused where it is given, even before the timer has run', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.clock.now += 31 * MIN;
    await expect(
      w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'late', by: 'host' }),
    ).rejects.toThrow('expired');
    expect(w.store.answers).toHaveLength(0);
    // The close that was queued runs when the clock next ticks.
    await w.tick();
    expect(w.store.asks.get(ask!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
  });

  test('a yes inside the deadline still counts', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.clock.now += 29 * MIN;
    await w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y', by: 'host' });
    expect(await w.consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'owner-yes' } });
  });

  test('after a restart the questions still open are found again and closed at their deadline', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.timers.length = 0; // the old process and its timers are gone
    w.clock.now += 10 * MIN;
    const restarted = w.restart();
    await restarted.attach();
    expect(w.timers).toHaveLength(1);
    w.clock.now += 21 * MIN;
    await w.tick();
    expect(w.store.asks.get(ask!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
  });

  test('attaching twice registers and scans once; no agenda yet is simply not joined', async () => {
    const w = world();
    expect(await w.consent.attach()).toBe(true);
    expect(await w.consent.attach()).toBe(true);
    expect(await world({ asks: false }).consent.attach()).toBe(false);
  });
});

describe('Ferretry’s gh in front of a ferret’s merge', () => {
  test('without consent the merge is refused and nothing runs', async () => {
    const w = world();
    const gh = ferretRunner(w);
    const answer = await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(answer).toMatchObject({ refused: expect.stringContaining('Still waiting') });
    expect(gh.ran).toEqual([]);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused' });
  });

  test('with standing consent it runs, and the audit line names where consent came from', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([['pr', 'merge', '12', '-R', 'acme/app', '--squash', '--match-head-commit', HEAD]]);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'succeeded', detail: { consent: 'settings', repo: 'acme/app' } });
  });

  test('a merge the tool ran pokes the repository (P10); a refused one pokes nothing', async () => {
    const refused = ferretRunner(world());
    await refused.ferret(['pr', 'merge', '12']);
    expect(refused.poked).toEqual([]);
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(gh.poked).toEqual([{ owner: 'acme', repo: 'app', reason: 'pr_merged' }]);
  });

  test('a CLAUDE.md consent is audited with the file and the commit it was read at', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    expect(gh.audits.at(-1)?.detail).toMatchObject({
      consent: 'claude-md',
      consentRef: `CLAUDE.md@${HEAD.slice(0, 12)}`,
    });
  });

  test('the owner’s yes pins the merge to the commit that was asked about, and is spent by it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y', by: 'host' });
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    expect(gh.audits.at(-1)?.detail).toMatchObject({ consent: 'owner-yes', consentRef: ask!.full.id });
    // Used: a second merge of the same commit asks again.
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('already used') });
  });

  test('--admin is never a ferret’s, whatever the consent', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('--admin'),
    });
    expect(gh.ran).toEqual([]);
  });

  test('--auto needs standing consent: the owner’s one yes would merge a later commit', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y', by: 'host' });
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(gh.ran).toEqual([]);
    w.setting = 'always';
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({ exitCode: 0 });
  });

  test('a branch is resolved to its one open pull request; no selector is refused with the way to name one', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', 'feature'])).toMatchObject({ exitCode: 0 });
    expect(await gh.ferret(['pr', 'merge'])).toMatchObject({ refused: expect.stringContaining('gh pr merge 12') });
  });

  test('a pull request that is not open, or not there, is not merged', async () => {
    const w = world();
    w.setting = 'always';
    expect(
      await ferretRunner(w, { pull: { state: 'closed', title: 't', head: { sha: HEAD } } }).ferret([
        'pr',
        'merge',
        '12',
      ]),
    ).toMatchObject({ refused: expect.stringContaining('not open') });
    expect(await ferretRunner(w, { pull: 'missing' }).ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('does not have that'),
    });
  });

  test('the API route is a merge too: standing consent only, and never --method PUT without it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({
      refused: expect.stringContaining('standing consent'),
    });
    expect(
      await gh.ferret(['api', '-X', 'POST', 'repos/acme/app/merges', '-f', 'base=main', '-f', 'head=x']),
    ).toMatchObject({
      refused: expect.stringContaining('supported project'),
    });
    expect(gh.ran).toEqual([]);
    w.setting = 'always';
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({ exitCode: 0 });
    expect(gh.audits.at(-1)?.detail).toMatchObject({ consent: 'settings' });
  });

  test('a read of the merge endpoint, and a person’s own merge, are not gated', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', 'repos/acme/app/pulls/12/merge'])).toMatchObject({ exitCode: 0 });
    expect(await gh.person(['pr', 'merge', '12'])).toMatchObject({ exitCode: 0 });
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
  });
});

describe('consent is looked at again as the last step before the send', () => {
  const merging = (argv: string[] = ['pr', 'merge', '12']) => argv;

  test('standing consent revoked in the settings while the audit is pending: nothing is sent', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'never';
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('never') });
    expect(gh.ran).toEqual([]);
  });

  test('a settings grant withdrawn to ask-me while the audit is pending: nothing is sent', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'ask';
      },
    });
    expect(await gh.ferret(merging())).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('CLAUDE.md consent withdrawn on the default branch while the audit is pending: nothing is sent', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.files['CLAUDE.md'] = 'Never merge.\n';
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('CLAUDE.md') });
    expect(gh.ran).toEqual([]);
  });

  test('the owner’s yes does not survive a setting changed to never while the audit is pending', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y', by: 'host' });
    const paused = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'never';
      },
    });
    expect(await paused.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('never') });
    expect(paused.ran).toEqual([]);
  });

  test('with nothing changed the merge is sent once', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w, { duringAudit: async () => {} });
    expect(await gh.ferret(merging())).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toHaveLength(1);
  });
});

describe('standing consent keeps the head the caller named as a precondition', () => {
  const OLD = 'b'.repeat(40);

  test.each([
    ['an old full head', OLD],
    ['a short prefix of the real head', HEAD.slice(0, 7)],
    ['a head that is not hex', 'main'],
  ])('%s is refused and nothing is sent', async (_name, pin) => {
    for (const standing of ['settings', 'claude-md'] as const) {
      const w = world();
      if (standing === 'settings') w.setting = 'always';
      else w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
      const gh = ferretRunner(w);
      expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', pin])).toMatchObject({
        refused: expect.stringContaining('head changed'),
      });
      expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit=' + pin])).toHaveProperty('refused');
      expect(gh.ran).toEqual([]);
    }
  });

  test('the verified full head is sent, whatever case the caller wrote it in', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD.toUpperCase()])).toMatchObject({
      exitCode: 0,
    });
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([
      ['pr', 'merge', '12', '-R', 'acme/app', '--squash', '--match-head-commit', HEAD],
      ['pr', 'merge', '12', '-R', 'acme/app', '--squash', '--match-head-commit', HEAD],
    ]);
  });

  test('an empty pin is no precondition, and the full head is still sent', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit='])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([['pr', 'merge', '12', '-R', 'acme/app', '--squash', '--match-head-commit', HEAD]]);
  });

  test('a pin on --auto is kept too', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--auto', '--match-head-commit', OLD])).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });
});

describe('every merge-shaped write is one decision, for a ferret and for a person', () => {
  test.each([
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/auto_merge'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge_queue'],
    ['api', '-X', 'POST', 'repos/acme/app/merge-upstream', '-f', 'branch=main'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/enqueue'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/merge-queue-entries'],
    ['api', 'repos/acme/app/pulls/12/merge-async', '-f', 'sha=x'],
  ])('%j never reaches GitHub as a ferret, whatever the consent', async (...cols: unknown[]) => {
    const argv = cols as string[];
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test.each([
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/auto_merge'],
    ['api', '-X', 'POST', 'repos/acme/app/merge-upstream', '-f', 'branch=main'],
  ])('%j is refused for a person too: only the one merge resource is ever written', async (...cols: unknown[]) => {
    const argv = cols as string[];
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.person(argv)).toHaveProperty('refused');
    expect(await gh.runner.run({ actor: { kind: 'host' } }, { argv, cwd: '/w' })).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('a repository whose own name has merge in it is not a merge', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(
      await gh.runner.run(
        { actor: { kind: 'host' } },
        { argv: ['api', '-X', 'PATCH', 'repos/acme/merge-tool/issues/3', '-f', 'state=closed'], cwd: '/w' },
      ),
    ).not.toHaveProperty('refused', expect.stringContaining('merge'));
  });
});

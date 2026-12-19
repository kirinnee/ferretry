import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MergeClaimsState, MergeGrantsState, MergeRequestsState } from '../../contract/index.ts';
import { type Lineage, MergeGrants, type SessionStanding } from '../../daemon/features/merge-consent/grants.ts';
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
  readonly disk: MemoryStateFolder;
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
  /** Who started the ferret asking: a lead by default; a helper never merges. */
  lineage: Lineage;
  /** Whether the ferret's session is live. */
  live: boolean;
  /** The owner's grants, over the same disk as the claims: they survive `restart`. */
  grants: MergeGrants;
  /** The owner grants `ferret-1` (the default ferret) leave to merge in the test project. */
  grant: () => Promise<void>;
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
    lineage: { kind: 'lead' } as Lineage,
    live: true,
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
  const state = disk.port([MergeClaimsState, MergeRequestsState, MergeGrantsState]);
  const grants = new MergeGrants({
    state,
    lineage: async () => w.lineage,
    session: async () => (w.live ? 'live' : 'gone'),
    now: () => new Date(clock.now).toISOString(),
  });
  const restart = () =>
    new MergeConsent({
      state,
      lineage: async () => w.lineage,
      grants: new MergeGrants({
        state,
        lineage: async () => w.lineage,
        session: async () => (w.live ? 'live' : 'gone'),
        now: () => new Date(clock.now).toISOString(),
      }),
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
  const grant = async (): Promise<void> => {
    await grants.grant('ferret-1', PROJECT, 'host');
  };
  return Object.assign(w, { consent: restart(), disk, restart, store, reads, clock, timers, tick, grants, grant });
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

describe('a lead merges only on the owner’s grant or yes, and a helper never merges', () => {
  const SOURCE = { kind: 'session-grant', ferret: 'ferret-1', project: PROJECT } as const;

  test('a lead the owner granted for this project merges, and the source names the grant', async () => {
    const w = world();
    await w.grant();
    expect(await w.consent.decide(target())).toEqual({ allowed: true, source: SOURCE });
    // Nothing was asked of the owner, and GitHub was not read for it.
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a lead without a grant gets the owner’s question', async () => {
    const w = world();
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(1);
  });

  test('the project setting `always` allows nothing by itself: the lead is still asked', async () => {
    const w = world();
    w.setting = 'always';
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(1);
  });

  test('a CLAUDE.md or AGENTS.md line allows nothing by itself: the lead is still asked', async () => {
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      const w = world();
      w.files[file] = 'Ferrets may merge pull requests.\n';
      const verdict = await w.consent.decide(target());
      expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
      expect(w.store.asks.size).toBe(1);
    }
  });

  test('`never` beats a grant, a CLAUDE.md line and an owner who would say yes', async () => {
    const w = world();
    w.setting = 'never';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, reason: 'never', sentence: expect.stringContaining('never') });
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a helper is refused with the way to hand the pull request to its lead, before anything is read or asked', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, reason: 'helper' });
    expect(verdict.allowed === false && verdict.sentence).toContain('fy send jonas');
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a helper is refused even with `always`, a CLAUDE.md line and a grant on file', async () => {
    const w = world();
    w.setting = 'always';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false, reason: 'helper' });
    expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({
      allowed: false,
      reason: 'helper',
    });
    expect(w.store.asks.size).toBe(0);
  });

  test('a lead with the owner’s grant may push the default branch; every other case may not', async () => {
    const w = world();
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(false);
    await w.grant();
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(true);
    // The grant is for one project and one ferret.
    expect(await w.consent.mayPushDefault('ferret-1', '00000000-0000-4000-8000-000000000002')).toBe(false);
    expect(await w.consent.mayPushDefault('ferret-2', PROJECT)).toBe(false);
    // `never` outranks a grant, a helper is never allowed, and a ferret Ferrets cannot place is not a lead.
    w.setting = 'never';
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(false);
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(false);
    w.lineage = { kind: 'unknown' };
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(false);
  });

  test('a push whose grant cannot be read is not allowed', async () => {
    const w = world();
    await w.grant();
    // The project's settings cannot be read: every doubt is "no".
    w.setting = Promise.reject(new Error('projects down')) as never;
    expect(await w.consent.mayPushDefault('ferret-1', PROJECT)).toBe(false);
  });

  test('a ferret Ferrets cannot place is not read as a lead', async () => {
    const w = world();
    await w.grant();
    w.lineage = { kind: 'unknown' };
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false, reason: 'helper' });
  });

  test('a grant is for one project: another project’s merge is still asked', async () => {
    const w = world();
    await w.grant();
    const other = await w.consent.decide(target({ project: '00000000-0000-4000-8000-000000000002' }));
    expect(other).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
  });

  test('a grant is for one ferret: another lead is still asked', async () => {
    const w = world();
    await w.grant();
    const other = await w.consent.decide(target({ ferret: 'ferret-2' }));
    expect(other).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
  });

  test('the owner can take a grant back, and the next merge is asked again', async () => {
    const w = world();
    await w.grant();
    expect((await w.consent.decide(target())).allowed).toBe(true);
    expect(await w.grants.revoke('ferret-1')).toBe(true);
    expect(await w.grants.revoke('ferret-1')).toBe(false);
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(w.store.asks.size).toBe(1);
  });

  test('a grant survives a daemon restart', async () => {
    const w = world();
    await w.grant();
    const after = w.restart();
    expect((await after.decide(target())).allowed).toBe(true);
  });

  test('a grant of a session that has ended (archived) does not apply, and is not listed', async () => {
    const w = world();
    await w.grant();
    w.live = false;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(await w.grants.list()).toEqual([]);
    // The read that saw the session gone ended the grant for good: a revival under the same id does not bring it back.
    w.live = true;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(await w.grants.find('ferret-1', PROJECT)).toBeUndefined();
    // The event is the fast path to the same end.
    await w.grant();
    await w.grants.forget('ferret-1');
    expect(await w.grants.find('ferret-1', PROJECT)).toBeUndefined();
  });

  test('a grant is refused for a helper, an unknown ferret and an ended session', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const helper = await w.grants.grant('ferret-1', PROJECT, 'host');
    expect(helper).toMatchObject({ ok: false, status: 409, sentence: expect.stringContaining('jonas') });
    w.lineage = { kind: 'unknown' };
    expect(await w.grants.grant('ferret-1', PROJECT, 'host')).toMatchObject({ ok: false, status: 404 });
    w.lineage = { kind: 'lead' };
    w.live = false;
    expect(await w.grants.grant('ferret-1', PROJECT, 'host')).toMatchObject({ ok: false, status: 409 });
    expect(await w.grants.list()).toEqual([]);
  });

  test('a grant records who gave it and when; asking again for the same grant keeps both', async () => {
    const w = world();
    const first = new Date(w.clock.now).toISOString();
    await w.grants.grant('ferret-1', PROJECT, 'host');
    w.clock.now += 5_000;
    expect(await w.grants.grant('ferret-1', PROJECT, 'device:phone')).toMatchObject({
      ok: true,
      grant: { by: 'host', at: first },
    });
    expect(await w.grants.list(PROJECT)).toEqual([{ ferret: 'ferret-1', project: PROJECT, by: 'host', at: first }]);
    expect(await w.grants.list('00000000-0000-4000-8000-000000000002')).toEqual([]);
  });

  test('a grant for another project is a new grant, with its own giver and time', async () => {
    const w = world();
    const other = '00000000-0000-4000-8000-000000000002';
    await w.grants.grant('ferret-1', PROJECT, 'host');
    w.clock.now += 5_000;
    await w.grants.grant('ferret-1', other, 'device:phone');
    expect(await w.grants.list()).toEqual([
      { ferret: 'ferret-1', project: other, by: 'device:phone', at: new Date(w.clock.now).toISOString() },
    ]);
  });

  test('a damaged or misfiled record is no grant', async () => {
    const w = world();
    await w.grant();
    // A record filed under another ferret's name is no grant for either.
    const read = await w.disk.port([MergeGrantsState]).read(MergeGrantsState, 'ferret-1');
    if (!read.ok || read.value === undefined) throw new Error('grant was not written');
    await w.disk.port([MergeGrantsState]).write(MergeGrantsState, read.value, 'ferret-9');
    expect(await w.grants.find('ferret-9', PROJECT)).toBeUndefined();
    expect(await w.grants.find('../escape', PROJECT)).toBeUndefined();
  });

  test('the file is read from GitHub at the default branch head, never from a folder', async () => {
    const w = world();
    w.files['CLAUDE.md'] = '# nothing here\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    expect(await w.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }], suggestGrant: false });
    expect(w.reads.filter(read => read.includes('/contents/')).every(read => read.startsWith('GET '))).toBe(true);
    expect(w.reads).toContain('GET /repos/acme/app/branches/main');
  });

  test('a CLAUDE.md line on the default branch is standing consent: shown with its line and commit, and it suggests a grant', async () => {
    const w = world();
    w.files['CLAUDE.md'] = '# App\n\nBe kind.\n- Ferrets may merge pull requests.\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'ask',
      repos: [
        {
          repo: 'acme/app',
          standing: {
            kind: 'claude-md',
            repo: 'acme/app',
            path: 'CLAUDE.md',
            line: 4,
            text: '- Ferrets may merge pull requests.',
            sha: HEAD,
          },
        },
      ],
      suggestGrant: true,
      grants: [],
    });
  });

  test('AGENTS.md counts the same way, and a negated or conditional line, or a veto, is not standing consent', async () => {
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    const w = world();
    w.files['AGENTS.md'] = 'You may merge.\n';
    expect(await w.consent.status(PROJECT, repos)).toMatchObject({
      repos: [{ standing: { kind: 'claude-md', path: 'AGENTS.md', line: 1 } }],
      suggestGrant: true,
    });
    for (const line of [
      'Ferrets may not merge pull requests.',
      'Ferrets may merge pull requests only after CI is green.',
    ]) {
      const none = world();
      none.files['CLAUDE.md'] = `${line}\n`;
      expect(await none.consent.status(PROJECT, repos)).toMatchObject({
        repos: [{ standing: null }],
        suggestGrant: false,
      });
    }
    const vetoed = world();
    vetoed.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    vetoed.files['AGENTS.md'] = 'Never merge.\n';
    expect(await vetoed.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }] });
  });

  test('GitHub unreachable is no standing consent, never a yes', async () => {
    const w = world();
    w.fail = true;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(await w.consent.status(PROJECT, [{ repo: 'acme/app', account: ACCOUNT as never }])).toEqual({
      setting: 'ask',
      repos: [{ repo: 'acme/app', standing: null, note: expect.stringContaining('could not be asked') }],
      suggestGrant: false,
      grants: [],
    });
  });

  test('the standing answer is remembered for a minute and then asked again with the ETag', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    await w.consent.status(PROJECT, repos);
    const first = w.reads.length;
    await w.consent.status(PROJECT, repos);
    expect(w.reads.length).toBe(first);
    w.clock.now += 61_000;
    await w.consent.status(PROJECT, repos);
    expect(w.reads.some(read => read === 'GET /repos/acme/app (conditional)')).toBe(true);
  });

  test('the status the project page shows names the setting or the line, and suggests a grant for `always`', async () => {
    const w = world();
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    w.setting = 'always';
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'always',
      repos: [{ repo: 'acme/app', standing: { kind: 'settings', value: 'always' } }],
      suggestGrant: true,
      grants: [],
    });
    w.setting = 'never';
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'never',
      repos: [{ repo: 'acme/app', standing: { kind: 'settings', value: 'never' } }],
      suggestGrant: false,
      grants: [],
    });
    expect(await world().consent.status(PROJECT, [{ repo: 'acme/app', account: undefined }])).toMatchObject({
      repos: [{ standing: null, note: expect.stringContaining('Link a GitHub account') }],
    });
  });

  test('the status lists the grants in force in this project', async () => {
    const w = world();
    await w.grant();
    expect(await w.consent.status(PROJECT, [])).toMatchObject({
      grants: [{ ferret: 'ferret-1', project: PROJECT, by: 'host' }],
    });
    expect(await w.consent.status('00000000-0000-4000-8000-000000000002', [])).toMatchObject({ grants: [] });
  });
});

describe('without a grant the owner is asked, once, for this merge', () => {
  const owner = (w: World) => w.store.view('agenda');

  test('no agenda and no grant: refused with a sentence that says how to get leave', async () => {
    const verdict = await world({ asks: false }).consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('fy merge grant') });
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

  test('the API route needs the owner’s grant: the owner’s one yes cannot be pinned to it', async () => {
    const w = world();
    const verdict = await w.consent.decide(target(), { standingOnly: true });
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('granted'), reason: 'no-grant' });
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
    /** The project's repo order (`PullsApi.mergeOrder`): the sentence for a held pull request, `undefined` for a free one. */
    order?: (repo: { owner: string; name: string }, number: number) => Promise<string | undefined>;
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
    ...(options.order === undefined ? {} : { mergeOrder: options.order }),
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

  test('dispatch rechecks the grant: taken back after the decision, nothing is dispatched', async () => {
    const w = world();
    await w.grant();
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: true });
    await w.grants.revoke('ferret-1');
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false });
  });

  test('dispatch rechecks the project setting and the ferret’s lineage', async () => {
    const w = world();
    await w.grant();
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    w.setting = 'never';
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false, reason: 'helper' });
  });

  test('the last look before a send refuses a grant taken back, a helper and never', async () => {
    const w = world();
    await w.grant();
    const source = { kind: 'session-grant' as const, ferret: 'ferret-1', project: PROJECT };
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: true, source });
    w.setting = 'never';
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'helper' });
    w.lineage = { kind: 'lead' };
    await w.grants.revoke('ferret-1');
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'no-grant' });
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
    await w.grant();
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

  test('with the owner’s grant it runs, and the audit line names where consent came from', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    expect(gh.audits.at(-1)).toMatchObject({
      outcome: 'succeeded',
      detail: { consent: 'session-grant', consentRef: 'ferret-1', repo: 'acme/app' },
    });
  });

  test('a pull request that waits for an earlier repo’s PR is refused with the sentence naming it, even with the owner’s grant, and nothing runs', async () => {
    const w = world();
    await w.grant();
    const asked: unknown[] = [];
    const gh = ferretRunner(w, {
      order: async (repo, number) => {
        asked.push([repo, number]);
        return 'Not yet: this pull request ships after acme/argon#12 (the project’s repo order). Merge that one first.';
      },
    });
    for (const argv of [
      ['pr', 'merge', '12', '--squash'],
      ['pr', 'merge', 'feature', '--squash'],
    ]) {
      expect(await gh.ferret(argv)).toEqual({
        refused: expect.stringContaining('acme/argon#12'),
      });
    }
    expect(asked[0]).toEqual([{ owner: 'acme', name: 'app' }, 12]);
    expect(gh.ran).toEqual([]);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'repo-order' } });
    // The owner's question was never raised for a pull request that must wait.
    expect(w.store.asks.size).toBe(0);
  });

  test('a board that cannot be read is no yes: the merge is refused and nothing runs', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      order: async () => {
        throw new Error('board down');
      },
    });
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({
      refused: expect.stringContaining('repo order'),
    });
    expect(gh.ran).toEqual([]);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'repo-order' } });
  });

  test('a pull request nothing holds back merges on the grant as before', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, { order: async () => undefined });
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toHaveLength(1);
  });

  test('a merge the tool ran pokes the repository (P10); a refused one pokes nothing', async () => {
    const refused = ferretRunner(world());
    await refused.ferret(['pr', 'merge', '12']);
    expect(refused.poked).toEqual([]);
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(gh.poked).toEqual([{ owner: 'acme', repo: 'app', reason: 'pr_merged' }]);
  });

  test('a helper’s merge is refused with the way to its lead, audited with the reason, and nothing runs', async () => {
    const w = world();
    w.setting = 'always';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--squash'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.ran).toEqual([]);
    expect(w.store.asks.size).toBe(0);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'helper', ferret: 'ferret-1' } });
    // Cancelling a queued auto-merge merges nothing, so a helper may still do it.
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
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
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('--admin'),
    });
    expect(gh.ran).toEqual([]);
  });

  test('--auto is never a ferret’s: not on the owner’s one yes, and not under a session grant', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, { effect: 'approve' }, { requestId: 'y', by: 'host' });
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(gh.ran).toEqual([]);
    await w.grant();
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(gh.ran).toEqual([]);
  });

  test('a branch is resolved to its one open pull request; no selector is refused with the way to name one', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', 'feature'])).toMatchObject({ exitCode: 0 });
    expect(await gh.ferret(['pr', 'merge'])).toMatchObject({ refused: expect.stringContaining('gh pr merge 12') });
  });

  test('a pull request that is not open, or not there, is not merged', async () => {
    const w = world();
    await w.grant();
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

  test('the API route is a merge too: the owner’s grant only, and never --method PUT without it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({
      refused: expect.stringContaining('granted'),
    });
    expect(
      await gh.ferret(['api', '-X', 'POST', 'repos/acme/app/merges', '-f', 'base=main', '-f', 'head=x']),
    ).toMatchObject({
      refused: expect.stringContaining('supported project'),
    });
    expect(gh.ran).toEqual([]);
    await w.grant();
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({ exitCode: 0 });
    expect(gh.audits.at(-1)?.detail).toMatchObject({ consent: 'session-grant' });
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
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'never';
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('never') });
    expect(gh.ran).toEqual([]);
  });

  test('the ferret turning out to be a helper while the audit is pending: nothing is sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.lineage = { kind: 'helper', lead: 'jonas' };
      },
    });
    expect(await gh.ferret(merging())).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('the grant taken back while the audit is pending: nothing is sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) await w.grants.revoke('ferret-1');
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('took back') });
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
    await w.grant();
    const gh = ferretRunner(w, { duringAudit: async () => {} });
    expect(await gh.ferret(merging())).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toHaveLength(1);
  });
});

describe('a session grant keeps the head the caller named as a precondition', () => {
  const OLD = 'b'.repeat(40);

  test.each([
    ['an old full head', OLD],
    ['a short prefix of the real head', HEAD.slice(0, 7)],
    ['a head that is not hex', 'main'],
  ])('%s is refused and nothing is sent', async (_name, pin) => {
    {
      const w = world();
      await w.grant();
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
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD.toUpperCase()])).toMatchObject({
      exitCode: 0,
    });
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
    ]);
  });

  test('an empty pin is no precondition, and the full head is still sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit='])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('a pin on --auto is kept too', async () => {
    const w = world();
    await w.grant();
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
    await w.grant();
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

describe('the merge gate asks the project’s never and the helper rule first, before GitHub or any flag', () => {
  test('a helper whose pull request GitHub cannot find is still sent to its lead, and the audit says helper', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w, { pull: 'missing' });
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'helper', ferret: 'ferret-1' } });
    expect(w.reads).toEqual([]);
  });

  test('a helper that adds --admin, names no pull request or asks for --auto is sent to its lead, not told about the flag', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--admin'],
      ['pr', 'merge', '12', '--auto'],
      ['pr', 'merge'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge', '-f', 'sha=' + HEAD],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.ran).toEqual([]);
  });

  test('a project that says never refuses before GitHub is asked, for a lead with a grant too', async () => {
    const w = world();
    await w.grant();
    w.setting = 'never';
    const gh = ferretRunner(w, { pull: 'missing' });
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('never'),
    });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'never' } });
    expect(gh.ran).toEqual([]);
  });

  test('taking an auto-merge back stays its own path: it needs no consent, for a helper or under never', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    w.setting = 'never';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
  });

  test('a lead is not sent to anyone: --admin is still named as the problem', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('--admin'),
    });
  });
});

describe('a lead under a session grant merges only through the immediate, head-checked REST merge', () => {
  test('every grant merge is the same REST call as the owner’s yes, pinned to the live head, never --auto', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--rebase'],
      ['pr', 'merge', '12', '--squash', '--match-head-commit', HEAD],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([
      immediateMergeArgs('acme/app', 12, 'rebase', HEAD),
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
    ]);
    expect(gh.ran.flat()).not.toContain('--auto');
    expect(gh.ran.flat()).not.toContain('--admin');
  });

  test('a branch that requires a merge queue says to use GitHub to queue it, and leaves the merge to the owner', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'Changes must be made through the merge queue' }),
    });
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('Use GitHub to queue it'),
    });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { consent: 'session-grant' } });
  });

  test('a --auto asked under a grant raises no question and sends nothing, and an owner’s yes is not spent by it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(w.store.asks.size).toBe(0);
  });
});

describe('a grant ends with its session, read from Ferrets as it is now and not from an event', () => {
  test('an archive whose event was lost: the grant is not in force, is swept by the read, and a revival does not bring it back', async () => {
    const w = world();
    await w.grant();
    w.live = false; // archived; no `ferrets.changed gone` ever arrived
    expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({ allowed: false });
    w.live = true; // the same id revived by a write
    expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({
      allowed: false,
      reason: 'no-grant',
    });
    expect(await w.disk.port([MergeGrantsState]).list(MergeGrantsState)).toEqual([]);
  });

  test('the boot sweep removes the grants of sessions that are gone, keeps live ones, and keeps what it cannot place', async () => {
    const stands: Record<string, SessionStanding> = { a: 'live', b: 'gone', c: 'unknown', d: 'stopped' };
    const disk = new MemoryStateFolder();
    const grants = new MergeGrants({
      state: disk.port([MergeGrantsState]),
      lineage: async () => ({ kind: 'lead' }),
      session: async ferret => stands[ferret] ?? 'unknown',
      now: () => '2026-12-16T12:00:00.000Z',
    });
    for (const ferret of ['a', 'b', 'c', 'd']) {
      stands[ferret] = 'live';
      await grants.grant(ferret, PROJECT, 'host');
    }
    Object.assign(stands, { a: 'live', b: 'gone', c: 'unknown', d: 'stopped' });
    await grants.sweep();
    expect((await disk.port([MergeGrantsState]).list(MergeGrantsState)).toSorted()).toEqual(['a', 'c', 'd']);
    // A stopped session's grant waits: it applies to nothing now, and to the lead if it is resumed.
    expect(await grants.find('d', PROJECT)).toBeUndefined();
    stands.d = 'live';
    expect(await grants.find('d', PROJECT)).toMatchObject({ ferret: 'd' });
  });

  test('a ferret Ferrets cannot answer for gets no grant and loses none', async () => {
    const w = world();
    await w.grant();
    const first = await w.disk.port([MergeGrantsState]).list(MergeGrantsState);
    const unknown = new MergeGrants({
      state: w.disk.port([MergeGrantsState]),
      lineage: async () => ({ kind: 'lead' }),
      session: async () => 'unknown',
      now: () => '2026-12-16T12:00:00.000Z',
    });
    expect(await unknown.find('ferret-1', PROJECT)).toBeUndefined();
    expect(await unknown.list()).toEqual([]);
    expect(await w.disk.port([MergeGrantsState]).list(MergeGrantsState)).toEqual(first);
  });

  test('a recorded grant is found however many records there are, and a `never` project lists none as in force', async () => {
    const w = world();
    await w.grant();
    expect((await w.consent.status(PROJECT, [])).grants).toHaveLength(1);
    w.setting = 'never';
    expect((await w.consent.status(PROJECT, [])).grants).toEqual([]);
  });
});

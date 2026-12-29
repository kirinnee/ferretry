/** What a merge card reads and what its press may do, over the fake GitHub: the page is never believed, and nothing merges that was not drawn. */
import { describe, expect, test } from 'bun:test';
import { LIMITED_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  FakeGate,
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type {
  GitAccountsApi,
  GitApiAnswer,
  GitPullMerge,
  MergedByPerson,
} from '@ferretry/plugin-git-accounts/contract';
import type { MergeConsentSetting, ProjectInfo } from '@ferretry/plugin-projects/contract';
import { MERGE_CODES, type MergeCard, MergeCardSchema, NO_SECRET_FIELDS } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const project = (): ProjectInfo =>
  ({
    id: P1,
    path: '/work/demo',
    name: 'demo',
    accounts: ['github-4242'],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }],
  }) as ProjectInfo;

const SHOWN = { id: 'github-4242', login: 'octo-fake' };
const SHA = 'd'.repeat(40);
const OTHER = 'c'.repeat(40);
const BASE = `/v1/pulls/${P1}/octo~demo/7`;
const answered = (status: number, body: unknown = {}): GitApiAnswer => ({ status, body, headers: {} });

const PULL = {
  title: 'Sort the baskets',
  author: { login: 'alice-fake' },
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  headRepositoryOwner: { login: 'octo' },
  headRefName: 'feat/baskets',
  headRefOid: SHA,
  baseRefName: 'main',
  changedFiles: 6,
  additions: 214,
  deletions: 38,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null as string | null,
  isMergeQueueEnabled: false,
  isInMergeQueue: false,
};
const REPO = {
  viewerPermission: 'WRITE' as string | null,
  viewerDefaultMergeMethod: 'SQUASH',
  mergeCommitAllowed: true,
  squashMergeAllowed: true,
  rebaseMergeAllowed: false,
};
type Run = readonly [name: string, status: string, conclusion: string | null];
const GREEN: readonly Run[] = [['unit', 'completed', 'success']];

async function boot(
  options: {
    readonly runs?: readonly Run[];
    readonly merge?: (merge: GitPullMerge) => Promise<GitApiAnswer>;
    readonly gate?: FakeGate;
    readonly reviewed?: () => Promise<boolean | undefined>;
  } = {},
) {
  const github = new FakeGithub();
  const now = {
    pull: { ...PULL } as typeof PULL,
    repo: { ...REPO },
    setting: 'ask' as MergeConsentSetting,
    runs: options.runs ?? GREEN,
  };
  github.on('POST', '/graphql', () => ({
    status: 200,
    body: { data: { repository: { ...now.repo, pullRequest: now.pull } } },
  }));
  const checks = (): void => {
    for (const sha of [SHA, OTHER]) {
      github.set(`/repos/octo/demo/commits/${sha}/check-runs?per_page=100`, {
        total_count: now.runs.length,
        check_runs: now.runs.map(([name, status, conclusion], at) => ({
          id: at + 1,
          name,
          status,
          conclusion,
          app: { slug: 'github-actions' },
        })),
      });
      github.set(`/repos/octo/demo/commits/${sha}/status?per_page=100`, { total_count: 0, statuses: [] });
    }
  };
  checks();
  const merges: GitPullMerge[] = [];
  const told: MergedByPerson[] = [];
  const over: Omit<MergedByPerson, 'ferret'>[] = [];
  let standing: CallStanding = ownerStanding();
  const gate = options.gate ?? new FakeGate();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
        mergeReviewed: options.reviewed ?? (async () => undefined),
        mergedByPerson: async merged => void told.push(merged),
        mergedAtGithub: async merged => void over.push(merged),
        mergePull: async (_account, call) => {
          merges.push(call);
          const answer = await (options.merge ?? (async () => answered(200, { merged: true, sha: 'e'.repeat(40) })))(
            call,
          );
          if (answer.status === 200) now.pull = { ...now.pull, state: 'MERGED' };
          return answer;
        },
      } as Partial<GitAccountsApi>,
      projects: {
        list: async () => [project()],
        find: async (id: string) => (id === P1 ? project() : undefined),
        mergeConsent: async () => now.setting,
      },
    },
    uses: { gate },
  });
  let id = 0;
  return {
    now,
    merges,
    told,
    over,
    gate,
    host,
    set: (runs: readonly Run[]) => {
      now.runs = runs;
      checks();
    },
    as: (next: CallStanding) => {
      standing = next;
    },
    read: async (): Promise<MergeCard> => {
      const answer = await host.request('GET', `${BASE}/merge-box`);
      expect(answer.status).toBe(200);
      return MergeCardSchema.parse(answer.json());
    },
    press: async (
      given: {
        baseRef?: string;
        failedChecks?: number;
        ferret?: string;
        requestId?: string;
        [field: string]: unknown;
      } = {},
    ) => {
      const { baseRef = 'main', failedChecks = 0, ferret, requestId, ...rest } = given;
      id += 1;
      return await host.request('POST', `${BASE}/merge`, {
        body: {
          method: 'squash',
          sha: SHA,
          account: SHOWN,
          card: { baseRef, failedChecks, ...(ferret === undefined ? {} : { ferret }) },
          ...rest,
        },
        headers: { 'x-fy-request-id': requestId ?? `req-${String(id).padStart(16, 'a')}` },
      });
    },
  };
}

describe('GET …/merge-box', () => {
  test('the card holds what GitHub says, the way it merges and as whom, and no secret', async () => {
    const w = await boot();
    const card = await w.read();
    expect(card).toMatchObject({
      repo: { owner: 'octo', name: 'demo' },
      number: 7,
      title: 'Sort the baskets',
      headRef: 'feat/baskets',
      baseRef: 'main',
      headSha: SHA,
      changedFiles: 6,
      additions: 214,
      deletions: 38,
      checks: { total: 1, failed: 0, waiting: 0 },
      method: 'squash',
      account: SHOWN,
      stand: 'ready',
    });
    expect(card.fork).toBeUndefined();
    expect(card.unreviewed).toBeUndefined();
    expect(Object.keys(card).some(key => NO_SECRET_FIELDS.test(key))).toBe(false);
  });

  test.each<readonly [string, Partial<Omit<typeof PULL, 'author'>>, MergeCard['stand']]>([
    ['merged', { state: 'MERGED' }, 'merged'],
    ['closed', { state: 'CLOSED' }, 'closed'],
    ['a draft', { isDraft: true }, 'draft'],
    ['conflicts', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, 'conflicts'],
    [
      'a missing review, though this account may pass the rule',
      { reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' },
      'needs-review',
    ],
    ['changes asked for', { reviewDecision: 'CHANGES_REQUESTED' }, 'changes-requested'],
    ['behind its branch', { mergeStateStatus: 'BEHIND' }, 'behind'],
    ['a merge queue', { isMergeQueueEnabled: true }, 'queue'],
    ['a rule nobody named', { mergeStateStatus: 'BLOCKED' }, 'blocked'],
    ['a word GitHub added later', { mergeStateStatus: 'SOMETHING_NEW' }, 'blocked'],
    ['not worked out yet', { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }, 'not-known-yet'],
  ])('%s is no card that merges', async (_name, extra, stand) => {
    const w = await boot();
    w.now.pull = { ...PULL, ...extra };
    expect((await w.read()).stand).toBe(stand);
    expect((await w.press()).status).toBe(409);
    expect(w.merges).toEqual([]);
  });

  test.each(['READ', 'TRIAGE'])(
    'an account that may only %s the repository has no merge, and the card names it',
    async permission => {
      const w = await boot();
      w.now.repo = { ...REPO, viewerPermission: permission };
      expect(await w.read()).toMatchObject({ stand: 'may-not', words: '@octo-fake may not merge here.' });
      expect((await w.press()).status).toBe(409);
      expect(w.merges).toEqual([]);
    },
  );

  test('one that GitHub says is merged is told once per read as over, never as a press of the person; an open one is not told', async () => {
    const w = await boot();
    await w.read();
    expect(w.over).toEqual([]);
    w.now.pull = { ...PULL, state: 'MERGED' };
    expect((await w.read()).stand).toBe('merged');
    expect(w.over).toEqual([{ repo: 'octo/demo', number: 7, headSha: SHA }]);
    expect(w.told).toEqual([]);
  });

  test('checks: one that runs and one that failed hold it, and none at all is said as none', async () => {
    const w = await boot({ runs: [...GREEN, ['lint', 'in_progress', null]] });
    expect(await w.read()).toMatchObject({ stand: 'checks-running', checks: { total: 2, failed: 0, waiting: 1 } });
    w.set([...GREEN, ['lint', 'completed', 'failure']]);
    expect(await w.read()).toMatchObject({ stand: 'checks-failed', checks: { total: 2, failed: 1, waiting: 0 } });
    w.set([]);
    expect(await w.read()).toMatchObject({ stand: 'ready', checks: { total: 0, failed: 0, waiting: 0 } });
  });

  test('a fork is named by its owner, and a head the review has not passed says so and still merges', async () => {
    const w = await boot({ reviewed: async () => false });
    w.now.pull = { ...PULL, isCrossRepository: true, headRepositoryOwner: { login: 'mallory-fake' } };
    expect(await w.read()).toMatchObject({ stand: 'ready', fork: 'mallory-fake', unreviewed: true });
    expect((await w.press()).status).toBe(200);
  });

  test('a way of merging the repository has switched off is never the one shown', async () => {
    const w = await boot();
    w.now.repo = { ...REPO, squashMergeAllowed: false };
    expect((await w.read()).method).toBe('merge');
  });
});

describe('a press on a merge card', () => {
  test('merges the head that was drawn, by the way that was drawn, and the ferret of the card hears it once', async () => {
    const w = await boot();
    const first = await w.press({ ferret: 'ferret-a', requestId: 'req-aaaaaaaaaaaaaaaa' });
    expect(first.json()).toMatchObject({ kind: 'merged' });
    expect(w.merges).toEqual([{ owner: 'octo', name: 'demo', number: 7, method: 'squash', sha: SHA }]);
    const again = await w.press({ ferret: 'ferret-a', requestId: 'req-aaaaaaaaaaaaaaaa' });
    expect(again.json()).toMatchObject({ kind: 'merged', replayed: true });
    expect(w.merges).toHaveLength(1);
    expect(w.told).toEqual([{ repo: 'octo/demo', number: 7, headSha: SHA, ferret: 'ferret-a' }]);
  });

  test.each<readonly [string, (w: Awaited<ReturnType<typeof boot>>) => void]>([
    ['a new push', w => (w.now.pull = { ...PULL, headRefOid: OTHER })],
    ['another branch to go into', w => (w.now.pull = { ...PULL, baseRefName: 'release' })],
    ['another way of merging', w => (w.now.repo = { ...REPO, squashMergeAllowed: false })],
  ])('%s since it was drawn merges nothing and says it changed', async (_name, change) => {
    const w = await boot();
    await w.read();
    change(w);
    const answer = await w.press();
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({
      code: MERGE_CODES.cardChanged,
      error: 'It changed since you looked, so nothing was merged.',
    });
    expect(w.merges).toEqual([]);
    expect(w.told).toEqual([]);
  });

  test('checks that turned red or run again after it was drawn merge nothing', async () => {
    const w = await boot();
    await w.read();
    for (const run of [
      ['unit', 'completed', 'failure'],
      ['unit', 'in_progress', null],
    ] as const) {
      w.set([run]);
      expect((await w.press()).status).toBe(409);
    }
    expect(w.merges).toEqual([]);
  });

  test('a failed check GitHub does not hold the merge for may be merged past, and only as many as were shown', async () => {
    const w = await boot({ runs: [...GREEN, ['folder', 'completed', 'failure']] });
    w.now.pull = { ...PULL, mergeStateStatus: 'UNSTABLE' };
    expect(await w.read()).toMatchObject({ stand: 'ready', checks: { total: 2, failed: 1, waiting: 0 } });
    // Drawn before it failed, or one more has failed since.
    expect((await w.press()).status).toBe(409);
    w.set([...GREEN, ['folder', 'completed', 'failure'], ['lint', 'completed', 'failure']]);
    const more = await w.press({ failedChecks: 1 });
    expect(more.json()).toMatchObject({ error: 'It changed since you looked, so nothing was merged.' });
    expect(w.merges).toEqual([]);
    expect((await w.press({ failedChecks: 2 })).status).toBe(200);
    expect(w.gate.audits.at(-1)?.detail).toMatchObject({ card: true, into: 'main', failedChecks: 2 });
    expect(w.merges).toHaveLength(1);
  });

  test('a failed check that is required holds it, and so does one that still runs beside a failed one', async () => {
    const w = await boot({ runs: [...GREEN, ['folder', 'completed', 'failure']] });
    w.now.pull = { ...PULL, mergeStateStatus: 'BLOCKED' };
    expect((await w.read()).stand).toBe('checks-failed');
    expect((await w.press({ failedChecks: 1 })).status).toBe(409);
    w.now.pull = { ...PULL, mergeStateStatus: 'UNSTABLE' };
    w.set([...GREEN, ['folder', 'completed', 'failure'], ['lint', 'in_progress', null]]);
    expect((await w.read()).stand).toBe('checks-running');
    expect((await w.press({ failedChecks: 1 })).status).toBe(409);
    expect(w.merges).toEqual([]);
  });

  test('a switch put on Never after it was drawn merges nothing; the pull request’s own page still can', async () => {
    const w = await boot();
    await w.read();
    w.now.setting = 'never';
    expect((await w.read()).stand).toBe('switched-off');
    const answer = await w.press();
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.json())).toContain('set to Never');
    expect(w.merges).toEqual([]);
    expect((await w.press({ card: undefined })).status).toBe(200);
  });

  test('two presses at once are one merge, and the second hears that it is merged already', async () => {
    const w = await boot({
      merge: async () => {
        await Promise.resolve();
        return answered(200, { merged: true });
      },
    });
    const both = await Promise.all([w.press({ ferret: 'ferret-a' }), w.press({ ferret: 'ferret-a' })]);
    expect(both.map(answer => answer.status).toSorted()).toEqual([200, 409]);
    expect(JSON.stringify(both.map(answer => answer.json()))).toContain('It is merged already.');
    expect(w.merges).toHaveLength(1);
    expect(w.told).toHaveLength(1);
  });

  test('a refusal of GitHub names the account and says its own reason whole; nobody is told of a merge', async () => {
    const reason = 'At least 1 approving review is required by reviewers with write access.';
    const w = await boot({ merge: async () => answered(405, { message: reason }) });
    const answer = await w.press({ ferret: 'ferret-a' });
    expect(answer.status).toBe(405);
    expect((answer.json() as { error: string }).error).toBe(
      `GitHub did not let @octo-fake merge it. GitHub says: “${reason}”`,
    );
    expect(w.told).toEqual([]);
  });

  test('an answer that never came is not told as merged', async () => {
    const w = await boot({ merge: async () => Promise.reject(new Error('gone')) });
    expect(((await w.press({ ferret: 'ferret-a' })).json() as { kind?: string }).kind).not.toBe('merged');
    expect(w.told).toEqual([]);
  });

  test('a ferret is refused, whatever it names', async () => {
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    const answer = await w.press({ ferret: 'ferret-a' });
    expect(answer.status).toBe(403);
    expect((await w.host.request('GET', `${BASE}/merge-box`)).status).toBe(403);
    expect(w.merges).toEqual([]);
  });

  test('a phone paired for chatting only gets neither the card nor the merge; one that may read gets the card and no merge', async () => {
    const w = await boot();
    // The passkey was given, so what refuses is the grant alone.
    w.as(governedDeviceStanding('phone', { grants: LIMITED_DEVICE_GRANTS, stepUp: true }));
    const card = await w.host.request('GET', `${BASE}/merge-box`);
    expect(card.status).toBe(403);
    expect(JSON.stringify(card.json())).not.toContain('Sort the baskets');
    expect((await w.press({ ferret: 'ferret-a' })).status).toBe(403);
    // Reading the project's code, and even posting to GitHub, is not merging.
    const use = { use: true, configure: false };
    const reads = { ...LIMITED_DEVICE_GRANTS, filesystem: use, secrets: use };
    w.as(governedDeviceStanding('phone', { grants: reads, stepUp: true }));
    expect((await w.host.request('GET', `${BASE}/merge-box`)).status).toBe(200);
    expect((await w.press({ ferret: 'ferret-a' })).status).toBe(403);
    expect(w.merges).toEqual([]);
    expect(w.told).toEqual([]);
  });

  test('a repository the project does not hold has no card and no merge', async () => {
    const w = await boot();
    const other = `/v1/pulls/${P1}/mallory~demo/7`;
    expect((await w.host.request('GET', `${other}/merge-box`)).status).toBe(404);
    expect(w.merges).toEqual([]);
  });
});

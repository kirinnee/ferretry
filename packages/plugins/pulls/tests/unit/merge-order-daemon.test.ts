import { describe, expect, test } from 'bun:test';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { BoardMergeGateResponse } from '@ferretry/plugin-board/contract';
import type { GitAccountsApi, GitApiAnswer } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { MERGE_CODES, MergeStateSchema, PullsPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { readMergeHold, readMergeOrder } from '../../daemon/features/merge/order.ts';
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
const BASE = `/v1/pulls/${P1}/octo~demo/7`;
const FIRST = 'https://github.com/octo/argon/pull/12';
const answered = (status: number, body: unknown = {}): GitApiAnswer => ({ status, body, headers: {} });

/** A gate answer: PR octo/demo#7 waits on each `first`. */
const gateWaiting = (...first: string[]): BoardMergeGateResponse =>
  ({
    pr: 'https://github.com/octo/demo/pull/7',
    unit: [{ id: 'F1' }],
    waits: [],
    repoWaits: first.map(url => ({ card: { id: 'F1' }, pr: 'https://github.com/octo/demo/pull/7', first: url })),
    unreadable: [],
  }) as never;

/** A gate answer where the board set tasks aside as unreadable; `unit` is the readable tasks that name this PR. */
const gateUnreadable = (unit: readonly { id: string }[], unreadable: readonly string[]): BoardMergeGateResponse =>
  ({ pr: 'https://github.com/octo/demo/pull/7', unit, waits: [], repoWaits: [], unreadable }) as never;

type Gate = (pr: string) => Promise<BoardMergeGateResponse>;

async function boot(options: { gate?: Gate | null } = {}) {
  const github = new FakeGithub();
  const gate = new FakeGate();
  const merges: unknown[] = [];
  const enqueues: unknown[] = [];
  const asked: string[] = [];
  github.on('POST', '/graphql', () => ({
    status: 200,
    body: {
      data: {
        repository: {
          pullRequest: {
            id: 'PR_node7',
            headRefOid: SHA,
            isMergeQueueEnabled: true,
            mergeQueueEntry: null,
            reviewDecision: null,
            viewerDidAuthor: false,
            viewerCanMergeAsAdmin: false,
          },
        },
      },
    },
  }));
  const board =
    options.gate === null || options.gate === undefined
      ? undefined
      : {
          mergeGate: async (pr: string) => {
            asked.push(pr);
            return await (options.gate as Gate)(pr);
          },
        };
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
        mergePull: async (_account, call) => {
          merges.push(call);
          return answered(200, { merged: true, sha: 'e'.repeat(40) });
        },
        enqueuePull: async (_account, call) => {
          enqueues.push(call);
          return answered(200, { data: { enqueuePullRequest: { mergeQueueEntry: { position: 1, state: 'QUEUED' } } } });
        },
      } as Partial<GitAccountsApi>,
      projects: { list: async () => [project()], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    uses: { gate, ...(board === undefined ? {} : { board }) } as never,
  });
  let counter = 0;
  const nextId = () => {
    counter += 1;
    return `req-${String(counter).padStart(16, '0')}`;
  };
  const send = async (path: 'merge' | 'enqueue', given: object = {}) =>
    await host.request('POST', `${BASE}/${path}`, {
      body: { sha: SHA, account: SHOWN, ...(path === 'merge' ? { method: 'squash' } : {}), ...given },
      headers: { 'x-fy-request-id': nextId() },
    });
  return {
    host,
    gate,
    merges,
    enqueues,
    asked,
    send,
    state: async () => await host.request('GET', `${BASE}/merge-state`),
  };
}

const audits = (w: { gate: FakeGate }) => w.gate.audits.map(line => [line.event as string, line.outcome]);

describe('the project’s repo order holds a merge back (#3576)', () => {
  test('a pull request that waits on an earlier repo’s open PR is refused with a sentence naming it, and sends nothing', async () => {
    const w = await boot({ gate: async () => gateWaiting(FIRST) });
    const answer = await w.send('merge');
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.repoOrder });
    expect(answer.body).toContain('octo/argon#12');
    expect(w.merges).toEqual([]);
    expect(w.asked).toEqual(['https://github.com/octo/demo/pull/7']);
    // Refused before it was sent: no intent line, one refused line that says why.
    expect(audits(w)).toEqual([['pulls.merge.merged', 'refused']]);
    expect(w.gate.audits[0]?.detail).toMatchObject({ reason: 'repo-order', waitsOn: 'octo/argon#12' });
  });

  test('joining the merge queue is held back the same way', async () => {
    const w = await boot({ gate: async () => gateWaiting(FIRST) });
    const answer = await w.send('enqueue');
    expect(answer.status).toBe(409);
    expect(answer.json()).toMatchObject({ code: MERGE_CODES.repoOrder });
    expect(w.enqueues).toEqual([]);
  });

  test('the person may merge anyway: it goes out, and every audit line says the order was overridden', async () => {
    const w = await boot({ gate: async () => gateWaiting(FIRST) });
    const answer = await w.send('merge', { anyway: true });
    expect(answer.status).toBe(200);
    expect(w.merges).toHaveLength(1);
    expect(audits(w)).toEqual([
      ['pulls.merge.intent', 'succeeded'],
      ['pulls.merge.merged', 'succeeded'],
    ]);
    for (const line of w.gate.audits) expect(line.detail).toMatchObject({ repoOrder: 'overridden' });
    const queued = await w.send('enqueue', { anyway: true });
    expect(queued.status).toBe(200);
    expect(w.enqueues).toHaveLength(1);
  });

  test('a pull request nothing holds back merges as it did, with no override word in the record', async () => {
    const w = await boot({ gate: async () => gateWaiting() });
    expect((await w.send('merge')).status).toBe(200);
    expect(w.gate.audits.some(line => JSON.stringify(line.detail).includes('repoOrder'))).toBe(false);
    // `anyway` with nothing to override is not recorded as an override either.
    expect((await w.send('merge', { anyway: true })).status).toBe(200);
    expect(w.gate.audits.some(line => JSON.stringify(line.detail).includes('repoOrder'))).toBe(false);
  });

  test('no board means no order: the merge goes out', async () => {
    const w = await boot({ gate: null });
    expect((await w.send('merge')).status).toBe(200);
  });

  test('tasks the board set aside as unreadable do not stop the person either', async () => {
    const w = await boot({ gate: async () => gateUnreadable([], ['F9']) });
    expect((await w.send('merge')).status).toBe(200);
  });

  test('a board that cannot be read does not stop the person, who could merge anyway', async () => {
    const w = await boot({
      gate: async () => {
        throw new Error('board down');
      },
    });
    expect((await w.send('merge')).status).toBe(200);
    expect(w.merges).toHaveLength(1);
  });

  test('merge-state carries what holds it back, so the bar can say it and ask', async () => {
    const w = await boot({ gate: async () => gateWaiting(FIRST, FIRST, 'https://github.com/octo/zinc/pull/3') });
    const body = MergeStateSchema.parse((await w.state()).json());
    expect(body.order?.waitsOn).toEqual(['octo/argon#12', 'octo/zinc#3']);
    expect(body.order?.words).toContain('octo/argon#12, octo/zinc#3');
  });

  test('merge-state has no order when nothing holds it, no board is there, or the board cannot be read', async () => {
    for (const gate of [
      async () => gateWaiting(),
      null,
      async (): Promise<BoardMergeGateResponse> => {
        throw new Error('board down');
      },
    ]) {
      const w = await boot({ gate });
      const body = MergeStateSchema.parse((await w.state()).json());
      expect(body.order).toBeUndefined();
    }
  });
});

describe('readMergeOrder', () => {
  const repo = { owner: 'octo', name: 'demo' };

  test('asks the board about this pull request’s address and names each earlier PR once', async () => {
    const asked: string[] = [];
    const read = await readMergeOrder(
      {
        mergeGate: async pr => {
          asked.push(pr);
          return gateWaiting(FIRST, FIRST);
        },
      },
      repo,
      7,
    );
    expect(asked).toEqual(['https://github.com/octo/demo/pull/7']);
    expect(read?.waitsOn).toEqual(['octo/argon#12']);
  });

  test('holds a pull request for a task wait the board stores, naming the task, with no repo wait at all', async () => {
    const stacked: BoardMergeGateResponse = {
      ...gateWaiting(),
      waits: [{ card: { id: 'F2' }, on: { id: 'F1' }, until: 'stack-after' }],
    } as never;
    const read = await readMergeOrder({ mergeGate: async () => stacked }, repo, 7, { refuseUnreadable: true });
    expect(read?.kind).toBe('held');
    expect(read?.words).toContain('&F2 waits on &F1 (stack-after)');
    expect(read?.waitsOn).toEqual(['F1']);
    // Both kinds of wait, said together: the task by its id, the earlier repo's PR by its address.
    const both = await readMergeOrder(
      { mergeGate: async () => ({ ...stacked, repoWaits: gateWaiting(FIRST).repoWaits }) },
      repo,
      7,
    );
    expect(both?.waitsOn).toEqual(['F1', 'octo/argon#12']);
  });

  test('keeps a link that is not a PR address as written, and says nothing without waits or without a gate', async () => {
    const odd = await readMergeOrder({ mergeGate: async () => gateWaiting('somewhere else') }, repo, 7);
    expect(odd?.waitsOn).toEqual(['somewhere else']);
    expect(await readMergeOrder({ mergeGate: async () => gateWaiting() }, repo, 7)).toBeUndefined();
    expect(await readMergeOrder(undefined, repo, 7)).toBeUndefined();
    expect(await readMergeOrder({}, repo, 7)).toBeUndefined();
  });

  test('tasks the board could not read leave a ferret’s merge waiting only when no readable task names the PR', async () => {
    const ferret = { refuseUnreadable: true };
    const none = await readMergeOrder({ mergeGate: async () => gateUnreadable([], ['F9']) }, repo, 7, ferret);
    expect(none?.kind).toBe('unknown');
    expect(none?.waitsOn).toEqual([]);
    expect(none?.words).toContain('could not read 1 task,');
    const some = await readMergeOrder({ mergeGate: async () => gateUnreadable([], ['F9', 'F10']) }, repo, 7, ferret);
    expect(some?.words).toContain('could not read 2 tasks,');
    // The PR is known (a readable task ships it), nothing was set aside, or this is the owner's read: nothing holds it.
    expect(
      await readMergeOrder({ mergeGate: async () => gateUnreadable([{ id: 'F1' }], ['F9']) }, repo, 7, ferret),
    ).toBeUndefined();
    expect(await readMergeOrder({ mergeGate: async () => gateUnreadable([], []) }, repo, 7, ferret)).toBeUndefined();
    expect(await readMergeOrder({ mergeGate: async () => gateUnreadable([], ['F9']) }, repo, 7)).toBeUndefined();
  });

  test('a board that cannot be read rejects: the caller decides', async () => {
    await expect(
      readMergeOrder(
        {
          mergeGate: async () => {
            throw new Error('down');
          },
        },
        repo,
        7,
      ),
    ).rejects.toThrow('down');
  });
});

describe('the port a ferret’s gh asks (PullsApi.mergeOrder)', () => {
  const repo = { owner: 'octo', name: 'demo' };

  test('says the sentence for a held pull request, nothing for a free one, and rejects when the board cannot be read', async () => {
    const held = await boot({ gate: async () => gateWaiting(FIRST) });
    expect(await held.host.provided(PullsPort).mergeOrder(repo, 7)).toMatchObject({
      kind: 'held',
      words: expect.stringContaining('octo/argon#12'),
    });
    const free = await boot({ gate: async () => gateWaiting() });
    expect(await free.host.provided(PullsPort).mergeOrder(repo, 7)).toEqual({ kind: 'free' });
    // No board has no tasks, so nothing holds it: free is the answer only when the gate was read or there is nothing to read.
    expect(await (await boot({ gate: null })).host.provided(PullsPort).mergeOrder(repo, 7)).toEqual({ kind: 'free' });
    const down = await boot({
      gate: async () => {
        throw new Error('board down');
      },
    });
    await expect(down.host.provided(PullsPort).mergeOrder(repo, 7)).rejects.toThrow('board down');
  });

  test('a ferret’s merge waits when the board has unreadable tasks and none readable names the PR; the person’s does not', async () => {
    const unsure = await boot({ gate: async () => gateUnreadable([], ['F9']) });
    expect(await unsure.host.provided(PullsPort).mergeOrder(repo, 7)).toMatchObject({
      kind: 'unknown',
      words: expect.stringContaining('could not read 1 task'),
    });
    const known = await boot({ gate: async () => gateUnreadable([{ id: 'F1' }], ['F9']) });
    expect(await known.host.provided(PullsPort).mergeOrder(repo, 7)).toEqual({ kind: 'free' });
  });

  test('readMergeHold answers free, held and unknown as three different values, and rejects for a board that cannot be read', async () => {
    expect(await readMergeHold(undefined, repo, 7)).toEqual({ kind: 'free' });
    expect(await readMergeHold({ mergeGate: async () => gateWaiting() }, repo, 7)).toEqual({ kind: 'free' });
    expect(await readMergeHold({ mergeGate: async () => gateWaiting(FIRST) }, repo, 7)).toMatchObject({ kind: 'held' });
    expect(await readMergeHold({ mergeGate: async () => gateUnreadable([], ['F9']) }, repo, 7)).toMatchObject({
      kind: 'unknown',
    });
    // A board that is THERE but cannot be asked (no gate method) is not clearance.
    expect(await readMergeHold({}, repo, 7)).toEqual({ kind: 'unknown' });
    await expect(
      readMergeHold(
        {
          mergeGate: async () => {
            throw new Error('down');
          },
        },
        repo,
        7,
      ),
    ).rejects.toThrow('down');
  });

  test('32 task waits: both answers stay inside their limits, name 10 and say how many more, and the refusal still stands', async () => {
    const many = {
      ...gateWaiting(),
      waits: Array.from({ length: 32 }, (_, index) => ({
        card: { id: 'F2' },
        on: { id: `F${String(10 + index)}` },
        until: 'build-after',
      })),
    } as never;
    const read = await readMergeOrder({ mergeGate: async () => many }, repo, 7, { refuseUnreadable: true });
    expect(read?.kind).toBe('held');
    expect(read?.waitsOn).toHaveLength(10);
    expect(read?.words.length).toBeLessThanOrEqual(1000);
    expect(read?.words).toContain('and 22 more');
    expect(read?.words).toContain('&F2 waits on &F10 (build-after)');
    expect(read?.words).not.toContain('&F20 (build-after)');
    // The owner's merge-state route parses it (20 entries, 1000 characters), and the Merge bar can show it.
    const w = await boot({ gate: async () => many });
    const body = MergeStateSchema.parse((await w.state()).json());
    expect(body.order?.waitsOn).toHaveLength(10);
    expect(body.order?.words).toContain('and 22 more');
    // The owner's merge is still stopped by the complete gate, with the bounded sentence.
    const merge = await w.send('merge');
    expect(merge.status).toBe(409);
    expect(merge.body).toContain('and 22 more');
    expect(await (await boot({ gate: async () => many })).host.provided(PullsPort).mergeOrder(repo, 7)).toMatchObject({
      kind: 'held',
      words: expect.stringContaining('and 22 more'),
    });
  });
});

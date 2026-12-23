import { describe, expect, spyOn, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import {
  FerretDone,
  type FerretDonePayload,
  FerretHistoryFiles,
  FerretFiles,
  type FerretRecord,
  Harnesses,
  Runners,
} from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { as, boot, NEW_TASK } from './harness.ts';

/**
 * `fy signal done` reaching the Board, over the REAL Ferrets signal route and the real Board half in one host (D1 of the
 * Work walk: Ferrets said nothing after a completion, so a quick task never reached Done by its helper's done).
 */
const record = (id: string, parent?: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

const harnessPlugin = implementDaemon(
  definePlugin({
    id: 'claude-code',
    title: 'Claude Code (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
  }),
  { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
);
const runnerPlugin = implementDaemon(
  definePlugin({
    id: 'terminals',
    title: 'Terminals (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
  }),
  { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
);

/**
 * Ferrets needs a Vault to boot, and a signal never touches one (Board has no dependency on the Vault's own fake): a vault that
 * fails the test loudly if anything ever does.
 */
const unusedVault = new Proxy(
  {},
  {
    get: (_target, name) => {
      throw new Error(`the signal route must not use the vault (${String(name)})`);
    },
  },
);

/** A host with two real ferrets planted: `lead` and its helper `helper`. */
async function twoFerrets(extra: unknown[] = []) {
  const world = await boot({
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin, ...extra] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [record('lead'), record('helper', 'lead')])
    world.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await world.host.restart();
}

/**
 * The owner's own ask, given to `lead`, that nobody triaged: its helper `helper` is refused its claim with the triage command
 * (it would have been started on the quick path before), and nothing is written.
 */
async function hisAskClaimed(extra: unknown[] = []) {
  const host = await twoFerrets(extra);
  const made = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, assignee: 'lead' },
    headers: as('owner'),
  });
  const id = made.json<{ task: { id: string } }>().task.id;
  const claim = await host.request('POST', `/v1/board/tasks/${id}`, {
    body: { action: 'claim' },
    headers: as('ferret:helper'),
  });
  const task = (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
    task: { assignee: string | null; work: { stage: string; triage?: unknown } };
  }>().task;
  return { host, id, claim, task };
}

/** A task nobody triaged whose ask is a ferret's own, not the owner's, given to `lead`; its helper `helper` claims it, which starts it on the quick path. */
async function claimed(extra: unknown[] = []) {
  const host = await twoFerrets(extra);
  const made = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, assignee: 'lead', ask: { text: 'Make the badge green.', source: 'session:lead' } },
    headers: as('owner'),
  });
  expect(made.status === 200 ? 'ok' : made.body).toBe('ok');
  const id = made.json<{ task: { id: string } }>().task.id;
  const claim = await host.request('POST', `/v1/board/tasks/${id}`, {
    body: { action: 'claim' },
    headers: as('ferret:helper'),
  });
  expect(claim.status === 200 ? 'ok' : claim.body).toBe('ok');
  const task = async () =>
    (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { laneId: string; work: { stage: string; doneSignalledAt?: string; triage?: { quick?: boolean } } };
    }>().task;
  const signalDone = async (message: string) => {
    const signalled = await host.request('POST', '/v1/ferrets/helper/signal', {
      body: { kind: 'done', message },
      headers: as('ferret:helper'),
    });
    expect(signalled.status === 200 ? 'ok' : signalled.body).toBe('ok');
    // The hook is an observe: Board hears it a tick later, never inside the signal's own answer.
    await new Promise(resolve => setTimeout(resolve, 50));
  };
  return { host, id, task, signalDone };
}

describe('a helper’s `fy signal done` reaches the board over the real signal route', () => {
  test('a late done after the owner stopped the helper leaves its focused quick task untouched', async () => {
    const { host, task } = await claimed();
    const signalled = spyOn(FerretTasks.prototype, 'signalled');
    try {
      expect((await host.request('POST', '/v1/ferrets/helper/stop', { body: {}, headers: as('owner') })).status).toBe(
        200,
      );
      // What Board derives from the roster (who touched the task last) moves when a ferret stops. The stop settles first, then
      // `before` is read: the late done is the only thing the comparison below judges.
      const stopped = async () =>
        (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{ state: string }>().state;
      for (let waited = 0; (await stopped()) !== 'stopped'; waited += 25) {
        if (waited > 5_000) throw new Error('the helper never read as stopped');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const before = await task();
      const doneCount = () => host.published.filter(event => event.event === FerretDone.name).length;
      const beforeDone = doneCount();
      expect(
        (
          await host.request('POST', '/v1/ferrets/helper/signal', {
            body: { kind: 'done', message: 'too late' },
            headers: as('ferret:helper'),
          })
        ).status,
      ).toBe(200);
      await new Promise(resolve => setTimeout(resolve, 50));
      const summary = (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{
        finishedAt?: string;
      }>();
      expect(summary.finishedAt).toBeUndefined();
      const history = (host.state('ferrets').raw(FerretHistoryFiles, 'helper') ?? '')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type: string });
      expect(history.filter(event => event.type === 'session.completed')).toHaveLength(0);
      expect(doneCount()).toBe(beforeDone);
      expect(signalled.mock.calls).toEqual([]);
      expect(await task()).toEqual(before);
    } finally {
      signalled.mockRestore();
      await host.stop();
    }
  });

  test('a stopped pane whose finishedAt write failed completes on retry and tells Board exactly once', async () => {
    const heard: FerretDonePayload[] = [];
    const listener = implementDaemon(
      definePlugin({
        id: 'done-listener',
        title: 'Done listener',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { takes: [{ hook: FerretDone }] },
      }),
      { build: () => ({ hooks: { 'ferret.done': (payload: FerretDonePayload) => void heard.push(payload) } }) },
    );
    const { host, task } = await claimed([listener]);
    const signalled = spyOn(FerretTasks.prototype, 'signalled');
    const files = host.state('ferrets').files;
    const set = files.set.bind(files);
    let failed = false;
    const write = spyOn(files, 'set').mockImplementation((path, value) => {
      if (!failed && path === 'helper/waiting.json' && JSON.parse(value).finishedAt !== undefined) {
        failed = true;
        throw new Error('finishedAt failed');
      }
      return set(path, value);
    });
    const say = async (message: string) =>
      await host.request('POST', '/v1/ferrets/helper/signal', {
        body: { kind: 'done', message },
        headers: as('ferret:helper'),
      });
    try {
      expect((await say('built and tested')).status).toBe(500);
      expect(failed).toBe(true);
      expect((await task()).work.stage).toBe('work');
      expect((await say('built and tested')).status).toBe(200);
      expect((await say('duplicate')).status).toBe(200);
      await new Promise(resolve => setTimeout(resolve, 50));
      expect((await task()).work.stage).toBe('done');
      const history = (host.state('ferrets').raw(FerretHistoryFiles, 'helper') ?? '')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type: string });
      expect(history.filter(event => event.type === 'session.completed')).toHaveLength(1);
      expect(heard).toEqual([{ ferret: ferretId('helper'), message: 'built and tested' }]);
      expect(signalled.mock.calls).toEqual([[ferretId('helper'), 'built and tested']]);
    } finally {
      write.mockRestore();
      signalled.mockRestore();
      await host.stop();
    }
  });

  test('a quick task with no PR reaches Done by its helper’s done', async () => {
    const { task, signalDone } = await claimed();
    expect((await task()).work.triage?.quick).toBe(true);
    expect((await task()).work.stage).toBe('work');

    await signalDone('built and tested');

    const after = await task();
    expect(after.work.stage).toBe('done');
    expect(after.laneId).toBe('done');
  });
});

describe('a done while the task’s PR is still open', () => {
  test('is recorded and the task stays at work: only the PR’s end may finish it', async () => {
    const { host, id, task, signalDone } = await claimed();
    const linked = await host.request('POST', `/v1/board/tasks/${id}`, {
      body: { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' },
      headers: as('ferret:helper'),
    });
    expect(linked.status === 200 ? 'ok' : linked.body).toBe('ok');

    await signalDone('PR is up');

    const after = await task();
    expect(after.work.stage).toBe('work');
    expect(after.laneId).not.toBe('done');
    expect(after.work.doneSignalledAt).toBeDefined();
  });
});

describe('the owner’s own ask is triaged before a helper claims it (real daemon)', () => {
  test('a helper’s claim is refused with the one sentence that names the command, and the task is left as it was', async () => {
    const { id, claim, task } = await hisAskClaimed();

    expect(claim.status).not.toBe(200);
    expect(claim.body).toContain(
      `fy task triage &${id} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high>`,
    );
    expect(claim.body).toContain('a `--no <question>` answer needs `--discovery <inquiry>`');
    expect(task.work.stage).toBe('triage');
    expect(task.work.triage).toBeUndefined();
    expect(task.assignee).toBe('lead');
  });

  test('its triage as tiny, low risk and clear then puts it to work, marked quick', async () => {
    const { host, id } = await hisAskClaimed();
    const triaged = await host.request('POST', `/v1/board/tasks/${id}/triage`, {
      body: {
        triage: {
          kind: 'make',
          size: 'tiny',
          clarity: {
            answers: {
              doneCheckable: true,
              placeKnown: true,
              approachKnown: true,
              inputsReachable: true,
              noBlockingUnknowns: true,
              easyToUndo: true,
            },
            goalUnclear: false,
          },
          assumptions: [],
          discovery: null,
          risk: { level: 'low', tags: [] },
          emergency: false,
        },
      },
      headers: as('owner'),
    });
    expect(triaged.status === 200 ? 'ok' : triaged.body).toBe('ok');

    const after = (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { laneId: string; work: { stage: string; triage?: { quick?: boolean } } };
    }>().task;
    expect(after.work.stage).toBe('work');
    expect(after.work.triage?.quick).toBe(true);
  });
});

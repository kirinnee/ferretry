import { describe, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FerretFiles, type FerretRecord, Harnesses, Runners } from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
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

/** The owner gives `lead` a task nobody triaged; its helper `helper` claims it, which starts it on the quick path. */
async function claimed() {
  const world = await boot({
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [record('lead'), record('helper', 'lead')])
    world.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  const host = await world.host.restart();
  const made = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, assignee: 'lead' },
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

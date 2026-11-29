import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { FakeAsks } from '@ferretry/core-asks/contract/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { Harnesses, Runners, type RunnerHandle } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * A 5.0 daemon restart must re-attach every live ferret's pane to the runner. The runner provider is built AFTER Ferrets
 * (Terminals needs Ferrets), so it is not there while the records load: the re-attach has to run once the daemon has
 * started, and say so when it cannot. Without it a send stays "queued, screen cannot be read" and the ferret never
 * restarts. Fixture values only.
 */

/** A runner that remembers what it was asked to adopt, and with which key. */
class SpyRunner extends FakeRunner {
  readonly attached: {
    readonly handle: string;
    readonly harness: string | undefined;
    readonly ferret: string | undefined;
  }[] = [];
  override async attach(handle: RunnerHandle, harness?: string, _reader?: unknown, ferret?: string) {
    this.attached.push({ handle, harness, ferret });
    return await super.attach(handle);
  }
}

const harnessPlugin = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
/**
 * The runner's provider, registered later than Ferrets' records load: it answers 'unavailable' until `appear()`. This is
 * the real boot (Terminals builds after Ferrets, whose load is already running), which a synchronous test build cannot
 * show on its own.
 */
const lateProvider = (runner: FakeRunner) => {
  let present = true;
  const plugin = runnerPlugin(runner, () => present);
  return {
    plugin,
    vanish: () => {
      present = false;
    },
    appear: () => {
      present = true;
    },
  };
};
const runnerPlugin = (runner: FakeRunner, present: () => boolean) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    {
      build: () => ({
        hooks: {
          get 'runners:tmux'() {
            // Not registered yet: the test host reads an absent value as 'unavailable', as the real host does.
            return (present() ? runner : undefined) as unknown as FakeRunner;
          },
        },
      }),
    },
  );

// Ferrets is listed BEFORE the runner, the real order: its provider is unavailable while Ferrets builds.
const boot = async (provider: ReturnType<typeof lateProvider>): Promise<TestHost> =>
  await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(new FakeHarness()), provider.plugin],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new FakeAsks() },
  });

const start = async (h: TestHost, folder: string) =>
  await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { folder, prompt: 'Work.' },
  });

/** A ferret started on a daemon whose runner is up, then the daemon restarted while the runner provider is not yet registered. */
const restarted = async (stopFirst: boolean) => {
  const runner = new SpyRunner();
  const provider = lateProvider(runner);
  const first = await boot(provider);
  const { id } = (await start(first, '/work/a')).json<{ id: string }>();
  await first.settle();
  if (stopFirst) {
    await first.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} });
    await first.settle();
  }
  runner.attached.length = 0;
  provider.vanish();
  const second = await first.restart();
  return { id, provider, runner, second };
};

describe('a daemon restart re-attaches the persisted panes', () => {
  test('a live ferret is attached once the runner provider is registered, with its harness key', async () => {
    const { id, provider, runner, second } = await restarted(false);

    // Act: the daemon has started and the provider is in place; the start-up jobs run.
    provider.appear();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    // Assert: the runner was asked to adopt that ferret's pane, with the registered harness and the ferret's id.
    expect(runner.attached).toEqual([{ handle: expect.stringMatching(/^%\d+$/u), harness: 'claude-code', ferret: id }]);
  });

  test('a stopped ferret is not attached', async () => {
    const { provider, runner, second } = await restarted(true);

    provider.appear();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    expect(runner.attached).toEqual([]);
  });

  test('a provider that never appears is said out loud, once per ferret, and nothing is lost', async () => {
    const { id, runner, second } = await restarted(false);

    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    expect(runner.attached).toEqual([]);
    const said = second.logs.filter(entry => entry.level === 'warn' && entry.message.includes('could not be attached'));
    expect(said).toHaveLength(1);
    expect(said[0]?.fields).toMatchObject({ ferret: id });
  });
});

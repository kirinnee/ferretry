import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { Harnesses, Runners, type HarnessScreenReader, type RunnerHandle } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, FakeRunnerFailure } from '../../../../contract/testing/index.ts';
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
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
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

/** A native screen reader a harness registers (the OpenCode shape): adopting a pane with it replaces the runner's binding. */
const READER: HarnessScreenReader = {
  key: 'claude-code',
  read: () => ({ kind: 'unknown' }),
} as unknown as HarnessScreenReader;

/**
 * A runner that holds the FIRST attach it is asked for until the test lets it go, and that models the tmux runner's
 * launch-chain binding: a pane THIS runner launched is bound to its wrapper-to-harness exec chain, and adopting that
 * pane with a screen reader replaces the binding, so the harness is then read as exited.
 */
class HeldRunner extends SpyRunner {
  hold: { readonly gate: Promise<void>; readonly entered: (ferret: string | undefined) => void } | undefined;
  readonly chained = new Set<string>();
  override async start(spec: Parameters<FakeRunner['start']>[0]) {
    const started = await super.start(spec);
    if (started.ok) this.chained.add(started.value.handle);
    return started;
  }
  override async attach(handle: RunnerHandle, harness?: string, reader?: unknown, ferret?: string) {
    const hold = this.hold;
    this.hold = undefined;
    if (hold !== undefined) {
      hold.entered(ferret);
      await hold.gate;
    }
    if (reader !== undefined) this.chained.delete(handle);
    return await super.attach(handle, harness, reader, ferret);
  }
  override async deliver(...args: Parameters<FakeRunner['deliver']>) {
    // A pane whose launch-chain binding was replaced is read as an exited harness: the first turn is refused.
    if (!this.chained.has(args[0])) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    return await super.deliver(...args);
  }
}

const REATTACH_JOB = 'ferrets.reattach-panes';

/** Two live ferrets, the daemon restarted, the runner up; the re-attach pass started and held on its first attach. */
const heldPass = async () => {
  const runner = new HeldRunner();
  const provider = lateProvider(runner);
  const first = await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(Object.assign(new FakeHarness(), { screenReader: READER })), provider.plugin],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  const a = (await start(first, '/work/a')).json<{ id: string }>().id;
  const b = (await start(first, '/work/b')).json<{ id: string }>().id;
  await first.settle();
  const second = await first.restart();
  await second.settle();
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  let entered!: (ferret: string | undefined) => void;
  const held = new Promise<string | undefined>(resolve => (entered = resolve));
  runner.hold = { gate, entered };
  runner.attached.length = 0;
  const pass = second.runJob(REATTACH_JOB);
  const blocked = await held;
  const other = blocked === a ? b : a;
  return { runner, second, other, release, pass };
};

describe('a stop and resume that lands while the re-attach pass is pending', () => {
  test('the fresh pane is not re-attached: the pass adopts only what it found on disk', async () => {
    const { runner, second, other, release, pass } = await heldPass();
    await second.request('POST', `/v1/ferrets/${other}/stop`, { query: { how: 'now' }, body: {} });
    await second.request('POST', `/v1/ferrets/${other}/resume`, { body: {} });

    release();
    await pass;

    expect(runner.attached.filter(entry => entry.ferret === other)).toEqual([]);
  });

  test('the fresh launch keeps its launch-chain binding and still delivers the first turn', async () => {
    const { runner, second, other, release, pass } = await heldPass();
    await second.request('POST', `/v1/ferrets/${other}/stop`, { query: { how: 'now' }, body: {} });
    await second.request('POST', `/v1/ferrets/${other}/resume`, { body: {} });
    const fresh = [...runner.chained].at(-1) as RunnerHandle;

    release();
    await pass;
    const sent = await runner
      .deliver(fresh, { text: 'First turn.' } as never, other as never)
      .catch((error: unknown) => error);

    expect(sent).not.toBeInstanceOf(FakeRunnerFailure);
  });
});

describe('a tmux server restart hands the same pane ids out again', () => {
  test('a ferret stopped and resumed onto a reused pane id during the held pass is not re-attached and still delivers', async () => {
    // Arrange: two live ferrets on the first tmux server; the daemon restarts with a FRESH server (pane ids start again).
    const oldRunner = new HeldRunner();
    let active: HeldRunner = oldRunner;
    const live = implementDaemon(
      definePlugin({
        id: 'terminals',
        title: 'Terminals (fake)',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
      }),
      { build: () => ({ hooks: { 'runners:tmux': active } }) },
    );
    const first = await testHost({
      everyDirectory: true,
      plugins: [ferrets, harnessPlugin(Object.assign(new FakeHarness(), { screenReader: READER })), live],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    });
    const a = (await start(first, '/work/a')).json<{ id: string }>().id;
    const b = (await start(first, '/work/b')).json<{ id: string }>().id;
    await first.settle();
    const [aHandle, bHandle] = [...oldRunner.chained];
    const fresh = new HeldRunner();
    active = fresh;
    const second = await first.restart();
    await second.settle();

    // Act: hold the first attach; the OTHER ferret is stopped and resumed on the new server, which reuses its old pane id.
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let entered!: (ferret: string | undefined) => void;
    const held = new Promise<string | undefined>(resolve => (entered = resolve));
    fresh.hold = { gate, entered };
    const pass = second.runJob(REATTACH_JOB);
    const blocked = await held;
    const other = blocked === a ? b : a;
    const reused = blocked === a ? bHandle : aHandle;
    // The new server numbers its panes from the start: make the next launch land on exactly the persisted id.
    if (reused === '%2') fresh.adoptable('unrelated-fresh-pane' as never);
    await second.request('POST', `/v1/ferrets/${other}/stop`, { query: { how: 'now' }, body: {} });
    const resumed = await second.request('POST', `/v1/ferrets/${other}/resume`, { body: {} });
    release();
    await pass;

    // Assert: the launch reused the persisted id, was not adopted a second time, and keeps its launch chain.
    expect(resumed.status).toBeLessThan(300);
    expect([...fresh.chained]).toEqual([reused as string]);
    expect(fresh.attached.filter(entry => entry.ferret === other)).toEqual([]);
    const sent = await fresh
      .deliver(reused as RunnerHandle, { text: 'First turn.' } as never, other as never)
      .catch((error: unknown) => error);
    expect(sent).not.toBeInstanceOf(FakeRunnerFailure);
  });
});

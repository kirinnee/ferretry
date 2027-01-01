import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  FerretsChanged,
  FerretsPort,
  Harnesses,
  Runners,
  type RunnerHandle,
  type RunnerLook,
} from '../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../contract/testing/index.ts';
import ferrets, { TURN_WATCH_JOB } from '../../daemon/index.ts';

/**
 * A page draws the card of a prompt when Ferrets wakes it. A ferret at rest is `idle` before and after its harness asks
 * something, so the registry has nothing to say; the wake-up comes from the recorded turn. The real daemon half, its own
 * turn watch and the kernel's driven clock; fixture values only.
 */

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
const runnerPlugin = (runner: FakeRunner) =>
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
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const asking = (id: string): RunnerLook => ({
  frame: `ask-${id}`,
  working: false,
  atPrompt: false,
  permission: true,
  request: {
    id,
    harness: 'claude',
    tool: 'Bash',
    action: 'run',
    what: 'ls',
    question: 'Do you want to proceed?',
    options: [
      { number: 1, label: 'Yes', kind: 'allow' },
      { number: 2, label: 'No', kind: 'deny' },
    ],
    selected: 1,
  },
});
const FIRST = '0123456789abcdef';
const SECOND = 'fedcba9876543210';

/** One 2 s round of the watch, and every turn of the loop its looks and writes take. */
const round = async (h: TestHost): Promise<void> => {
  await h.clock.advance(2_000);
  for (let turn = 0; turn < 40; turn += 1) {
    await h.clock.advance(0);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  await h.settle();
};

/** A ferret that finished its turn and stands at its prompt, with the daemon's own watch looking at it. */
async function resting(): Promise<{
  readonly h: TestHost;
  readonly draw: (look: RunnerLook) => void;
  readonly pass: (seconds: number) => Promise<void>;
  /** What the pages were told since the last call. */
  readonly told: () => readonly unknown[];
  readonly id: string;
}> {
  const runner = new FakeRunner();
  const h = await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(new FakeHarness()), runnerPlugin(runner)],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  const made = await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { name: 'aniya', folder: '/work/a' },
  });
  const { id } = made.json<{ id: string }>();
  const pass = async (seconds: number): Promise<void> => {
    for (let second = 0; second < seconds; second += 2) await round(h);
  };
  await h.runJob(TURN_WATCH_JOB);
  const handle = (await h.provided(FerretsPort).handle(ferretId(id))) as RunnerHandle;
  const draw = (look: RunnerLook): void => void runner.screens.set(handle, look);
  draw({ frame: 'idle', working: false, atPrompt: true, permission: false });
  await pass(20);
  expect((await h.provided(FerretsPort).get(ferretId(id)))?.state).toBe('idle');
  const changes = () => h.published.filter(each => each.event === FerretsChanged.name).map(each => each.payload);
  let read = changes().length;
  return {
    h,
    id,
    pass,
    draw,
    told: () => {
      const since = changes().slice(read);
      read += since.length;
      return since;
    },
  };
}

describe('a prompt of a ferret at rest wakes the pages that show it', () => {
  test('told once when it appears, never again while it stands, once for another prompt and once when it is gone', async () => {
    const { h, id, draw, pass, told } = await resting();
    await pass(30);
    expect(told()).toEqual([]);

    draw(asking(FIRST));
    await pass(12);
    // With the state in it: a reader that masks by what Ferrets says needs to know the ferret did not end.
    const one = { ferret: id, state: 'idle', generation: expect.any(Number) };
    expect(told()).toEqual([one]);

    await pass(60);
    expect(told()).toEqual([]);

    draw(asking(SECOND));
    await pass(12);
    expect(told()).toEqual([one]);

    draw({ frame: 'idle', working: false, atPrompt: true, permission: false });
    await pass(24);
    expect(told()).toEqual([one]);
    await h.stop();
  });

  test('a ferret at work that stops on a prompt is told by its new state alone, not twice', async () => {
    const { h, id, draw, pass, told } = await resting();
    draw({ frame: 'busy', working: true, atPrompt: false, permission: false });
    await pass(12);
    expect(told()).toEqual([{ ferret: id, state: 'working', generation: expect.any(Number) }]);

    draw(asking(FIRST));
    await pass(12);
    expect(told()).toEqual([{ ferret: id, state: 'idle', generation: expect.any(Number) }]);
    await h.stop();
  });
});

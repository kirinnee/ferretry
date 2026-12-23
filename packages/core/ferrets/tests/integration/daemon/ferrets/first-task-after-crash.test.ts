import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { Harnesses, Runners, type RunnerDelivery, type RunnerHandle } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * RED ON PURPOSE (a plan's test, not yet run, not for the train): a daemon that dies AFTER it wrote the ferret `working`
 * and BEFORE it admitted and typed the first task leaves a ferret idle at its prompt with its task file written and no
 * pointer typed, and nothing types it after the restart. Expected once fixed: the boot pass types that pointer once.
 * See the plan in the PR/branch description (maite, Dec 22). Fixture values only.
 */

/** A runner whose first delivery never comes back: the daemon is killed while the pane is still starting up. */
class HangingRunner extends FakeRunner {
  hang = true;
  /** The first task is about to be typed: the ferret is already recorded `working` with its pane. */
  entered = false;
  /** Begin the first-turn effect (the ledger admits it) and THEN hang: the pointer may have been typed, nobody knows. */
  begin = false;
  override async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: string) {
    if (this.hang) {
      if (this.begin) await delivery.beforeWrite?.();
      this.entered = true;
      return await new Promise<never>(() => undefined);
    }
    return await super.deliver(handle, delivery, ferret as never);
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
const boot = async (runner: FakeRunner): Promise<TestHost> =>
  await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(new FakeHarness()), runnerPlugin(runner)],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });

describe('a daemon killed between the `working` write and the first task', () => {
  test('types the first task once after the restart, when it never began', async () => {
    const runner = new HangingRunner();
    const first = await boot(runner);
    // The start never answers: its pane is still starting up when the daemon dies.
    void first.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/a', prompt: 'Work.' },
    });
    // The ferret is recorded `working` with its pane before the first task is typed: the hang is entered then.
    for (let turn = 0; turn < 400 && !runner.entered; turn += 1) {
      await first.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(runner.entered).toBe(true);
    expect(runner.deliveries).toHaveLength(0);

    runner.hang = false;
    const second = await first.restart();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    // Today nothing types it: the ferret sits at an idle prompt with its task file written (this is the red).
    expect(runner.deliveries).toHaveLength(1);
    expect(runner.deliveries[0]?.delivery.text).toContain('turn-001');
  });

  test('never types it again when it BEGAN and never settled: it may have been typed', async () => {
    const runner = new HangingRunner();
    runner.begin = true;
    const first = await boot(runner);
    void first.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/a', prompt: 'Work.' },
    });
    for (let turn = 0; turn < 400 && !runner.entered; turn += 1) {
      await first.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(runner.entered).toBe(true);

    runner.hang = false;
    const second = await first.restart();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    expect(runner.deliveries).toHaveLength(0);
  });

  test('leaves a ferret alone whose record is older than the crash window', async () => {
    const runner = new HangingRunner();
    const first = await boot(runner);
    void first.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/a', prompt: 'Work.' },
    });
    for (let turn = 0; turn < 400 && !runner.entered; turn += 1) {
      await first.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(runner.entered).toBe(true);
    await first.clock.advance(16 * 60_000);

    runner.hang = false;
    const second = await first.restart();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    expect(runner.deliveries).toHaveLength(0);
  });

  test('does not type it again when it was typed and settled (control: passes today)', async () => {
    const runner = new HangingRunner();
    runner.hang = false;
    const first = await boot(runner);
    await first.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/a', prompt: 'Work.' },
    });
    await first.settle();
    expect(runner.deliveries).toHaveLength(1);

    const second = await first.restart();
    await second.settle();
    for (const job of second.jobIds()) await second.runJob(job);

    expect(runner.deliveries).toHaveLength(1);
  });
});

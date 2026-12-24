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
import { turnFileInstruction, turnFileOfInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';

/**
 * A daemon that dies AFTER it wrote a ferret `working` and BEFORE it admitted and typed the first task leaves that ferret idle at
 * its prompt with its task file written and no pointer typed. After the restart the boot pass types that pointer once: only for
 * the ferret's first launch whose first-turn effect was never begun, never again when it BEGAN or settled, and never held up by
 * another ferret's pane that is not ready. Fixture values only.
 */

/** A runner whose first delivery never comes back: the daemon is killed while the pane is still starting up. */
class HangingRunner extends FakeRunner {
  hang = true;
  /** The first task is about to be typed: the ferret is already recorded `working` with its pane. */
  entered = false;
  /** Begin the first-turn effect (the ledger admits it) and THEN hang: the pointer may have been typed, nobody knows. */
  begin = false;
  /** After the restart, the first ferret asked to type never answers (its pane is not ready); the others are typed. */
  stickFirst = false;
  stuck: string | undefined;
  /** Called when a delivery that will be answered arrives (after the restart): a test may stop the daemon right then. */
  beforeAnswered: (() => void) | undefined;
  /** The delivery that was answered has finished (typed, or refused before a key): nothing later can still be written. */
  answered = false;
  /** How many first deliveries were entered (and hung) so far. */
  count = 0;
  override async deliver(handle: RunnerHandle, delivery: RunnerDelivery, ferret?: string) {
    if (this.stickFirst) {
      this.stuck ??= ferret;
      if (ferret === this.stuck) return await new Promise<never>(() => undefined);
    }
    if (this.hang) {
      if (this.begin) await delivery.beforeWrite?.();
      this.entered = true;
      this.count += 1;
      return await new Promise<never>(() => undefined);
    }
    this.beforeAnswered?.();
    try {
      return await super.deliver(handle, delivery, ferret as never);
    } finally {
      this.answered = true;
    }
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

    expect(runner.deliveries).toHaveLength(1);
    const text = runner.deliveries[0]?.delivery.text ?? '';
    expect(text).toContain('turn-001');
    // Every reader of a turn pointer takes it only as the WHOLE message: the recovery types exactly what a start types.
    const file = turnFileOfInstruction(text);
    expect(file).toContain('turn-001');
    expect(text).toBe(turnFileInstruction(file ?? ''));
  });

  test("types nothing when the daemon is stopped before the write boundary (the boot job's own signal reaches the recovery)", async () => {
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

    runner.hang = false;
    const second = await first.restart();
    await second.settle();
    // The stop lands once the recovery has reached the pane, before it may write.
    let stopping: Promise<void> | undefined;
    runner.beforeAnswered = () => {
      stopping = second.stop();
    };
    await second.runJob('ferrets.reattach-panes');
    for (let turn = 0; turn < 400 && stopping === undefined; turn += 1) {
      await second.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    await stopping;
    // The detached recovery has ended, one way or the other, before anything is asserted about what it wrote.
    for (let turn = 0; turn < 400 && !runner.answered; turn += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(runner.answered).toBe(true);

    expect(stopping).toBeDefined();
    expect(runner.deliveries).toHaveLength(0);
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

  test('one pane that is not ready does not hold the other ferrets: they are typed at once', async () => {
    const runner = new HangingRunner();
    const first = await boot(runner);
    for (const folder of ['/work/a', '/work/b', '/work/c'])
      void first.request('POST', '/v1/ferrets', {
        headers: { 'x-fy-request-id': randomUUID() },
        body: { folder, prompt: 'Work.' },
      });
    for (let turn = 0; turn < 600 && runner.count < 3; turn += 1) {
      await first.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(runner.count).toBe(3);

    runner.hang = false;
    runner.stickFirst = true;
    const second = await first.restart();
    await second.settle();
    // Only the attach job runs, and it is never awaited: a recovery that held it would never come back. (The stuck pane keeps
    // ITS OWN lifecycle lane for as long as it is not ready, which the other jobs would wait on: that is per ferret.)
    void second.runJob('ferrets.reattach-panes');
    for (let turn = 0; turn < 600 && runner.deliveries.length < 2; turn += 1) {
      await second.clock.advance(50);
      await new Promise(resolve => setImmediate(resolve));
    }

    expect(runner.deliveries).toHaveLength(2);
    expect(runner.deliveries.every(typed => typed.delivery.text.includes('turn-001'))).toBe(true);
    expect(runner.stuck).toBeDefined();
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

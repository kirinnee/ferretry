import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { SWEEP_FAILING_REF, SWEEP_SILENT_REF } from '../../daemon/lib/sweep-silence.ts';
import { selfWatchFinding } from '../../daemon/lib/self-watch-finding.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { WARDEN_STATE } from '../../contract/index.ts';

/**
 * The silence watch through the real subsystem: the sweep timer is cancelled (a dead timer), or every fleet read throws, while a
 * person reads the status every 15 seconds. The owner is told by ONE notice and nothing else is raised.
 */

function world(options: { blocked?: () => number } = {}) {
  // The daemon's own lateness, and a read of the Warden state file the test holds in flight (the notice adapter reads the listed members first).
  const loopState = { blocked: 0, delay: false };
  const hold: { reads?: Promise<void> } = {};
  const fake = fakeKernel({
    config: wardenConfig({ enabled: true, intervalMinutes: 1 }),
    start: '2026-12-20T18:00:00.000Z',
  });
  // The sweep timer is the one `every` the loop armed with the settings' interval; the watches' own ticks are 15 s.
  const timers: { everyMs: number; cancel: () => void }[] = [];
  const every = fake.kernel.clock.every.bind(fake.kernel.clock);
  fake.kernel.clock.every = ((interval: Parameters<typeof every>[0], tick: () => void) => {
    const cancel = every(interval, tick);
    timers.push({ everyMs: Number(interval), cancel });
    return cancel;
  }) as typeof fake.kernel.clock.every;
  (fake.kernel as { loop?: unknown }).loop = {
    blockedMs: options.blocked ?? (() => loopState.blocked),
    machineHold: () => ({ reason: loopState.delay ? 'delay' : 'healthy', shedOptional: false, holdStarts: false }),
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: 'auto', state: 'working' });
  const { asks } = wardenAsks();
  const fail = { reads: false, damaged: false, writes: false };
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], { samples: {} }),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  // A sweep that throws: the settings cannot be read (the notices live in the sweep's state file, so that stays readable).
  const file = fake.kernel.config.file.bind(fake.kernel.config);
  fake.kernel.config.file = ((...args: Parameters<typeof file>) => {
    if (fail.reads) throw new Error('the settings are unreadable');
    return file(...args);
  }) as typeof file;
  // A damaged Warden state file: the kernel's state port answers its damage sentence for that one file.
  const stateRead = fake.kernel.state.read.bind(fake.kernel.state);
  fake.kernel.state.read = (async (...args: Parameters<typeof stateRead>) => {
    if (fail.damaged && args[0] === WARDEN_STATE)
      return { ok: false, error: { sentence: 'The Warden state file is damaged.' } };
    if (hold.reads !== undefined && args[0] === WARDEN_STATE) await hold.reads;
    return await stateRead(...args);
  }) as typeof stateRead;
  // A state file that refuses a write: the kernel's state port answers its refusal sentence for that one file.
  const stateUpdate = fake.kernel.state.update.bind(fake.kernel.state);
  fake.kernel.state.update = (async (...args: Parameters<typeof stateUpdate>) => {
    if (fail.writes && args[0] === WARDEN_STATE)
      return { ok: false, error: { sentence: 'The Warden state file refused a write.' } };
    return await stateUpdate(...args);
  }) as typeof stateUpdate;
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  const keys = async (): Promise<string[]> => (await daemonNotices(asks)).map(each => each.key);
  const run = async (ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed < ms; elapsed += 15_000) {
      await fake.clock.advance(15_000);
      await settle();
    }
  };
  return { ...fake, subsystem, asks, fail, timers, settle, keys, run, hold, loopState };
}

describe('a silent or failing sweep, through the wiring', () => {
  it('should raise ONE silent notice, and no other ask, when the sweep timer is cancelled', async () => {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.settle();
    // The boot sweep ran and a sweep every minute follows; cancel the timer that makes them (not the 15 s watch ticks).
    const sweepTimers = w.timers.filter(timer => timer.everyMs === 60_000);
    should(sweepTimers.length).be.above(0);
    for (const timer of sweepTimers) timer.cancel();
    await w.run(2 * 60_000);
    should(await w.keys()).eql([]);
    await w.run(90_000);
    should(await w.keys()).eql([SWEEP_SILENT_REF]);
    should((await w.subsystem.selfWatch()).state).equal('silent');
    should((await w.subsystem.status()).selfWatch?.state).equal('silent');
    // One owner status answer carries both what is behind (MCP) and Warden's own sweep health.
    should((await w.subsystem.status()).mcpOutdated).eql([]);
    should(selfWatchFinding(await w.subsystem.selfWatch())?.state).equal('fail');
    await w.run(10 * 60_000);
    should(await w.keys()).eql([SWEEP_SILENT_REF]);
    // A sweep that completes closes it.
    await w.subsystem.run(false);
    await w.run(30_000);
    should(await w.keys()).eql([]);
    should((await w.subsystem.selfWatch()).state).equal('ok');
    disarm();
  });

  it('should raise ONE silent notice when the arm itself rejected (the settings could not be read), counted from the arm', async () => {
    const w = world();
    w.fail.reads = true;
    const disarm = w.subsystem.arm();
    await w.settle();
    await w.run(16 * 60_000);
    should(await w.keys()).eql([]);
    await w.run(2 * 60_000);
    should(await w.keys()).eql([SWEEP_SILENT_REF]);
    disarm();
  });

  it('should raise nothing for a sweep that keeps going on time, and no row of trouble in the status', async () => {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.run(10 * 60_000);
    should(await w.keys()).eql([]);
    const status = await w.subsystem.status();
    should(status.selfWatch).eql({ state: 'ok' });
    disarm();
  });

  it('should raise ONE failing notice once three sweeps in a row failed, and close on a good one', async () => {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.settle();
    w.fail.reads = true;
    await w.run(4 * 60_000);
    should(await w.keys()).eql([SWEEP_FAILING_REF]);
    w.fail.reads = false;
    await w.run(2 * 60_000);
    should(await w.keys()).eql([]);
    disarm();
  });

  it('should say the daemon is late, and raise nothing, while its loop is blocked', async () => {
    let blocked = 0;
    const w = world({ blocked: () => blocked });
    const disarm = w.subsystem.arm();
    await w.settle();
    for (const timer of w.timers.filter(each => each.everyMs === 60_000)) timer.cancel();
    for (let elapsed = 0; elapsed < 6 * 60_000; elapsed += 15_000) {
      blocked += 30_000;
      await w.run(15_000);
    }
    should(await w.keys()).eql([]);
    should((await w.subsystem.selfWatch()).state).equal('overloaded');
    disarm();
  });

  it('should still raise the failing notice, and the doctor still say so, when the Warden state file is damaged', async () => {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.settle();
    w.fail.damaged = true;
    await w.run(4 * 60_000);
    should(await w.keys()).eql([SWEEP_FAILING_REF]);
    await w.run(5 * 60_000);
    should(await w.keys()).eql([SWEEP_FAILING_REF]);
    should((await w.subsystem.selfWatch()).state).equal('failing');
    // The doctor reads the same watch, and says the sweeps fail. (The status route itself reads the damaged file in the base, and is not
    // this watch's to change.)
    should(selfWatchFinding(await w.subsystem.selfWatch())?.state).equal('fail');
    // Healed: a good sweep closes it.
    w.fail.damaged = false;
    await w.run(2 * 60_000);
    should(await w.keys()).eql([]);
    disarm();
  });

  it('should raise the next silent notice even when forgetting the last one failed (a stale listed member must not hide it)', async () => {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.settle();
    for (const timer of w.timers.filter(each => each.everyMs === 60_000)) timer.cancel();
    await w.run(4 * 60_000);
    should(await w.keys()).eql([SWEEP_SILENT_REF]);
    // A sweep completes while the state file refuses writes: the notice closes, but the durable forget of its members fails.
    await w.subsystem.run(false);
    w.fail.writes = true;
    await w.run(30_000);
    w.fail.writes = false;
    await w.run(15_000);
    should(await w.keys()).eql([]);
    // Silent again: the record of the first episode is still on disk, and it must not hide this one.
    await w.run(4 * 60_000);
    should(await w.keys()).eql([SWEEP_SILENT_REF]);
    disarm();
  });

  /** The sweep timer is dead, and the raise is held at its first read until the look has given up on it (5 s). */
  async function heldRaise() {
    const w = world();
    const disarm = w.subsystem.arm();
    await w.settle();
    for (const timer of w.timers.filter(each => each.everyMs === 60_000)) timer.cancel();
    await w.run(3 * 60_000);
    let release!: () => void;
    w.hold.reads = new Promise<void>(resolve => {
      release = resolve;
    });
    await w.run(90_000);
    should(await w.keys()).eql([]);
    return {
      w,
      disarm,
      release: () => {
        w.hold.reads = undefined;
        release();
      },
    };
  }

  it('should leave no silent notice open when a timed-out raise lands after the watch was disarmed (r3)', async () => {
    const { w, disarm, release } = await heldRaise();
    disarm();
    release();
    await w.settle();
    should(await w.keys()).eql([]);
  });

  it('should leave no silent notice open when a timed-out raise lands while the daemon is late (r3)', async () => {
    const { w, disarm, release } = await heldRaise();
    w.loopState.delay = true;
    w.loopState.blocked += 30_000;
    await w.run(15_000);
    should((await w.subsystem.selfWatch()).state).equal('overloaded');
    release();
    await w.settle();
    should(await w.keys()).eql([]);
    should((await w.subsystem.selfWatch()).state).equal('overloaded');
    disarm();
  });
});

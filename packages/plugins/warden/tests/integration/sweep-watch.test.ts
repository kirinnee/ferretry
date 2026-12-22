import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { SWEEP_STUCK_REF } from '../../daemon/lib/sweep-watch.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The sweep watch through the real subsystem: the first fleet read of a sweep never answers, while a person (or the app) reads the
 * status every 15 seconds. Those reads are not the sweep: they must not hide the hang.
 */

function world() {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-20T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: 'auto', state: 'working' });
  const conversation = fakeConversation();
  const { asks } = wardenAsks();
  const hang = { next: false };
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], { samples: {} }),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const list = ferrets.list.bind(ferrets);
  ferrets.list = (async (...args: Parameters<typeof list>) => {
    if (hang.next) {
      hang.next = false;
      return await new Promise<never>(() => undefined);
    }
    return await list(...args);
  }) as typeof ferrets.list;
  const disarm = subsystem.arm();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return { ...fake, subsystem, asks, hang, disarm, settle };
}

describe('a hung sweep, through the wiring', () => {
  it('should raise ONE notice at five minutes although the status is read every 15 seconds', async () => {
    const w = world();
    w.hang.next = true;
    void w.subsystem.run(false).catch(() => undefined);
    await w.settle();
    for (let elapsed = 0; elapsed < 4 * 60_000; elapsed += 15_000) {
      await w.clock.advance(15_000);
      await w.subsystem.status();
      await w.settle();
    }
    should(await daemonNotices(w.asks)).have.length(0);
    for (let elapsed = 0; elapsed < 90_000; elapsed += 15_000) {
      await w.clock.advance(15_000);
      await w.subsystem.status();
      await w.settle();
    }
    const notices = await daemonNotices(w.asks);
    // ONE notice for the hang, keyed by its episode under the ref (Asks' raise-once): the ref, the run's start, the sweeps completed.
    should(notices).have.length(1);
    should(notices[0]?.key).match(new RegExp(`^${SWEEP_STUCK_REF}:\\d+\\.0$`, 'u'));
    w.disarm();
  });

  it('should raise nothing while a sweep that answers keeps going, and nothing for a status read alone', async () => {
    const w = world();
    for (let elapsed = 0; elapsed < 8 * 60_000; elapsed += 15_000) {
      await w.clock.advance(15_000);
      await w.subsystem.status();
      await w.settle();
    }
    should(await daemonNotices(w.asks)).have.length(0);
    w.disarm();
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The busy-computer wait on the Warden's status, through the real subsystem: while the load hold stands the status says so, with
 * its reason and since when; a daemon that came into a busy computer says no hour; it goes by itself when the hold ends; and it
 * raises nothing (no item, no push).
 */

const START = '2026-12-22T08:00:00.000Z';
const calm: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const busy: MachineHold = { shedOptional: true, holdStarts: true, reason: 'load' };

function world(hold: MachineHold = calm) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: START });
  const guard = { hold, strain: {} as MachineStrain };
  Object.assign(fake.kernel, { loop: { machineHold: () => guard.hold, machineStrain: () => guard.strain } });
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets: new FakeFerrets(),
    conversation: fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never }),
    asks,
    usage: () => undefined,
    board: () => undefined as never,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], {}),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const disarm = subsystem.arm();
  return {
    guard,
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 30_000) {
        await fake.clock.advance(30_000);
        for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    wait: async () => (await subsystem.status()).loadWait,
    items: async () => await daemonNotices(asks),
    stop: () => disarm(),
    nowIso: () => new Date(fake.clock.nowMs()).toISOString(),
  };
}

describe('the busy-computer wait on the status', () => {
  it('says nothing while the computer is calm', async () => {
    const w = world();
    await w.pass(120);
    should(await w.wait()).equal(undefined);
    w.stop();
  });

  it('says that it waits, why and since when, once a calm computer turns busy; and goes by itself', async () => {
    const w = world();
    await w.pass(90);
    w.guard.hold = busy;
    w.guard.strain = { load: 3.1 };
    await w.pass(60);
    const wait = await w.wait();
    should(wait?.reason).equal('load');
    should(typeof wait?.since).equal('string');
    const since = Date.parse(wait?.since ?? '');
    should(since).be.within(Date.parse(START) + 90_000, Date.parse(START) + 180_000);
    await w.pass(900);
    should((await w.wait())?.since).equal(wait?.since);
    w.guard.hold = calm;
    w.guard.strain = {};
    await w.pass(60);
    should(await w.wait()).equal(undefined);
    w.stop();
  });

  it('says only the processor when the hold carries cpuOnly, and drops it when memory or disk strain too', async () => {
    const w = world();
    await w.pass(60);
    w.guard.hold = { ...busy, cpuOnly: true };
    w.guard.strain = { load: 3.1 };
    await w.pass(60);
    should((await w.wait())?.cpuOnly).equal(true);
    w.guard.hold = busy;
    await w.pass(60);
    should((await w.wait())?.cpuOnly).equal(undefined);
    w.stop();
  });

  it('names a pressure stall as the reason when the load average is not over its line', async () => {
    const w = world();
    await w.pass(60);
    w.guard.hold = busy;
    w.guard.strain = {};
    await w.pass(60);
    should((await w.wait())?.reason).equal('stall');
    w.stop();
  });

  it('says no hour when the daemon came into a busy computer: it does not know when it began', async () => {
    const w = world(busy);
    w.guard.strain = { load: 3.1 };
    await w.pass(120);
    const wait = await w.wait();
    should(wait?.reason).equal('load');
    should(wait && 'since' in wait).equal(false);
    w.stop();
  });

  it('is only for the load hold: a full disk or low memory has its own notice and says nothing here', async () => {
    const w = world();
    await w.pass(60);
    w.guard.hold = { shedOptional: true, holdStarts: true, reason: 'disk' };
    w.guard.strain = { disk: 0.03 };
    await w.pass(60);
    should(await w.wait()).equal(undefined);
    w.stop();
  });

  it('raises nothing: no item for a busy computer however long it lasts', async () => {
    const w = world();
    await w.pass(60);
    const before = (await w.items()).map(item => item.key);
    w.guard.hold = busy;
    w.guard.strain = { load: 3.1 };
    await w.pass(1800);
    should((await w.items()).map(item => item.key)).eql(before);
    w.stop();
  });
});

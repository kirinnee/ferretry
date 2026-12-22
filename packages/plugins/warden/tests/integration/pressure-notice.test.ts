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
 * The machine pressure notice through the real subsystem: the 30-second look reads the load guard's hold and strain,
 * a spike says nothing, pressure that lasts is ONE item (across a restart too), worse is the same item, and it closes
 * when the pressure ends. A Warden that is off says nothing.
 */

const START = '2026-12-22T08:00:00.000Z';
const held: MachineHold = { shedOptional: true, holdStarts: true, reason: 'disk' };
const healthy: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };

function world(enabled = true) {
  const fake = fakeKernel({ config: wardenConfig({ enabled }), start: START });
  const guard = { hold: healthy, strain: {} as MachineStrain };
  Object.assign(fake.kernel, { loop: { machineHold: () => guard.hold, machineStrain: () => guard.strain } });
  const { asks } = wardenAsks();
  let disarm: (() => void) | undefined;
  const boot = () => {
    disarm = createWardenSubsystem({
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
    }).arm();
  };
  boot();
  return {
    guard,
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 30_000) {
        await fake.clock.advance(30_000);
        for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    restart: () => {
      disarm?.();
      boot();
    },
    stop: () => disarm?.(),
    items: async () => (await daemonNotices(asks)).filter(notice => notice.key.startsWith('warden:pressure:')),
  };
}

describe('machine pressure', () => {
  it('should say nothing about a spike', async () => {
    const w = world();
    w.guard.hold = held;
    w.guard.strain = { disk: 0.03 };
    await w.pass(120);
    w.guard.hold = healthy;
    w.guard.strain = {};
    await w.pass(600);
    should(await w.items()).eql([]);
    w.stop();
  });

  it('should raise ONE item for pressure that lasts, keep it across a restart, re-word it, and close it at the end', async () => {
    const w = world();
    w.guard.hold = held;
    w.guard.strain = { disk: 0.04 };
    await w.pass(600);
    const [one, ...rest] = await w.items();
    should(rest).eql([]);
    should(one?.title).equal('The disk is nearly full');
    w.restart();
    await w.pass(600);
    should(await w.items()).have.length(1);
    w.guard.strain = { disk: 0.01 };
    await w.pass(120);
    const [again, ...more] = await w.items();
    should(more).eql([]);
    should(again?.id).equal(one?.id);
    w.guard.hold = healthy;
    w.guard.strain = {};
    await w.pass(300);
    should(await w.items()).eql([]);
    w.stop();
  });

  it('should say nothing while the Warden is off', async () => {
    const w = world(false);
    w.guard.hold = held;
    w.guard.strain = { disk: 0.01 };
    await w.pass(900);
    should(await w.items()).eql([]);
    w.stop();
  });

  it('should say nothing on a host whose loop reports no strain', async () => {
    const w = world();
    Object.assign(w.guard, { strain: undefined });
    await w.pass(900);
    should(await w.items()).eql([]);
    w.stop();
  });
});

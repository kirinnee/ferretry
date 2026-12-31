import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The line of starts through the real subsystem and its 30-second look: a full computer is ONE notice with the number of ferrets that
 * wait, and room in which none of them starts is ONE notice as well. Both go away by themselves.
 */

const full: MachineHold = { shedOptional: true, holdStarts: true, reason: 'memory' };
const room: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };

function world() {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-22T08:00:00.000Z' });
  const machine = { hold: room, strain: {} as MachineStrain };
  Object.assign(fake.kernel, { loop: { machineHold: () => machine.hold, machineStrain: () => machine.strain } });
  const { asks } = wardenAsks();
  const ferrets = new FakeFerrets();
  const now = () => new Date(fake.clock.nowMs()).toISOString() as never;
  const wait = (...ids: string[]) => {
    for (const id of ids)
      ferrets.add({
        id: ferretId(id),
        state: 'starting',
        stateAt: now(),
        waiting: { since: now(), condition: 'waits for memory, 1 ahead of it, starts by itself' },
      });
  };
  const boot = () =>
    createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => false }) as never,
      ferrets,
      conversation: fakeConversation({ now }),
      asks,
      usage: () => undefined,
      board: () => undefined as never,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    }).arm();
  let disarm = boot();
  return {
    asks,
    machine,
    wait,
    start: (id: string) => ferrets.add({ id: ferretId(id), state: 'working', stateAt: now() }),
    pass: async (minutes: number): Promise<void> => {
      for (let look = 0; look < minutes * 2; look += 1) {
        await fake.clock.advance(30_000);
        for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    restart: () => {
      disarm();
      disarm = boot();
    },
    stop: () => disarm(),
    items: async () =>
      (await daemonNotices(asks)).filter(({ key }) => /^warden:(pressure:|start-line)/u.test(key)),
  };
}

describe('the line of starts and the owner', () => {
  it('should say how many wait in the one notice of a full computer, for an hour and over a restart', async () => {
    const w = world();
    w.wait('one', 'two', 'three');
    w.machine.hold = full;
    w.machine.strain = { memory: 0.04 };
    await w.pass(30);
    w.restart();
    await w.pass(30);
    const [notice, ...more] = await w.items();
    should(more).eql([]);
    should(JSON.stringify(await w.asks.show(notice?.id as never))).containEql('3 wait');
    w.machine.hold = room;
    w.machine.strain = {};
    for (const id of ['one', 'two', 'three']) w.start(id);
    await w.pass(5);
    should(await w.items()).eql([]);
    w.stop();
  });

  it('should say once that nobody starts although there is room, and take it back when one does', async () => {
    const w = world();
    w.wait('one', 'two');
    await w.pass(9);
    should(await w.items()).eql([]);
    await w.pass(20);
    w.restart();
    await w.pass(20);
    const [notice, ...more] = await w.items();
    should(more).eql([]);
    should(notice?.title).equal('Ferrets that wait to start do not start');
    w.start('one');
    await w.pass(2);
    should(await w.items()).eql([]);
    w.stop();
  });
});

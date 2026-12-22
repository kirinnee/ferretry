import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * Warden tells Usage's steady-read job which logins are busy on its OWN tick (piece 13): a ferret that starts working
 * puts its login on the 15 s cadence with no move and no read of the fleet's facts, and one that stops puts it back.
 */

const TICK = 15_000;

function world(options: { readonly usage?: 'ok' | 'none' | 'down' } = {}) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-22T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('worker'), mode: 'auto', state: 'idle', runtime: 'alpha' });
  ferrets.add({ id: ferretId('other'), mode: 'auto', state: 'idle', runtime: 'beta' });
  const told: { logins: readonly string[]; busy: readonly string[] }[] = [];
  const usage = {
    headroomPercent: async () => undefined,
    ...(options.usage === 'none'
      ? {}
      : {
          readings: async (request: { logins: readonly string[]; busy: readonly string[] }) => {
            if (options.usage === 'down') throw new Error('usage is down');
            told.push(request);
            return [];
          },
        }),
  };
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => undefined,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => usage as never,
    board: () => undefined,
    terminals: () => undefined,
    runtimes: () =>
      ({
        catalog: async () => [
          { name: 'alpha', credential: { id: 'alpha-login' } },
          { name: 'beta', credential: { id: 'beta-login' } },
        ],
      }) as never,
    logins: () => ({ list: async () => ({ logins: [{ id: 'alpha-login' }, { id: 'beta-login' }] }) }) as never,
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ferrets,
    told,
    subsystem,
    arm: () => subsystem.arm(),
    settle,
    pass: async (ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
  };
}

describe('the busy set on its own tick', () => {
  it('should name no login busy at startup, then the working ferret’s login on the next tick, then none again', async () => {
    // Arrange
    const w = world();
    const disarm = w.arm();
    await w.settle();

    // Act
    const atStart = w.told.length;
    w.ferrets.setState(ferretId('worker'), 'working');
    await w.pass(TICK);
    const whileWorking = w.told.at(-1);
    w.ferrets.setState(ferretId('worker'), 'idle');
    await w.pass(TICK);
    const afterIt = w.told.at(-1);
    disarm();

    // Assert
    should(atStart).equal(1);
    should(w.told[0]).deepEqual({ logins: ['alpha-login', 'beta-login'], busy: [] });
    should(whileWorking).deepEqual({ logins: ['alpha-login', 'beta-login'], busy: ['alpha-login'] });
    should(afterIt).deepEqual({ logins: ['alpha-login', 'beta-login'], busy: [] });
  });

  it('should tell Usage once per tick, and stop telling it once stopped', async () => {
    // Arrange
    const w = world();
    const disarm = w.arm();
    await w.settle();

    // Act
    await w.pass(3 * TICK);
    const before = w.told.length;
    disarm();
    await w.pass(3 * TICK);

    // Assert
    should(before).equal(4);
    should(w.told.length).equal(before);
  });

  it('should be quiet and keep ticking when Usage has no steady reads or fails', async () => {
    // Arrange
    const none = world({ usage: 'none' });
    const down = world({ usage: 'down' });
    const stops = [none.arm(), down.arm()];
    await none.settle();
    await down.settle();

    // Act
    await none.pass(2 * TICK);
    await down.pass(2 * TICK);
    for (const stop of stops) stop();

    // Assert
    should([none.told.length, down.told.length]).deepEqual([0, 0]);
  });
});

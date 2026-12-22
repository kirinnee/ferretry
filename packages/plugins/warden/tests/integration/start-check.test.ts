import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The started check through the real subsystem, the real lead teller and the real sweep on a fake clock: the message is written
 * when the check looks and delivered LATER (the next sweep, or a retry after the lead's screen was released), so a ferret that
 * became ready in between must be dropped at delivery, and the lead told nothing false.
 */

const MIN = 60_000;
const START = '2026-12-22T08:00:00.000Z';
const SLOW_SINCE = new Date(Date.parse(START) - 6 * MIN).toISOString();

function world(options: { held?: boolean } = {}) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('worker'),
    mode: 'auto',
    state: 'starting',
    stateAt: SLOW_SINCE as never,
    parent: ferretId('boss'),
  });
  ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
  ferrets.setPrompt(ferretId('worker'), { turnState: 'working' });
  const conversation = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  const { asks } = wardenAsks();
  let held = options.held === true;
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => held }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], {}),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const disarm = subsystem.arm();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 30_000) {
        await fake.clock.advance(30_000);
        await settle();
      }
    },
    /** The ferret becomes ready: nothing about a slow start is true any more. */
    ready: () => ferrets.setState(ferretId('worker'), 'working'),
    release: () => {
      held = false;
    },
    /** One sweep, as the timer would run it; it drains the lead teller's outbox when it is done. */
    sweep: async (): Promise<void> => {
      await subsystem.run(false);
      await settle();
    },
    stop: () => disarm(),
    debug: async () =>
      JSON.stringify({
        logged: [...new Set(fake.logged)],
        boss: (await conversation.sends(ferretId('boss'))).sends.map(send => send.message.slice(0, 80)),
      }),
    notices: async () =>
      (await (await conversation.sends(ferretId('boss'))).sends)
        .map(send => send.message)
        .filter(text => text.includes('has been starting for')),
    owner: async () => (await daemonNotices(asks)).filter(notice => notice.key.includes('slow_start')),
  };
}

describe('a ferret that has been starting too long', () => {
  it('should tell its lead once, and never the owner, while it is still starting at delivery', async () => {
    // Arrange
    const w = world();

    // Act
    await w.pass(10 * 60);
    await w.sweep();

    // Assert
    const told = await w.notices();
    should(told.length === 1 ? 1 : await w.debug()).equal(1);
    should(told[0]).containEql('has been starting for 7 min and has not become ready');
    should(await w.owner()).eql([]);
    w.stop();
  });

  it('should tell its lead nothing when it became ready between the look and the sweep that delivers', async () => {
    // Arrange
    const w = world();
    await w.pass(60);

    // Act
    w.ready();
    await w.pass(60);
    await w.sweep();

    // Assert
    should(await w.notices()).eql([]);
    should(await w.owner()).eql([]);
    w.stop();
  });

  it('should tell its lead nothing, even once the lead screen is released, when it became ready while that screen was held', async () => {
    // Arrange
    const w = world({ held: true });
    await w.pass(60);
    w.ready();
    // The lead's screen is held: each sweep tries, is refused and retries five minutes later, as the teller paces it.
    for (let sweeps = 0; sweeps < 4; sweeps += 1) {
      await w.sweep();
      await w.pass(6 * 60);
    }

    // Act
    w.release();
    await w.sweep();

    // Assert
    should(await w.notices()).eql([]);
    should(await w.owner()).eql([]);
    w.stop();
  });

  it('should tell its lead once the lead screen is released when the ferret is still starting then', async () => {
    // Arrange
    const w = world({ held: true });
    for (let sweeps = 0; sweeps < 4; sweeps += 1) {
      await w.sweep();
      await w.pass(6 * 60);
    }
    should(await w.notices()).eql([]);

    // Act
    w.release();
    await w.sweep();

    // Assert
    should(await w.notices()).have.length(1);
    w.stop();
  });
});

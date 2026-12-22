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
  const cfg = wardenConfig({ enabled: true });
  const fake = fakeKernel({ config: cfg, start: START });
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
    off: () => cfg.set({ enabled: false }),
    stop: () => disarm(),
    notices: async () =>
      (await (await conversation.sends(ferretId('boss'))).sends)
        .map(send => send.message)
        .filter(text => text.includes('had been starting for')),
    owner: async () => (await daemonNotices(asks)).filter(notice => notice.key.includes('slow_start')),
  };
}

for (const off of [false, true])
  it(`Warden off=${off} when the lead screen is released`, async () => {
    const w = world({ held: true });
    for (let i = 0; i < 2; i += 1) {
      await w.sweep();
      await w.pass(6 * 60);
    }
    should(await w.notices()).eql([]);
    if (off) w.off();
    w.release();
    await w.sweep();
    await w.pass(6 * 60);
    const n = (await w.notices()).length;
    w.stop();
    should(n).equal(off ? 0 : 1);
  });

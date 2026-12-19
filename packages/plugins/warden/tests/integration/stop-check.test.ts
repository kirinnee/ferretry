import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { STOP_CHECK_GRACE_MS, STOP_CHECK_REASON } from '../../daemon/lib/index.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The stop check through the real subsystem: a lead and its two helpers are stopped; one helper ignores its stop. A while
 * later the Warden stops that one again, as the Warden, and no other.
 */

const TICK = 5_000;

function world(options: { readonly config?: unknown; readonly held?: boolean; readonly alwaysIgnores?: boolean } = {}) {
  const fake = fakeKernel({
    config: wardenConfig(options.config ?? { enabled: true }),
    start: '2026-12-19T18:00:00.000Z',
  });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  for (const id of ['good', 'stubborn'])
    ferrets.add({ id: ferretId(id), mode: 'auto', state: 'working', parent: ferretId('boss') });
  for (const id of ['boss', 'good', 'stubborn']) ferrets.setPrompt(ferretId(id), { turnState: 'working' });
  // The harness of `stubborn` ignores its first stop (or every one): the call returns and the ferret stays live.
  const stop = ferrets.stop.bind(ferrets);
  let ignored = 0;
  ferrets.stop = async (ferret, how = 'polite', reason) => {
    if (ferret === ferretId('stubborn') && (options.alwaysIgnores === true || ignored++ === 0)) {
      ferrets.stops.push({ ferret, how, ...(reason === undefined ? {} : { reason }) });
      return;
    }
    await stop(ferret, how, reason);
  };
  const conversation = fakeConversation();
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: (ferret: string) => (options.held ?? false) && ferret === 'stubborn' }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
  });
  const disarm = subsystem.arm();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ferrets,
    disarm,
    /** What Ferrets does for a lead's stop: `ferret.stopping` for each, then the stop of each (the Warden hears the hook). */
    stopAll: async (...ids: readonly string[]): Promise<void> => {
      for (const id of ids) subsystem.stopping(id);
      for (const id of ids) await ferrets.stop(ferretId(id), 'polite', 'stopped by owner');
    },
    pass: async (ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    launch: (id: string) => subsystem.launched(id),
    /** A sweep, which drains the outbox the stop check recorded the lead's notice in. */
    sweep: async (): Promise<void> => {
      await subsystem.run(false);
      await settle();
    },
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
  };
}

const stopsOf = (w: ReturnType<typeof world>, ferret: string) =>
  w.ferrets.stops.filter(stop => stop.ferret === ferretId(ferret));

describe('a child that ignores its stop', () => {
  it('should be stopped by the check as the Warden, once, and no other ferret touched', async () => {
    // Arrange
    const w = world();
    await w.stopAll('boss', 'good', 'stubborn');
    should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('working');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);

    // Assert
    should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('stopped');
    should(stopsOf(w, 'stubborn').map(stop => stop.reason)).eql(['stopped by owner', STOP_CHECK_REASON]);
    should(stopsOf(w, 'boss')).have.length(1);
    should(stopsOf(w, 'good')).have.length(1);
    should((await w.typedTo('boss')).filter(text => text.includes('still running'))).have.length(0);
    w.disarm();
  });

  it('should be left alone, and its lead told once, while a person holds it', async () => {
    // Arrange
    const w = world({ held: true });
    await w.stopAll('stubborn');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 10 * TICK);
    await w.sweep();

    // Assert
    should(stopsOf(w, 'stubborn')).have.length(1);
    should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('working');
    const told = (await w.typedTo('boss')).filter(text =>
      text.includes('is still running. The Warden did not stop it again'),
    );
    should(told).have.length(1);
    w.disarm();
  });

  it('should be left alone when the owner does not let the Warden stop alone', async () => {
    // Arrange
    const w = world({ config: { enabled: true, mayActAlone: { kill: false } } });
    await w.stopAll('stubborn');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 10 * TICK);

    // Assert
    should(stopsOf(w, 'stubborn')).have.length(1);
    w.disarm();
  });

  it('should be left alone once it launched again after its stop', async () => {
    // Arrange
    const w = world();
    await w.stopAll('stubborn');
    w.launch('stubborn');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 10 * TICK);

    // Assert
    should(stopsOf(w, 'stubborn')).have.length(1);
    w.disarm();
  });

  it('should get exactly one more stop when it ignores that too, and its lead hears of it once', async () => {
    // Arrange
    const w = world({ alwaysIgnores: true });
    await w.stopAll('stubborn');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS * 6);

    // Assert
    should(stopsOf(w, 'stubborn').map(stop => stop.reason)).eql(['stopped by owner', STOP_CHECK_REASON]);
    const told = (await w.typedTo('boss')).filter(text => text.includes('second stop did not end it'));
    should(told).have.length(1);
    w.disarm();
  });
});

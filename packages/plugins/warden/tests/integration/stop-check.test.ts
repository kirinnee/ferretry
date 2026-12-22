import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { STOP_CHECK_GRACE_MS, STOP_CHECK_REASON } from '../../daemon/lib/index.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The stop check through the real subsystem: a lead and its two helpers are stopped; one helper's stop is REJECTED by
 * Ferrets (its harness failed, nothing was killed) and the registry leaves it live. A while later the Warden stops that one
 * again, as the Warden, and no other. A stop that reports success while its pane survives is only DETECTED: the lead is told, nothing is ended.
 */

const TICK = 5_000;

type Surfaces =
  | 'clear'
  | 'viewed'
  | 'page'
  | 'terminals-fail'
  | 'terminals-swallowed'
  | 'console-open'
  | 'console-unreadable'
  | 'browsers-fail';

function world(
  options: {
    readonly config?: unknown;
    readonly held?: boolean;
    readonly surfaces?: Surfaces;
    readonly failures?: number;
  } = {},
) {
  const config = wardenConfig(options.config ?? { enabled: true });
  const fake = fakeKernel({ config, start: '2026-12-19T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  for (const id of ['good', 'stubborn'])
    ferrets.add({ id: ferretId(id), mode: 'auto', state: 'working', parent: ferretId('boss') });
  for (const id of ['boss', 'good', 'stubborn']) ferrets.setPrompt(ferretId(id), { turnState: 'working' });
  // The harness of `stubborn` fails its first stop (or every one): Ferrets rejects it and the ferret stays live.
  ferrets.failStops(ferretId('stubborn'), options.failures ?? 1);
  const conversation = fakeConversation();
  const { asks } = wardenAsks();
  const surfaces = options.surfaces ?? 'clear';
  const view = {
    id: '0123456789ab',
    sessionId: 'stubborn',
    title: 'shell',
    state: 'running' as const,
    cols: 80,
    rows: 24,
    viewers: 1,
    createdAt: '2026-12-19T17:00:00.000Z' as never,
    lastActivityAt: '2026-12-19T17:00:00.000Z' as never,
  };
  const plain = fakeTerminals(surfaces === 'viewed' || surfaces === 'terminals-swallowed' ? [view] : [], {
    watchers:
      surfaces === 'console-open'
        ? { stubborn: { kind: 'read', watchers: 1 } }
        : surfaces === 'console-unreadable'
          ? { stubborn: { kind: 'unreadable', reason: 'tmux did not answer' } }
          : {},
  });
  const terminals =
    surfaces === 'terminals-fail'
      ? { ...plain, of: async () => Promise.reject(new Error('unreadable')) }
      : // What the real Terminals does with a list it could not read: an empty one, while its own count still has the terminal.
        surfaces === 'terminals-swallowed'
        ? { ...plain, of: async () => [] }
        : plain;
  const browsers =
    surfaces === 'page'
      ? { pagesOf: async () => [{ id: 'p1' }] }
      : surfaces === 'browsers-fail'
        ? { pagesOf: async () => Promise.reject(new Error('unreadable')) }
        : { pagesOf: async () => [] };
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: (ferret: string) => (options.held ?? false) && ferret === 'stubborn' }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    terminals: () => terminals,
    browsers: () => browsers as never,
  });
  const disarm = subsystem.arm();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  /** What Ferrets does for one ferret's stop: `ferret.stop_intent` first (before anything can fail), then the stop. */
  const stopOne = async (id: string, intent: 'stop' | 'replace' = 'stop'): Promise<void> => {
    subsystem.stopping(id, intent, ferrets.launchOf(ferretId(id)));
    await ferrets.stop(ferretId(id), 'polite', 'stopped by owner').catch(() => undefined);
  };
  return {
    ferrets,
    disarm,
    /** The owner edits warden.yaml while the daemon runs. */
    setConfig: (value: unknown): void => config.set(value),
    /** A lead's stop: `ferret.stop_intent` for each, then the stop of each (the Warden hears the hook). A rejected one is the caller's to see. */
    stopAll: async (...ids: readonly string[]): Promise<void> => {
      for (const id of ids) await stopOne(id);
    },
    /** A move or restart's release of a live pane: said as `replace`; here it fails and the old ferret stays live. */
    failedRelease: (id: string): void => subsystem.stopping(id, 'replace', ferrets.launchOf(ferretId(id))),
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
    const w = world({ failures: 99 });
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

describe('a survivor somebody is looking at', () => {
  for (const surfaces of [
    'viewed',
    'page',
    'terminals-fail',
    'terminals-swallowed',
    'console-open',
    'console-unreadable',
    'browsers-fail',
  ] as const) {
    it(`should not be stopped while its surfaces read ${surfaces}`, async () => {
      // Arrange — the survivor's terminal has a viewer, holds a page that may be handed over, or a surface cannot be read.
      const w = world({ surfaces });
      await w.stopAll('stubborn');

      // Act
      await w.pass(STOP_CHECK_GRACE_MS + 10 * TICK);

      // Assert
      should(stopsOf(w, 'stubborn')).have.length(1);
      should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('working');
      w.disarm();
    });
  }
});

describe('a move or restart whose release fails', () => {
  it('should leave the old ferret alone: no stop check, no stop', async () => {
    // Arrange — Ferrets said `ferret.stop_intent` for the release, the release failed, no new launch was announced.
    const w = world();
    w.failedRelease('stubborn');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS * 3);

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('working');
    w.disarm();
  });
});

describe('a ferret that was relaunched', () => {
  it('should never be stopped when the relaunch completed before the retry, though no launch was heard', async () => {
    // Arrange — the first stop was rejected; a queued relaunch then completed, a NEW launch live in the same ferret.
    const w = world();
    await w.stopAll('stubborn');
    w.ferrets.relaunch(ferretId('stubborn'));

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 10 * TICK);

    // Assert
    should(stopsOf(w, 'stubborn')).have.length(1);
    should((await w.ferrets.get(ferretId('stubborn')))?.state).equal('working');
    w.disarm();
  });

  it('should be stopped on its own grace when the owner stops the survivor again', async () => {
    // Arrange
    const w = world({ failures: 2 });
    await w.stopAll('stubborn');
    await w.pass(STOP_CHECK_GRACE_MS - 2 * TICK);
    await w.stopAll('stubborn');

    // Act — the first grace has run out, the second has not: nothing yet.
    await w.pass(3 * TICK);
    should(stopsOf(w, 'stubborn')).have.length(2);
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);

    // Assert — one check of the newer stop, as the Warden.
    should(stopsOf(w, 'stubborn').map(stop => stop.reason)).eql([
      'stopped by owner',
      'stopped by owner',
      STOP_CHECK_REASON,
    ]);
    w.disarm();
  });
});

describe('a stop that finished while its pane lives on', () => {
  const stillRunning = async (w: ReturnType<typeof world>) =>
    (await w.typedTo('boss')).filter(text => text.includes('was still running when the Warden looked'));

  it('should tell its lead once, and end nothing: the Warden only looks', async () => {
    // Arrange — `good`'s stop reported success, but its pane is still there.
    const w = world();
    await w.stopAll('good');
    w.ferrets.leavePane(ferretId('good'));

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    await w.sweep();
    await w.pass(STOP_CHECK_GRACE_MS * 2);
    await w.sweep();

    // Assert
    should(await stillRunning(w)).have.length(1);
    should(stopsOf(w, 'good')).have.length(1);
    should(w.ferrets.paneLooks.filter(look => look.ferret === ferretId('good'))).have.length(1);
    w.disarm();
  });

  it('should tell nobody when the pane is gone, or when that could not be proved', async () => {
    // Arrange
    const w = world();
    await w.stopAll('good', 'boss');
    w.ferrets.leavePane(ferretId('good'), 'unknown');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    await w.sweep();

    // Assert
    should(await stillRunning(w)).have.length(0);
    should(w.ferrets.paneLooks.length).be.aboveOrEqual(2);
    w.disarm();
  });

  it('should still tell the lead when the owner does not let the Warden stop alone, but not when the Warden is off', async () => {
    // Arrange
    const kill = world({ config: { enabled: true, mayActAlone: { kill: false } } });
    await kill.stopAll('good');
    kill.ferrets.leavePane(ferretId('good'));
    const off = world({ config: { enabled: false } });
    await off.stopAll('good');
    off.ferrets.leavePane(ferretId('good'));

    // Act
    await kill.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    await kill.sweep();
    await off.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    await off.sweep();

    // Assert
    should(await stillRunning(kill)).have.length(1);
    should(await stillRunning(off)).have.length(0);
    should(off.ferrets.paneLooks).eql([]);
    kill.disarm();
    off.disarm();
  });

  it('should leave a ferret alone that was started again after its stop', async () => {
    // Arrange
    const w = world();
    await w.stopAll('good');
    w.ferrets.leavePane(ferretId('good'));
    w.launch('good');

    // Act
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    await w.sweep();

    // Assert
    should(await stillRunning(w)).have.length(0);
    should(w.ferrets.paneLooks.filter(look => look.ferret === ferretId('good'))).have.length(0);
    w.disarm();
  });
});

describe('a report queued for the lead while the Warden was on', () => {
  const told = async (w: ReturnType<typeof world>) =>
    (await w.typedTo('boss')).filter(text => text.includes('was still running when the Warden looked'));

  it('should not be delivered while the Warden is off, and is delivered once when it is on again', async () => {
    // Arrange — the look and the tell happened with the Warden on; the report waits in the durable outbox.
    const w = world();
    await w.stopAll('good');
    w.ferrets.leavePane(ferretId('good'));
    await w.pass(STOP_CHECK_GRACE_MS + 2 * TICK);
    should(await told(w)).have.length(0);

    // Act — the owner switches the Warden off, and a sweep drains the outbox.
    w.setConfig({ enabled: false });
    await w.sweep();

    // Assert — nothing reached the lead while it is off.
    should(await told(w)).have.length(0);

    // Act — back on: the same report goes, once.
    w.setConfig({ enabled: true });
    await w.sweep();
    await w.sweep();
    should(await told(w)).have.length(1);
    w.disarm();
  });
});

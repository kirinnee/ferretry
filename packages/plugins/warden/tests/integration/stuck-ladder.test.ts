import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { WARDEN_STATE } from '../../contract/index.ts';
import { INTERRUPT_MESSAGE, LADDER_STOP_REASON } from '../../daemon/lib/index.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The stuck ladder through the real subsystem: a fake harness that ignores Escape and every word typed to it is nudged,
 * interrupted, and then stopped by the Warden five minutes later, and its lead hears of it once.
 */

const TICK = 30_000;

function world(
  options: {
    readonly config?: unknown;
    /** Something of the owner's is open on the ferret. */
    readonly held?: boolean;
    /** The ferret has a lead; `false`: it is a top-level ferret and the owner is told instead. */
    readonly lead?: boolean;
  } = {},
) {
  const fake = fakeKernel({
    config: wardenConfig(options.config ?? { enabled: true }),
    start: '2026-12-18T18:00:00.000Z',
  });
  const ferrets = new FakeFerrets();
  if (options.lead !== false) ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('f1'),
    mode: 'auto',
    state: 'working',
    ...(options.lead === false ? {} : { parent: ferretId('boss') }),
  });
  const conversation = fakeConversation();
  const pressed: string[] = [];
  // The harness ignores Escape: the key is "pressed" and nothing about the ferret changes.
  conversation.interrupt = async ferret => {
    pressed.push(ferret);
    return { ok: true, value: undefined };
  };
  // The lead is busy running a command the whole time; only f1 is silent.
  const panes = {
    samples: {
      f1: { paneHash: 'frozen', subprocessAlive: false },
      boss: { paneHash: 'busy', subprocessAlive: true, subprocessKey: 'pid:1' },
    } as Record<string, LivenessSample>,
  };
  const terminals = fakeTerminals([], panes);
  const { asks } = wardenAsks();
  const runtimes = fakeRuntimes();
  const boot = () =>
    createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => options.held ?? false }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => runtimes,
      terminals: () => terminals,
    });
  let subsystem = boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  let disarm = subsystem.arm();
  return {
    ...fake,
    ferrets,
    /** The quiet notices on the owner's list that tell of a ferret that went silent. */
    notices: async () =>
      (
        await Promise.all(
          (await findAll(asks, { state: ['open'] })).map(async ask => String((await asks.show(ask.id))?.raiseKey)),
        )
      ).filter(key => key.includes('warden-lead-report.unanswered')),
    pressed,
    panes,
    /** Lets `seconds` pass in whole ticks, each one settled before the next. */
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    sweep: async () => {
      await subsystem.run(false);
      await settle();
    },
    /** A daemon restart: the monitor and every in-memory fact are gone, the state files stay. */
    restart: () => {
      (disarm as undefined | (() => void))?.();
      subsystem = boot();
      disarm = subsystem.arm();
    },
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    state: async () => {
      const read = await fake.kernel.state.read(WARDEN_STATE);
      return (read as { value?: Record<string, unknown> }).value ?? {};
    },
  };
}

const TOLD = 'did not answer a nudge or an interrupt';

describe('a ferret that ignores Escape', () => {
  it('should be nudged, interrupted, then stopped as the Warden, and its lead told once', async () => {
    // Arrange
    const w = world();

    // Act: past the nudge (5 min), the frozen time (15 min), the interrupt and its five minutes
    await w.pass(25 * 60);
    await w.sweep();
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).have.length(1);
    const told = (await w.typedTo('boss')).filter(text => text.includes(TOLD));
    should(told).have.length(1);
    should(told[0]).containEql('the Warden stopped it');
    should(told[0]).containEql('fy resume f1');
    const state = await w.state();
    should(
      (state.actions as { action: string; outcome: string; by: string }[]).map(a => `${a.action}:${a.outcome}:${a.by}`),
    ).containDeepOrdered(['stop:done:warden', 'interrupt:done:warden', 'nudge:done:warden']);
    // The stopped ferret is not watched any more, so its ladder record is forgotten.
    should(state.interrupted ?? {}).eql({});
  });

  it('should not interrupt or stop while the owner has something open on it', async () => {
    // Arrange
    const w = world({ held: true });

    // Act
    await w.pass(40 * 60);

    // Assert
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).eql([]);
  });

  it('should only tell the lead, and never stop it, when mayActAlone.kill is off', async () => {
    // Arrange
    const w = world({ config: { enabled: true, mayActAlone: { kill: false } } });

    // Act
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([]);
    const told = (await w.typedTo('boss')).filter(text => text.includes(TOLD));
    should(told).have.length(1);
    should(told[0]).containEql('The Warden did not stop it');
    should(told[0]).containEql('fy stop f1');
  });

  it('should leave it running, and forget the ladder, when it shows a strong life sign after the interrupt', async () => {
    // Arrange
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: two minutes later it runs a command
    await w.pass(2 * 60);
    w.panes.samples.f1 = { paneHash: 'frozen', subprocessAlive: true, subprocessKey: 'pid:7' };
    await w.pass(10 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should(w.pressed).eql(['f1']);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).eql([]);
    should((await w.state()).interrupted ?? {}).eql({});
  });

  it('should press Escape once and stop once across a restart between the interrupt and the stop', async () => {
    // Arrange: interrupted, then the daemon restarts with a fresh monitor
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);
    w.restart();

    // Act: the new monitor watches five quiet minutes of its own, then the ladder stops it
    await w.pass(20 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).have.length(1);
  });

  it('should tell the owner quietly, not a lead, when it has none', async () => {
    // Arrange
    const w = world({ lead: false });

    // Act
    await w.pass(25 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).have.length(1);
    should(await w.notices()).have.length(1);
  });
});

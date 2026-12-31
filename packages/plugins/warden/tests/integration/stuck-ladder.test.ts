import { describe, it } from 'bun:test';
import should from 'should';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { INTERRUPT_MESSAGE, LADDER_STOP_REASON, REFLEX_NUDGE_MESSAGE } from '../../daemon/lib/index.ts';
import { CALM, LATE, LOAD, TOLD, world } from '../support/ladder-world.ts';

/**
 * The stuck ladder through the real subsystem: a fake harness that ignores Escape and every word typed to it is nudged,
 * interrupted, and then stopped by the Warden five minutes later, and its lead hears of it once.
 */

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
    // Escape is asked the unattended way: nothing is pressed at a screen showing a prompt.
    should(w.asked.map(request => (request as { key: string }).key)).eql(['Escape']);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).have.length(1);
    const told = (await w.typedTo('boss')).filter(text => TOLD.test(text));
    should(told).have.length(1);
    should(told[0]).containEql('the Warden stopped it');
    should(told[0]).containEql('fy resume f1');
    const state = await w.state();
    should(
      (state.actions as { action: string; outcome: string; by: string }[]).map(a => `${a.action}:${a.outcome}:${a.by}`),
    ).containDeepOrdered(['stop:done:warden', 'interrupt:done:warden', 'nudge:done:warden']);
    // The stopped episode stays as the record that the lead was told — once, whatever the receipts' retention.
    should((state.recoveryEpisodes as Record<string, { phase: string; told: boolean }>).f1).containDeep({
      phase: 'stopped',
      told: true,
    });
  });

  it('should tell the lead once and NEVER stop a ferret whose resume words were refused', async () => {
    // Arrange: Escape goes, the words never do
    const w = world({ refuseWords: true });

    // Act
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).eql([]);
    const told = (await w.typedTo('boss')).filter(text => text.includes('words to resume never reached it'));
    should(told).have.length(1);
    should(told[0]).containEql('The Warden did not stop it');
  });

  it('should start the five quiet minutes again when the owner held it mid-window, and not stop on the tick after they let go', async () => {
    // Arrange: Escape is pressed and the words delivered
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the owner holds it past the five minutes, lets go, and one more minute passes
    w.hold.held = true;
    await w.pass(10 * 60);
    w.hold.held = false;
    await w.pass(60);
    await w.sweep();
    const early = [...w.ferrets.stops];
    await w.pass(6 * 60);
    await w.sweep();

    // Assert: only five unheld quiet minutes after the release stop it
    should(early).eql([]);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
  });

  it('should not interrupt or stop while the owner has something open on it', async () => {
    // Arrange
    const w = world({ held: true });

    // Act
    await w.pass(40 * 60);

    // Assert
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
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
    const told = (await w.typedTo('boss')).filter(text => TOLD.test(text));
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
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should((await w.state()).recoveryEpisodes ?? {}).eql({});
  });

  it('should discard an earlier daemon judgment and earn a fresh nudge before a later stop', async () => {
    // Arrange: interrupted, then the daemon restarts with a fresh monitor
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);
    w.restart();

    // The earlier counter cannot authorize a stop in the new daemon.
    await w.pass(6 * 60);
    should(w.ferrets.stops).eql([]);
    should(w.pressed).eql(['f1']);
    await w.pass(25 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1', 'f1']);
    should((await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(2);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should tell the owner quietly, not a lead, when it has none', async () => {
    // Arrange
    const w = world({ lead: false });

    // Act
    await w.pass(25 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).have.length(1);
    // Nobody leads it: the stop ladder raises the owner's ONE item at once, and the old notice is not made beside it.
    should(await w.stopItems()).have.length(1);
    should(await w.notices()).have.length(0);
  });

  it('should leave it alone, whatever it was doing, when the model answers within a minute of Escape', async () => {
    // Arrange: past the interrupt (about 17 minutes in)
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the model writes ten seconds after the press, then the ferret goes quiet again
    w.modelWrote('f1', new Date(w.clock.nowMs() + 1_000).toISOString());
    await w.pass(15 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should((await w.state()).recoveryEpisodes ?? {}).eql({});
  });

  it('should never stop a ferret whose Escape the harness withheld, and tell the lead it could not interrupt it', async () => {
    // Arrange: Mailbox says ok and presses nothing (a dialog was on screen)
    const w = world({ withheld: true });

    // Act
    await w.pass(60 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).eql([]);
    const told = (await w.typedTo('boss')).filter(text => text.includes('could not press Escape for it'));
    should(told).have.length(1);
  });

  it('should not stop when the owner took something of it after the interrupt, and stop once it is theirs no more', async () => {
    // Arrange
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the owner holds it through the five minutes
    w.hold.held = true;
    await w.pass(10 * 60);
    await w.sweep();
    const during = [...w.ferrets.stops];
    w.hold.held = false;
    await w.pass(10 * 60);
    await w.sweep();

    // Assert
    should(during).eql([]);
    should(w.ferrets.stops).have.length(1);
  });

  it('should do nothing to a ferret that declared long work, and act once the declaration has run out', async () => {
    // Arrange: declared for the first 45 minutes
    const w = world({ workingUntil: '2026-12-18T18:45:00.000Z' });

    // Act
    await w.pass(40 * 60);
    const during = { pressed: [...w.pressed], stops: [...w.ferrets.stops] };
    await w.pass(60 * 60);
    await w.sweep();

    // Assert
    should(during).eql({ pressed: [], stops: [] });
    should(w.pressed).eql(['f1']);
  });

  it('should tell a kill-off episode once, across a restart and past the receipts retention', async () => {
    // Arrange
    const w = world({ config: { enabled: true, mayActAlone: { kill: false } } });
    await w.pass(40 * 60);
    await w.sweep();
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);

    // Act: the daemon restarts, a day and an hour passes
    w.restart();
    await w.clock.advance(25 * 60 * 60 * 1000);
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should not act on a ferret whose surfaces it cannot prove are not the owner’s', async () => {
    for (const surfaces of ['viewed', 'page', 'terminals-fail', 'browsers-fail'] as const) {
      // Arrange
      const w = world({ surfaces });

      // Act
      await w.pass(40 * 60);

      // Assert
      should(w.pressed).eql([]);
      should(w.ferrets.stops).eql([]);
    }
  });
});

it('a failed ordinary start is left stopped by auto-revive too, with one attempt and one lead word', async () => {
  const w = world({
    restartRung: true,
    restartRefusal: 'start-fails',
    config: { enabled: true, mayActAlone: { kill: false } },
  });
  await w.pass(60 * 60);
  await w.sweep();
  should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).have.length(1);
  should(w.ferrets.stops).have.length(1);
  should((await w.ferrets.get(ferretId('f1')))?.state).equal('stopped');
  const told = await w.typedTo('boss');
  should(told).have.length(1);
  should(told[0]).containEql('could not be started again');
});

it('conditionally stops and ordinarily resumes once, ending the episode while its budget survives a daemon restart', async () => {
  const w = world({ restartRung: true, config: { enabled: true, mayActAlone: { kill: false } } });
  await w.pass(25 * 60);
  await w.sweep();
  const starts = w.ferrets.resumes.filter(r => r.ferret === 'f1');
  should(starts).have.length(1);
  should(starts[0]?.message).equal(INTERRUPT_MESSAGE);
  should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
  should((await w.state()).recoveryEpisodes ?? {}).eql({});
  const before = (await w.state()).recoveryRestarts;
  should((before as Record<string, string[]>).f1).have.length(1);
  w.restart();
  await w.pass(5 * 60);
  should((await w.state()).recoveryRestarts).eql(before);
  should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).have.length(1);
  should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
});

it.each(['machine', 'login', 'folder', 'unreadable', 'cause', 'owner-stop'] as const)(
  'the real restart path refuses %s, leaves work, and tells one reason without another start',
  async restartRefusal => {
    const w = world({ restartRung: true, restartRefusal, config: { enabled: true, mayActAlone: { kill: false } } });
    await w.pass(30 * 60);
    await w.sweep();
    should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).eql([]);
    const stopped = restartRefusal === 'cause' || restartRefusal === 'owner-stop';
    should(w.ferrets.stops).have.length(stopped ? 1 : 0);
    const told = await w.typedTo('boss');
    should(told).have.length(1);
    should(told[0]).containEql(stopped ? 'guarded restart is unknown' : 'did not restart f1: it was not safe to do so');
  },
);

it.each(['page', 'terminals-fail'] as const)(
  'a courtesy nudge and frozen flag still reach a ferret with %s; recovery leaves the held surface alone',
  async surfaces => {
    const w = world({ surfaces });
    await w.pass(20 * 60);
    await w.sweep();
    should((await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(1);
    const flags = (await w.state()).lastAnomalies as readonly { kind: string; sessionId: string }[];
    should(flags.some(flag => flag.kind === 'agent_frozen' && flag.sessionId === 'f1')).be.true();
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
  },
);

describe('a silent ferret on a busy machine', () => {
  const nudgesTo = async (w: ReturnType<typeof world>): Promise<string[]> =>
    (await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE);
  const delays = async (w: ReturnType<typeof world>): Promise<unknown> =>
    (((await w.state()).recoveryDelays ?? {}) as Record<string, unknown>).f1;

  it('should nudge it at the first look although the machine is held for load: a nudge is one typed line, needed most then', async () => {
    // Arrange
    const w = world({ machine: LOAD });

    // Act: past the nudge (5 min of silence), well before the frozen verdict (15 min)
    await w.pass(8 * 60);

    // Assert: one nudge, and its one try is the send itself (nothing was refused first, so no back-off grew)
    should(await nudgesTo(w)).have.length(1);
    should(await delays(w)).containDeep({ count: 1 });
    // Only the nudge: no Escape is pressed (that is the interrupt, still shed for load)
    should(w.pressed).eql([]);
  });

  it('should hold the nudge while the daemon itself is late, count no try, and send it at the very next look when it is not', async () => {
    // Arrange: the loop is late for longer than the whole back-off of an old refusal would last
    const w = world({ machine: LATE });

    // Act
    await w.pass(8 * 60);
    const waiting = { nudges: await nudgesTo(w), delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was typed and no try or delay was spent while it waited; one look after, it is typed once
    should(waiting).eql({ nudges: [], delay: undefined });
    should(await nudgesTo(w)).have.length(1);
  });

  it("should put the back-off back, and spend no try, when the daemon is late only at the nudge's second final check", async () => {
    // Arrange: calm at the first check, late by the second (both are made before the line is typed)
    const w = world({ machine: CALM, lateAfterFirstCheck: true });

    // Act
    await w.pass(8 * 60);
    const waiting = { nudges: await nudgesTo(w), delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was typed and the try the first check began was given back; one look after it is calm, the line is typed once
    should(waiting).eql({ nudges: [], delay: undefined });
    should(await nudgesTo(w)).have.length(1);
    should(await delays(w)).containDeep({ count: 1 });
  });

  it('should send ONE nudge, never two, when the hold flickers between looks', async () => {
    // Arrange
    const w = world({ machine: LATE });

    // Act: ten minutes, the daemon late at every other look
    for (let look = 0; look < 20; look += 1) {
      w.machine.hold = look % 2 === 0 ? LATE : CALM;
      await w.pass(30);
    }

    // Assert
    should(await nudgesTo(w)).have.length(1);
  });

  it('should say a hold on the interrupt once, and say it again only after five minutes of it', async () => {
    // Arrange: a nudge the ferret never answers, with the machine held for load from the start
    const w = world({ machine: LOAD });
    const said = async (): Promise<number> =>
      (((await w.state()).actions ?? []) as { action: string; outcome: string }[]).filter(
        act => act.action === 'interrupt' && act.outcome === 'held',
      ).length;

    // Act: past the frozen verdict (the interrupt is due and refused for load), then two minutes, then five more
    await w.pass(20 * 60);
    const first = await said();
    await w.pass(60);
    const soon = await said();
    await w.pass(4 * 60);
    const later = await said();

    // Assert: said once at the first look it was refused, not again within five minutes, and again once those five minutes were past
    should({ first, soon, later }).eql({ first: 1, soon: 1, later: 2 });
  });

  it('should keep the interrupt and the stop shed for load as before, and spend no try on them', async () => {
    // Arrange
    const w = world({ machine: LOAD });

    // Act: the nudge goes (5 min), then past the frozen verdict (15 min): the interrupt is due and refused for load
    await w.pass(8 * 60);
    const nudged = await delays(w);
    await w.pass(12 * 60);
    const loaded = { pressed: [...w.pressed], stops: [...w.ferrets.stops], delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was pressed or stopped while it was held, the refusals spent no try (the delay is still the nudge's), and
    // it is pressed at the next look
    should(loaded).eql({ pressed: [], stops: [], delay: nudged });
    should(w.pressed).eql(['f1']);
  });
});

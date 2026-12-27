import { describe, it } from 'bun:test';
import should from 'should';
import { REFLEX_NUDGE_MESSAGE } from '../../daemon/lib/index.ts';
import { nudged, STUCK, world } from './offline-world.ts';

/**
 * Feature 190 through the real subsystem, over fakes (the world is `offline-world.ts`): what each reply of the two hosts does,
 * and eight stuck ferrets while both hosts are refused. A silent test, an outage, the stop check and a daemon stopped in the air are
 * `offline-silent.test.ts`; the pick-up after a cut is `offline-pickup.test.ts`.
 */

describe('the acts, through the wiring: what each reply of the two hosts does', () => {
  it('should act as today when one host answers although the other is refused', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'refused';
    await w.pass(10 * 60);
    should(await nudged(w, 'f3')).be.true();
    should(await w.outages()).eql([]);
  });

  it('should act as today when both hosts answer with a reset, which proves nothing (unclear)', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'reset';
    w.net['api.openai.com'] = 'reset';
    await w.pass(10 * 60);
    should(await nudged(w, 'f3')).be.true();
    should(await w.outages()).eql([]);
  });

  it('should act as today when one host times out and the other is reset (unclear breaks the silence)', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'reset';
    await w.pass(10 * 60, 5_000);
    should(await nudged(w, 'f3')).be.true();
    should(await w.outages()).eql([]);
  });

  it('should make the act WAIT after one silent test, and let it go exactly once when the second test is answered', async () => {
    // The tick at which the first nudge is due, learned from a world whose network is up all the way.
    const control = world();
    let due = 0;
    for (let t = 5; t <= 900 && !(await nudged(control, 'f3')); t += 5) {
      await control.pass(5, 5_000);
      due = t;
    }
    control.disarm();
    should(due).be.within(30, 900);
    const w = world();
    // The network is up until the test one tick before the act is due, which finds it silent on both hosts.
    await w.pass(due - 35, 5_000);
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(30, 5_000);
    // It answers again before the next test. The act is due at that tick: the young silent test holds it, it did NOT go, and
    // one silent test stores no outage.
    w.restore();
    await w.pass(10, 5_000);
    should(await nudged(w, 'f3')).be.false();
    should(await w.outages()).eql([]);
    // The next sweep finds the second test answered: the waiting act goes, once.
    await w.pass(2 * 60, 5_000);
    should((await w.typedTo('f3')).filter(message => message === REFLEX_NUDGE_MESSAGE)).have.length(1);
    should(await w.outages()).eql([]);
  });
});

describe('eight stuck ferrets while both hosts are refused', () => {
  it('should do NOTHING while it lasts: no word, no Escape, no stop, no notice, no budget, no intent', async () => {
    const w = world();
    await w.pass(60);
    const quiet = await w.state();
    w.cut();
    await w.pass(20 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should(await w.notices()).equal(0);
    const state = await w.state();
    should(state.interrupted ?? {}).eql({});
    should(state.actions ?? []).eql(quiet.actions ?? []);
    // The ledger is history only: one open outage.
    should((await w.outages()).map(o => o.until)).eql([undefined]);
  });

  it('should then run the ordinary ladder, its silence counted from the end of the outage, with no special word', async () => {
    const w = world();
    await w.pass(60);
    w.cut();
    await w.pass(20 * 60);
    w.restore();
    await w.pass(30);
    const [outage] = await w.outages();
    should(outage?.until).be.a.Number();
    // The first silence window after the end of the outage: nothing is typed, pressed or stopped.
    await w.pass(3 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    // Then the ordinary nudge follows, once, and no "continue".
    await w.pass(10 * 60);
    for (const id of STUCK) {
      const typed = await w.typedTo(id);
      should(typed.filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(1);
      should(typed).not.containEql('continue');
    }
  });

  it('should skip a due act on a ferret that fell silent after the network went, then act when it is back', async () => {
    const w = world();
    w.cut();
    await w.pass(20 * 60);
    should(w.pressed).eql([]);
    w.restore();
    await w.pass(30 * 60);
    should(w.pressed.length).be.greaterThan(0);
  });
});
